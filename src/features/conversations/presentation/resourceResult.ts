import type { DextResult } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import type { UiLayoutChild, UiViewResult } from "../../../shared/ui/contracts/uiView.js";
import { facts, paths, resultRows, section } from "./resultLayout.js";

function location(scope: string, path: string) {
  return ui.Inline({ gap: "md", children: [ui.Text({ text: scope, tone: "muted" }), ui.Code({ text: path })] });
}

/** Use the same read-only components for Code output and saved turns. */
export function resourceResultView(result: DextResult): UiViewResult | undefined {
  switch (result.kind) {
    case "apiFlow":
      return section(result.entry ? "Static calls · " + result.entry : "Static calls", [
        location(result.scope, result.path),
        ...(result.status === "unavailable" ? [ui.Alert({ text: result.reason || "Static analysis unavailable.", tone: "warning" })] :
          result.functions.length ? resultRows(result.functions, fn => ({
            name: fn.name, line: "L" + fn.line, calls: [...fn.calls, ...fn.apiCalls].join(", ") || "No calls"
          }), ui.Stack({ gap: "sm", children: [
            ui.Inline({ children: [ui.Code({ text: ui.field("name") }), ui.Text({ text: ui.field("line"), tone: "muted" })] }),
            ui.Text({ text: ui.field("calls") })
          ] })) : [ui.Empty({ text: "No functions found in this module." })])
      ]);
    case "apiList":
      return section("Resources · " + result.items.length, result.items.length
        ? resultRows(result.items, item => ({
          scope: item.scope, type: item.public === false ? "module" : item.type, path: item.path
        }), ui.Inline({ gap: "md", children: [
          ui.Code({ text: ui.field("path") }), ui.Text({ text: ui.field("type") }), ui.Text({ text: ui.field("scope"), tone: "muted" })
        ] }))
        : [ui.Empty({ text: "No matching resources. Check the location and search text." })]);
    case "apiReferences":
      return section("Static callers · " + result.callers.length, [
        location(result.scope, result.path),
        ...resultRows(result.callers, file => ({
          path: file.path, relation: (file.direct ? "Direct" : "Indirect") + (file.public ? " · public API" : "")
        }), ui.Inline({ gap: "md", children: [
          ui.Code({ text: ui.field("path") }), ui.Text({ text: ui.field("relation"), tone: "muted" })
        ] })),
        ...(!result.callers.length ? [ui.Empty({ text: "No static callers found in this location." })] : [])
      ]);
    case "apiCheck": {
      const { checked, unavailable, issues } = result;
      const children: UiLayoutChild[] = [facts({ Scope: result.scope, Checked: checked.length, Unavailable: unavailable.length })];
      if (unavailable.length) children.push(ui.Disclosure({ title: "Could not verify", open: true, children: paths(unavailable) }));
      if (issues.length) {
        const findings = [...issues].sort((a, b) => a.severity.localeCompare(b.severity));
        children.push(...resultRows(findings, issue => ({
          title: issue.function + " · " + issue.message, severity: issue.severity,
          location: issue.path + ":" + issue.line, suggestion: issue.suggestion
        }), ui.Disclosure({ motion: { expand: { effect: "height", durationMs: 160 } }, title: ui.field("title"), meta: ui.field("severity"), open: findings.length === 1, children: [
          ui.Code({ text: ui.field("location") }), ui.Text({ text: ui.field("suggestion") })
        ] })));
      } else if (checked.length) {
        children.push(ui.Text({ text: "No findings in the checked files." }));
      } else if (!unavailable.length) children.push(ui.Empty({ text: "No API modules in this location." }));
      if (checked.length) children.push(ui.Disclosure({ title: "Checked files", children: paths(checked) }));
      return section("Structure findings · " + issues.length, children);
    }
    case "apiFormat":
      return section(result.status === "cancelled" ? "Formatting cancelled" : result.changed.length ? "Formatted in editor" : "No formatting changes", [
        facts({ Scope: result.scope, Changed: result.changed.length, Skipped: result.skipped.length }),
        ...paths(result.changed),
        ...(result.skipped.length ? [ui.Disclosure({ title: "Skipped files", children: paths(result.skipped) })] : [])
      ]);
    case "apiDelete":
      return section(result.status === "deleted" ? "Moved to Trash" : "Deletion cancelled", [
        facts({ Scope: result.scope, Type: result.type }), ...paths(result.targets.length ? result.targets : [result.path])
      ]);
  }
}
