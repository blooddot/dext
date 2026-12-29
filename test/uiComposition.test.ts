import { componentEvent } from "../src/shared/ui/components/liveComponents.js";
import { publicInteractionState } from "../src/features/conversations/presentation/uiInteractionPresentation.js";
import { expect, it, vi } from "vitest";
import { composeUiForm, uiShowSchema } from "../src/shared/ui/contracts/uiComposition.js";
import { uiRenderArgumentsSchema, UI_VIEW_MAX_DEPTH, UI_VIEW_MAX_NODES, UI_VIEW_NODE_TYPES } from "../src/shared/ui/contracts/uiView.js";
import type { UiFieldPatch } from "../src/shared/ui/contracts/uiLive.js";
import { patchUiFields, resetUiFields, uiChangeEvent } from "../src/shared/ui/rendering/liveFields.js";
import { UI_LIMITS, validateUiAnswers } from "../src/shared/ui/contracts/uiForm.js";
import { interactionUi, selectionReviewUi } from "../src/shared/ui/api/interactionUi.js";
import { ui } from "../src/shared/ui/api/uiComponents.js";
import { openLiveRequest } from "../src/shared/ui/rendering/liveUiRequest.js";
import { renderUiView, renderUiFields, uiViewText } from "../src/shared/ui/rendering/uiViewPresentation.js";
import { renderFeedback } from "../src/shared/ui/components/feedback/feedbackComponents.js";
import { htmlUiAdapter } from "../src/shared/ui/rendering/htmlUiAdapter.js";
import { ExecutionCancelledError } from "../src/shared/protocol/executionErrors.js";

const title = "Project";
const scope = ui.Select({ label: "Scope", name: "scope", options: ["Global", "Local"], defaultValue: "Local", searchable: false });
const save = ui.Button({ label: "Save", action: "save", variant: "primary" });
const cancel = ui.Button({ label: "Cancel", action: "cancel" });

it("rejects a non-boolean response reminder setting", () => {
  const result = uiShowSchema.safeParse({ type: "Form", title, children: [scope], notify: "false" });
  expect(result.error?.issues).toMatchObject([{ code: "invalid_type", path: ["notify"], expected: "boolean" }]);
});

function liveComponents() {
  const form = composeUiForm(ui.Dialog({ title, children: [
    ui.Toolbar({ label: "Tools", children: [ui.Button({ id: "build", action: "run", label: "Build" })] }),
    ui.Progress({ id: "progress", label: "Progress", max: 10 }),
    ui.Table({ id: "table", label: "Results", columns: ["Status"], rows: [] }),
    ui.Image({ id: "image", alt: "Preview", src: "a.png" }),
    ui.Input({ id: "editor", name: "text", label: "Text" }),
    ui.PasswordInput({ id: "secret", name: "password", label: "Password" }),
    ui.Tabs({ id: "tab", label: "Tabs", defaultValue: "one", children: [
      ui.Tab({ title: "One", value: "one", children: [] }), ui.Tab({ title: "Two", value: "two", children: [] })
    ] }),
    ui.Pagination({ id: "page", label: "Results", pageSize: 1, children: [ui.Text({ text: "1" }), ui.Text({ text: "2" })] })
  ], footer: [ui.Button({ id: "commit", label: "Save", action: "save" })] }), true);
  const publish = vi.fn();
  const release = vi.fn();
  const onEvent = vi.fn();
  const onClose = vi.fn();
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent, onClose }, undefined, publish, release);
  request.start();
  return { ...request, form, publish, release, onEvent, onClose };
}

it("tracks explicit patches across coalesced snapshots and resets versions with the original form", async () => {
  const form = composeUiForm(ui.Form({ title, children: [
    ui.Disclosure({ id: "details", title: "Details", open: false, children: [ui.Text({ text: "a" })] }),
    ui.Table({ id: "rows", label: "Rows", columns: ["Task"], rows: [["a"]] })
  ], footer: [ui.Button({ id: "finish", action: "save", label: "Save" })] }), true);
  const publish = vi.fn();
  const { handle, start } = openLiveRequest({ form, status: "waiting" }, {}, undefined, publish, () => {});
  start();
  handle.updateComponent("details", { open: false });
  handle.updateComponent("details", { title: "New", open: undefined });
  handle.updateComponent("rows", { rows: [["b"]] });
  handle.updateComponent("finish", { icon: "save" });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
    layoutRevision: 3, componentUpdates: { details: { revision: 2, openRevision: 1 }, rows: { revision: 3 } },
    form: expect.objectContaining({ actions: [expect.objectContaining({ icon: "save" })],
      layout: expect.arrayContaining([expect.objectContaining({ title: "New", open: false })]) })
  }));
  handle.reset();
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ componentUpdates: {}, resetRevision: 5, form }));
  handle.close();
  await handle.closed;
  expect(publish).toHaveBeenLastCalledWith(expect.not.objectContaining({ componentUpdates: expect.anything() }));
});

it("keeps omitted local field values and clears only explicit nulls", () => {
  const form = composeUiForm(ui.Form({ title, children: [scope, ui.Input({ name: "text", label: "Text" })] }));
  const publish = vi.fn();
  const { handle, start } = openLiveRequest({ form, status: "waiting" }, {}, undefined, publish, () => {});
  start();
  handle.setValues({ text: "draft" });
  handle.setValues({ text: undefined, scope: null });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
    fieldUpdates: {
      text: expect.objectContaining({ value: { revision: 1, answer: { type: "input", value: "draft" } } }),
      scope: expect.objectContaining({ value: { revision: 2, answer: { type: "select", selected: [] } } })
    }
  }));
  handle.close();
});

it("omits submit and cancel only for an explicit empty footer on an event-driven view", () => {
  const view = ui.Form({ title, children: [scope], footer: [] });
  expect(composeUiForm(view, true)).toMatchObject({ actions: [], show_cancel: false });
  expect(() => composeUiForm(view)).toThrow("Provide a submit action");
  expect(composeUiForm(ui.Form({ title, children: [scope] }), true))
    .toMatchObject({ actions: [{ id: "submit" }], show_cancel: true });
});

function openEventOnlyForm() {
  const form = composeUiForm(ui.Form({ title, footer: [], children: [
    ui.Switch({ name: "run", label: "Run" }), scope, ui.PasswordInput({ name: "key", label: "Key" })
  ] }), true);
  const onEvent = vi.fn();
  const onChange = vi.fn();
  const publish = vi.fn();
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent, onChange }, undefined, publish, () => {});
  request.start();
  return { ...request, onEvent, onChange, publish };
}

