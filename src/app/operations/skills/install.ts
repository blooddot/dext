import type { OperationCall } from "../../codeOperations.js";
import { script } from "./shared/script.js";

export async function install(context: OperationCall) {
  const receipt = await script(context, "install");
  return { kind: "skillsInstall" as const, ...receipt };
}
