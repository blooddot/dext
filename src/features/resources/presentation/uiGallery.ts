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
    { action: "save", label: "Save", icon: "save" }, { action: "preview", label: "Preview", checked: true, description: "Show result" },
    { action: "publish", label: "Publish", icon: "cloud-upload", disabled: true }
  ] }),
  Pagination: ui.Pagination({ id: "pages", label: "Steps", pageSize: 2, children: tasks() }),
  Popover: ui.Popover({ label: "Show details", children: notes() }),
  Drawer: ui.Drawer({ label: "Open report", children: tasks() }),
  Button: ui.Button({ id: "build", action: "build", label: "Run build", icon: "play", variant: "primary", iconOnly: false, loading: false, disabled: false }),
  Input: ui.Input({ ...field, defaultValue: "Desktop", placeholder: "Project name",
    description: "Enter at least three characters.", rules: [{ minLength: 3, message: "Use three or more characters." }] }),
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
  Form: ui.Form({ title: "Project settings", children: [
    ui.Grid({ minColumnWidth: 200, children: [
      textInput(), ui.Select({ name: "target", label: "Platform", options: ["Windows", "Linux"], defaultValue: "Windows" })
    ] }),
    ui.Toolbar({ label: "Options", compact: true, children: [
      ui.Switch({ name: "cache", label: "Use cache", defaultValue: true }),
      ui.Switch({ name: "logs", label: "Verbose logging" })
    ] }),
    ui.Inline({ gap: "md", children: [
      ui.Badge({ text: "Completed", status: "completed" }), ui.Badge({ text: "Running", status: "in_progress" }),
      ui.Badge({ text: "Pending", status: "pending" }), ui.Badge({ text: "Paused", status: "paused" }),
      ui.Badge({ text: "Failed", status: "failed" })
    ] }),
    ui.Toolbar({ label: "Build controls", children: [
      ui.Button({ action: "retry", label: "Retry", variant: "outline" }),
      ui.Button({ action: "build", label: "Building", loading: true }),
      ui.Button({ action: "stop", label: "Stop", variant: "danger" }),
      ui.Button({ action: "export", label: "Export", disabled: true })
    ] })
  ], footer: footer() }),
  Dialog: ui.Dialog({ title: "Save settings?", children: notes(), footer: footer() }),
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
  Badge: ui.Badge({ text: "Passed", status: "completed" }),
  Steps: ui.Steps({ items: [
    { title: "Prepare", status: "completed" }, { title: "Build", status: "completed" },
    { title: "Test", status: "in_progress" }, { title: "Review", status: "pending" },
    { title: "Package", status: "pending" }, { title: "Release", status: "pending" }
  ] }),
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

export const compositions = {
  "Field states": {
    description: "Edit a name to trigger validation. Compare a disabled field with selectable read-only content.",
    surface: ui.Form({ title: "Build settings", description: "Enter at least three characters for the project name.", children: [
      ui.Grid({ minColumnWidth: 280, gap: "lg", children: [
        ui.Input({ ...field, defaultValue: "Desktop", rules: examples.Input.rules }),
        ui.Select({ name: "target", label: "Platform", options: ["Windows", "Linux"], defaultValue: "Windows" }),
        { ...examples.NumberInput, name: "workers" },
        ui.Input({ name: "profile", label: "Build profile", defaultValue: "Release", disabled: true, required: false })
      ] }),
      ui.Editor({ name: "command", label: "Command (read-only)", mode: "text", defaultValue: "npm run build", readOnly: true, required: false, height: 80 })
    ], footer: footer() })
  },
  "Workflow progress": {
    description: "A collapsible Form with a task summary, Steps and a compact Toolbar.",
    surface: ui.Form({
      title: "Release progress", collapsible: true, help: "Review each stage before releasing.",
      metaId: "count", summaryId: "task",
      children: [
        ui.Text({ id: "count", text: "3 / 6" }),
        ui.Inline({ id: "task", gap: "lg", children: [
          ui.Text({ text: "Running integration tests" }), ui.Badge({ text: "Running", status: "in_progress" })
        ] }),
        examples.Steps,
        ui.Toolbar({ label: "Run settings", compact: true, trailing: true, children: [
          ui.Select({ name: "mode", label: "Mode", options: ["Guided", "Automatic"], defaultValue: "Guided" }),
          ui.Switch({ name: "pause", label: "Pause after stage" }),
          ui.KeyValue({ label: "Next", value: "Review" })
        ] })
      ], footer: []
    })
  },
  "Review changes": {
    description: "Review checks, files and feedback. Stopping ends the workflow without a commit.",
    surface: ui.Dialog({ title: "Review changes", description: "Increase the worker pool for desktop builds.", children: [
      ui.Tabs({ label: "Report", children: [
        ui.Tab({ title: "Checks", children: [
          ui.Alert({ text: "All checks passed", tone: "success" }),
          ui.Markdown({ source: "### Review summary\nThe pool is shared by all build tasks." }),
          ui.Disclosure({ title: "Checks", meta: "2 passed", children: [ui.Text({ text: "Types and unit tests passed." })] })
        ] }),
        ui.Tab({ title: "Files · 1", children: [ui.FileTree({ label: "Changed files", paths: ["config.ts"] })] }),
        ui.Tab({ title: "Diff", children: [ui.Diff({ label: "config.ts", patch: "@@ -1 +1 @@\n-const workers = 2;\n+const workers = 4;" })] })
      ] }),
      ui.Textarea({ name: "notes", label: "Feedback", required: false, placeholder: "Suggest changes…" })
    ], footer: [
      ui.Button({ action: "cancel", label: "Stop workflow", variant: "danger" }),
      ui.Button({ action: "revise", label: "Request changes", variant: "outline" }),
      ui.Button({ action: "keep", label: "Keep changes and exit", variant: "outline" }),
      ui.Button({ action: "approve", label: "Commit locally", variant: "primary" })
    ] })
  },
  "Confirm action": {
    description: "Confirm a destructive action with explicit button variants.",
    surface: ui.Dialog({ title: "Discard changes?", children: [
      ui.Text({ text: "Unsaved edits in two files will be lost." })
    ], footer: [
      ui.Button({ action: "cancel", label: "Keep editing", variant: "ghost" }),
      ui.Button({ action: "discard", label: "Discard changes", variant: "danger" })
    ] })
  }
} satisfies Record<string, { description: string; surface: UiSurface }>;

