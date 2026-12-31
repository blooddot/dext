import type { DextResult } from "../../../shared/contracts/types.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import type { UiLayoutChild, UiViewResult } from "../../../shared/ui/contracts/uiView.js";
import { facts, literalLines, paths, resultRows, section, transition } from "./resultLayout.js";

const annotation = ui.Stack({ gap: "sm", children: [
  ui.Text({ text: ui.field("message") }),
  ui.Inline({ gap: "md", children: [ui.Code({ text: ui.field("location") }), ui.Text({ text: ui.field("source"), tone: "muted" })] })
] });

function repairReport(result: OperationResult<"problemsFix" | "reviewFix">) {
  const title = result.kind === "problemsFix" ? "Diagnostic fixes" : "Review fixes";
  const children: UiLayoutChild[] = [];
  if (result.status === "failed" || result.status === "conflict") {
    children.push(ui.Alert({ tone: "error", text: result.message || "Review the current files before retrying." }));
  } else {
    if (result.status === "unverified") {
      children.push(ui.Alert({ tone: "warning", text: "Diagnostics did not refresh. Check the affected files before retrying." }));
    } else if (result.status === "partial") {
      children.push(ui.Alert({ tone: "warning", text: result.kind === "reviewFix"
        ? "Some comments are still open. Review them against the updated files."
        : "Diagnostics remain after the patch. Review the affected files in Problems." }));
    }
    if (result.message) children.push(ui.Markdown({ source: result.message }));
  }
  if (result.selected.length) {
    const counts = { Selected: result.selected.length, Remaining: result.remaining.length };
    children.push(result.kind === "problemsFix" && ["applied", "partial", "unverified"].includes(result.status)
      ? facts({ ...counts, Resolved: result.resolved.length, New: result.added.length, Unverified: result.unverified.length })
      : facts(counts));
  }
  if (result.kind === "problemsFix" && result.added.length) {
    children.push(ui.Disclosure({ title: "New diagnostics", open: true,
      children: resultRows(result.added, message => ({ message }), ui.Text({ text: ui.field("message") })) }));
  }
  if (result.files.length) children.push(ui.Section({ title: "Affected files", children: paths(result.files) }));
  return section(title, children);
}

function packReport(result: OperationResult<"skillsCheck" | "skillsUpgrade">) {
  const title = result.kind === "skillsCheck" ? "Skill pack check" : "Skill pack upgrade";
  const children: UiLayoutChild[] = [];
  if (result.status === "cancelled") children.push(ui.Text({ text: "Cancelled." }));
  else if (!result.items.length) children.push(ui.Empty({ text: "No Skill packs selected." }));
  const needsAttention = (item: typeof result.items[number]) => item.status === "failed" || item.status === "skipped";
  const issues = result.items.filter(needsAttention);
  if (issues.length) children.push(ui.Alert({
    tone: result.status === "failed" ? "error" : "warning",
    text: `Review ${issues.length} of ${result.items.length} Skill packs before retrying.`
  }));
  for (const group of [issues, result.items.filter(item => !needsAttention(item))]) {
    const hasCommits = group.some(item => item.commitFrom || item.commitTo);
    children.push(...resultRows(group, item => ({
      name: item.id, status: item.status, scope: item.scope,
      version: transition(item.from, item.to) || "Unknown",
      commits: transition(item.commitFrom, item.commitTo) || "Unknown",
      detail: literalLines(item.detail)
    }), ui.Disclosure({ motion: { expand: { effect: "height", durationMs: 160 } }, title: ui.field("name"), meta: ui.field("status"), open: group === issues || result.items.length === 1,
      children: [
        ui.Inline({ gap: "lg", children: [
          ui.KeyValue({ label: "Scope", value: ui.field("scope") }),
          ui.KeyValue({ label: "Version", value: ui.field("version") })
        ] }),
        ...(hasCommits ? [ui.Inline({ children: [
          ui.Text({ text: "Commit", tone: "muted" }), ui.Code({ text: ui.field("commits") })
        ] })] : []),
        ui.Markdown({ source: ui.field("detail") })
      ] })));
  }
  return section(title, children);
}

function scriptReport(result: OperationResult<"skillsInstall" | "skillsUpdate">) {
  const title = result.kind === "skillsInstall" ? "Install script" : "Update script";
  const messages = {
    succeeded: "Script completed.", cancelled: "Script cancelled.", failed: "Script failed. Check the pack setup before retrying.",
    timeout: "Script timed out after 180 seconds. Check the pack setup before retrying.",
    unverified: "Process exit could not be confirmed. Check for a running script before retrying."
  };
  const text = messages[result.status];
  return section(title, [
    ...(result.pack ? [facts({ Pack: result.pack, Scope: result.scope })] : []),
    result.status === "cancelled" || result.status === "succeeded" ? ui.Text({ text }) :
      ui.Alert({ text, tone: result.status === "unverified" ? "warning" : "error" }),
    ...(result.output ? [ui.TerminalOutput({ label: "Script output", text: result.output })] : [])
  ]);
}

