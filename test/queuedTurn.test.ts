import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { QueuedTurns } from "../src/features/conversations/browser/queuedTurn.js";

describe("queued turns", () => {
  it("sends in order once per acknowledgement even when idle notifications repeat", () => {
    const turns = new QueuedTurns();
    turns.queue("a", { mode: "agent", source: "first" });
    turns.queue("a", { mode: "ask", source: "second" });
    expect(turns.dispatch("a")?.source).toBe("first");
    expect(turns.dispatch("a")).toBeUndefined();
    turns.acknowledge("a", true);
    expect(turns.dispatch("a")?.source).toBe("second");
    turns.acknowledge("a", true);
    expect(turns.dispatch("a")).toBeUndefined();
  });

  it("holds the selected duplicate until its turn accepts steering and keeps the rest in order", () => {
    const turns = new QueuedTurns();
    for (const source of ["same", "second", "same"]) turns.queue("a", { mode: "agent", source });
    const [first, second, third] = turns.list("a");

    expect(turns.steer("a", 2, "live")).toBe(third);
    turns.move("a", 0, 2);
    turns.remove("a", 1);
    turns.queue("a", { mode: "ask", source: "later" });
    expect(turns.steeringIndex("a")).toBe(2);
    expect(turns.pausedIds()).toEqual(["a"]);
    expect(turns.dispatch("a")).toBeUndefined();
    expect(turns.steer("a", 1, "live")).toBeUndefined();
    expect(turns.acknowledge("a", true)).toBe(false);
    expect(turns.acknowledge("a", true, "stale")).toBe(false);
    expect(turns.acknowledge("a", true, "live")).toBe(true);

    expect(turns.steeringIndex("a")).toBeUndefined();
    expect(turns.list("a")).toEqual([first, second, { mode: "ask", source: "later" }]);
    expect(turns.dispatch("a")).toBe(first);
  });

  it("keeps rejected instructions paused and allows explicit retry without resuming the queue", () => {
    const turns = new QueuedTurns();
    turns.queue("a", { mode: "agent", source: "first" });
    turns.queue("a", { mode: "agent", source: "retry" });

    turns.steer("a", 1, "live");
    turns.acknowledge("a", false, "live");

    expect(turns.dispatch("a")).toBeUndefined();
    expect(turns.steer("a", 1, "live")?.source).toBe("retry");
    expect(turns.pausedIds()).toEqual(["a"]);
    turns.acknowledge("a", true, "live");
    expect(turns.list("a")).toEqual([{ mode: "agent", source: "first" }]);
    expect(turns.isPaused("a")).toBe(true);
  });

  it("keeps a refused head paused across reloads and accepts legacy single entries", () => {
    const turns = new QueuedTurns();
    turns.replace({ a: { mode: "plan", source: "first", planPath: "p.md" } });
    turns.dispatch("a");
    turns.acknowledge("a", false);
    const restored = new QueuedTurns();
    restored.replace(turns.toRecord(), turns.pausedIds());
    expect(restored.dispatch("a")).toBeUndefined();
    restored.resume("a");
    expect(restored.dispatch("a")).toEqual({ mode: "plan", source: "first", planPath: "p.md" });
  });

  it("reorders and withdraws only the chosen messages and drops closed conversations", () => {
    const turns = new QueuedTurns();
    for (const source of ["one", "two", "three"]) turns.queue("a", { mode: "ask", source });
    turns.queue("b", { mode: "code", source: "closed" });
    turns.move("a", 2, 0);
    turns.remove("a", 1);
    turns.retain(["a"]);
    expect(turns.list("a").map(turn => turn.source)).toEqual(["three", "two"]);
    expect(turns.list("b")).toEqual([]);
  });

  it("sends a queued message to its own conversation, not the tab on screen", async () => {
    const main = await readFile(resolve("src/webview/main.ts"), "utf8");
    const flush = main.slice(main.indexOf("function flushQueuedTurn"), main.indexOf("function run()"));
    expect(flush).toContain('vscode.postMessage({ type: "executeInput", sessionId, ...turn })');
    expect(flush).not.toContain("browser.activeId");
  });
});
