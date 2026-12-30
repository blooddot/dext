import * as vscode from "vscode";
import { resourceTarget } from "../../../features/resources/host/resourceOperations.js";
import type { ResourceCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function references({ resources, call }: ResourceCall): Promise<OperationResult<"apiReferences">> {
  const { arguments: args, metadata } = call;
  const { host } = resources;
  const { scope, path } = resourceTarget(args);
  const root = host.root(scope);
  const graph = await host.graph(scope);
  metadata.signal?.throwIfAborted();
  if (!graph.sources.has(path)) throw new Error("API module not found: " + path);
  const direct = new Set(graph.callers(path));
  const callers = graph.affected([path]).filter(file => file !== path)
    .map(file => ({ path: file, direct: direct.has(file), public: graph.entries.has(file) }));
  if (args.open && callers.length) {
    const selected = await vscode.window.showQuickPick(callers.map(file => ({
      label: file.path, description: (file.direct ? "Direct" : "Indirect") + (file.public ? " · public API" : "")
    })), { title: "References to " + path });
    metadata.signal?.throwIfAborted();
    if (selected) await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), "api", selected.label));
  }
  return { kind: "apiReferences", scope, path, callers };
}
