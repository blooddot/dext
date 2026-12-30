import type { OperationId } from "./dextApi.js";

/** Generate Code with literal arguments only. */
export function builtinActionCode(id: OperationId, options: Record<string, string | string[] | boolean | number> = {}) {
  const [group, action] = id.split(".");
  const fields = Object.entries({ ...options, echo: true }).filter(([key]) => /^[a-zA-Z]+$/.test(key)).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`);
  return `import { ${group} } from "dext";\n\nawait ${group}.${action}({\n${fields.join(",\n")}\n});`;
}