export type ExampleName = GalleryName | keyof typeof compositions;

export const componentCategories = {
  Layout: ["Stack", "Inline", "Flex", "FlexItem", "Grid", "Box", "Card", "Section", "ScrollArea", "Separator"],
  Navigation: ["Toolbar", "Tabs", "Tab", "Disclosure", "Menu", "Pagination", "Popover", "Drawer"],
  Inputs: ["Button", "Input", "Textarea", "SearchInput", "NumberInput", "PasswordInput", "Switch", "Slider", "Select", "MultiSelect", "RadioGroup", "CheckboxGroup", "Form", "Dialog"],
  Content: ["Text", "Markdown", "Code", "CodeBlock", "KeyValue", "List", "Table", "Tree"],
  Feedback: ["Badge", "Progress", "Spinner", "Loading", "Alert", "Empty", "Tooltip", "Toast", "Skeleton"],
  Media: ["Image", "Video", "Canvas"],
  Developer: ["Editor", "Diff", "FileTree", "TerminalOutput"],
  Process: ["Steps", "Trace", "TraceLine", "TraceIcon", "TraceTitle", "TraceDescription"]
} as const satisfies Record<string, readonly GalleryName[]>;

export const categories = {
  ...componentCategories,
  Compositions: Object.keys(compositions) as (keyof typeof compositions)[]
};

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

function buttonPreview() {
  const buttons = [
    examples.Button,
    ui.Button({ action: "save", label: "Save", icon: "save", variant: "secondary" }),
    ui.Button({ action: "retry", label: "Retry", icon: "refresh", variant: "outline" }),
    ui.Button({ action: "stop", label: "Stop", icon: "debug-stop", variant: "danger" }),
    ui.Button({ action: "details", label: "Details", icon: "info", variant: "ghost" })
  ];
  return ui.Form({ title: "Button variants", footer: [], children: [
    ui.Text({ text: "Hover, press or tab through the actions.", tone: "muted" }),
    ui.Toolbar({ label: "Build actions", children: buttons }),
    ui.Text({ text: "Disabled", tone: "muted" }),
    ui.Toolbar({ label: "Disabled actions", children: buttons.map(button => ({
      ...button, id: button.action + "-disabled", action: button.action + "-disabled", disabled: true
    })) })
  ] });
}

function previewForm(root: unknown) {
  return { type: "Form", title: "Preview", children: [root], footer: [
    ui.Button({ action: "done", label: "Done", variant: "primary" })
  ] };
}

function stateExamples(component: ExampleNode): ExampleNode {
  switch (component.type) {
    case "Input": case "SearchInput": case "Textarea": case "NumberInput": case "PasswordInput":
    case "Select": case "MultiSelect": case "RadioGroup": case "CheckboxGroup": case "Switch": case "Slider":
      return ui.Grid({ minColumnWidth: 200, gap: "lg", children: [
        component, { ...component, name: component.name + "Disabled", label: component.label + " (disabled)", disabled: true, required: false }
      ] });
    case "Badge":
      return ui.Inline({ gap: "md", children: [
        component, ui.Badge({ text: "Building", status: "in_progress" }), ui.Badge({ text: "Queued", status: "pending" }),
        ui.Badge({ text: "Waiting", status: "waiting" }), ui.Badge({ text: "Failed", status: "failed" })
      ] });
    case "Alert": case "Toast":
      return ui.Stack({ gap: "md", children: [
        { ...component, tone: "info", text: "Checking the release." },
        { ...component, tone: "success", text: "All tests passed." },
        { ...component, tone: "warning", text: "Two checks need attention." },
        { ...component, tone: "error", text: "Build failed. Review the log and retry." }
      ] });
    default: return component;
  }
}

export function galleryExample(name: ExampleName): string {
  const component = isGalleryName(name) ? examples[name] : compositions[name].surface;
  let root: unknown = stateExamples(component);
  if (name === "Tab") root = { type: "Tabs", label: "Details", children: [component, checksTab()] };
  if (name === "FlexItem") root = { type: "Flex", align: "center", children: [component, ui.Badge({ text: "Ready" })] };
  if (name === "Separator") root = ui.Stack({ children: [ui.Text({ text: "Overview" }), ui.Separator(), ui.Text({ text: "Details" })] });
  if (["TraceTitle", "TraceIcon", "TraceDescription"].includes(name)) root = { type: "TraceLine", children: [root] };
  if (["TraceTitle", "TraceIcon", "TraceDescription", "TraceLine"].includes(name)) root = { type: "Trace", children: [root] };

  const surface = component.type === "Form" || component.type === "Dialog";
  const live = surface ? component.footer?.length === 0 : ["Button", "Toolbar", "Menu", "Table", "FileTree", "Tree", "Pagination", "Tabs", "Tab"].includes(name);
  const form = name === "Button" ? buttonPreview() : surface ? root : previewForm(root);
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
