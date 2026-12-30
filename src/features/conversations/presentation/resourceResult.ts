import type { DextResult } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import type { UiLayoutChild, UiViewResult } from "../../../shared/ui/contracts/uiView.js";

function browsing(count: number) {
  return count > 10 ? { searchable: true, pagination: { pageSize: 10 } } : {};
}

function rows(items: string[]): UiLayoutChild[] {
  if (!items.length) return [];
  return [ui.List({ dataSource: items.slice(0, 500), ...browsing(items.length) }), ...overflow(items.length)];
}

function overflow(count: number): UiLayoutChild[] {
  return count > 500 ? [ui.Text({ text: "Showing the first 500 items. The Code result contains the full list.", tone: "muted" })] : [];
}

function section(title: string, children: UiLayoutChild[]): UiViewResult {
  return { kind: "view", nodes: [ui.Section({ title, children })] };
}

/** Use the same read-only components for Code output and saved turns. */
export function resourceResultView(result: DextResult): UiViewResult | undefined {
  switch (result.kind) {
    case "apiFlow":
      return section("Static calls · " + (result.entry ?? result.path), [
        ui.Code({ text: result.scope + " · " + result.path }),
        ...(result.reason ? [ui.Alert({ text: result.reason, tone: "warning" })] :
          rows(result.functions.map(fn => fn.name + " L" + fn.line + " → " + ([...fn.calls, ...fn.apiCalls].join(", ") || "No calls"))))
      ]);
    case "apiList":
      return section("Resources · " + result.items.length, result.items.length
        ? rows(result.items.map(item => [item.scope, item.public === false ? "module" : item.type, item.path].join(" · ")))
        : [ui.Empty({ text: "No matching resources. Check the location and search text." })]);
    case "apiReferences":
      return section("Static callers · " + result.callers.length, [
        ui.Code({ text: result.scope + " · " + result.path }),
        ...rows(result.callers.map(file => (file.direct ? "Direct" : "Indirect") + (file.public ? " · public API" : "") + " · " + file.path)),
        ...(!result.callers.length ? [ui.Empty({ text: "No static callers found in this location." })] : [])
      ]);
    case "apiCheck": {
      const { checked, unavailable, issues } = result;
      const children: UiLayoutChild[] = [ui.Text({ text: result.scope + " · " + checked.length + " checked · " + unavailable.length + " unavailable" })];
      if (unavailable.length) children.push(ui.Disclosure({ title: "Could not verify", open: true, children: rows(unavailable) }));
      if (issues.length) {
        const findings = [...issues].sort((a, b) => a.severity.localeCompare(b.severity));
        children.push(ui.List({
          rowKey: "id", ...browsing(issues.length),
          dataSource: findings.slice(0, 500).map((issue, id) => ({
            id, title: issue.function + " · " + issue.message, severity: issue.severity,
            location: issue.path + ":" + issue.line, suggestion: issue.suggestion
          })),
          itemTemplate: ui.Disclosure({ title: ui.field("title"), meta: ui.field("severity"), children: [
            ui.Code({ text: ui.field("location") }), ui.Text({ text: ui.field("suggestion") })
          ] })
        }), ...overflow(issues.length));
      } else if (checked.length) {
        children.push(ui.Text({ text: "No findings in the checked files." }));
      } else if (!unavailable.length) children.push(ui.Empty({ text: "No API modules in this location." }));
      if (checked.length) children.push(ui.Disclosure({ title: "Checked files", children: rows(checked) }));
      return section("Structure findings · " + issues.length, children);
    }
    case "apiFormat":
      return section(result.status === "cancelled" ? "Formatting cancelled" : result.changed.length ? "Formatted in editor" : "No formatting changes", [
        ui.Text({ text: result.scope + " · " + result.changed.length + " changed · " + result.skipped.length + " skipped" }),
        ...rows(result.changed),
        ...(result.skipped.length ? [ui.Disclosure({ title: "Skipped files", children: rows(result.skipped) })] : [])
      ]);
    case "apiDelete":
      return section(result.status === "deleted" ? "Moved to Trash" : "Deletion cancelled", [
        ui.Text({ text: result.scope + " · " + result.type }), ...rows(result.targets.length ? result.targets : [result.path])
      ]);
  }
}
