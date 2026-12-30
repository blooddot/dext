/**
 * The `dext` module a user's TypeScript imports.
 *
 * Every export is one Dext capability. A call sends a `request` to the extension
 * host, which executes it through the ordinary runtime (contract validation
 * included), records a step, and answers. Steps are therefore recorded at the
 * built-in call boundary in user code. Custom workflow entry tracking is separate.
 *
 * The same module instance is shared by the kernel and by user code: the loader
 * maps the bare `dext` specifier to this file for the kernel and user code alike.
 */

import { refBuilders } from "../shared/lib/fileReference.ts";
import { createDextApi } from "../shared/lib/dextApi.ts";
import { ui as components } from "../shared/ui/api/uiComponents.ts";
import { toDextJson } from "./dextSerialization.mjs";
import { AsyncLocalStorage } from "node:async_hooks";

const pending = new Map();
const views = new Map();
/** The calls this run has issued and not yet answered, so `settleCalls` can wait for
 * them: the work a run started must not outlive the turn that started it. */
const inFlight = new Set();
const failures = [];
let sequence = 0;
let currentGeneration = 0;
// Attribution only: this does not enumerate or wait for background resources.
const runContext = new AsyncLocalStorage();

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "uiAction" || message.type === "uiClosed") {
    const entry = views.get(message.viewId);
    if (entry?.receive && entry.run.id === message.runId && entry.run.active) {
      // IPC events start outside the script's async context.
      runContext.run(entry.run, () => entry.receive(message));
    }
    return;
  }
  if (message.type !== "response") return;
  const entry = pending.get(message.requestId);
  if (!entry) return;
  pending.delete(message.requestId);
  entry(message);
});

/** Starts a run: a failure from an earlier attempt must not fail this one. */
export async function withRun(generation, id, task) {
  currentGeneration = generation;
  failures.length = 0;
  const run = { generation, id, active: true };
  try {
    return await runContext.run(run, task);
  } finally {
    run.active = false;
    // The host closes abandoned views on runDone. They must not keep this run alive.
    views.clear();
  }
}

export function isRunActive() {
  const run = runContext.getStore();
  return run?.active === true && run.generation === currentGeneration;
}

process.on("unhandledRejection", (error) => {
  if (isRunActive()) failures.push(error instanceof Error ? error : new Error(String(error)));
});

/** Loader-inserted entry tracking, not an implicit await. The bookkeeping Promise
 * never rejects; the returned Promise retains normal await/catch/Promise.all
 * behavior. Only an unhandled rejection fails the run. */
function trackWorkflow(value, generation) {
  if (!isRunActive() || generation !== currentGeneration || value == null || typeof value.then !== "function") return value;
  let finish;
  const completion = new Promise((resolve) => { finish = resolve; });
  inFlight.add(completion);
  function done() {
    inFlight.delete(completion);
    finish();
  }
  return Promise.resolve(value).then(
    (result) => { done(); return result; },
    (error) => {
      done();
      throw error;
    }
  );
}

/** A callee wrapper preserves optional-chain short circuiting and namespace this.
 * Nonfunctions pass through so optional calls and native call errors still work. */
export function workflowEntry(callable, generation, receiver) {
  if (typeof callable !== "function") return callable;
  return (...args) => {
    if (!isRunActive() || generation !== currentGeneration) throw new Error("The Dext workflow's run has already ended.");
    return trackWorkflow(Reflect.apply(callable, receiver, args), generation);
  };
}

/**
 * Waits for every call the run still has in flight.
 *
 * User code that calls a Dext API without `await` leaves the work behind the run: the
 * module body ends while the extension is still executing the agent the call started, so
 * the run would report success and the turn would close while the model was still
 * working — the answer, and the failure, arriving after the UI stopped listening. The run
 * waits here instead, and a floating call that failed fails the run.
 */
export async function settleCalls() {
  do {
    await Promise.allSettled([...inFlight]);
    // Drain continuations and Node's unhandledRejection notification even when a
    // workflow settled during module evaluation. This is not an idle-time heuristic.
    await new Promise((resolve) => setImmediate(resolve));
  } while (inFlight.size);
  const failure = failures.shift();
  failures.length = 0;
  return failure === undefined ? {} : { failure };
}

function flushStreams() {
  if (typeof globalThis.__dextFlushStreams === "function") globalThis.__dextFlushStreams();
}

function requireChannel() {
  if (typeof process.send !== "function") {
    throw new Error("Dext APIs are only available inside a Dext run.");
  }
}

