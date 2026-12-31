import { MOTION, ENTRY, GROUPS, SHORTCUTS, EASES } from "../../../shared/ui/contracts/motionSpec.js";
import { uiControls, uiSurfaceSchema } from "../../../shared/ui/contracts/uiComposition.js";
import { actionPatch } from "../../../shared/ui/contracts/uiLive.js";
import { TEMPLATE_TYPES, TEMPLATE_FIELDS, uiGroups } from "../../../shared/ui/contracts/uiView.js";
import { UI_COMPONENTS } from "../../../shared/ui/api/uiComponents.js";

const layouts: string[] = uiGroups.map(schema => schema.shape.type.value);
const controls = uiControls.map(control => `Ui${control.shape.type.value}`);
export const COMPONENT_TYPES = new Map<string, string>();
function literals(values: readonly string[]) { return values.map(value => JSON.stringify(value)).join(" | "); }
COMPONENT_TYPES.set("UiMotionFrame", "export interface UiMotionFrame { offset: number; opacity?: number; x?: number; y?: number; scale?: number; rotate?: number }");
COMPONENT_TYPES.set("UiMotionEffect", `export type UiMotionEffect<E extends string> = E extends string ? {
  effect: E; durationMs?: number; delayMs?: number; repeat?: number;
} & ({ ease?: ${literals(EASES.filter(e => e !== "spring"))} } | { ease: "spring"; bounce?: number })
  & (E extends "keyframes" ? { frames: UiMotionFrame[] } :
    E extends "lift" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "shake" ? { distance?: number } :
    E extends "press" | "bounce" | "scale" | "scaleIn" | "scaleOut" ? { scale?: number } : {}) : never;`);
COMPONENT_TYPES.set("UiMotionOptions", `export interface UiMotionOptions {
${Object.entries(MOTION).map(([type, stages]) => {
    const fields = Object.entries<readonly string[]>(stages).map(([stage, names]) => {
      if (stage === "drag") return 'drag?: { effect: "slideLeft" | "slideRight"; threshold?: number; ease?: ' + literals(EASES) + '; bounce?: number }';
      return stage + "?: UiMotionEffect<" + literals(names) + ">";
    });
    if (type === "Card") fields.push("shared?: string");
    if (GROUPS.some(key => key === type)) fields.push('order?: "stagger" | "sequence" | "parallel" | "grid"', 'from?: "first" | "last" | "center"',
      'staggerMs?: number', 'timeline?: { id: string; atMs: number; enter: UiMotionEffect<' + literals(ENTRY) + '> }[]');
    return "  " + type + ": { " + fields.join("; ") + " };";
  }).join("\n")}
}`);
COMPONENT_TYPES.set("UiMotion", `export interface UiMotion<K extends keyof UiMotionOptions> {
  /** Return a new definition. A different effect replaces the previous stage. */
  with(patch: Partial<UiMotionOptions[K]>): UiMotion<K>;
  /** Return an independent plain configuration for a component. */
  build(): UiMotionOptions[K];
}`);
COMPONENT_TYPES.set("UiGroupMotion", 'export type UiGroupMotion = Omit<UiMotionOptions["Grid"], "enter"> & { enter?: UiMotionOptions["Grid"]["enter"] | "fade" | "fadeUp" | "scaleIn" };');
COMPONENT_TYPES.set("UiCardMotion", 'export type UiCardMotion = Omit<UiMotionOptions["Card"], "enter" | "update"> & { enter?: UiMotionOptions["Card"]["enter"] | "fadeUp"; update?: UiMotionOptions["Card"]["update"] | "highlight" };');
for (const type of Object.keys(MOTION)) {
  const name = "Ui" + type + "MotionConfig";
  const options = GROUPS.some(key => key === type) ? "UiGroupMotion" : type === "Card" ? "UiCardMotion" : 'UiMotionOptions["' + type + '"]';
  const shortcuts = Object.keys(Object.entries(SHORTCUTS).find(([key]) => key === type)?.[1] ?? {});
  COMPONENT_TYPES.set(name, "export type " + name + " = " + options + " | " + literals(["none", "auto", ...shortcuts]) + ";");
}

