import { chooseMany } from "../../../features/conversations/presentation/operationForms.js";
import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { targets } from "../shared/targets.js";

export async function collect({ app, call }: OperationCall): Promise<OperationResult<"reviewCollect">> {
  app.requireTrustedRoot();
  if (!app.reviewComments) throw new Error("Review comments unavailable.");
  const items = targets(app.reviewComments.snapshots(), call.arguments.ids);
  const selected = call.arguments.interactive ? await chooseMany(call.metadata, "Review comments", items,
    item => ({ label: item.text, description: item.path + ":" + item.lines + " · " + item.side }), "Collect") : items;
  return { kind: "reviewCollect", status: selected ? "completed" : "cancelled", items: selected ?? [] };
}
