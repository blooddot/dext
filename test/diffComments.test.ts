import type * as VSCode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DiffComments } from "../src/platform/vscode/diffComments.js";
import { inputReferenceDisplayText } from "../src/features/workspace/domain/fileReference.js";

type TestThread = Omit<VSCode.CommentThread, "dispose"> & { dispose: () => void };

const host = vi.hoisted(() => {
  class Diff {
    constructor(readonly original: string, readonly modified: string) {}
  }
  const document = {
    uri: "file:///repo/a.ts", version: 1,
    lineAt: (line: number) => ({ range: { start: { line, character: 0 }, end: { line, character: 9 } } }),
    getText: vi.fn(() => "some code\nnext line")
  };
  const tab: { input: unknown } = { input: new Diff("before", document.uri) };
  const selection = { start: { line: 1, character: 2 }, end: { line: 3, character: 0 } };
  const editor = { document, selection };
  const controller = {
    createCommentThread: vi.fn(() => ({ dispose: vi.fn(), comments: [] } as unknown as TestThread)),
    dispose: vi.fn()
  };
  return { Diff, tab, document, selection, editor, controller, showQuickPick: vi.fn() };
});
vi.mock("vscode", () => ({
  comments: { createCommentController: () => host.controller },
  CommentMode: { Editing: 0, Preview: 1 }, CommentThreadCollapsibleState: { Expanded: 1 },
  TabInputTextDiff: host.Diff, Range: class {
    constructor(readonly start: unknown, readonly end: unknown) {}
  },
  commands: { executeCommand: vi.fn().mockResolvedValue(undefined) },
  workspace: { asRelativePath: () => "a.ts", textDocuments: [host.document] },
  window: {
    activeTextEditor: host.editor,
    tabGroups: { activeTabGroup: { activeTab: host.tab } },
    showQuickPick: host.showQuickPick
  }
}));

function draft(comments: DiffComments, text: string): TestThread {
  comments.add();
  const thread = host.controller.createCommentThread.mock.results.at(-1)!.value as TestThread;
  thread.comments[0]!.body = text;
  return thread;
}