COMPONENT_TYPES.set("UiFieldReference", "export interface UiFieldReference { $field: string }");
COMPONENT_TYPES.set("UiItemTemplate", `type UiTemplateNode<N> = N extends unknown ? {
  [P in keyof N as P extends "id" ? never : P]: P extends "children" ? UiItemTemplate[]
    : P extends ${TEMPLATE_FIELDS.map(field => JSON.stringify(field)).join(" | ")} ? N[P] | UiFieldReference : N[P]
} : never;
export type UiItemTemplate = UiTemplateNode<${TEMPLATE_TYPES.map(name => "Ui" + name).join(" | ")}>;`);
COMPONENT_TYPES.set("UiControl", `export type UiControl = ${controls.join(" | ")};`);
COMPONENT_TYPES.set("UiPanel", 'export type UiPanel = Omit<UiTab, "children"> & { children: UiBody[] };');
COMPONENT_TYPES.set("UiBody", `export type UiBody = UiControl | UiActionMenu | UiButton | Exclude<UiLayoutChild, ${layouts.map(name => "Ui"+name).join(" | ")} | UiTabs>
  | (Omit<UiTabs, "children"> & { children: UiPanel[] })
  | ${layouts.map(name => `(Omit<Ui${name}, "children"> & { children: UiBody[] })`).join("\n  | ")};`);
COMPONENT_TYPES.set("UiFields", `type UiFields<T> = T extends UiControl ? T : T extends UiLayoutChild ? never : T extends { children: (infer C)[] }
  ? UiBody extends C ? UiControl : UiFields<C> : never;`);
COMPONENT_TYPES.set("UiValue", `type UiValue<F extends UiControl> = {
  [C in UiControl as C["type"]]: C extends { defaultValue?: infer V } ? NonNullable<V> : string
}[F["type"]];`);
COMPONENT_TYPES.set("UiValues", `export type UiValues<T> = {
  [F in UiFields<T> as F["name"]]: UiValue<F>
    | (false extends F["required"] ? undefined : true extends F["hidden"] | F["disabled"] ? undefined : never)
};`);

COMPONENT_TYPES.set("UiMembers", `type UiMembers<T> = T extends unknown ? T
  | (T extends { children: (infer C)[] } ? UiBody extends C ? UiBody | UiNode
    : UiLayoutChild extends C ? UiNode : UiTraceLine extends C ? UiTraceLine | UiTraceLineChild : UiMembers<C> : never)
  | (T extends { footer?: (infer B extends UiButton)[] } ? B : never) : never;`);
COMPONENT_TYPES.set("UiOpenAction", `export type UiOpenAction<T> = Exclude<Extract<UiMembers<T>, UiButton>["action"], "cancel">;`);
// The runtime requires at least one defined property, including icon-only changes.
const actionKeys = Object.keys(actionPatch.shape).map(key => JSON.stringify(key));
COMPONENT_TYPES.set("UiActionPatch", `export type UiActionPatch = Partial<Pick<UiButton, ${actionKeys.join(" | ")}>>
  & (${actionKeys.map(key => `Required<Pick<UiButton, ${key}>>`).join(" | ")});`);
COMPONENT_TYPES.set("UiFieldErrors", `export type UiFieldErrors<T> = keyof UiValues<T> extends never
  ? Record<string, never> : Partial<Record<keyof UiValues<T>, string>>;`);
