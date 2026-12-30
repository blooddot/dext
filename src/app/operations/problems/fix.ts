import type { OperationCall } from "../../codeOperations.js";
import type { OperationItem, OperationResult } from "../../../shared/contracts/operationResults.js";
import { workspaceDiagnostics, watchDiagnostics } from "../../../platform/vscode/selectionActions.js";
import { withProgress } from "../../../features/conversations/presentation/operationProgress.js";
import { targets } from "../shared/targets.js";
import { repair } from "../shared/repair.js";
import { list } from "./list.js";

type Problem = OperationItem<"ProblemItem">;
function describe(p: Problem) {
  return p.path + ":" + p.line + ":" + p.column + " · " + p.source + " " + p.code + " " + p.message;
}

export async function fix(context: OperationCall): Promise<OperationResult<"problemsFix">> {
  return withProgress<OperationResult<"problemsFix">>(context.call.metadata, "Fix diagnostics", ["Select", "Generate", "Review", "Recheck"], async advance => {
    const before = await workspaceDiagnostics();
    const picks = targets((await list(context)).items, context.call.arguments.ids);
    const { pending, ...result } = await repair(context, picks.map(item => ({ ...item, label: item.message,
      location: item.path + ":" + item.line + ":" + item.column, evidence: describe(item) })),
      async () => (await workspaceDiagnostics()).map(item => item.id), advance,
      paths => watchDiagnostics(paths, context.call.metadata.signal));
    const receipt: OperationResult<"problemsFix"> = { kind: "problemsFix", ...result, added: [], resolved: [], unverified: [] };
    if (result.status !== "applied") return receipt;
    const chosen = picks.filter(item => result.selected.includes(item.id));
    const latest = await workspaceDiagnostics().catch(() => undefined);
    const after = latest?.filter(item => chosen.some(p => p.path === item.path)) ?? [];
    receipt.remaining = [];
    for (const item of chosen) {
      if (!latest || pending.has(item.path)) receipt.unverified.push(item.id);
      else if (after.some(p => p.path === item.path && p.message === item.message && p.source === item.source && p.code === item.code)) receipt.remaining.push(item.id);
      else receipt.resolved.push(item.id);
    }
    receipt.added = after.filter(p => !pending.has(p.path) && !before.some(item => describe(item) === describe(p))).map(describe);
    if (receipt.unverified.length) receipt.status = "unverified";
    else if (receipt.remaining.length || receipt.added.length) receipt.status = "partial";
    return receipt;
  });
}
