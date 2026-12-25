import { parse, type Expression, type ObjectExpression, type SpreadElement } from "acorn";
import { composeUiForm, type UiBody, type UiSurface } from "../../../shared/ui/contracts/uiComposition.js";
import { uiViewResultSchema, type UiNode, type UiTab } from "../../../shared/ui/contracts/uiView.js";
import { ui, UI_COMPONENTS } from "../../../shared/ui/api/uiComponents.js";

export type GalleryName = keyof typeof UI_COMPONENTS;
type ExampleNode = UiBody | UiNode | UiTab | UiSurface;

const badges = () => ["Design", "Build", "Review"].map((text, i) => ui.Badge({ text, tone: i === 1 ? "info" : "muted" }));
const tasks = () => ["Check inputs", "Build extension", "Run tests", "Review changes", "Publish"].map(text => ui.Text({ text }));
const field = { name: "project", label: "Project", required: true, disabled: false };
const options = ["Alpha", "Beta", "Gamma"];
const notes = () => [ui.Text({ text: "Two files changed in this build." })];
const footer = () => [ui.Button({ action: "cancel", label: "Cancel" }), ui.Button({ action: "save", label: "Save", variant: "primary" })];
const line = () => ui.TraceLine({ status: "completed", children: [
  ui.TraceIcon({ icon: "check" }), ui.TraceTitle({ text: "Type check" }), ui.TraceDescription({ text: "Passed in 2s" })
] });
const tab = () => ui.Tab({ title: "Summary", value: "summary", children: notes() });
const checksTab = () => ui.Tab({ title: "Checks", value: "checks", children: [ui.Flex({ gap: 6, wrap: true, children: badges() })] });
const textInput = () => ui.Input({ ...field, placeholder: "Project name", defaultValue: "Desktop" });