async function exchange(payload) {
  const { id } = payload;
  flushStreams();
  const completion = new Promise((resolve, reject) => {
    pending.set(id, resolve);
    try {
      process.send(payload);
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
  inFlight.add(completion);
  try {
    return await completion;
  } finally {
    inFlight.delete(completion);
  }
}

// ui.show returns secrets to the caller, but its quiet step is still persisted.
function recordedUiResponse(view, response) {
  const values = { ...response.result.values };
  function redact(node) {
    if (node.type === "PasswordInput") delete values[node.name];
    for (const child of node.children ?? []) redact(child);
  }
  redact(view);
  return { ...response, result: { ...response.result, values } };
}

async function invoke(method, options, displayId) {
  requireChannel();
  if (!isRunActive()) throw new Error("The Dext run that started this call has already ended.");
  const args = options === undefined || options === null ? {} : options;
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new Error(`${method}() takes one object of named arguments, for example ${method}({ input: "..." }).`);
  }
  const display = method === "ui.render";
  const converted = toDextJson(args, `The arguments of ${method}()`, "", { plain: display || method === "ui.show", interaction: method === "ui.show" });
  // A call reaches Output only when it asked for `echo: true`; otherwise the step is
  // marked quiet, which hides its result from Output while the caller and history
  // keep the record. Passwords are only returned to the caller.
  const quiet = display || args.echo === true ? {} : { quiet: true };
  const id = ++sequence;
  const payload = {
    type: "request",
    id,
    method,
    arguments: converted
  };
  const reply = await exchange(payload);
  if (reply.error) {
    flushStreams();
    process.send({ type: "step", step: { method, state: "failed", error: reply.error } });
    // Only the caller decides whether this failure ends the run: a call nobody awaited
    // is covered by `unhandledRejection`, and a caught one is not a run failure.
    throw new Error(reply.error);
  }
  flushStreams();
  const response = method === "ui.show" ? recordedUiResponse(converted, reply.response) : recordedOperation(reply.response, quiet.quiet);
  process.send({ type: "step", ...(display && { viewId: displayId }), step: { method, state: "success", response, ...quiet } });
  return reply.response.result;
}

export const api = createDextApi(invoke);

/** Reads are private to the caller and never published as workflow steps. */
export const ref = {
  ...refBuilders,
  async resolve(input) {
    requireChannel();
    if (!isRunActive()) throw new Error("The Dext run that started this call has already ended.");
    const refs = typeof input === "string" ? refBuilders.parse(input).map(item => item.ref)
      : Array.isArray(input) ? input : [input];
    if (!refs.length) return [];
    const reply = await exchange({ type: "request", id: ++sequence, method: "ref.resolve",
      arguments: toDextJson({ refs }, "ref.resolve arguments") });
    if (reply.error) throw new Error(reply.error);
    return reply.response;
  }
};

// A view belongs to its creating run. The public id is informational and cannot
// be used to address another view or to reactivate a saved report.
function createView(run, viewId) {
  async function request(command) {
    if (!run.active || runContext.getStore() !== run || !views.has(viewId)) {
      if (command.op === "close" || command.op === "complete") return;
      throw new Error("UI view is closed.");
    }
    const reply = await exchange({ type: "uiRequest", runId: run.id, id: ++sequence, viewId, command });
    if (reply.error) throw new Error(reply.error);
    return reply.response;
  }
  const controls = {
    id: `view-${run.id}-${viewId}`,
    updateComponent: async (id, patch) => request(toDextJson({ op: "component", id, patch },
      "view.updateComponent()", "", { plain: true, interaction: true }))
  };
  return { controls, request };
}

function displayContent(content) {
  return Object.getOwnPropertyDescriptor(content ?? {}, "type") ? { nodes: [content] } : content;
}

async function renderView(content) {
  const run = runContext.getStore();
  const viewId = ++sequence;
  await invoke("ui.render", displayContent(content), viewId);
  const { controls, request } = createView(run, viewId);
  views.set(viewId, { run });
  return {
    ...controls,
    updateContent: async content => request({ op: "content", content: toDextJson(displayContent(content),
      "view.updateContent()", "", { plain: true }) })
  };
}

/** Callbacks never leave this process. Only the surface, validated actions and
 * small control updates cross IPC. The caller chooses when to await closed. */
async function openView(view, handlers = {}) {
  requireChannel();
  const run = runContext.getStore();
  if (!isRunActive()) throw new Error("The Dext run that started this call has already ended.");
  if (!handlers || typeof handlers !== "object" || Array.isArray(handlers)
    || Object.keys(handlers).some(key => !["onOpen", "onClose", "onEvent", "onAction", "onCancel", "onChange"].includes(key))) {
    throw new Error("ui.open expects onOpen, onClose, onEvent, onAction, onChange and onCancel handlers.");
  }
  const { onOpen, onClose, onEvent, onAction, onChange, onCancel } = handlers;
  for (const callback of [onOpen, onClose, onEvent, onAction, onChange, onCancel]) {
    if (callback !== undefined && typeof callback !== "function") throw new Error("ui.open handlers must be functions.");
  }
  const surface = toDextJson(view, "The arguments of ui.open()", "", { plain: true, interaction: true });
  const viewId = ++sequence;
  const closed = Promise.withResolvers();
  const { controls: shared, request } = createView(run, viewId);
  async function updateFields(fields) {
    return request(toDextJson({ op: "fields", fields }, "view.updateFields()", "", { plain: true, interaction: true }));
  }
  const controls = {
    ...shared,
    updateFields,
    updateField: async (name, patch) => {
      if (typeof name !== "string") throw new Error("Expected a field name.");
      return updateFields({ [name]: patch });
    },
    setValues: async values => {
      const data = toDextJson(values, "view.setValues()", "", { plain: true, interaction: true });
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a map of field values.");
      return updateFields(Object.fromEntries(Object.entries(data).map(([name, value]) => [name, { value }])));
    },
    getValues: () => request({ op: "values" }),
    validate: () => request({ op: "validate" }),
    validateField: async name => request(toDextJson({ op: "validateField", name }, "view.validateField()", "", { plain: true })),
    focus: async name => request(toDextJson({ op: "focus", name }, "view.focus()", "", { plain: true })),
    resetFields: async names => request(toDextJson({ op: "resetFields", ...(names !== undefined && { names }) }, "view.resetFields()", "", { plain: true })),
    reset: () => request({ op: "reset" }),
    update: async (action, props) => request(toDextJson({ op: "update", action, props }, "view.update()", "", { plain: true })),
    setStatus: async text => request(toDextJson({ op: "status", text }, "view.setStatus()", "", { plain: true })),
    setErrors: async errors => request(toDextJson({ op: "errors", errors }, "view.setErrors()", "", { plain: true })),
    close: () => request({ op: "close" })
  };
  async function receive(message) {
    if (message.type === "uiClosed") {
      views.delete(viewId);
      try {
        try {
          if (message.error) throw new Error(message.error);
          if (message.result?.status === "cancelled") await onCancel?.();
        } finally {
          await onClose?.(message.result);
        }
        closed.resolve(message.result);
      } catch (error) {
        closed.reject(error);
      }
      return;
    }
    const command = { op: "complete", actionId: message.actionId, submit: false };
    try {
      if (message.event.type === "open") {
        await onOpen(controls);
      } else if ("component" in message.event) {
        await onEvent(message.event, controls);
      } else if ("name" in message.event) {
        await onChange(message.event, controls);
      } else {
        const result = onAction ? await onAction(message.event, controls) : "submit";
        if (result !== undefined && result !== "submit") throw new Error('onAction must return "submit" or nothing.');
        command.submit = result === "submit";
      }
    } catch (error) {
      command.error = error instanceof Error && error.message ? error.message : "UI action failed.";
    }
    await request(command);
  }
  views.set(viewId, { run, receive });
  try {
    await request({ op: "open", view: surface, watchChanges: !!onChange, watchEvents: !!onEvent, watchOpen: !!onOpen });
    return { ...controls, closed: closed.promise };
  } catch (error) {
    views.delete(viewId);
    throw error;
  }
}

/** Interactive questions and read-only output for the current turn. */
export const ui = {
  ...components,
  open: openView,
  show: (view) => invoke("ui.show", view),
  select: (options) => invoke("ui.select", options),
  radio: (options) => invoke("ui.radio", options),
  checkbox: (options) => invoke("ui.checkbox", options),
  input: (options) => invoke("ui.input", options),
  confirm: (options) => invoke("ui.confirm", options),
  alert: (options) => invoke("ui.alert", options),
  form: (options) => invoke("ui.form", options),
  render: renderView
};

const MCP_PROXY_MARKER = Symbol("dext.mcp");

/** `mcp.<server>.<tool>({...})` without generating a name per configured tool. */
export const mcp = new Proxy({}, {
  get: (_target, server) => {
    if (typeof server !== "string") return undefined;
    return new Proxy({}, {
      get: (_inner, tool) => {
        if (typeof tool !== "string" || tool === "then" || tool === MCP_PROXY_MARKER) return undefined;
        return (options) => invoke(`mcp.${server}.${tool}`, options);
      }
    });
  }
});

// Only the caller receives a full transcript, review snapshot or script log.
function recordedOperation(response, quiet) {
  const result = response.result;
  if (!result) return response;
  switch (result.kind) {
    case "historyExport": return { ...response, result: { ...result, markdown: "" } };
    case "historySummarize": return quiet ? { ...response, result: { ...result, text: "" } } : response;
    case "reviewCollect": return { ...response, result: { ...result,
      items: quiet ? [] : result.items.map(item => ({ ...item, snapshot: "" })) } };
    case "skillsInstall":
    case "skillsUpdate": return { ...response, result: { ...result, output: "" } };
    case "historyChanges":
    case "historyList":
    case "problemsList": return quiet ? { ...response, result: { ...result, items: [] } } : response;
    default: return response;
  }
}
