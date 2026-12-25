import type { UiViewResult } from "../shared/ui/contracts/uiView.js";
import { createDisplayView, type UiRenderView } from "../shared/ui/rendering/displayView.js";
import type { UiInteraction } from "../shared/contracts/types.js";
import type { UiChangeEvent, UiComponentEvent, UiOpenResult, UiOpenView } from "../shared/ui/contracts/uiLive.js";
import { openUi } from "../shared/ui/api/interactionUi.js";
import { uiRequestSchema, type DextHostMessage, type UiRequest } from "./dextProtocol.js";

interface PendingAction {
  id: number;
  resolve: (result?: "submit") => void;
  reject: (error: Error) => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Live UI request failed.";
}

/** Owned by one run. Waiting for a script callback must never occupy a dispatch
 * slot, since the callback can itself await an ordinary Dext API call. */
export class DextLiveViews {
  private readonly views = new Map<number, UiOpenView | UiRenderView>();
  private readonly actions = new Map<number, PendingAction>();
  private nextAction = 1;

  constructor(
    private readonly runId: number,
    private readonly ui: UiInteraction | undefined,
    private readonly signal: AbortSignal | undefined,
    private readonly send: (message: DextHostMessage) => void
  ) {}

  registerDisplay(viewId: number, initial: UiViewResult, publish: (snapshot: UiViewResult, componentId?: string) => void): void {
    if (!Number.isSafeInteger(viewId) || viewId <= 0 || this.views.has(viewId)) return;
    this.views.set(viewId, createDisplayView(`view-${this.runId}-${viewId}`, initial, publish));
  }

  request(message: UiRequest): void {
    if (message.runId !== this.runId || !Number.isSafeInteger(message.id)) return;
    const reply = { type: "response", requestId: message.id } as const;
    try {
      const { viewId, command } = uiRequestSchema.parse(message, { jitless: true });
      const result = this.apply(viewId, command);
      if (result) {
        void result.then(response => this.send({ ...reply, response }), error => this.send({ ...reply, error: messageOf(error) }));
        return;
      }
    } catch (error) {
      this.send({ ...reply, error: messageOf(error) });
      return;
    }
    this.send(reply);
  }

  private apply(viewId: number, command: UiRequest["command"]): void | Promise<unknown> {
    if (command.op === "open") {
      if (!this.ui) throw new Error("ui.open requires an interactive Dext host.");
      if (this.views.has(viewId)) throw new Error("Duplicate UI view.");
      const notify = (event: UiOpenResult | UiChangeEvent | UiComponentEvent | { type: "open" }) =>
        new Promise<void | "submit">((resolve, reject) => {
          const actionId = this.nextAction++;
          this.actions.set(viewId, { id: actionId, resolve, reject });
          this.send({ type: "uiAction", runId: this.runId, viewId, actionId, event });
        });
      const handle = openUi(this.ui, command.view, {
        onAction: notify,
        ...(command.watchOpen && { onOpen: async () => { await notify({ type: "open" }); } }),
        ...(command.watchEvents && { onEvent: async (event: UiComponentEvent) => { await notify(event); } }),
        ...(command.watchChanges && { onChange: async (event: UiChangeEvent) => { await notify(event); } })
      }, this.signal);
      this.views.set(viewId, handle);
      void handle.closed.then(
        result => this.finish(viewId, result),
        error => this.finish(viewId, undefined, messageOf(error))
      );
      return;
    }
    if (command.op === "complete") {
      const action = this.actions.get(viewId);
      if (action?.id !== command.actionId) return;
      this.actions.delete(viewId);
      if (command.error !== undefined) action.reject(new Error(command.error));
      else action.resolve(command.submit ? "submit" : undefined);
      return;
    }
    const handle = this.views.get(viewId);
    if (command.op === "close" && !handle) return;
    if (!handle) throw new Error("UI view is closed.");
    if (command.op === "component") return handle.updateComponent(command.id, command.patch);
    if ("updateContent" in handle) {
      if (command.op === "content") return handle.updateContent(command.content);
      throw new Error("This operation requires an interactive view.");
    }
    if (command.op === "content") throw new Error("This operation requires a display view.");
    if (command.op === "close") return handle.close();
    if (command.op === "values") return handle.getValues();
    if (command.op === "validate") return handle.validate();
    if (command.op === "validateField") return handle.validateField(command.name);
    if (command.op === "focus") return handle.focus(command.name);
    if (command.op === "resetFields") return handle.resetFields(command.names);
    if (command.op === "update") handle.update(command.action, command.props);
    else if (command.op === "fields") handle.updateFields(command.fields);
    else if (command.op === "reset") handle.reset();
    else if (command.op === "errors") handle.setErrors(command.errors);
    else if (command.op === "status") handle.setStatus(command.text);
  }

  private finish(viewId: number, result?: UiOpenResult, error?: string): void {
    this.views.delete(viewId);
    this.actions.get(viewId)?.resolve();
    this.actions.delete(viewId);
    this.send({ type: "uiClosed", runId: this.runId, viewId, ...(result && { result }), ...(error && { error }) });
  }

  dispose(): void {
    for (const view of this.views.values()) if ("close" in view) view.close();
    this.views.clear();
  }
}
