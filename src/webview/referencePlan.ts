import { parseRefs } from "../shared/lib/fileReference.js";
import type { ReferenceMethod } from "../features/workspace/domain/structuredReferences.js";
export type { ReferenceMethod, StructuredChip } from "../features/workspace/domain/structuredReferences.js";
export { chipOccurrence } from "../features/workspace/domain/structuredReferences.js";

export interface ReferencePlan {
  kind?: "string" | "ref" | "array" | "incompatible";
  name?: string;
  header?: string;
  quote?: string;
  payload?: boolean;
  prefix?: string;
  suffix?: string;
}

export function referenceArgument(expression: string): { method: ReferenceMethod; value: string } | undefined {
  const item = parseRefs(expression)[0];
  if (!item) return;
  const { ref } = item;
  if (ref.kind === "review" || ref.kind === "output") return { method: "snapshot", value: expression };
  if (item.expression !== expression) return;
  if (ref.kind === "dir") return { method: "dir", value: ref.path };
  if (ref.kind === "file" || ref.kind === "attachment") return { method: ref.kind, value: expression.slice(1) };
  return;
}

export function referenceInsertion(plan: ReferencePlan, expressions: readonly string[]): string {
  const text = expressions.join(" ");
  if (plan.quote) {
    const escaped = JSON.stringify(text).slice(1, -1);
    if (plan.quote === "'") return escaped.replaceAll("'", "\\'");
    if (plan.quote === "\x60") return escaped.replaceAll("\x60", "\\\x60").replaceAll("$" + "{", "\\$" + "{");
    return escaped;
  }
  if (plan.kind === "incompatible") throw new Error("The parameter does not accept these references.");
  const wrap = (value: string) => (plan.prefix ?? "") + value + (plan.suffix ?? "");
  if (plan.kind === "string" || !plan.name) return wrap(JSON.stringify(text));
  const elements = expressions.map(expression => {
    const arg = referenceArgument(expression);
    if (!arg) throw new Error("Unsupported reference.");
    return plan.name + "." + arg.method + "(" + JSON.stringify(arg.value).replaceAll("@", "\\u0040") + ")";
  }).join(", ");
  return wrap(plan.kind === "array" ? "[" + elements + "]" : elements);
}
