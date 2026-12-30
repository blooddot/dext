import type { OperationCall } from "../../codeOperations.js";
import { script } from "./shared/script.js";

export async function update(context: OperationCall) {
  const receipt = await script(context, "update");
  return { kind: "skillsUpdate" as const, ...receipt };
}
