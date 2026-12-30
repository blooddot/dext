import { workspaceDiagnostics } from "../../../platform/vscode/selectionActions.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import type { OperationCall } from "../../codeOperations.js";
import { pageNumber } from "../shared/targets.js";

export async function list({ call }: OperationCall): Promise<OperationResult<"problemsList">> {
  const { severity, source, path, limit } = call.arguments;
  const size = pageNumber(limit, Number.MAX_SAFE_INTEGER);
  const all = (await workspaceDiagnostics()).filter(item =>
    (path === undefined || item.path === path) && (!severity || item.severity === severity) && (!source || item.source === source));
  return { kind: "problemsList", total: all.length, truncated: all.length > size, items: all.slice(0, size) };
}