it("delivers successive boolean Switch and Select changes without a footer until the view is closed", async () => {
  const { handle, respond, onEvent, onChange, publish } = openEventOnlyForm();
  const change = { kind: "ui", type: "form", status: "changed", name: "run" };
  const enable = { ...change, answers: { run: { type: "input", value: "true" } } };
  const disable = { ...change, answers: { run: { type: "input", value: "false" } } };

  expect(respond(enable, 0)).toBe(true);
  expect(respond(disable, 1)).toBe(false);
  await Promise.resolve();
  expect(respond(disable, 0)).toBe(false);
  expect(respond(disable, 2)).toBe(true);
  await Promise.resolve();
  expect(respond({ ...change, name: "scope", answers: {
    ...disable.answers, scope: { type: "select", selected: ["Global"] }, key: { type: "input", value: "secret" }
  } }, 4)).toBe(true);
  await Promise.resolve();

  const toggle = { type: "change", component: "Switch", id: "run", name: "run" };
  expect(onEvent).toHaveBeenCalledTimes(3);
  expect(onEvent).toHaveBeenNthCalledWith(1, { ...toggle, value: true }, handle);
  expect(onEvent).toHaveBeenNthCalledWith(2, { ...toggle, value: false }, handle);
  expect(onEvent).toHaveBeenNthCalledWith(3, { type: "change", component: "Select", id: "scope", name: "scope", value: "Global" }, handle);
  expect(onChange).toHaveBeenLastCalledWith({ name: "scope", value: "Global", values: { run: false, scope: "Global" } }, handle);
  expect(publish.mock.lastCall?.[0]).toMatchObject({ status: "waiting", busy: false, form: { actions: [], show_cancel: false } });
  handle.close();
  await expect(handle.closed).resolves.toBeUndefined();
  expect(publish.mock.lastCall?.[0]).toMatchObject({ status: "closed" });
});

it("reads typed draft values without a footer and excludes passwords", async () => {
  const { handle, respond } = openEventOnlyForm();
  const values = handle.getValues();
  await Promise.resolve();
  expect(respond({ kind: "ui", type: "form", status: "query", id: 1, answers: {
    run: { type: "input", value: "false" }, scope: { type: "select", selected: ["Global"] },
    key: { type: "input", value: "secret" }
  } }, 1)).toBe(true);
  await expect(values).resolves.toEqual({ run: false, scope: "Global" });
  handle.close();
});

it("rejects implicit and forged submissions when the view has no submit actions", () => {
  const { handle, respond, onEvent } = openEventOnlyForm();
  const submit = { kind: "ui", type: "form", status: "submitted", answers: {} };
  expect(() => respond(submit, 0)).toThrow("Choose a form action.");
  expect(() => respond({ ...submit, action: "submit" }, 0)).toThrow("Unknown form action: submit");
  expect(onEvent).not.toHaveBeenCalled();
  handle.close();
});

it.each([
  { status: "submitted", answers: { scope: { type: "select", selected: ["Global"] } }, action: "submit", values: { scope: "Global" } },
  { status: "cancelled", answers: {}, action: "cancel", values: {} }
])("keeps the default form result when $status without an explicit action", async ({ status, answers, action, values }) => {
  const form = composeUiForm(ui.Form({ title, children: [scope] }), true);
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent: vi.fn() }, undefined, () => {}, () => {});
  request.start();
  expect(request.respond({ kind: "ui", type: "form", status, answers }, 0)).toBe(true);
  await expect(request.handle.closed).resolves.toEqual({ kind: "ui", type: "show", status, action, values });
});

it("validates an inline submit and replays the last button label without a live control or DOM id", async () => {
  const form = composeUiForm(ui.Form({ title, children: [
    ui.Input({ name: "note", label: "Note" }),
    ui.Button({ id: "commit", label: "Submit", action: "save", intent: "submit" })
  ] }));
  let current = form;
  const request = openLiveRequest({ form, status: "waiting" }, {}, undefined, state => { current = state.form; }, () => {});
  request.start();
  request.handle.updateComponent("commit", { label: "Confirm" });
  const submission = { kind: "ui", type: "form", status: "submitted", action: "save", answers: {} };
  expect(() => request.respond(submission, 1)).toThrow("Note: an answer is required");
  request.respond({ ...submission, answers: { note: { type: "input", value: "OK" } } }, 1);
  await expect(request.handle.closed).resolves.toMatchObject({ action: "save", values: { note: "OK" } });
  const html = renderUiFields(htmlUiAdapter, current, [{ html: "OK" }])[0]!.html;
  expect(html).toContain("Confirm");
  expect(html).not.toMatch(/<button|id="commit"/);
});

it("releases a failed open once and settles after the close callback", async () => {
  const calls: string[] = [];
  const request = openLiveRequest({ form: composeUiForm(ui.Dialog({ title, children: [] })), status: "waiting" }, {
    onOpen() { throw new Error("initialization failed"); },
    onClose() { calls.push("close"); }
  }, undefined, state => calls.push(state.status), () => calls.push("release"));
  request.start();
  await expect(request.handle.closed).rejects.toThrow("initialization failed");
  request.handle.close();
  expect(calls).toEqual(["waiting", "release", "closed", "close"]);
});

it("rejects duplicate ids across body and footer and ambiguous tab values", () => {
  expect(() => composeUiForm({ type: "Dialog", title, children: [{ ...scope, id: "x" }], footer: [{ ...save, id: "x" }] }))
    .toThrow("Duplicate UI component id");
  const panel = ui.Tab({ title, value: "one", children: [] });
  expect(() => composeUiForm(ui.Form({ title, children: [ui.Tabs({ label: title, children: [panel, panel] })] }))).toThrow("unique tab values");
});

it.each<[string, Record<string, unknown>, string]>([
  ["unknown", { text: "missing" }, "Unknown UI component"],
  ["progress", { value: 11 }, "Progress exceeds max"],
  ["progress", { value: undefined }, "Invalid component update"],
  ["progress", { get value() { throw new Error("getter ran"); } }, "UI updates require plain JSON properties"],
  ["progress", { type: "Text" }, "Invalid component update"],
  ["progress", { children: [] }, "Invalid component update"],
  ["table", { rows: [[1, 2]] }, "Table rows must match"],
  ["image", { src: "https://example.org/a.png" }, "local workspace"],
  ["tab", { value: "missing" }, "one valid value"],
  ["page", { value: 3 }, "one valid page"],
  ["secret", { value: "private" }, "Cannot update a secret field"],
  ["build", { action: "other" }, "Invalid component update"],
  ["table", { rows: [["x".repeat(UI_LIMITS.bytes)]] }, "size limit"]
])("rejects invalid %s updates before publishing a revision, case %#", (id, patch, error) => {
  const { handle, publish } = liveComponents();
  expect(() => handle.updateComponent(id, patch)).toThrow(error);
  expect(publish).toHaveBeenCalledTimes(1);
  handle.close();
});

