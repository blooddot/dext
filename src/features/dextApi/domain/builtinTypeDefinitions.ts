import { operationResults, operationItems } from "../../../shared/contracts/operationResults.js";
import { resourceCaller, resourceIssue, resourceItem } from "../../../shared/contracts/resourceResults.js";
/**
 * Public result shapes exposed by the Dext workflow language.  This is kept
 * independent of the runtime TypeScript interfaces so editor features can
 * describe the language contract without exposing host-only fields.
 */
import { z } from "zod";
import { UI_COMPONENTS } from "../../../shared/ui/api/uiComponents.js";
import { uiActionMenu, menuItem, uiButton, uiControls } from "../../../shared/ui/contracts/uiComposition.js";
import { UI_OPTION_NAMES, uiRuleSchema, uiOptionSchema } from "../../../shared/ui/contracts/uiForm.js";
import { modelOptionTypes } from "../../agents/domain/builtinCli.js";
import { BUILTIN_METHODS } from "./builtins.js";
import { formatFieldType } from "./methodSignature.js";
import {
  cardMotion, groupMotion, stepItem, dataList, dataFilter, dataSort, filterOption, templateSchema, tableColumn, tablePage, uiDisplayReferences, uiDisplaySchemas, UI_VIEW_NODE_TYPES, UI_VIEW_LAYOUT_CHILD_TYPES, UI_VIEW_LINE_CHILD_TYPES,
  UI_VIEW_GAPS, UI_VIEW_LAYOUT_DEFAULTS, UI_VIEW_MAX_DEPTH,
  UI_VIEW_MAX_NODES, UI_VIEW_MAX_BYTES
} from "../../../shared/ui/contracts/uiView.js";
export interface BuiltinTypeField {
  name: string;
  type: string;
  optional?: boolean;
  description?: string;
}

export interface BuiltinTypeDefinition {
  name: string;
  description: string;
  fields: readonly BuiltinTypeField[];
  alias?: string;
}

/** These names are reserved for future consumers and never form part of ui.Node. */
export const RESERVED_UI_TYPE_DEFINITIONS = [
  "Breadcrumb", "Avatar", "Kbd"
].map((name) => ({ name, status: "reserved" as const }));

const literals = (values: readonly (string | number)[]): string => values.map((value) => JSON.stringify(value)).join(" | ");
type DisplayNodeName = typeof UI_VIEW_NODE_TYPES[number];
const uiNodeAlias = (types: readonly DisplayNodeName[]): string => types.map((type) => `ui.${type}`).join(" | ");
const { spacing, layoutChildren, traceChildren, lineChildren, drawing, tab } = uiDisplayReferences;
const references = new Map<z.core.$ZodType, string>([
  ...Object.entries(operationItems).map(([name, schema]): [z.core.$ZodType, string] => [schema, name]),
  [resourceItem, "ResourceItem"], [resourceIssue, "ResourceIssue"], [resourceCaller, "ResourceCaller"],
  [spacing, "ui.Gap"], [layoutChildren, "list[ui.LayoutChild]"], [traceChildren, "list[ui.TraceLine]"],
  [dataFilter, "ui.DataFilter"], [dataSort, "ui.DataSort"], [filterOption, "ui.FilterOption"], [templateSchema, "ui.ItemTemplate"],
  [groupMotion, "ui.GroupMotion"], [cardMotion, "ui.CardMotion"], [stepItem, "ui.StepItem"], [tableColumn, "ui.TableColumn"], [tablePage, "ui.TablePage"], [menuItem, "ui.MenuItem"],
  [lineChildren, "list[ui.TraceLineChild]"], [drawing, "ui.CanvasShape"], [tab, "ui.Tab"], [uiRuleSchema, "ui.Rule"], [uiOptionSchema, "ui.Option"]
]);

/** Stop at named recursive edges. Unknown schema kinds must fail generation, never widen to any. */
function schemaPropertyType(schema: z.core.$ZodType): string {
  const reference = references.get(schema);
  if (reference) return reference;
  if (schema instanceof z.ZodOptional) return schemaPropertyType(schema.unwrap());
  if (schema instanceof z.ZodLiteral) return JSON.stringify(schema.value);
  if (schema instanceof z.ZodString) return "string";
  if (schema instanceof z.ZodNumber) return "number";
  if (schema instanceof z.ZodBoolean) return "boolean";
  if (schema instanceof z.ZodEnum) return literals(schema.options);
  if (schema instanceof z.ZodRecord) return "dict[string, " + schemaPropertyType(schema.valueType) + "]";
  if (schema instanceof z.ZodArray) return `list[${schemaPropertyType(schema.element)}]`;
  if (schema instanceof z.ZodUnion) return schema.options.map(schemaPropertyType).join(" | ");
  throw new Error(`Unsupported built-in schema: ${schema.constructor.name}`);
}