COMPONENT_TYPES.set("UiFieldPatch", `export type UiFieldPatch<F extends UiControl> = {
  motion?: Extract<UiControl, { type: F["type"] }> extends { motion?: infer M } ? M : never;
  value?: UiValue<F> | null;
  hidden?: boolean; disabled?: boolean; required?: boolean;
  options?: F extends { options: unknown } ? UiSelect["options"] : never;
};`);
COMPONENT_TYPES.set("UiEditableValues", `type UiEditableValues<T> = Omit<UiValues<T>, Extract<UiFields<T>, UiPasswordInput>["name"]>;`);
COMPONENT_TYPES.set("UiFieldUpdates", `export type UiFieldUpdates<T> = {
  [F in Exclude<UiFields<T>, UiPasswordInput> as F["name"]]?: UiFieldPatch<F>;
};`);
COMPONENT_TYPES.set("UiChangeEvent", `export type UiChangeEvent<T> = {
  [K in keyof UiEditableValues<T>]-?: { name: K; value: UiEditableValues<T>[K] | undefined; values: Partial<UiEditableValues<T>> }
}[keyof UiEditableValues<T>];`);
COMPONENT_TYPES.set("UiOpenResult", `export type UiOpenResult<T> = Omit<UiShowResult, "values" | "action" | "status"> & (
  | { status: "submitted"; action: UiOpenAction<T>; values: Partial<UiValues<T>> }
  | { status: "cancelled"; action: "cancel"; values: {} }
);`);
COMPONENT_TYPES.set("UiDataQuery", `export interface UiDataQuery {
  page: number;
  pageSize: number;
  search: string;
  filters: { field: string; values: (string | number | boolean)[] }[];
  sort?: { field: string; direction: "asc" | "desc" };
}`);
COMPONENT_TYPES.set("UiComponentPatch", `type UiComponentPatch<N> = N extends UiButton ? UiActionPatch
  : N extends UiActionMenu ? Partial<Pick<UiActionMenu, "items" | "label" | "motion">>
  : N extends { type: "Tree" } ? { open: boolean; motion?: UiTreeMotionConfig } | { motion: UiTreeMotionConfig }
  : N extends { type: "Disclosure" } ? Partial<Pick<UiDisclosure, "title" | "meta" | "open" | "motion">>
  : N extends UiDataList ? (Pick<UiDataList, "dataSource"> & Partial<Pick<UiDataList, "pagination" | "motion">>) | { motion: UiListMotionConfig }
  : N extends UiPasswordInput ? never : N extends UiControl ? UiFieldPatch<N>
  : N extends { type: "Tabs" } ? { value: string; motion?: UiTabsMotionConfig } | { motion: UiTabsMotionConfig }
  : N extends { type: "Pagination" } ? { value: number; children?: UiLayoutChild[]; total?: number; motion?: UiPaginationMotionConfig } | { motion: UiPaginationMotionConfig }
  : N extends UiNode ? N extends { children: unknown } | UiSeparator ? never : Partial<Omit<N, "type" | "id">> : never;`);
COMPONENT_TYPES.set("UiComponentUpdates", `export type UiComponentUpdates<T> = {
  [N in UiMembers<T> as N extends { id?: infer I extends string }
    ? UiComponentPatch<N> extends never ? never : I & N["id"] : never]: UiComponentPatch<N>
};`);
COMPONENT_TYPES.set("UiEventFor", `type UiEventFor<N> = N extends { id?: infer I extends string }
  ? N extends UiButton ? { type: "click"; component: "Button"; id: [NonNullable<N["id"]>] extends [never] ? N["action"] : I; action: N["action"] }
  : N extends UiPasswordInput ? never : N extends UiControl
    ? { type: "change"; component: N["type"]; id: [NonNullable<N["id"]>] extends [never] ? N["name"] : I; name: N["name"]; value: UiValue<N> | undefined }
  : N extends { type: "Tabs" | "Pagination" } ? { type: "change"; component: N["type"]; id: I; value: N["type"] extends "Tabs" ? string : number }
  : N extends UiActionMenu ? { type: "action"; component: "Menu"; id: I; action: string }
  : N extends UiDataList ? { component: "List"; id: I; type: "queryChange"; value: UiDataQuery }
  : N extends UiTable ? { component: "Table"; id: I } & (
      { type: "queryChange"; value: UiDataQuery }
      | { type: "rowClick"; value: string | number } | { type: "selectionChange"; value: (string | number)[] }
      | { type: "sort"; value: string; direction: "asc" | "desc" } | { type: "pageChange"; value: number })
  : N extends { type: "Tree" | "FileTree" } ? { type: "select"; component: N["type"]; id: I; value: string }
    | (N extends { type: "Tree" } ? { type: "expand"; component: "Tree"; id: I; value: boolean } : never)
  : N extends UiImage ? { type: "preview"; component: "Image"; id: I }
  : N extends UiVideo ? { type: "play" | "pause" | "ended"; component: "Video"; id: I }
  : never : never;`);
