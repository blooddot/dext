import type { AgentStreamEvent } from "../shared/contracts/types.js";
import type { SidebarState, WebviewRequest } from "../platform/webviewProtocol.js";
import { mcpDraftSchema } from "../features/mcp/contracts/mcpDraft.js";
import { formatDuration } from "../shared/lib/duration.js";
import { dialogUi as ui } from "../platform/browser/ui/dialogUi.js";
import { localChoices, localTextarea, localTrace } from "../platform/browser/ui/localContent.js";
import { UI_LIMITS } from "../shared/ui/contracts/uiForm.js";
import type { UiShowResult } from "../shared/ui/contracts/uiComposition.js";

export interface McpAssistantHost {
  post: (message: WebviewRequest) => void;
  beforeOpen: () => void;
}

function openAssistant(scope: "project" | "global", onAction: (result: UiShowResult) => void, onCancel: () => void, canCancel: () => boolean,
  onEdit: () => void, selectTools: (tools: string[]) => void) {
  const input = localTextarea(ui.Textarea({ name: "documentation", label: "Describe the MCP server", required: false,
    placeholder: "https://example.com/mcp/docs or describe the server" }), 80000, 5);
  let tools!: ReturnType<typeof localChoices>;
  let trace!: ReturnType<typeof localTrace>;
  const dialog = ui.open(ui.Dialog({
    title: "Add MCP with AI",
    description: "Paste MCP documentation, a registry URL, or a short description to draft a server configuration.",
    children: [
      ui.Stack({ id: "prompt", children: [] }),
      ui.Disclosure({ id: "process", title: "Process", children: [ui.Trace({ id: "events", children: [] })] }),
      ui.Editor({ mode: "code", name: "preview", language: "json", label: "Review configuration", wordWrap: true, hidden: true, required: false }),
      ui.Stack({ id: "tools", children: [] }),
      ui.RadioGroup({ name: "scope", label: "Save to", hidden: true, defaultValue: scope, options: [
        { value: "project", label: "Project (.dext/mcp)" }, { value: "global", label: "Dext global storage" }
      ] })
    ],
    footer: [ui.Button({ id: "continue", action: "continue", label: "Generate", variant: "primary" })]
  }), { onAction, onCancel, onChange: event => { if (event.name === "preview" || event.name === "scope") onEdit(); } }, canCancel, {
    className: "mcp-assistant-dialog",
    regions: {
      prompt: { content: input.element },
      process: { className: "mcp-assistant-process" },
      events: { className: "mcp-assistant-process-body", mount: root => { trace = localTrace(root); } },
      tools: { className: "mcp-assistant-tools", mount: root => { tools = localChoices(root, selectTools); } }
    }
  });
  return { dialog, input, tools, trace };
}

/** The Add MCP dialog: its own generation request, trace and tool allowlist. It
 * is not a conversation turn, so its running state never reaches the composer. */
export class McpAssistantView {
  private requestId: string | undefined;
  private runningRequestId: string | undefined;
  private stopping = false;
  private view: ReturnType<typeof openAssistant> | undefined;
  private saving = false;
  private discovering = false;
  private draft = false;
  private processStartedAt: number | undefined;
  private processCount = 0;
  private metaFrame: number | undefined;
  private processTokens: number | undefined;
  private pendingTools: string[] | undefined;

  constructor(private readonly host: McpAssistantHost) {}

  open(scope: "project" | "global" = "project"): void {
    this.host.beforeOpen();
    if (this.view) { this.view.input.focus(); return; }
    this.view = openAssistant(scope, ({ values }) => {
      if (this.runningRequestId) this.stop();
      else if (!this.draft) this.generate();
      else if (!this.saving && !this.discovering) this.save(values);
    }, () => this.requestClose(), () => {
      if (!this.runningRequestId) return true;
      this.stop();
      return false;
    }, () => {
      if (!this.view || !this.draft || this.saving) return;
      // A changed endpoint needs its own tool discovery before saving.
      this.pendingTools = undefined;
      this.discovering = false;
      this.view.tools.clear();
      this.view.dialog.setStatus("Review the edited configuration and discover its tools.");
      this.updateAction();
    }, selected => { this.pendingTools = selected; });
    this.updateAction();
  }

  private requestClose(): void {
    if (this.runningRequestId) { this.stop(); return; }
    this.cancelMetaUpdate();
    this.view?.dialog.close();
    this.view = undefined;
    this.requestId = undefined;
    this.pendingTools = undefined;
    this.saving = this.discovering = this.draft = false;
  }

