import { resourceTarget } from "../../../features/resources/host/resourceOperations.js";
import type { ResourceCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function flow({ resources, call }: ResourceCall): Promise<OperationResult<"apiFlow">> {
  const { arguments: args, metadata } = call;
  const { host } = resources;
  const scope = args.scope === "global" ? "global" : "project";
  host.root(scope);
  const { path } = resourceTarget(args);
  const [entry] = await host.source.check(scope, path, undefined, metadata.signal);
  if (!entry) throw new Error("API module not found: " + path);
  const graph = entry.apiFlow;
  if (!graph?.structure) return { kind: "apiFlow", path, scope, status: "unavailable", reason: "Static analysis unavailable.", functions: [] };
  return { kind: "apiFlow", path, scope, status: "available", ...(graph.entry && { entry: graph.entry.name }),
    functions: graph.functions.map(({ name, line, exported, calls, apiCalls }) =>
      ({ name, line, exported, calls, apiCalls: apiCalls.map(call => call.callee + " L" + call.line) })) };
}
