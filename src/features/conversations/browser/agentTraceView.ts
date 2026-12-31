import type { AgentStreamEvent, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import type { LiveAgentEvent } from "../contracts/protocol.js";
import { TRUNCATION_MARKER, truncateMiddle } from "../domain/truncation.js";
import { isUserInstruction, processCopyText, presentAgentMessage } from "../presentation/agentMessagePresentation.js";
import { renderCompaction, renderInputSource, renderTurnMessage } from "../presentation/turnComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { Markdown } from "../../../shared/ui/components/content/contentComponents.js";
import {
  commandCountLabel, commandLabel, renderProcessMessage, renderToolCommand, renderToolGroup, toolGroupFor
} from "../presentation/processComponents.js";
import { renderMarkdownDiagrams } from "../../../platform/browser/markdownDiagrams.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { TerminalOutputStream } from "../../../platform/browser/ui/terminalOutput.js";

const LONG_MESSAGE_LENGTH = 4096;
const LONG_MESSAGE_INTERVAL_MS = 100;

interface MessageBody {
  kind: "message";
  raw: string;
  final: boolean;
  output?: true;
  paintedAt?: number;
  timer?: number;
}

interface CommandBody {
  kind: "command";
  terminal?: TerminalOutputStream;
  raw: string;
  previewLimit?: number;
}

function streamText(previous: string, event: LiveAgentEvent): string {
  if (event.replace) return event.text;
  const text = previous + event.text;
  return event.previewLimit === undefined ? text : truncateMiddle(text, event.previewLimit);
}

// A later definition can change earlier Markdown. Compare the full render, but
// leave unchanged blocks and their selections, scroll positions and images live.
function patchMarkdown(parent: Element, rendered: Element): void {
  let cursor = parent.firstChild;
  for (const next of Array.from(rendered.childNodes)) {
    const current = cursor;
    if (!current) {
      parent.append(next);
      continue;
    }
    cursor = current.nextSibling;
    if (current.isEqualNode(next)) continue;
    if (current instanceof Text && next instanceof Text) {
      if (next.data.startsWith(current.data)) current.appendData(next.data.slice(current.length));
      else current.data = next.data;
      continue;
    }
    if (current instanceof Element && next instanceof Element && current.localName === next.localName
      && current.attributes.length === next.attributes.length
      && next.getAttributeNames().every(name => current.getAttribute(name) === next.getAttribute(name))) {
      if (current.localName !== "dext-local-image") {
        patchMarkdown(current, next);
        continue;
      }
      // The image resolver replaces the original alt text with a link, then an img.
      const alt = current.querySelector("img")?.alt ?? current.textContent;
      if (alt === next.textContent) continue;
    }
    current.replaceWith(next);
  }
  while (cursor) {
    const extra = cursor;
    cursor = extra.nextSibling;
    extra.remove();
  }
}

export interface AgentToolCommand {
  body: HTMLElement;
  code: HTMLElement;
  summaryLabel: HTMLElement;
  group?: AgentToolGroup;
}

export interface AgentToolGroup {
  disclosure: HTMLElement;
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
  /** The Process timeline the trace is currently painted into. */
  panel(): HTMLElement;
  updateProgress(label?: string): void;
  revealResult(): void;
  requestFrame(callback: FrameRequestCallback): number;
  cancelFrame(handle: number): void;
}

export interface AgentTraceSnapshot {
  eventItems: Map<string, { row: HTMLElement; body?: HTMLElement }>;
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
  private eventItems: AgentTraceSnapshot["eventItems"] = new Map();
  private toolItems = new Map<string, AgentToolCommand>();
  private toolGroups = new Map<string, AgentToolGroup>();
  private group: AgentToolGroup | undefined;
  private editedUris = new Set<string>();
  private commandIds = new Set<string>();
  private pendingRenders = new Set<HTMLElement>();
  private renderFrame: number | undefined;
  // Detached conversation nodes and older turns retain their own latest text.
  private readonly bodies = new WeakMap<HTMLElement, MessageBody | CommandBody>();
  private readonly answers = new WeakMap<HTMLElement, { id: string; body: HTMLElement; state: MessageBody }>();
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
  copyReader(): ((textOnly: boolean) => string) | undefined {
    const events = this.copyEvents;
    return events.size ? textOnly => processCopyText(events.values(), textOnly) : undefined;
  }

  /** Detaches queued message renders so they cannot paint into a cached page. */
  takePendingItems(): HTMLElement[] {
    const pending = [...this.pendingRenders].filter((item) => item.isConnected);
    for (const item of this.pendingRenders) this.clearMessageTimer(this.bodies.get(item));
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
    this.takePendingItems();
    this.eventItems.clear();
    this.toolItems.clear();
    this.toolGroups.clear();
    this.group = undefined;
    this.editedUris = new Set();
    this.commandIds = new Set();
    this.copyEvents = new Map();
    this.copySequence = 0;
  }

  /** A provider may identify a message as final only after its last chunk. */
  renderAnswer(output: HTMLElement, id: string, event: LiveAgentEvent): void {
    const key = `prose:${id}`;
    const previous = this.eventItems.get(key);
    if (previous) {
      previous.row.remove();
      this.eventItems.delete(key);
      this.copyEvents.delete(key);
    }
    const row = output.firstElementChild;
    let answer = row instanceof HTMLElement ? this.answers.get(row) : undefined;
    if (!answer || answer.id !== id) {
      if (answer) row?.remove();
      if (event.answerDisplay === "onCompletion" || !event.text) return;
      const adapter = domUiAdapter(this.host.document);
      const body = adapter.element("div", { class: "output-text-copyable" }, []);
      const state: MessageBody = { kind: "message", raw: "", final: false, output: true };
      answer = { id, body, state };
      this.bodies.set(body, state);
      const section = adapter.element("section", { class: "execution-result" }, [body]);
      this.answers.set(section, answer);
      output.replaceChildren(section);
    }
    answer.state.raw = streamText(answer.state.raw, event);
    this.markPending(answer.body, event.done);
    this.host.revealResult();
  }

  /** Let the normal result renderer reuse the Markdown nodes the reader already sees. */
  finishAnswer(output: HTMLElement, text: string): HTMLElement | undefined {
    const row = output.firstElementChild;
    if (!(row instanceof HTMLElement)) return undefined;
    const answer = this.answers.get(row);
    if (!answer) return undefined;
    this.answers.delete(row);
    this.clearMessageTimer(answer.state);
    this.pendingRenders.delete(answer.body);
    answer.body.removeAttribute("data-trace-pending");
    answer.state.raw = text;
    answer.state.final = true;
    this.renderMessageItem(answer.body, answer.state);
    return answer.body;
  }

  /** Renders a process event into the current panel. */
  renderEvent(event: LiveAgentEvent, spillButton?: HTMLElement): void {
    if (event.phase === "reasoning" || event.phase === "message") this.host.updateProgress("Thinking");
    const panel = this.host.panel();
    if (event.phase === "compaction") {
      const key = event.id ? `compaction:${event.id}` : `event:${this.copySequence++}`;
      const existing = this.eventItems.get(key);
      const row = renderCompaction(domUiAdapter(this.host.document), event.text);
      if (existing) existing.row.replaceWith(row);
      else {
        this.group = undefined;
        panel.append(row);
      }
      this.eventItems.set(key, { row });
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
      // Updating an older command must not break the latest run or reopen an old group.
      if (!command) {
        const previous = event.groupId && this.toolGroups.get(event.groupId);
        if (event.groupId && previous && !previous.disclosure.isConnected) this.toolGroups.delete(event.groupId);
        const group = toolGroupFor(event, this.toolGroups, trailingGroup(this.group), () => this.createToolGroup(panel));
        this.group = event.groupId ? undefined : group;
        command = this.createToolCommand(event, group?.body ?? panel, group);
        if (event.id) this.toolItems.set(event.id, command);
      }
      const copyKey = event.id ? `tool:${event.id}` : `event:${this.copySequence++}`;
      const previous = this.copyEvents.get(copyKey);
      const raw = streamText(previous?.text ?? "", event);
      this.copyEvents.set(copyKey, { ...previous, ...event, text: raw });
      const body = this.bodies.get(command.code);
      if (body?.kind === "command") {
        body.raw = raw;
        if (event.replace || (event.previewLimit !== undefined && event.previewLimit !== body.previewLimit)) {
          body.terminal?.reset();
          if (event.previewLimit !== undefined) body.previewLimit = event.previewLimit;
          else delete body.previewLimit;
        }
        this.markPending(command.code);
      }
      if (spillButton) command.body.after(spillButton);
      if (event.title !== undefined) {
        const label = commandLabel(event);
        if (command.summaryLabel.textContent !== label) command.summaryLabel.textContent = label;
      }
      if (command.group) {
        if (event.groupLabel) command.group.labelText = event.groupLabel;
        this.updateGroupLabel(command.group);
      }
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
      panel.append(item.row);
    }
    const { row, body } = item;
    if (spillButton) row.append(spillButton);
    if (body) {
      const state = this.bodies.get(body);
      if (state?.kind === "message") {
        state.raw = streamText(state.raw, event);
        state.final ||= Boolean(event.done);
        const hidden = !/\S/.test(state.raw) && !row.querySelector(".turn-spill");
        if (row.hidden !== hidden) row.hidden = hidden;
        this.copyEvents.set(copyKey, { phase: event.phase, text: state.raw });
        this.markPending(body, state.final);
      }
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

  private createEventItem(event: AgentStreamEvent) {
    const { row, body } = renderProcessMessage(domUiAdapter(this.host.document), event.phase);
    this.bodies.set(body, { kind: "message", raw: "", final: false });
    return { row, body };
  }

  private updateGroupLabel(group: AgentToolGroup): void {
    const label = group.labelText || commandCountLabel(group.commands.length);
    if (group.label.textContent !== label) group.label.textContent = label;
  }

  private createToolGroup(parent: HTMLElement): AgentToolGroup {
    const { disclosure, label, body } = renderToolGroup(domUiAdapter(this.host.document), []);
    parent.append(disclosure);
    return { disclosure, label, body, commands: [] };
  }

  private createToolCommand(event: AgentStreamEvent, container: HTMLElement, group?: AgentToolGroup): AgentToolCommand {
    // Streamed output stays deferred until its disclosure is visible.
    const { disclosure, body, code, summaryLabel } = renderToolCommand(domUiAdapter(this.host.document), event, []);
    this.bodies.set(code, {
      kind: "command", raw: "", ...(!isUserInstruction(event) && { terminal: new TerminalOutputStream(code) })
    });
    container.append(disclosure);
    const item = { body, code, summaryLabel, ...(group ? { group } : {}) };
    group?.commands.push(item);
    return item;
  }

  private renderMessageItem(body: HTMLElement, state: MessageBody): void {
    const presentation = presentAgentMessage(state.raw, !state.output);
    const previous = body.querySelector<HTMLElement>(":scope > .markdown-body");
    // An inert document avoids loading images in the comparison tree.
    const document = this.host.document;
    const adapter = domUiAdapter(previous && !presentation.structured
      ? document.createElement("template").content.ownerDocument : document);
    const nodes = renderTurnMessage({
      ...adapter,
      prose: (text) => Markdown(adapter, ui.Markdown({ source: text }), { trustedLinks: true, copyCode: true }),
      code: (text) => this.host.codeBlock(text),
    }, presentation);
    if (previous && !presentation.structured && nodes[0]) patchMarkdown(previous, nodes[0]);
    else body.replaceChildren(...nodes);
    // Only finished fences should start diagram rendering and tokenization.
    if (state.final) {
      for (const content of body.querySelectorAll<HTMLElement>(".markdown-body")) {
        renderMarkdownDiagrams(content);
        this.host.colorizeCode?.(content);
      }
    }
  }

  private renderCommandBody(code: HTMLElement, state: CommandBody): void {
    if (!state.terminal) {
      code.replaceChildren(...renderInputSource(domUiAdapter(this.host.document), state.raw));
      return;
    }
    if (state.previewLimit === undefined) return state.terminal.render(state.raw);
    // Only the fixed head of a rolling preview survives the next update.
    const marker = state.raw.indexOf(TRUNCATION_MARKER);
    state.terminal.render(state.raw, marker < 0 ? 0 : marker + TRUNCATION_MARKER.length);
  }

  private markPending(item: HTMLElement, final = false): void {
    // The final delta must bypass the delay on a long message.
    if (!final && this.pendingRenders.has(item)) return;
    if (!item.hasAttribute("data-trace-pending")) item.setAttribute("data-trace-pending", "");
    this.scheduleMessageRender(item);
  }

  revealPending(container: HTMLElement): void {
    for (const item of container.querySelectorAll<HTMLElement>("[data-trace-pending]")) this.scheduleMessageRender(item);
  }

  private clearMessageTimer(state: MessageBody | CommandBody | undefined): void {
    if (state?.kind !== "message" || state.timer === undefined) return;
    window.clearTimeout(state.timer);
    delete state.timer;
  }

  scheduleMessageRender(item: HTMLElement): void {
    if (!item.isConnected || item.closest("details:not([open])")) return;
    this.pendingRenders.add(item);
    const state = this.bodies.get(item);
    if (state?.kind === "message" && !state.final && state.raw.length >= LONG_MESSAGE_LENGTH && state.paintedAt !== undefined) {
      const delay = state.paintedAt + LONG_MESSAGE_INTERVAL_MS - performance.now();
      if (delay > 0) {
        state.timer ??= window.setTimeout(() => {
          delete state.timer;
          this.requestRenderFrame();
        }, delay);
        return;
      }
    }
    this.clearMessageTimer(state);
    this.requestRenderFrame();
  }

  private requestRenderFrame(): void {
    if (this.renderFrame !== undefined) return;
    this.renderFrame = this.host.requestFrame(() => {
      this.renderFrame = undefined;
      this.flushMessageRenders();
    });
  }

  flushMessageRenders(): void {
    if (this.renderFrame !== undefined) this.host.cancelFrame(this.renderFrame);
    this.renderFrame = undefined;
    for (const item of this.pendingRenders) {
      const state = this.bodies.get(item);
      if (state?.kind === "message" && state.timer !== undefined) continue;
      this.pendingRenders.delete(item);
      if (!state || !item.isConnected || item.closest("details:not([open])")) continue;
      item.removeAttribute("data-trace-pending");
      if (state.kind === "command") this.renderCommandBody(item, state);
      else {
        this.renderMessageItem(item, state);
        state.paintedAt = performance.now();
      }
    }
  }
}