  /** Whether an `executing` message belongs to this dialog's generation. */
  owns(turnId: string | undefined, value: boolean | undefined): boolean {
    return !!turnId && (turnId === this.runningRequestId || Boolean(value && turnId === this.requestId));
  }

  /** Applies an `executing` message; false means it is a conversation turn. */
  updateExecution(turnId: string | undefined, value: boolean | undefined): boolean {
    // MCP manifest generation has its own action in the MCP dialog. It must not
    // change the composer run control or create a phantom output entry.
    if (!this.view || !turnId || turnId !== this.runningRequestId) return false;
    if (!value) {
      this.runningRequestId = undefined;
      this.view.dialog.updateComponent("process", { open: false });
      if (this.stopping) {
        this.requestId = undefined;
        this.discovering = false;
        this.view.dialog.setStatus("MCP generation stopped.");
        this.stopping = false;
      }
    }
    this.updateAction();
    return true;
  }

  progress(requestId: string, event: AgentStreamEvent): void {
    if (!this.view || requestId !== this.runningRequestId || this.stopping) return;
    const elements = this.view;
    if (event.phase === "todo") return;
    if (!this.processStartedAt) this.processStartedAt = Date.now();
    this.processCount += 1;
    const usage = event.usage;
    if (usage) {
      this.processTokens = usage.totalTokens
        ?? (usage.inputTokens !== undefined && usage.outputTokens !== undefined
          ? usage.inputTokens + usage.outputTokens
          : this.processTokens);
    }
    // Keep trace rows in order, but publish at most one summary per frame.
    this.metaFrame ??= requestAnimationFrame(() => {
      this.metaFrame = undefined;
      this.updateProcessMeta();
    });
    if (event.phase === "status" && !event.text.trim()) return;
    const title = event.title || (event.phase === "tool" ? "Tool" : event.phase[0]!.toUpperCase() + event.phase.slice(1));
    elements.trace.append(ui.TraceLine({ children: [
      ui.TraceTitle({ text: title }), ui.TraceDescription({ text: event.text })
    ] }));
  }

  toolsDiscovered(requestId: string, tools: Array<{ name: string; description?: string }>, warning?: string): void {
    if (!this.view || requestId !== this.requestId || this.stopping) return;
    if (!this.discovering) return;
    this.discovering = false;
    this.renderToolChoices(tools);
    if (warning) this.view.dialog.setStatus(`${warning} Save MCP will save the configuration with no tools enabled.`);
  }

  generated(requestId: string, server: SidebarState["mcpServers"][number]): void {
    if (!this.view || requestId !== this.runningRequestId || this.stopping || this.draft) return;
    const elements = this.view;
    this.draft = true;
    elements.dialog.updateFields({
      preview: { hidden: false, value: JSON.stringify(server, null, 2) },
      scope: { hidden: false }
    });
    this.updateAction();
    // Completed Conversation Process sections are collapsed by default; keep
    // the MCP trace available on demand as well.
    elements.dialog.updateComponent("process", { open: false });
    this.updateProcessMeta();
    elements.dialog.setStatus("Check the connection and save location. Discover tools will run the command or connect to the server.");
  }

  created(requestId: string): void {
    if (!this.saving || requestId !== this.requestId) return;
    this.saving = false;
    this.requestClose();
  }

  fail(requestId: string, message: string): void {
    if (!this.view || requestId !== this.requestId) return;
    this.view.dialog.setStatus(message);
    this.runningRequestId = undefined;
    this.stopping = false;
    this.saving = this.discovering = false;
    this.updateAction();
  }

  private cancelMetaUpdate(): void {
    if (this.metaFrame !== undefined) cancelAnimationFrame(this.metaFrame);
    this.metaFrame = undefined;
  }

  private updateProcessMeta(): void {
    this.cancelMetaUpdate();
    const elapsed = this.processStartedAt ? Math.max(0, Date.now() - this.processStartedAt) : 0;
    const tokens = this.processTokens === undefined ? "" : ` · ${this.processTokens} tokens`;
    const count = `${this.processCount} ${this.processCount === 1 ? "event" : "events"}`;
    this.view!.dialog.updateComponent("process", { meta: `Worked for ${formatDuration(elapsed)} · ${count}${tokens}` });
  }