const fieldHelp: Record<string, string> = {
  "Pagination.total": "Total item count for on-demand pages. Requires ui.open, onEvent, id and value. Omit for local paging.",
  "DataList.itemTemplate": "One display template per record. Use ui.field(name) for a scalar property.",
  "DataList.rowKey": "Unique string or numeric field required for object rows.",
  "Table.selectedRowKeys": "Selected rowKey values. Supply keys to restore selection, or [] to clear it. On-demand selection persists across pages.",
  "TablePage.total": "Matching record count. In ui.open, provide id and onEvent to receive queryChange. Send the current page with updateComponent.",
  "TablePage.value": "Current page (from 1). Required with total. Set value and dataSource together.",
  "DataList.dataSource": "Strings or records. Replace the array with view.updateComponent(id, { dataSource }).",
  "DataList.searchFields": "Search these named fields, including collapsed content.",
  "DataList.sortOptions": "Fields offered in the sort menu.",
  "Table.filters": "Match all active filters against keyed dataSource records.",
  "Table.searchFields": "Search these dataSource fields or omit to search displayed columns.",
  "Editor.mode": 'Use "text" for prose or "code" for source files.',
  "Editor.language": 'Syntax highlighting in code mode. Defaults to "plaintext". Ignored in text mode.',
  "Editor.lineNumbers": "Shown by default in code mode and hidden in text mode.",
  "Editor.wordWrap": "Enabled by default in text mode and disabled in code mode.",
  "Stack.gap": `Defaults to "${UI_VIEW_LAYOUT_DEFAULTS.Stack.gap}".`,
  "Inline.gap": `Defaults to "${UI_VIEW_LAYOUT_DEFAULTS.Inline.gap}".`,
  "Inline.wrap": `Defaults to ${UI_VIEW_LAYOUT_DEFAULTS.Inline.wrap}.`,
  "Flex.gap": "Theme gap or 0–128 pixels.",
  "Section.title": "A non-empty visible heading.",
  "Section.description": "Plain text below the heading. Omitted by default.",
  "Steps.orientation": "Auto uses available width, label lengths and stage count. Force horizontal or vertical if needed.",
  "Steps.statusLabel": "Optional caption next to task, for example a localized status.",
  "Steps.items": "The first running stage is current. If none is running, the first paused, waiting, blocked or failed stage is current.",
  "Empty.text": "A non-empty visible message.",
  "Trace.ordered": "Defaults to false.",
  "Trace.children": "Only TraceLine nodes are allowed directly inside a Trace.",
  "TraceLine.status": "Omitted by default.",
  "TraceLine.tone": 'Defaults to "normal".',
  "TraceDescription.tone": 'Defaults to "normal".',
  "Text.tone": 'Defaults to "normal".',
  "GroupMotion.enter": "Entry preset applied to visible direct children.",
  "GroupMotion.order": "Stagger by default. Sequence runs one child at a time. Parallel starts all together.",
  "GroupMotion.from": "Origin of stagger or sequence. Defaults to first.",
  "CardMotion.shared": "Match this card across panels within one shared Tabs group.",
  "CardMotion.enter": "Fade in and rise slightly on entry.",
  "CardMotion.update": "Briefly highlight the card when a child component changes.",
  "Text.motion": "Use shimmer for ongoing work. Set none when the task stops.",
  "Badge.motion": "Pulse only while status is in_progress.",
  "Badge.status": "Task status. Omitted by default.",
  "Badge.tone": "When omitted, the task status keeps its original appearance.",
  "Spinner.label": "A non-empty visible name.",
  "Alert.tone": 'Defaults to "info".'
};

function schemaFields(schema: z.ZodObject, component: string): BuiltinTypeField[] {
  return Object.entries<z.core.$ZodType>(schema.shape).map(([name, prop]) => {
    const type = schemaPropertyType(prop);
    const description = fieldHelp[`${component}.${name}`] ??
      (type === "list[ui.LayoutChild]" ? "Display children in declaration order. An empty array is allowed." : undefined);
    return { name, type, ...(prop instanceof z.ZodOptional && { optional: true }), ...(description && { description }) };
  });
}

