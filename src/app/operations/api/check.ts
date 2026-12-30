import { resourceTarget } from "../../../features/resources/host/resourceOperations.js";
import type { ResourceCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function check({ resources, call }: ResourceCall): Promise<OperationResult<"apiCheck">> {
  const { arguments: args, metadata } = call;
  const { host } = resources;
  const scope = args.scope === "global" ? "global" : "project";
  host.root(scope);
  const path = args.path === undefined ? undefined : resourceTarget(args).path;
  const namespace = typeof args.namespace === "string" ? args.namespace : undefined;
  if (path && namespace !== undefined) throw new Error("Choose either path or namespace.");
  const files = await host.source.check(scope, path, namespace, metadata.signal);
  if (!files.length && (path || namespace !== undefined)) throw new Error("API or namespace not found: " + (path ?? namespace));
  const checked: string[] = [];
  const unavailable: string[] = [];
  for (const file of files) {
    if (typeof file.apiCheck === "number") checked.push(file.path);
    else unavailable.push(file.path);
  }
  const issues = files.flatMap(file => (file.apiFlow?.issues ?? []).map(issue => ({ path: file.path, ...issue })));
  return { kind: "apiCheck", scope, checked, unavailable, issues };
}