export function operationResultView(result: DextResult): UiViewResult | undefined {
  switch (result.kind) {
    case "apiVerify": {
      if (result.status === "cancelled") return section("MCP verification cancelled", []);
      const passed = result.status === "passed";
      const title = passed ? "MCP connection verified" : result.status === "failed" ? "MCP verification failed" : "MCP unavailable";
      return section(title, [
        ...(result.target ? [facts({ Server: result.target, Duration: result.durationMs + " ms" })] : []),
        ...(!passed ? [ui.Alert({ text: result.diagnostics || "Check the server configuration.",
          tone: result.status === "failed" ? "error" : "warning" })] : [])
      ]);
    }
    case "problemsList": {
      const items = [...result.items].sort((a, b) => a.severity.localeCompare(b.severity));
      return section("Diagnostics · " + (result.truncated ? items.length + " of " : "") + result.total, items.length
        ? resultRows(items, item => ({
          message: item.message, location: item.path + ":" + item.line + ":" + item.column,
          source: [item.severity, item.source, item.code].filter(Boolean).join(" · ")
        }), annotation) : [ui.Empty({ text: "No diagnostics match the selected filters." })]);
    }
    case "reviewCollect":
      if (result.status === "cancelled") return section("Comment collection cancelled", []);
      return section("Review comments · " + result.items.length, result.items.length
        ? resultRows(result.items, item => ({ location: item.path + ":" + item.lines, source: item.side, message: item.text }),
          annotation) : [ui.Empty({ text: "No pending comments in this selection." })]);
    case "reviewFix":
    case "problemsFix": return repairReport(result);
    case "skillsList": return section("Installed Skill packs · " + result.items.length, result.items.length
      ? resultRows(result.items, item => ({
        name: item.name === item.id ? "" : item.name, id: item.id, scope: item.scope, version: item.version || "Unknown",
        actions: [item.upgrade && "Upgrade", item.install && "Install", item.update && "Update"].filter(Boolean).join(" · ") || "No available actions"
      }), ui.Stack({ gap: "sm", children: [
        ui.Inline({ gap: "md", children: [ui.Code({ text: ui.field("id") }), ui.Text({ text: ui.field("name") })] }),
        ui.Inline({ gap: "md", children: [ui.Text({ text: ui.field("scope") }), ui.Text({ text: ui.field("version") }),
          ui.Text({ text: ui.field("actions"), tone: "muted" })] })
      ] })) : [ui.Empty({ text: "No Skill packs installed in this scope." })]);
    case "skillsCheck":
    case "skillsUpgrade": return packReport(result);
    case "skillsInstall":
    case "skillsUpdate": return scriptReport(result);
    case "historyList": {
      const { items, total, offset } = result;
      const range = items.length && items.length < total ? `${offset + 1}–${offset + items.length} of ` : "";
      return section("Conversations · " + range + total, items.length
        ? resultRows(items, item => ({ title: item.title || "Untitled", session: item.id,
          meta: [item.turnCount + " turns", new Date(item.updatedAt).toLocaleString(), item.archived && "Archived"].filter(Boolean).join(" · ")
        }), ui.Disclosure({ motion: { expand: { effect: "height", durationMs: 160 } }, title: ui.field("title"), meta: ui.field("meta"), open: items.length === 1, children: [
          ui.Inline({ children: [ui.Text({ text: "Session" }), ui.Code({ text: ui.field("session") })] })
        ] })) : [ui.Empty({ text: total ? "No conversations at this offset. Use a smaller offset." : "No conversations match the filters." })]);
    }
    case "historyChanges":
      if (result.status === "cancelled") return section("Change lookup cancelled", []);
      return section("Recorded changes · " + result.items.length, result.items.length
        ? resultRows(result.items, item => ({
          path: item.path, reason: item.reason || "No recorded reason.", turn: item.turnId,
          evidence: item.available ? "Snapshots available" : "Snapshots unavailable"
        }), ui.Stack({ gap: "sm", children: [
          ui.Code({ text: ui.field("path") }), ui.Text({ text: ui.field("reason") }),
          ui.Inline({ gap: "md", children: [ui.Text({ text: "Turn" }), ui.Code({ text: ui.field("turn") }),
            ui.Text({ text: ui.field("evidence"), tone: "muted" })] })
        ] })) : [ui.Empty({ text: "No file changes recorded for this selection." })]);
    case "historyExport":
      if (result.status === "cancelled") return section("Export cancelled", []);
      return result.path ? section("Markdown saved", [ui.Code({ text: result.path })])
        : { kind: "view", nodes: [ui.Text({ text: "Markdown preview closed. No file saved." })] };
    case "historySummarize": {
      if (result.status === "cancelled") return { kind: "view", nodes: [ui.Text({ text: "Summary cancelled." })] };
      const body = result.text.trim() ? ui.Markdown({ source: result.text }) : ui.Empty({ text: "No summary returned." });
      if (!result.truncated) return { kind: "view", nodes: [body] };
      return { kind: "view", nodes: [ui.Stack({ gap: "lg", children: [
        ui.Alert({ text: "Only the start and end of the selected transcript were summarized.", tone: "warning" }),
        body
      ] })] };
    }
  }
}
