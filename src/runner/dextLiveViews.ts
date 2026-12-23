import type { UiInteraction } from "../shared/contracts/types.js";
import type { UiChangeEvent, UiLiveHandle } from "../shared/contracts/uiLive.js";
import type { UiShowResult } from "../shared/contracts/uiComposition.js";
import { openUi } from "../shared/lib/ui/interactionUi.js";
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
  private readonly views = new Map<number, UiLiveHandle>();
  private readonly actions = new Map<number, PendingAction>();
  private nextAction = 1;

  constructor(
    private readonly runId: number,
    private readonly ui: UiInteraction | undefined,
    private readonly signal: AbortSignal | undefined,
    private readonly send: (message: DextHostMessage) => void
  ) {}

  request(message: UiRequest): void {
    if (message.runId !== this.runId || !Number.isSafeInteger(message.id)) return;
    const reply = { type: "response", requestId: message.id } as const;
    try {
      const { viewId, command } = uiRequestSchema.parse(message, { jitless: true });
      this.apply(viewId, command);
    } catch (error) {
      this.send({ ...reply, error: messageOf(error) });
      return;
    }
    this.send(reply);
  }

  private apply(viewId: number, command: UiRequest["command"]): void {
    if (command.op === "open") {
      if (!this.ui) throw new Error("ui.open requires an interactive Dext host.");
      if (this.views.has(viewId)) throw new Error("Duplicate UI view.");
      const notify = (event: UiShowResult | UiChangeEvent) =>
        new Promise<void | "submit">((resolve, reject) => {
          const actionId = this.nextAction++;
          this.actions.set(viewId, { id: actionId, resolve, reject });
          this.send({ type: "uiAction", runId: this.runId, viewId, actionId, event });
        });
      const handle = openUi(this.ui, command.view, {
        onAction: notify,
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
    if (command.op === "close") return handle?.close();
    if (!handle) throw new Error("UI view is closed.");
    if (command.op === "update") handle.update(command.action, command.props);
    else if (command.op === "fields") handle.updateFields(command.fields);
    else if (command.op === "reset") handle.reset();
    else if (command.op === "errors") handle.setErrors(command.errors);
    else handle.setStatus(command.text);
  }

  private finish(viewId: number, result?: UiShowResult, error?: string): void {
    this.views.delete(viewId);
    this.actions.get(viewId)?.resolve();
    this.actions.delete(viewId);
    this.send({ type: "uiClosed", runId: this.runId, viewId, ...(result && { result }), ...(error && { error }) });
  }

  dispose(): void {
    for (const view of this.views.values()) view.close();
  }
}
