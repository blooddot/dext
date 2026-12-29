import { interactionUi } from "../src/shared/ui/api/interactionUi.js";
import type { UiOpenHandlers } from "../src/shared/ui/contracts/uiLive.js";
import { compactAgentEvents } from "../src/features/conversations/domain/agentEventLog.js";
import { describe, expect, it, vi } from "vitest";
import { UI_LIMITS, uiCallForm } from "../src/shared/ui/contracts/uiForm.js";
import type { AgentStreamEvent } from "../src/shared/contracts/types.js";
import { InteractionController } from "../src/features/conversations/host/interactionController.js";
import type { InputNotificationTarget } from "../src/features/conversations/host/inputNotifications.js";
import { conversation, createConversationHarness } from "./conversationHarness.js";

const form = () => uiCallForm("form", {
  title: "Review",
  fields: [{ id: "approve", type: "radio", label: "Approve", options: ["Yes", "No"] }]
});

describe("InteractionController", () => {
  it("matches a form response to its own session, turn and request", async () => {
    const h = createConversationHarness();
    const events: AgentStreamEvent[] = [];
    const ui = h.interactions.uiInteraction("session", "turn", (event) => events.push(event));
    const waiting = ui.form(form());
    const state = events.at(-1)?.uiInteraction;
    expect(state?.status).toBe("waiting");
    const answer = { kind: "ui", type: "form", status: "submitted", answers: { approve: { type: "radio", selected: ["Yes"] } } };
    // Another turn or another request cannot answer this card.
    expect(h.interactions.respondUi("session", "other-turn", state!.requestId, answer)).toBe(false);
    expect(h.interactions.respondUi("session", "turn", "unknown", answer)).toBe(false);
    expect(h.interactions.respondUi("session", "turn", state!.requestId, answer)).toBe(true);
    await expect(waiting).resolves.toMatchObject({ status: "submitted" });
    // A duplicate response is no longer owned by anything.
    expect(h.interactions.respondUi("session", "turn", state!.requestId, answer)).toBe(false);
  });

  it("ends a waiting form when its turn is cancelled", async () => {
    const h = createConversationHarness();
    const ui = h.interactions.uiInteraction("session", "turn", () => undefined);
    const controller = new AbortController();
    const waiting = ui.form(form(), controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow();
  });

  it("answers an agent question only through the matching request", async () => {
    const h = createConversationHarness();
    const controller = new AbortController();
    const request = {
      id: "question",
      blocking: true,
      questions: [{ id: "choice", header: "Pick", question: "Which?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] }]
    };
    const waiting = h.interactions.requestAgentInput("session", "turn", request as never, controller.signal);
    h.interactions.respondAgent("session", "other-turn", "question", { choice: { answers: ["A"] } });
    h.interactions.respondAgent("session", "turn", "unknown", { choice: { answers: ["A"] } });
    h.interactions.respondAgent("session", "turn", "question", { choice: { answers: ["A"] } });
    await expect(waiting).resolves.toEqual({ choice: { answers: ["A"] } });
  });

  it("notifies for a waiting question and hands the focus only to the visible turn", () => {
    const targets: InputNotificationTarget[] = [];
    const controller = new InteractionController({
      notify: async () => true,
      open: async (target) => { targets.push(target); },
      turnOf: (sessionId) => sessionId === "session" ? "turn" : undefined,
      activeSessionId: () => "session",
      disposed: () => false
    });
    const waiting: AgentStreamEvent = { phase: "input", text: "", userInput: { id: "question", status: "waiting", blocking: false, questions: [] } };
    const target = { sessionId: "session", turnId: "turn", requestId: "question", kind: "agent" as const };
    controller.observeEvent("session", waiting);
    expect(controller.isWaiting(target)).toBe(true);
    controller.requestFocus(target);
    expect(controller.pendingFocus("session", "other-turn")).toBeUndefined();
    expect(controller.pendingFocus("session", "turn")).toEqual(target);
    expect(controller.pendingFocus("session", "turn")).toBeUndefined();
    controller.clearTurn("session", "turn");
    expect(controller.isWaiting(target)).toBe(false);
    expect(targets).toEqual([]);
  });

  it("does not store secret answers in history", async () => {
    const h = createConversationHarness();
    await h.seed([conversation("session")]);
    const process: AgentStreamEvent[] = [{
      phase: "input", text: "", userInput: {
        id: "question", status: "answered", blocking: false,
        questions: [
          { id: "open", header: "Name", question: "Name?", multiSelect: false, options: [], isSecret: false },
          { id: "secret", header: "Token", question: "Token?", multiSelect: false, options: [], isSecret: true }
        ],
        answers: { open: { answers: ["visible"] }, secret: { answers: ["hunter2"] } }
      }
    }];
    await h.history.addSuccess("prompt", process, { kind: "workflow", executions: [] }, "session", "agent", "turn");
    const stored = (await h.history.sessions())[0]?.turns[0]?.process[0]?.userInput;
    expect(stored?.answers?.open).toEqual({ answers: ["visible"] });
    expect(stored?.answers?.secret).toBeUndefined();
    expect(JSON.stringify(await h.history.sessions())).not.toContain("hunter2");
  });
});

function liveForm(handlers: UiOpenHandlers, signal?: AbortSignal) {
  const h = createConversationHarness();
  const events: AgentStreamEvent[] = [];
  const host = h.interactions.uiInteraction("session", "turn", event => events.push(event));
  const ui = interactionUi(host, signal);
  const view = ui.open(ui.Form({ title: "Review",
    children: [ui.Input({ name: "note", label: "Note" })],
    footer: [ui.Button({ action: "preview", label: "Preview" }), ui.Button({ action: "save", label: "Save", variant: "primary" })]
  }), handlers);
  const current = () => events.at(-1)!.uiInteraction!;
  function respond(action: string, revision = current().revision, note = "draft"): boolean {
    const reply = action === "cancel" ? { status: "cancelled", answers: {} }
      : { status: "submitted", action, answers: { note: { type: "input", value: note } } };
    return h.interactions.respondUi("session", "turn", current().requestId, { kind: "ui", type: "form", ...reply }, revision);
  }
  return { h, events, current, respond, view };
}

function observedInteractions() {
  const notify = vi.fn<(signal: AbortSignal) => Promise<boolean>>(async () => false);
  const controller = new InteractionController({
    notify, open: async () => {}, turnOf: () => "turn", activeSessionId: () => "session", disposed: () => false
  });
  const events: AgentStreamEvent[] = [];
  const host = controller.uiInteraction("session", "turn", event => {
    events.push(event);
    controller.observeEvent("session", event);
  });
  return { controller, notify, host, ui: interactionUi(host), current: () => events.at(-1)!.uiInteraction! };
}

describe("live UI", () => {
  it.each([
    { mode: "omitted", options: {}, reminders: 0 },
    { mode: "enabled", options: { notify: true }, reminders: 1 },
    { mode: "disabled", options: { notify: false }, reminders: 0 }
  ])("keeps a footerless panel interactive across updates with notify $mode", async ({ options, reminders }) => {
    const { controller, notify, ui, current } = observedInteractions();
    const onEvent = vi.fn();
    try {
      const view = ui.open(ui.Form({ title: "Run", ...options, footer: [], children: [
        ui.Text({ id: "task", text: "Start" }), ui.Switch({ name: "pause", label: "Pause" })
      ] }), { onEvent });
      const { requestId, revision } = current();
      const target = { sessionId: "session", turnId: "turn", kind: "ui" as const, requestId };
      expect(controller.respondUi("session", "turn", requestId, {
        kind: "ui", type: "form", status: "changed", name: "pause", answers: { pause: { type: "input", value: "true" } }
      }, revision)).toBe(true);
      await Promise.resolve();
      view.updateComponent("task", { text: "Next" });
      view.setStatus("Running");

      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ name: "pause", value: true }), view);
      expect(current()).toMatchObject({ status: "waiting", feedback: "Running", form: options });
      expect(controller.isWaiting(target)).toBe(true);
      expect(notify).toHaveBeenCalledTimes(reminders);
      view.close();
      await expect(view.closed).resolves.toBeUndefined();
      expect(controller.isWaiting(target)).toBe(false);
    } finally {
      controller.dispose();
    }
  });

  it.each([
    { mode: "omitted", options: {} },
    { mode: "disabled", options: { notify: false } }
  ])("only reminds for the confirmation while a dialog with notify $mode accepts a submission", async ({ options }) => {
    const { controller, notify, host, ui, current } = observedInteractions();
    try {
      const dialog = ui.show(ui.Dialog({ title: "Review", ...options, children: [ui.Text({ text: "Ready" })] }));
      const { requestId, revision } = current();
      expect(notify).not.toHaveBeenCalled();
      const confirmation = host.form(uiCallForm("confirm", { message: "Continue?" }));
      const confirmId = current().requestId;
      expect(notify).toHaveBeenCalledOnce();
      const signal = notify.mock.calls[0]![0];
      const reply = { kind: "ui", type: "form", status: "submitted", answers: {} };
      expect(controller.respondUi("session", "turn", requestId, reply, revision)).toBe(true);
      await expect(dialog).resolves.toMatchObject({ status: "submitted" });
      expect(signal.aborted).toBe(false);
      expect(controller.respondUi("session", "turn", confirmId, reply)).toBe(true);
      await expect(confirmation).resolves.toMatchObject({ status: "submitted" });
      expect(signal.aborted).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it("reminds once for ui.show with notify enabled and dismisses the reminder on cancellation", async () => {
    const { controller, notify, ui, current } = observedInteractions();
    try {
      const answer = ui.show({ type: "Dialog", title: "Review", notify: true, children: [] });
      const { requestId, revision } = current();
      expect(notify).toHaveBeenCalledOnce();
      const signal = notify.mock.calls[0]![0];
      expect(signal.aborted).toBe(false);
      expect(controller.respondUi("session", "turn", requestId, {
        kind: "ui", type: "form", status: "cancelled", answers: {}
      }, revision)).toBe(true);
      await expect(answer).resolves.toMatchObject({ status: "cancelled" });
      expect(signal.aborted).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it.each(["submitted", "cancelled"] as const)("ui.show waits for a single %s result on the live protocol", async status => {
    const h = createConversationHarness();
    try {
      const events: AgentStreamEvent[] = [];
      const host = h.interactions.uiInteraction("session", "turn", event => events.push(event));
      const ui = interactionUi(host);
      const answer = ui.show(ui.Form({ title: "Review", children: [ui.Input({ name: "note", label: "Note" })] }));
      const { requestId, revision } = events[0]!.uiInteraction!;
      expect(revision).toBe(0);

      const submitted = status === "submitted";
      const reply = { kind: "ui", type: "form", status, ...(submitted && { action: "submit" }),
        answers: submitted ? { note: { type: "input", value: "OK" } } : {} };
      expect(h.interactions.respondUi("session", "turn", requestId, reply, revision)).toBe(true);
      await expect(answer).resolves.toMatchObject({
        status, action: submitted ? "submit" : "cancel", values: submitted ? { note: "OK" } : {}
      });
      expect(h.interactions.respondUi("session", "turn", requestId, reply, revision)).toBe(false);
      expect(events.at(-1)?.uiInteraction?.status).toBe(status);
    } finally {
      h.dispose();
    }
  });

  it("accepts one action per revision and only commits the final answers", async () => {
    const { view, events, current, respond } = liveForm({
      onAction(event, handle) {
        if (event.action === "save") return "submit";
        handle.setStatus("Preview ready");
        handle.update("preview", { disabled: true, label: "Previewed" });
      }
    });
    expect(respond("preview", 0)).toBe(true);
    expect(respond("preview", 0)).toBe(false);
    expect(respond("save")).toBe(false);
    await Promise.resolve();
    expect(current()).toMatchObject({ status: "waiting", busy: false, feedback: "Preview ready" });
    expect(current().answers).toBeUndefined();
    expect(events[0]!.uiInteraction!.form.actions[0]!.label).toBe("Preview");
    expect(respond("preview")).toBe(false);
    expect(respond("save", 0)).toBe(false);
    expect(respond("save", current().revision, "final")).toBe(true);
    await expect(view.closed).resolves.toMatchObject({ status: "submitted", action: "save", values: { note: "final" } });
    const history = compactAgentEvents(events);
    expect(history).toHaveLength(1);
    expect(history[0]!.uiInteraction?.feedback).toBeUndefined();
    expect(JSON.stringify(history)).not.toContain("draft");
    expect(respond("save")).toBe(false);
    expect(() => view.update("save", { label: "Late" })).toThrow("closed");
  });

  it("keeps a rejected submission open and clears its errors on a corrected attempt", async () => {
    const { view, current, respond, events } = liveForm({
      onAction(event, controls) {
        if (event.values.note === "draft") controls.setErrors({ note: "Already taken" });
        return "submit";
      }
    });
    expect(respond("save")).toBe(true);
    await Promise.resolve();
    expect(current()).toMatchObject({ status: "waiting", busy: false, fieldErrors: { messages: { note: "Already taken" } } });
    const validation = current().fieldErrors;
    view.setStatus("Check the name");
    expect(current().fieldErrors).toEqual(validation);
    expect(respond("save", current().revision, "corrected")).toBe(true);
    await expect(view.closed).resolves.toMatchObject({ status: "submitted", values: { note: "corrected" } });
    expect(current().fieldErrors).toBeUndefined();
    expect(JSON.stringify(compactAgentEvents(events))).not.toContain("Already taken");
    expect(() => view.setErrors({})).toThrow("UI view is closed.");
  });

  it("replaces field messages atomically and allows clearing them without a submission", async () => {
    const { view, current } = liveForm({ onAction() {} });
    const errors = { note: "Invalid" };
    view.setErrors(errors);
    errors.note = "Changed";
    expect(() => view.setErrors({ note: "New", unknown: "Missing" })).toThrow("Unknown form field: unknown");
    expect(() => view.setErrors({ note: " " })).toThrow("Invalid error message for field: note");
    expect(() => view.setErrors({ note: "x".repeat(UI_LIMITS.label + 1) })).toThrow("Invalid error message for field: note");
    expect(current().fieldErrors).toEqual({ revision: 1, messages: { note: "Invalid" } });
    view.setErrors({});
    expect(current().fieldErrors?.messages).toEqual({});
    view.close();
    await expect(view.closed).resolves.toBeUndefined();
  });

  it("preserves the previous snapshot on invalid updates and closes only once", async () => {
    const { view, events, current } = liveForm({ onAction() {} });
    expect(() => view.update("missing", { label: "New" })).toThrow("Unknown form action");
    expect(() => view.update("save", { label: "  " })).toThrow();
    expect(() => view.update("save", { label: "Changed", type: "Input" } as { label: string })).toThrow();
    expect(current().revision).toBe(0);
    view.update("save", { label: "Commit" });
    expect(current().form.submit_label).toBe("Commit");
    view.close(); view.close();
    await expect(view.closed).resolves.toBeUndefined();
    expect(events.map(event => event.uiInteraction?.status)).toEqual(["waiting", "waiting", "closed"]);
  });

  it("lets cancellation win while the action is pending and ignores its late completion", async () => {
    let done!: () => void;
    const pending = new Promise<void>(resolve => { done = resolve; });
    const onCancel = vi.fn();
    const { view, current, respond } = liveForm({ onCancel, onAction: async () => { await pending; return "submit" as const; } });
    expect(respond("save")).toBe(true);
    expect(respond("cancel", 0)).toBe(true);
    done();
    await expect(view.closed).resolves.toMatchObject({ status: "cancelled", values: {} });
    expect(onCancel).toHaveBeenCalledOnce();
    expect(current().status).toBe("cancelled");
    expect(respond("save")).toBe(false);
  });

  it.each(["abort", "turn", "dispose"])("releases pending callbacks on %s", async end => {
    const controller = new AbortController();
    const { h, view, current, respond } = liveForm({ onAction() {} }, controller.signal);
    const failure = expect(view.closed).rejects.toThrow(/cancelled/i);
    h.interactions.clearTurn("other", "turn");
    expect(current().status).toBe("waiting");
    if (end === "turn") h.interactions.clearTurn("session", "turn");
    else if (end === "abort") controller.abort();
    else h.interactions.dispose();
    await failure;
    expect(current().status).toBe("closed");
    expect(respond("save")).toBe(false);
  });

  it("closes a view when its action fails without publishing answers", async () => {
    const { view, current, respond } = liveForm({ onAction() { throw new Error("Preview failed"); } });
    expect(respond("preview")).toBe(true);
    await expect(view.closed).rejects.toThrow("Preview failed");
    expect(current().status).toBe("closed");
    expect(current().answers).toBeUndefined();
  });
});
