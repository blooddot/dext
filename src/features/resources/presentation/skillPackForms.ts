import { actionForm } from "../../conversations/presentation/operationForms.js";
import { facts, literalLines, transition } from "../../conversations/presentation/resultLayout.js";
import type { OperationItem } from "../../../shared/contracts/operationResults.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";

export function upgradeForm(items: OperationItem<"PackChange">[]) {
  return actionForm("Review Skill upgrades", items.map(item => {
    const commits = transition(item.commitFrom, item.commitTo);
    const version = transition(item.from, item.to) || "Unknown";
    const children = [
      ...(commits ? [ui.Inline({ children: [ui.Text({ text: "Commit", tone: "muted" }), ui.Code({ text: commits })] })] : []),
      ui.Markdown({ source: literalLines(item.detail) })
    ];
    const title = item.id + " · " + item.scope;
    if (items.length === 1) return ui.Stack({ gap: "md", children: [
      facts({ Pack: item.id, Scope: item.scope, Version: version }), ...children
    ] });
    return ui.Disclosure({ title, meta: version, children });
  }), "Upgrade", true);
}

export function scriptForm(pack: string, file: string, cwd: string) {
  return actionForm("Run pack script", [
    ui.Text({ text: pack }),
    ui.Alert({ tone: "warning", text: "The script can change files and access your environment." }),
    ui.Stack({ gap: "sm", children: [ui.Text({ text: "Working directory", tone: "muted" }), ui.Code({ text: cwd })] }),
    ui.Stack({ gap: "sm", children: [ui.Text({ text: "Command", tone: "muted" }), ui.Code({ text: 'node "' + file + '"' })] })
  ], "Run script", true);
}