  private resetProcess(): void {
    this.cancelMetaUpdate();
    const elements = this.view!;
    this.processStartedAt = undefined;
    this.processCount = 0;
    this.processTokens = undefined;
    this.pendingTools = undefined;
    elements.trace.clear();
    elements.dialog.updateComponent("process", { open: false, meta: "" });
    elements.tools.clear();
  }

  private updateAction(): void {
    const view = this.view!;
    const busy = !!this.runningRequestId;
    view.input.setReadOnly(busy || this.draft);
    if (this.draft) {
      view.dialog.updateFields({ preview: { disabled: this.saving || busy }, scope: { disabled: this.saving } });
      if (!busy && !this.saving && view.input.focused()) {
        void view.dialog.focus("preview").catch(() => { /* The dialog may have closed. */ });
      }
    }
    view.tools.setDisabled(this.saving);
    view.dialog.setCloseLabel(busy ? "Stop MCP generation" : "Close MCP Assistant");
    const label = busy ? this.stopping ? "Stopping" : "Stop"
      : !this.draft ? "Generate" : this.saving ? "Saving…" : this.discovering ? "Discovering…"
        : this.pendingTools ? "Save MCP" : "Discover tools";
    view.dialog.updateComponent("continue", { label, loading: this.saving || this.discovering, disabled: this.stopping || (!busy && (this.saving || this.discovering)) });
  }

  private stop(): void {
    if (!this.runningRequestId || this.stopping) return;
    this.stopping = true;
    this.view!.dialog.setStatus("Stopping MCP generation…");
    this.host.post({ type: "stopExecution", turnId: this.runningRequestId });
    this.updateAction();
  }

  private generate(): void {
    const elements = this.view!;
    const documentText = elements.input.value().trim();
    if (!documentText) { elements.dialog.setStatus("Paste a documentation or registry URL first."); return; }
    const requestId = crypto.getRandomValues(new Uint32Array(4)).join("-");
    this.requestId = requestId;
    // Mark the request busy immediately, before the host's executing event
    // comes back. This closes the small race where a fast click on X/Esc could
    // dismiss the dialog while generation was already in flight.
    this.runningRequestId = requestId;
    this.stopping = false;
    elements.dialog.setStatus("Dext is reading the documentation and drafting a safe configuration…");
    this.resetProcess();
    elements.dialog.updateComponent("process", { open: true });
    this.processStartedAt = Date.now();
    this.updateAction();
    this.host.post({ type: "generateMcp", requestId, document: documentText });
  }

  private save(values: UiShowResult["values"]): void {
    const scope = values.scope === "global" ? "global" : "project";
    const elements = this.view!;
    elements.dialog.setStatus("");
    let value: unknown;
    try { value = JSON.parse(typeof values.preview === "string" ? values.preview : ""); }
    catch {
      elements.dialog.setErrors({ preview: "Configuration must be valid JSON." });
      return;
    }
    const parsed = mcpDraftSchema.safeParse(value, { jitless: true });
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const message = `Check ${issue.path.join(".") || "configuration"} — ${issue.message}`;
      elements.dialog.setErrors({ preview: message.slice(0, UI_LIMITS.label) });
      return;
    }
    const candidate = parsed.data;
    const requestId = crypto.getRandomValues(new Uint32Array(4)).join("-");
    this.requestId = requestId;
    if (this.pendingTools === undefined) {
      this.discovering = true;
      this.host.post({ type: "prepareMcp", requestId, scope, server: candidate });
      elements.dialog.setStatus("Discovering MCP tools…");
    } else {
      this.saving = true;
      this.host.post({ type: "createMcp", requestId, scope, selectedTools: this.pendingTools, server: candidate });
      elements.dialog.setStatus("Saving MCP…");
    }
    this.updateAction();
  }

  private renderToolChoices(tools: Array<{ name: string; description?: string }>): void {
    const elements = this.view!;
    this.pendingTools = tools.map(tool => tool.name);
    if (tools.length) {
      elements.tools.show(ui.CheckboxGroup({
        name: "tools", label: `Select tools to add (${tools.length})`, required: false, defaultValue: this.pendingTools,
        options: tools.map(tool => ({ value: tool.name, label: tool.name, description: tool.description }))
      }));
    } else elements.tools.clear();
    elements.dialog.setStatus(tools.length ? "Choose the tools to include, then save MCP." : "No tools discovered. Review the configuration before saving.");
    this.updateAction();
  }
}