it("updates display, navigation, fields and buttons then resets without mutating earlier snapshots", async () => {
  const { handle, form, publish, release, onClose, onEvent } = liveComponents();
  const original = structuredClone(form);
  handle.updateComponent("editor", { value: "edited" });
  handle.updateComponent("commit", { loading: true });
  handle.updateComponent("build", { disabled: true });
  handle.updateComponent("progress", { value: 5 });
  handle.updateComponent("image", { src: "next.png" });
  handle.updateComponent("table", { rows: [["OK"]] });
  handle.updateComponent("page", { value: 2 });
  handle.updateComponent("tab", { value: "two" });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
    revision: 8, fieldUpdates: { text: { revision: 1, value: { revision: 1, answer: { type: "input", value: "edited" } } } },
    form: expect.objectContaining({ actions: [expect.objectContaining({ id: "save", loading: true })],
      layout: expect.arrayContaining([expect.objectContaining({ id: "progress", value: 5 }),
        expect.objectContaining({ id: "image", src: "next.png" }), expect.objectContaining({ rows: [["OK"]] }),
        expect.objectContaining({ id: "page", value: 2 }), expect.objectContaining({ id: "tab", value: "two" })]) })
  }));
  expect(onEvent).not.toHaveBeenCalled();
  expect(form).toEqual(original);
  handle.reset();
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ form, resetRevision: 9 }));
  handle.close();
  handle.close();
  await expect(handle.closed).resolves.toBeUndefined();
  expect(release).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  expect(() => handle.updateComponent("progress", { value: 1 })).toThrow("UI view is closed");
});

it("rejects stale, forged and locked component clicks and excludes drafts from event data", async () => {
  const { handle, respond, onEvent } = liveComponents();
  const click = { kind: "ui", type: "form", status: "event", id: "build" };
  handle.updateComponent("build", { loading: true });
  expect(respond(click, 0)).toBe(false);
  expect(() => respond(click, 1)).toThrow("Invalid component event");
  expect(() => respond({ ...click, id: "commit" }, 1)).toThrow("Invalid component event");
  expect(() => respond({ ...click, id: "page", value: 3 }, 1)).toThrow("Invalid component event");
  handle.updateComponent("build", { loading: false });
  expect(respond(click, 2)).toBe(true);
  expect(onEvent).toHaveBeenCalledWith({ type: "click", component: "Button", id: "build", action: "run" }, handle);
  expect(respond(click, 3)).toBe(false);
  handle.close();
  await handle.closed;
});

it.each([
  ui.Badge({ text: "<Build>", tone: "info", status: "completed" }),
  ui.Empty({ text: "<No results>" })
])("renders the same escaped $type locally and in a recorded script tree", node => {
  const local = renderFeedback(htmlUiAdapter, node);
  const recorded = renderUiView(htmlUiAdapter, { kind: "view", nodes: [node] });

  expect(local.html).toContain("&lt;");
  expect(recorded?.html).toContain(local.html);
  expect(renderUiView(htmlUiAdapter, { kind: "view", nodes: [{ ...node, class: "private" }] })).toBeUndefined();
});

it.each([
  ["$ npm test\n✓ 12 tests passed", '<span class="ansi-cyan">$ npm test</span>\n<span class="ansi-green">✓ 12 tests passed</span>'],
  ["working\r\x1b[31m<failed> & done\x1b[0m", '<span class="ansi-red">&lt;failed&gt; &amp; done</span>']
])("renders terminal colors in views and forms while retaining the original copy text, case %#", (text, expected) => {
  const node = ui.TerminalOutput({ label: "Build log", text });
  const view = { kind: "view", nodes: [node] };
  const form = composeUiForm(ui.Form({ title, children: [node] }));

  for (const html of [renderUiView(htmlUiAdapter, view)?.html, renderUiFields(htmlUiAdapter, form, [])[0]?.html]) {
    expect(html).toContain("<figcaption>Build log</figcaption>");
    expect(html).toContain(expected);
    expect(html).not.toContain("working");
    expect(html).not.toContain("\x1b");
  }
  expect(uiViewText(view)).toBe("Build log\n" + text);
});

it("composes an inline form with ordered layout slots and inert HTML replay", () => {
  const row = ui.Inline({ children: [ui.Text({ text: "Before" }), ui.Separator(), scope, ui.Code({ text: "<after>" })] });
  const view = ui.Form({ title, children: [ui.Section({ title: "Settings", children: [row] })], footer: [cancel, save] });
  const form = composeUiForm(view);
  const [body] = renderUiFields(htmlUiAdapter, form, [{ html: "<span>Local</span>" }]);

  expect(form).toMatchObject({ presentation: "inline", show_cancel: true, actions: [{ id: "save", primary: true }],
    fields: [{ id: "scope", type: "select", default: ["Local"], searchable: false }] });
  expect(body!.html).toMatch(/Settings.*Before.*<hr>.*Local.*&lt;after&gt;/);
  expect(body!.html).not.toMatch(/<input|<select|<button/);
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [row] }).success).toBe(false);
  expect(Object.keys(ui)).toEqual(expect.arrayContaining(UI_VIEW_NODE_TYPES));
});

it("returns scalar and list values through the internal show API and omits unanswered optional fields", async () => {
  const host = interactionUi({ form: async () => ({ kind: "ui", type: "form", status: "submitted", answers: {
    scope: { type: "select", selected: ["Global"] }, tags: { type: "select", selected: ["A", "B"] },
    color: { type: "radio", selected: ["Red"] }, note: { type: "input", value: "  " }
  } }) });
  const result = await host.show(ui.Dialog({ title, children: [scope,
    ui.MultiSelect({ name: "tags", label: "Tags", options: ["A", "B"], defaultValue: ["A"] }),
    ui.RadioGroup({ name: "color", label: "Color", options: ["Red"] }),
    ui.Textarea({ name: "note", label: "Note", required: false }),
    ui.Input({ name: "toString", label: "Optional inherited key", required: false })
  ] }));
  expect(result).toEqual({ kind: "ui", type: "show", action: "submit", status: "submitted",
    values: { scope: "Global", tags: ["A", "B"], color: "Red" } });
});

it.each([
  [[scope, scope], [save], "duplicate field id"],
  [[{ ...scope, name: "__proto__" }], [save], "Invalid or duplicate"],
  [[{ ...scope, defaultValue: "Unknown" }], [save], "Invalid default"],
  [[scope], [save, save], "at most one primary"],
  [[scope], [save, cancel, cancel], "one ghost cancel"],
  [[scope], [cancel], "submit action"],
  [[scope], [{ ...save, requires: ["other"] }], "Unknown required field"],
  [[{ ...scope, secret: true }], [save], "Unrecognized key"],
  [[{ ...scope, class: "external" }], [save], "Unrecognized key"],
  [[ui.Text({ text: "x".repeat(UI_LIMITS.bytes) })], [save], "size limit"]
] as const)("rejects invalid controls or actions (%s, %s) with %s", (children, footer, error) => {
  expect(() => composeUiForm({ type: "Form", title, children, footer })).toThrow(error);
});

it("bounds the component count and recursive depth before parsing", () => {
  let node: unknown = scope;
  for (let i = 0; i < UI_VIEW_MAX_DEPTH; i++) node = { type: "Stack", children: [node] };
  for (const children of [[node], Array<unknown>(UI_VIEW_MAX_NODES).fill(scope)]) {
    expect(() => uiShowSchema.parse({ type: "Form", title, children })).toThrow("count or depth");
  }
});

