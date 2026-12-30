import type { DextResult } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import type { UiLayoutChild, UiViewResult } from "../../../shared/ui/contracts/uiView.js";

function panel(title: string, items: string[], status?: string): UiViewResult {
  const children: UiLayoutChild[] = [];
  if (status) {
    const failed = ["failed", "conflict", "timeout", "unavailable"].includes(status);
    const warning = status === "partial" || status === "unverified";
    children.push(failed || warning
      ? ui.Alert({ text: status + " · Check details before retrying.", tone: failed ? "error" : "warning" })
      : ui.Text({ text: status }));
  }
  if (items.length) children.push(ui.List({
    dataSource: items.slice(0, 500).map(text => text.slice(0, 4000)),
    ...(items.length > 10 && { searchable: true, pagination: { pageSize: 10 } })
  }));
  else if (status !== "cancelled") children.push(ui.Empty({ text: "No matching entries." }));
  if (items.length > 500) children.push(ui.Text({ text: "Showing 500 entries. Refine the query to see other results." }));
  return { kind: "view", nodes: [ui.Section({ title, children })] };
}

export function operationResultView(result: DextResult): UiViewResult | undefined {
  switch (result.kind) {
    case "apiVerify": return panel("MCP · " + (result.target || "No server"), [
      result.durationMs + " ms", ...(result.diagnostics ? [result.diagnostics] : [])
    ], result.status);
    case "problemsList": return panel("Diagnostics · " + result.items.length + " of " + result.total,
      result.items.map(item => item.path + ":" + item.line + ":" + item.column + " · " + item.severity + " · " + item.source + " " + item.code + " · " + item.message));
    case "reviewCollect": return panel("Review comments", result.items.map(item =>
      item.path + ":" + item.lines + " · " + item.side + " · " + item.text), result.status);
    case "reviewFix":
    case "problemsFix": return panel(result.kind === "reviewFix" ? "Review fixes" : "Diagnostic fixes", [
      result.selected.length + " selected · " + result.remaining.length + " remaining", result.message, ...result.files,
      ...(result.kind === "problemsFix" ? [result.resolved.length + " resolved · " + result.unverified.length + " unverified", ...result.added] : [])
    ].filter(Boolean), result.status);
    case "skillsList": return panel("Installed Skill packs", result.items.map(item =>
      [item.id, item.scope, item.version, item.upgrade && "upgrade", item.install && "install", item.update && "update"].filter(Boolean).join(" · ")));
    case "skillsCheck":
    case "skillsUpgrade": return panel("Skill packs", result.items.map(item => [
      item.id, item.scope, item.status, item.from + " → " + item.to, item.commitFrom, item.commitTo, item.detail
    ].filter(Boolean).join(" · ")), result.status);
    case "skillsInstall":
    case "skillsUpdate": return panel(result.kind === "skillsInstall" ? "Install script" : "Update script",
      [result.pack + " · " + result.scope, result.output].filter(Boolean), result.status);
    case "historyList": return panel("Conversations · " + result.total, result.items.map(item =>
      [item.title, item.turnCount + " turns", new Date(item.updatedAt).toLocaleString(), item.id].join(" · ")));
    case "historyChanges": return panel("Recorded changes", result.items.map(item =>
      [item.path, item.reason, item.turnId, item.available ? "Snapshots available" : "Snapshots unavailable"].join(" · ")), result.status);
    case "historyExport": return panel("Markdown export", [result.path ?? "No file saved."], result.status);
    case "historySummarize": return { kind: "view", nodes: [ui.Section({ title: "Summary", children: [
      ...(result.truncated ? [ui.Alert({ text: "Long transcript shortened.", tone: "warning" })] : []),
      ui.Text({ text: result.text || result.status })
    ] })] };
  }
}
