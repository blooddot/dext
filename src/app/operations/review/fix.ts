import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { withProgress } from "../../../features/conversations/presentation/operationProgress.js";
import { repair } from "../shared/repair.js";
import { collect } from "./collect.js";

export async function fix(context: OperationCall): Promise<OperationResult<"reviewFix">> {
  return withProgress<OperationResult<"reviewFix">>(context.call.metadata, "Fix review comments", ["Select", "Generate", "Review", "Record"], async advance => {
    const { items } = await collect(context);
    const result = await repair(context, items.map(item => ({ ...item, label: item.text,
      location: item.path + ":" + item.lines + " · " + item.side, evidence: item.snapshot + " " + item.text })),
      async () => (await collect(context)).items.map(item => item.id), advance);
    const { selected, files, message } = result;
    const done = result.status === "applied" ? context.app.reviewComments!.resolve(
      items.filter(item => selected.includes(item.id) && files.includes(item.path)).map(item => item.id)) : [];
    const remaining = selected.filter(id => !done.includes(id));
    return { kind: "reviewFix", selected, files, message, remaining,
      status: result.status === "applied" && remaining.length ? "partial" : result.status };
  });
}
