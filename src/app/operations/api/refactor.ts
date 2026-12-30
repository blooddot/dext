import { requestApiRefactor, type RefactorDefaults } from "../../../features/resources/presentation/resourceRefactorForm.js";
import type { DraftCall } from "../../codeOperations.js";

export async function refactor({ app, call, current, trusted }: DraftCall) {
  const { metadata } = call;
  if (!metadata.ui) throw new Error("Open " + call.method.id + " in a Code conversation.");
  const defaults: RefactorDefaults = Object.fromEntries(call.invocation.arguments.map(({ name }) => [name, call.arguments[name]]));
  const request = await requestApiRefactor(metadata.ui, defaults, trusted, current, async scope => {
    const original = current?.target;
    const target = original && (!current?.saved || current.draft) ? original : (await app.readApiGraph(scope.scope)).target(scope.path, scope.range, scope.shared,
      scope.mode === "modules" ? { cleanup: scope.cleanup } : undefined);
    return { target, structure: await app.refactorStructure(target) };
  }, metadata.signal);
  if (!request) return { result: { kind: "ask" as const, text: "Refactoring cancelled." } };
  return app.finishCodeDraft(call, request.resource, request.input, false, request.structure);
}
