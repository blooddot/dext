import { describe, expect, it, vi } from "vitest";
import { conversationMarkdown, conversationTitle, historyProcessCopyText, historyTranscript, historyTurnMarkdown, historyTurnTitle, renderHistoryRecord, renderHistorySession, renderHistorySessionBody, renderHistoryTurnBody } from "../src/features/conversations/presentation/historyRender.js";
import { DEFAULT_HISTORY_LIMITS, type DextHistoryRecord } from "../src/features/conversations/contracts/history.js";
import type { RuntimeResponse } from "../src/shared/contracts/types.js";
import { parseUiForm, type UiFormDefinition } from "../src/shared/ui/contracts/uiForm.js";
import { composeUiForm } from "../src/shared/ui/contracts/uiComposition.js";
import { PLAN_DOCUMENT_END, PLAN_DOCUMENT_START } from "../src/features/conversations/domain/planResponse.js";

/** Choice rows a submitted question card rendered, as [extra classes, icon]. */
function choiceRows(html: string): [string, string][] {
  return [...html.matchAll(/<li class="agent-input-choice([^"]*)"><i class="codicon codicon-([a-z]+)"/g)]
    .map((match) => [match[1]!.trim(), match[2]!]);
}

/** The rendered Process body. Its title bar also carries the copy payload, which
 * repeats the timeline text and would confuse source-order assertions. */
function processBody(html: string): string {
  const start = html.indexOf('data-turn-section="process"');
  const end = html.slice(start).search(/data-turn-section="(?:instructions|output)"/) + start;
  return html.slice(html.indexOf("</summary>", start), end);
}

