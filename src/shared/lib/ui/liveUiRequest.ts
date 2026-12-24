import { fieldControls, patchUiFields, resetUiFields, uiChangeEvent } from "./liveFields.js";
import type { UiChangeEvent } from "../../contracts/uiLive.js";
import { uiShowResult, type UiShowResult } from "../../contracts/uiComposition.js";
import { validateUiFormResult, type UiFormResult, type UiInteractionState } from "../../contracts/uiForm.js";
import { updateUiAction, uiFieldErrors, uiStatusText, type UiLiveHandle, type UiLiveHandlers } from "../../contracts/uiLive.js";
import { ExecutionCancelledError } from "../../protocol/executionErrors.js";

type LiveState = Omit<UiInteractionState, "sessionId" | "turnId" | "requestId">;

/** Revisions belong to one request. Only the host can commit answers or change
 * the action definitions. Intermediate answers never enter the event log. */
export function openLiveRequest(
  initial: LiveState, handlers: UiLiveHandlers, signal: AbortSignal | undefined,
  publish: (state: LiveState) => void, release: () => void
) {
  if (signal?.aborted) throw new ExecutionCancelledError();
  let state: LiveState & { revision: number } = { ...initial, revision: 0, ...(handlers.onChange && { watchChanges: true }) };
  let active = true;
  let resolve!: (value: UiShowResult | undefined) => void;
  let reject!: (error: unknown) => void;
  const closed = new Promise<UiShowResult | undefined>((done, fail) => { resolve = done; reject = fail; });

  function finish(result?: UiFormResult, error?: Error): void {
    if (!active) return;
    active = false;
    release();
    signal?.removeEventListener("abort", abort);
    const terminal: typeof state = {
      ...initial, form: state.form, revision: state.revision + 1, status: result?.status ?? "closed",
      ...(result ? { answers: result.answers, action: result.action } : {})
    };
    try {
      publish(terminal);
      if (result?.status === "cancelled") {
        const answer = uiShowResult(state.form, result);
        void Promise.resolve(handlers.onCancel?.()).then(() => resolve(answer), reject);
        return;
      }
      if (error) reject(error);
      else resolve(result ? uiShowResult(state.form, result) : undefined);
    } catch (cause) {
      reject(cause);
    }
  }
  function abort(): void { finish(undefined, new ExecutionCancelledError()); }
  function advance(change: Partial<Pick<UiInteractionState, "form" | "feedback" | "busy" | "fieldErrors" | "fieldUpdates">>): void {
    if (!active) throw new Error("UI view is closed.");
    const previous = state;
    state = { ...state, ...change, revision: state.revision + 1 };
    try { publish(state); }
    catch (error) { state = previous; throw error; }
  }
  const handle: UiLiveHandle = {
    closed,
    ...fieldControls(changes => {
      const next = patchUiFields(state, changes, state.revision + 1);
      const errors = Object.entries(state.fieldErrors?.messages ?? {}).filter(([name]) => !Object.hasOwn(changes, name));
      advance({ ...next, ...(state.fieldErrors && { fieldErrors: { revision: state.fieldErrors.revision, messages: Object.fromEntries(errors) } }) });
    }),
    reset: () => advance({ ...resetUiFields(initial.form, state.revision + 1), feedback: "",
      fieldErrors: { revision: state.revision + 1, messages: {} } }),
    update: (id, props) => advance({ form: updateUiAction(state.form, id, props) }),
    setStatus: text => advance({ feedback: uiStatusText(text) }),
    setErrors: errors => advance({ fieldErrors: {
      revision: state.revision + 1, messages: uiFieldErrors(state.form, errors)
    } }),
    close: () => finish()
  };
  async function dispatch(result: UiFormResult | UiChangeEvent): Promise<void> {
    try {
      const updates = state.fieldUpdates;
      advance({ busy: true, ...("status" in result && { fieldErrors: undefined }) });
      if (!active) return;
      if ("name" in result) {
        const pending = handlers.onChange?.(result, handle);
        if (pending) await pending;
      } else {
        const outcome = handlers.onAction ? await handlers.onAction(uiShowResult(state.form, result), handle) : "submit";
        if (outcome === "submit" && updates === state.fieldUpdates && !Object.keys(state.fieldErrors?.messages ?? {}).length) {
          finish(result);
          return;
        }
      }
      if (active) advance({ busy: false });
    } catch (cause) {
      finish(undefined, cause instanceof Error ? cause : new Error("UI action failed.", { cause }));
    }
  }
  function respond(value: unknown, revision?: number): boolean {
    if (!active || revision === undefined || !Number.isSafeInteger(revision) || revision < 0 || revision > state.revision) return false;
    if (value && typeof value === "object" && "status" in value && value.status === "changed") {
      if (!handlers.onChange || revision !== state.revision || state.busy) return false;
      void dispatch(uiChangeEvent(state.form, value));
      return true;
    }
    const result = validateUiFormResult(state.form, value);
    // Cancellation remains available while an asynchronous action is pending.
    if (result.status === "cancelled") finish(result);
    else {
      if (revision !== state.revision || state.busy) return false;
      void dispatch(result);
    }
    return true;
  }
  function start(): void {
    publish(state);
    if (active) signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  }
  return { handle, start, respond, abort };
}
