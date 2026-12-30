import { actionForm } from "../../conversations/presentation/operationForms.js";
import type { OperationItem } from "../../../shared/contracts/operationResults.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";

export function upgradeForm(items: OperationItem<"PackChange">[]) {
  return actionForm("Review Skill upgrades", items.map(item => ui.Disclosure({
    title: item.id + " · " + item.scope, meta: item.from + " → " + item.to, open: items.length === 1,
    children: [ui.Text({ text: [item.commitFrom, item.commitTo].filter(Boolean).join(" → ") || "No commit pin" }),
      ui.Text({ text: item.detail })]
  })), "Upgrade", true);
}

export function scriptForm(pack: string, file: string, cwd: string) {
  return actionForm("Run pack script", [
    ui.Text({ text: pack }), ui.Text({ text: "Working directory · " + cwd }),
    ui.Text({ text: 'node "' + file + '"' }),
    ui.Text({ text: "The script can change files and access your environment." })
  ], "Run script", true);
}