it("validates the response against the original field options", async () => {
  const host = interactionUi({ form: async () => ({ kind: "ui", type: "form", status: "submitted", action: "save",
    answers: { scope: { type: "select", selected: ["Forged"] } } }) });
  await expect(host.show(ui.Dialog({ title, children: [scope], footer: [save] }))).rejects.toThrow("unknown option");
});

it.each(["before", "during"])("discards an aborted %s request without leaking its answer", async when => {
  const controller = new AbortController();
  const form = vi.fn(async () => {
    controller.abort();
    return { kind: "ui", type: "form", status: "submitted", answers: {} } as const;
  });
  if (when === "before") controller.abort();
  const host = interactionUi({ form }, controller.signal);
  await expect(host.show(ui.Dialog({ title, children: [] }))).rejects.toBeInstanceOf(ExecutionCancelledError);
  expect(form).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
});

it("keeps large review descriptions out of the script payload and validates the combined selection", async () => {
  const ids = Array.from({ length: UI_LIMITS.options }, (_, index) => `skill${index}`);
  const options = new Map([...ids, "extra"].map(value => [value, { value, label: value, description: "x".repeat(1500) }]));
  const review = selectionReviewUi({ form: async form => {
    expect(form.selectionReview?.skipped).toEqual(["private"]);
    expect(form.fields[0]).toMatchObject({ type: "checkbox", options: expect.arrayContaining([options.get("skill1")]) });
    return { kind: "ui", type: "form", status: "submitted", answers: { second: { type: "checkbox", selected: ["extra"] } } };
  } }, options, ["private"]);
  const result = await review.show(review.Form({ title, children: [
    review.CheckboxGroup({ name: "first", label: "Group 1", options: ids, required: false }),
    review.CheckboxGroup({ name: "second", label: "Group 2", options: ["extra"], required: false })
  ] }));
  expect(result.values).toEqual({ second: ["extra"] });
});

const linked = composeUiForm(ui.Form({ title, children: [
  scope, ui.MultiSelect({ name: "tags", label: "Tags", options: ["A", "B"], defaultValue: ["A"] }),
  ui.Textarea({ name: "note", label: "Notes", hidden: true, defaultValue: "start" })
] }));

it("updates fields together, clears named values and resets the original defaults", () => {
  const next = patchUiFields({ form: linked }, {
    scope: { options: ["Local", { label: "Other", value: "other" }], value: "other" },
    tags: { value: ["B"], disabled: true }, note: { value: null, required: false, hidden: false }
  }, 1);
  expect(next.fieldUpdates?.scope?.value?.answer).toEqual({ type: "select", selected: ["other"] });
  expect(next.fieldUpdates?.note?.value?.answer).toEqual({ type: "input", value: "" });
  const answers = { scope: { type: "select", selected: ["other"] }, tags: { type: "select", selected: ["B"] } };
  expect(validateUiAnswers(next.form, answers)).toEqual({ scope: answers.scope });
  const changed = uiChangeEvent(next.form, { kind: "ui", type: "form", status: "changed", name: "scope", answers });
  expect(changed).toEqual({ name: "scope", value: "other", values: { scope: "other" } });
  const reset = resetUiFields(linked, 2);
  expect(reset.fieldUpdates?.scope?.value?.answer).toEqual({ type: "select", selected: ["Local"] });
  expect(reset.fieldUpdates?.tags?.value?.answer).toEqual({ type: "select", selected: ["A"] });
  expect(reset.fieldUpdates?.note?.value?.answer).toEqual({ type: "input", value: "start" });
  expect(reset.form.fields[2]?.hidden).toBe(true);
});

it.each<[Record<string, UiFieldPatch>, string]>([
  [{ missing: { hidden: true } }, "Unknown form field"],
  [{ note: { options: ["X"] } }, "does not accept options"],
  [{ tags: { options: ["X", "X"] } }, "Duplicate option value"],
  [{ scope: { value: ["Global"] } }, "Invalid selection type"],
  [{ tags: { value: "A" } }, "Invalid selection type"],
  [{ tags: { value: ["B", "B"] } }, "Invalid selection for tags"],
  [{ note: { value: ["X"] } }, "Expected text"],
  [{ scope: { value: "removed" } }, "Invalid selection for scope"],
  [{ scope: {} }, "Empty field update"]
])("rejects an invalid field patch %j without changing any other field", (patch, reason) => {
  expect(() => patchUiFields({ form: linked }, { note: { hidden: false }, ...patch }, 1)).toThrow(reason);
  expect(linked.fields[2]?.hidden).toBe(true);
});

it("replays local media and canvas as inert descriptions and submits only literal code", async () => {
  const nodes = [
    ui.Image({ src: "assets/shot 1.png", alt: "Before" }),
    ui.Video({ src: "@.dext-global/attachments/demo.mp4", label: "Clip" }),
    ui.Canvas({ label: "Plot", width: 80, height: 60, shapes: [
      { type: "text", text: '<img src="x">', color: "#112233", x: 0, y: 10 }
    ] })
  ];
  const code = ui.Editor({ mode: "code", name: "source", label: "Source", language: "typescript", defaultValue: "@src/a.ts" });
  const dialog = ui.Dialog({ title, children: [...nodes, code] });
  const form = composeUiForm(dialog);
  const html = renderUiFields(htmlUiAdapter, form, [{ html: "code" }])[0]!.html;
  expect(form.fields).toMatchObject([{ id: "source", type: "input", editor: { mode: "code", language: "typescript", readOnly: false } }]);
  expect(html).toContain('data-source="assets/shot 1.png"');
  expect(html).toContain('data-kind="Video"');
  expect(html).not.toContain("<img");
  expect(uiViewText({ kind: "view", nodes })).toBe("Before\n\nClip\n\nPlot");
  const host = interactionUi({ form: async () => ({ kind: "ui", type: "form", status: "submitted",
    answers: { source: { type: "input", value: "中文@src/a.ts" } } }) });
  expect((await host.show(dialog)).values).toEqual({ source: "中文@src/a.ts" });
});

it.each(["text", "code"] as const)("keeps %s editor options and literal content in a live form", mode => {
  const source = "@src/file.ts\n第二行";
  const editor = ui.Editor({ mode, name: "notes", label: "Notes", defaultValue: source,
    lineNumbers: false, wordWrap: true, height: 144, tabSize: 4, readOnly: true });
  const form = composeUiForm(ui.Form({ title, children: [editor] }), true);

  expect(form.fields).toMatchObject([{ type: "input", componentType: "Editor", default: source, multiline: true,
    editor: { mode, lineNumbers: false, wordWrap: true, height: 144, tabSize: 4, readOnly: true } }]);
});

it.each([{}, { mode: "markdown" }, { type: "CodeEditor" }])("rejects invalid editor declarations %j", props => {
  const field = { type: "Editor", name: "notes", label: "Notes", ...props };
  const result = uiShowSchema.safeParse({ type: "Form", title, children: [field] });

  expect(result.error?.issues[0]?.path).toEqual(["children", 0]);
});