describe("Diff comments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    host.editor.document = host.document;
    host.tab.input = new host.Diff("before", host.document.uri);
  });

  it("leaves collected comments pending and rejects stale resolution after an edit", () => {
    const comments = new DiffComments();
    const thread = draft(comments, "change me");
    comments.finish(thread.comments[0]!, true);
    const first = comments.snapshots()[0]!;
    expect(comments.snapshots()).toEqual([first]);
    comments.edit(thread);
    expect(comments.snapshots()).toEqual([]);
    thread.comments[0]!.body = "new request";
    comments.finish(thread.comments[0]!, true);
    expect(comments.resolve([first.id])).toEqual([]);
    const latest = comments.snapshots()[0]!;
    expect(comments.resolve([latest.id])).toEqual([latest.id]);
    expect(comments.snapshots()).toEqual([]);
  });

  it.each(["before", "after"])("anchors the %s selection when a multi-diff hover moves focus to another editor", async side => {
    const comments = new DiffComments();
    const pair = side === "before" ? new host.Diff(host.document.uri, "after") : new host.Diff("before", host.document.uri);
    host.tab.input = { textDiffs: [new host.Diff("other", "other-modified"), pair] };
    const captured = { uri: host.document.uri, version: 1, range: host.selection };
    host.editor.document = { ...host.document, uri: side === "before" ? "other" : "before", getText: vi.fn(() => "wrong side") };

    comments.add(captured);
    const thread = host.controller.createCommentThread.mock.results[0]!.value as TestThread;
    expect(host.controller.createCommentThread).toHaveBeenCalledWith(host.document.uri, expect.anything(), []);
    thread.comments[0]!.body = "Explain";
    const insert = vi.fn().mockResolvedValue(undefined);
    await comments.insert(thread.comments[0]!, insert);
    expect(insert).toHaveBeenCalledExactlyOnceWith("```dext-review " + side + " a.ts#L2,1-L3,10\nsome code\nnext line\n```\n Explain");
  });

  it("opens the captured selection inline and inserts the edited snapshot exactly once", async () => {
    const comments = new DiffComments();
    host.tab.input = { textDiffs: [new host.Diff("a", "b"), host.tab.input] };
    comments.remember("t", [{ path: "src/a.ts", before: "before", after: host.document.uri }] as never);
    comments.add({ uri: host.document.uri, version: 1, range: { start: { line: 4, character: 1 }, end: { line: 6, character: 0 } } });
    expect(host.document.getText).toHaveBeenCalledWith({
      start: { line: 4, character: 0 }, end: { line: 5, character: 9 }
    });
    const thread = host.controller.createCommentThread.mock.results[0]!.value as TestThread;
    expect(thread).toMatchObject({ collapsibleState: 1, canReply: false, comments: [{ body: "", mode: 0, contextValue: "dextDraft" }] });
    thread.comments[0]!.body = "Handle errors";
    comments.finish(thread.comments[0]!, true);
    comments.edit(thread);
    expect(thread.comments[0]).toMatchObject({ body: "Handle errors", mode: 0 });
    thread.comments[0]!.body = "Handle empty arrays\nKeep zero";
    const insert = vi.fn().mockResolvedValue(undefined);
    await comments.insert(thread.comments[0]!, insert);
    await comments.collect(insert);
    expect(insert).toHaveBeenCalledExactlyOnceWith("```dext-review after src/a.ts#L5,1-L6,10 (turn t)\nsome code\nnext line\n```\n Handle empty arrays\nKeep zero");
    expect(host.showQuickPick).not.toHaveBeenCalled();
    expect(thread.dispose).not.toHaveBeenCalled();
    expect(thread).toMatchObject({
      label: "Dext review · Added to Input", contextValue: "dextReview", collapsibleState: 1,
      comments: [{ body: "Handle empty arrays\nKeep zero", mode: 1 }]
    });
  });

  it("keeps a failed direct insertion for retry with the original Git side", async () => {
    const comments = new DiffComments();
    comments.remember("other", [{ path: "wrong", before: "other", after: host.document.uri }] as never);
    host.tab.input = new host.Diff(host.document.uri, "modified");
    const thread = draft(comments, "Handle errors");
    const insert = vi.fn().mockRejectedValueOnce(new Error("Input unavailable")).mockResolvedValue(undefined);
    await expect(comments.insert(thread.comments[0]!, insert)).rejects.toThrow("Input unavailable");
    expect(thread.dispose).not.toHaveBeenCalled();
    expect(thread.comments[0]).toMatchObject({ body: "Handle errors", mode: 1 });
    await comments.collect(insert);
    expect(insert).toHaveBeenLastCalledWith("```dext-review before a.ts#L2,1-L3,10\nsome code\nnext line\n```\n Handle errors");
    expect(host.showQuickPick).not.toHaveBeenCalled();
    expect(thread.dispose).not.toHaveBeenCalled();
    expect(thread.label).toBe("Dext review · Added to Input");
  });

  it("adds only the clicked thread without a picker even with other pending reviews and a double click", async () => {
    const comments = new DiffComments();
    const first = draft(comments, "Keep this");
    comments.finish(first.comments[0]!, true);
    const second = draft(comments, "Insert this");
    comments.finish(second.comments[0]!, true);
    const insert = vi.fn().mockResolvedValue(undefined);
    await Promise.all([comments.insert(second, insert), comments.insert(second, insert)]);
    expect(insert).toHaveBeenCalledOnce();
    expect(insert.mock.calls[0]![0]).toContain("Insert this");
    expect(insert.mock.calls[0]![0]).not.toContain("Keep this");
    expect(host.showQuickPick).not.toHaveBeenCalled();
    expect(first.dispose).not.toHaveBeenCalled();
    expect(second.dispose).not.toHaveBeenCalled();
    expect(first.label).toBe("Dext review · 1 pending");
    expect(second.label).toBe("Dext review · Added to Input");
    await comments.collect(insert);
    expect(insert).toHaveBeenLastCalledWith(expect.stringContaining("Keep this"));
    expect(host.showQuickPick).not.toHaveBeenCalled();
  });

  it("only offers saved notes to the explicit batch command and preserves cancelled edits", async () => {
    const comments = new DiffComments();
    const first = draft(comments, "First");
    comments.finish(first.comments[0]!, true);
    comments.edit(first);
    first.comments[0]!.body = "Discard this";
    comments.finish(first.comments[0]!, false);
    expect(first.comments[0]).toMatchObject({ body: "First", mode: 1 });
    const second = draft(comments, "Second");
    comments.finish(second.comments[0]!, true);
    const open = draft(comments, "Unfinished");
    const insert = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    host.showQuickPick.mockResolvedValueOnce(undefined).mockImplementationOnce((items: unknown[]) => items);
    await comments.collect(insert);
    expect(insert).not.toHaveBeenCalled();
    await comments.collect(insert);
    expect(insert).toHaveBeenCalledOnce();
    expect(inputReferenceDisplayText(insert.mock.calls[0]![0]))
      .toBe("a.ts 2-3 (after) First\na.ts 2-3 (after) Second");
    for (const thread of [first, second]) {
      expect(thread.label).toBe("Dext review · Added to Input");
      expect(thread.dispose).not.toHaveBeenCalled();
    }
    expect(open.dispose).not.toHaveBeenCalled();
    comments.finish(open.comments[0]!, false);
    expect(open.dispose).toHaveBeenCalledOnce();
  });

  it("keeps an added comment reusable until explicit deletion and batches only saved changes", async () => {
    const comments = new DiffComments();
    const thread = draft(comments, "Explain this");
    const insert = vi.fn().mockResolvedValue(undefined);
    await comments.insert(thread.comments[0]!, insert);
    comments.edit(thread);
    thread.comments[0]!.body = "Discard this edit";
    comments.finish(thread.comments[0]!, false);
    await comments.collect(insert);
    expect(insert).toHaveBeenCalledOnce();
    expect(thread.label).toBe("Dext review · Added to Input");

    await comments.insert(thread, insert);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenLastCalledWith(expect.stringContaining("Explain this"));
    comments.edit(thread);
    thread.comments[0]!.body = "Explain the fallback";
    comments.finish(thread.comments[0]!, true);
    expect(thread.label).toBe("Dext review · 1 pending");
    await comments.collect(insert);
    expect(insert).toHaveBeenLastCalledWith(expect.stringContaining("Explain the fallback"));
    expect(thread.dispose).not.toHaveBeenCalled();

    comments.remove(thread);
    await comments.insert(thread, insert);
    expect(thread.dispose).toHaveBeenCalledOnce();
    expect(insert).toHaveBeenCalledTimes(3);
  });

  it("rejects stale hover links before creating a thread", () => {
    const comments = new DiffComments();
    expect(() => comments.add({ uri: host.document.uri, version: 0, range: host.selection })).toThrow("document changed");
    expect(host.controller.createCommentThread).not.toHaveBeenCalled();
  });
});
