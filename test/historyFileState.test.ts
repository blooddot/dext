import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as FsPromises from "node:fs/promises";

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

const renameMock = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  // Windows refuses a replace while a handle is briefly held, which is what the
  // host retries; every other test still renames for real.
  renameMock.mockImplementation(actual.rename);
  return { ...actual, rename: renameMock };
});

import { HistoryFiles, openFileHistoryStore } from "../src/features/conversations/host/historyFileState.js";
import type { AgentStreamEvent } from "../src/shared/contracts/types.js";

class Memento {
  readonly values = new Map<string, unknown>();
  readonly writes: Array<[string, unknown]> = [];
  keys(): string[] { return [...this.values.keys()]; }
  get<T>(key: string, fallback?: T): T { return (this.values.has(key) ? this.values.get(key) : fallback) as T; }
  async update(key: string, value: unknown): Promise<void> {
    this.writes.push([key, value]);
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, value);
  }
}

const temporary: string[] = [];
async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "dext-history-files-")); temporary.push(path); return path;
}
afterEach(async () => {
  for (const path of temporary.splice(0)) {
    await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function session(id: string, process: AgentStreamEvent[] = []) {
  return { id, createdAt: 1, updatedAt: 2, providerSessions: { pi: "native-thread" }, turns: [
    { id: "turn", createdAt: 1, input: "original input", output: "original output", process }
  ] };
}

function turn(input: string) {
  return { id: `turn-${input}`, createdAt: 1, input, output: "", process: [] };
}

/** The name the old per-key Memento dump used. */
function legacyName(key: string): string {
  return `${createHash("sha256").update(key).digest("hex")}.json`;
}

function bodyName(id: string): string {
  return `${Buffer.from(id, "utf8").toString("hex")}.jsonl`;
}

async function bodyFile(path: string): Promise<string> {
  return join(path, (await readdir(path)).find((name) => name.endsWith(".jsonl"))!);
}

const workflow = { kind: "workflow" as const, executions: [] };

describe("file history storage", () => {
  it("keeps shared references across archive and fork, and releases the last deleted reference", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    const name = "a".repeat(24) + ".png";
    const ref = "@.dext-global/attachments/" + name;
    await store.addSuccess("initial", [], workflow, "original");
    await store.addFailure("later", [{ phase: "message", text: ref }], "failed", "original", "agent", "attached");
    const fork = await store.fork((await store.session("original"))!.turns);
    await store.setArchived(fork.id, true);

    await store.removeTurn("original", "attached");
    const reopened = await openFileHistoryStore(path, new Memento());
    expect(await reopened.referencedAttachments()).toEqual(new Set([name]));
    await store.remove(fork.id);
    expect(await reopened.referencedAttachments()).toEqual(new Set());
  });

  it("rebuilds missing legacy references and detects an append whose projection was never committed", async () => {
    const path = await directory();
    const files = await HistoryFiles.open(path);
    const first = "b".repeat(24) + ".png", next = "c".repeat(24) + ".webp";
    const body = join(path, bodyName("legacy"));
    const marker = Buffer.from(JSON.stringify({ kind: "file", payload: ".dext/attachments/" + first })).toString("base64url");
    await files.writeTurns({ ...session("legacy"), turns: [turn("\uE000" + marker + "\uE001")] });
    await rm(body + ".attachments");

    const reopened = await HistoryFiles.open(path);
    expect(await reopened.referencedAttachments()).toEqual(new Set([first]));
    // A body may also land before the very first summary for a new conversation.
    await writeFile(join(path, bodyName("orphan")), JSON.stringify(turn("@.dext/attachments/" + next)) + "\n");
    expect(await reopened.referencedAttachments()).toEqual(new Set([first, next]));
    await rm(join(path, bodyName("orphan")));
    const projection = await readFile(body + ".attachments", "utf8");
    await appendFile(body, JSON.stringify(turn("@.dext/attachments/" + next)) + "\n");
    expect(await reopened.referencedAttachments()).toEqual(new Set([first, next]));
    expect(await readFile(body + ".attachments", "utf8")).not.toBe(projection);
  });

  it("replaces references in a stored resource draft without rereading unchanged conversation bodies", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    const first = "d".repeat(24) + ".png", next = "e".repeat(24) + ".png";
    const draft = (name: string) => ({ type: "rule" as const, scope: "project" as const,
      target: { name: "rule", path: "rule.md", content: "@.dext/attachments/" + name } });
    await store.addSuccess("hello", [], workflow, "draft");
    await store.updateResourceContext("draft", draft(first));
    expect(await store.referencedAttachments()).toEqual(new Set([first]));
    await store.updateResourceContext("draft", draft(next));
    const reopened = await openFileHistoryStore(path, new Memento());
    const bodyReads = vi.mocked(fs.createReadStream).mock.calls.length;
    expect(await reopened.referencedAttachments()).toEqual(new Set([next]));
    expect(vi.mocked(fs.createReadStream).mock.calls).toHaveLength(bodyReads);
    await reopened.updateResourceContext("draft", { type: "rule", scope: "project" });
    expect(await reopened.referencedAttachments()).toEqual(new Set());
    await reopened.remove("draft");
    expect((await readdir(path)).filter(name => name.endsWith(".attachments"))).toEqual([]);
  });

  it("backs up raw history, compacts interleaved snapshots and retires all Memento history keys", async () => {
    const legacy = new Memento();
    const process: AgentStreamEvent[] = [];
    let text = "";
    for (let index = 0; index < 1000; index++) {
      text += "中文";
      process.push({ phase: "reasoning", id: "r", text, replace: true });
      process.push({ phase: "status", text: "", usage: { outputTokens: index } });
    }
    const original = session("old", process);
    legacy.values.set("dext.history", [original]);
    legacy.values.set("dext.conversationLayout", { activeConversationId: "old" });
    const path = await directory();
    const store = await openFileHistoryStore(path, legacy);
    expect((await store.sessions())[0]).toMatchObject({ providerSessions: { pi: "native-thread" }, turns: [
      { input: "original input", output: "original output", process: [
        { phase: "reasoning", text }, { phase: "status", usage: { outputTokens: 999 } }
      ] }
    ] });
    expect(legacy.keys()).toEqual(["dext.conversationLayout"]);
    expect(legacy.writes).toEqual([["dext.history", undefined]]);
    const backupNames = await readdir(join(path, "legacy-backup"));
    expect(JSON.parse(await readFile(join(path, "legacy-backup", backupNames[0]!), "utf8"))).toEqual({ key: "dext.history", value: [original] });
    // The index and one line-per-turn body replace the whole-session JSON.
    expect(await readdir(path)).toContain("index.json");
    const disk = await HistoryFiles.open(path);
    expect((await disk.read("old"))?.turns[0]?.input).toBe("original input");
    expect((await stat(await bodyFile(path))).size).toBeLessThan(JSON.stringify(original).length / 100);
    await store.addSuccess("new input", [], { kind: "workflow", executions: [] }, "old");
    expect(legacy.writes).toHaveLength(1);
    const reopened = await openFileHistoryStore(path, legacy);
    expect((await reopened.sessions())[0]?.turns.map((entry) => entry.input)).toEqual(["original input", "new input"]);
  });

  it("restores forked turns from disk without a provider session", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    const fork = await store.fork([turn("forked input")]);

    const reopened = await openFileHistoryStore(path, new Memento());
    expect(await reopened.session(fork.id)).toMatchObject({
      turns: [expect.objectContaining({ input: "forked input" })]
    });
  });

  it("keeps Skill and Rule selections on their own turns when reopening a plan", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    await store.updatePlanProgress("new", "task.plan.md", []);
    await store.addSuccess("first", [], workflow, "new", "plan", "first", { skills: ["review"] });
    await store.addFailure("second", [], "Agent failed", "new", "plan", "second", { rules: ["project:audit.md"] });

    const reopened = await openFileHistoryStore(path, new Memento());
    expect(await reopened.session("new")).toMatchObject({
      planProgress: { path: "task.plan.md" },
      turns: [expect.objectContaining({ id: "first", skills: ["review"] }), expect.objectContaining({ id: "second", rules: ["project:audit.md"] })]
    });
  });

  it("retries the index replace while Windows still holds the file", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    const refused = Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    const actual = renameMock.getMockImplementation()!;
    renameMock.mockClear();
    renameMock.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockImplementation(actual);

    await store.addSuccess("one", [], { kind: "workflow", executions: [] }, "shared");

    expect(renameMock.mock.calls.filter(([, target]) => target === join(path, "index.json"))).toHaveLength(3);
    expect((await (await openFileHistoryStore(path, new Memento())).sessions()).map((entry) => entry.id)).toEqual(["shared"]);
  });

  it("keeps a turn another window committed after this window loaded", async () => {
    const path = await directory();
    const first = await openFileHistoryStore(path, new Memento());
    await first.addSuccess("one", [], { kind: "workflow", executions: [] }, "shared");
    // The second window loads one-turn history before the first window commits again.
    const second = await openFileHistoryStore(path, new Memento());
    await first.addSuccess("two", [], { kind: "workflow", executions: [] }, "shared");
    await second.addSuccess("three", [], workflow, "shared");
    const reopened = await openFileHistoryStore(path, new Memento());
    const shared = (await reopened.sessions())[0]!;
    expect(shared.turns.map((entry) => entry.input)).toEqual(["one", "two", "three"]);
  });

  it("recovers unindexed session keys from an interrupted old migration and prefers their newer state", async () => {
    const legacy = new Memento();
    legacy.values.set("dext.history", [session("same"), session("second")]);
    legacy.values.set("dext.history.session:same", { ...session("same"), archivedAt: 3 });
    legacy.values.set("dext.history.session:orphan", session("orphan"));
    const store = await openFileHistoryStore(await directory(), legacy);
    const sessions = await store.sessions(true);
    expect(sessions.map((value) => value.id)).toEqual(["same", "second", "orphan"]);
    expect(sessions[0]?.archivedAt).toBe(3);
    expect(legacy.keys()).toEqual([]);
  });

  it("recovers a conversation body committed just before an interrupted index write", async () => {
    const path = await directory();
    await writeFile(join(path, bodyName("unindexed")), `${JSON.stringify(turn("kept"))}\n`);
    const legacy = new Memento();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = await openFileHistoryStore(path, legacy);
      expect((await store.sessions()).map((value) => value.id)).toEqual(["unindexed"]);
      expect(warn).toHaveBeenCalledWith("Dext rebuilt the conversation index from 1 conversation body file(s).");
      await store.remove("unindexed");
      expect(await (await openFileHistoryStore(path, legacy)).sessions()).toEqual([]);
    } finally { warn.mockRestore(); }
  });

  it("rebuilds a corrupted index from the conversation bodies", async () => {
    const legacy = new Memento();
    legacy.values.set("dext.history", [session("old")]);
    const path = await directory();
    await openFileHistoryStore(path, legacy);
    await writeFile(join(path, "index.json"), "{ broken");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await (await openFileHistoryStore(path, new Memento())).sessions()).map((value) => value.id)).toEqual(["old"]);
      expect(warn).toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("retires the raw import backup after a week and keeps a newer one", async () => {
    const importOnce = async (ageMs: number): Promise<string> => {
      const legacy = new Memento();
      legacy.values.set("dext.history", [session("old")]);
      const path = await directory();
      await openFileHistoryStore(path, legacy);
      const backup = join(path, "legacy-backup");
      const when = new Date(Date.now() - ageMs);
      await utimes(join(backup, (await readdir(backup))[0]!), when, when);
      const store = await openFileHistoryStore(path, legacy);
      expect((await store.sessions()).map((value) => value.id)).toEqual(["old"]);
      return backup;
    };
    await expect(readdir(await importOnce(8 * 24 * 60 * 60 * 1000))).rejects.toThrow();
    expect(await readdir(await importOnce(24 * 60 * 60 * 1000))).toHaveLength(1);
  });

  it("opens each saved fragment at its own line after the store is reopened", async () => {
    const path = await directory();
    const limits = () => ({ maxTurns: 0, maxOutputLength: 40 });
    const store = await openFileHistoryStore(path, new Memento(), limits);
    const command = "diff +\r\n-old\r+new\n".repeat(4);
    const error = "failure".repeat(8);
    await store.addFailure("prompt".repeat(10), [{ phase: "tool", text: command }], error, "session", "code", "turn");

    const reopened = await openFileHistoryStore(path, new Memento(), limits);
    const turn = (await reopened.session("session"))!.turns[0]!;
    const lines = (await readFile(turn.spillPath!, "utf8")).split(/\r\n|[\r\n]/);

    expect(turn.spillLines).toEqual({ input: 0, 0: 2, error: 16 });
    expect(lines[1]).toBe("prompt".repeat(10));
    expect(lines[3]).toBe("diff +");
    expect(lines[17]).toBe(error);
  });

  it("spills oversized text to a file and prunes only stale unreferenced ones", async () => {
    const path = await directory();
    const limits = () => ({ maxTurns: 10, maxOutputLength: 12 });
    const store = await openFileHistoryStore(path, new Memento(), limits);
    const text = `head${"=".repeat(28)}tail`;
    await store.addSuccess("short", [{ phase: "status", text }], { kind: "workflow", executions: [] }, "session-1", "ask", "turn-1");
    const spillPath = store.spillPath("session-1", "turn-1")!;
    expect(await readFile(spillPath, "utf8")).toContain(text);

    const overflow = join(path, "overflow");
    const stale = join(overflow, "stale.txt");
    await writeFile(stale, "old");
    const when = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await utimes(stale, when, when);
    await writeFile(join(overflow, "fresh.txt"), "new");

    // Pruning reads the index, so it still knows the spill file is referenced.
    await openFileHistoryStore(path, new Memento(), limits);
    expect((await readdir(overflow)).sort()).toEqual([basename(spillPath), "fresh.txt"].sort());
  });

  it("does not resurrect old turns if cleanup fails after the disk import commits", async () => {
    const legacy = new Memento();
    legacy.values.set("dext.history", [session("old")]);
    const path = await directory();
    const update = legacy.update.bind(legacy);
    legacy.update = async () => { throw new Error("cleanup failed"); };
    await expect(openFileHistoryStore(path, legacy)).rejects.toThrow("cleanup failed");
    // The user deleted the conversation while the cleanup kept failing.
    await (await HistoryFiles.open(path)).remove("old");
    legacy.update = update;
    expect(await (await openFileHistoryStore(path, legacy)).sessions()).toEqual([]);
    expect(legacy.keys()).toEqual([]);
  });

  it("skips an unreadable or mismatched history file instead of failing activation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const path = await directory();
      const kept = "dext.history.session:kept";
      await writeFile(join(path, legacyName(kept)), JSON.stringify({ key: kept, value: session("kept") }));
      // Neither a damaged body nor a name that does not match its key may take
      // the whole History down: the user would lose the entry to delete it.
      await writeFile(join(path, `${"a".repeat(64)}.json`), JSON.stringify({ key: "dext.history.session:other", value: session("other") }));
      await writeFile(join(path, `${"b".repeat(64)}.json`), "corrupt");
      const skipped: string[] = [];
      const reopened = await HistoryFiles.open(path, (names) => skipped.push(...names));
      expect(reopened.summaries().map((value) => value.id)).toEqual(["kept"]);
      // Both broken files are named for the activation warning, logged too, and
      // left in place for inspection.
      expect([...skipped].sort()).toEqual(["a".repeat(64) + ".json", "b".repeat(64) + ".json"]);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(await readdir(path)).toEqual(expect.arrayContaining(["a".repeat(64) + ".json", "b".repeat(64) + ".json"]));
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the source intact when disk storage cannot open, and survives corrupt files", async () => {
    const legacy = new Memento();
    legacy.values.set("dext.history", [session("old")]);
    const path = await directory();
    const blocked = join(path, "blocked");
    await writeFile(blocked, "file");
    await expect(openFileHistoryStore(blocked, legacy)).rejects.toThrow();
    expect(legacy.writes).toEqual([]);
    await writeFile(join(path, `${"c".repeat(64)}.json`), "corrupt");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // The damaged file is skipped, so activation still succeeds and imports.
      expect((await (await openFileHistoryStore(path, legacy)).sessions()).map((value) => value.id)).toEqual(["old"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("lists conversations from the index and does not read bodies", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    await store.addSuccess("first", [], workflow, "session-1");
    await store.addSuccess("second", [], workflow, "session-2");
    for (const name of await readdir(path)) if (name.endsWith(".jsonl")) await rm(join(path, name));
    const files = await HistoryFiles.open(path);
    expect(files.summaries().map((summary) => [summary.id, summary.turnCount, summary.firstInput]))
      .toEqual([["session-1", 1, "first"], ["session-2", 1, "second"]]);
  });

  it("appends a new turn as one more line instead of rewriting the body", async () => {
    const path = await directory();
    const store = await openFileHistoryStore(path, new Memento());
    await store.addSuccess("first", [], workflow, "session-1");
    const file = await bodyFile(path);
    const before = await readFile(file, "utf8");
    await store.addSuccess("second", [], workflow, "session-1");
    const after = await readFile(file, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split("\n")).toHaveLength(2);
  });

  it("searches saved turns after append, replacement and deletion without indexing tool output", async () => {
    const path = await directory();
    const files = await HistoryFiles.open(path);
    await files.writeTurns(session("search", [{ phase: "tool", text: "private tool log".repeat(1000) }]));
    await files.appendTurn("search", turn("second"));
    const reopened = await HistoryFiles.open(path);
    const search = join(path, bodyName("search") + ".search");
    expect(await reopened.searchTurns("search")).toEqual([
      { id: "turn", content: "\noriginal input\n" }, { id: "turn-second", content: "\nsecond\n" }
    ]);
    expect((await stat(search)).size).toBeLessThan(1000);
    await reopened.writeTurns({ ...session("search"), turns: [turn("replacement")] });
    expect(await reopened.searchTurns("search")).toEqual([{ id: "turn-replacement", content: "\nreplacement\n" }]);
    await reopened.remove("search");
    await expect(stat(search)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["missing", "corrupt", "stale"])("rebuilds a %s search file from the saved turns", async (condition) => {
    const path = await directory();
    const files = await HistoryFiles.open(path);
    await files.appendTurn("search", turn("old"));
    const search = join(path, bodyName("search") + ".search");
    const old = await readFile(search, "utf8");
    await files.writeTurns({ ...session("search"), turns: [turn("new")] });
    if (condition === "missing") await rm(search);
    else await writeFile(search, condition === "corrupt" ? "{torn" : old);
    await files.appendTurn("search", turn("next"));
    expect(await files.searchTurns("search")).toEqual([
      { id: "turn-new", content: "\nnew\n" }, { id: "turn-next", content: "\nnext\n" }
    ]);
    expect(await readFile(search, "utf8")).not.toContain("turn-old");
  });

  it("indexes a legacy turn across UTF-8 chunks and searches the final line without a newline", async () => {
    const path = await directory();
    const files = await HistoryFiles.open(path);
    const old = { ...turn("旧问题"), process: [{ phase: "tool" as const, text: "界".repeat(250_000) }],
      output: JSON.stringify({ kind: "workflow", executions: [{ method: { id: "ask" }, result: { kind: "chat", text: "旧回复" } }] }) };
    await files.writeTurns({ ...session("legacy"), turns: [old, turn("last")] });
    const body = join(path, bodyName("legacy"));
    await writeFile(body, JSON.stringify(old) + "\r\n{damaged\n" + JSON.stringify(turn("last")));
    expect(await files.searchTurns("legacy")).toEqual([
      { id: old.id, content: "\n旧问题\n\n旧回复" }, { id: "turn-last", content: "\nlast\n" }
    ]);
  });

  it("keeps a resource document out of the index and reads it back", async () => {
    const path = await directory();
    const content = "x".repeat(200_000);
    const resource = {
      type: "skill" as const, scope: "project" as const, saved: true,
      target: { name: "archify", path: "skills/archify/SKILL.md", content, files: [{ path: "skills/archify/LICENSE", content }] }
    };
    const files = await HistoryFiles.open(path);
    await files.writeTurns({ ...session("resource"), resource });
    // One saved pack used to make every history write rewrite its contents.
    expect((await readFile(join(path, "index.json"), "utf8")).length).toBeLessThan(2_000);
    expect(files.summaries()[0]?.resource).toEqual({ type: "skill", scope: "project", saved: true,
      target: { name: "archify", path: "skills/archify/SKILL.md" } });
    expect((await files.read("resource"))?.resource).toEqual(resource);
  });

  it("moves a resource document an index still carries out to its own file", async () => {
    const path = await directory();
    const content = "y".repeat(200_000);
    const resource = { type: "rule" as const, scope: "global" as const, target: { name: "house", path: "house.md", content } };
    await writeFile(join(path, "index.json"), JSON.stringify({ imported: true, order: ["old"],
      sessions: { old: { id: "old", createdAt: 1, updatedAt: 2, turnCount: 1, resource } } }));
    await writeFile(join(path, bodyName("old")), `${JSON.stringify(turn("first"))}\n`);
    const files = await HistoryFiles.open(path);
    expect((await readFile(join(path, "index.json"), "utf8")).length).toBeLessThan(2_000);
    expect((await files.read("old"))?.resource?.target?.content).toBe(content);
  });

  it("skips a damaged turn line, keeps the rest and heals the index from the body", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const path = await directory();
      const store = await openFileHistoryStore(path, new Memento());
      await store.addSuccess("first", [], workflow, "session-1");
      await store.addSuccess("second", [], workflow, "session-1");
      const file = await bodyFile(path);
      // A crash between the append and the index write, plus a torn line.
      await writeFile(file, `${(await readFile(file, "utf8")).trimEnd()}\n${JSON.stringify(turn("third"))}\n{ torn\n`);
      const reopened = await openFileHistoryStore(path, new Memento());
      expect((await reopened.sessions())[0]?.turns.map((entry) => entry.input)).toEqual(["first", "second", "third"]);
      expect(reopened.summaries()[0]?.turnCount).toBe(3);
      expect(warn).toHaveBeenCalled();
      // The repaired count is in the index now, so the next window needs no body.
      expect((await HistoryFiles.open(path)).summaries()[0]?.turnCount).toBe(3);
    } finally {
      warn.mockRestore();
    }
  });
});