it.each([
  ui.Image({ src: "../outside.png", alt: "Outside" }),
  ui.Video({ src: "https://example.org/video.mp4", label: "External" }),
  ui.Image({ src: "file.svg", alt: "Unsupported" }),
  ui.Canvas({ label: "Too many shapes", width: 512, height: 8, shapes: Array.from({ length: 513 },
    (_, x) => ({ type: "circle" as const, color: "#1084ff", x, y: 4, radius: 2 })) }),
  ui.Canvas({ label: "Large", width: 2049, height: 1, shapes: [] }),
  ui.Canvas({ label: "Invalid", width: 10, height: 10, shapes: [{ type: "circle", color: "red", radius: 1, x: 2, y: 2 }] })
])("rejects invalid $type in both render and show", node => {
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [node] }).success).toBe(false);
  expect(uiShowSchema.safeParse(ui.Dialog({ title, children: [node] })).success).toBe(false);
});

it("keeps nested tab field slots and boolean and numeric answers through live patches and submission", async () => {
  const view = ui.Dialog({ title, children: [ui.Tabs({ label: "Pages", children: [
    ui.Tab({ title: "Build", children: [ui.Flex({ wrap: true, align: "center", children: [
      ui.FlexItem({ grow: 2, basis: "60%", children: [ui.Switch({ name: "run", label: "Run" })] }),
      ui.Disclosure({ title: "More", children: [ui.Slider({ name: "speed", label: "Speed", min: 0, max: 1, step: 0.1 })] })
    ] })] }),
    ui.Tab({ title: "Target", children: [ui.Toolbar({ label: "Scope", children: [
      ui.Menu({ name: "item", label: "Item", options: ["A", "B"] })
    ] })] })
  ] })] });
  const form = composeUiForm(view);
  const patch = patchUiFields({ form }, { run: { value: true }, speed: { value: 0.3 }, item: { value: "B" } }, 1);
  const answers = Object.fromEntries(Object.entries(patch.fieldUpdates!).map(([key, update]) => [key, update.value!.answer]));
  const host = interactionUi({ form: async () => ({ kind: "ui", type: "form", status: "submitted", answers }) });
  const html = renderUiFields(htmlUiAdapter, form, ["Run", "Speed", "B"].map(html => ({ html })))[0]!.html;
  expect(html).toMatch(/role="tablist".*flex:2 1 60%.*Run.*<details.*Speed.*B/);
  expect(uiChangeEvent(form, { kind: "ui", type: "form", status: "changed", name: "run", answers })).toMatchObject({ value: true });
  expect((await host.show(view)).values).toEqual({ run: true, speed: 0.3, item: "B" });
  expect(() => patchUiFields({ form }, { speed: { value: 0.35 } }, 2)).toThrow("step");
  expect(() => patchUiFields({ form }, { run: { value: "false" } }, 2)).toThrow("Invalid value type");
  expect(() => validateUiAnswers(form, { ...answers, speed: { type: "input", value: "9" } })).toThrow("range");
});

it("renders text-only table cells and includes every tab in the plain-text copy", () => {
  const nodes = [ui.Tabs({ label: "Report", selected: 1, children: [
    ui.Tab({ title: "Data", children: [ui.Table({ label: "Stats", columns: ["<Key>", "Count"], rows: [["<img>", 1]] })] }),
    ui.Tab({ title: "More", children: [ui.Progress({ label: "Done", value: 4, max: 8 }), ui.Tooltip({ label: "Help", text: "Details" })] })
  ] })];
  const payload = { kind: "view", nodes };
  const html = renderUiView(htmlUiAdapter, payload)!.html;
  expect(html).toContain('<th scope="col">&lt;Key&gt;</th>');
  expect(html).toContain("<td>&lt;img&gt;</td>");
  expect(uiViewText(payload)).toContain("Data\nStats\n<Key>\tCount\n<img>\t1\nMore\nDone 4 / 8\nHelp: Details");
});

it.each([
  { type: "Grid", columns: 2, minColumnWidth: 120, children: [] },
  { type: "Grid", columns: 0, children: [] },
  { type: "ScrollArea", label: title, maxHeight: 0, children: [] },
  { type: "Pagination", label: title, pageSize: 0, children: [] },
  { type: "Skeleton", label: title, lines: 13 },
  { type: "Loading", label: " " },
  { type: "FileTree", label: title, paths: ["../a"] },
  { type: "FileTree", label: title, paths: ["a/".repeat(32) + "b"] },
  { type: "Diff", label: title, patch: "\n".repeat(4096) },
  { type: "Diff", label: title, patch: "+line", mode: "unknown" },
  { type: "FlexItem", basis: "0;display:none", children: [] },
  { type: "Flex", gap: -2, children: [] },
  { type: "Tabs", label: "Tabs", selected: 1, children: [{ type: "Tab", title, children: [] }] },
  { type: "Tab", title, children: [] },
  { type: "Table", label: "Stats", columns: ["A"], rows: [["A", "B"]] },
  { type: "Toast", text: "Done", motion: "pulse" },
  { type: "Alert", text: "Done", motion: "ripple" },
  { type: "Drawer", label: "Files", motion: "shake", children: [] },
  { type: "Skeleton", label: "Wait", motion: "pulse" },
  { type: "Card", title: "Report", motion: { shared: "bad key" }, children: [] },
  { type: "Grid", motion: { enter: "fade", order: "random" }, children: [] },
  { type: "Stack", motion: { enter: "fadeUp", from: "selector" }, children: [] },
  { type: "Stack", motion: { enter: "fadeUp", delay: 5000 }, children: [] },
  { type: "Toast", text: "Done", durationMs: -1 },
  { type: "Toast", text: "Done", durationMs: 60001 },
  { type: "Toast", text: "Done", placement: "center" },
  { type: "KeyValue", label: "Count", value: 12, motion: "pulse" },
  { type: "List", dataSource: ["File"], motion: "bounce" },
  { type: "Table", label: "Stats", columns: ["A"], rows: [[1]], motion: "bounce" },
  { type: "Disclosure", title, children: [], motion: "roll" },
  { type: "Drawer", label: "Options", children: [], motion: "shimmer" },
  { type: "Popover", label: "More", children: [], motion: 150 },
  { type: "Text", text: "Busy", motion: "pulse" },
  { type: "Badge", text: "Busy", motion: "shimmer" },
  { type: "Card", title, children: [], motion: { enter: "fadeUp", duration: 1 } },
  { type: "Card", title, children: [], motion: { update: "spin" } },
  { type: "Progress", label: "Done", motion: "shimmer" },
  { type: "Progress", label: "Done", value: 101 }
])("rejects malformed $type in both read-only and interactive layouts", node => {
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [node] }).success).toBe(false);
  expect(uiShowSchema.safeParse({ type: "Dialog", title, children: [node] }).success).toBe(false);
});

it.each(["Dialog", "Form"])("propagates the %s motion preference and rejects arbitrary effects", type => {
  const surface = { type, title, children: [ui.Toast({ text: "Saved", motion: "auto" })] };
  expect(composeUiForm({ ...surface, motion: "none" })).toMatchObject({ motion: "none", layout: surface.children });
  const result = uiShowSchema.safeParse({ ...surface, motion: "bounce" });
  expect(result.error?.issues[0]?.path).toEqual(["motion"]);
});

