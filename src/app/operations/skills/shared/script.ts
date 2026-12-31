import type { OperationCall } from "../../../codeOperations.js";
import type { OperationResult } from "../../../../shared/contracts/operationResults.js";
import { chooseOne, submit } from "../../../../features/conversations/presentation/operationForms.js";
import { withProgress } from "../../../../features/conversations/presentation/operationProgress.js";
import { scriptForm } from "../../../../features/resources/presentation/skillPackForms.js";
import { inspectScript, runScript } from "../../../../features/resources/host/skillPackOperations.js";
import { list } from "../list.js";

type Script = Omit<OperationResult<"skillsInstall">, "kind">;
export async function script(context: OperationCall, action: "install" | "update") {
  const { app, call: { arguments: args, metadata } } = context;
  return withProgress<Script>(metadata, action + ".mjs", ["Select", "Confirm", "Run"], async advance => {
    const cwd = app.requireTrustedRoot();
    const items = (await list(context)).items.filter(item => item[action] && (!args.pack || args.pack === item.id));
    if (!items.length) throw new Error("No installed pack provides this script.");
    const index = args.pack && items.length === 1 ? "0" : await chooseOne(metadata, "Select pack", "Skill pack", items.map((item, i) =>
      ({ value: String(i), label: item.name + " · " + item.scope })));
    const pack = items[Number(index)];
    if (!pack) return { status: "cancelled", pack: "", scope: "project", output: "" };
    const { scope, id } = pack;
    const root = app.skillScriptDirectory(scope);
    const preview = await inspectScript(root, id, action);
    advance(1, true);
    if (!await submit(metadata, scriptForm(id + " · " + scope, preview.file, cwd))) return { status: "cancelled", pack: id, scope, output: "" };
    if (app.requireTrustedRoot() !== cwd || app.skillScriptDirectory(scope) !== root ||
        !(await app.operationPacks(scope)).some(item => item.id === id && item[action]) ||
        (await inspectScript(root, id, action)).hash !== preview.hash)
      throw new Error("Script changed. Review it again.");
    advance(2);
    const result = await runScript(preview.file, cwd, metadata.signal);
    await app.resourceOperations?.host.changed();
    return { ...result, pack: id, scope };
  });
}