export const uiComponentTypes = [...uiDisplaySchemas, ...uiControls, uiButton].map(schema => {
  const name = schema.shape.type.value;
  return { name: `ui.${name}`, description: UI_COMPONENTS[name], fields: schemaFields(schema, name) };
});
const drawingHelp = {
  rect: "Filled rectangle.", circle: "Filled circle centered on x and y.",
  line: "Straight line segment.", text: "Text starting at the given baseline."
};
const drawingTypes = drawing.options.map(schema => {
  const shape = schema.shape.type.value;
  return { name: `ui.Canvas${shape[0]!.toUpperCase()}${shape.slice(1)}`, description: drawingHelp[shape], fields: schemaFields(schema, shape) };
});
const customFields: BuiltinTypeField[] = ["allow_custom", "custom_placeholder"].flatMap(legacy => {
  const name = UI_OPTION_NAMES.get(legacy)!;
  const type = legacy === "allow_custom" ? "boolean" : "string";
  return [
    { name, type, optional: true, description: "Available only for radio and checkbox." },
    { name: legacy, type, optional: true, description: `@deprecated Use ${name}.` }
  ];
});
const staticTypes: readonly BuiltinTypeDefinition[] = [
  ...uiComponentTypes,
  { name: "ResourceItem", description: "A managed resource. Paths are relative to the resource type directory.", fields: schemaFields(resourceItem, "ResourceItem") },
  { name: "ResourceIssue", description: "A Structure finding with a one-based line number.", fields: schemaFields(resourceIssue, "ResourceIssue") },
  { name: "ResourceCaller", description: "A static caller in the selected API scope.", fields: schemaFields(resourceCaller, "ResourceCaller") },
  ...Object.entries(operationItems).map(([name, schema]) => ({
    name, description: "One " + name + " record.", fields: schemaFields(schema, name)
  })),
  ...Object.entries(operationResults).map(([kind, schema]) => ({
    name: kind[0]!.toUpperCase() + kind.slice(1) + "Result",
    description: BUILTIN_METHODS.find(method => method.output.kind === kind)!.description,
    fields: schemaFields(schema, kind)
  })),
  { name: "ui.Surface", description: "A dialog or inline form.", fields: BUILTIN_METHODS.find(method => method.id === "ui.show")!.input.map(field => ({
    name: field.name, type: formatFieldType(field), ...(!field.required && { optional: true }),
    ...(field.description && { description: field.description })
  })) },
  { name: "ui.CanvasShape", description: "Declarative shape in canvas coordinates.", fields: [],
    alias: drawingTypes.map(shape => shape.name).join(" | ") },
  ...drawingTypes,
  { name: "AskResult", description: "Text returned by Ask.", fields: [
    { name: "kind", type: '"ask"' }, { name: "text", type: "string" }
  ] },
  { name: "PlanResult", description: "Text returned by Plan and its optional saved-plan path; planPath is an absolute path under global storage and a plan-directory relative path under workspace storage.", fields: [
    { name: "kind", type: '"plan"' }, { name: "text", type: "string" }, { name: "planPath", type: "string", optional: true },
    { name: "executePlan", type: "boolean", optional: true }, { name: "planOutcome", type: "object", optional: true }
  ] },
  { name: "SkillResult", description: "Text returned after executing a skill.", fields: [
    { name: "kind", type: '"skill"' }, { name: "text", type: "string" }
  ] },
  { name: "AgentResult", description: "Result of a continuous Agent task; preview-only edits may include a patch, while patch=false returns text only.", fields: [
    { name: "kind", type: '"agent"' }, { name: "text", type: "string" }, { name: "summary", type: "string", optional: true },
    { name: "patch", type: "PatchResult", optional: true }, { name: "files", type: "CodeRef[]", optional: true }
  ] },
  { name: "TemplateResult", description: "Text rendered by Dext from a template; the model supplied only the field values. Nothing is written, so the caller saves it with fs.writeFile.", fields: [
    { name: "kind", type: '"template"' }, { name: "text", type: "string" }
  ] },
  { name: "ApplyResult", description: "Outcome of applying a patch.", fields: [
    { name: "kind", type: '"apply"' }, { name: "status", type: '"applied" | "unchanged" | "conflict"' }, { name: "summary", type: "string" }, { name: "files", type: "CodeRef[]" }
  ] },
  { name: "TerminalResult", description: "Captured execution of a terminal command.", fields: [
    { name: "kind", type: '"terminal"' }, { name: "status", type: '"succeeded" | "failed" | "timed_out"' }, { name: "command", type: "string" }, { name: "cwd", type: "string" },
    { name: "exit_code", type: "number" }, { name: "stdout", type: "string" }, { name: "stderr", type: "string" }, { name: "duration_ms", type: "number" }
  ] },
  { name: "UiResult", description: "Result returned by a Dext UI interaction.", fields: [
    { name: "kind", type: '"ui"' }, { name: "type", type: '"select" | "radio" | "checkbox" | "confirm" | "input" | "form" | "alert"' },
    { name: "selected", type: "string[]" }, { name: "custom", type: "string", optional: true }, { name: "confirmed", type: "boolean" }, { name: "value", type: "string", optional: true },
    { name: "action", type: "string", optional: true, description: "Form only: the pressed action button's ID." }
  ] },
  { name: "CodeRef", description: "Reference to a code location and its captured content.", fields: [
    { name: "kind", type: '"codeRef"' }, { name: "uri", type: "string" }, { name: "range", type: "Range", optional: true }, { name: "symbol", type: "string", optional: true },
    { name: "documentVersion", type: "number" }, { name: "contentHash", type: "string" }, { name: "content", type: "string" }
  ] },
  { name: "PatchChange", description: "One document change in a patch.", fields: [
    { name: "uri", type: "string" }, { name: "before", type: "string" }, { name: "after", type: "string" }, { name: "range", type: "Range", optional: true },
    { name: "documentVersion", type: "number", optional: true }, { name: "contentHash", type: "string", optional: true }
  ] },
  { name: "Range", description: "A range in a text document.", fields: [
    { name: "start", type: "Position" }, { name: "end", type: "Position" }
  ] },
  { name: "Position", description: "A zero-based position in a text document.", fields: [
    { name: "line", type: "number" }, { name: "character", type: "number" }
  ] },
  { name: "ui.ActionMenu", description: "Grouped actions for ui.Menu in ui.open.", fields: schemaFields(uiActionMenu, "ActionMenu") },
  { name: "ui.GroupMotion", description: "Entry choreography for Stack and Grid.", fields: schemaFields(groupMotion, "GroupMotion") },
  { name: "ui.CardMotion", description: "Optional live card transitions. History stays static.", fields: schemaFields(cardMotion, "CardMotion") },
  { name: "ui.StepItem", description: "One stage. Omit status when progress is unknown.", fields: schemaFields(stepItem, "StepItem") },
  { name: "ui.MenuItem", description: "Unique menu action with optional group and submenu.", fields: schemaFields(menuItem, "MenuItem") },
  { name: "ui.DataList", description: "ui.List with strings or keyed records. For records supply rowKey and itemTemplate.", fields: schemaFields(dataList, "DataList") },
  { name: "ui.FilterOption", description: "A labelled scalar value.", fields: schemaFields(filterOption, "FilterOption") },
  { name: "ui.DataFilter", description: "Local filter. Multiple fields must all match.", fields: schemaFields(dataFilter, "DataFilter") },
  { name: "ui.DataSort", description: "A sortable field in a list.", fields: schemaFields(dataSort, "DataSort") },
  { name: "ui.TableColumn", description: "Keyed data column.", fields: schemaFields(tableColumn, "TableColumn") },
  { name: "ui.TablePage", description: "Rows per page, from 1 to 500.", fields: schemaFields(tablePage, "TablePage") },
  { name: "ui.Rule", description: "A text length, option count or required rule with a custom error.", fields: schemaFields(uiRuleSchema, "Rule") },
  { name: "ui.Option", description: "A labelled option accepted by a selection field.", fields: schemaFields(uiOptionSchema, "Option") },
  { name: "ui.Action", description: "A submit button. The pressed button's ID is returned as the result's `action`.", fields: [
    { name: "id", type: "string" }, { name: "label", type: "string" }, { name: "description", type: "string", optional: true },
    { name: "primary", type: "boolean", optional: true, description: "Highlighted button and the one Enter submits. Defaults to the first action." },
    { name: "requires", type: "list[string]", optional: true, description: "Field IDs this action must have answered, even when the field itself is optional." }
  ] },
  { name: "ui.Node", description: `A read-only display node accepted by ui.render. A tree accepts up to ${UI_VIEW_MAX_DEPTH} levels, ${UI_VIEW_MAX_NODES} nodes and ${UI_VIEW_MAX_BYTES} UTF-8 bytes. Validation reports the location of an invalid node, such as nodes[0].children[1].`,
    fields: [], alias: uiNodeAlias(UI_VIEW_NODE_TYPES) + " | ui.DataList" },
  { name: "ui.LayoutChild", description: "A display node allowed inside a layout container.",
    fields: [], alias: uiNodeAlias(UI_VIEW_LAYOUT_CHILD_TYPES) + " | ui.DataList" },
  { name: "ui.Gap", description: "Spacing between layout children.", fields: [], alias: literals(UI_VIEW_GAPS) },
  { name: "ui.TraceLineChild", description: "A read-only node that can appear inside a trace line.",
    fields: [], alias: uiNodeAlias(UI_VIEW_LINE_CHILD_TYPES) },
  { name: "ui.Field", description: "Base form field. The `type` discriminator selects a concrete field variant.", fields: [
    { name: "id", type: "string" }, { name: "type", type: '"select" | "radio" | "checkbox" | "input"' }, { name: "label", type: "string" },
    { name: "description", type: "string", optional: true }, { name: "required", type: "boolean", optional: true },
    { name: "options", type: "list[string | ui.Option]", optional: true, description: "Required for select, radio, and checkbox." },
    { name: "default", type: "string | list[string]", optional: true, description: "A string for input, otherwise selected option values." },
    { name: "multiple", type: "boolean", optional: true, description: "Available only for select." },
    ...customFields,
    { name: "placeholder", type: "string", optional: true }, { name: "multiline", type: "boolean", optional: true, description: "Available only for input." }
  ] },
  { name: "ui.SelectField", description: "Selectable form field.", fields: [
    { name: "options", type: "list[string | ui.Option]" }, { name: "default", type: "list[string]", optional: true }, { name: "multiple", type: "boolean", optional: true }, { name: "placeholder", type: "string", optional: true }
  ] },
  { name: "ui.RadioField", description: "Single-choice field with an optional custom response.", fields: [
    { name: "options", type: "list[string | ui.Option]" }, { name: "default", type: "list[string]", optional: true }, ...customFields
  ] },
  { name: "ui.CheckboxField", description: "Multiple-choice field with an optional custom response.", fields: [
    { name: "options", type: "list[string | ui.Option]" }, { name: "default", type: "list[string]", optional: true }, ...customFields
  ] },
  { name: "ui.InputField", description: "Free-text form field.", fields: [
    { name: "default", type: "string", optional: true }, { name: "placeholder", type: "string", optional: true }, { name: "multiline", type: "boolean", optional: true }
  ] },
  ...modelOptionTypes().map(({ name, properties }) => ({
    name,
    description: "Per-call model selection options.",
    fields: properties.map(field => ({
      name: field.name, type: formatFieldType(field), ...(!field.required ? { optional: true } : {}),
      ...(field.description ? { description: field.description } : {})
    }))
  }))
];

const declaredOutputTypes: readonly BuiltinTypeDefinition[] = BUILTIN_METHODS
  .filter((method) => method.output.resultType && method.output.fields)
  .map((method) => ({
    name: method.output.resultType!,
    description: method.output.description ?? `Result returned by ${method.id}.`,
    fields: method.output.fields!.map((field) => ({
      name: field.name,
      type: formatFieldType(field),
      ...(field.required ? {} : { optional: true }),
      ...(field.description ? { description: field.description } : {})
    }))
  }));

const answerFields = BUILTIN_METHODS.find((method) => method.id === "ui.form")!
  .output.fields!.find((field) => field.name === "answers")!.properties!;

const types: readonly BuiltinTypeDefinition[] = [...staticTypes, ...declaredOutputTypes, {
  name: "UiFieldAnswer",
  description: "Answer for one form field. Selection fields expose selected; input fields expose value. Radio and checkbox fields may also expose custom.",
  fields: answerFields.map((field) => ({
    name: field.name, type: formatFieldType(field), ...(field.required ? {} : { optional: true })
  }))
}];

const byName = new Map(types.map((definition) => [definition.name, definition]));

export function builtinTypeDefinition(name: string): BuiltinTypeDefinition | undefined {
  return byName.get(name);
}

