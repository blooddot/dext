import { expect, it, vi } from "vitest";
import { composeUiForm, uiShowSchema } from "../src/shared/contracts/uiComposition.js";
import { uiRenderArgumentsSchema, UI_VIEW_MAX_DEPTH, UI_VIEW_MAX_NODES, UI_VIEW_NODE_TYPES } from "../src/shared/contracts/uiView.js";
import type { UiFieldPatch } from "../src/shared/contracts/uiLive.js";
import { patchUiFields, resetUiFields, uiChangeEvent } from "../src/shared/lib/ui/liveFields.js";
import { UI_LIMITS, validateUiAnswers } from "../src/shared/contracts/uiForm.js";
import { interactionUi, selectionReviewUi } from "../src/shared/lib/ui/interactionUi.js";
import { ui } from "../src/shared/lib/ui/uiComponents.js";
import { renderUiFields, uiViewText } from "../src/shared/lib/ui/uiViewPresentation.js";
import { htmlUiAdapter } from "../src/shared/lib/ui/htmlUiAdapter.js";
import { ExecutionCancelledError } from "../src/shared/protocol/executionErrors.js";

const title = "Project";
const scope = ui.Select({ label: "Scope", name: "scope", options: ["Global", "Local"], defaultValue: "Local", searchable: false });
const save = ui.Button({ label: "Save", action: "save", variant: "primary" });
const cancel = ui.Button({ label: "Cancel", action: "cancel" });

it("composes an inline form with ordered layout slots and inert HTML replay", () => {
  const row = ui.Inline({ children: [ui.Text({ text: "Before" }), scope, ui.Code({ text: "<after>" })] });
  const view = ui.Form({ title, children: [ui.Section({ title: "Settings", children: [row] })], footer: [cancel, save] });
  const form = composeUiForm(view);
  const [body] = renderUiFields(htmlUiAdapter, form, [{ html: "<span>Local</span>" }]);

  expect(form).toMatchObject({ presentation: "inline", show_cancel: true, actions: [{ id: "save", primary: true }],
    fields: [{ id: "scope", type: "select", default: ["Local"], searchable: false }] });
  expect(body!.html).toMatch(/Settings.*Before.*Local.*&lt;after&gt;/);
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
  const code = ui.CodeEditor({ name: "source", label: "Source", language: "typescript", defaultValue: "@src/a.ts" });
  const dialog = ui.Dialog({ title, children: [...nodes, code] });
  const form = composeUiForm(dialog);
  const html = renderUiFields(htmlUiAdapter, form, [{ html: "code" }])[0]!.html;
  expect(form.fields).toMatchObject([{ id: "source", type: "input", editor: { language: "typescript", readOnly: false } }]);
  expect(html).toContain('data-source="assets/shot 1.png"');
  expect(html).toContain('data-kind="Video"');
  expect(html).not.toContain("<img");
  expect(uiViewText({ kind: "view", nodes })).toBe("Before\n\nClip\n\nPlot");
  const host = interactionUi({ form: async () => ({ kind: "ui", type: "form", status: "submitted",
    answers: { source: { type: "input", value: "中文@src/a.ts" } } }) });
  expect((await host.show(dialog)).values).toEqual({ source: "中文@src/a.ts" });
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