it("retains final values and readable notifications in history without an active popover", () => {
  const payload = { kind: "view", nodes: [
    ui.Toast({ text: "Saved", placement: "floating", durationMs: 0 }),
    ui.KeyValue({ label: "Count", value: 24, motion: "roll" })
  ] };
  const html = renderUiView(htmlUiAdapter, payload)!.html;
  expect(html).toContain('data-duration="0"');
  expect(html).not.toContain("popover");
  expect(html).toContain("<dd>24</dd>");
  expect(uiViewText(payload)).toContain("Saved");
});

it("preserves card motion in list templates and keeps motion out of text exports", () => {
  const card = ui.Card({ title, motion: { enter: "fadeUp", update: "highlight" }, children: [
    ui.Text({ text: "Building", motion: "shimmer" }),
    ui.Badge({ text: "Active", status: "in_progress", motion: "pulse" })
  ] });
  const payload = { kind: "view", nodes: [ui.List({ rowKey: "key", dataSource: [{ key: 1 }], itemTemplate: card })] };

  const html = renderUiView(htmlUiAdapter, payload)!.html;
  expect(html).toContain("fadeUp");
  expect(uiViewText(payload)).toBe("Project\nBuilding\nActive");
  expect(renderUiView(htmlUiAdapter, { kind: "view", nodes: [card] })!.html)
    .toContain('data-enter="fadeUp" data-update="highlight"');
});

it("renders a metric in forms and history without changing the default pair or the exported zero", () => {
  const nodes = [ui.KeyValue({ label: "Branch", value: "main" }), ui.KeyValue({ label: "Open", value: 0, variant: "metric" })];
  const payload = { kind: "view", nodes };
  const form = composeUiForm(ui.Form({ title, children: nodes }));

  const output = renderUiView(htmlUiAdapter, payload)!.html;
  const preview = renderUiFields(htmlUiAdapter, form, [])[0]!.html;

  for (const html of [output, preview]) {
    expect(html).toContain('<dl data-ui="key-value"><dt>Branch</dt><dd>main</dd></dl>');
    expect(html).toContain('<dl data-ui="key-value" data-metric><dt>Open</dt><dd>0</dd></dl>');
  }
  expect(uiViewText(payload)).toBe("Branch: main\n\nOpen: 0");
  expect(renderUiView(htmlUiAdapter, { kind: "view", nodes: [{ ...nodes[1], variant: "large" }] })).toBeUndefined();
});

it("renders an accessible Loading placeholder and preserves its label in text exports", () => {
  const payload = { kind: "view", nodes: [ui.Loading({ label: "Loading <rows>…" })] };
  const html = renderUiView(htmlUiAdapter, payload)!.html;
  expect(html).toContain('data-ui="loading" role="status"');
  expect(html).toContain("Loading &lt;rows&gt;…");
  expect(uiViewText(payload)).toBe("Loading <rows>…");
});

it("preserves an escaped split patch for Webview hydration and the original for export", () => {
  const patch = ["--- a/one", "+++ b/one", "@@ -1,3 +1,2 @@", " same", "--- old", "-extra",
    "+++ <new>", "\\ No newline at end of file", "--- /dev/null", "+++ b/two", "@@ -0,0 +1 @@", "+new file"].join("\n");
  const payload = { kind: "view", nodes: [ui.Diff({ label: "Changes", patch, mode: "side-by-side" })] };
  const html = renderUiView(htmlUiAdapter, payload)!.html;

  expect(html).toContain('<dext-ui-diff data-ui="transcript" data-mode="side-by-side">');
  expect(html).toContain(patch.replace("<new>", "&lt;new&gt;"));
  expect(html).not.toContain("<table");
  expect(uiViewText(payload)).toBe("Changes\n" + patch);
});

it("renders grouped data and all pages as escaped HTML and plain text without touching files", () => {
  const payload = { kind: "view", nodes: [
    ui.Grid({ columns: 2, children: [
      ui.Card({ title, children: [ui.Box({ border: true, children: [ui.KeyValue({ label: "Count", value: 0 })] })] }),
      ui.ScrollArea({ label: "Logs", children: [
        ui.Pagination({ label: "Pages", pageSize: 1, children: [
          ui.Tree({ title: "Reports", children: [ui.List({ ordered: true, children: [
            ui.Diff({ label: "Patch", patch: "@@ test\n-old\n+<img>" }), ui.TerminalOutput({ label: "Log", text: "<script>" })
          ] })] }),
          ui.Drawer({ label: "Files", children: [ui.FileTree({ label: "Root", paths: ["src/a", "src\\b"] })] })
        ] })
      ] })
    ] }),
    ui.Popover({ label: "Status", children: [ui.Skeleton({ label: "Loading" }), ui.Toast({ text: "Done" })] })
  ] };
  const html = renderUiView(htmlUiAdapter, payload)!.html;
  expect(html).toContain("repeat(2, minmax(0, 1fr))");
  expect(html).toContain('data-mode="inline"><strong>Patch</strong>');
  expect(html).toContain("+&lt;img&gt;");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<img>");
  expect(html.match(/<summary>src<\/summary>/g)).toHaveLength(1);
  expect(uiViewText(payload)).toContain("Count: 0\nLogs\nPages\nReports\nPatch\n@@ test\n-old\n+<img>\nLog\n<script>\nFiles\nRoot\nsrc/a\nsrc\\b");
});

it("accepts undefined optional properties in local displays and forms while requiring paths", () => {
  const children = [
    ui.FileTree({ id: undefined, label: title, paths: ["src/a"], selectable: false }),
    ui.List({ dataSource: ["a"], pagination: { pageSize: 1, total: undefined } }),
    ui.Canvas({ label: "Plot", width: 10, height: 10, shapes: [
      { type: "line", x: 0, y: 0, x2: 1, y2: 1, color: "#123456", width: undefined }
    ] })
  ];
  const nodes = [ui.Stack({ children, gap: undefined })];
  expect(uiRenderArgumentsSchema.parse({ nodes }).nodes).toEqual(nodes);
  expect(composeUiForm(ui.Dialog({ title, children: nodes })).layout).toEqual(nodes);
  expect(() => uiRenderArgumentsSchema.parse({ nodes: [{ ...children[0], paths: undefined }] })).toThrow("paths");
});

it("does not invoke getters in a file tree when inspecting read-only output", () => {
  const getter = vi.fn(() => "src/a");
  const paths = Object.defineProperty([], "0", { get: getter, enumerable: true });
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [{ type: "FileTree", label: title, paths }] }).success).toBe(false);
  expect(getter).not.toHaveBeenCalled();
});

