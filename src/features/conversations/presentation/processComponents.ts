import type { AgentStreamEvent, AgentToolKind } from "../../../shared/contracts/types.js";
import { CodeBlock } from "../../../shared/lib/ui/content/contentComponents.js";
import {
  Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle
} from "../../../shared/lib/ui/content/traceComponents.js";
import type { Children, UiRenderAdapter } from "../../../shared/lib/ui/renderAdapter.js";
import { terminalSegments } from "./terminalText.js";

const TOOL_ICONS: Record<AgentToolKind, string> = {
  command: "terminal", file: "diff", image: "file-media", mcp: "plug", web: "globe", step: "circle-small-filled"
};

export function commandCountLabel(count: number): string {
  return `Ran ${count} command${count === 1 ? "" : "s"}`;
}

/** Update just the children so the active summary keeps its focus and animation. */
export function renderProcessProgress<E>(
  adapter: UiRenderAdapter<E>, label: string, files = 0, commands = 0
): Children<E> {
  const parts: (E | string)[] = [label];
  if (files) parts.push(TraceDescription(adapter, [` · Edited ${files} file${files === 1 ? "" : "s"}`]));
  if (commands) parts.push(TraceDescription(adapter, [" · " + commandCountLabel(commands)]));
  return parts;
}

export function renderProcessPanel<E>(adapter: UiRenderAdapter<E>, rows: readonly E[] = []): E {
  return Trace(adapter, rows, { class: "agent-stream-panel", role: false }, "section");
}

export function renderProcessMessage<E>(
  adapter: UiRenderAdapter<E>, phase: AgentStreamEvent["phase"], content: readonly E[] = [], actions: readonly E[] = []
): { row: E; body: E } {
  const body = adapter.element("div", { class: "agent-stream-text" }, content);
  const row = TraceLine(adapter, [body, ...actions], {
    class: "agent-stream-item agent-trace-message", "data-phase": phase, role: false
  }, "section");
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
  const glyph = TraceIcon(adapter, icon, { class: `agent-trace-glyph codicon codicon-${icon}` });
  return TraceCollapsibleTrigger(adapter, [glyph, label, TraceChevron(adapter)]);
}

export function renderToolGroup<E>(
  adapter: UiRenderAdapter<E>, commands: readonly E[], title?: string
): { disclosure: E; label: E; body: E } {
  const label = TraceDescription(adapter, [title || commandCountLabel(commands.length)], { class: "agent-stream-summary-label" });
  const body = Trace(adapter, commands, { class: "agent-trace-tool-body", role: false }, "div");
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
  const summaryLabel = TraceTitle(adapter, [commandLabel(event)], { class: "agent-trace-command-label" });
  const code = adapter.element("code", {}, output);
  const body = CodeBlock(adapter, [code], { class: "terminal-output agent-trace-command-body" });
  const content = TraceCollapsibleContent(adapter, [body, ...actions], { class: "agent-trace-command-content" }, "div");
  const disclosure = TraceCollapsible(adapter, toolSummary(adapter, summaryLabel, event.toolKind), content,
    { class: "agent-trace-command" });
  return { disclosure, body, code, summaryLabel };
}
