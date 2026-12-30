import type { ResolvedInvocation } from "../../../shared/contracts/types.js";
import { insideRealRoot } from "../../../platform/node/localPath.js";
import { resourcePathSegments, type ResourceScope } from "../contracts/resourceSession.js";
import { resourceEntryId } from "../presentation/resourceDocuments.js";
import type { ManagedResourceSource } from "./resourceEditorProvider.js";
import type { apiGraph } from "./apiGraph.js";
import { managedResourcePath } from "./resourceActions.js";

interface ResourceHost {
  source: ManagedResourceSource;
  root(scope: ResourceScope): string;
  graph(scope: ResourceScope): ReturnType<typeof apiGraph>;
  readIndex(scope: ResourceScope, path: string): Promise<string | undefined>;
  deleteApi(scope: ResourceScope, path: string, previous: string, index: string | undefined, signal?: AbortSignal): Promise<void>;
  changed(): Promise<void>;
}

export function resourceTarget(args: ResolvedInvocation["arguments"]) {
  const { type = "api", scope = "project", path } = args;
  if (type !== "api" && type !== "rule" && type !== "skill" && type !== "mcp") throw new Error("Invalid resource type.");
  if (scope !== "project" && scope !== "global") throw new Error("Invalid resource scope.");
  if (typeof path !== "string") throw new Error("Select a resource path.");
  resourcePathSegments(type, path);
  if (type === "api" && /(^|\/)index\.ts$|\.d\.ts$/.test(path)) throw new Error("Select an API entry or module.");
  return { type, scope, path } as const;
}

type Target = ReturnType<typeof resourceTarget>;

export class ResourceOperations {
  readonly host: ResourceHost;

  constructor(host: ResourceHost) {
    this.host = host;
  }

  async document({ type, scope, path }: Target) {
    const root = this.host.root(scope);
    const document = await this.host.source.definition(resourceEntryId({ kind: type, scope, path }));
    if (!document) throw new Error("Resource not found: " + path);
    const file = managedResourcePath(document.entry, root);
    if (!await insideRealRoot(root, file, { allowRoot: false })) throw new Error("Resource leaves its storage directory.");
    if (document.entry.apiModule?.public === false) throw new Error("Select a public API entry.");
    return document;
  }

}
