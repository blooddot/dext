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
    | (false extends F["required"] ? undefined : true extends F["hidden"] | F["disabled"] ? undefined : never)
};`);
COMPONENT_TYPES.set("UiSubmission", `export type UiSubmission<T> = Omit<UiShowResult, "values" | "status"> & (
  | { status: "submitted"; values: UiValues<T> }
  | { status: "cancelled"; action: "cancel"; values: {} }
);`);

COMPONENT_TYPES.set("UiLiveAction", `export type UiLiveAction<T> = T extends { footer?: (infer B extends UiButton)[] }
  ? Exclude<B["action"], "cancel"> : string;`);
COMPONENT_TYPES.set("UiActionPatch", `export type UiActionPatch = { label: string; disabled?: boolean } | { label?: string; disabled: boolean };`);
COMPONENT_TYPES.set("UiFieldErrors", `export type UiFieldErrors<T> = keyof UiValues<T> extends never
  ? Record<string, never> : Partial<Record<keyof UiValues<T>, string>>;`);
COMPONENT_TYPES.set("UiFieldPatch", `export type UiFieldPatch<F extends UiControl> = {
  value?: (F extends UiCheckboxGroup | UiMultiSelect ? string[] : string) | null;
  hidden?: boolean; disabled?: boolean; required?: boolean;
  options?: F extends UiInput | UiTextarea | UiCodeEditor ? never : (string | UiOption)[];
};`);
COMPONENT_TYPES.set("UiFieldUpdates", `export type UiFieldUpdates<T> = {
  [F in UiFields<T> as F["name"]]?: UiFieldPatch<F>;
};`);
COMPONENT_TYPES.set("UiChangeEvent", `export type UiChangeEvent<T> = {
  [K in keyof UiValues<T>]-?: { name: K; value: UiValues<T>[K] | undefined; values: Partial<UiValues<T>> }
}[keyof UiValues<T>];`);
COMPONENT_TYPES.set("UiLiveSubmission", `export type UiLiveSubmission<T> = Omit<UiShowResult, "values" | "action" | "status"> & (
  | { status: "submitted"; action: UiLiveAction<T>; values: Partial<UiValues<T>> }
  | { status: "cancelled"; action: "cancel"; values: {} }
);`);
COMPONENT_TYPES.set("UiLiveControls", `export interface UiLiveControls<T> {
  /** Update a non-cancel button without resetting the fields. */
  update(action: UiLiveAction<T>, props: UiActionPatch): Promise<void>;
  /** Update one field. Set value to null to clear it. */
  updateField<K extends keyof UiFieldUpdates<T>>(name: K, patch: NonNullable<UiFieldUpdates<T>[K]>): Promise<void>;
  /** Apply all field changes atomically. Hidden and disabled fields are omitted from submissions. */
  updateFields(fields: UiFieldUpdates<T>): Promise<void>;
  /** Assign named values without firing onChange. Use null to clear a value. */
  setValues(values: { [K in keyof UiValues<T>]?: UiValues<T>[K] | null }): Promise<void>;
  /** Restore initial values, options and buttons, and clear status and errors. */
  reset(): Promise<void>;
  /** Replace the temporary plain-text status. An empty string clears it. */
  setStatus(text: string): Promise<void>;
  /** Replace field errors. Edit a field to clear its message, or pass {} to clear all. */
  setErrors(errors: UiFieldErrors<T>): Promise<void>;
  /** Close without submitting or triggering onCancel. */
  close(): Promise<void>;
}`);
COMPONENT_TYPES.set("UiLiveHandle", `export interface UiLiveHandle<T> extends UiLiveControls<T> {
  /** Wait for submission, cancellation or programmatic close (undefined). */
  readonly closed: Promise<UiLiveSubmission<T> | undefined>;
}`);
COMPONENT_TYPES.set("UiLiveHandlers", `export interface UiLiveHandlers<T> {
  /** Return "submit" to finish. Returning nothing keeps the view open. Without a handler, actions submit. */
  onAction?(event: Extract<UiLiveSubmission<T>, { status: "submitted" }>, view: UiLiveControls<T>): void | "submit" | Promise<void | "submit">;
  /** Receive edits even when required fields are incomplete. Programmatic changes do not trigger this handler. */
  onChange?(event: UiChangeEvent<T>, view: UiLiveControls<T>): void | Promise<void>;
  /** Runs before closed resolves for user cancellation. */
  onCancel?(): void | Promise<void>;
}`);

/** Synchronous builders are local functions. */
export function componentMembers(): string[] {
  return Object.keys(ui).map(name => {
    if (name === "Separator") return "  Separator(): UiSeparator;";
    if (name === "Dialog" || name === "Form") {
      return `  ${name}<const C extends UiBody[], const F extends UiButton[] = UiButton[]>(props: Omit<UiSurface, "type" | "children" | "footer"> & { children: C; footer?: F }): Omit<UiSurface, "children" | "footer"> & { type: "${name}"; children: C; footer?: F };`;
    }
    if (name === "Button") {
      return '  Button<const A extends string>(props: Omit<UiButton, "type" | "action"> & { action: A }): UiButton & { action: A };';
    }
    if (layouts.includes(name)) {
      return `  ${name}<const C extends UiBody[]>(props: Omit<Ui${name}, "type" | "children"> & { children: C }): Omit<Ui${name}, "children"> & { children: C };`;
    }
    const description = name === "CodeEditor"
      ? "Monaco code field for ui.show and ui.open. Returns literal text. Language defaults to plaintext."
      : builtinTypeDefinition(`ui.${name}`)?.description ?? `Create ${name} for ui.show.`;
    const signature = controls.includes(`Ui${name}`)
      ? `<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false>(props: Omit<Ui${name}, "type" | "name" | "required" | "hidden" | "disabled"> & { name: N; required?: R; hidden?: H; disabled?: D }): Ui${name} & { name: N; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> }`
      : `(props: Omit<Ui${name}, "type">): Ui${name}`;
    return `  /** ${description} */\n  ${name}${signature};`;
  });
}
