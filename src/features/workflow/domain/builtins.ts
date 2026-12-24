import { z } from "zod";
import { UI_OPTION_NAMES } from "../../../shared/contracts/uiForm.js";
import { uiSurfaceSchema } from "../../../shared/contracts/uiComposition.js";
import type { CallableDefinition, FieldDefinition } from "../../../shared/contracts/types.js";
import { builtinCliFields, CLI_BUILTIN_IDS } from "../../agents/domain/builtinCli.js";

const CONTEXTS = ["selection", "activeFile", "file", "symbol"] as const;

/** The display option every model-backed call accepts: the result always reaches the
 * caller, but it only reaches Output when the call asks for it. Output starts silent
 * so a run reads as the code it ran, not as a pile of tool results. */
function echoField(): FieldDefinition {
  return { name: "echo", type: "boolean", default: false, description: "Set true to show this call's result in Output. By default it stays out of Output; the caller still receives it." };
}

const METHODS: readonly CallableDefinition[] = [
  {
    id: "ask",
    title: "Ask",
    description: "Hold a read-only conversation about a string input with optional inline Dext references.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", required: true, description: "Question or analysis request. Use @workspace/path tokens for attached code references." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this Ask call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this Ask call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: { kind: "ask" },
    context: [...CONTEXTS],
    executor: { kind: "deterministic", handler: "askRespond" }
  },
  {
    id: "plan",
    title: "Plan",
    description: "Generate an implementation plan and optionally save it in Dext Plan storage.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", required: true, description: "Goal to plan for. Use @workspace/path tokens for attached code references." },
      { name: "save", type: "boolean", default: true, description: "Save the plan as a file and return its planPath. Set false to return the plan text only, with no file and no planPath." },
      { name: "location", type: "enum", values: ["global", "workspace"], description: "Where to save this plan: Dext's global storage or the project plan directory. Defaults to dext.storage.location and applies to this call only." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this Plan call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this Plan call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: { kind: "plan" },
    context: [...CONTEXTS],
    executor: { kind: "deterministic", handler: "askRespond" }
  },
  {
    id: "executePlan",
    title: "Execute Plan",
    description: "Queue one saved Plan for execution after the current Code turn succeeds. The result acknowledges the queue request. Follow the Plan turn for progress and completion.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "planPath", type: "string", required: true, description: "Saved Plan path returned by plan(), or its Dext Plan reference." },
      { name: "planHash", type: "string", required: true, description: "SHA-256 hash of the saved Plan bytes. Dext checks it again before starting the Plan turn." }
    ],
    output: { kind: "plan" },
    executor: { kind: "deterministic", handler: "queuePlanExecution" }
  },
  {
    id: "agent",
    title: "Agent",
    description: "Run a continuous task from a string input with optional inline Dext references. By default, the selected Agent may modify a trusted workspace.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", required: true, description: "Task request. Use @workspace/path tokens for attached code references." },
      { name: "apply", type: "boolean", default: true, description: "Allow trusted workspace changes. Set false to require a preview-only patch." },
      { name: "patch", type: "boolean", default: true, description: "Include a patch in the result. Set false to report conclusions as text without producing a patch." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this Agent call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this Agent call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: {
      kind: "agent",
      description: "Continuous Agent task result. Preview-only edits include an applicable patch."
    },
    context: [...CONTEXTS],
    executor: { kind: "deterministic", handler: "agentRespond" }
  },
  {
    id: "template",
    title: "Render Template",
    description: "Render text from a Dext template. The template declares the fields and the model only supplies their values, so the structure, section order and list markers always come from the template; the rendered output is validated as markdown, text, json, toml or yaml. Use it whenever an API emits a document — notes, reports, changelog entries, scaffolds — instead of concatenating text around an ask result. It returns text only and writes nothing: import Node's fs and write it yourself.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", required: true, description: "What the rendered text should say. Use @workspace/path tokens for attached code references." },
      { name: "source", type: "string", required: true, description: "Workspace-relative path of the template: YAML front matter declaring dext-template fields and the required format, then a body using {{field}} placeholders." },
      { name: "values", type: "object", default: {}, description: "Field values Dext supplies itself. Those fields are excluded from the model contract and always win over the model's output." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this template call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this template call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: {
      kind: "template",
      description: "Text rendered by Dext from the template. It is not written anywhere: decide the destination and write it with Node's fs yourself."
    },
    context: [...CONTEXTS],
    executor: { kind: "deterministic", handler: "templateRender" }
  },
  {
    id: "apply",
    title: "Apply Patch",
    description: "Apply the patch carried by an AgentResult. A valid AgentResult without a patch is allowed and returns unchanged; malformed patch payloads still throw.",
    kind: "command",
    version: "1.0.0",
    input: [{ name: "result", type: "result", required: true, description: "A Dext result containing an applicable patch, usually an AgentResult. An AgentResult may legitimately contain no patch." }],
    output: { kind: "apply" },
    executor: { kind: "deterministic", handler: "applyPatch" }
  },
  {
    id: "terminal",
    title: "Run Terminal Command",
    description: "Run a command in a trusted local workspace and return captured output. The command runs without a confirmation prompt, so a workflow decides what is safe to run.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "command", type: "string", required: true, description: "Command passed to the platform default shell." },
      { name: "cwd", type: "string", default: ".", description: "Workspace-contained working directory." },
      { name: "env", type: "object", default: {}, description: "Optional string environment variables available to the command." },
      { name: "timeout_ms", type: "number", default: 120000, description: "Timeout in milliseconds, up to 600000." }
    ],
    output: { kind: "terminal" },
    executor: { kind: "deterministic", handler: "terminalRun" }
  },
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
    description: "Append an ordered, read-only tree of display components to this turn's Output. The call completes after Dext records it.",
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
  {
    id: "skill",
    title: "Run Skill",
    description: "Load and execute a standard SKILL.md from the configured project skill directories. Skill calls are read-only by default.",
    kind: "skill",
    version: "1.0.0",
    input: [
      { name: "skill", type: "string", required: true, description: "Discovered skill identifier." },
      { name: "input", type: "string", required: true, description: "Direct task input for the skill." },
      { name: "apply", type: "boolean", default: false, description: "Allow this skill to modify a trusted workspace and run commands. Defaults to false: skill calls are read-only." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: { kind: "skill" },
    executor: { kind: "deterministic", handler: "runSkill" }
  }
];

export const BUILTIN_METHODS: readonly CallableDefinition[] = METHODS.map((method) =>
  CLI_BUILTIN_IDS.has(method.id) ? { ...method, input: [...method.input, ...builtinCliFields()] } : method
);

function uiSurfaceFields(): FieldDefinition[] {
  return Object.entries(uiSurfaceSchema.shape).map(([name, property]): FieldDefinition => {
    const required = !(property instanceof z.ZodOptional);
    const schema = required ? property : property.unwrap();
    if (schema instanceof z.ZodEnum) return { name, required, type: "enum", values: schema.options.map(String) };
    if (schema instanceof z.ZodString) return { name, required, type: "string" };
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
