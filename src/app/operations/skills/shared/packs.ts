import type { OperationCall } from "../../../codeOperations.js";
import type { OperationItem, OperationResult } from "../../../../shared/contracts/operationResults.js";
import { chooseMany } from "../../../../features/conversations/presentation/operationForms.js";
import { list } from "../list.js";

type Item = OperationItem<"PackChange">;
type Plan = Awaited<ReturnType<OperationCall["app"]["prepareSkillUpgrade"]>>;

export async function select(context: OperationCall, action: "upgrade") {
  const { items } = await list(context);
  const pack = context.call.arguments.pack;
  if (pack !== undefined) {
    const ids = Array.isArray(pack) ? pack : [pack];
    return ids.filter((id, i) => ids.indexOf(id) === i).map(id => {
      const matches = items.filter(item => item.id === id);
      if (matches.length !== 1) throw new Error("Select a unique installed pack and scope.");
      return matches[0]!;
    });
  }
  const options = items.filter(item => item[action]);
  return chooseMany(context.call.metadata, "Choose Skill packs", options,
    item => ({ label: item.name, description: item.scope + " · " + item.version }), "Continue");
}

export async function compare(context: OperationCall, packs: OperationItem<"InstalledPack">[]) {
  const items: Item[] = [];
  const plans = new Map<Item, Plan>();
  for (const pack of packs) {
    context.call.metadata.signal?.throwIfAborted();
    try {
      if (!pack.upgrade) throw new Error("No upstream.");
      const plan = await context.app.prepareSkillUpgrade(pack.id, pack.scope);
      items.push(plan.item);
      if (plan.item.status === "available") plans.set(plan.item, plan);
    } catch {
      items.push({ id: pack.id, scope: pack.scope, from: pack.version, to: "", status: "failed",
        detail: pack.upgrade ? "Cannot compare source. Check connectivity and local conflicts." : "No GitHub source." });
    }
  }
  return { items, plans };
}

export function report(items: Item[], cancelled = false): Omit<OperationResult<"skillsCheck">, "kind"> {
  const failed = items.filter(item => ["failed", "skipped"].includes(item.status)).length;
  return { items, updateAvailable: items.some(item => item.status === "available"),
    status: cancelled ? "cancelled" : failed ? failed === items.length ? "failed" : "partial" :
      items.every(item => item.status === "unchanged") ? "unchanged" : "completed" };
}