it("returns passwords only on submission and excludes them from live changes, patches and history", async () => {
  const view = ui.Dialog({ title, children: [ui.Grid({ children: [
    ui.PasswordInput({ name: "key", label: "Key" }),
    ui.SearchInput({ name: "query", label: "Query", required: false }),
    ui.NumberInput({ name: "amount", label: "Amount", min: -1, max: 1, step: 0.25, required: false })
  ] })] });
  const form = composeUiForm(view);
  const answers = { key: { type: "input", value: "private" }, amount: { type: "input", value: "0" } } as const;
  const change = { kind: "ui", type: "form", status: "changed", name: "amount", answers };
  expect(uiChangeEvent(form, change)).toEqual({ name: "amount", value: 0, values: { amount: 0 } });
  expect(() => uiChangeEvent(form, { ...change, name: "key" })).toThrow("Invalid change target");
  expect(() => patchUiFields({ form }, { key: { value: "private" } }, 1)).toThrow("Cannot update a secret field");
  expect(publicInteractionState({ sessionId: "s", turnId: "t", requestId: "r", status: "submitted", answers, form }).answers)
    .toEqual({ amount: answers.amount });
  expect(patchUiFields({ form }, { amount: { value: null } }, 1).fieldUpdates?.amount?.value?.answer).toEqual({ type: "input", value: "" });
  expect(validateUiAnswers(form, { ...answers, amount: { type: "input", value: "" } })).toEqual({ key: answers.key });
  expect(() => patchUiFields({ form }, { amount: { value: 1.1 } }, 1)).toThrow("range");
  expect(() => patchUiFields({ form }, { amount: { value: 0.3 } }, 1)).toThrow("step");
  const host = interactionUi({ form: async () => ({ kind: "ui", type: "form", status: "submitted", answers }) });
  expect((await host.show(view)).values).toEqual({ key: "private", amount: 0 });
});

it("rejects prefilled passwords, reversed bounds and invalid numeric defaults", () => {
  const field = { name: "x", label: title };
  expect(uiShowSchema.safeParse({ type: "Dialog", title, children: [{ type: "PasswordInput", ...field, defaultValue: "secret" }] }).success).toBe(false);
  expect(() => composeUiForm(ui.Dialog({ title, children: [ui.NumberInput({ ...field, min: 2, max: 1 })] }))).toThrow("bounds");
  expect(() => composeUiForm(ui.Dialog({ title, children: [ui.NumberInput({ ...field, defaultValue: 0.1, step: 1 })] }))).toThrow("step");
});

const keyed = ui.Table({
  id: "builds", label: "Versions", columns: [{ key: "name", title: "Name", sortable: true }], rowKey: "id",
  dataSource: [{ id: 0, name: "Alpha" }, { id: "b", name: "<beta>" }], selectable: true, pagination: { pageSize: 1 }
});
const tools = ui.Menu({ id: "tools", label: "Tools", items: [
  { label: "Export", action: "export", group: "Data", submenu: "Options" }, { label: "Delete", action: "delete", disabled: true }
] });
const dataForm = composeUiForm(ui.Form({ title, children: [
  keyed, tools, ui.Tree({ title, id: "root", selectable: true, children: [] }),
  ui.FileTree({ id: "files", label: "Files", paths: ["a.ts"], selectable: true }),
  ui.Image({ id: "cover", src: "cover.png", alt: "Cover", preview: true }),
  ui.Video({ id: "video", label: "Demo", src: "demo.mp4" })
] }), true);

it("copies all pages in column order and replays a keyed table without action controls", () => {
  const payload = { kind: "view", nodes: [keyed] };
  expect(uiViewText(payload)).toBe("Versions\nName\nAlpha\n<beta>");
  const html = renderUiFields(htmlUiAdapter, dataForm, [])[0]!.html;
  expect(html).toContain("<td>&lt;beta&gt;</td>");
  expect(html).not.toMatch(/data-menu-action|type="checkbox"|data-file=/);
  expect(() => composeUiForm(ui.Dialog({ title, children: [tools] }))).toThrow("Action menus require onEvent");
});

it("rejects accessors on structured columns and rows before evaluating them", () => {
  const read = vi.fn(() => "unexpected");
  for (const patch of [{ columns: [Object.defineProperty({}, "title", { get: read })] },
    { dataSource: [Object.defineProperty({}, "id", { get: read })] }]) {
    expect(uiRenderArgumentsSchema.safeParse({ nodes: [{ ...keyed, ...patch }] }).success).toBe(false);
  }
  expect(read).not.toHaveBeenCalled();
});

it.each([
  { dataSource: [{ id: 1 }] }, { dataSource: [{ id: 0, name: "a" }, { id: 0, name: "b" }] },
  { columns: ["Name"] }, { columns: [...keyed.columns, ...keyed.columns] }, { rows: [] },
  { pagination: { pageSize: 0 } }, { rowKey: "toString" }
])("rejects inconsistent keyed table data %j", patch => {
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [{ ...keyed, ...patch }] }).success).toBe(false);
  expect(uiShowSchema.safeParse({ type: "Form", title, children: [{ ...keyed, ...patch }] }).success).toBe(false);
});

const eventResponse = { kind: "ui", type: "form", status: "event" };

it("loads only the requested page and validates page replacements before publishing", () => {
  const first = ui.Text({ text: "First" });
  const last = ui.Text({ text: "Last" });
  const page = ui.Pagination({ id: "review", label: "Review", total: 5, pageSize: 2, value: 1, children: [first] });
  const surface = ui.Form({ title, children: [page] });
  const form = composeUiForm(surface, true);
  const event = { ...eventResponse, id: "review", value: 3 };
  const publish = vi.fn();
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent: vi.fn() }, undefined, publish, () => {});
  request.start();

  expect(componentEvent(form, event)).toMatchObject({ component: "Pagination", value: 3 });
  expect(() => componentEvent(form, { ...event, value: 4 })).toThrow("Invalid component event");
  const update = (patch: Record<string, unknown>) => request.handle.updateComponent("review", patch);
  expect(() => update({ value: 3 })).toThrow("value and children together");
  expect(() => update({ value: 3, children: [first, last] })).toThrow("valid page");
  expect(() => update({ value: 3, children: [scope] })).toThrow(/Invalid|invalid/);
  expect(() => update({ value: 3, children: [{ ...last, id: "review" }] })).toThrow("Duplicate UI component id");
  update({ value: 3, total: undefined, children: [last] });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
    form: expect.objectContaining({ layout: [expect.objectContaining({ value: 3, total: 5, children: [last] })] })
  }));
  expect(form.layout).toMatchObject([{ value: 1, children: [first] }]);
  request.handle.close();
});

it("updates a filtered total and page together and keeps the last valid page on rejected patches", () => {
  const form = composeUiForm(ui.Form({ title, children: [ui.Pagination({
    id: "review", label: "Review", value: 2, total: 20, pageSize: 10, children: []
  })] }), true);
  const publish = vi.fn();
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent: vi.fn() }, undefined, publish, () => {});
  request.start();
  const update = (props: Record<string, unknown>) => request.handle.updateComponent("review", props);

  expect(() => update({ total: 0, value: 2, children: [] })).toThrow("valid page");
  update({ total: 0, value: 1, children: [] });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
    form: expect.objectContaining({ layout: [expect.objectContaining({ value: 1, total: 0, children: [] })] })
  }));
  request.handle.close();
});

