import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function list({ app, call }: OperationCall): Promise<OperationResult<"skillsList">> {
  app.requireTrustedRoot();
  const items = [];
  for (const scope of ["project", "global"] as const) {
    if (!call.arguments.scope || call.arguments.scope === scope) items.push(...await app.operationPacks(scope));
  }
  return { kind: "skillsList", items };
}
