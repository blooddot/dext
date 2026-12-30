import { relative, sep } from "node:path";
import * as vscode from "vscode";
import { showUi } from "../../../shared/ui/api/interactionUi.js";
import { deleteResourceForm } from "../../../features/resources/presentation/resourceActionForms.js";
import { apiIndexPath } from "../../../features/resources/host/apiIndex.js";
import { removeManagedResource } from "../../../features/resources/host/resourceActions.js";
import { resourceTarget } from "../../../features/resources/host/resourceOperations.js";
import type { ResourceCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";

export async function deleteResource({ resources, call }: ResourceCall): Promise<OperationResult<"apiDelete">> {
  const { arguments: args, metadata } = call;
  const { host } = resources;
  const target = resourceTarget(args);
  const root = host.root(target.scope);
  const { ui, signal } = metadata;
  if (!ui) throw new Error("Confirm deletion in a Code conversation.");
  const { entry, content } = await resources.document(target);
  const { scope, path, type } = target;
  const targets: string[] = [];
  const confirm = async (label: string, paths: string[], skills: string[], index?: string) => {
    const reply = await showUi(ui, deleteResourceForm(label, scope, paths, skills, index), signal);
    signal?.throwIfAborted();
    if (reply.status !== "submitted" || reply.action !== "submit") return false;
    targets.push(...paths);
    return true;
  };
  if (type === "api") {
    const index = await host.readIndex(scope, path);
    if (await confirm("API " + entry.name, ["api/" + path], [], apiIndexPath(path))) {
      await host.deleteApi(scope, path, content, index, signal);
    }
  } else {
    let started = false;
    try {
      await removeManagedResource(entry, root, {
        confirm: plan => confirm(plan.label, plan.targets.map(file => relative(root, file).split(sep).join("/")), plan.skills),
        dirtyPaths: () => vscode.workspace.textDocuments.filter(doc => doc.isDirty && doc.uri.scheme === "file").map(doc => doc.uri.fsPath),
        trash: async file => {
          // Finish the confirmed pack as a unit once its first file has moved.
          if (!started) signal?.throwIfAborted();
          started = true;
          try { await vscode.workspace.fs.delete(vscode.Uri.file(file), { recursive: true, useTrash: true }); }
          catch (error) { if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error; }
        }
      });
    } catch (error) {
      if (started) await host.changed();
      throw error;
    }
  }
  if (targets.length) await host.changed();
  return { kind: "apiDelete", ...target, status: targets.length ? "deleted" : "cancelled", targets };
}