/** The mapped type makes an omitted or mismatched builder a compilation error. */
const examples = {
  Stack: ui.Stack({ gap: "md", children: badges() }),
  Inline: ui.Inline({ gap: "sm", wrap: true, children: badges() }),
  Flex: ui.Flex({ direction: "row", gap: 12, align: "center", justify: "space-between", wrap: true, children: badges() }),
  FlexItem: ui.FlexItem({ grow: 1, shrink: 1, basis: "60%", children: [ui.Box({ padding: "sm", border: true, children: notes() })] }),
  Grid: ui.Grid({ columns: 2, gap: "sm", children: ["Windows", "Linux", "macOS", "Web"].map(title =>
    ui.Card({ title, children: [ui.Badge({ text: "Ready", status: "completed" })] })) }),
  Box: ui.Box({ padding: "md", gap: "sm", border: true, children: badges() }),
  Card: ui.Card({ title: "Build 142", description: "Desktop · main", children: [ui.Progress({ label: "Checks", value: 72 })] }),
  Section: ui.Section({ title: "Deployments", description: "Last 24 hours", children: badges() }),
  ScrollArea: ui.ScrollArea({ label: "Steps", maxHeight: 80, children: tasks() }),
  Separator: ui.Separator(),
  Toolbar: ui.Toolbar({ label: "Report actions", children: [
    ui.Button({ action: "refresh", label: "Refresh", icon: "refresh" }),
    ui.Button({ action: "save", label: "Save", icon: "save", variant: "primary" })
  ] }),
  Tabs: ui.Tabs({ id: "details", label: "Details", defaultValue: "summary", children: [
    tab(), checksTab()
  ] }),
  Tab: tab(),
  Disclosure: ui.Disclosure({ title: "Changes", meta: "2 files", open: true, children: notes() }),
  Menu: ui.Menu({ id: "tools", label: "Actions", items: [
    { action: "save", label: "Save", icon: "save" }, { action: "preview", label: "Preview", checked: true, description: "Show result" }
  ] }),
  Pagination: ui.Pagination({ id: "pages", label: "Steps", pageSize: 2, children: tasks() }),
  Popover: ui.Popover({ label: "Show details", children: notes() }),
  Drawer: ui.Drawer({ label: "Open report", children: tasks() }),
  Button: ui.Button({ id: "build", action: "build", label: "Run build", icon: "play", variant: "primary", iconOnly: false, loading: false, disabled: false }),
  Input: textInput(),
  Textarea: ui.Textarea({ ...field, label: "Notes", placeholder: "Add a note", defaultValue: "Review release notes" }),
  SearchInput: ui.SearchInput({ ...field, label: "Search projects", required: false, placeholder: "Filter by name" }),
  NumberInput: ui.NumberInput({ ...field, label: "Workers", min: 1, max: 16, step: 1, defaultValue: 4 }),
  PasswordInput: ui.PasswordInput({ ...field, name: "token", label: "Access token", placeholder: "Use a dummy value" }),
  Switch: ui.Switch({ ...field, label: "Enable cache", defaultValue: true }),
  Slider: ui.Slider({ ...field, label: "Quality", min: 0, max: 100, step: 5, defaultValue: 65 }),
  Select: ui.Select({ ...field, options, searchable: true, defaultValue: "Alpha" }),
  MultiSelect: ui.MultiSelect({ ...field, options, searchable: true, defaultValue: ["Alpha", "Beta"] }),
  RadioGroup: ui.RadioGroup({ ...field, options, defaultValue: "Beta" }),
  CheckboxGroup: ui.CheckboxGroup({ ...field, options, defaultValue: ["Alpha"] }),
  Form: ui.Form({ title: "Project settings", children: [textInput()], footer: footer() }),
  Dialog: ui.Dialog({ title: "Create project", description: "Choose a name for this project.", children: [textInput()], footer: footer() }),
  Text: ui.Text({ text: "Ready to deploy", tone: "info" }),
  Markdown: ui.Markdown({ source: "**Build complete**\n\n- Checks passed\n- Ready to review" }),
  Code: ui.Code({ text: "npm run build" }),
  CodeBlock: ui.CodeBlock({ code: "const targets = ['desktop', 'web'];\nconsole.log(targets);" }),
  KeyValue: ui.KeyValue({ label: "Branch", value: "main" }),
  List: ui.List({
    rowKey: "id", searchable: true, searchFields: ["title", "content"], pagination: { pageSize: 2 },
    filters: [{ field: "passed", label: "Status", options: [{ label: "Passed", value: true }, { label: "Failed", value: false }] }],
    dataSource: [
      { id: 1, title: "Build", content: "**Passed** on all platforms.", passed: true },
      { id: 2, title: "Tests", content: "One **timeout**.", passed: false },
      { id: 3, title: "Lint", content: "No warnings.", passed: true }
    ],
    itemTemplate: ui.Disclosure({ title: ui.field("title"), children: [ui.Markdown({ source: ui.field("content") })] })
  }),
  Table: ui.Table({ id: "builds", label: "Build durations", searchable: true, rowKey: "id", selectable: true,
    columns: [{ key: "target", title: "Platform" }, { key: "seconds", title: "Seconds", sortable: true }],
    dataSource: [{ id: "win", target: "Windows", seconds: 48 }, { id: "mac", target: "macOS", seconds: 31 },
      { id: "linux", target: "Linux", seconds: 24 }] }),
  Tree: ui.Tree({ id: "tree", title: "Pipeline", open: true, selectable: true, children: tasks() }),
  Badge: ui.Badge({ text: "Passed", status: "completed", tone: "info" }),
  Progress: ui.Progress({ label: "Build progress", value: 64, max: 100 }),
  Spinner: ui.Spinner({ label: "Checking dependencies" }),
  Loading: ui.Loading({ label: "Loading conversations…" }),
  Alert: ui.Alert({ text: "Two checks need attention.", tone: "warning" }),
  Empty: ui.Empty({ text: "No matching projects" }),
  Tooltip: ui.Tooltip({ label: "Build time", text: "Excludes time in the queue" }),
  Toast: ui.Toast({ text: "Saved successfully", tone: "info" }),
  Skeleton: ui.Skeleton({ label: "Loading report", lines: 3 }),
  Image: ui.Image({ alt: "Report cover", src: "assets/cover.png", preview: true }),
  Video: ui.Video({ label: "Walkthrough", src: "assets/demo.mp4" }),
  Canvas: ui.Canvas({ label: "Build milestones", width: 280, height: 104, shapes: [
    { type: "rect", x: 0, y: 0, width: 280, height: 104, color: "#152440" },
    { type: "line", x: 44, y: 48, x2: 236, y2: 48, color: "#5B7BA8", width: 4 },
    ...[44, 140, 236].map((x, i) => ({ type: "circle" as const, x, y: 48, radius: 14, color: i === 2 ? "#76A8FF" : "#49CCAA" }))
  ] }),
  Editor: ui.Editor({ mode: "code", name: "source", label: "Configuration", language: "json", defaultValue: '{ "cache": true }',
    tabSize: 2, height: 140 }),
  Diff: ui.Diff({ label: "config.ts", mode: "inline", patch: "@@ -1 +1 @@\n-const workers = 2;\n+const workers = 4;" }),
  FileTree: ui.FileTree({ id: "files", label: "Source files", paths: ["src/main.ts", "src/view.ts", "README.md"], selectable: true }),
  TerminalOutput: ui.TerminalOutput({ label: "Build log", text: "$ npm test\n✓ 12 tests passed" }),
  Trace: ui.Trace({ ordered: false, children: [line(), ui.TraceLine({ children: [ui.TraceTitle({ text: "Build" })] })] }),
  TraceLine: line(),
  TraceIcon: ui.TraceIcon({ icon: "terminal" }),
  TraceTitle: ui.TraceTitle({ text: "Build package" }),
  TraceDescription: ui.TraceDescription({ text: "3 files generated", tone: "muted" })
} satisfies { [K in GalleryName]: K extends "Dialog" | "Form" ? UiSurface : Extract<ExampleNode, { type: K }> };

