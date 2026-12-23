import { z } from "zod";
import { uiButton, uiControls } from "../../../shared/contracts/uiComposition.js";
import { ui } from "../../../shared/lib/ui/uiComponents.js";
import { builtinTypeDefinition } from "./builtinTypeDefinitions.js";

const layouts = ["Stack", "Inline", "Section"];

/** All interactive props come from their executable schemas. Options retain their public name. */
function propType(key: string, schema: z.core.$ZodType): string {
  if (schema instanceof z.ZodOptional) return propType(key, schema.unwrap());
  if (schema instanceof z.ZodLiteral) return JSON.stringify(schema.value);
  if (schema instanceof z.ZodString) return "string";
  if (schema instanceof z.ZodBoolean) return "boolean";
  if (schema instanceof z.ZodEnum) return schema.options.map(value => JSON.stringify(value)).join(" | ");
  if (schema instanceof z.ZodArray) return key === "options" ? "(string | UiOption)[]" : "string[]";
  throw new Error(`Unsupported UI property: ${key}`);
}

const controls = uiControls.map(control => `Ui${control.shape.type.value}`);
export const COMPONENT_TYPES = new Map<string, string>();
for (const schema of [...uiControls, uiButton]) {
  const name = `Ui${schema.shape.type.value}`;
  const fields = Object.entries<z.ZodType>(schema.shape).map(([key, prop]) =>
    `${key}${prop instanceof z.ZodOptional ? "?" : ""}: ${propType(key, prop)}`);
  COMPONENT_TYPES.set(name, `export interface ${name} { ${fields.join("; ")} }`);
}
COMPONENT_TYPES.set("UiControl", `export type UiControl = ${controls.join(" | ")};`);
COMPONENT_TYPES.set("UiBody", `export type UiBody = UiControl | Exclude<UiLayoutChild, UiStack | UiInline | UiSection>
  | ${layouts.map(name => `(Omit<Ui${name}, "children"> & { children: UiBody[] })`).join("\n  | ")};`);
COMPONENT_TYPES.set("UiSurface", 'export interface UiSurface { type: "Dialog" | "Form"; title: string; description?: string; children: UiBody[]; footer?: UiButton[] }');
COMPONENT_TYPES.set("UiFields", `type UiFields<T> = T extends UiControl ? T : T extends UiLayoutChild ? never : T extends { children: (infer C)[] }
  ? UiBody extends C ? UiControl : UiFields<C> : never;`);
COMPONENT_TYPES.set("UiValues", `export type UiValues<T> = {
  [F in UiFields<T> as F["name"]]: (F extends UiCheckboxGroup | UiMultiSelect ? string[] : string)
    | (false extends F["required"] ? undefined : never)
};`);
COMPONENT_TYPES.set("UiSubmission", `export type UiSubmission<T> = Omit<UiShowResult, "values" | "status"> & (
  | { status: "submitted"; values: UiValues<T> }
  | { status: "cancelled"; action: "cancel"; values: {} }
);`);

/** Synchronous builders are local functions. Only show and render cross the host boundary. */
export function componentMembers(): string[] {
  return Object.keys(ui).map(name => {
    if (name === "Separator") return "  Separator(): UiSeparator;";
    if (name === "Dialog" || name === "Form") {
      return `  ${name}<const C extends UiBody[]>(props: Omit<UiSurface, "type" | "children"> & { children: C }): Omit<UiSurface, "children"> & { type: "${name}"; children: C };`;
    }
    if (layouts.includes(name)) {
      return `  ${name}<const C extends UiBody[]>(props: Omit<Ui${name}, "type" | "children"> & { children: C }): Omit<Ui${name}, "children"> & { children: C };`;
    }
    const description = builtinTypeDefinition(`ui.${name}`)?.description ?? `Create ${name} for ui.show.`;
    const signature = controls.includes(`Ui${name}`)
      ? `<const N extends string, R extends boolean = true>(props: Omit<Ui${name}, "type" | "name" | "required"> & { name: N; required?: R }): Ui${name} & { name: N; required?: NoInfer<R> }`
      : `(props: Omit<Ui${name}, "type">): Ui${name}`;
    return `  /** ${description} */\n  ${name}${signature};`;
  });
}
