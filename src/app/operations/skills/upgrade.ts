import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { submit } from "../../../features/conversations/presentation/operationForms.js";
import { withProgress } from "../../../features/conversations/presentation/operationProgress.js";
import { upgradeForm } from "../../../features/resources/presentation/skillPackForms.js";
import { compare, report, select } from "./shared/packs.js";

export async function upgrade(context: OperationCall): Promise<OperationResult<"skillsUpgrade">> {
  const { app, call: { metadata } } = context;
  return withProgress<OperationResult<"skillsUpgrade">>(metadata, "Upgrade Skill packs", ["Read", "Compare", "Review", "Update"], async advance => {
    const packs = await select(context, "upgrade");
    if (!packs?.length) return { kind: "skillsUpgrade", ...report([], true) };
    advance(1);
    const { items, plans } = await compare(context, packs);
    if (!plans.size) return { kind: "skillsUpgrade", ...report(items) };
    advance(2, true);
    if (!await submit(metadata, upgradeForm([...plans.keys()]))) return { kind: "skillsUpgrade", ...report(items, true) };
    advance(3);
    let stopped = false;
    for (const [item, plan] of plans) {
      if (stopped || metadata.signal?.aborted) { item.status = "skipped"; continue; }
      try {
        app.requireTrustedRoot();
        const receipt = await plan.commit(app.skillUpgradeHost());
        item.status = receipt.updated ? "updated" : receipt.refreshed ? "refreshed" : "unchanged";
      } catch (error) {
        stopped = true;
        item.status = "failed";
        item.detail = error instanceof Error ? error.message : "Upgrade failed. Check the installation.";
      }
    }
    if (items.some(item => item.status === "updated" || item.status === "refreshed")) await app.resourceOperations?.host.changed();
    return { kind: "skillsUpgrade", ...report(items) };
  });
}
