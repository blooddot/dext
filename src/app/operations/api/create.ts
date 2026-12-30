import { requestResourceCreation, type ResourceCreateDefaults } from "../../../features/resources/presentation/resourceCreateForm.js";
import type { DraftCall } from "../../codeOperations.js";

export async function create({ app, call, current, trusted, input }: DraftCall) {
  const { metadata } = call;
  if (!metadata.ui) throw new Error("Open " + call.method.id + " in a Code conversation.");
  if (current?.draft || (current?.target && !current.saved)) throw new Error("Finish reviewing this resource or open a new Code conversation to create another.");
  const defaults = call.arguments as Partial<ResourceCreateDefaults>;
  const request = await requestResourceCreation(metadata.ui, { type: defaults.type ?? "api", scope: defaults.scope ?? "project", input }, trusted, metadata.signal);
  if (!request) return { result: { kind: "ask" as const, text: "Creation cancelled." } };
  return app.finishCodeDraft(call, { type: request.type, scope: request.scope }, request.input, request.importing);
}
