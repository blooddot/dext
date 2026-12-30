import { showUi } from "../../../shared/ui/api/interactionUi.js";
import { sharedFormatForm } from "../../../features/resources/presentation/resourceActionForms.js";
import { formatApiFiles } from "../../../features/resources/host/resourceEditors.js";
import { resourceTarget } from "../../../features/resources/host/resourceOperations.js";
import type { ResourceCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function format({ resources, call }: ResourceCall): Promise<OperationResult<"apiFormat">> {
  const { arguments: args, metadata } = call;
  const { host } = resources;
  const { scope, path } = resourceTarget(args);
  const root = host.root(scope);
  const graph = await host.graph(scope);
  metadata.signal?.throwIfAborted();
  if (!graph.sources.has(path)) throw new Error("API module not found: " + path);
  const { shared, writable } = graph.selection(path, args.range === "namespace" ? "namespace" : "single");
  let include = args.shared === true;
  if (shared.length && args.shared === undefined) {
    if (!metadata.ui) throw new Error("Review shared modules in a Code conversation.");
    const affected = graph.affected(shared).filter(file => graph.entries.has(file));
    const reply = await showUi(metadata.ui, sharedFormatForm(scope, writable, shared, affected), metadata.signal);
    if (reply.status !== "submitted") return { kind: "apiFormat", scope, status: "cancelled", changed: [], skipped: [...writable, ...shared] };
    include = reply.action === "submit";
  }
  const paths = include ? [...writable, ...shared] : writable;
  const changed = paths.length ? await formatApiFiles(root, paths, metadata.signal) : [];
  return { kind: "apiFormat", scope, changed, skipped: include ? [] : shared, status: changed.length ? "formatted" : "unchanged" };
}
