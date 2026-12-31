import { z } from "zod";
import { UI_OPTION_NAMES } from "../../../shared/ui/contracts/uiForm.js";
import { uiSurfaceSchema } from "../../../shared/ui/contracts/uiComposition.js";
import type { CallableDefinition, FieldDefinition } from "../../../shared/contracts/types.js";
import { builtinCliFields } from "../../agents/domain/builtinCli.js";

import { AGENT_METHODS, DEXT_METHODS } from "../../../shared/lib/dextApi.js";

const METHODS: readonly CallableDefinition[] = [
  ...DEXT_METHODS,
  ...(["select", "radio", "checkbox", "input", "confirm", "alert", "form"] as const).map(uiDefinition),
  {
    id: "ui.show", title: "Show UI", kind: "command", version: "1.0.0",
    description: "Show a ui.Dialog or inline ui.Form and wait for one action. Submitted values are keyed by field name.",
    input: uiSurfaceFields(),
    output: { kind: "ui", resultType: "UiShowResult", fields: [
      { name: "kind", type: "enum", values: ["ui"], required: true },
      { name: "type", type: "enum", values: ["show"], required: true },
      { name: "status", type: "enum", values: ["submitted", "cancelled"], required: true },
      { name: "action", type: "string", required: true },
      { name: "values", type: "object", shapeType: "dict[str, string | list[string] | number | boolean]", required: true }
    ] },
    executor: { kind: "deterministic", handler: "uiShow" }
  },
  {
    id: "ui.render",
    title: "Render UI",
    description: "Append display components to Output. Lists and tables support local browsing during execution and in History. Returns a UiRenderView. Call updateComponent(id, patch) or updateContent(content) during this run to update the original output.",
    kind: "command",
    version: "1.0.0",
    input: [{ name: "nodes", type: "list", required: true, items: { name: "node", type: "object", shapeType: "ui.Node" },
      description: "An ordered JSON node tree. Maximum 32 levels, 1000 nodes and 256 KiB of UTF-8 JSON." }],
    output: { kind: "view", resultType: "ViewResult", fields: [
      { name: "kind", type: "enum", values: ["view"], required: true },
      { name: "nodes", type: "list", required: true, items: { name: "node", type: "object", shapeType: "ui.Node" } }
    ] },
    executor: { kind: "deterministic", handler: "uiRender" }
  },
];

export const BUILTIN_METHODS: readonly CallableDefinition[] = METHODS.map((method) =>
  AGENT_METHODS.has(method.id) ? { ...method, input: [...method.input, ...builtinCliFields()] } : method
);

function uiSurfaceFields(): FieldDefinition[] {
  return Object.entries(uiSurfaceSchema.shape).map(([name, property]): FieldDefinition => {
    const required = !(property instanceof z.ZodOptional);
    const schema = required ? property : property.unwrap();
    if (name === "motion") return { name, required, type: "object", shapeType: "UiDialogMotionConfig" };
    if (schema instanceof z.ZodEnum) return { name, required, type: "enum", values: schema.options.map(String) };
    if (schema instanceof z.ZodString) return { name, required, type: "string" };
    if (schema instanceof z.ZodBoolean) return { name, required, type: "boolean",
      ...(name === "notify" && { description: "Set true to request a response reminder in Dext or VS Code. Defaults to false." }) };
    if (name === "children" || name === "footer") {
      const items = name === "children" ? { name: "component", shapeType: "UiBody" } : { name: "button", shapeType: "UiButton" };
      return { name, required, type: "list", items: { ...items, type: "object" } };
    }
    throw new Error(`Unsupported ui.show parameter: ${name}`);
  });
}

function uiOptionFields(field: FieldDefinition): FieldDefinition[] {
  const name = UI_OPTION_NAMES.get(field.name);
  if (!name) return [field];
  // Resolve the legacy default only once. An explicit camelCase option wins at the form boundary.
  const current = { ...field, name, required: false };
  delete current.default;
  return [current, { ...field, description: `@deprecated Use ${name}.` }];
}

