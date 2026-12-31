import { ui } from "../../../shared/ui/api/uiComponents.js";
import { listItem, UI_VIEW_MAX_BYTES, type UiItemTemplate, type UiLayoutChild, type UiViewResult } from "../../../shared/ui/contracts/uiView.js";

export function section(title: string, children: UiLayoutChild[]): UiViewResult {
  return { kind: "view", nodes: [ui.Section({ title, children })] };
}

export function facts(values: Record<string, string | number>) {
  return ui.Inline({ gap: "lg", children: Object.entries(values).map(([label, value]) => ui.KeyValue({ label, value })) });
}

export function transition(from = "", to = "") {
  return from && to && from !== to ? from + " → " + to : from || to;
}

/** Preserve line breaks and literal diff prefixes in plain-text change descriptions. */
export function literalLines(text: string) {
  return text.replace(/[\\`*_{}[\]()#+.!<>|~&-]/g, "\\$&").replace(/\r?\n/g, "  \n");
}

/** Use the same row for a single result and a searchable collection. */
export function resultRows<T>(items: readonly T[], fields: (item: T) => Record<string, string | number>,
  itemTemplate: UiItemTemplate): UiLayoutChild[] {
  if (!items.length) return [];
  // A structure report can contain three independent lists plus headings and controls.
  const encoder = new TextEncoder();
  let remaining = UI_VIEW_MAX_BYTES / 4;
  const dataSource: Record<string, string | number>[] = [];
  for (const item of items) {
    const row = { ...fields(item), index: dataSource.length };
    remaining -= encoder.encode(JSON.stringify(row)).length + 1;
    if (remaining < 0) break;
    dataSource.push(row);
    if (dataSource.length === 500) break;
  }
  const notice = ui.Text({ text: dataSource.length
    ? `Showing the first ${dataSource.length} of ${items.length} items. The Code result contains the full list.`
    : "This item is too large to preview. Read the full value in the Code result.", tone: "muted" });
  if (!dataSource.length) return [notice];
  const list = ui.List({ rowKey: "index", dataSource, itemTemplate,
    ...(dataSource.length > 10 && { searchable: true, pagination: { pageSize: 10 } })
  });
  const content = dataSource.length === 1 ? listItem(list, dataSource[0]!) : list;
  return dataSource.length === items.length ? [content] : [content, notice];
}

export function paths(files: string[]) {
  return resultRows(files, path => ({ path }), ui.Code({ text: ui.field("path") }));
}
