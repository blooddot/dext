import { tokenizer, type Token } from "acorn";
import { compactFileReferenceLabel, formatDextFileReference, refBuilders } from "../../../shared/lib/fileReference.js";
import type { ContextReferenceOccurrence } from "../../../shared/contracts/fileReference.js";

export type ReferenceMethod = "file" | "dir" | "attachment" | "snapshot" | "activeFile" | "selection" | "symbol";

export interface StructuredChip {
  start: number;
  end: number;
  method: ReferenceMethod;
  value: string;
  comma?: number;
}

export function chipOccurrence(chip: StructuredChip, expression: string): ContextReferenceOccurrence | undefined {
  const { start, end, method, value } = chip;
  const base = { start, end, expression, payload: value };
  if (method === "snapshot") {
    try {
      const snapshot = refBuilders.snapshot(value);
      if (snapshot.kind === "output") return { ...base, kind: "output", label: "Output · " + snapshot.content.trim().replace(/\s+/g, " ").slice(0, 32), snapshot };
      const { payload } = formatDextFileReference(snapshot.path, snapshot.range);
      return { ...base, kind: "file", payload, label: compactFileReferenceLabel(payload) + " (" + snapshot.side + ")", snapshot };
    } catch {
      return;
    }
  }
  if (method === "selection" || method === "activeFile" || method === "symbol") return { ...base, kind: method, label: value };
  try {
    refBuilders[method](value);
    return { ...base, kind: method === "dir" ? "dir" : "file" };
  } catch {
    return;
  }
}


function tokenValue(token?: Token): string {
  return token && "value" in token && typeof token.value === "string" ? token.value : "";
}

/** History has no live TypeScript worker. Only collapse literal calls through a
 * named dext import, leaving ambiguous bindings and arbitrary expressions visible. */
export function historyReferenceCalls(source: string): ContextReferenceOccurrence[] {
  if (!source.includes("import") || !source.includes("dext") || !source.includes("ref")) return [];
  let tokens: Token[];
  try {
    tokens = Array.from(tokenizer(source, { ecmaVersion: "latest", sourceType: "module" }));
  } catch {
    return [];
  }
  const names = new Set<string>();
  const imports = new Set<number>();
  for (const [i, token] of tokens.entries()) {
    if (token.type.label !== "import" || tokens[i + 1]?.type.label !== "{") continue;
    const end = tokens.findIndex((item, index) => index > i && item.type.label === "}");
    if (end < 0 || tokenValue(tokens[end + 1]) !== "from" || tokenValue(tokens[end + 2]) !== "dext") continue;
    for (let j = i + 2; j < end; j++) {
      if (tokenValue(tokens[j]) !== "ref" || !["{", ","].includes(tokens[j - 1]!.type.label)) continue;
      const name = tokenValue(tokens[j + 1]) === "as" ? j + 2 : j;
      names.add(source.slice(tokens[name]!.start, tokens[name]!.end));
      imports.add(name);
    }
  }
  if (!names.size) return [];
  const candidates: number[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.type.label !== "name" || !names.has(tokenValue(token)) || imports.has(i)) continue;
    if (tokens[i + 1]?.type.label !== "." || tokens[i - 1]?.type.label === ".") names.delete(tokenValue(token));
    else candidates.push(i);
  }
  const results: ContextReferenceOccurrence[] = [];
  for (const i of candidates) {
    const token = tokens[i]!;
    if (!names.has(tokenValue(token)) || tokens[i + 3]?.type.label !== "(") continue;
    const method = tokenValue(tokens[i + 2]);
    const arg = tokens[i + 4];
    if (!arg) continue;
    const empty = method === "activeFile" || method === "selection";
    if (!empty && method !== "file" && method !== "dir" && method !== "attachment" && method !== "symbol" && method !== "snapshot") continue;
    const close = empty ? arg : tokens[i + 5];
    if (close?.type.label !== ")" || (!empty && arg.type.label !== "string")) continue;
    const start = token.start, end = close.end;
    const value = empty ? method : tokenValue(arg);
    const occurrence = chipOccurrence({ start, end, method, value }, source.slice(start, end));
    if (occurrence) results.push(occurrence);
  }
  return results;
}