export const categories = {
  Layout: ["Stack", "Inline", "Flex", "FlexItem", "Grid", "Box", "Card", "Section", "ScrollArea", "Separator"],
  Navigation: ["Toolbar", "Tabs", "Tab", "Disclosure", "Menu", "Pagination", "Popover", "Drawer"],
  Inputs: ["Button", "Input", "Textarea", "SearchInput", "NumberInput", "PasswordInput", "Switch", "Slider", "Select", "MultiSelect", "RadioGroup", "CheckboxGroup", "Form", "Dialog"],
  Content: ["Text", "Markdown", "Code", "CodeBlock", "KeyValue", "List", "Table", "Tree"],
  Feedback: ["Badge", "Progress", "Spinner", "Loading", "Alert", "Empty", "Tooltip", "Toast", "Skeleton"],
  Media: ["Image", "Video", "Canvas"],
  Developer: ["Editor", "Diff", "FileTree", "TerminalOutput"],
  Process: ["Trace", "TraceLine", "TraceIcon", "TraceTitle", "TraceDescription"]
} as const satisfies Record<string, readonly GalleryName[]>;

export function isGalleryName(value: unknown): value is GalleryName {
  return typeof value === "string" && Object.hasOwn(UI_COMPONENTS, value);
}

/** Only component edges use builder syntax. Objects in table data and Canvas shapes remain data. */
function expression(node: unknown, indent = ""): string {
  if (!node || typeof node !== "object" || !("type" in node) || !isGalleryName(node.type)) throw new Error("Unknown component");
  const nested = indent + "  ";
  const fields = Object.entries(node).filter(([key]) => key !== "type").map(([key, value]) => {
    if (!/^[A-Za-z_]\w*$/.test(key)) throw new Error("Invalid component property");
    const literal = key === "itemTemplate" ? expression(value, nested)
      : value && typeof value === "object" && "$field" in value ? "ui.field(" + JSON.stringify(value.$field) + ")"
      : (key === "children" || key === "footer") && Array.isArray(value)
      ? "[\n" + value.map(child => nested + "  " + expression(child, nested + "  ")).join(",\n") + "\n" + nested + "]"
      : JSON.stringify(value, null, 2).replaceAll("\n", "\n" + nested);
    return key + ": " + literal;
  });
  const props = fields.join(", ");
  const body = !fields.length ? "" : props.length < 72 && !props.includes("\n") ? "{ " + props + " }"
    : "{\n" + nested + fields.join(",\n" + nested) + "\n" + indent + "}";
  return "ui." + node.type + "(" + body + ")";
}

const OPEN_EVENTS = `{
  async onEvent(event, view) {
    await view.setStatus(event.type);
  }
}`;

function previewForm(root: unknown) {
  return { type: "Form", title: "Preview", children: [root], footer: [
    ui.Button({ action: "done", label: "Done", variant: "primary" })
  ] };
}

export function galleryExample(name: GalleryName): string {
  const component = examples[name];
  let root: unknown = component;
  if (name === "Tab") root = { type: "Tabs", label: "Details", children: [component, checksTab()] };
  if (name === "FlexItem") root = { type: "Flex", children: [component, ui.Badge({ text: "Ready" })] };
  if (name === "Separator") root = ui.Stack({ children: [ui.Text({ text: "Overview" }), ui.Separator(), ui.Text({ text: "Details" })] });
  if (["TraceTitle", "TraceIcon", "TraceDescription"].includes(name)) root = { type: "TraceLine", children: [root] };
  if (["TraceTitle", "TraceIcon", "TraceDescription", "TraceLine"].includes(name)) root = { type: "Trace", children: [root] };

  const surface = name === "Form" || name === "Dialog";
  const live = ["Button", "Toolbar", "Menu", "Table", "FileTree", "Tree", "Pagination", "Tabs", "Tab"].includes(name);
  const form = surface ? root : previewForm(root);
  const mode = live ? "open" : surface || composeUiForm(form).fields.length ? "show" : "render";
  const body = expression(mode === "render" ? root : form);
  const snippet = mode === "open"
    ? "await (await ui.open(" + body + ", " + OPEN_EVENTS + ")).closed;"
    : "await ui." + mode + "(" + body + ");";
  return 'import { ui } from "dext";\n\n' + snippet;
}

