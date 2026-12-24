import type { AgentStreamEvent } from "../shared/contracts/types.js";
import type { SidebarState, WebviewRequest } from "../platform/webviewProtocol.js";
import { mcpDraftSchema } from "../features/mcp/contracts/mcpDraft.js";
import { formatDuration } from "../shared/lib/duration.js";
import { domUiAdapter } from "../platform/browser/domUiAdapter.js";
import { dialogUi as ui } from "../platform/browser/ui/dialogUi.js";
import { interactionField, interactionTextInput } from "../platform/browser/ui/interactionControls.js";
import { localCheckboxGroup } from "../platform/browser/ui/selectionGroupField.js";
import { Disclosure, DisclosureTrigger } from "../shared/lib/ui/content/disclosure.js";
import { TraceChevron } from "../shared/lib/ui/content/traceComponents.js";
import { UI_LIMITS } from "../shared/contracts/uiForm.js";
import type { UiShowResult } from "../shared/contracts/uiComposition.js";

export interface McpAssistantHost {
  post: (message: WebviewRequest) => void;
  beforeOpen: () => void;
}

function openAssistant(onAction: (result: UiShowResult) => void, onCancel: () => void, canCancel: () => boolean, onEdit: () => void) {
  const dialog = ui.open(ui.Dialog({
    title: "Add MCP with AI",
    description: "Paste MCP documentation, a registry URL, or a short description to draft a server configuration.",
    children: [
      ui.CodeEditor({ name: "preview", language: "json", label: "Review configuration", hidden: true, required: false }),
      ui.RadioGroup({ name: "scope", label: "Save to", hidden: true, defaultValue: "project", options: [
        { value: "project", label: "Project (.dext/mcp)" }, { value: "global", label: "Dext global storage" }
      ] })
    ],
    footer: [ui.Button({ action: "continue", label: "Generate", variant: "primary" })]
  }), { onAction, onCancel, onChange: event => { if (event.name === "preview") onEdit(); } }, canCancel);
  dialog.element.classList.add("mcp-assistant-dialog");
  const adapter = domUiAdapter(document);
  const { element } = adapter;
  // Documentation travels in generateMcp, which accepts 80k characters.
  // Keep it out of workflow answers and the editable manifest.
  const prompt = interactionField("Describe the MCP server", false);
  const input = interactionTextInput("Describe the MCP server", "", "https://example.com/mcp/docs or describe the server",
    { maxlength: "80000", rows: "5" }, true);
  prompt.append(input);
  const processMeta = element("span", { class: "disclosure-meta" }, []);
  const processBody = element("div", { class: "mcp-assistant-process-body" }, []);
  const process = Disclosure(adapter, DisclosureTrigger(adapter, [
    TraceChevron(adapter), element("span", {}, ["Process"]), processMeta
  ]), [processBody], { class: "mcp-assistant-process", hidden: true }) as HTMLDetailsElement;
  const tools = element("div", { class: "mcp-assistant-tools", hidden: true }, []);
  const preview = dialog.field("preview");
  preview.before(prompt, process);
  preview.after(tools);
  input.focus();
  return { dialog, input, process, processMeta, processBody, tools, preview };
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
  private processTokens: number | undefined;
  private pendingTools: string[] | undefined;

  constructor(private readonly host: McpAssistantHost) {}

  open(): void {
    this.host.beforeOpen();
    if (this.view) { this.view.input.focus(); return; }
    this.view = openAssistant(({ values }) => {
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
      this.view.tools.hidden = true;
      this.view.dialog.setStatus("Review the edited configuration and discover its tools.");
      this.updateAction();
    });
    this.updateAction();
  }

  private requestClose(): void {
    if (this.runningRequestId) { this.stop(); return; }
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
      this.view.process.open = false;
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
    elements.process.hidden = false;
    this.updateProcessMeta();
    if (event.phase === "status" && !event.text.trim()) return;
    const { element } = domUiAdapter(elements.processBody.ownerDocument);
    const title = event.title || (event.phase === "tool" ? "Tool" : event.phase[0]!.toUpperCase() + event.phase.slice(1));
    const row = element("div", { class: `mcp-process-event mcp-process-${event.phase}` }, [
      element("strong", {}, [title]), element("div", {}, [event.text])
    ]);
    elements.processBody.append(row);
    elements.processBody.scrollTop = elements.processBody.scrollHeight;
  }

  toolsDiscovered(requestId: string, tools: Array<{ name: string; description?: string }>): void {
    if (!this.view || requestId !== this.requestId || this.stopping) return;
    if (!this.discovering) return;
    this.discovering = false;
    this.renderToolChoices(tools);
  }

  generated(requestId: string, server: SidebarState["mcpServers"][number]): void {
    if (!this.view || requestId !== this.runningRequestId || this.stopping || this.draft) return;
    const elements = this.view;
    this.draft = this.discovering = true;
    elements.dialog.updateFields({
      preview: { hidden: false, value: JSON.stringify(server, null, 2) },
      scope: { hidden: false }
    });
    this.updateAction();
    // Completed Conversation Process sections are collapsed by default; keep
    // the MCP trace available on demand as well.
    elements.process.open = false;
    this.updateProcessMeta();
    elements.dialog.setStatus("Review the draft, choose where to save it, then confirm.");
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

  private updateProcessMeta(): void {
    const elapsed = this.processStartedAt ? Math.max(0, Date.now() - this.processStartedAt) : 0;
    const tokens = this.processTokens === undefined ? "" : ` · ${this.processTokens} tokens`;
    const count = `${this.processCount} ${this.processCount === 1 ? "event" : "events"}`;
    this.view!.processMeta.textContent = `Worked for ${formatDuration(elapsed)} · ${count}${tokens}`;
  }

  private resetProcess(): void {
    const elements = this.view!;
    this.processStartedAt = undefined;
    this.processCount = 0;
    this.processTokens = undefined;
    this.pendingTools = undefined;
    elements.processBody.replaceChildren();
    elements.processMeta.textContent = "";
    elements.process.hidden = true;
    elements.process.open = false;
    elements.tools.replaceChildren();
    elements.tools.hidden = true;
  }

  private updateAction(): void {
    const view = this.view!;
    const busy = !!this.runningRequestId;
    view.input.readOnly = busy || this.draft;
    if (this.draft) {
      view.dialog.updateFields({ preview: { disabled: this.saving || busy }, scope: { disabled: this.saving } });
      if (!busy && !this.saving && document.activeElement === view.input) {
        view.preview.querySelector("textarea")?.focus({ preventScroll: true });
      }
    }
    for (const input of view.tools.querySelectorAll("input")) input.disabled = this.saving;
    view.dialog.setCloseLabel(busy ? "Stop MCP generation" : "Close MCP Assistant");
    const label = busy ? this.stopping ? "Stopping" : "Stop"
      : !this.draft ? "Generate" : this.saving ? "Saving…" : this.discovering ? "Discovering…"
        : this.pendingTools ? "Save MCP" : "Discover tools";
    view.dialog.update("continue", { label, disabled: this.stopping || (!busy && (this.saving || this.discovering)) });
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
    const documentText = elements.input.value.trim();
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
    elements.process.hidden = false;
    elements.process.open = true;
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
      elements.dialog.setStatus("Saving MCP and refreshing its tools…");
    }
    this.updateAction();
  }

  private renderToolChoices(tools: Array<{ name: string; description?: string }>): void {
    const elements = this.view!;
    this.pendingTools = tools.map(tool => tool.name);
    elements.tools.replaceChildren();
    elements.tools.hidden = tools.length === 0;
    if (tools.length) {
      const label = `Select tools to add (${tools.length})`;
      const field = interactionField(label, false);
      const group = localCheckboxGroup({
        id: "tools", label, required: false, default: this.pendingTools,
        options: tools.map(tool => ({ value: tool.name, label: tool.name, description: tool.description }))
      }, selected => { this.pendingTools = selected; });
      field.append(group.element);
      elements.tools.append(field);
    }
    elements.dialog.setStatus(tools.length ? "Choose the tools to include, then save MCP." : "No tools discovered. Review the configuration before saving.");
    this.updateAction();
  }
}
