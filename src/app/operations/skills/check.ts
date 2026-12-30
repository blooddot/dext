import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { withProgress } from "../../../features/conversations/presentation/operationProgress.js";
import { compare, report, select } from "./shared/packs.js";

export async function check(context: OperationCall): Promise<OperationResult<"skillsCheck">> {
  return withProgress<OperationResult<"skillsCheck">>(context.call.metadata, "Check Skill packs", ["Read", "Compare"], async advance => {
    const packs = await select(context, "upgrade");
    if (!packs) return { kind: "skillsCheck", ...report([], true) };
    advance(1);
    return { kind: "skillsCheck", ...report((await compare(context, packs)).items) };
  });
}