COMPONENT_TYPES.set("UiComponentEvent", `export type UiComponentEvent<T> = UiEventFor<UiMembers<T>>;`);
COMPONENT_TYPES.set("UiView", `export interface UiView<Updates = Record<string, UiComponentPatch<UiNode>>> {
  /** Identifies this instance during the current run. */
  readonly id: string;
  /** Patch a component by its unique id without replacing siblings. */
  updateComponent<I extends keyof Updates>(id: I, patch: Updates[NoInfer<I>]): Promise<void>;
}`);
COMPONENT_TYPES.set("UiRenderView", `export interface UiRenderView extends UiView {
  /** Replace the entire output in its original position. The last valid content is saved. */
  updateContent(content: UiNode | { nodes: UiNode[] }): Promise<void>;
}`);
COMPONENT_TYPES.set("UiOpenControls", `export interface UiOpenControls<T> extends UiView<UiComponentUpdates<T>> {
  /** Read the current active draft. Passwords are never included. */
  getValues(): Promise<Partial<UiEditableValues<T>>>;
  /** Display validation messages and return whether all active fields are valid. */
  validate(): Promise<boolean>;
  validateField(name: keyof UiValues<T>): Promise<boolean>;
  /** Reveal the field and move keyboard focus to it. */
  focus(name: keyof UiValues<T>): Promise<void>;
  /** Restore selected fields to their initial definitions. Omit names for all fields. */
  resetFields(names?: (keyof UiValues<T>)[]): Promise<void>;
  /** Update a non-cancel button without resetting the fields. */
  update(action: UiOpenAction<T>, props: UiActionPatch): Promise<void>;
  /** Update one field. Set value to null to clear it. */
  updateField<K extends keyof UiFieldUpdates<T>>(name: K, patch: NonNullable<UiFieldUpdates<T>[K]>): Promise<void>;
  /** Apply all field changes atomically. Hidden and disabled fields are omitted from submissions. */
  updateFields(fields: UiFieldUpdates<T>): Promise<void>;
  /** Assign named values without firing onChange. Use null to clear a value. */
  setValues(values: { [K in keyof UiEditableValues<T>]?: UiEditableValues<T>[K] | null }): Promise<void>;
  /** Restore initial values, options and buttons, and clear status and errors. */
  reset(): Promise<void>;
  /** Replace the temporary plain-text status. An empty string clears it. */
  setStatus(text: string): Promise<void>;
  /** Replace field errors. Edit a field to clear its message, or pass {} to clear all. */
  setErrors(errors: UiFieldErrors<T>): Promise<void>;
  /** Close without submitting or triggering onCancel. */
  close(): Promise<void>;
}`);
COMPONENT_TYPES.set("UiOpenView", `export interface UiOpenView<T> extends UiOpenControls<T> {
  /** Wait for submission, cancellation or programmatic close (undefined). */
  readonly closed: Promise<UiOpenResult<T> | undefined>;
}`);
COMPONENT_TYPES.set("UiOpenHandlers", `export interface UiOpenHandlers<T> {
  /** Called once when the request starts. User actions wait for this callback. */
  onOpen?(view: UiOpenControls<T>): void | Promise<void>;
  /** Called after release, before closed settles. */
  onClose?(result: UiOpenResult<T> | undefined): void | Promise<void>;
  /** Receive actions, field edits, navigation, table, tree and media events by component id. */
  onEvent?(event: UiComponentEvent<T>, view: UiOpenControls<T>): void | Promise<void>;
  /** Return "submit" to finish. Returning nothing keeps the view open. Without a handler, actions submit. */
  onAction?(event: Extract<UiOpenResult<T>, { status: "submitted" }>, view: UiOpenControls<T>): void | "submit" | Promise<void | "submit">;
  /** Receive edits even when required fields are incomplete. Programmatic changes do not trigger this handler. */
  onChange?(event: UiChangeEvent<T>, view: UiOpenControls<T>): void | Promise<void>;
  /** Runs before closed resolves for user cancellation. */
  onCancel?(): void | Promise<void>;
}`);

