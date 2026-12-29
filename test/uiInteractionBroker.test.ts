import { describe, expect, it } from "vitest";
import { UiInteractionBroker } from "../src/features/conversations/host/uiInteractionBroker.js";
import { parseUiForm, uiCallForm, type UiInteractionState } from "../src/shared/ui/contracts/uiForm.js";
const form = uiCallForm("radio", { label: "Pick", options: ["a", "b"] });
const response = { kind: "ui", type: "form", status: "submitted", answers: { answer: { type: "radio", selected: ["b"] } } };
describe("host interaction ownership", () => {
  it("serializes changes through intermediate patches without locking buttons or accepting an early submit", async () => {
    const states: UiInteractionState[] = [];
    const broker = new UiInteractionBroker();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let ready!: () => void;
    const done = new Promise<void>(resolve => { ready = resolve; });
    const view = broker.open("a", "t", form, {
      async onChange(_, live) {
        live.setStatus("Checking");
        await gate;
        live.update(form.actions[0]!.id, { disabled: true });
      }
    }, undefined, state => {
      states.push(state);
      if (state.busy === false) ready();
    });
    const id = states[0]!.requestId;
    const change = { ...response, status: "changed", name: "answer" };
    const send = (value: unknown, revision: number) => broker.respond("a", "t", id, value, revision);

    expect(send(change, 0)).toBe(true);
    expect(states.slice(1).map(state => state.busy)).toEqual(["change", "change"]);
    expect(send(change, 2)).toBe(false);
    expect(send(response, 2)).toBe(false);
    expect(states).toHaveLength(3);
    release();
    await done;

    expect(states.at(-1)).toMatchObject({ revision: 4, busy: false, form: { actions: [{ disabled: true }] } });
    expect(send(response, 4)).toBe(false);
    view.close();
    await view.closed;
  });

  it("republishes an idle live request after rejecting its current event and accepts the next submission", async () => {
    const states: UiInteractionState[] = [];
    const broker = new UiInteractionBroker();
    const view = broker.open("a", "t", form, { onEvent() {} }, undefined, state => states.push(state));
    const id = states[0]!.requestId;
    const invalid = { kind: "ui", type: "form", status: "event", id: "removed", event: "rowClick", value: 1 };

    expect(broker.respond("a", "t", id, invalid, 0)).toBe(false);
    expect(states.at(-1)).toMatchObject({ requestId: id, status: "waiting", revision: 1 });
    expect(broker.respond("a", "t", id, invalid, 0)).toBe(false);
    expect(broker.respond("a", "other", id, invalid, 1)).toBe(false);
    expect(states).toHaveLength(2);
    expect(broker.respond("a", "t", id, response, 1)).toBe(true);
    await expect(view.closed).resolves.toMatchObject({ status: "submitted" });
    expect(broker.respond("a", "t", id, invalid, 1)).toBe(false);
  });

  it("does not unlock or replace an in-flight action on an invalid concurrent event", async () => {
    const states: UiInteractionState[] = [];
    const broker = new UiInteractionBroker();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const view = broker.open("a", "t", form, { onEvent: () => pending },
      undefined, state => states.push(state));
    const id = states[0]!.requestId;
    expect(broker.respond("a", "t", id, response, 0)).toBe(true);
    expect(broker.respond("a", "t", id, { kind: "ui", type: "form", status: "event", id: "old" }, 1)).toBe(false);
    expect(states).toHaveLength(2);
    expect(states.at(-1)).toMatchObject({ revision: 1, busy: true });
    finish();
    view.close();
    await view.closed;
  });

  it("enforces the submitted action's requirements and keeps invalid responses pending", async () => {
    const broker = new UiInteractionBroker();
    const definition = parseUiForm({ title: "Review", fields: [
      { id: "feedback", type: "input", label: "Feedback", required: false, multiline: true }
    ], actions: [
      { id: "revise", label: "Revise", requires: ["feedback"] },
      { id: "approve", label: "Approve", primary: true }
    ] });
    const submitted = { kind: "ui", type: "form", status: "submitted", answers: {} };
    const states: UiInteractionState[] = [];
    const pending = broker.request("a", "t", definition, undefined, (state) => states.push(state), "r");
    for (const invalid of [submitted, { ...submitted, action: "unknown" }, { ...submitted, action: "revise" },
      { ...submitted, action: "revise", answers: { feedback: { type: "input", value: " \n " } } }]) {
      expect(broker.respond("a", "t", "r", invalid)).toBe(false);
      expect(states.map((state) => state.status)).toEqual(["waiting"]);
    }
    const revised = { ...submitted, action: "revise", answers: { feedback: { type: "input", value: "More context" } } };
    expect(broker.respond("a", "t", "r", revised)).toBe(true);
    await expect(pending).resolves.toEqual(revised);
    expect(states.at(-1)).toMatchObject({ status: "submitted", action: "revise", answers: revised.answers });
    const approval = broker.request("a", "t", definition, undefined, undefined, "approve");
    expect(broker.respond("a", "t", "approve", { ...submitted, action: "approve" })).toBe(true);
    await expect(approval).resolves.toEqual({ ...submitted, action: "approve" });
  });
  it("applies the only action's requirements to legacy responses without an action", async () => {
    const broker = new UiInteractionBroker();
    const definition = parseUiForm({ title: "Review", fields: [
      { id: "feedback", type: "input", label: "Feedback", required: false }
    ], actions: [{ id: "revise", label: "Revise", requires: ["feedback"] }] });
    const submitted = { kind: "ui", type: "form", status: "submitted", answers: {} };
    const pending = broker.request("a", "t", definition, undefined, undefined, "r");
    expect(broker.respond("a", "t", "r", submitted)).toBe(false);
    const revised = { ...submitted, answers: { feedback: { type: "input", value: "More context" } } };
    expect(broker.respond("a", "t", "r", revised)).toBe(true);
    await expect(pending).resolves.toEqual(revised);
  });
  it("cleans up when the initial state cannot be published", async () => {
    const broker = new UiInteractionBroker();
    await expect(broker.request("a", "t", form, undefined, () => { throw new Error("Publish failed"); }, "r")).rejects.toThrow("Publish failed");
    expect(broker.respond("a", "t", "r", response)).toBe(false);
    const retry = broker.request("a", "t", form, undefined, undefined, "r");
    expect(broker.respond("a", "t", "r", response)).toBe(true);
    await expect(retry).resolves.toEqual(response);
  });
  it("settles responses and all aborted waits even if terminal publishing fails", async () => {
    const broker = new UiInteractionBroker();
    const publish = (state: UiInteractionState): void => { if (state.status !== "waiting") throw new Error("Publish failed"); };
    const submitted = broker.request("a", "t", form, undefined, publish, "r");
    const failed = expect(submitted).rejects.toThrow("Publish failed");
    expect(broker.respond("a", "t", "r", response)).toBe(true);
    await failed;
    expect(broker.respond("a", "t", "r", response)).toBe(false);
    const controller = new AbortController();
    const aborted = expect(broker.request("a", "t", form, controller.signal, publish)).rejects.toThrow("cancelled");
    controller.abort(); await aborted;
    const first = expect(broker.request("a", "t", form, undefined, publish)).rejects.toThrow("cancelled");
    const second = expect(broker.request("b", "t", form, undefined, publish)).rejects.toThrow("cancelled");
    broker.dispose(); await Promise.all([first, second]);
  });
  it("isolates concurrent requests even when request IDs match", async () => {
    const broker = new UiInteractionBroker();
    const first = broker.request("a", "turn", form, undefined, undefined, "request");
    const second = broker.request("b", "turn", form, undefined, undefined, "request");
    expect(broker.respond("a", "old", "request", response)).toBe(false);
    expect(broker.respond("a", "turn", "request", { ...response, answers: { answer: { type: "radio", selected: ["unknown"] } } })).toBe(false);
    expect(broker.respond("a", "turn", "request", response)).toBe(true);
    expect(await first).toEqual(response);
    expect(broker.respond("a", "turn", "request", response)).toBe(false);
    expect(broker.respond("b", "turn", "request", response)).toBe(true);
    expect(await second).toEqual(response);
  });
  it("publishes terminal states and aborts without returning ordinary cancellation", async () => {
    const broker = new UiInteractionBroker(); const controller = new AbortController();
    const states: UiInteractionState[] = [];
    const pending = broker.request("a", "t", form, controller.signal, (state) => states.push(state));
    const rejected = expect(pending).rejects.toThrow("cancelled"); controller.abort(); await rejected;
    expect(states.map((state) => state.status)).toEqual(["waiting", "closed"]);
    expect(broker.respond("a", "t", states[0]!.requestId, response)).toBe(false);
    await expect(broker.request("a", "t", form, controller.signal)).rejects.toThrow("cancelled");
    const remaining = broker.request("a", "t", form);
    const disposed = expect(remaining).rejects.toThrow("cancelled"); broker.dispose(); await disposed;
  });
  it("validates cancellation and clears waiting exactly once", async () => {
    const broker = new UiInteractionBroker(); const states: UiInteractionState[] = [];
    const pending = broker.request("a", "t", form, undefined, (state) => states.push(state), "r");
    expect(broker.respond("a", "t", "r", { ...response, status: "cancelled" })).toBe(false);
    const cancelled = { ...response, status: "cancelled", answers: {} };
    expect(broker.respond("a", "t", "r", cancelled)).toBe(true);
    expect(await pending).toEqual(cancelled);
    broker.dispose(); expect(states.map((state) => state.status)).toEqual(["waiting", "cancelled"]);
  });
});
