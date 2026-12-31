import { expect, it, vi } from "vitest";
import type { OperationCall } from "../src/app/codeOperations.js";
import { history } from "../src/app/operations/history/index.js";
import { historyTurnMarkdown, renderHistoryRecord } from "../src/features/conversations/presentation/historyRender.js";

function setup(args: object, cancel = false) {
  const turns = ["one", "two"].map((id, i) => ({
    id, input: id + "-question", createdAt: i, output: id + "-answer", changedFiles: ["x.ts"],
    process: [{ phase: "message" as const, text: "hidden trace" }]
  }));
  const session = vi.fn().mockResolvedValue({ id: "s", createdAt: 0, updatedAt: 1, turns });
  const summaries = () => ["s", "b", "c"].map((id, i) => ({ id, updatedAt: 4 - i, turnCount: 2, ...(i === 2 && { archivedAt: 5 }) }));
  const ask = vi.fn().mockResolvedValue({ result: { text: "summary" } });
  const form = vi.fn().mockResolvedValue({ kind: "ui", type: "form", status: cancel ? "cancelled" : "submitted", answers: {}, ...(!cancel && { action: "submit" }) });
  const save = vi.fn().mockResolvedValue(undefined);
  const host = { store: { session, summaries }, title: (id: string) => "Title " + id, save,
    hasSnapshots: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false) };
  const context = { app: { historyOperations: host, requireTrustedRoot() {}, runtime: { api: () => ({ ask }) } },
    call: { arguments: args, metadata: { ui: { form } } } } as unknown as OperationCall;
  return { context, ask, session, turns, save };
}

it("paginates summary metadata without reading conversation bodies", () => {
  const { context, session } = setup({ query: "TITLE", offset: 1, limit: 1 });
  expect(history.list(context)).toMatchObject({ total: 2, items: [{ id: "b" }] });
  expect(history.list(setup({ archived: true }).context).items.map(row => row.id)).toEqual(["c"]);
  expect(session).not.toHaveBeenCalled();
});

it("keeps ordered evidence for repeated edits and rejects unknown ids", async () => {
  const { context, session } = setup({ sessionId: "../other" });
  await expect(history.changes(context)).rejects.toThrow("not found");
  expect(session).not.toHaveBeenCalled();
  context.call.arguments = { sessionId: "s" };
  expect((await history.changes(context)).items).toMatchObject([{ turnId: "one", available: true }, { turnId: "two", available: false }]);
  context.call.arguments = { sessionId: "s", turnId: "missing" };
  await expect(history.export(context)).rejects.toThrow("Turn not found");
  session.mockResolvedValue(undefined);
  await expect(history.summarize(context)).rejects.toThrow("no longer available");
});

it("only exports the requested turn, without saving by default", async () => {
  const { context, turns, save } = setup({ sessionId: "s", turnId: "two" });
  const { markdown } = await history.export(context);
  expect(markdown).toBe(historyTurnMarkdown(turns[1]!, 1));
  expect(markdown).not.toContain("one-question");
  expect(save).not.toHaveBeenCalled();
  context.call.arguments = { sessionId: "s", save: true };
  expect((await history.export(context)).status).toBe("cancelled");
});

it("does not send or save cancelled selections", async () => {
  const { context, ask, save } = setup({ sessionId: "s", save: true }, true);
  expect((await history.summarize(context)).status).toBe("cancelled");
  expect((await history.export(context)).status).toBe("cancelled");
  expect(ask).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("sends only selected answers and inputs within the transcript budget", async () => {
  const { context, turns, ask } = setup({ sessionId: "s", turnId: "two" });
  turns[1]!.input += "x".repeat(30000);
  const copy = structuredClone(turns);
  expect(await history.summarize(context)).toMatchObject({ truncated: true, text: "summary" });
  const [{ input }] = ask.mock.calls[0]! as [{ input: string }];
  expect(input).toContain("Markdown");
  expect(input).toContain("two-answer");
  expect(input).not.toMatch(/one-question|hidden trace/);
  expect(input.length).toBeLessThan(24200);
  expect(turns).toEqual(copy);
  turns.length = 0;
  context.call.arguments = { sessionId: "s" };
  expect((await history.summarize(context)).text).toContain("No turns");
  expect(ask).toHaveBeenCalledOnce();
});

it("renders saved summary Markdown with the truncation warning and preserves the source for copying", () => {
  const text = "**Goal**\n\n- Review `src/a.ts`\n- Check [results](https://example.com)";
  const result = { kind: "historySummarize", sessionId: "s", status: "completed", text, truncated: true };
  const execution = {
    invocation: { kind: "invocation", method: "history.summarize", source: "code", arguments: [] },
    method: { id: "history.summarize", title: "Summarize", kind: "command", source: "builtin" },
    result, durationMs: 1
  };
  const record = { id: "summary", createdAt: 1, input: "summarize", process: [],
    output: JSON.stringify({ kind: "workflow", executions: [execution] }) };

  const html = renderHistoryRecord(record, "session");
  expect(html).toContain('data-ui="alert"');
  expect(html).toContain("<strong>Goal</strong>");
  expect(html).toContain("<li>Review <code>src/a.ts</code></li>");
  expect(html).toContain("<li>Check results</li>");
  expect(historyTurnMarkdown(record)).toContain(text);
});