it("requires an event handler for on-demand pages", () => {
  const page = ui.Pagination({ id: "review", label: "Review", total: 10, value: 1, children: [] });
  expect(() => composeUiForm(ui.Form({ title, children: [page] }))).toThrow("requires ui.open with onEvent");
});

it.each([
  { id: "builds", event: "sort", direction: "asc", value: "name" }, { id: "builds", event: "pageChange", value: 2 },
  { id: "builds", event: "selectionChange", value: [0, "b"] }, { id: "builds", event: "rowClick", value: 0 },
  { id: "root", event: "select", value: title }, { id: "root", event: "expand", value: false },
  { id: "files", event: "select", value: "a.ts" }, { id: "tools", event: "action", value: "export" },
  { id: "video", event: "play" }, { id: "video", event: "pause" }, { id: "video", event: "ended" },
  { id: "cover", event: "preview" }
])("accepts a matching $id $event event", input => {
  const event = componentEvent(dataForm, { ...eventResponse, ...input });
  expect(event).toMatchObject({ type: input.event, id: input.id });
  if ("value" in input) expect(event).toHaveProperty(input.event === "action" ? "action" : "value", input.value);
});

it.each([
  { id: "builds", event: "sort", direction: "asc", value: "id" }, { id: "builds", event: "pageChange", value: 3 },
  { id: "builds", event: "selectionChange", value: [0, 0] }, { id: "builds", event: "rowClick", value: "0" },
  { id: "files", event: "select", value: "missing.ts" }, { id: "tools", event: "action", value: "delete" },
  { id: "video", event: "preview" }, { id: "cover", event: "preview", value: true }
])("rejects a forged $id $event payload", input => {
  expect(() => componentEvent(dataForm, { ...eventResponse, ...input })).toThrow("Invalid component event");
});

it("validates code points and selection counts on submission but allows incomplete drafts", () => {
  const form = composeUiForm(ui.Dialog({ title, children: [
    ui.Input({ name: "who", label: "Name", rules: [{ required: true, message: "Missing" }, { minLength: 2, maxLength: 2, message: "Two characters" }] }),
    ui.MultiSelect({ name: "tags", label: "Tags", options: ["A", "B"], required: false, rules: [{ minLength: 2, message: "Choose two" }] })
  ] }));
  expect(() => validateUiAnswers(form, {})).toThrow("Missing");
  const draft = { who: { type: "input", value: "😀" } };
  expect(validateUiAnswers(form, draft, undefined, true)).toEqual(draft);
  expect(() => validateUiAnswers(form, draft)).toThrow("Two characters");
  const answer = { who: { type: "input", value: "😀a" } };
  expect(validateUiAnswers(form, answer)).toEqual(answer);
  expect(() => validateUiAnswers(form, { ...answer, tags: { type: "select", selected: ["A"] } })).toThrow("Choose two");
});

it("serializes draft queries, excludes secrets and ignores replies to earlier requests", async () => {
  const { handle, respond, publish } = liveComponents();
  const values = handle.getValues();
  const valid = handle.validate();
  await Promise.resolve();
  const reply = { kind: "ui", type: "form", status: "query", id: 1 };
  expect(respond({ ...reply, answers: { text: { type: "input", value: "abc" }, password: { type: "input", value: "secret" } } }, 1)).toBe(true);
  await expect(values).resolves.toEqual({ text: "abc" });
  expect(publish.mock.lastCall?.[0]).toMatchObject({ query: { op: "validate", id: 2 } });
  expect(respond({ ...reply, valid: true }, 2)).toBe(false);
  expect(respond({ ...reply, valid: false, id: 2 }, 2)).toBe(true);
  await expect(valid).resolves.toBe(false);
  await expect(handle.focus("absent")).rejects.toThrow("Unknown or inactive form field");
  expect(() => handle.resetFields(["text", "text"])).toThrow("unique field names");
  expect(() => handle.resetFields(["missing"])).toThrow("Unknown form field");
  handle.close();
});

it("releases pending queries on timeout and view closure", async () => {
  vi.useFakeTimers();
  try {
    const { handle } = liveComponents();
    const timed = expect(handle.getValues()).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(10000);
    await timed;
    const pending = expect(handle.validate()).rejects.toThrow("view is closed");
    await Promise.resolve();
    handle.close();
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("preserves disclosure children and validates metadata updates and icon-only labels", () => {
  const form = composeUiForm(ui.Dialog({ title, children: [
    ui.Disclosure({ id: "process", title: "Process", children: [scope] }),
    ui.Button({ label: "Refresh", icon: "refresh", iconOnly: true, action: "refresh" })
  ] }), true);
  let latest = form;
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent: vi.fn() }, undefined,
    state => { latest = state.form; }, () => {});
  request.start();
  request.handle.updateComponent("process", { open: true, meta: "<ready>", title: "Steps" });
  const rendered = renderUiFields(htmlUiAdapter, latest, [{ html: "Local" }])[0]!.html;
  expect(rendered).toContain("Steps");
  expect(rendered).toContain("&lt;ready&gt;");
  expect(rendered).toContain("Local");
  expect(() => request.handle.updateComponent("process", { hidden: true })).toThrow("Invalid disclosure update");
  expect(() => request.handle.updateComponent("process", { meta: 3 })).toThrow("expected string");
  request.handle.reset();
  expect(latest.layout?.[0]).toEqual(form.layout?.[0]);
  request.handle.close();
  expect(uiShowSchema.safeParse(ui.Dialog({ title, footer: [
    ui.Button({ label: "Missing icon", action: "save", iconOnly: true })
  ], children: [] })).success).toBe(false);
});

it("keeps validated icons through live footer changes and resets them on reset", () => {
  const form = composeUiForm(ui.Dialog({ title, children: [], footer: [
    ui.Button({ id: "execute", action: "run", label: "Run", icon: "play", iconOnly: true })
  ] }), true);
  let latest = form;
  const request = openLiveRequest({ form, status: "waiting" }, { onEvent: vi.fn() }, undefined,
    state => { latest = state.form; }, () => {});
  request.start();
  request.handle.updateComponent("execute", { label: "Stop", icon: "debug-stop" });
  expect(latest.actions[0]).toMatchObject({ label: "Stop", icon: "debug-stop", iconOnly: true });
  expect(() => request.handle.updateComponent("execute", { icon: "play extra" })).toThrow(/icon/);
  expect(latest.actions[0]!.icon).toBe("debug-stop");
  request.handle.reset();
  expect(latest.actions[0]).toMatchObject({ label: "Run", icon: "play" });
  request.handle.close();
});

it.each([{ icon: "save other" }, { checked: "all" }, { description: 1 }])(
  "rejects malformed action menu properties %j", props => {
    const parsed = uiShowSchema.safeParse({ type: "Dialog", title, children: [
      { type: "Menu", id: "tools", label: "Tools", items: [{ label: "Open", action: "open", ...props }] }
    ] });
    expect(parsed.success).toBe(false);
  }
);
