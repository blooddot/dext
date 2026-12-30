import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { changesFor } from "../../../features/conversations/host/historyOperations.js";
import { selection } from "./shared/selection.js";

export async function changes(context: OperationCall): Promise<OperationResult<"historyChanges">> {
  const target = await selection(context);
  if (!target) return { kind: "historyChanges", sessionId: "", status: "cancelled", items: [] };
  const items = await changesFor(target.host, target.session, target.turn?.id);
  return { kind: "historyChanges", ...target.ids, status: "completed", items };
}
