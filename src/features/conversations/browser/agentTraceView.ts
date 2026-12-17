import type { AgentStreamEvent, AgentToolKind, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import { processCopyText, presentAgentMessage } from "../presentation/agentMessagePresentation.js";
import { renderCompaction, renderTurnMessage } from "../presentation/turnComponents.js";
import { CodeBlock, Markdown } from "../../../shared/lib/ui/content/contentComponents.js";
import {
  Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle
} from "../../../shared/lib/ui/content/traceComponents.js";
import { renderMarkdownDiagrams } from "../../../platform/browser/markdownDiagrams.js";
import { domUiAdapter } from "../../../platform/browser/domUiAdapter.js";

export interface AgentToolCommand {
  body: HTMLElement;
  label: string;
  summaryLabel: HTMLElement;
  group?: AgentToolGroup;
}

export interface AgentToolGroup {
  disclosure: HTMLDetailsElement;
  label: HTMLElement;
  body: HTMLElement;
  commands: AgentToolCommand[];
  /** Set when the agent named the group itself, which wins over a counted label. */
  labelText?: string;
}

export interface AgentTraceHost {
  document: Document;
  /** Colors a finished Markdown body's fenced code; a missing implementation
   * leaves it plain. */
  colorizeCode?(root: HTMLElement): void;
  codeBlock(text: string): HTMLElement;
  terminal(text: string): DocumentFragment;
  /** The Process timeline the trace is currently painted into. */
  panel(): HTMLElement;
  updateProgress(label?: string): void;
  revealResult(): void;
  requestFrame(callback: FrameRequestCallback): number;
  cancelFrame(handle: number): void;
}

export interface AgentTraceSnapshot {
  eventItems: Map<string, HTMLElement>;
  toolItems: Map<string, AgentToolCommand>;
  toolGroups: Map<string, AgentToolGroup>;
  group: AgentToolGroup | undefined;
  editedUris: Set<string>;
  commandIds: Set<string>;
  pendingRenders: Set<HTMLElement>;
  renderFrame: number | undefined;
  copyEvents: Map<string, AgentStreamEvent>;
  copySequence: number;
}

/**
 * Owns the streaming Agent DOM: messages, tool groups, edited-file disclosures
 * and the deferred Markdown queue. Live turns and replayed history share it, and
 * a history replay isolates the trace so its event ids cannot overwrite a live
 * turn. The host supplies progress and result-pane hooks; this module only
 * renders events it is given.
 */
export class AgentTraceView {
  private eventItems = new Map<string, HTMLElement>();
  private toolItems = new Map<string, AgentToolCommand>();
  private toolGroups = new Map<string, AgentToolGroup>();
  private group: AgentToolGroup | undefined;
  private editedUris = new Set<string>();
  private commandIds = new Set<string>();
  private pendingRenders = new Set<HTMLElement>();
  private renderFrame: number | undefined;
  /** Copy payloads in rendered order, updated while the turn streams. */
  private copyEvents = new Map<string, AgentStreamEvent>();
  private copySequence = 0;

  constructor(private readonly host: AgentTraceHost) {}

  commandCount(): number {
    return this.commandIds.size;
  }

  editedFileCount(): number {
    return this.editedUris.size;
  }

  /** Bind the reader to this turn even after reset or history replay.
   * Joining a long timeline waits until the reader clicks. */
  copyReader(): (() => string) | undefined {
    const events = this.copyEvents;
    return events.size ? () => processCopyText(events.values()) : undefined;
  }

  /** Detaches queued message renders so they cannot paint into a cached page. */
  takePendingItems(): HTMLElement[] {
    const pending = [...this.pendingRenders].filter((item) => item.isConnected);
    this.pendingRenders.clear();
    if (this.renderFrame !== undefined) this.host.cancelFrame(this.renderFrame);
    this.renderFrame = undefined;
    return pending;
  }

  /** Swaps the live trace for an isolated one and returns the previous state. */
  isolate(): AgentTraceSnapshot {
    const previous = this.capture();
    this.eventItems = new Map();
    this.toolItems = new Map();
    this.toolGroups = new Map();
    this.group = undefined;
    this.editedUris = new Set();
    this.commandIds = new Set();
    this.pendingRenders = new Set();
    this.renderFrame = undefined;
    this.copyEvents = new Map();
    this.copySequence = 0;
    return previous;
  }

  restore(snapshot: AgentTraceSnapshot): void {
    this.eventItems = snapshot.eventItems;
    this.toolItems = snapshot.toolItems;
    this.toolGroups = snapshot.toolGroups;
    this.group = snapshot.group;
    this.editedUris = snapshot.editedUris;
    this.commandIds = snapshot.commandIds;
    this.pendingRenders = snapshot.pendingRenders;
    this.renderFrame = snapshot.renderFrame;
    this.copyEvents = snapshot.copyEvents;
    this.copySequence = snapshot.copySequence;
  }

  private capture(): AgentTraceSnapshot {
    return {
      eventItems: this.eventItems,
      toolItems: this.toolItems,
      toolGroups: this.toolGroups,
      group: this.group,
      editedUris: this.editedUris,
      commandIds: this.commandIds,
      pendingRenders: this.pendingRenders,
      renderFrame: this.renderFrame,
      copyEvents: this.copyEvents,
      copySequence: this.copySequence
    };
  }

  reset(): void {
    this.pendingRenders.clear();
    if (this.renderFrame !== undefined) this.host.cancelFrame(this.renderFrame);
    this.renderFrame = undefined;
    this.eventItems.clear();
    this.toolItems.clear();
    this.toolGroups.clear();
    this.group = undefined;
    this.editedUris = new Set();
    this.commandIds = new Set();
    this.copyEvents = new Map();
    this.copySequence = 0;
  }

  /** Renders a process event into the current panel. */
  renderEvent(event: AgentStreamEvent, spillButton?: HTMLElement): void {
    if (event.phase === "reasoning" || event.phase === "message") this.host.updateProgress("Thinking");
    const panel = this.host.panel();
    if (event.phase === "compaction") {
      const key = event.id ? `compaction:${event.id}` : `event:${this.copySequence++}`;
      const existing = this.eventItems.get(key);
      const row = renderCompaction(domUiAdapter(this.host.document), event.text);
      if (existing) existing.replaceWith(row);
      else {
        this.group = undefined;
        panel.append(row);
      }
      this.eventItems.set(key, row);
      this.copyEvents.set(key, event);
      this.host.updateProgress(event.text);
      this.host.revealResult();
      return;
    }
    // An adjacency group may only keep collecting while it is the newest entry,
    // otherwise a later command would be back-dated into an earlier point.
    const trailingGroup = (group: AgentToolGroup | undefined): AgentToolGroup | undefined =>
      group?.disclosure.isConnected && group.disclosure === panel.lastElementChild ? group : undefined;
    if (event.phase === "tool") {
      const commands = this.commandIds.size;
      const files = this.editedUris.size;
      if ((event.toolKind ?? "command") === "command") this.commandIds.add(event.id ?? event.title ?? event.text);
      // Only written paths count. File tools also include reads and searches.
      for (const path of event.files ?? []) this.editedUris.add(path);
      if (commands !== this.commandIds.size || files !== this.editedUris.size) this.host.updateProgress();
      let command = event.id ? this.toolItems.get(event.id) : undefined;
      if (command) {
        this.group = event.groupId || event.solo ? undefined : trailingGroup(command.group);
        if (command.group && event.groupLabel) command.group.labelText = event.groupLabel;
      } else {
        const group = this.groupFor(event, trailingGroup, panel);
        command = this.createToolCommand(event, group?.body ?? panel, group);
        if (event.id) this.toolItems.set(event.id, command);
      }
      const copyKey = event.id ? `tool:${event.id}` : `event:${this.copySequence++}`;
      const previous = this.copyEvents.get(copyKey);
      const raw = event.replace ? event.text : (previous?.text ?? "") + event.text;
      const title = event.title ?? previous?.title;
      this.copyEvents.set(copyKey, { phase: "tool", text: raw, ...(title ? { title } : {}) });
      const code = command.body.querySelector("code");
      if (code) code.replaceChildren(this.host.terminal(raw));
      else command.body.textContent = raw;
      if (spillButton) command.body.after(spillButton);
      command.label = event.title ?? command.label;
      command.summaryLabel.textContent = command.label;
      if (command.group) this.updateGroupLabel(command.group);
      this.host.revealResult();
      return;
    }
    const copyKey = event.id ? `prose:${event.id}` : `event:${this.copySequence++}`;
    let item = event.id ? this.eventItems.get(copyKey) : undefined;
    if (!item) {
      // Only a newly appended message breaks the run of commands; replacing the text
      // of an earlier message leaves the trailing group open for more commands.
      this.group = undefined;
      item = this.createEventItem(event);
      if (event.id) this.eventItems.set(copyKey, item);
      panel.append(item);
    }
    if (spillButton) item.append(spillButton);
    const body = item.querySelector<HTMLElement>(".agent-stream-text");
    if (body) {
      const raw = event.replace ? event.text : `${body.dataset.raw ?? ""}${event.text}`;
      body.dataset.raw = raw;
      if (event.done) item.dataset.final = "true";
      this.copyEvents.set(copyKey, { phase: event.phase, text: raw });
      this.scheduleMessageRender(item);
    }
    this.host.revealResult();
  }

  /** Counts changed files without rendering patch content. */
  renderFileChanges(entries: readonly WorkflowStepResponse[]): void {
    // Patch URIs are a fallback for agents without streamed write paths.
    // Adding both would count the same file as a path and a file: URI.
    if (this.editedUris.size) return;
    const uris = entries.flatMap((step) => {
      const result = step.response?.result;
      if (result?.kind !== "agent") return [];
      return step.response?.patchApplication?.files.map((file) => file.uri)
        ?? result.patch?.changes.filter((change) => change.before !== change.after).map((change) => change.uri)
        ?? [];
    });
    for (const uri of uris) {
      this.editedUris.add(uri);
    }
    if (this.editedUris.size) this.host.updateProgress();
  }

  private eventKind(event: AgentStreamEvent): "reasoning" | "work" | "tool" {
    if (event.phase === "tool") return "tool";
    return event.group === "work-log" ? "work" : "reasoning";
  }

  private createEventItem(event: AgentStreamEvent): HTMLElement {
    const kind = this.eventKind(event);
    const adapter = domUiAdapter(this.host.document);
    return TraceLine(adapter, [adapter.element("div", { class: "agent-stream-text" }, [])], {
      class: `agent-stream-item agent-trace-message agent-trace-${kind}`, role: false
    }, "section");
  }

  private toolLabel(event: AgentStreamEvent): string {
    return (event.title ?? event.text.split(/\r?\n/, 1)[0] ?? "Command").slice(0, 180);
  }

  private updateGroupLabel(group: AgentToolGroup): void {
    if (group.labelText) {
      group.label.textContent = group.labelText;
      return;
    }
    const count = group.commands.length;
    group.label.textContent = `Ran ${count} command${count === 1 ? "" : "s"}`;
  }

  private toolGlyph(kind: AgentToolKind = "command"): HTMLElement {
    const glyphs: Record<AgentToolKind, string> = {
      command: "terminal",
      file: "diff",
      image: "file-media",
      mcp: "plug",
      web: "globe",
      step: "circle-small-filled"
    };
    const icon = glyphs[kind];
    return TraceIcon(domUiAdapter(this.host.document), icon, { class: `agent-trace-glyph codicon codicon-${icon}` });
  }

  private createToolGroup(parent: HTMLElement): AgentToolGroup {
    const adapter = domUiAdapter(this.host.document);
    const label = TraceDescription(adapter, [], { class: "agent-stream-summary-label" });
    const summary = TraceCollapsibleTrigger(adapter, [this.toolGlyph(), label, TraceChevron(adapter)]);
    // Command disclosures keep their native semantics as direct children.
    const body = Trace(adapter, [], { class: "agent-trace-tool-body", role: false }, "div");
    const content = TraceCollapsibleContent(adapter, [body]);
    const disclosure = TraceCollapsible(adapter, summary, content, {
      class: "agent-stream-item agent-trace-event agent-trace-tool"
    }) as HTMLDetailsElement;
    parent.append(disclosure);
    return { disclosure, label, body, commands: [] };
  }

  private createToolCommand(
    event: AgentStreamEvent,
    container: HTMLElement,
    group?: AgentToolGroup
  ): AgentToolCommand {
    const adapter = domUiAdapter(this.host.document);
    const label = this.toolLabel(event);
    const summaryLabel = TraceTitle(adapter, [label], { class: "agent-trace-command-label" });
    const summary = TraceCollapsibleTrigger(adapter, [this.toolGlyph(event.toolKind), summaryLabel, TraceChevron(adapter)]);
    const body = CodeBlock(adapter, "", { class: "terminal-output agent-trace-command-body" });
    const content = TraceCollapsibleContent(adapter, [body], { class: "agent-trace-command-content" }, "div");
    const command = TraceCollapsible(adapter, summary, content, { class: "agent-trace-command" });
    container.append(command);
    const item: AgentToolCommand = {
      body,
      label,
      summaryLabel,
      ...(group ? { group } : {})
    };
    if (group) {
      group.commands.push(item);
      this.updateGroupLabel(group);
    }
    return item;
  }

  /**
   * Agents that report their own step grouping get reproduced exactly, including
   * steps they chose to show on their own row. Agents that only stream a flat list
   * of tool calls keep the older behaviour of folding consecutive calls together.
   */
  private groupFor(
    event: AgentStreamEvent,
    trailingGroup: (group: AgentToolGroup | undefined) => AgentToolGroup | undefined,
    parent: HTMLElement
  ): AgentToolGroup | undefined {
    if (event.solo) {
      this.group = undefined;
      return undefined;
    }
    if (event.groupId) {
      this.group = undefined;
      const existing = this.toolGroups.get(event.groupId);
      const group = existing?.disclosure.isConnected ? existing : this.createToolGroup(parent);
      if (event.groupLabel) group.labelText = event.groupLabel;
      this.toolGroups.set(event.groupId, group);
      return group;
    }
    const group = trailingGroup(this.group) ?? this.createToolGroup(parent);
    this.group = group;
    return group;
  }

  private renderMessageItem(body: HTMLElement): void {
    if (!body.isConnected) return;
    const presentation = presentAgentMessage(body.dataset.raw ?? "");
    body.classList.toggle("agent-stream-result", presentation.structured);
    const adapter = domUiAdapter(this.host.document);
    body.replaceChildren(...renderTurnMessage({
      ...adapter,
      prose: (text) => {
        const content = Markdown(adapter, text, { trustedLinks: true, copyCode: true });
        // A streaming row is rewritten every frame; a half-written fence would
        // queue a diagram render and a tokenize per frame, so only a finished row
        // renders either.
        if (body.parentElement?.dataset.final === "true") {
          renderMarkdownDiagrams(content);
          this.host.colorizeCode?.(content);
        }
        return content;
      },
      code: (text) => this.host.codeBlock(text),
    }, presentation));
  }

  scheduleMessageRender(item: HTMLElement): void {
    this.pendingRenders.add(item);
    if (this.renderFrame !== undefined) return;
    this.renderFrame = this.host.requestFrame(() => {
      this.renderFrame = undefined;
      this.flushMessageRenders();
    });
  }

  flushMessageRenders(): void {
    if (this.renderFrame !== undefined) this.host.cancelFrame(this.renderFrame);
    this.renderFrame = undefined;
    const items = [...this.pendingRenders];
    this.pendingRenders.clear();
    for (const queued of items) {
      const queuedBody = queued.querySelector<HTMLElement>(".agent-stream-text");
      if (queuedBody) this.renderMessageItem(queuedBody);
    }
  }
}
