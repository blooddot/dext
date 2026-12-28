import { resourcePathSegments, type ResourceDocument } from "../contracts/resourceSession.js";

export function apiIndexPath(path: string): string {
  const parts = resourcePathSegments("api", path);
  parts.pop();
  return ["api", ...parts, "index.ts"].join("/");
}

/** Edit only the import/object form owned by Dext. Unknown code is never regenerated. */
export function apiIndexChange(path: string, previous?: string, remove = false): ResourceDocument["apiIndex"] {
  const index = apiIndexPath(path);
  const parts = path.slice(0, -3).split("/");
  const name = parts.pop()!;
  const group = parts.at(-1);
  const source = previous ?? "";
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const statement = `${group ? "import" : "export"} { ${name} } from "./${name}.ts";`;
  const unsupported = () => new Error(`Cannot safely edit ${index}. Check the import and namespace export for ${name}.`);
  if (![name, ...(group ? [group] : [])].every(part => /^[a-zA-Z_$][\w$]*$/.test(part)) ||
      name === group || name === "index" || name === "__proto__") throw unsupported();
  if (!source.trim() && remove) return undefined;
  const change = (content: string) => ({ path: index, content, ...(previous !== undefined ? { previous } : {}) });
  if (!source.trim()) return change(statement + eol + (group ? `${eol}export const ${group} = { ${name} };${eol}` : ""));

  const quoted = name.replaceAll("$", "\\$");
  const keyword = group ? "import" : "export";
  const line = new RegExp(`^${keyword}\\s*\\{\\s*${quoted}\\s*\\}\\s*from\\s*["']\\./${quoted}\\.ts["'];?[ \\t]*(?:\\r?\\n|$)`, "m");
  const imported = line.test(source);
  if (!imported && source.includes(`./${name}.ts`)) throw unsupported();
  if (!group) {
    if (imported === !remove) return undefined;
    if (!/^(?:\s*export\s*\{\s*[\w$]+\s*\}\s*from\s*["']\.\/[\w$]+\.ts["'];?\s*)+$/.test(source)) throw unsupported();
    return change(remove ? source.replace(line, "") : source.trimEnd() + eol + statement + eol);
  }

  const object = new RegExp(`^export\\s+const\\s+${group.replaceAll("$", "\\$")}\\s*=\\s*\\{([\\w$,\\s]*)\\}`, "m");
  const match = object.exec(source);
  if (!match) throw unsupported();
  const members = match[1]!.split(",").map(member => member.trim()).filter(Boolean);
  const listed = members.includes(name);
  if (listed === !remove && imported === !remove) return undefined;
  // Refuse ambiguous declarations, comments inside the object, or computed exports.
  const remainder = source.replace(object, "").replace(/^import\s*\{\s*[\w$]+\s*\}\s*from\s*["']\.\/[\w$]+\.ts["'];?\s*/gm, "");
  if (!/^\s*;?\s*$/.test(remainder) || members.some(member => !/^[\w$]+$/.test(member))) throw unsupported();
  const next = remove ? members.filter(member => member !== name) : listed ? members : [...members, name];
  const result = source.replace(object, () => `export const ${group} = { ${next.join(", ")} }`);
  if (remove) return change(result.replace(line, ""));
  if (imported) return change(result);
  return change(result.replace(object, value => statement + eol + eol + value).replace(/;\s+import \{/g, ";" + eol + "import {"));
}