function uiDefinition(action: "select" | "radio" | "checkbox" | "input" | "confirm" | "alert" | "form"): CallableDefinition {
  const input: CallableDefinition["input"] = [];
  const field = (name: string, type: "string" | "boolean", defaultValue?: string | boolean): void => {
    input.push({ name, type, ...(defaultValue === undefined ? { required: true } : { default: defaultValue }) });
  };
  if (["select", "radio", "checkbox", "input"].includes(action)) field("label", "string");
  if (["select", "radio", "checkbox"].includes(action)) {
    input.push({ name: "options", type: "list", items: { name: "option", type: "string" }, required: true, description: "Nonempty list of option labels." });
    if (action === "select") { field("multiple", "boolean", false); field("placeholder", "string", "Select…"); }
    else { field("allow_custom", "boolean", false); field("custom_placeholder", "string", ""); }
  }
  if (action === "input") { field("placeholder", "string", ""); field("multiline", "boolean", false); }
  if (action === "confirm" || action === "alert") field("message", "string");
  if (action === "confirm") {
    field("confirm_label", "string", "Continue"); field("cancel_label", "string", "Cancel");
    input.push({ name: "on_cancel", type: "enum", values: ["return", "abort"], default: "return", description: "Whether cancellation returns a result or aborts the current workflow." });
  }
  if (action === "alert") field("acknowledge_label", "string", "OK");
  if (action === "form") {
    field("title", "string");
    input.push({ name: "fields", type: "list", required: true, items: uiFieldDefinition(), description: "Declarative select, radio, checkbox or input fields." });
    field("description", "string", ""); field("submit_label", "string", "Submit");
    field("cancel_label", "string", "Cancel"); field("show_cancel", "boolean", true);
    input.push({ name: "actions", type: "list", items: uiActionDefinition(),
      description: "Submit buttons offered instead of the single submitLabel button. The pressed button's id is returned as `action`." });
    input.push({ name: "on_cancel", type: "enum", values: ["return", "abort"], default: "return", description: "Whether cancellation returns a result or aborts the current workflow." });
  }
  input.push({ name: "presentation", type: "enum", values: ["inline", "dialog"], default: action === "form" ? "inline" : "dialog", description: "Interaction container." });
  return { id: `ui.${action}`, title: action, description: `Request ${action} interaction and wait for the user's response.`,
    kind: "command", version: "1.0.0", input: input.flatMap(uiOptionFields), output: { kind: "ui", resultType: `Ui${action[0]!.toUpperCase()}${action.slice(1)}Result`, fields: uiOutputFields(action) }, executor: { kind: "deterministic", handler: `ui${action[0]!.toUpperCase()}${action.slice(1)}` } };
}

function uiFieldDefinition(): FieldDefinition {
  const common: FieldDefinition[] = [
    { name: "id", type: "string", required: true },
    { name: "type", type: "enum", values: ["select", "radio", "checkbox", "input"], required: true },
    { name: "label", type: "string", required: true },
    { name: "description", type: "string" }, { name: "required", type: "boolean", default: true }
  ];
  const optionFields: FieldDefinition[] = [
    { name: "options", type: "list", items: uiOptionDefinition(), required: true },
    { name: "default", type: "list", items: { name: "option", type: "string" } }
  ];
  const custom = [
    ...uiOptionFields({ name: "allow_custom", type: "boolean", default: false }),
    ...uiOptionFields({ name: "custom_placeholder", type: "string" })
  ];
  return {
    name: "field", type: "object", shapeType: "ui.Field", properties: common,
    discriminator: {
      name: "type",
      variants: [
        { value: "select", properties: [...optionFields, { name: "multiple", type: "boolean", default: false }, { name: "placeholder", type: "string" }] },
        { value: "radio", properties: [...optionFields, ...custom] },
        { value: "checkbox", properties: [...optionFields, ...custom] },
        { value: "input", properties: [{ name: "default", type: "string" }, { name: "placeholder", type: "string" }, { name: "multiline", type: "boolean", default: false }] }
      ]
    }
  };
}

function uiActionDefinition(): FieldDefinition {
  return {
    name: "action", type: "object", shapeType: "ui.Action",
    properties: [
      { name: "id", type: "string", required: true },
      { name: "label", type: "string", required: true },
      { name: "description", type: "string" },
      { name: "primary", type: "boolean", default: false },
      { name: "requires", type: "list", items: { name: "field", type: "string" }, description: "Field IDs this action must have answered, even when the field itself is optional." }
    ]
  };
}

function uiOptionDefinition(): FieldDefinition {
  return {
    name: "option", type: "string", accepts: ["object"], shapeType: "ui.Option",
    properties: [
      { name: "value", type: "string", required: true },
      { name: "label", type: "string", required: true },
      { name: "description", type: "string" }
    ]
  };
}

export function uiOutputFields(action: string): CallableDefinition["input"] {
  // Every interaction result carries the `kind`/`type` discriminators and the
  // payload selected by the action, so those fields are required. Only the
  // custom-response and input-value fields stay optional because the runtime
  // omits them when the interaction produced no text.
  const fields: CallableDefinition["input"] = [
    { name: "kind", type: "enum", values: ["ui"], required: true },
    { name: "type", type: "enum", values: [action], required: true }
  ];
  if (["select", "radio", "checkbox"].includes(action)) fields.push({ name: "selected", type: "list", items: { name: "option", type: "string" }, required: true });
  if (action === "radio" || action === "checkbox") fields.push({ name: "custom", type: "string" });
  if (action === "input") fields.push({ name: "value", type: "string" });
  if (action === "confirm") fields.push({ name: "confirmed", type: "boolean", required: true });
  if (action === "alert") fields.push({ name: "status", type: "enum", values: ["acknowledged", "dismissed"], required: true });
  if (action === "form") fields.push({ name: "status", type: "enum", values: ["submitted", "cancelled"], required: true },
    { name: "action", type: "string", required: true, description: "ID of the pressed action button, or an empty string when the form was cancelled." },
    { name: "answers", type: "object", shapeType: "dict[str, UiFieldAnswer]", required: true,
      description: "Answers keyed by form field ID. Index with a field ID to access its answer.", properties: [
      { name: "type", type: "enum", values: ["select", "radio", "checkbox", "input"], required: true },
      { name: "selected", type: "list", items: { name: "option", type: "string" } }, { name: "custom", type: "string" }, { name: "value", type: "string" }
    ] });
  return fields;
}
