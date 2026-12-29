import { describe, expect, it, vi } from "vitest";
import type { InputExecutionResponse } from "../src/shared/contracts/types.js";
import { defaultConversationSelection } from "../src/features/conversations/domain/agentSelection.js";
import { conversation, createConversationHarness, defaultSelection } from "./conversationHarness.js";

function deferredExecution() {
  let release!: () => void;
  const executeConversation = vi.fn(() => new Promise<InputExecutionResponse>((resolve) => {
    release = () => resolve({ kind: "workflow", executions: [] });
  }));
  return { executeConversation, release: () => release() };
}

describe("ConversationController", () => {
  it("restores the saved layout, pins and the previously active tab", async () => {
    const h = createConversationHarness({
      layout: { openConversationIds: ["middle"], activeConversationId: "old" },
      pinned: ["pinned"]
    });
    const reads = vi.spyOn(h.history, "session");
    await h.seed([conversation("old"), conversation("pinned"), conversation("middle")], false);
    expect(reads.mock.calls).toEqual([["old"]]);
    expect(h.controller.summarize("middle")).toMatchObject({ id: "middle", turnCount: 0 });
    expect(h.controller.active().id).toBe("old");
    expect(h.controller.ordered()).toEqual(["pinned", "middle", "old"]);
    await h.controller.close("old");
    expect(h.controller.active().id).toBe("middle");
    await h.controller.select("pinned");
    expect(h.controller.active().id).toBe("pinned");
    expect(reads.mock.calls).toEqual([["old"], ["middle"], ["pinned"]]);
  });

  it("resets a stale running plan status when nothing is running", async () => {
    const h = createConversationHarness();
    await h.seed([{ ...conversation("session"), planStatus: "running", activePlanPath: "a.plan.md" }]);
    expect(h.controller.session("session")?.planStatus).toBe("active");
    await vi.waitFor(async () => expect((await h.history.sessions())[0]?.planStatus).toBe("active"));
    const noPlan = createConversationHarness();
    await noPlan.seed([{ ...conversation("session"), planStatus: "running" }]);
    expect(noPlan.controller.session("session")?.planStatus).toBe("new");
  });

  it("creates a tab with Agent mode and keeps each tab's composer selection apart", async () => {
    const h = createConversationHarness();
    await h.seed([conversation("first")]);
    h.controller.activate(h.controller.session("first")!);
    const firstSelection = { ...h.controller.selection("first")!, model: "first-model" };
    h.controller.setSelection("first", firstSelection);
    const created = await h.controller.start();
    expect(created.id).not.toBe("first");
    expect(h.controller.selection(created.id)?.mode).toBe("agent");
    h.controller.setSelection(created.id, { ...firstSelection, model: "second-model" });
    expect(h.controller.selection("first")?.model).toBe("first-model");
    expect(h.controller.selection(created.id)?.model).toBe("second-model");
    expect(h.controller.ordered()).toEqual(expect.arrayContaining(["first", created.id]));
  });

  it("starts a new tab and a resource tab without inherited skills or rules", async () => {
    const h = createConversationHarness({ selection: { rules: ["project:style.md"], skills: ["inherited"] } });
    await h.seed([]);
    const first = h.controller.active();
    expect(h.preferences.conversationSelection(first.id)?.skills).toBeUndefined();
    expect(h.controller.selection(first.id)?.skills).toBeUndefined();
    expect(h.controller.selection(first.id)?.rules).toBeUndefined();
    h.controller.setSelection(first.id, { ...h.controller.selection(first.id)!, skills: ["demo"] });
    const next = await h.controller.start();
    expect(h.controller.selection(next.id)?.skills).toBeUndefined();
    expect(h.preferences.conversationSelection(next.id)?.skills).toBeUndefined();
    h.controller.setSelection(next.id, { ...h.controller.selection(next.id)!, skills: ["demo"] });
    const cleared = await h.controller.start(true);
    expect(h.controller.ordered()).not.toContain(next.id);
    expect(h.controller.selection(cleared.id)?.skills).toBeUndefined();
    expect(h.preferences.conversationSelection(cleared.id)?.skills).toBeUndefined();
    const resource = await h.controller.start(false, { type: "skill", scope: "project" });
    expect(resource.resource).toEqual({ type: "skill", scope: "project" });
    expect(h.controller.selection(resource.id)?.skills).toBeUndefined();
    expect(h.controller.selection(resource.id)?.mode).toBe("ask");
  });

  it("hydrates an empty workspace despite a failed preference write and retries on the next request", async () => {
    const h = createConversationHarness();
    const update = vi.spyOn(h.state, "update").mockRejectedValueOnce(new Error("Temporary storage failure"));
    await h.seed([]);
    const initial = h.controller.active();
    const selection = h.controller.selection(initial.id)!;
    expect(selection.skills).toBeUndefined();
    expect(h.controller.ordered()).toEqual([initial.id]);
    expect(h.preferences.conversationSelection(initial.id)).toBeUndefined();
    await h.controller.postConversationState();
    expect(h.messages.at(-1)).toMatchObject({ type: "conversations", activeId: initial.id, selection });

    const updated = { ...selection, model: "updated-model" };
    h.controller.setSelection(initial.id, updated);
    await Promise.all([h.controller.hydrate(), h.controller.hydrate()]);
    expect(update).toHaveBeenCalledTimes(2);
    expect(h.controller.active()).toBe(initial);
    expect(h.preferences.conversationSelection(initial.id)).toEqual(updated);
    const next = await h.controller.start();
    expect(h.controller.ordered()).toEqual([initial.id, next.id]);
    expect(h.preferences.conversationSelection(next.id)?.skills).toBeUndefined();
  });

  it("keeps revised skill selections isolated on reopen and restart", async () => {
    const h = createConversationHarness();
    const legacy = conversation("legacy");
    const missing = conversation("missing");
    await h.state.update("dext.conversationSelections", { legacy: { skills: ["kept"] } });
    await h.seed([missing, legacy]);
    expect(h.controller.selection(legacy.id)).toMatchObject({ skills: ["kept"] });
    await h.controller.open(missing);
    expect(h.controller.selection(missing.id)?.skills).toBeUndefined();

    const switched = { ...h.controller.selection(legacy.id)!, skills: ["revised"] };
    await h.preferences.setConversationSelection(legacy.id, switched);
    h.controller.setSelection(legacy.id, switched);
    await h.controller.close(legacy.id);
    await h.controller.open(legacy);
    expect(h.controller.selection(legacy.id)).toMatchObject(switched);
    await h.controller.persistLayout();
    const restarted = createConversationHarness({ state: h.state, layout: h.controller.layout() });
    await restarted.seed([missing, legacy]);
    expect(restarted.controller.selection(legacy.id)).toMatchObject(switched);
    await restarted.controller.open(missing);
    expect(restarted.controller.selection(missing.id)?.skills).toBeUndefined();
  });

  it.each(["success", "failure"])("restores a first-turn %s without inheriting skills when preferences are missing", async (outcome) => {
    const h = createConversationHarness({
      executeConversation: async () => {
        if (outcome === "failure") throw new Error("Agent failed");
        return { kind: "workflow", executions: [] };
      }
    });
    const update = vi.spyOn(h.state, "update")
      .mockRejectedValueOnce(new Error("Storage unavailable"))
      .mockRejectedValueOnce(new Error("Storage unavailable"));
    await h.seed([]);
    await h.controller.hydrate();
    const initial = h.controller.active();
    expect(update).toHaveBeenCalledTimes(2);
    await h.coordinator.execute(initial, "agent", "first prompt");
    expect(h.preferences.conversationSelection(initial.id)).toBeUndefined();

    const persisted = await h.history.sessions();
    expect(persisted[0]?.turns).toHaveLength(1);
    const restarted = createConversationHarness({ selection: { skills: ["other"] } });
    await restarted.seed(persisted);
    expect(restarted.controller.active().id).toBe(initial.id);
    expect(restarted.controller.selection(initial.id)?.skills).toBeUndefined();

    const explicit = { ...defaultSelection, skills: ["review"] };
    await restarted.preferences.setConversationSelection(initial.id, explicit);
    const reopened = createConversationHarness({ state: restarted.state });
    await reopened.seed(persisted);
    expect(reopened.controller.selection(initial.id)?.skills).toEqual(["review"]);
  });

  it("persists a new fork selection before opening its copied history", async () => {
    const h = createConversationHarness();
    const turn = { id: "turn", createdAt: 1, input: "prompt", process: [], output: "" };
    const fork = await h.history.fork([turn]);
    const selection = defaultConversationSelection({ ...defaultSelection, rules: ["project:style.md"], skills: ["inherited"] });
    await h.preferences.setConversationSelection(fork.id, selection);
    await h.controller.open(fork);
    expect(h.controller.active()).toMatchObject({ id: fork.id, turns: [expect.objectContaining({ input: "prompt" })] });
    expect(h.controller.selection(fork.id)?.skills).toBeUndefined();
    expect(h.controller.selection(fork.id)?.rules).toBeUndefined();
    expect(h.preferences.conversationSelection(fork.id)?.skills).toBeUndefined();
  });

  it("refuses to close a running conversation and selects a neighbour otherwise", async () => {
    const execution = deferredExecution();
    const h = createConversationHarness({ executeConversation: execution.executeConversation });
    await h.seed([conversation("a"), conversation("b")]);
    h.controller.activate(h.controller.session("b")!);
    const running = h.coordinator.execute(h.controller.session("b")!, "agent", "running");
    await vi.waitFor(() => expect(h.coordinator.running("b")).toBe(true));
    await expect(h.controller.close("b")).rejects.toThrow("Stop this Dext turn");
    h.coordinator.abort("b");
    execution.release();
    await running;
    await h.controller.close("b");
    expect(h.controller.ordered()).not.toContain("b");
    expect(h.controller.session("b")).toBeUndefined();
    expect(h.controller.active().id).toBe("a");
    const saved = await h.history.session("b");
    await h.controller.open(saved!);
    expect(h.controller.active()).toBe(saved);
  });

  it("reopens saved and unsaved tabs most recent first, including consecutive requests", async ({ onTestFinished }) => {
    const h = createConversationHarness();
    onTestFinished(h.dispose);
    const turn = { id: "turn", createdAt: 1, input: "saved", process: [], output: "" };
    await h.seed([conversation("a", [turn]), conversation("b")], false);
    const empty = await h.controller.start();
    await h.controller.close("a");
    await h.controller.close(empty.id);

    await Promise.all([h.controller.reopenLastClosed(), h.controller.reopenLastClosed()]);

    expect(h.controller.ordered()).toEqual(["b", empty.id, "a"]);
    expect(h.controller.session(empty.id)).toEqual(empty);
    expect(h.controller.active()).toMatchObject({ id: "a", turns: [expect.objectContaining({ input: "saved" })] });
    expect(h.messages).toContainEqual(expect.objectContaining({ type: "activeConversation", activeId: "a", hostInitiated: true }));
    await h.controller.reopenLastClosed();
    expect(h.controller.ordered()).toEqual(["b", empty.id, "a"]);
  });

  it("skips missing, forgotten and manually reopened tabs without reviving deleted history", async ({ onTestFinished }) => {
    const h = createConversationHarness();
    onTestFinished(h.dispose);
    await h.seed(["keep", "missing", "forgotten", "manual", "deleted", "active"].map(id => conversation(id)));
    for (const id of ["keep", "missing", "forgotten", "manual"]) await h.controller.close(id);
    await h.history.remove("missing");
    await h.controller.forget("forgotten");
    await h.controller.open(conversation("manual"));
    await h.controller.forget("deleted");

    await h.controller.reopenLastClosed();

    expect(h.controller.ordered()).toEqual(["active", "manual", "keep"]);
    expect(h.controller.active().id).toBe("keep");
  });

  it("keeps the last closed tab available when a newer selection wins a pending read", async ({ onTestFinished }) => {
    const h = createConversationHarness();
    onTestFinished(h.dispose);
    await h.seed(["a", "b", "c"].map(id => conversation(id)));
    await h.controller.close("c");
    const read = vi.spyOn(h.history, "session").mockImplementationOnce(async () => {
      await h.controller.select("a");
      return conversation("c");
    });
    onTestFinished(() => read.mockRestore());

    await h.controller.reopenLastClosed();
    expect(h.controller.active().id).toBe("a");
    expect(h.controller.ordered()).toEqual(["a", "b"]);
    await h.controller.reopenLastClosed();
    expect(h.controller.active().id).toBe("c");
  });

  it("can retry reopening the only closed tab after a history read fails", async ({ onTestFinished }) => {
    const h = createConversationHarness();
    onTestFinished(h.dispose);
    await h.seed([conversation("only")]);
    await h.controller.close("only");
    const replacement = h.controller.active();
    const read = vi.spyOn(h.history, "session").mockRejectedValueOnce(new Error("History unavailable"));
    onTestFinished(() => read.mockRestore());

    await expect(h.controller.reopenLastClosed()).rejects.toThrow("History unavailable");
    expect(h.controller.active()).toBe(replacement);
    await h.controller.reopenLastClosed();
    expect(h.controller.ordered()).toEqual([replacement.id, "only"]);
    expect(h.controller.active().id).toBe("only");
  });

  it("limits reopening to the last 20 closures", async ({ onTestFinished }) => {
    const h = createConversationHarness();
    onTestFinished(h.dispose);
    const ids = Array.from({ length: 21 }, (_, i) => String(i));
    await h.seed([...ids, "active"].map(id => conversation(id)));
    for (const id of ids) await h.controller.close(id);

    for (let i = 0; i < ids.length; i++) await h.controller.reopenLastClosed();

    expect(h.controller.ordered()).toEqual(["active", ...ids.slice(1).reverse()]);
  });

  it("republishes the tab strip when an already open tab is activated", async () => {
    const h = createConversationHarness();
    await h.seed([conversation("a"), conversation("b")]);
    h.controller.activate(h.controller.session("a")!);
    h.controller.activate(h.controller.session("b")!);
    await vi.waitFor(() => expect(h.messages.filter((message) => message.type === "conversations")).toHaveLength(2));
    h.messages.length = 0;
    // A turn that ended while another tab was shown leaves the composer's copy
    // of every running flag stale; activating the tab has to refresh it, or a
    // message queued in that tab never gets sent.
    h.controller.activate(h.controller.session("a")!);
    await vi.waitFor(() => expect(h.messages.filter((message) => message.type === "conversations")).toHaveLength(1));
    const conversations = h.messages.find((message) => message.type === "conversations");
    expect(conversations).toMatchObject({ activeId: "a" });
    expect(conversations?.type === "conversations" && conversations.sessions.find((summary) => summary.id === "a")?.running).toBe(false);
  });

  it("moves a tab inside its pin group only and persists the new order", async () => {
    const h = createConversationHarness({ pinned: ["a"] });
    await h.seed([conversation("a"), conversation("b"), conversation("c")]);
    h.controller.activate(h.controller.session("c")!);
    await h.controller.move("c", "b");
    expect(h.controller.ordered()).toEqual(["a", "c", "b"]);
    await h.controller.move("b", null);
    expect(h.controller.ordered()).toEqual(["a", "c", "b"]);
    // A drop across the pinned boundary is ignored, not silently reordered.
    await h.controller.move("b", "a");
    expect(h.controller.ordered()).toEqual(["a", "c", "b"]);
    await h.controller.move("c", null);
    expect(h.controller.ordered()).toEqual(["a", "b", "c"]);
    expect(h.preferences.conversationLayout().openConversationIds).toEqual(["a", "b", "c"]);
  });

  it("forgets a conversation without leaving a pin or a selection behind", async () => {
    const h = createConversationHarness({ pinned: ["b"] });
    await h.seed([conversation("a"), conversation("b")]);
    h.controller.activate(h.controller.session("b")!);
    await h.controller.forget("b");
    expect(h.controller.session("b")).toBeUndefined();
    expect(h.preferences.isPinned("b")).toBe(false);
    expect(h.preferences.conversationSelection("b")).toBeUndefined();
  });
});
