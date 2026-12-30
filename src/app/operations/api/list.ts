import { type ResourceScope, type ResourceKind } from "../../../features/resources/contracts/resourceSession.js";
import { filterResourceEntries } from "../../../features/resources/presentation/resourceDocuments.js";
import type { ResourceCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function list({ resources, call }: ResourceCall): Promise<OperationResult<"apiList">> {
  const { arguments: args } = call;
  const { host } = resources;
  const kinds: ResourceKind[] = args.type ? [args.type as ResourceKind] : ["api", "rule", "skill", "mcp"];
  const scopes: ResourceScope[] = args.scope ? [args.scope as ResourceScope] : ["project", "global"];
  if (args.scope) host.root(scopes[0]!);
  const entries = !args.scope && !args.modules
    ? await host.source.list(kinds, "")
    : (await Promise.all(scopes.map(scope => host.source.list(kinds, "", undefined, { scope })))).flat();
  const files = entries.filter(entry => args.modules || entry.apiModule?.public !== false);
  const items = filterResourceEntries(files, typeof args.query === "string" ? args.query : "").map(({ kind, scope, name, path, apiModule }) =>
    ({ type: kind, scope, name, path, ...apiModule }));
  return { kind: "apiList", items };
}
