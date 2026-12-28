import { fieldControls, patchUiFields, resetSelectedFields, resetUiFields, uiChangeEvent } from "./liveFields.js";
import { checkComponentSize, componentEvent, layoutNodes, patchComponent } from "../components/liveComponents.js";
import { definedUiProps, uiFieldPatch, type UiChangeEvent, type UiComponentEvent } from "../contracts/uiLive.js";
import { uiShowResult } from "../contracts/uiComposition.js";
import { uiQueryResponseSchema, validateUiAnswers, validateUiFormResult, type UiQueryResponse, type UiFormResult, type UiInteractionState } from "../contracts/uiForm.js";
import { updateUiAction, uiFieldErrors, uiStatusText, type UiOpenView, type UiOpenHandlers, type UiOpenResult } from "../contracts/uiLive.js";
import { ExecutionCancelledError } from "../../protocol/executionErrors.js";

let nextView = 0;

type LiveState = Omit<UiInteractionState, "sessionId" | "turnId" | "requestId">;

/** Revisions belong to one request. Only the host can commit answers or change
 * the action definitions. Intermediate answers never enter the event log. */
export function openLiveRequest(
  initial: LiveState, handlers: UiOpenHandlers, signal: AbortSignal | undefined,
  publish: (state: LiveState) => void, release: () => void
) {
  if (signal?.aborted) throw new ExecutionCancelledError();
  let state: LiveState & { revision: number } = { ...initial, revision: 0, ...(handlers.onEvent && { watchEvents: true }), ...((handlers.onChange || handlers.onEvent) && { watchChanges: true }) };
  let active = true;
  let resolve!: (value: UiOpenResult | undefined) => void;
  let reject!: (error: unknown) => void;
  const closed = new Promise<UiOpenResult | undefined>((done, fail) => { resolve = done; reject = fail; });

  type Query = NonNullable<UiInteractionState["query"]>;
  let pending: { id: number; resolve: (value: UiQueryResponse) => void; reject: (reason: Error) => void } | undefined;
  let queue = Promise.resolve();
  function query(op: Query["op"], name?: string): Promise<UiQueryResponse> {
    // Requests are serialized independently of actions so a callback can await the current draft.
    const task = queue.then(async () => {
      if (!active) throw new Error("UI view is closed.");
      if (name !== undefined && !state.form.fields.some(item => item.id === name && !item.hidden && !item.disabled)) {
        throw new Error("Unknown or inactive form field: " + name);
      }
      const id = state.revision + 1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<UiQueryResponse>((resolve, reject) => {
          pending = { id, resolve, reject };
          timer = setTimeout(() => reject(new Error("UI form query timed out.")), 10000);
          advance({ query: { id, op, ...(name !== undefined && { name }) } });
        });
      } finally {
        clearTimeout(timer);
        pending = undefined;
        state = { ...state };
        delete state.query;
      }
    });
    queue = task.then(() => {}, () => {});
    return task;
  }

  function finish(result?: UiFormResult, error?: Error): void {
    if (!active) return;
    active = false;
    pending?.reject(new Error("UI view is closed."));
    release();
    signal?.removeEventListener("abort", abort);
    const terminal: typeof state = {
      ...initial, form: state.form, revision: state.revision + 1, status: result?.status ?? "closed",
      ...(result ? { answers: result.answers, action: result.action } : {})
    };
    try {
      publish(terminal);
      const answer = result ? uiShowResult(state.form, result) : undefined;
      async function settle(): Promise<void> {
        try {
          if (answer?.status === "cancelled") await handlers.onCancel?.();
          if (error) throw error;
        } finally {
          await handlers.onClose?.(answer);
        }
      }
      void settle().then(() => resolve(answer), reject);
    } catch (cause) {
      reject(cause);
    }
  }
  function abort(): void { finish(undefined, new ExecutionCancelledError()); }
  function advance(change: Partial<Pick<UiInteractionState, "form" | "feedback" | "busy" | "fieldErrors" | "fieldUpdates" | "layoutRevision" | "componentUpdates" | "resetRevision" | "query">>): void {
    if (!active) throw new Error("UI view is closed.");
    const previous = state;
    state = { ...state, ...change, revision: state.revision + 1 };
    try { publish(state); }
    catch (error) { state = previous; throw error; }
  }
  const handle: UiOpenView = {
    id: "interactive-" + ++nextView, closed,
    async getValues() {
      const { answers } = await query("values");
      if (!answers) throw new Error("Could not read the form draft.");
      const validated = validateUiAnswers(state.form, answers, undefined, true);
      for (const field of state.form.fields) if (field.secret) delete validated[field.id];
      return uiShowResult(state.form, { kind: "ui", type: "form", status: "submitted", answers: validated }).values;
    },
    validate: async () => (await query("validate")).valid === true,
    validateField: async name => (await query("validate", name)).valid === true,
    async focus(name) {
      if (!(await query("focus", name)).valid) throw new Error("Unable to focus field: " + name);
    },
    resetFields(names) {
      const next = resetSelectedFields(state, initial.form, state.revision + 1, names);
      const messages = Object.fromEntries(Object.entries(state.fieldErrors?.messages ?? {}).filter(([key]) => names && !names.includes(key)));
      advance({ ...next, fieldErrors: { revision: state.revision + 1, messages } });
    },
    ...fieldControls(changes => {
      const next = patchUiFields(state, changes, state.revision + 1);
      const errors = Object.entries(state.fieldErrors?.messages ?? {}).filter(([name]) => !Object.hasOwn(changes, name));
      advance({ ...next, ...(state.fieldErrors && { fieldErrors: { revision: state.fieldErrors.revision, messages: Object.fromEntries(errors) } }) });
    }),
    updateComponent: (id, props) => {
      if (!active) throw new Error("UI view is closed.");
      if (typeof id !== "string" || !id) throw new Error("Expected a component id.");
      const patch = definedUiProps(props);
      const field = state.form.fields.find(item => item.componentId === id);
      if (field) return handle.updateField(field.id, uiFieldPatch.parse(patch, { jitless: true }));
      const form = patchComponent(state.form, id, patch);
      checkComponentSize(form, state.fieldUpdates);
      if (form.layout === state.form.layout) return advance({ form });
      const revision = state.revision + 1;
      const prior = state.componentUpdates;
      const update = { ...(prior && Object.hasOwn(prior, id) ? prior[id] : {}), revision };
      if (Object.hasOwn(patch, "open")) update.openRevision = revision;
      advance({ form, layoutRevision: revision, componentUpdates: { ...prior, [id]: update } });
    },
    reset: () => advance({ ...resetUiFields(initial.form, state.revision + 1), feedback: "",
      componentUpdates: {}, layoutRevision: state.revision + 1, resetRevision: state.revision + 1,
      fieldErrors: { revision: state.revision + 1, messages: {} } }),
    update: (id, props) => advance({ form: updateUiAction(state.form, id, definedUiProps(props)) }),
    setStatus: text => advance({ feedback: uiStatusText(text) }),
    setErrors: errors => advance({ fieldErrors: {
      revision: state.revision + 1, messages: uiFieldErrors(state.form, definedUiProps(errors))
    } }),
    close: () => finish()
  };
  async function dispatch(result: UiFormResult | UiChangeEvent | UiComponentEvent | { type: "open" }): Promise<void> {
    try {
      const updates = state.fieldUpdates;
      advance({ busy: true, ...("status" in result && { fieldErrors: undefined }) });
      if (!active) return;
      if (!("type" in result)) {
        const field = state.form.fields.find(item => item.id === result.name)!;
        if (handlers.onEvent && field.componentType && field.componentType !== "PasswordInput") {
          await handlers.onEvent({ type: "change", component: field.componentType, id: field.componentId ?? result.name,
            name: result.name, value: result.value }, handle);
          if (!active) return;
        }
        const pending = handlers.onChange?.(result, handle);
        if (pending) await pending;
      } else if (result.type === "open") {
        await handlers.onOpen?.(handle);
      } else if (result.type !== "form") {
        await handlers.onEvent?.(result, handle);
      } else {
        if (handlers.onEvent) {
          const action = state.form.actions.find(item => item.id === (result.action ?? state.form.actions[0]!.id))!;
          await handlers.onEvent({ type: "click", component: "Button", id: action.componentId ?? action.id, action: action.id }, handle);
          if (!active) return;
        }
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
    if (value && typeof value === "object" && "status" in value && value.status === "query") {
      const response = uiQueryResponseSchema.parse(value, { jitless: true });
      if (!pending || pending.id !== response.id || revision < response.id) return false;
      pending.resolve(response);
      pending = undefined;
      return true;
    }
    if (value && typeof value === "object" && "status" in value && value.status === "event") {
      if (!handlers.onEvent || revision !== state.revision || state.busy) return false;
      const event = componentEvent(state.form, value);
      if (event.type === "selectionChange" && event.component === "Table") {
        const target = [...layoutNodes(state.form.layout ?? [])].find(item => "id" in item && item.id === event.id);
        if (target?.type === "Table" && target.pagination?.total !== undefined) {
          handle.updateComponent(event.id, { selectedRowKeys: event.value });
        }
      }
      void dispatch(event);
      return true;
    }
    if (value && typeof value === "object" && "status" in value && value.status === "changed") {
      if (!state.watchChanges || revision !== state.revision || state.busy) return false;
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
    if (handlers.onOpen) void dispatch({ type: "open" });
    else publish(state);
    if (active) signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  }
  // Only an outstanding optimistic lock at this exact revision needs a recovery snapshot.
  function recover(revision?: number): void {
    if (active && !state.busy && revision === state.revision) advance({});
  }
  return { handle, start, respond, abort, recover };
}
