import { expect, it } from "vitest";
import { ui } from "../src/shared/ui/api/uiComponents.js";
import { stepSummary } from "../src/shared/ui/components/feedback/steps.js";
import { composeUiForm, uiShowSchema } from "../src/shared/ui/contracts/uiComposition.js";
import { uiRenderArgumentsSchema, type UiViewResult } from "../src/shared/ui/contracts/uiView.js";
import { createDisplayView } from "../src/shared/ui/rendering/displayView.js";
import { htmlUiAdapter } from "../src/shared/ui/rendering/htmlUiAdapter.js";
import { openLiveRequest } from "../src/shared/ui/rendering/liveUiRequest.js";
import { renderUiFields, renderUiView, uiViewText } from "../src/shared/ui/rendering/uiViewPresentation.js";

it.each(["in_progress", "paused", "waiting", "failed", "blocked"] as const)(
  "marks only the active stage in %s state and escapes the task in history", status => {
    const steps = ui.Steps({ task: "<Task>", statusLabel: "Status", items: [
      { title: "Build", status: "completed" }, { title: "Lint", status: "skipped" },
      { title: "Test", status }, { title: "Deploy" }
    ] });
    const payload = { kind: "view", nodes: [steps] };

    const html = renderUiView(htmlUiAdapter, payload)!.html;

    expect(stepSummary(steps)).toMatchObject({ current: 2, count: "3 / 4" });
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toContain('data-status="' + status + '" aria-current="step"');
    expect(html).toContain("&lt;Task&gt;");
    expect(uiViewText(payload)).toContain("Test (" + status + ")\nDeploy");
  }
);

it("keeps an earlier failure visible while marking the running step as current", () => {
  const steps = ui.Steps({ items: [
    { title: "Format", status: "failed" }, { title: "Types", status: "in_progress" }, { title: "Test", status: "pending" }
  ] });

  const html = renderUiView(htmlUiAdapter, { kind: "view", nodes: [steps] })!.html;

  expect(stepSummary(steps)).toEqual({ current: 1, count: "2 / 3" });
  expect(html).toContain('data-status="failed"');
  expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  expect(html).toContain('data-status="in_progress" aria-current="step"');
});

it.each([
  { items: [] }, { items: Array.from({ length: 129 }, () => ({ title: "Large" })) },
  { items: [{ title: " " }] }, { items: [{ title: "Build", status: "unknown" }] },
  { items: [{ title: "Build" }], orientation: "diagonal" }
])("rejects invalid stage definitions on both input boundaries ($#)", props => {
  const nodes = [{ type: "Steps", ...props }];
  expect(uiRenderArgumentsSchema.safeParse({ nodes }).success).toBe(false);
  expect(uiShowSchema.safeParse({ type: "Form", title: "Build", children: nodes }).success).toBe(false);
});

it.each([
  ["metaId", "row"], ["metaId", "nested"], ["summaryId", "missing"], ["summaryId", "fields"]
])("rejects an invalid %s reference to %s", (property, id) => {
  const result = uiShowSchema.safeParse({ type: "Form", title: "Run", [property]: id, children: [
    ui.Inline({ id: "row", children: [ui.Text({ id: "nested", text: "Ready" })] }),
    ui.Inline({ id: "fields", children: [ui.Input({ name: "note", label: "Note" })] })
  ] });

  expect(result.success).toBe(false);
  expect(result.error?.issues).toMatchObject([{ code: "custom", path: [property] }]);
});

it("preserves toolbar fields across retries and records the last valid snapshot when closed", async () => {
  const steps = ui.Steps({ id: "flow", items: [{ title: "Build", status: "completed" }, { title: "Test", status: "failed" }] });
  const form = composeUiForm(ui.Form({ title: "Run", collapsible: true, help: "Info", children: [
    steps, ui.Toolbar({ label: "Options", compact: true, trailing: true, children: [
      ui.Switch({ name: "pause", label: "Pause" }), ui.Text({ text: "Next" })
    ] })
  ], footer: [] }), true);
  let last = form;
  const live = openLiveRequest({ form, status: "waiting" }, { onEvent() {} }, undefined, state => { last = state.form; }, () => {});
  live.start();

  live.handle.updateComponent("flow", { task: "Retry", items: [{ title: "Build", status: "in_progress" }, { title: "Test" }] });
  expect(last.layout?.[0]).toMatchObject({ task: "Retry", items: [{ status: "in_progress" }, { title: "Test" }] });
  live.handle.updateComponent("flow", { task: "Done", items: [{ title: "Build", status: "completed" }, { title: "Test", status: "skipped" }] });
  expect(() => live.handle.updateComponent("flow", { items: [] })).toThrow("items");
  live.handle.close();
  await live.handle.closed;

  expect(last).toMatchObject({ collapsible: true, help: "Info", actions: [], fields: [{ id: "pause" }] });
  expect(last.layout?.[1]).toBe(form.layout?.[1]);
  const html = renderUiFields(htmlUiAdapter, last, [{ html: "Pause" }])[0]!.html;
  expect(html).toContain("Done");
  expect(html).toContain("data-compact data-trailing");
  expect(html).not.toContain("Retry");
});

it("updates a read-only sequence without inventing an active stage", () => {
  const start = ui.Steps({ id: "flow", items: [{ title: "First" }] });
  let snapshot: UiViewResult = { kind: "view", nodes: [start] };
  const view = createDisplayView("output", snapshot, value => { snapshot = value; });

  view.updateComponent("flow", { orientation: "vertical", items: [{ title: "First", status: "skipped" }] });

  expect(stepSummary(start).count).toBe("0 / 1");
  const html = renderUiView(htmlUiAdapter, snapshot)!.html;
  expect(html).toContain('data-orientation="vertical"');
  expect(html).toContain("codicon-dash");
  expect(html).not.toContain("aria-current");
});

it("keeps danger independent of cancel and primary submission", () => {
  const form = composeUiForm(ui.Dialog({ title: "Review", children: [], footer: [
    ui.Button({ label: "Exit", action: "cancel", variant: "danger" }),
    ui.Button({ label: "Remove", action: "remove", variant: "danger" }),
    ui.Button({ label: "Approve", action: "approve", variant: "primary" })
  ] }));
  expect(form.cancelButton?.variant).toBe("danger");
  expect(form.actions).toMatchObject([{ variant: "danger", primary: false }, { variant: "primary", primary: true }]);
});
