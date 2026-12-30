import type { OperationCall } from "../../codeOperations.js";
import { summaries } from "../../../features/conversations/host/historyOperations.js";
import { historyHost } from "./shared/selection.js";
import { pageNumber } from "../shared/targets.js";

export function list(context: OperationCall) {
  const args = context.call.arguments;
  const offset = pageNumber(args.offset, 0, 0);
  const limit = pageNumber(args.limit, 50);
  const query = (typeof args.query === "string" ? args.query : "").trim().toLowerCase();
  const all = summaries(historyHost(context)).filter(item =>
    item.archived === (args.archived ?? false) && item.title.toLowerCase().includes(query));
  return { kind: "historyList" as const, items: all.slice(offset, offset + limit), total: all.length, offset };
}
