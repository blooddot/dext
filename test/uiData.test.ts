import { expect, it, vi } from "vitest";
import { ui } from "../src/shared/ui/api/uiComponents.js";
import { patchComponent } from "../src/shared/ui/components/liveComponents.js";
import { composeUiForm, uiShowSchema } from "../src/shared/ui/contracts/uiComposition.js";
import { uiRenderArgumentsSchema } from "../src/shared/ui/contracts/uiView.js";
import { createDisplayView } from "../src/shared/ui/rendering/displayView.js";
import { dataRows, initialBrowseState, visibleRows } from "../src/shared/ui/rendering/dataRows.js";
import { uiViewText, renderUiView } from "../src/shared/ui/rendering/uiViewPresentation.js";
import { htmlUiAdapter } from "../src/shared/ui/rendering/htmlUiAdapter.js";

const dataSource = [
  { id: "a", title: "First", content: "**Test** one", pass: true, count: 10, tone: "info" },
  { id: "b", title: "Test two", content: "second", pass: false, count: 1, tone: "error" },
  { id: "c", title: "Test three", content: "third", pass: true, count: 2, tone: "info" }
];
const options = {
  rowKey: "id", dataSource, searchable: true, searchFields: ["title", "content"],
  pagination: { pageSize: 1 }, filters: [{ field: "pass", label: "Passed", options: [{ label: "Yes", value: true }] }]
};
const list = ui.List({ ...options, id: "report", sortOptions: [{ field: "count", label: "Count" }],
  itemTemplate: ui.Disclosure({ title: ui.field("title"), children: [
    ui.Badge({ text: "Result", tone: ui.field("tone") }), ui.Markdown({ source: ui.field("content") })
  ] })
});
const table = ui.Table({ ...options, label: "Report", columns: [{ key: "count", title: "Count", sortable: true }] });

it.each([list, table])("filters, sorts numbers and clamps the last page in $type", node => {
  const rows = dataRows(node);
  const state = initialBrowseState();
  state.query = " TeSt ";
  state.page = 5;
  state.sort = { field: "count", direction: "asc" };
  state.filters.set("pass", new Set([true]));

  expect(visibleRows(rows, state, 1)).toMatchObject({ page: 2, pages: 2, count: 2, items: [{ key: "a" }] });
  state.filters.set("count", new Set([1, 2]));
  expect(visibleRows(rows, state, 1)).toMatchObject({ page: 1, count: 1, items: [{ key: "c" }] });
  state.query = "info";
  expect(visibleRows(rows, state, 1)).toMatchObject({ count: 0, items: [], pages: 0 });
});

it("reuses a template on update and copies the full report independently of the page size", () => {
  const form = composeUiForm(ui.Form({ title: "Review", children: [list] }));
  const updated = patchComponent(form, "report", { dataSource: dataSource.slice(1) });
  expect(updated.layout).toEqual([{ ...list, dataSource: dataSource.slice(1) }]);
  expect(form.layout).toEqual([list]);
  expect(form.fields).toEqual([]);
  expect(uiViewText({ kind: "view", nodes: [list] })).toBe("First\nResult\nTest one\nTest two\nResult\nsecond\nTest three\nResult\nthird");
  expect(() => patchComponent(form, "report", { dataSource: [{}] })).toThrow("unique row keys");
  expect(() => patchComponent(form, "report", { rowKey: "title" })).toThrow("Expected List dataSource");
});

it("keeps large lists as one template and escapes data in History markup", () => {
  const rows = Array.from({ length: 500 }, (_, id) => ({ ...dataSource[0], id, title: '"><script>bad</script>' }));
  const html = renderUiView(htmlUiAdapter, { kind: "view", nodes: [{ ...list, dataSource: rows }] })!.html;
  expect(html).toContain("dext-ui-data");
  expect(html).not.toContain("<script>");
  expect(html.match(/Disclosure/g)).toHaveLength(1);
  expect(uiViewText({ kind: "view", nodes: [ui.List({ dataSource: ["A", "B"] })] })).toBe("A\nB");
});

it.each([
  { rowKey: "missing" }, { dataSource: [dataSource[0], dataSource[0]] },
  { dataSource: ["text"] }, { children: [] }, { searchFields: ["absent"] },
  { itemTemplate: ui.Button({ label: "Run", action: "run" }) },
  { itemTemplate: ui.Text({ text: ui.field("missing") }) },
  { itemTemplate: { type: "Text", text: { $field: "__proto__" } } },
  { itemTemplate: ui.Text({ text: "Title", tone: ui.field("title") }) },
  { itemTemplate: { type: "Markdown", source: { $field: "content", script: "bad" } } },
  { itemTemplate: { type: "Disclosure", title: "More", children: [ui.PasswordInput({ name: "secret", label: "Secret" })] } }
])("rejects mismatched data or unsafe templates in both UI entry points (%#)", patch => {
  const node = { ...list, ...patch };
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [node] }).success).toBe(false);
  expect(uiShowSchema.safeParse({ type: "Form", title: "Report", children: [node] }).success).toBe(false);
});

it("rejects template getters before evaluation", () => {
  const read = vi.fn(() => "title");
  const itemTemplate = { type: "Text", text: Object.defineProperty({}, "$field", { get: read, enumerable: true }) };
  expect(uiRenderArgumentsSchema.safeParse({ nodes: [{ ...list, itemTemplate }] }).success).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it("keeps the previous snapshot when a merged component patch exceeds the tree limit", () => {
  const publish = vi.fn();
  const view = createDisplayView("v1", { kind: "view", nodes: [
    ui.Text({ id: "a", text: "a".repeat(140000) }), ui.Text({ id: "b", text: "b" })
  ] }, publish);
  expect(() => view.updateComponent("b", { text: "b".repeat(130000) })).toThrow("262144");
  expect(() => view.updateComponent("missing", { text: "c" })).toThrow("Unknown UI component: missing");
  expect(publish).not.toHaveBeenCalled();
  view.updateComponent("a", { text: "final" });
  expect(publish).toHaveBeenCalledWith({ kind: "view", nodes: [
    { type: "Text", id: "a", text: "final" }, { type: "Text", id: "b", text: "b" }
  ] }, "a");
});

it("refuses ambiguous output updates while supporting older trees with duplicate ids", () => {
  const publish = vi.fn();
  const view = createDisplayView("v2", { kind: "view", nodes: [list, list] }, publish);
  expect(() => view.updateComponent("report", { dataSource: [] })).toThrow("Ambiguous UI component: report");
  expect(publish).not.toHaveBeenCalled();
  view.updateContent({ nodes: [list] });
  view.updateComponent("report", { dataSource: [] });
  expect(publish).toHaveBeenLastCalledWith({ kind: "view", nodes: [{ ...list, dataSource: [] }] }, "report");
});
