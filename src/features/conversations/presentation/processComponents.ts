import type { AgentStreamEvent, AgentToolKind } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { CodeBlock } from "../../../shared/ui/components/content/contentComponents.js";
import {
  renderTraceNode, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger
} from "../../../shared/ui/components/content/traceComponents.js";
import type { Children, UiRenderAdapter } from "../../../shared/ui/rendering/renderAdapter.js";
import { isUserInstruction } from "./agentMessagePresentation.js";
import { terminalSegments } from "./terminalText.js";

const TOOL_ICONS = {
  command: "terminal", file: "diff", image: "file-media", mcp: "plug", web: "globe", step: "circle-small-filled"
} as const satisfies Record<AgentToolKind, string>;

export function commandCountLabel(count: number): string {
  return `Ran ${count} command${count === 1 ? "" : "s"}`;
}

/** Update just the children so the active summary keeps its focus and animation. */
export function renderProcessProgress<E>(
  adapter: UiRenderAdapter<E>, label: string, files = 0, commands = 0
): Children<E> {
  const parts: (E | string)[] = [label];
  if (files) parts.push(renderTraceNode(adapter, ui.TraceDescription({ text: ` · Edited ${files} file${files === 1 ? "" : "s"}` }), {}));
  if (commands) parts.push(renderTraceNode(adapter, ui.TraceDescription({ text: " · " + commandCountLabel(commands) }), {}));
  return parts;
}

export function renderProcessPanel<E>(adapter: UiRenderAdapter<E>, rows: readonly E[] = []): E {
  return renderTraceNode(adapter, ui.Trace({ children: [] }), { class: "agent-stream-panel", role: false }, rows, "section");
}

export function renderProcessMessage<E>(
  adapter: UiRenderAdapter<E>, phase: AgentStreamEvent["phase"], content: readonly E[] = [], actions: readonly E[] = []
): { row: E; body: E } {
  const body = adapter.element("div", { class: "agent-stream-text" }, content);
  const row = renderTraceNode(adapter, ui.TraceLine({ children: [] }), {
    class: "agent-stream-item agent-trace-message", "data-phase": phase, role: false
  }, [body, ...actions], "section");
  return { row, body };
}

/** A stable group id can receive steps across messages. Anonymous groups only
 * extend the immediately preceding run. A solo step always stands on its own. */
export function toolGroupFor<G extends object>(
  event: AgentStreamEvent, named: Map<string, G>, trailing: G | undefined, create: () => G
): G | undefined {
  if (event.solo) return undefined;
  if (!event.groupId) return trailing ?? create();
  const previous = named.get(event.groupId);
  if (previous) return previous;
  const group = create();
  named.set(event.groupId, group);
  return group;
}

function toolSummary<E>(adapter: UiRenderAdapter<E>, label: E, kind: AgentToolKind = "command"): E {
  const icon = TOOL_ICONS[kind];
  const glyph = renderTraceNode(adapter, ui.TraceIcon({ icon }), { class: `agent-trace-glyph codicon codicon-${icon}` });
  return TraceCollapsibleTrigger(adapter, [glyph, label, TraceChevron(adapter)]);
}

export function renderToolGroup<E>(
  adapter: UiRenderAdapter<E>, commands: readonly E[], title?: string
): { disclosure: E; label: E; body: E } {
  const label = renderTraceNode(adapter, ui.TraceDescription({ text: title || commandCountLabel(commands.length) }), { class: "agent-stream-summary-label" });
  const body = renderTraceNode(adapter, ui.Trace({ children: [] }), { class: "agent-trace-tool-body", role: false }, commands, "div");
  const disclosure = TraceCollapsible(adapter, toolSummary(adapter, label), [body], {
    class: "agent-stream-item agent-trace-tool"
  });
  return { disclosure, label, body };
}

/** Render one complete output or the changed tail of a streaming terminal. */
export function renderTerminalText<E>(adapter: UiRenderAdapter<E>, text: string): Children<E> {
  return terminalSegments(text).map(segment => {
    if (!segment.classes.length && segment.color === undefined) return segment.text;
    return adapter.element("span", {
      class: segment.classes.join(" "), style: segment.color === undefined ? false : "color:" + segment.color
    }, [segment.text]);
  });
}

export function commandLabel(event: AgentStreamEvent): string {
  // Only the fallback is repeated in the output. The title can be the sole copy of the command.
  return event.title ?? (event.text.split(/\r?\n/, 1)[0] ?? "Command").slice(0, 180);
}

export function renderToolCommand<E>(
  adapter: UiRenderAdapter<E>, event: AgentStreamEvent, output: Children<E>, actions: readonly E[] = []
): { disclosure: E; body: E; code: E; summaryLabel: E } {
  const summaryLabel = renderTraceNode(adapter, ui.TraceTitle({ text: commandLabel(event) }), { class: "agent-trace-command-label" });
  const code = adapter.element("code", {}, output);
  const body = CodeBlock(adapter, [code], { class: "terminal-output agent-trace-command-body" });
  const content = TraceCollapsibleContent(adapter, [body, ...actions], { class: "agent-trace-command-content" }, "div");
  const instruction = isUserInstruction(event);
  const disclosure = TraceCollapsible(adapter, toolSummary(adapter, summaryLabel, event.toolKind), content,
    { class: "agent-trace-command", "data-user-instruction": instruction, open: instruction });
  return { disclosure, body, code, summaryLabel };
}