// Keep existing script imports working. The API reference starts from the canonical types.
for (const [oldName, name] of Object.entries({
  UiDisplayView: "UiRenderView",
  UiInteractiveView: "UiOpenView",
  UiLiveHandle: "UiOpenView",
  UiLiveControls: "UiOpenControls",
  UiLiveHandlers: "UiOpenHandlers",
  UiLiveAction: "UiOpenAction",
  UiLiveSubmission: "UiOpenResult",
  UiSubmission: "UiShowResult"
})) {
  const params = name === "UiRenderView" ? "" : "<T>";
  COMPONENT_TYPES.set(oldName, `/** @deprecated Use ${name}. */\nexport type ${oldName}${params} = ${name}${params};`);
}

/** Synchronous builders are local functions. */
export function componentMembers(): string[] {
  return [
    "  /** Create a reusable local motion definition. Pass .build() to the component. */\n  motion<K extends keyof UiMotionOptions>(type: K, config: UiMotionOptions[NoInfer<K>]): UiMotion<K>;",
    "  /** Reference a scalar field of the current List record inside itemTemplate. */\n  field(name: string): UiFieldReference;",
    ...Object.entries(UI_COMPONENTS).map(([name, description]) =>
      `  /** ${description} */\n  ${componentSignature(name)};`),
    '  List<const I extends string = never>(props: Omit<UiDataList, "type" | "id"> & { id?: I }): UiDataList & { id?: NoInfer<I> };',
    ...TEMPLATE_TYPES.filter(name => name !== "Separator").map(name =>
      `  ${name}(props: Omit<UiTemplateNode<Ui${name}>, "type">): UiTemplateNode<Ui${name}>;`)
  ];
}

function componentSignature(name: string): string {
  if (name === "Separator") return "Separator(props?: Omit<UiSeparator, \"type\">): UiSeparator";
  if (uiSurfaceSchema.shape.type.options.some(type => type === name)) {
    return `${name}<const C extends UiBody[], const F extends UiButton[] = [(Omit<UiButton, "id"> & { id?: never; action: "submit" })]>(props: Omit<UiSurface, "type" | "children" | "footer" | "motion"> & { motion?: Ui${name}MotionConfig; children: C; footer?: F }): Omit<UiSurface, "children" | "footer"> & { type: "${name}"; children: C; footer?: F }`;
  }
  if (name === "Button") {
    return 'Button<const A extends string, const I extends string = never>(props: Omit<UiButton, "type" | "action" | "id"> & { action: A; id?: I }): UiButton & { action: A; id?: NoInfer<I> }';
  }
  const child = name === "Tabs" ? "UiPanel" : name === "Trace" ? "UiTraceLine" : name === "TraceLine" ? "UiTraceLineChild"
    : name === "Tab" || layouts.includes(name) ? "UiBody" : undefined;
  if (child) {
    return `${name}<const C extends ${child}[], const I extends string = never>(props: Omit<Ui${name}, "type" | "children" | "id"> & { children: C; id?: I }): Omit<Ui${name}, "children"> & { children: C; id?: NoInfer<I> }`;
  }
  const signature = controls.includes(`Ui${name}`)
    ? `<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<Ui${name}, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): Ui${name} & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> }`
    : `<const I extends string = never>(props: Omit<Ui${name}, "type" | "id"> & { id?: I }): Ui${name} & { id?: NoInfer<I> }`;
  const actionMenu = name === "Menu"
    ? 'Menu<const I extends string>(props: Omit<UiActionMenu, "type" | "id"> & { id: I }): UiActionMenu & { id: I };\n  ' : "";
  return actionMenu + name + signature;
}
