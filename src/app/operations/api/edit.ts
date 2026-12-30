import { resourceTarget } from "../../../features/resources/host/resourceOperations.js";
import { editResourceForm } from "../../../features/resources/presentation/resourceActionForms.js";
import { showUi } from "../../../shared/ui/api/interactionUi.js";
import type { DraftCall } from "../../codeOperations.js";

export async function edit({ app, call, current, input }: DraftCall) {
  const { metadata } = call;
  if (!metadata.ui) throw new Error("Open " + call.method.id + " in a Code conversation.");
  const editing = resourceTarget(call.arguments);
  if (!app.resourceOperations) throw new Error("The resource catalog is unavailable.");
  const { type, scope, path } = editing;
  const pending = current?.draft || (current?.target && !current.saved);
  if (pending && (current.refactor || current.type !== type || current.scope !== scope || current.target?.path !== path)) {
    throw new Error("Finish the current review or open a new Code conversation.");
  }
  const { entry } = await app.resourceOperations.document(editing);
  const reply = await showUi(metadata.ui, editResourceForm(editing, input), metadata.signal);
  if (reply.status !== "submitted" || reply.action !== "submit") {
    return { result: { kind: "apiEdit" as const, ...editing, status: "cancelled" as const, text: "Edit cancelled." } };
  }
  const changes = String(reply.values.input ?? "");
  const resource = pending ? { ...current } : { type, scope, target: await app.readResource(type, scope, path, entry.name) };
  return app.finishCodeDraft(call, resource, changes, false, undefined, editing);
}