describe("Dext history rendering", () => {
  it("leaves serialized replies unparsed until their turn is opened", () => {
    const output = JSON.stringify({ kind: "workflow", executions: [
      { method: { id: "ask" }, result: { kind: "chat", text: "Deferred answer" }, durationMs: 1 }
    ] });
    const turn = { id: "turn", createdAt: 1, input: "Question", output, process: [] };
    const session = { id: "session", createdAt: 1, updatedAt: 1, turns: [turn] };
    const parse = vi.spyOn(JSON, "parse");
    try {
      renderHistorySession(session, { lazy: true });
      expect(renderHistorySessionBody(session, true)).toContain("Question");
      expect(parse.mock.calls.some(([value]) => value === output)).toBe(false);
      expect(renderHistoryTurnBody(session, turn)).toContain("Deferred answer");
      expect(parse.mock.calls.some(([value]) => value === output)).toBe(true);
    } finally {
      parse.mockRestore();
    }
  });

  it("keeps the Plan label and hides the internal prompt when only legacy output identifies execution", () => {
    const output = JSON.stringify({ kind: "workflow", executions: [
      { method: { id: "plan" }, result: { kind: "chat", executePlan: true, planPath: "plans/legacy.md", text: "Done" } }
    ] });
    const turn = { id: "turn", createdAt: 1, input: "INTERNAL_PLAN_PROMPT", output, process: [] };
    const session = { id: "session", createdAt: 1, updatedAt: 1, turns: [turn] };
    const outline = renderHistorySessionBody(session, true);

    expect(outline).toContain("Plan: legacy.md");
    expect(outline).not.toContain(turn.input);
    expect(historyTurnTitle(turn)).toBe("Plan: legacy.md");
  });

  it("renders one compaction row in timeline order without replacing a same-id message", () => {
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Ask", output: "Done", process: [
      { phase: "compaction", id: "a", text: "Compacting context…", done: false },
      { phase: "message", id: "a", text: "Next message" },
      { phase: "compaction", id: "a", text: "Context compacted · 90.0% → 8.0%", replace: true, done: true }
    ] });
    const body = processBody(html);
    expect(body.match(/agent-trace-compaction/g)).toHaveLength(1);
    expect(body).not.toContain("Compacting context…");
    expect(body).toContain("Context compacted · 90.0% → 8.0%");
    expect(body.indexOf("Context compacted")).toBeLessThan(body.indexOf("Next message"));
  });
  it("uses local YYYY/MM/DD HH:mm:ss for sessions and turns in History and Markdown", () => {
    const start = new Date(2026, 11, 4, 21, 18, 25);
    const next = new Date(2026, 11, 5, 0, 5, 3);
    const turn = { id: "turn", createdAt: next.getTime(), input: "Ask", output: "Done", process: [] };
    const session = { id: "session", createdAt: start.getTime(), updatedAt: next.getTime(), turns: [turn] };

    const html = renderHistorySession(session);
    const markdown = conversationMarkdown(session);

    const sessionTime = "2026/12/04 21:18:25";
    const turnTime = "2026/12/05 00:05:03";
    expect(html).toContain(`history-session-time">${sessionTime}</span>`);
    expect(html).toContain(`history-record-time">${turnTime}</span>`);
    expect(html).toContain('title="Recorded 2026/12/05 00:05:03"');
    expect(html).not.toContain("turn-end-time");
    expect(markdown).toContain(`# Dext conversation — ${sessionTime}\n`);
    expect(markdown).toContain(`## Turn 1 — ${turnTime}\n`);
  });

  it.each([0, 4000])("shows local start and end timestamps independently of save time after %i ms", elapsed => {
    const startedAt = new Date(2026, 8, 9, 23, 59, 58).getTime();
    const endedAt = startedAt + elapsed;
    const turn = { id: "turn", createdAt: endedAt + 60000, input: "Ask", output: "Done", process: [],
      timing: { startedAt, endedAt, agentMs: elapsed, toolMs: 0, waitingMs: 0, localMs: 0 } };
    const html = renderHistoryRecord(turn);
    const markdown = conversationMarkdown({ id: "session", createdAt: startedAt, updatedAt: turn.createdAt, turns: [turn] });

    expect(html).toContain('title="Started 2026/09/09 23:59:58"');
    expect(html).toContain('history-record-time">2026/09/09 23:59:58</span>');
    expect(markdown).toContain("## Turn 1 — 2026/09/09 23:59:58");
    expect(html).toContain(elapsed ? 'title="Ended 2026-09-10 00:00:02">09/10 00:00:02</span>'
      : 'title="Ended 2026-09-09 23:59:58">09/09 23:59:58</span>');
    expect(html.includes('class="turn-metrics"')).toBe(elapsed > 0);
  });

  it("replays ordered display trees without linkifying URLs or changed paths in a script tree", () => {
    const execution = (result: RuntimeResponse["result"]): RuntimeResponse => ({
      invocation: { kind: "invocation", method: "ui.render", source: "code", arguments: [] },
      method: { id: "ui.render", title: "UI", kind: "command", source: "builtin" },
      result, durationMs: 1
    });
    const first = execution({ kind: "view", nodes: [
      { type: "Markdown", source: "Display #1 [remote name](https://example.com/private) [local name](file:///src/view.ts) `src/view.ts`" },
      { type: "Code", text: "src/view.ts" }, { type: "CodeBlock", code: "example" }
    ] });
    const second = execution({ kind: "view", nodes: [{ type: "Text", text: "Display #2" }] });
    const ordinary = execution({ kind: "ask", text: "Ordinary answer `src/view.ts`" });
    const response = { kind: "workflow", executions: [first, second, ordinary], steps: [
      { method: "ui.render", state: "success", response: first },
      { method: "stdout", state: "success", stream: { channel: "stdout", text: "Between displays" } },
      { method: "ui.render", state: "success", response: second },
      { method: "ask", state: "success", response: ordinary }
    ] };
    const record: DextHistoryRecord = {
      id: "view", createdAt: 1, input: "show", output: JSON.stringify(response), process: [], changedFiles: ["src/view.ts"]
    };
    const html = renderHistoryRecord(record, "session");
    const display = html.slice(html.indexOf("data-script-view"), html.indexOf("process-output"));
    expect(display).toContain("remote name local name <code>src/view.ts</code>");
    expect(display).toContain('title="Copy" disabled');
    expect(display).not.toMatch(/<a\b|href=|data-copy=|file:\/\/|example\.com/);
    expect(html.match(/data-script-view/g)).toHaveLength(2);
    const body = html.slice(html.indexOf('class="turn-output-body"'), html.indexOf('<table class="output-turn-changes"'));
    expect(body.match(/class="output-turn-change-link"/g)).toHaveLength(1);
    expect(body.indexOf("Display #1")).toBeLessThan(body.indexOf("Between displays"));
    expect(body.indexOf("Between displays")).toBeLessThan(body.indexOf("Display #2"));
    expect(historyTurnMarkdown(record)).toContain("Display #1 remote name local name src/view.ts");
    expect(historyTurnMarkdown(record)).not.toContain("https://example.com/private");
    const failed = { ...record, error: "Stopped <after> displays" };
    const failedHtml = renderHistoryRecord(failed, "session");
    expect(failedHtml).toMatch(/data-script-view[^]*Display #1[^]*data-script-view[^]*Display #2[^]*<pre role="alert" class="error-output">Stopped &lt;after&gt; displays/);
    expect(historyTurnMarkdown(failed)).toMatch(/### Output\n\nDisplay #1[^]*Between displays[^]*Display #2[^]*### Error\n\nStopped <after> displays/);
  });
  it("restores JSON from old raw output and serialized workflows without changing copied source", () => {
    const text = ' \r\n' + JSON.stringify({ 中文: '换行\n"引号" C:\\path **bold** <script>bad</script>' }) + '\r\n ';
    const execution: RuntimeResponse = {
      invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
      method: { id: "ask", title: "Ask", kind: "command", source: "builtin" },
      result: { kind: "ask", text }, durationMs: 1
    };
    const response = { kind: "workflow" as const, executions: [execution] };
    const base = { id: "json", createdAt: 1, input: "ask", process: [] };
    for (const record of [{ ...base, output: text }, { ...base, output: JSON.stringify(response) }, { ...base, output: "", response }]) {
      const saved = JSON.stringify(record);
      const html = renderHistoryRecord(record);
      expect(html).toContain('json-disclosure" open');
      expect(html).toContain('data-copy=" &#13;&#10;');
      expect(html).toContain('\\n');
      expect(html).not.toContain('<strong>');
      expect(html).not.toContain('<script>');
      expect(JSON.stringify(record)).toBe(saved);
      expect(renderHistoryRecord(JSON.parse(saved) as DextHistoryRecord)).toBe(html);
    }
  });
  it("omits the interaction group when a turn has no requests", () => {
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Run", output: "Done", process: [] });
    expect(html).not.toContain("agent-input-history");
  });
  it("groups distinct questions and forms by request order in one collapsed history", () => {
    const question = { id: "r", blocking: true, questions: [{ id: "q", header: "", question: "Which?", options: [] }] };
    const form = parseUiForm({ title: "Review", presentation: "dialog", fields: [] });
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", userInput: { ...question, status: "waiting" } },
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "cancelled" } },
      { phase: "input", text: "", userInput: { ...question, status: "answered", answers: { q: { answers: ["First"] } } } }
    ] });
    expect(html.match(/<details class="turn-section agent-input-history">/g)).toHaveLength(1);
    expect(html).toContain("Interactions · <span>2</span>");
    expect(html.match(/<details class="agent-input-disclosure">/g)).toHaveLength(2);
    expect(html).toMatch(/Question — Submitted.*First.*Review — Closed/s);
  });
  it("keeps an omitted optional field named toString unanswered in history", () => {
    const form = parseUiForm({ title: "Review", fields: [{ id: "toString", label: "Note", type: "input", required: false }] });
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", answers: {} } }
    ] });
    expect(html).toContain("No answer submitted");
  });
  it("restores the full read-only footer below the preview and marks the submitted action", () => {
    const form = composeUiForm({ type: "Form", title: "Review",
      children: [{ type: "ScrollArea", label: "Report", maxHeight: 360, children: [{ type: "Markdown", source: "Analysis" }] }],
      footer: [
        { type: "Button", action: "approve", label: "Approve", variant: "primary" },
        { type: "Button", action: "revise", label: "Revise <analysis>", description: "Check again" },
        { type: "Button", action: "cancel", label: "Stop review", variant: "ghost" }
      ]
    });

    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", action: "revise", answers: {} } }
    ] });

    expect(html).toContain("Submitted (Revise &lt;analysis&gt;)");
    expect(html).toMatch(/Analysis.*role="radiogroup".*aria-readonly="true".*Stop review.*Revise &lt;analysis&gt;.*Check again.*Approve/s);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toContain('role="radio" aria-checked="true"><span>Revise &lt;analysis&gt;');
    expect(html).not.toMatch(/<form|<input/);
  });
  it.each(["cancelled", "closed"] as const)("marks cancellation only for an explicit cancelled result when a dialog is %s", status => {
    const form = parseUiForm({ title: "Review", presentation: "dialog", fields: [], cancel_label: "Stop", submit_label: "Continue" });

    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status } }
    ] });

    expect(html).toContain(`role="radio" aria-checked="${status === "cancelled"}">Stop</span>`);
    expect(html).toContain('role="radio" aria-checked="false">Continue</span>');
  });
  it("keeps inline buttons in the body and omits a hidden cancel action", () => {
    const form = composeUiForm({ type: "Dialog", title: "Review",
      children: [{ type: "Button", action: "retry", label: "Try again" }],
      footer: [{ type: "Button", action: "approve", label: "Approve" }]
    });

    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", action: "approve" } }
    ] });

    expect(html.match(/Try again/g)).toHaveLength(1);
    expect(html.match(/role="radio"/g)).toHaveLength(1);
    expect(html).toContain('role="radio" aria-checked="true">Approve</span>');
  });
  it.each([
    ["Command", "git status", true],
    ["Network", "example.org", false]
  ] as const)("restores the Codex %s approval with its own layout and a copyable value", (label, value, command) => {
    const form = parseUiForm({ title: "Codex · Approve command", fields: [],
      description: `Review access.\n\n**${label}**\n\n    ${value}` });
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted" } }
    ] });
    expect(html.includes("agent-input-card command-approval")).toBe(command);
    expect(html).toContain(`data-copy="${value}`);
  });
  it("keeps submitted form details behind a disclosure", () => {
    const form = parseUiForm({ title: "Review", description: "Detailed **context**", fields: [
      { id: "notes", type: "input", label: "Notes", required: false }
    ] });
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Review", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", action: "submit", answers: {} } }
    ] });
    expect(html).toContain('<details class="agent-input-disclosure">');
    expect(html).toContain("Detailed <strong>context</strong>");
    expect(html).toContain("Notes");
  });
  it("renders the latest answer above Process without replaying editable forms or secret answers", () => {
    const question = { id: "question-1", blocking: true, questions: [{ id: "q", header: "", question: "Which <option>?", options: [] },
      { id: "secret", header: "", question: "Secret?", options: [], isSecret: true }] };
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Input", output: "Done", process: [
      { phase: "input", text: "", userInput: { ...question, status: "waiting" } },
      { phase: "input", text: "", userInput: { ...question, status: "answered", answers: { q: { answers: ["Custom <answer>"] }, secret: { answers: ["private-value"] } } } },
      { phase: "tool", text: "Tests passed" }
    ] });
    expect(html.match(/agent-input-card/g)).toHaveLength(1);
    expect(html).toContain("Which &lt;option&gt;?");
    expect(html).toContain("Custom &lt;answer&gt;");
    expect(html).not.toContain("private-value");
    expect(html).not.toContain("<form");
    expect(html.indexOf("agent-input-card")).toBeLessThan(html.indexOf('data-turn-section="process"'));
  });
  it("keeps every choice a submitted form offered, marking what was picked", () => {
    const form = parseUiForm({ title: "Question", fields: [{
      id: "where", type: "checkbox", label: "Where should the body land?",
      options: [
        { value: "index", label: "Index only", description: "Cheapest to keep in sync." },
        { value: "files", label: "Files" },
        { value: "both", label: "Both" }
      ]
    }] });
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Ask", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", action: "submit",
        answers: { where: { type: "checkbox", selected: ["index", "both"] } } } }
    ] });
    expect(html).toContain("Index only");
    expect(html).toContain("Cheapest to keep in sync.");
    expect(html).toContain("Files");
    expect(choiceRows(html)).toEqual([["selected", "check"], ["", "blank"], ["selected", "check"]]);
  });
  it("keeps a typed answer as its own selected choice beside the options it ignored", () => {
    const form = parseUiForm({ title: "Question", fields: [{
      id: "where", type: "radio", label: "Where?", allow_custom: true,
      options: [{ value: "index", label: "Index only" }, { value: "files", label: "Files" }]
    }] });
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Ask", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", action: "submit",
        answers: { where: { type: "radio", selected: [], custom: "Derive it instead" } } } }
    ] });
    expect(html).toContain("Index only");
    expect(html).toContain("Files");
    expect(html).toContain("Derive it instead");
    expect(choiceRows(html)).toEqual([["", "blank"], ["", "blank"], ["selected custom", "check"]]);
  });
  it("lists the options an Agent question offered next to the answer", () => {
    const question = { id: "question-1", blocking: true, questions: [{
      id: "q", header: "", question: "Which?", options: [{ label: "First", description: "The first one." }, { label: "Second", description: "The other one." }]
    }] };
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Input", output: "Done", process: [
      { phase: "input", text: "", userInput: { ...question, status: "answered", answers: { q: { answers: ["Second"] } } } }
    ] });
    expect(html).toContain("The first one.");
    expect(html).toContain("The other one.");
    expect(html).not.toContain("Second, ");
    expect(choiceRows(html)).toEqual([["", "blank"], ["selected", "check"]]);
  });
  it("replays each native custom answer separately and omits waiting hints and secret options", () => {
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Input", output: "Done", process: [
      { phase: "input", text: "", userInput: {
        id: "request", status: "answered", blocking: true,
        questions: [
          { id: "q", header: "", question: "Which?", multiSelect: true, options: [{ label: "First", description: "" }] },
          { id: "token", header: "", question: "Token", isSecret: true, options: [{ label: "private-option", description: "" }] }
        ],
        answers: { q: { answers: ["First", "<second>", "third"] }, token: { answers: ["private-value"] } }
      } }
    ] });

    expect(choiceRows(html)).toEqual([["selected", "check"], ["selected custom", "check"], ["selected custom", "check"]]);
    expect(html).toContain("&lt;second&gt;");
    expect(html).toContain("Answer hidden");
    expect(html).not.toMatch(/private-option|private-value|Waiting for your answer/);
  });
  it("keeps an input answer as text and a secret answer hidden", () => {
    const form: UiFormDefinition = { title: "Question", description: "", submit_label: "Submit", cancel_label: "Skip", show_cancel: true, presentation: "inline",
      actions: [{ id: "submit", label: "Submit", primary: true, requires: [] }], fields: [
        { id: "notes", type: "input", label: "Notes", required: false },
        { id: "token", type: "input", label: "Token", required: false, secret: true }
      ] };
    const html = renderHistoryRecord({ id: "turn", createdAt: 1, input: "Ask", output: "Done", process: [
      { phase: "input", text: "", uiInteraction: { sessionId: "s", turnId: "turn", requestId: "r", form, status: "submitted", action: "submit",
        answers: { notes: { type: "input", value: "Straight text" }, token: { type: "input", value: "hidden-value" } } } }
    ] });
    expect(html).toContain('<p class="agent-input-answer">Straight text</p>');
    expect(html).toContain('<p class="agent-input-answer">Answer hidden</p>');
    expect(html).not.toContain("hidden-value");
    expect(html).not.toContain("<ul");
  });
  it.each([undefined, "Cancelled", "Agent failed"])("hides internal Plan input with execution metadata (%s)", (error) => {
    const record: DextHistoryRecord = {
      id: "build", createdAt: 1, input: "INTERNAL_PLAN_PROMPT", process: [], output: "Finished",
      mode: "plan", executePlan: true, planPath: "plans/build.plan.md", ...(error ? { error } : {})
    };
    const html = renderHistoryRecord(record);
    expect(html).not.toContain("INTERNAL_PLAN_PROMPT");
    expect(html).not.toContain("<span>Input</span>");
    expect(html).toContain("Plan: build.plan.md");
    expect(html).toContain('<span class="output-turn-title-name">Plan: build.plan.md</span>');
    expect(html).toContain(`<span class="plan-status">${error ? "Failed" : "Incomplete"}</span>`);
    expect(html).toContain(error ?? "Finished");
  });

  it.each([false, true])("links a saved command inside its Process row (solo=%s)", solo => {
    const record: DextHistoryRecord = {
      id: "turn", createdAt: 1, input: "prompt", output: "answer", error: "error preview",
      process: [{ phase: "tool", text: "command preview", solo }],
      spillPath: "/tmp/overflow.txt", spillLines: { 0: 0, error: 12 }
    };

    const html = renderHistoryRecord(record, "session");
    const output = html.indexOf('data-turn-section="output"');
    expect(html.slice(0, output)).toContain('data-spill-line="0">Open command output</button>');
    expect(html.slice(output)).toContain('data-spill-line="12">Open full error</button>');
    expect(html.slice(output)).not.toContain("Open command output");
    expect(html).not.toContain("Open saved turn text");
  });

  it.each([
    ["agent", "Agent"], ["ask", "Ask"], ["plan", "Plan"], ["code", "Code"], [undefined, "Unknown"]
  ] as const)("shows the recorded input mode %s without repeating the prompt", (mode, label) => {
    const turn: DextHistoryRecord = { id: "turn", createdAt: 1, input: "prompt", output: "answer", process: [], ...(mode ? { mode } : {}) };
    const html = renderHistoryRecord(turn, "session");
    const summary = html.slice(0, html.indexOf("</summary>"));
    // The prompt is the row label itself, so it is rendered once inside it.
    expect(summary).toContain(`<span class="output-turn-title${mode === "code" ? " code-prompt" : ""}"><span class="output-turn-title-name" hidden>prompt</span><span class="output-turn-prompt">prompt</span></span><span class="turn-mode" data-mode="${mode ?? "unknown"}"`);
    expect(summary).toContain(`>${label}</span>`);
    if (!mode) expect(summary).toContain("Mode was not recorded for this turn");
    const body = html.slice(html.indexOf("</summary>"));
    expect(body).not.toContain("prompt");
    expect(historyTurnMarkdown(turn)).toContain("### Input\n\nprompt");
  });

  it("provides turn actions with both identifiers, including in lazily loaded session bodies", () => {
    const turn: DextHistoryRecord = { id: "turn-2", createdAt: 2, input: "question", output: "answer", process: [] };
    const html = renderHistoryRecord(turn, "session-1");
    const summary = html.slice(0, html.indexOf("</summary>"));
    const actions = [...summary.matchAll(/<button[^>]*data-history-command="([^"]+)"[^>]*>/g)];
    expect(actions.map((match) => match[1])).toEqual([
      "dext.history.copyTurnInput", "dext.history.forkFromTurn", "dext.history.addTurnToDext", "dext.history.copyTurn", "dext.history.deleteTurn"
    ]);
    for (const [button] of actions) {
      expect(button).toContain('data-session-id="session-1"');
      expect(button).toContain('data-turn-id="turn-2"');
    }
    expect(summary).not.toContain("Rename turn");
    expect(renderHistoryRecord(turn)).not.toContain("data-history-command");
    const spilled = renderHistoryRecord({ ...turn, spillPath: "/tmp/overflow.txt" }, "session-1");
    const spilledActions = [...spilled.slice(0, spilled.indexOf("</summary>")).matchAll(/data-history-command="([^"]+)"/g)].map((match) => match[1]);
    // Older turns still open their unindexed file from the turn toolbar.
    expect(spilledActions).toEqual(["dext.history.openSpill", ...actions.map((match) => match[1])]);
    const sessionHtml = renderHistorySession({ id: "session-1", createdAt: 2, updatedAt: 2, turns: [turn] });
    const sessionSummary = sessionHtml.slice(0, sessionHtml.indexOf("</summary>"));
    // Both copy-as-Markdown actions share one glyph.
    expect(sessionSummary).toMatch(/data-history-command="dext.history.copyConversation"[^>]*><i class="codicon codicon-markdown"/);
    expect([...sessionSummary.matchAll(/data-history-command="([^"]+)"/g)].map((match) => match[1])).toEqual([
      "dext.history.continueConversation", "dext.history.renameConversation", "dext.history.forkConversation",
      "dext.history.addConversationToDext", "dext.history.copyConversation", "dext.history.changes", "dext.history.export", "dext.history.summarize",
      "dext.history.addFavorite", "dext.history.archiveConversation", "dext.history.deleteConversation"
    ]);
  });

  it.each([{ changedFiles: [] }, { changedFiles: ["src/a.ts"] }])("keeps Diff off the turn toolbar for $changedFiles", ({ changedFiles }) => {
    const turn = { id: "turn", createdAt: 1, input: "Ask", output: "Done", process: [], changedFiles };
    const html = renderHistoryRecord(turn, "session");
    expect(html.slice(0, html.indexOf("</summary>"))).not.toContain("dext.history.openTurnDiff");
  });

  it("renders a file link and a dedicated Diff button for each changed file", () => {
    const turn: DextHistoryRecord = {
      id: "turn-2", createdAt: 2, input: "fix docs", output: "answer", changedFiles: ["docs/workflows.md", "src/a.ts"],
      process: [{ phase: "message", text: "Updated docs/workflows.md and the helper." }]
    };
    const html = renderHistoryRecord(turn, "session-1");
    const rows = [...html.matchAll(/<tr class="output-turn-change">([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
    const expectedRows = [
      ["docs/workflows.md", "Updated docs/workflows.md and the helper."],
      ["src/a.ts", "no stated reason"]
    ];
    expect(rows).toHaveLength(expectedRows.length);
    expectedRows.forEach(([path, reason], index) => {
      expect(rows[index]).toContain(`<a class="output-turn-change-link" href="#" data-open-file-reference="${path}" title="${path} — ${reason}">${path}</a>`);
      expect(rows[index]).toContain(`<td class="output-turn-change-reason">${reason}</td>`);
      expect(rows[index]).toMatch(/<td class="output-turn-change-diff"><button[^>]*data-history-command="dext.history.openTurnDiff"/);
      expect(rows[index]).toContain(`data-session-id="session-1" data-turn-id="turn-2" data-turn-path="${path}"`);
    });
    expect(html).toContain('<details class="turn-section" data-turn-section="changes"><summary>');
    expect(html).toContain('Changed files · <span>2</span>');
    expect(html).toContain('<table class="output-turn-changes"><thead><tr><th>File</th><th>Change</th><th>Diff</th><th aria-label="Add to Input"></th></tr></thead><tbody>');
    // Each row offers its changed lines as an Input reference.
    expect(html).toMatch(/<td class="output-turn-change-actions"><button[^>]*title="Add this file&#39;s lines to Input"[^>]*class="output-turn-change-add icon-button compact"/);
    expect(html).toContain('data-history-command="dext.history.addTurnChangeToDext"');
    expect(html.indexOf('class="output-turn-changes"')).toBeGreaterThan(html.indexOf('data-turn-section="process"'));
    expect(html.indexOf('data-turn-section="changes"')).toBeGreaterThan(html.indexOf('data-turn-section="output"'));
    // No table for a turn without changed files, and no reason leaks into the copied text.
    const withoutFiles: DextHistoryRecord = { id: turn.id, createdAt: turn.createdAt, input: turn.input, output: turn.output, process: turn.process };
    const empty = renderHistoryRecord(withoutFiles, "session-1");
    expect(empty).not.toContain('data-turn-section="changes"');
    expect(empty).not.toContain("output-turn-changes");
    expect(historyTurnMarkdown(turn)).not.toContain("no stated reason");
  });

  it("links unique inline path mentions to the file and preserves existing links", () => {
    const record: DextHistoryRecord = {
      id: "turn-3", createdAt: 3, input: "agent(input=\"fix\")", output: "", changedFiles: ["docs/workflows.md", "src/features/conversations/presentation/historyRender.ts"], process: [],
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "agent", source: "code", arguments: [] },
          method: { id: "agent", title: "Agent", kind: "command", source: "builtin" },
          result: { kind: "agent", text: "Edited `docs/workflows.md`, `presentation/historyRender.ts` and `src/other.ts`.\n\nSee [`docs/workflows.md`](https://example.com/docs)." },
          durationMs: 1
        }]
      }
    };
    const html = renderHistoryRecord(record, "session-1");
    expect(html).toMatch(/data-open-file-reference="docs\/workflows.md"[^>]*><code>docs\/workflows.md<\/code><\/a>/);
    // A path the answer abbreviates to its tail still opens the file it changed.
    expect(html).toMatch(/data-open-file-reference="src\/features\/conversations\/presentation\/historyRender.ts"[^>]*><code>presentation\/historyRender.ts<\/code><\/a>/);
    expect(html).toContain("<code>src/other.ts</code>");
    expect(html).toMatch(/<a href="https:\/\/example.com\/docs"[^>]*><code>docs\/workflows.md<\/code><\/a>/);
  });

  it("renders an escaped custom turn title without renaming the parent or changing the copied input", () => {
    const turn: DextHistoryRecord = { id: "turn-1", title: '<New & "name">', createdAt: 1, input: "original question", output: "answer", process: [] };
    const html = renderHistorySession({ id: "session-1", createdAt: 1, updatedAt: 1, turns: [turn] });
    expect(html).toContain('class="output-turn-title"><span class="output-turn-title-name">&lt;New &amp; &quot;name&quot;&gt;</span><span class="output-turn-prompt">original question</span>');
    expect(html.slice(html.lastIndexOf("</summary>"))).not.toContain("original question");
    expect(historyTurnTitle(turn)).toBe(turn.title);
    expect(historyTurnTitle({ ...turn, title: "" })).toBe("original question");
    expect(historyTurnMarkdown(turn, 2)).toContain("## Turn 3");
    expect(historyTurnMarkdown(turn)).toContain("### Input\n\noriginal question");
    expect(historyTurnMarkdown(turn)).toContain("### Output\n\nanswer");
  });

  it("renders ANSI terminal colors and strips cursor control sequences", () => {
    const red = String.fromCharCode(27) + "[31mred" + String.fromCharCode(27) + "[0m";
    const html = processBody(renderHistoryRecord({
      id: "turn", input: "", output: "", createdAt: 1,
      process: [{ phase: "tool", title: "Run", text: `before\r${red}\nnext` }]
    }));
    expect(html).toContain('<span class="ansi-red">red</span>');
    // A carriage return rewrites the current terminal line, so the prefix is
    // replaced by the colored output.
    expect(html).not.toContain("before");
    expect(html).toContain("next");
    expect(html).not.toContain(String.fromCharCode(27));
  });

  it("adds fallback emphasis when a non-TTY command emits plain output", () => {
    const html = processBody(renderHistoryRecord({
      id: "turn", input: "", output: "", createdAt: 1,
      process: [{ phase: "tool", title: "Run", text: "RUN v4.1.10\nTest Files  1 passed (1)\nerror: failed" }]
    }));
    expect(html).toContain('<span class="ansi-bright-blue">RUN v4.1.10</span>');
    expect(html).toContain('<span class="ansi-green">Test Files  1 passed (1)</span>');
    expect(html).toContain('<span class="ansi-red">error: failed</span>');
  });

  it("keeps a terminal result's streams out of history Output", () => {
    const record: DextHistoryRecord = {
      id: "terminal-ansi",
      createdAt: 1,
      input: "terminal(command=\"npm test\")",
      process: [],
      output: "",
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "terminal", source: "code", arguments: [] },
          method: { id: "terminal", title: "Terminal", kind: "command", source: "builtin" },
          result: { kind: "terminal", command: "npm test", cwd: ".", stdout: "\u001b[32mok\u001b[0m", stderr: "failed", status: "failed", exit_code: 1, duration_ms: 1 },
          durationMs: 1
        }]
      }
    };
    const html = renderHistoryRecord(record);
    expect(html).not.toContain('<section class="execution-result"></section>');
    expect(html).not.toContain('class="ansi-green"');
    expect(html).not.toContain('terminal-stderr');
  });

  it("keeps a quiet step out of history Output", () => {
    const record: DextHistoryRecord = {
      id: "quiet-step",
      createdAt: 1,
      input: "ask(\"judge\")",
      process: [],
      output: "",
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
          method: { id: "ask", title: "Ask", kind: "command", source: "builtin" },
          result: { kind: "ask", text: "judged" },
          durationMs: 1
        }],
        steps: [{
          method: "ask",
          state: "success",
          quiet: true,
          response: {
            invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
            method: { id: "ask", title: "Ask", kind: "command", source: "builtin" },
            result: { kind: "ask", text: "judged" },
            durationMs: 1
          }
        }]
      }
    };
    const html = renderHistoryRecord(record);
    expect(html).not.toContain("judged");
    expect(historyTurnMarkdown(record)).not.toContain("judged");
    expect(html).not.toContain('<section class="execution-result">');
  });

  it("renders structured output instead of a raw workflow JSON block", () => {
    const record: DextHistoryRecord = {
      id: "1",
      createdAt: 1,
      input: 'ask(input="hello")',
      process: [{ phase: "reasoning", text: "Consider context" }],
      output: JSON.stringify({ kind: "workflow" }),
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
          method: { id: "ask", title: "Ask", kind: "command", source: "builtin" },
          result: { kind: "ask", text: "hello" },
          durationMs: 10
        }]
      }
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain('class="execution-result"');
    expect(html).toContain("Consider context");
    expect(html).toContain("hello");
    expect(html).not.toContain('&quot;kind&quot;: &quot;workflow&quot;');
  });

  it("shows measured timing and provider details separately from the copied answer", () => {
    const record: DextHistoryRecord = {
      id: "metrics", createdAt: 1, input: "review", output: "done",
      timing: { model: "<mock>", localMs: 100, toolMs: 600, waitingMs: 200, agentMs: 100, firstTextMs: 50 },
      process: [{ phase: "status", text: "", usage: { inputTokens: 1250, cachedInputTokens: 500, cacheWriteTokens: 0,
        outputTokens: 150, reasoningTokens: 35, contextTokens: 200, contextWindowTokens: 1000 } }]
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain("600ms · 60%");
    expect(html).toContain("First text</span><strong>50ms</strong>");
    expect(html).not.toContain("First response");
    expect(html).toContain("1,400");
    expect(html).toContain("Cache write");
    expect(html).toContain("20% context");
    expect(html).toContain("&lt;mock&gt;");
    expect(html).not.toContain("Estimated cost");
    expect(html).not.toContain("Compactions");
    expect(html).not.toContain("Context compaction");
    expect(historyTurnMarkdown(record)).not.toContain("Time breakdown");
  });

  it("shows the count without an invented duration or comparison when only completion was reported", () => {
    const html = renderHistoryRecord({ id: "only", createdAt: 1, input: "ask", output: "done", process: [],
      timing: { agentMs: 500, toolMs: 0, waitingMs: 0, localMs: 0, compactions: { timed: 0, ms: 0, completed: [{}] } }
    });
    expect(html).toContain("Compactions</span><strong>1</strong>");
    expect(html).not.toContain("Context compaction");
    expect(html).not.toContain("#1");
  });

  it("splits measured agent time and lists paired compaction results by completion number", () => {
    const html = renderHistoryRecord({ id: "stats", createdAt: 1, input: "ask", output: "done", process: [],
      timing: { agentMs: 12000, startupMs: 1000, toolMs: 0, waitingMs: 0, localMs: 0,
        compactions: { timed: 2, ms: 3500, completed: [
          { before: 947, after: 112, window: 1000 }, {}, { before: 80000, after: 10000, estimated: true }
        ] } }
    });
    expect(html).toContain("Agent execution</span><strong>7.5s</strong>");
    expect(html).toContain("Context compaction (2)</span><strong>3.5s</strong>");
    expect(html).toContain("Compactions</span><strong>3</strong>");
    expect(html).toContain("#1</span><strong>94.7% → 11.2%</strong>");
    expect(html).not.toContain("#2</span>");
    expect(html).toContain("#3</span><strong>80,000 → ≈10,000 tokens</strong>");
  });

  it("shows Code agent calls and separates local initialization, script and result processing", () => {
    const html = renderHistoryRecord({
      id: "code", createdAt: 1, input: "code", output: "done", process: [],
      timing: {
        agentMs: 200, startupMs: 50, agentCalls: 2, toolMs: 0, waitingMs: 0,
        localMs: 60, local: { initialization: 10, script: 30, result: 20 }
      }
    });
    for (const label of ["Agent startup", "Agent execution", "Agent calls", "Code initialization", "Script execution", "Result processing"]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain("Agent rounds");
    expect(html).not.toContain("Elapsed from turn start");
  });

  it("renders timing groups and escaped tool labels only in turn details", () => {
    const record: DextHistoryRecord = {
      id: "detailed", createdAt: 1, input: "time", output: "answer", process: [],
      timing: {
        agentMs: 200, toolMs: 650, waitingMs: 149, localMs: 1,
        startupMs: 50, firstResponseMs: 70, firstTextMs: 90, finalAnswerMs: 80, rounds: 1,
        waits: { approval: 149 }, local: { changes: 1 },
        tools: { peak: 2, groups: { command: { calls: 2, ms: 900 } }, slowest: [{ label: "<script>demo</script>", ms: 500 }] }
      }
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain("Tool execution accounts for 65%");
    const agentDetails = html.split('data-metric="agent"')[1]?.split("</details>")[0];
    expect(agentDetails).toContain("Elapsed from turn start");
    expect(agentDetails).toContain("First response</span><strong>70ms</strong>");
    expect(agentDetails).toContain("First text</span><strong>90ms</strong>");
    expect(html).toContain("Agent startup");
    expect(html).toContain("Commands (2)");
    expect(html).toContain("Parallel calls overlap");
    expect(html).toContain("&lt;script&gt;demo&lt;/script&gt;");
    expect(html).toContain("Permission approval");
    expect(html).toContain("Change detection");
    expect(html).toContain("Final answer stream");
    expect(historyTurnMarkdown(record)).not.toContain("demo");
  });

  it("keeps elapsed time in Process and leaves Output to its result body", () => {
    const record: DextHistoryRecord = {
      id: "timing", createdAt: 1, input: "ask(input=\"hello\")",
      process: [{ phase: "status", text: "", usage: { totalTokens: 1_234 } }], output: "",
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
          method: { id: "ask", title: "Ask", kind: "command", source: "builtin" },
          result: { kind: "ask", text: "hello" }, durationMs: 1_234
        }]
      }
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain('Worked 1s234ms');
    expect(html.match(/1\.2k tokens/g)).toHaveLength(1);
    expect(html.slice(html.indexOf('class="turn-metrics"'))).toContain('1.2k tokens');
    expect(html).toContain('class="turn-metrics"');
    const output = html.slice(html.indexOf('data-turn-section="output"'), html.indexOf('<details class="turn-metrics"'));
    expect(output).not.toContain("1s234ms");
    expect(output).not.toContain("tokens");
    // Output has no head of its own; the copy control floats over the answer.
    expect(output).not.toContain("<summary");
    expect(output).toContain('data-copy="hello"');
    expect(output.match(/data-copy="hello"/g)).toHaveLength(1);
  });

  it("recovers structured data from legacy JSON history records", () => {
    const record: DextHistoryRecord = {
      id: "legacy",
      createdAt: 1,
      input: 'print(text="old")',
      process: [],
      output: JSON.stringify({
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "print", source: "code", arguments: [] },
          method: { id: "print", title: "Print", kind: "command", source: "builtin" },
          result: { kind: "print", text: "old" },
          durationMs: 2
        }]
      })
    };
    expect(renderHistoryRecord(record)).toContain("old");
  });

  it("places a turn timestamp after its summary content", () => {
    const record: DextHistoryRecord = {
      id: "timestamp-order",
      createdAt: 1,
      input: 'ask(input="hello")',
      process: [],
      output: ""
    };

    const html = renderHistoryRecord(record);
    const summary = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));
    expect(summary.indexOf('class="history-summary-input"')).toBeLessThan(summary.indexOf("history-record-time"));
  });

  it("renders UI results so selections and confirmations are visible in history", () => {
    const record: DextHistoryRecord = {
      id: "ui-result",
      createdAt: 1,
      input: 'choice = ui.radio(label="Pick", options=["one", "two"])',
      process: [],
      output: "",
      response: {
        kind: "workflow",
        executions: [
          {
            invocation: { kind: "invocation", method: "ui.radio", source: "code", arguments: [] },
            method: { id: "ui.radio", title: "Radio", kind: "command", source: "builtin" },
            result: { kind: "ui", type: "radio", selected: ["two"] },
            durationMs: 1
          },
          {
            invocation: { kind: "invocation", method: "ui.confirm", source: "code", arguments: [] },
            method: { id: "ui.confirm", title: "Confirm", kind: "command", source: "builtin" },
            result: { kind: "ui", type: "confirm", confirmed: false },
            durationMs: 1
          }
        ]
      }
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain("two");
    expect(html).toContain("Cancelled");
  });

  it("renders Codex progress messages inline in the process timeline", () => {
    const record: DextHistoryRecord = {
      id: "progress",
      createdAt: 1,
      input: "code.explain(target=ref.selection)",
      process: [{ phase: "message", text: "I will inspect the selected implementation first." }],
      output: ""
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain('class="agent-stream-item agent-trace-message"');
    expect(html).toContain("I will inspect the selected implementation first.");
    expect(html).not.toContain("data-process-view");
  });

  it("keeps a persisted Plan document out of restored history Process", () => {
    const record: DextHistoryRecord = {
      id: "plan-trace",
      createdAt: 1,
      mode: "plan",
      input: "plan a migration",
      process: [{ phase: "message", id: "plan-1", replace: true, text: `Brief.\n${PLAN_DOCUMENT_START}\n# Full plan\n${PLAN_DOCUMENT_END}` }],
      output: "Brief."
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain("Brief.");
    expect(html).not.toContain("dext-plan");
    expect(html).not.toContain("Full plan");
    const markdown = historyTurnMarkdown(record);
    expect(markdown).not.toContain("Full plan");
    expect(markdown).not.toContain("### Process");
    expect(markdown).toContain("### Output\n\nBrief.");
  });

  it("uses Markdown paragraph and line-break rules for history Process messages", () => {
    const record: DextHistoryRecord = {
      id: "process-markdown-breaks",
      createdAt: 1,
      input: "agent(input=\"summarize\")",
      process: [{ phase: "message", text: "First line\nsecond line\n\n- one\n- two" }],
      output: ""
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain('class="agent-stream-text"><div class="markdown-body"');
    expect(html).toContain("<p>First line<br>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>one</li>");
  });

  it("keeps agent dialogue and expandable command details in the same process timeline", () => {
    const record: DextHistoryRecord = {
      id: "work-log",
      createdAt: 1,
      input: 'agent(input="Inspect this")',
      process: [
        { phase: "message", group: "work-log", text: "Inspecting the workspace" },
        { phase: "reasoning", text: "   " },
        { phase: "tool", group: "work-log", title: "git status", text: "git status" }
      ],
      output: ""
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain("Inspecting the workspace");
    expect(html).toMatch(/data-process-view="text"[^>]*>Text<\/button>/);
    expect(html).not.toContain('data-phase="reasoning"');
    expect(html).toContain('data-copy-text="Inspecting the workspace"');
    expect(html).toContain("git status");
    expect(html).not.toContain("Ran 1 command");
    expect(historyTurnMarkdown(record).match(/git status/g)).toHaveLength(1);
    expect(html).toContain('class="agent-stream-item agent-trace-message"');
    expect(html).toContain('<details class="agent-trace-command">');
    expect(html).not.toContain('class="agent-trace-tool-body"');
  });

  it("keeps user instructions in Text copy order while omitting other standalone steps and commands", () => {
    const turn: DextHistoryRecord = {
      id: "steered", createdAt: 1, input: "Check", output: "",
      process: [
        { phase: "message", text: "Adding four signatures" },
        { phase: "tool", toolKind: "step", solo: true, title: "MCP server", text: "Connected" },
        { phase: "tool", toolKind: "step", solo: true, title: "User instruction", text: "Keep three" },
        { phase: "tool", toolKind: "command", solo: true, title: "User instruction", text: "Command output" },
        { phase: "message", text: "Removed the fourth" }
      ]
    };

    const text = historyProcessCopyText(turn, true);

    expect(text).toBe("Adding four signatures\n\nUser instruction\nKeep three\n\nRemoved the fourth");
  });

  it("renders references only in user instructions and copies the original tokens", () => {
    const attachment = ".dext-global/attachments/0123456789abcdef01234567.png";
    const text = `@${attachment} 参考 <示例>\n@src/view.ts#L4,1-L8,2`;
    const turn: DextHistoryRecord = {
      id: "steered", createdAt: 1, input: "Check", output: "",
      process: [
        { phase: "tool", toolKind: "step", solo: true, title: "User instruction", text },
        { phase: "tool", toolKind: "command", solo: true, title: "User instruction", text }
      ]
    };

    const body = processBody(renderHistoryRecord(turn));

    expect(body.match(/class="attachment-chip turn-prompt-reference"/g)).toHaveLength(2);
    expect(body).toContain(`data-open-file-reference="${attachment}"`);
    expect(body).toContain('data-open-file-reference="src/view.ts#L4,1-L8,2"');
    expect(body).toContain("</span> 参考 &lt;示例&gt;\n");
    expect(body).toContain(`<code>@${attachment} 参考 &lt;示例&gt;\n@src/view.ts#L4,1-L8,2</code>`);
    expect(historyProcessCopyText(turn, true)).toBe(`User instruction\n${text}`);
  });

  it("copies command titles with their output and keeps commands with no output", () => {
    const turn: DextHistoryRecord = {
      id: "tools", createdAt: 1, input: "Check", output: "Done",
      process: [
        { phase: "message", id: "shared", text: "Checking" },
        { phase: "tool", id: "shared", title: "git status", text: "" },
        { phase: "tool", id: "shared", text: "clean" },
        { phase: "tool", title: "git diff", text: "" }
      ]
    };

    const html = renderHistoryRecord(turn);
    const markdown = historyTurnMarkdown(turn);

    expect(html).toContain('data-copy="Checking&#10;&#10;git status&#10;clean&#10;&#10;git diff"');
    expect(markdown).toContain("### Process\n\nChecking\n\ngit status\nclean\n\ngit diff\n\n### Output");
  });

  it.each(["", "partial"])("copies the failure along with preceding output (%s) without repeating the Markdown error", (text) => {
    const turn: DextHistoryRecord = {
      id: "error", createdAt: 1, input: "Run", output: "", process: [], error: "Stopped"
    };
    if (text) turn.response = { kind: "workflow", executions: [], steps: [
      { method: "stdout", state: "success", stream: { channel: "stdout", text } }
    ] };

    const html = renderHistoryRecord(turn);
    const markdown = historyTurnMarkdown(turn);

    const copy = html.match(/<button\b[^>]*title="Copy output"[^>]*>/)?.[0];
    expect(copy).toContain(`data-copy="${text ? "partial&#10;&#10;" : ""}Stopped"`);
    expect(markdown.match(/Stopped/g)).toHaveLength(1);
    expect(markdown).toContain("### Error\n\nStopped");
  });

  it("rejoins a named tool group across messages without absorbing a solo step", () => {
    const record: DextHistoryRecord = {
      id: "interleaved", createdAt: 1, input: "", output: "",
      process: [
        { phase: "tool", groupId: "g", groupLabel: "Initial", title: "Alpha", text: "one" },
        { phase: "message", text: "Inspecting the screenshot" },
        { phase: "tool", solo: true, groupId: "g", toolKind: "image", title: "Screenshot", text: "image" },
        { phase: "tool", groupId: "g", groupLabel: "Checks <2>", title: "Beta", text: "two" }
      ]
    };

    const body = processBody(renderHistoryRecord(record));

    expect(body.match(/class="agent-trace-tool-body"/g)).toHaveLength(1);
    expect(body.match(/class="agent-trace-command"/g)).toHaveLength(3);
    expect(body).toContain("Checks &lt;2&gt;");
    expect(body).not.toContain("Initial");
    expect(body).toContain("codicon-file-media");
    expect(body).toMatch(/Alpha[\s\S]*Beta[\s\S]*Inspecting the screenshot[\s\S]*Screenshot/);
  });

  it("groups consecutive commands without moving them across process messages", () => {
    const record: DextHistoryRecord = {
      id: "grouped-process-commands",
      createdAt: 1,
      input: 'agent(input="update greeting")',
      process: [
        { phase: "reasoning", text: "Inspect the current implementation" },
        { phase: "tool", title: "rg greeting", text: "rg greeting" },
        { phase: "tool", title: "Get-Content greeting.ts", text: "Get-Content greeting.ts" },
        { phase: "message", text: "Apply the smallest change" },
        { phase: "tool", title: "npm test", text: "npm test" }
      ],
      output: ""
    };

    const html = renderHistoryRecord(record);
    const body = processBody(html);
    expect(html).toContain("Ran 2 commands");
    expect(html).toContain('class="agent-trace-tool-body"');
    expect(body.indexOf("Inspect the current implementation")).toBeLessThan(body.indexOf("Ran 2 commands"));
    expect(body.indexOf("Ran 2 commands")).toBeLessThan(body.indexOf("Apply the smallest change"));
    expect(body.indexOf("Apply the smallest change")).toBeLessThan(body.indexOf("npm test"));
  });

  it("reproduces the step grouping an agent reported instead of regrouping by arrival", () => {
    const grouped = (groupId: string, title: string) => ({
      phase: "tool" as const,
      group: "work-log" as const,
      groupId,
      groupLabel: groupId === "g0" ? "运行了 2 条命令" : "已编辑 1 个文件 · 运行了 1 条命令",
      toolKind: "command" as const,
      title,
      text: title
    });
    const record: DextHistoryRecord = {
      id: "reported-groups",
      createdAt: 1,
      input: 'agent(input="fix layout")',
      process: [
        { phase: "message", group: "work-log", text: "Locating the selector" },
        grouped("g0", "rg selector"),
        grouped("g0", "rg fallback"),
        { phase: "tool", group: "work-log", toolKind: "image", solo: true, title: "已查看 shot.png", text: "已查看 shot.png" },
        { phase: "message", group: "work-log", text: "Applying the fix" },
        grouped("g1", "npm test")
      ],
      output: ""
    };

    const html = renderHistoryRecord(record);
    const body = processBody(html);
    expect(html).toContain("运行了 2 条命令");
    expect(html).toContain("已编辑 1 个文件 · 运行了 1 条命令");
    expect(html).not.toContain("Ran 2 commands");
    // The standalone step keeps its own row rather than joining a group.
    expect(html).toContain('class="agent-trace-command"');
    expect(body.indexOf("运行了 2 条命令")).toBeLessThan(body.indexOf("已查看 shot.png"));
    expect(body.indexOf("已查看 shot.png")).toBeLessThan(body.indexOf("Applying the fix"));
    expect(body.indexOf("Applying the fix")).toBeLessThan(body.indexOf("npm test"));
  });

  it("preserves the arrival order of thoughts and commands", () => {
    const record: DextHistoryRecord = {
      id: "interleaved-process",
      createdAt: 1,
      input: 'agent(input="update greeting")',
      process: [
        { phase: "reasoning", text: "Inspect the current implementation" },
        { phase: "tool", title: "rg greeting", text: "rg greeting" },
        { phase: "message", text: "Apply the smallest change" }
      ],
      output: ""
    };

    const html = renderHistoryRecord(record);
    expect(html.indexOf("Inspect the current implementation")).toBeLessThan(html.indexOf("rg greeting"));
    expect(html.indexOf("rg greeting")).toBeLessThan(html.indexOf("Apply the smallest change"));
  });

  it("keeps legacy patch copy data without rendering diff layouts", () => {
    const structured = JSON.stringify({
      kind: "patch",
      title: "Complete hello_world",
      changes: [{
        uri: "target-1/temp.py",
        before: "def hello_world():\n    pass",
        after: 'def hello_world():\n    return "hello world"'
      }]
    });
    const record: DextHistoryRecord = {
      id: "structured-patch",
      createdAt: 1,
      input: "agent(input=\"complete it\", apply=False)",
      process: [{ phase: "message", text: structured }],
      output: ""
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain("target-1/temp.py");
    expect(html).toContain("def hello_world():");
    expect(html).toContain('return &quot;hello world&quot;');
    expect(html).not.toContain('data-diff-mode="inline"');
    expect(html).not.toContain('data-diff-mode="split"');
    expect(html).not.toContain("diff-inline");
    expect(html).not.toContain("diff-split");
  });

  it("marks a legacy agent result patch ignored in history", () => {
    const record: DextHistoryRecord = {
      id: "agent-patch",
      createdAt: 1,
      input: "agent(input=\"update greeting\")",
      process: [],
      output: "",
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "agent", source: "code", arguments: [] },
          method: { id: "agent", title: "Agent", kind: "command", source: "builtin" },
          result: {
            kind: "agent",
            text: "Applied the change.",
            patch: {
              kind: "patch",
              title: "Update greeting",
              changes: [{ uri: "file:///workspace/greeting.ts", before: "export const greeting = 'hi';", after: "export const greeting = 'hello';" }]
            }
          },
          durationMs: 10
        }]
      }
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain("Legacy patch ignored");
    expect(historyTurnMarkdown(record)).toContain("Legacy patch ignored");
    expect(html).not.toContain("data-diff-mode=\"split\"");
    expect(html).not.toContain("export const greeting");
  });

  it("uses compact durations in history summaries and executions", () => {
    const record: DextHistoryRecord = {
      id: "duration",
      createdAt: 1,
      input: 'ask(input="hello")',
      process: [],
      output: "",
      response: {
        kind: "workflow",
        executions: [{
          invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
          method: { id: "ask", title: "Ask", kind: "command", source: "builtin" },
          result: { kind: "ask", text: "hello" },
          durationMs: 40_499
        }]
      }
    };

    const html = renderHistoryRecord(record);
    expect(html).toContain("40s499ms");
    expect(html).not.toContain("40499 ms");
  });

  it("renders reference tokens as their readable labels in the row title", () => {
    const record: DextHistoryRecord = {
      id: "reference", createdAt: 1, input: 'agent(input="Explain @src/pathx.py#L55,1-L66,32")', process: [], output: ""
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain("agent(input=&quot;Explain pathx.py 55-66&quot;)");
    // The prompt itself keeps a clickable chip with the same readable label.
    expect(html).toContain('class="attachment-chip turn-prompt-reference"');
    expect(html).toContain('data-open-file-reference="src/pathx.py#L55,1-L66,32"');
    expect(historyTurnMarkdown(record)).toContain(record.input);
  });

  it("renders a quoted answer as a preview without opening its contents as files", () => {
    const input = "```dext-output\n回答 <example>\n@src/inner.ts\n```";
    const turn = { id: "quote", createdAt: 1, input, output: "Done", process: [] };

    const html = renderHistoryRecord(turn);

    expect(html).toContain("Output · 回答 &lt;example&gt; @src/inner.ts");
    expect(html).not.toContain("data-open-file-reference");
    expect(historyTurnMarkdown(turn)).toContain(input);
  });

  it("keeps the actual review selection and file references when exporting a turn", () => {
    const input = ["```dext-review before src/old/view.ts#L4,1-L4,9", "old text", "```", "Compare @src/new/view.ts#L4,1-L4,9"].join("\n");
    const turn = { id: "review", createdAt: 1, input, output: "Done", process: [] };
    const session = { id: "session", createdAt: 1, updatedAt: 1, turns: [turn] };

    expect(historyTranscript(session, turn)).toContain(input);
    expect(conversationMarkdown(session)).toContain(input);
  });

  it("keeps ordinary prose and attachment references readable without syntax highlighting", () => {
    const record: DextHistoryRecord = {
      id: "plain-prose", createdAt: 1,
      input: "@.dext-global/attachments/0123456789abcdef01234567.png 还有Build按钮要不要改成plan的主题色（深金色）?",
      process: [], output: ""
    };
    const html = renderHistoryRecord(record);
    expect(html).toContain("0123456789abcdef01234567.png 还有Build按钮要不要改成plan的主题色");
    expect(html).not.toContain("tok-variableName");
    expect(html).not.toContain("tok-keyword");
  });

  it("renders trailing-slash directory references as their folder name", () => {
    const record: DextHistoryRecord = {
      id: "directory-reference", createdAt: 1, input: 'ask(input="Inspect @src/components/")', process: [], output: ""
    };
    const html = renderHistoryRecord(record);
    // The prompt renders the directory as a read-only chip, not plain text.
    expect(html).toContain('class="attachment-chip turn-prompt-reference"');
    expect(html).toContain("codicon-folder");
    expect(html).toContain("components");
    expect(html).not.toContain("data-open-file-reference");
  });

  it("groups continuous turns under one collapsible conversation", () => {
    const turns: DextHistoryRecord[] = ["first", "second"].map((text, index) => ({
      id: String(index),
      createdAt: index + 1,
      input: `ask(input="${text}")`,
      process: [],
      output: ""
    }));

    const html = renderHistorySession({ id: "session", createdAt: 1, updatedAt: 2, turns });

    expect(html).toContain('class="history-session"');
    expect(html.match(/class="history-record"/g)).toHaveLength(2);
    expect(html).toContain("2 turns");
    const summary = html.slice(0, html.indexOf("history-session-body"));
    expect(summary).toMatch(/history-summary-input[^>]*>ask\(input=&quot;first&quot;\)<\/span><span class="history-meta">2 turns<\/span><span class="history-meta" data-history-search-hits hidden><\/span><span class="history-meta history-session-time">/);
  });

  it("tags conversations and turns so the native context menu knows its target", () => {
    const turns: DextHistoryRecord[] = ["first", "second"].map((text, index) => ({
      id: `turn-${index}`,
      createdAt: index + 1,
      input: `ask(input="${text}")`,
      process: [],
      output: ""
    }));

    const html = renderHistorySession({ id: "session-1", createdAt: 1, updatedAt: 2, turns });

    expect(html).toContain('data-vscode-context="{&quot;webviewSection&quot;:&quot;session&quot;,&quot;sessionId&quot;:&quot;session-1&quot;,&quot;dextFavorite&quot;:false,&quot;preventDefaultContextMenuItems&quot;:true}"');
    expect(html).toContain('&quot;webviewSection&quot;:&quot;turn&quot;,&quot;sessionId&quot;:&quot;session-1&quot;,&quot;turnId&quot;:&quot;turn-0&quot;');
    // A turn rendered on its own has no conversation to act on.
    expect(renderHistoryRecord(turns[0]!)).not.toContain("data-vscode-context");
  });

  it("renders the stored acceptance read-only in the History page", () => {
    const planTurn: DextHistoryRecord = {
      id: "build", createdAt: 1, input: "INTERNAL_PLAN_PROMPT", process: [], output: "Finished",
      mode: "plan", executePlan: true, planPath: "plans/build.plan.md",
      planOutcome: { status: "completed", reason: "fixture", rounds: 2 }
    };
    const acceptance = [
      { id: "accept-aaaa", text: "Open the panel", checked: true },
      { id: "accept-bbbb", text: "Press Build", checked: false }
    ];
    const html = renderHistorySession({
      id: "session", createdAt: 1, updatedAt: 2, turns: [planTurn],
      planProgress: { path: "plans/build.plan.md", todos: [], acceptance }
    });
    expect(html).toContain("Open the panel");
    expect(html).toContain("Press Build");
    expect(html).toContain('data-acceptance-id="accept-aaaa"');
    expect(html).toContain("1/2 accepted");
    expect(html).toContain('<span class="plan-status">Completed · awaiting acceptance</span>');
    // History never writes back, so its checkboxes are disabled, not interactive.
    expect(html.match(/<input class="agent-acceptance-check"[^>]*disabled>/g)).toHaveLength(2);
  });

  it("marks a favorite conversation for both the reader and the context menu", () => {
    const session = {
      id: "session-1",
      createdAt: 1,
      updatedAt: 2,
      turns: [{ id: "turn-0", createdAt: 1, input: 'ask(input="first")', process: [], output: "" }]
    };

    const html = renderHistorySession(session, { favorite: true });

    expect(html).toContain('class="history-session favorite"');
    expect(html).toContain("codicon-star-full");
    expect(html).toContain("&quot;dextFavorite&quot;:true");
    // A turn inherits the conversation's favorite state from its parent element.
    expect(html.match(/dextFavorite/g)).toHaveLength(1);
  });

  it("names a conversation after its first message until it is renamed", () => {
    const session = {
      id: "session-1",
      createdAt: 1,
      updatedAt: 2,
      turns: [{
        id: "turn-0",
        createdAt: 1,
        input: 'agent(input="Explain @src/a.ts\nand then stop")',
        process: [],
        output: ""
      }]
    };

    // A reference is spelled out the compact way it reads in the UI.
    expect(conversationTitle(session)).toBe('agent(input="Explain a.ts');
    expect(conversationTitle({ ...session, turns: [] })).toBe("New conversation");
    expect(renderHistorySession(session)).toContain('agent(input=&quot;Explain a.ts');
    // The row carries the name and every prompt for the in-page search.
    expect(renderHistorySession(session)).toContain('data-history-search-text="agent(input=&quot;explain a.ts');

    const renamed = renderHistorySession(session, { name: "Auth refactor" });
    const summary = renamed.slice(0, renamed.indexOf("history-session-body"));
    expect(summary).toContain('class="history-summary-input named">Auth refactor<');
    expect(renamed).toContain('data-history-search-text="auth refactor agent(input=&quot;explain a.ts');
    // The chosen name replaces the first message in the conversation header,
    // while the turn below still shows what was actually asked.
    expect(summary).not.toContain("Explain a.ts");
    expect(renamed).toContain("Explain a.ts");
  });

  it("copies a conversation as Markdown with one section per turn", () => {
    const turns: DextHistoryRecord[] = [
      {
        id: "turn-0",
        createdAt: 1,
        input: 'ask(input="explain")',
        process: [],
        output: "",
        response: { kind: "workflow", executions: [] }
      },
      { id: "turn-1", createdAt: 2, input: 'ask(input="retry")', process: [], output: "", error: "cancelled" }
    ];

    const markdown = conversationMarkdown({ id: "session-1", createdAt: 1, updatedAt: 2, turns });

    expect(markdown).toContain("# Dext conversation");
    expect(markdown).toContain("## Turn 1");
    expect(markdown).toContain('ask(input="explain")');
    expect(markdown).toContain("### Error");
    expect(markdown).toContain("cancelled");
  });

  it("includes console output in a Code turn reference even without API executions", () => {
    const turn: DextHistoryRecord = {
      id: "code", createdAt: 1, mode: "code", input: "console.log(value)", output: "", process: [],
      response: { kind: "workflow", executions: [], steps: [
        { method: "stdout", state: "success", stream: { channel: "stdout", text: "first\nsecond\n" } },
        { method: "stderr", state: "success", stream: { channel: "stderr", text: "warning\n" } }
      ] }
    };
    const session = { id: "session", createdAt: 1, updatedAt: 1, turns: [turn] };

    const reference = historyTranscript(session, turn);

    expect(reference).toContain("### Input\n\nconsole.log(value)\n\n### Output\n\nfirst\nsecond\n\n\nwarning\n");
    expect(reference).toBe(historyTranscript(session));
    expect(renderHistoryRecord(turn)).toContain('data-copy="first&#10;second&#10;&#10;&#10;warning&#10;"');
  });

  it("exports the replayed Process and partial console output before a turn failure", () => {
    const turn: DextHistoryRecord = {
      id: "failed", createdAt: 1, input: "Run", error: "Stopped",
      process: [
        { phase: "status", text: "Waiting" },
        { phase: "message", id: "m", text: "Checking" },
        { phase: "message", id: "m", text: " files" },
        { phase: "tool", id: "t", text: "running" },
        { phase: "input", text: "private answer" },
        { phase: "tool", id: "t", text: "git status\nclean", replace: true },
        { phase: "todo", text: "Pending" }
      ],
      output: JSON.stringify({ kind: "workflow", executions: [], steps: [
        { method: "stdout", state: "success", stream: { channel: "stdout", text: "partial" } }
      ] })
    };
    const session = { id: "session", createdAt: 1, updatedAt: 1, turns: [turn] };

    const reference = historyTranscript(session, turn);

    expect(reference.slice(reference.indexOf("### Input"))).toBe(
      "### Input\n\nRun\n\n### Process\n\nChecking files\n\ngit status\nclean\n\n### Output\n\npartial\n\n### Error\n\nStopped");
  });

  it("keeps the answer in a reference when Process alone exceeds the attachment limit", () => {
    const turn: DextHistoryRecord = {
      id: "long", createdAt: 1, input: "Run", output: "final result",
      process: [{ phase: "tool", text: "log".repeat(DEFAULT_HISTORY_LIMITS.maxOutputLength) + "finished" }]
    };
    const next = { id: "next", createdAt: 2, input: "Retry", output: "second result", process: [] };
    const session = { id: "session", createdAt: 1, updatedAt: 2, turns: [turn, next] };

    const reference = historyTranscript(session, turn);
    const conversation = historyTranscript(session);

    expect(reference.length).toBeLessThanOrEqual(DEFAULT_HISTORY_LIMITS.maxOutputLength);
    expect(reference).toContain("### Process\n\nlog");
    expect(reference).toContain("truncated");
    expect(reference).toContain("finished\n\n### Output\n\nfinal result");
    expect(reference).not.toContain("second result");
    expect(conversation.length).toBeLessThanOrEqual(DEFAULT_HISTORY_LIMITS.maxOutputLength);
    expect(conversation).toContain("### Output\n\nsecond result");
    expect(conversationMarkdown(session)).not.toContain("truncated");
  });

  it("hands one turn or the whole conversation to the composer, capped", () => {
    const turns: DextHistoryRecord[] = [
      { id: "turn-0", createdAt: 1, input: "first", process: [], output: "one" },
      { id: "turn-1", createdAt: 2, input: "second", process: [], output: "two" }
    ];
    const session = { id: "session-1", createdAt: 1, updatedAt: 2, turns };

    expect(historyTranscript(session)).toBe(conversationMarkdown(session));
    const single = historyTranscript(session, turns[1]);
    expect(single).toContain("## Turn 2");
    expect(single).not.toContain("first");
    const capped = historyTranscript({ ...session, turns: [{ ...turns[0]!, output: "x".repeat(DEFAULT_HISTORY_LIMITS.maxOutputLength) }] });
    expect(capped.length).toBeLessThanOrEqual(DEFAULT_HISTORY_LIMITS.maxOutputLength + 20);
    expect(capped.endsWith("truncated")).toBe(true);
  });
});

it("renders unknown historical UI results as bounded escaped JSON without an executable card", () => {
  const output = JSON.stringify({ kind: "workflow", executions: [{
    invocation: { kind: "invocation", method: "ui.choose", source: "code", arguments: [] },
    method: { id: "ui.choose", title: "Old interaction", source: "builtin", kind: "command" },
    result: { kind: "ui", type: "choice", selected: ["<img src=x onerror=alert(1)>", "x".repeat(30000)] }, durationMs: 1
  }] });
  const html = renderHistoryRecord({ id: "old", createdAt: 1, input: "Old workflow", process: [], output });
  expect(html).toContain("&lt;img");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<form");
  expect(html).not.toContain('type="radio"');
  expect(html).not.toContain("x".repeat(21000));
});

it("renders process output steps as Markdown rather than as API cards", () => {
  const execution: RuntimeResponse = {
    invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] },
    method: { id: "ask", title: "Ask", source: "builtin", kind: "command" },
    result: { kind: "ask", text: "x" },
    durationMs: 1
  };
  const html = renderHistoryRecord({
    id: "turn",
    createdAt: 1,
    input: "Run",
    output: "",
    process: [],
    response: {
      kind: "workflow",
      executions: [execution],
      steps: [
        { method: "ask", state: "success", response: execution },
        { method: "stdout", state: "success", stream: { channel: "stdout", text: "x\n" } },
        { method: "stderr", state: "success", stream: { channel: "stderr", text: "<boom>\n" } }
      ]
    }
  });
  expect(html).toContain('<div class="markdown-body process-output process-output-stdout" data-channel="stdout"><p>x</p>');
  expect(html).toContain('<div class="markdown-body process-output process-output-stderr" data-channel="stderr"><p>&lt;boom&gt;</p>');
  // A stream step never renders the disclosure an API step without a response gets.
  expect(html).not.toContain("<span>stdout</span>");
  expect(html).toContain('<section class="execution-result">');
});