function uiMethod(node: Expression): string | undefined {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return;
  const { object, property, computed } = node.callee;
  if (!computed && object.type === "Identifier" && object.name === "ui" && property.type === "Identifier") return property.name;
}

function readProperties(node: ObjectExpression, depth: number): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const field of node.properties) {
    if (field.type !== "Property" || field.computed || field.kind !== "init") throw new Error("Use literal properties.");
    const key = field.key.type === "Identifier" ? field.key.name : field.key.type === "Literal" ? field.key.value : null;
    if (typeof key !== "string" || key === "__proto__" || Object.hasOwn(props, key)) throw new Error("Invalid or duplicate property.");
    props[key] = readValue(field.value, depth + 1);
  }
  return props;
}

/** Read the declarative subset used by examples without evaluating the script. */
function readValue(node: Expression | SpreadElement | null, depth = 0): unknown {
  if (depth > 24) throw new Error("Example is nested too deeply.");
  if (node?.type === "Literal" && (node.value === null || typeof node.value === "string"
    || typeof node.value === "boolean" || Number.isFinite(node.value))) return node.value;
  if (node?.type === "UnaryExpression" && node.operator === "-" && node.argument.type === "Literal"
    && typeof node.argument.value === "number" && Number.isFinite(node.argument.value)) return -node.argument.value;
  if (node?.type === "ArrayExpression") return node.elements.map(item => readValue(item, depth + 1));
  if (node?.type === "ObjectExpression") return readProperties(node, depth);
  if (node?.type === "CallExpression") {
    const type = uiMethod(node);
    if (type === "field" && node.arguments.length === 1 && node.arguments[0]?.type === "Literal" &&
        typeof node.arguments[0].value === "string") return ui.field(node.arguments[0].value);
    if (!isGalleryName(type)) throw new Error("Only ui component calls are supported in the preview.");
    if (type === "Separator" && !node.arguments.length) return { type };
    if (node.arguments.length !== 1 || node.arguments[0]?.type !== "ObjectExpression") throw new Error("Expected ui." + type + "({ … }).");
    const props = readProperties(node.arguments[0], depth);
    if (Object.hasOwn(props, "type")) throw new Error("Component type is set by its builder.");
    return { ...props, type };
  }
  throw new Error("Use literal values, arrays, objects and ui components.");
}

const MAX_GALLERY_CODE_LENGTH = 40000;

/** Both the Webview and host validate the exact source used for preview, copy and insertion. */
export function parseGalleryCode(code: unknown) {
  if (typeof code !== "string" || code.length > MAX_GALLERY_CODE_LENGTH) throw new Error("Expected a script of up to 40,000 characters.");
  const { body } = parse(code, { ecmaVersion: "latest", sourceType: "module" });
  const [declaration, statement] = body;
  const binding = declaration?.type === "ImportDeclaration" ? declaration.specifiers[0] : undefined;
  if (declaration?.type !== "ImportDeclaration" || declaration.source.value !== "dext" || declaration.specifiers.length !== 1
    || declaration.attributes.length || binding?.type !== "ImportSpecifier" || binding.imported.type !== "Identifier"
    || binding.imported.name !== "ui" || binding.local.name !== "ui") throw new Error('Keep import { ui } from "dext" at the top.');
  if (body.length !== 2 || statement?.type !== "ExpressionStatement" || statement.expression.type !== "AwaitExpression") {
    throw new Error("Expected one awaited ui.render, ui.show or ui.open example.");
  }
  const outer = statement.expression.argument;
  const open = outer.type === "MemberExpression" && !outer.computed && outer.property.type === "Identifier"
    && outer.property.name === "closed" && outer.object.type === "AwaitExpression" ? outer.object.argument : undefined;
  const live = !!open;
  const call = open ?? outer;
  const mode = uiMethod(call);
  if (call.type !== "CallExpression" || (live ? mode !== "open" : mode !== "render" && mode !== "show")
    || call.arguments.length !== (live ? 2 : 1) || call.arguments[0]?.type !== "CallExpression") {
    throw new Error("Use the example's ui.render, ui.show or ui.open wrapper.");
  }
  const events = call.arguments[1];
  if (events && code.slice(events.start, events.end).replace(/\s/g, "") !== OPEN_EVENTS.replace(/\s/g, "")) {
    throw new Error("Keep the example's onEvent handler unchanged.");
  }
  const root = readValue(call.arguments[0]);
  if (mode === "render") uiViewResultSchema.parse({ kind: "view", nodes: [root] }, { jitless: true });
  const definition = composeUiForm(mode === "render" ? previewForm(root) : root, live);
  return { definition, mode, code, snippet: code.slice(declaration.end).trimStart() };
}
