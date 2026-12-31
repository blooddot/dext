declare module "dext" {
  /**
   * Import a result type when you annotate a return value: they are exported by this
   * module, not declared globally, so `export async function <leaf>(): Promise<AskResult>`
   * needs `import { ask, type AskResult } from "dext";`.
   * 
   * Values that cross a `dext` API boundary must be JSON-serializable. The kernel and the
   * extension host exchange JSON, so `Map`, `Set`, `Buffer`, functions and reference cycles
   * cannot be sent; a `Date` becomes an ISO string.
   */

  export interface FileRef { kind: "file"; path: string; range?: Range }
  export interface AttachmentRef { kind: "attachment"; path: string; range?: Range }
  export interface ReviewRef { kind: "review"; path: string; range: Range; side: "before" | "after"; content: string; turn?: string; comment?: string }
  export interface OutputRef { kind: "output"; content: string }
  export type Ref = ContextReference | DirectoryReference | AttachmentRef | ReviewRef | OutputRef;
  export interface RefOccurrence { start: number; end: number; expression: string; ref: Ref }
  export interface MediaRef { kind: "media"; mediaType: "image" | "video"; uri: string; path: string }
  export type ResolvedRef = CodeRef | DirRef | MediaRef | ReviewRef | OutputRef;

  /** One applicable patch. No API returns one directly: this is the shape of
   * `AgentResult.patch`. */
  export interface PatchResult {
    kind: "patch";
    title: string;
    changes: PatchChange[];
  }

  /** Raw result of an MCP `tools/call` request. */
  export interface McpRawResult {
    kind: "mcpRaw";
    server: string;
    tool: string;
    content?: string;
    structured?: Record<string, unknown>;
    /** Cached MCP image blocks, each with a Webview-loadable URL. */
    images?: Array<{
      mimeType: string;
      url: string;
      byteLength?: number;
      width?: number;
      height?: number;
    }>;
    /** Why one or more image blocks were skipped; text and structured stay intact. */
    imageError?: string;
  }

  /** A workspace-relative directory reference. */
  export interface DirectoryReference {
    kind: "dir";
    path: string;
  }

  /** A resolved directory reference produced by the host. */
  export interface DirRef {
    kind: "dirRef";
    uri: string;
    path: string;
  }

  /** An inline editor reference accepted where a `context` value is expected. */
  export type ContextReference =
    | { kind: "selection" }
    | { kind: "activeFile" }
    | FileRef
    | { kind: "symbol"; name: string };

  /** Every value a Dext API can return. */
  export type DextResult = AskResult | PlanResult | ApiListResult | ApiCheckResult | ApiReferencesResult | ApiEditResult | ApiFormatResult | ApiDeleteResult | ApiFlowResult | ApiVerifyResult | ProblemsListResult | ProblemsFixResult | ReviewCollectResult | ReviewFixResult | SkillsListResult | SkillsCheckResult | SkillsUpgradeResult | SkillsInstallResult | SkillsUpdateResult | HistoryListResult | HistoryChangesResult | HistoryExportResult | HistorySummarizeResult | AgentResult | TemplateResult | ApplyResult | TerminalResult | SkillResult | UiSelectResult | UiRadioResult | UiCheckboxResult | UiInputResult | UiConfirmResult | UiAlertResult | UiFormResult | UiShowResult | McpRawResult;

  /** Per-call model selection options. */
  export interface AgentModelOptions {
    model: string; // Model ID from the Codex model list.
    reasoning?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra"; // Reasoning effort for this call.
    speed?: "standard" | "fast"; // Standard or Fast processing for this call.
  }

  /** Per-call model selection options. */
  export interface AgentPiModelOptions {
    model: string; // Pi provider/modelId from Configure Agent.
    reasoning?: string; // Advertised Pi thinking level.
  }

  /** Result of a continuous Agent task; preview-only edits may include a patch, while patch=false returns text only. */
  export interface AgentResult {
    kind: "agent";
    text: string;
    summary?: string;
    patch?: PatchResult;
    files?: CodeRef[];
  }

  /** Check one API path, a namespace or the entire scope. Returns Structure findings and unavailable files. */
  export interface ApiCheckResult {
    kind: "apiCheck";
    scope: "project" | "global";
    checked: string[];
    unavailable: string[];
    issues: ResourceIssue[];
  }

  /** Confirm the affected files before moving a resource to Trash. Removing an imported Skill removes its whole pack. */
  export interface ApiDeleteResult {
    kind: "apiDelete";
    scope: "project" | "global";
    type: "api" | "rule" | "skill" | "mcp";
    path: string;
    status: "deleted" | "cancelled";
    targets: string[];
  }

  /** Review instructions for a saved resource and generate a draft. Choose Apply in the diff to write changes. */
  export interface ApiEditResult {
    kind: "apiEdit";
    scope: "project" | "global";
    type: "api" | "rule" | "skill" | "mcp";
    path: string;
    status: "draft" | "cancelled";
    text: string;
  }

  /** Inspect static functions and calls without executing a module. */
  export interface ApiFlowResult {
    kind: "apiFlow";
    scope: "project" | "global";
    path: string;
    status: "available" | "unavailable";
    entry?: string;
    functions: FlowFunction[];
    reason?: string;
  }

  /** Apply the VS Code formatter to a module or its namespace. Changes stay in the editor for review. */
  export interface ApiFormatResult {
    kind: "apiFormat";
    scope: "project" | "global";
    status: "formatted" | "unchanged" | "cancelled";
    changed: string[];
    skipped: string[];
  }

  /** List managed resources by type, location and search text. Set modules to include private API modules. */
  export interface ApiListResult {
    kind: "apiList";
    items: ResourceItem[];
  }

  /** Find direct and indirect static callers of an API module in one scope. */
  export interface ApiReferencesResult {
    kind: "apiReferences";
    scope: "project" | "global";
    path: string;
    callers: ResourceCaller[];
  }

  /** Verify a configured MCP server by name or choose one interactively. */
  export interface ApiVerifyResult {
    kind: "apiVerify";
    type: "mcp";
    target: string;
    status: "passed" | "failed" | "unavailable" | "cancelled";
    durationMs: number;
    diagnostics?: string;
  }

  /** Outcome of applying a patch. */
  export interface ApplyResult {
    kind: "apply";
    status: "applied" | "unchanged" | "conflict";
    summary: string;
    files: CodeRef[];
  }

  /** Text returned by Ask. */
  export interface AskResult {
    kind: "ask";
    text: string;
  }

  /** Reference to a code location and its captured content. */
  export interface CodeRef {
    kind: "codeRef";
    uri: string;
    range?: Range;
    symbol?: string;
    documentVersion: number;
    contentHash: string;
    content: string;
  }

  /** One FlowFunction record. */
  export interface FlowFunction {
    name: string;
    line: number;
    exported: boolean;
    calls: string[];
    apiCalls: string[];
  }

  /** One HistoryChange record. */
  export interface HistoryChange {
    sessionId: string;
    turnId: string;
    path: string;
    reason: string;
    available: boolean;
  }

  /** Inspect recorded changes and available snapshots. */
  export interface HistoryChangesResult {
    kind: "historyChanges";
    sessionId: string;
    turnId?: string;
    status: "completed" | "cancelled";
    items: HistoryChange[];
  }

  /** Preview Markdown or choose where to save it. */
  export interface HistoryExportResult {
    kind: "historyExport";
    sessionId: string;
    turnId?: string;
    status: "completed" | "cancelled";
    markdown: string;
    path?: string;
  }

  /** List workspace conversation summaries, newest first. */
  export interface HistoryListResult {
    kind: "historyList";
    items: HistorySummary[];
    total: number;
    offset: number;
  }

  /** Confirm the transcript range and request a read-only summary. */
  export interface HistorySummarizeResult {
    kind: "historySummarize";
    sessionId: string;
    turnId?: string;
    status: "completed" | "cancelled";
    text: string;
    truncated: boolean;
  }

  /** One HistorySummary record. */
  export interface HistorySummary {
    id: string;
    title: string;
    updatedAt: number;
    turnCount: number;
    archived: boolean;
  }

  /** One InstalledPack record. */
  export interface InstalledPack {
    id: string;
    scope: "project" | "global";
    name: string;
    version: string;
    upgrade: boolean;
    install: boolean;
    update: boolean;
  }

  /** One PackChange record. */
  export interface PackChange {
    id: string;
    scope: "project" | "global";
    from: string;
    to: string;
    commitFrom?: string;
    commitTo?: string;
    status: "available" | "updated" | "unchanged" | "refreshed" | "failed" | "skipped";
    detail: string;
  }

  /** One document change in a patch. */
  export interface PatchChange {
    uri: string;
    before: string;
    after: string;
    range?: Range;
    documentVersion?: number;
    contentHash?: string;
  }

  /** Text returned by Plan and its optional saved-plan path; planPath is an absolute path under global storage and a plan-directory relative path under workspace storage. */
  export interface PlanResult {
    kind: "plan";
    text: string;
    planPath?: string;
    executePlan?: boolean;
    planOutcome?: Record<string, unknown>;
  }

  /** A zero-based position in a text document. */
  export interface Position {
    line: number;
    character: number;
  }

  /** One ProblemItem record. */
  export interface ProblemItem {
    id: string;
    path: string;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
    severity: "error" | "warning";
    code: string;
    message: string;
    source: string;
  }

  /** Review a proposed patch for selected diagnostics and check the result. */
  export interface ProblemsFixResult {
    kind: "problemsFix";
    status: "applied" | "unchanged" | "conflict" | "cancelled" | "partial" | "unverified" | "failed";
    selected: string[];
    files: string[];
    remaining: string[];
    message: string;
    resolved: string[];
    added: string[];
    unverified: string[];
  }

  /** List active workspace errors and warnings. */
  export interface ProblemsListResult {
    kind: "problemsList";
    items: ProblemItem[];
    total: number;
    truncated: boolean;
  }

  /** A range in a text document. */
  export interface Range {
    start: Position;
    end: Position;
  }

  /** A static caller in the selected API scope. */
  export interface ResourceCaller {
    path: string;
    direct: boolean;
    public: boolean;
  }

  /** A Structure finding with a one-based line number. */
  export interface ResourceIssue {
    path: string;
    line: number;
    function: string;
    rule: string;
    severity: "error" | "warning";
    message: string;
    suggestion: string;
  }

  /** A managed resource. Paths are relative to the resource type directory. */
  export interface ResourceItem {
    scope: "project" | "global";
    type: "api" | "rule" | "skill" | "mcp";
    path: string;
    name: string;
    public?: boolean;
    namespace?: string;
  }

  /** Read pending diff comments without consuming them. */
  export interface ReviewCollectResult {
    kind: "reviewCollect";
    items: ReviewItem[];
    status: "completed" | "cancelled";
  }

  /** Review a proposed patch for pending diff comments. */
  export interface ReviewFixResult {
    kind: "reviewFix";
    status: "applied" | "unchanged" | "conflict" | "cancelled" | "partial" | "unverified" | "failed";
    selected: string[];
    files: string[];
    remaining: string[];
    message: string;
  }

  /** One ReviewItem record. */
  export interface ReviewItem {
    id: string;
    path: string;
    lines: string;
    side: string;
    text: string;
    snapshot: string;
  }

  /** Text returned after executing a skill. */
  export interface SkillResult {
    kind: "skill";
    text: string;
  }

  /** Compare installed packs with their upstream sources without writing. */
  export interface SkillsCheckResult {
    kind: "skillsCheck";
    status: "completed" | "unchanged" | "cancelled" | "failed" | "partial";
    items: PackChange[];
    updateAvailable: boolean;
  }

  /** Confirm and run the installed pack's install.mjs. */
  export interface SkillsInstallResult {
    kind: "skillsInstall";
    status: "succeeded" | "failed" | "cancelled" | "timeout" | "unverified";
    pack: string;
    scope: "project" | "global";
    output: string;
  }

  /** List installed Skill packs and their available actions. */
  export interface SkillsListResult {
    kind: "skillsList";
    items: InstalledPack[];
  }

  /** Confirm and run the installed pack's update.mjs. */
  export interface SkillsUpdateResult {
    kind: "skillsUpdate";
    status: "succeeded" | "failed" | "cancelled" | "timeout" | "unverified";
    pack: string;
    scope: "project" | "global";
    output: string;
  }

  /** Review pack changes and install the approved versions. */
  export interface SkillsUpgradeResult {
    kind: "skillsUpgrade";
    status: "completed" | "unchanged" | "cancelled" | "failed" | "partial";
    items: PackChange[];
    updateAvailable: boolean;
  }

  /** Text rendered by Dext from a template; the model supplied only the field values. Nothing is written, so the caller saves it with fs.writeFile. */
  export interface TemplateResult {
    kind: "template";
    text: string;
  }

  /** Captured execution of a terminal command. */
  export interface TerminalResult {
    kind: "terminal";
    status: "succeeded" | "failed" | "timed_out";
    command: string;
    cwd: string;
    exit_code: number;
    stdout: string;
    stderr: string;
    duration_ms: number;
  }

  /** A submit button. The pressed button's ID is returned as the result's `action`. */
  export interface UiAction {
    id: string;
    label: string;
    description?: string;
    primary?: boolean; // Highlighted button and the one Enter submits. Defaults to the first action.
    requires?: string[]; // Field IDs this action must have answered, even when the field itself is optional.
  }

  /** Grouped actions for ui.Menu in ui.open. */
  export interface UiActionMenu {
    type: "Menu";
    motion?: UiMenuMotionConfig;
    id: string;
    label: string;
    items: UiMenuItem[];
  }

  /** Feedback message. Use check on success or shake on error for one-shot motion. */
  export interface UiAlert {
    type: "Alert";
    id?: string;
    motion?: UiAlertMotionConfig;
    text: string;
    tone?: "normal" | "muted" | "info" | "warning" | "error" | "success"; // Defaults to "info".
  }

  /** Result returned by ui.alert. */
  export interface UiAlertResult {
    kind: "ui";
    type: "alert";
    status: "acknowledged" | "dismissed";
  }

  /** A visible label. Pulse motion applies only to in_progress. */
  export interface UiBadge {
    type: "Badge";
    id?: string;
    motion?: UiBadgeMotionConfig; // Pulse only while status is in_progress.
    text: string;
    status?: "pending" | "in_progress" | "completed" | "skipped" | "failed" | "paused" | "waiting" | "blocked"; // Task status. Omitted by default.
    tone?: "normal" | "muted" | "info" | "warning" | "error" | "success"; // When omitted, the task status keeps its original appearance.
  }

  /** Group children with themed padding, optional border and vertical spacing. */
  export interface UiBox {
    type: "Box";
    id?: string;
    motion?: UiBoxMotionConfig;
    padding?: UiGap;
    gap?: UiGap;
    border?: boolean;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** A body action or footer submit button. Text actions use a light ripple. Ghost and icon-only buttons use state colors. Set motion to ripple to request it explicitly. With iconOnly, the label remains its accessible name. Use action cancel to dismiss. The danger variant changes appearance only. */
  export interface UiButton {
    type: "Button";
    id?: string;
    motion?: UiButtonMotionConfig;
    label: string;
    action: string;
    description?: string;
    intent?: "action" | "submit";
    disabled?: boolean;
    loading?: boolean;
    iconOnly?: boolean;
    icon?: string;
    variant?: "primary" | "secondary" | "ghost" | "outline" | "danger";
    requires?: string[];
  }

  /** Draw up to 512 shapes in order. Dimensions are 1–2048 pixels. Colors are #RRGGBB or #RRGGBBAA. */
  export interface UiCanvas {
    type: "Canvas";
    id?: string;
    label: string;
    width: number;
    height: number;
    shapes: UiCanvasShape[];
  }

  /** Filled circle centered on x and y. */
  export interface UiCanvasCircle {
    type: "circle";
    x: number;
    y: number;
    color: string;
    radius: number;
  }

  /** Straight line segment. */
  export interface UiCanvasLine {
    type: "line";
    x: number;
    y: number;
    color: string;
    x2: number;
    y2: number;
    width?: number;
  }

  /** Filled rectangle. */
  export interface UiCanvasRect {
    type: "rect";
    x: number;
    y: number;
    color: string;
    width: number;
    height: number;
  }

  /** Declarative shape in canvas coordinates. */
  export type UiCanvasShape = UiCanvasRect | UiCanvasCircle | UiCanvasLine | UiCanvasText;

  /** Text starting at the given baseline. */
  export interface UiCanvasText {
    type: "text";
    x: number;
    y: number;
    color: string;
    text: string;
    fontSize?: number;
  }

  /** A bordered section with optional description, entry and child update motion. */
  export interface UiCard {
    type: "Card";
    id?: string;
    motion?: UiCardMotionConfig;
    title: string;
    description?: string;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Choose multiple options. */
  export interface UiCheckboxGroup {
    type: "CheckboxGroup";
    motion?: UiCheckboxGroupMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    options: (string | UiOption)[];
    defaultValue?: string[];
  }

  /** Result returned by ui.checkbox. */
  export interface UiCheckboxResult {
    kind: "ui";
    type: "checkbox";
    selected: string[];
    custom?: string;
  }

  /** Inline code with literal text. */
  export interface UiCode {
    type: "Code";
    id?: string;
    text: string;
  }

  /** Preformatted code with literal text. Script output keeps its copy control disabled. */
  export interface UiCodeBlock {
    type: "CodeBlock";
    id?: string;
    code: string;
  }

  /** Result returned by ui.confirm. */
  export interface UiConfirmResult {
    kind: "ui";
    type: "confirm";
    confirmed: boolean;
  }

  /** Local filter. Multiple fields must all match. */
  export interface UiDataFilter {
    field: string;
    label: string;
    multiple?: boolean;
    options: UiFilterOption[];
  }

  /** ui.List with strings or keyed records. For records supply rowKey and itemTemplate. */
  export interface UiDataList {
    type: "List";
    id?: string;
    motion?: UiListMotionConfig;
    ordered?: boolean;
    label?: string;
    searchable?: boolean;
    searchFields?: string[]; // Search these named fields, including collapsed content.
    filters?: UiDataFilter[];
    pagination?: UiTablePage;
    sortOptions?: UiDataSort[]; // Fields offered in the sort menu.
    rowKey?: string; // Unique string or numeric field required for object rows.
    itemTemplate?: UiItemTemplate; // One display template per record. Use ui.field(name) for a scalar property.
    dataSource: (string | Record<string, string | number | boolean>)[]; // Strings or records. Replace the array with view.updateComponent(id, { dataSource }).
  }

  /** A sortable field in a list. */
  export interface UiDataSort {
    field: string;
    label: string;
  }

  /** Read-only unified patch of up to 4096 lines. Use inline (default) for a single view or side-by-side for Before and After columns. */
  export interface UiDiff {
    type: "Diff";
    id?: string;
    label: string;
    mode?: "inline" | "side-by-side";
    patch: string;
  }

  /** A collapsible group. Collapsed by default. Use motion: "auto" to animate the height. */
  export interface UiDisclosure {
    type: "Disclosure";
    id?: string;
    motion?: UiDisclosureMotionConfig;
    title: string;
    meta?: string;
    open?: boolean;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Open a side panel from a labelled button. Set motion to drag to drag its heading right to dismiss. Set motion to none to skip the slide. */
  export interface UiDrawer {
    type: "Drawer";
    id?: string;
    motion?: UiDrawerMotionConfig;
    label: string;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Editable text or code for ui.show and ui.open. Text wraps by default. Code shows line numbers and uses language for highlighting. Returns a string. */
  export interface UiEditor {
    type: "Editor";
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    placeholder?: string;
    defaultValue?: string;
    mode: "text" | "code"; // Use "text" for prose or "code" for source files.
    language?: string; // Syntax highlighting in code mode. Defaults to "plaintext". Ignored in text mode.
    readOnly?: boolean;
    lineNumbers?: boolean; // Shown by default in code mode and hidden in text mode.
    wordWrap?: boolean; // Enabled by default in text mode and disabled in code mode.
    tabSize?: number;
    height?: number;
  }

  /** An explicitly empty state. */
  export interface UiEmpty {
    type: "Empty";
    id?: string;
    text: string; // A non-empty visible message.
  }

  /** Base form field. The `type` discriminator selects a concrete field variant. */
  export interface UiField {
    id: string;
    type: "select" | "radio" | "checkbox" | "input";
    label: string;
    description?: string;
    required?: boolean;
    options?: (string | UiOption)[]; // Required for select, radio, and checkbox.
    default?: string | string[]; // A string for input, otherwise selected option values.
    multiple?: boolean; // Available only for select.
    allowCustom?: boolean; // Available only for radio and checkbox.
    /** @deprecated Use allowCustom. */
    allow_custom?: boolean;
    customPlaceholder?: string; // Available only for radio and checkbox.
    /** @deprecated Use customPlaceholder. */
    custom_placeholder?: string;
    placeholder?: string;
    multiline?: boolean; // Available only for input.
  }

  /** Answer for one form field. Selection fields expose selected; input fields expose value. Radio and checkbox fields may also expose custom. */
  export interface UiFieldAnswer {
    type: "select" | "radio" | "checkbox" | "input";
    selected?: string[];
    custom?: string;
    value?: string;
  }

  /** Display up to 500 relative paths as folders and files. Does not read files. */
  export interface UiFileTree {
    type: "FileTree";
    id?: string;
    motion?: UiFileTreeMotionConfig;
    label: string;
    selectable?: boolean;
    paths: string[];
  }

  /** A labelled scalar value. */
  export interface UiFilterOption {
    label: string;
    value: string | number | boolean;
  }

  /** Flexbox container. Defaults to row, stretch, start, no wrap and md spacing. */
  export interface UiFlex {
    direction?: "row" | "column" | "row-reverse" | "column-reverse";
    wrap?: boolean;
    align?: "start" | "center" | "end" | "stretch" | "baseline";
    justify?: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
    gap?: UiGap | number; // Theme gap or 0–128 pixels.
    type: "Flex";
    id?: string;
    motion?: UiFlexMotionConfig;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Size one group of children inside Flex. Basis is auto, pixels or an integer percentage. */
  export interface UiFlexItem {
    grow?: number;
    shrink?: number;
    basis?: "auto" | number | string;
    alignSelf?: "start" | "center" | "end" | "stretch" | "baseline";
    type: "FlexItem";
    id?: string;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Result returned by ui.form. */
  export interface UiFormResult {
    kind: "ui";
    type: "form";
    status: "submitted" | "cancelled";
    action: string; // ID of the pressed action button, or an empty string when the form was cancelled.
    answers: Record<string, UiFieldAnswer>; // Answers keyed by form field ID. Index with a field ID to access its answer.
  }

  /** Spacing between layout children. */
  export type UiGap = "sm" | "md" | "lg";

  /** Grid of 1–12 columns, or auto-fit with minColumnWidth in pixels (default 180). Choose one. Use motion.enter and motion.order to animate child entry. */
  export interface UiGrid {
    type: "Grid";
    id?: string;
    motion?: UiGridMotionConfig;
    columns?: number;
    minColumnWidth?: number;
    gap?: UiGap;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Display a local PNG, JPEG, GIF, WebP or BMP from the workspace or Dext attachments. */
  export interface UiImage {
    type: "Image";
    id?: string;
    motion?: UiImageMotionConfig;
    src: string;
    alt: string;
    preview?: boolean;
  }

  /** A horizontal sequence that wraps by default. */
  export interface UiInline {
    type: "Inline";
    id?: string;
    motion?: UiInlineMotionConfig;
    gap?: UiGap; // Defaults to "sm".
    wrap?: boolean; // Defaults to true.
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** A single-line text field. */
  export interface UiInput {
    type: "Input";
    motion?: UiInputMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    placeholder?: string;
    defaultValue?: string;
  }

  /** Result returned by ui.input. */
  export interface UiInputResult {
    kind: "ui";
    type: "input";
    value?: string;
  }

  /** One labelled value. Use motion: "roll" to roll numeric updates. Use variant: "metric" in a responsive Grid for a few headline numbers. The default keeps the label and value on one row when possible. */
  export interface UiKeyValue {
    type: "KeyValue";
    id?: string;
    motion?: UiKeyValueMotionConfig;
    label: string;
    value: string | number | boolean;
    variant?: "default" | "metric";
  }

  /** A display node allowed inside a layout container. */
  export type UiLayoutChild = UiGrid | UiBox | UiCard | UiScrollArea | UiList | UiTree | UiPagination | UiPopover | UiDrawer | UiStack | UiInline | UiSection | UiFlex | UiFlexItem | UiToolbar | UiDisclosure | UiTabs | UiEmpty | UiTrace | UiFileTree | UiKeyValue | UiToast | UiLoading | UiSkeleton | UiDiff | UiTerminalOutput | UiTable | UiProgress | UiSteps | UiTooltip | UiImage | UiVideo | UiCanvas | UiText | UiMarkdown | UiCode | UiCodeBlock | UiSeparator | UiBadge | UiSpinner | UiAlert | UiDataList;

  /** Browse children or dataSource records. Use motion: "auto" with rowKey for insertions, removals and sorting. Use itemTemplate and ui.field(name) for keyed records. In ui.open, pagination.total triggers queryChange for on-demand browsing. */
  export interface UiList {
    type: "List";
    id?: string;
    motion?: UiListMotionConfig;
    ordered?: boolean;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
    searchable?: boolean;
    pagination?: UiTablePage;
  }

  /** Centered loading state for a content area. Replace it with the result or an error when ready. */
  export interface UiLoading {
    type: "Loading";
    id?: string;
    motion?: UiLoadingMotionConfig;
    label: string;
  }

  /** Read-only Markdown with inert links, images and raw HTML. */
  export interface UiMarkdown {
    type: "Markdown";
    id?: string;
    source: string;
  }

  /** A single-choice field or a grouped action menu with items and onEvent. Items can show an icon, description and checked state (true, false or mixed). */
  export interface UiMenu {
    type: "Menu";
    motion?: UiMenuMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    options: (string | UiOption)[];
    defaultValue?: string;
    placeholder?: string;
  }

  /** Unique menu action with optional group and submenu. */
  export interface UiMenuItem {
    icon?: string;
    description?: string;
    checked?: boolean | "mixed";
    label: string;
    action: string;
    group?: string;
    submenu?: string;
    disabled?: boolean;
  }

  /** Choose multiple options from a dropdown. */
  export interface UiMultiSelect {
    type: "MultiSelect";
    motion?: UiMultiSelectMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    options: (string | UiOption)[];
    defaultValue?: string[];
    searchable?: boolean;
    placeholder?: string;
  }

  /** A read-only display node accepted by ui.render. A tree accepts up to 32 levels, 1000 nodes and 262144 UTF-8 bytes. Validation reports the location of an invalid node, such as nodes[0].children[1]. */
  export type UiNode = UiTrace | UiTraceLine | UiTraceIcon | UiTraceTitle | UiTraceDescription | UiFileTree | UiKeyValue | UiToast | UiLoading | UiSkeleton | UiDiff | UiTerminalOutput | UiTable | UiProgress | UiSteps | UiTooltip | UiImage | UiVideo | UiCanvas | UiText | UiMarkdown | UiCode | UiCodeBlock | UiSeparator | UiBadge | UiSpinner | UiAlert | UiGrid | UiBox | UiCard | UiScrollArea | UiList | UiTree | UiPagination | UiPopover | UiDrawer | UiStack | UiInline | UiSection | UiFlex | UiFlexItem | UiToolbar | UiDisclosure | UiTabs | UiEmpty | UiDataList;

  /** A numeric field with optional bounds and step. */
  export interface UiNumberInput {
    type: "NumberInput";
    motion?: UiNumberInputMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    placeholder?: string;
    defaultValue?: number;
    min?: number;
    max?: number;
    step?: number;
  }

  /** A labelled option accepted by a selection field. */
  export interface UiOption {
    value: string;
    label: string;
    description?: string;
  }

  /** Page through children locally (pageSize 1–500, default 10). For on-demand pages in ui.open, set total, id and value, supply only the current display children and update value and children together in onEvent. */
  export interface UiPagination {
    type: "Pagination";
    id?: string;
    motion?: UiPaginationMotionConfig;
    label: string;
    pageSize?: number;
    total?: number; // Total item count for on-demand pages. Requires ui.open, onEvent, id and value. Omit for local paging.
    value?: number;
    defaultValue?: number;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** A secret field omitted from drafts, change events and history. */
  export interface UiPasswordInput {
    type: "PasswordInput";
    motion?: UiPasswordInputMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    placeholder?: string;
  }

  /** Open contextual content from a labelled button. Set motion to none to skip the fade. */
  export interface UiPopover {
    type: "Popover";
    id?: string;
    motion?: UiPopoverMotionConfig;
    label: string;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Progress from zero to max (default 100). Omit value for indeterminate progress. Set motion to none for a static indicator. */
  export interface UiProgress {
    type: "Progress";
    id?: string;
    motion?: UiProgressMotionConfig;
    label: string;
    value?: number;
    max?: number;
  }

  /** Choose one radio option. */
  export interface UiRadioGroup {
    type: "RadioGroup";
    motion?: UiRadioGroupMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    options: (string | UiOption)[];
    defaultValue?: string;
  }

  /** Result returned by ui.radio. */
  export interface UiRadioResult {
    kind: "ui";
    type: "radio";
    selected: string[];
    custom?: string;
  }

  /** A text length, option count or required rule with a custom error. */
  export interface UiRule {
    required?: true;
    minLength?: number;
    maxLength?: number;
    message: string;
  }

  /** A named scrolling region. maxHeight is 32–4096 pixels (default 240). In fullscreen forms, outer report regions adapt to the available height. */
  export interface UiScrollArea {
    type: "ScrollArea";
    id?: string;
    label: string;
    maxHeight?: number;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** A search field with a clear action. */
  export interface UiSearchInput {
    type: "SearchInput";
    motion?: UiSearchInputMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    placeholder?: string;
    defaultValue?: string;
  }

  /** A titled section. The first section heading is h3 and nested sections increment to h6. */
  export interface UiSection {
    type: "Section";
    id?: string;
    motion?: UiSectionMotionConfig;
    title: string; // A non-empty visible heading.
    description?: string; // Plain text below the heading. Omitted by default.
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Choose one option from a dropdown. */
  export interface UiSelect {
    type: "Select";
    motion?: UiSelectMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    options: (string | UiOption)[];
    defaultValue?: string;
    searchable?: boolean;
    placeholder?: string;
  }

  /** Result returned by ui.select. */
  export interface UiSelectResult {
    kind: "ui";
    type: "select";
    selected: string[];
  }

  /** A thematic break with no additional fields. */
  export interface UiSeparator {
    type: "Separator";
    id?: string;
  }

  /** Result returned by ui.show. */
  export type UiShowResult<T = never> = [T] extends [never] ? {
    kind: "ui";
    type: "show";
    status: "submitted" | "cancelled";
    action: string;
    values: Record<string, string | string[] | number | boolean>;
  } : Omit<UiShowResult, "values" | "status"> & (
    | { status: "submitted"; values: UiValues<T> }
    | { status: "cancelled"; action: "cancel"; values: {} }
  );

  /** Loading placeholder with 1–12 lines (default 3). Set motion to none to stop the sweep. */
  export interface UiSkeleton {
    type: "Skeleton";
    id?: string;
    motion?: UiSkeletonMotionConfig;
    label: string;
    lines?: number;
  }

  /** A numeric range control. */
  export interface UiSlider {
    type: "Slider";
    motion?: UiSliderMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    min?: number;
    max?: number;
    step?: number;
    defaultValue?: number;
  }

  /** A read-only busy indicator. */
  export interface UiSpinner {
    type: "Spinner";
    id?: string;
    motion?: UiSpinnerMotionConfig;
    label: string; // A non-empty visible name.
  }

  /** A vertical sequence. Use motion.enter and motion.order to animate child entry. */
  export interface UiStack {
    type: "Stack";
    id?: string;
    motion?: UiStackMotionConfig;
    gap?: UiGap; // Defaults to "md".
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** One stage. Omit status when progress is unknown. */
  export interface UiStepItem {
    title: string;
    status?: "pending" | "in_progress" | "completed" | "skipped" | "failed" | "paused" | "waiting" | "blocked";
  }

  /** Responsive sequence of 1–128 stages. Update items to change progress. See Workflow progress for a complete panel. */
  export interface UiSteps {
    type: "Steps";
    id?: string;
    motion?: UiStepsMotionConfig;
    task?: string;
    statusLabel?: string; // Optional caption next to task, for example a localized status.
    orientation?: "auto" | "horizontal" | "vertical"; // Auto uses available width, label lengths and stage count. Force horizontal or vertical if needed.
    items: UiStepItem[]; // The first running stage is current. If none is running, the first paused, waiting, blocked or failed stage is current.
  }

  /** A dialog or inline form. */
  export interface UiSurface {
    type: "Dialog" | "Form";
    id?: string;
    title: string;
    description?: string;
    children: UiBody[];
    notify?: boolean; // Set true to request a response reminder in Dext or VS Code. Defaults to false.
    motion?: UiDialogMotionConfig;
    collapsible?: boolean;
    help?: string;
    metaId?: string;
    summaryId?: string;
    footer?: UiButton[];
  }

  /** A boolean toggle. */
  export interface UiSwitch {
    type: "Switch";
    motion?: UiSwitchMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    defaultValue?: boolean;
  }

  /** One titled panel inside Tabs. */
  export interface UiTab {
    type: "Tab";
    id?: string;
    value?: string;
    title: string;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Labelled table (32 columns, 500 rows, 4096 cells). Use motion: "auto" and rowKey for row transitions. Use rows or keyed dataSource for local browsing. In ui.open, pagination.total enables on-demand queries and cross-page selection by rowKey. Use queryChange to load pages and selectionChange for selected keys. */
  export interface UiTable {
    type: "Table";
    id?: string;
    motion?: UiTableMotionConfig;
    label: string;
    columns: (string | UiTableColumn)[];
    rows?: (string | number | boolean)[][];
    rowKey?: string;
    dataSource?: (Record<string, string | number | boolean>)[];
    selectable?: boolean;
    selectedRowKeys?: (string | number)[]; // Selected rowKey values. Supply keys to restore selection, or [] to clear it. On-demand selection persists across pages.
    searchable?: boolean;
    searchFields?: string[]; // Search these dataSource fields or omit to search displayed columns.
    filters?: UiDataFilter[]; // Match all active filters against keyed dataSource records.
    pagination?: UiTablePage;
  }

  /** Keyed data column. */
  export interface UiTableColumn {
    key: string;
    title: string;
    sortable?: boolean;
  }

  /** Rows per page, from 1 to 500. */
  export interface UiTablePage {
    pageSize: number;
    total?: number; // Matching record count. In ui.open, provide id and onEvent to receive queryChange. Send the current page with updateComponent.
    value?: number; // Current page (from 1). Required with total. Set value and dataSource together.
  }

  /** A group of 1–32 tabs. Set motion to shared to connect cards with matching motion.shared keys. Use value for controlled selection, defaultValue for local selection, or a zero-based selected index. */
  export interface UiTabs {
    type: "Tabs";
    id?: string;
    motion?: UiTabsMotionConfig;
    label: string;
    selected?: number;
    value?: string;
    defaultValue?: string;
    children: UiTab[];
  }

  /** Read-only terminal transcript. Does not run commands. */
  export interface UiTerminalOutput {
    type: "TerminalOutput";
    id?: string;
    label: string;
    text: string;
  }

  /** Plain text. Use motion: "shimmer" during ongoing work. */
  export interface UiText {
    type: "Text";
    id?: string;
    motion?: UiTextMotionConfig; // Use shimmer for ongoing work. Set none when the task stops.
    text: string;
    tone?: "normal" | "muted" | "info" | "warning" | "error" | "success"; // Defaults to "normal".
  }

  /** A multiline text field. */
  export interface UiTextarea {
    type: "Textarea";
    motion?: UiTextareaMotionConfig;
    id?: string;
    name: string;
    label: string;
    rules?: UiRule[];
    description?: string;
    required?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    placeholder?: string;
    defaultValue?: string;
  }

  /** Dismissible status message. Inline by default. Use placement: "floating" for a queue in live views. durationMs defaults to 5000 floating or 0 inline. Zero keeps it until dismissed. */
  export interface UiToast {
    type: "Toast";
    id?: string;
    motion?: UiToastMotionConfig;
    text: string;
    tone?: "normal" | "muted" | "info" | "warning" | "error" | "success";
    placement?: "inline" | "floating";
    durationMs?: number;
  }

  /** A wrapping row. Use compact for inline fields and trailing to align the last child to the end. */
  export interface UiToolbar {
    type: "Toolbar";
    id?: string;
    label: string;
    compact?: boolean;
    trailing?: boolean;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** A text label with additional help on focus or hover. */
  export interface UiTooltip {
    type: "Tooltip";
    id?: string;
    motion?: UiTooltipMotionConfig;
    label: string;
    text: string;
  }

  /** A list of process rows. */
  export interface UiTrace {
    type: "Trace";
    id?: string;
    ordered?: boolean; // Defaults to false.
    children: UiTraceLine[]; // Only TraceLine nodes are allowed directly inside a Trace.
  }

  /** A description for a process row. */
  export interface UiTraceDescription {
    type: "TraceDescription";
    id?: string;
    text: string;
    tone?: "normal" | "muted" | "info" | "warning" | "error" | "success"; // Defaults to "normal".
  }

  /** A decorative icon for a process row. */
  export interface UiTraceIcon {
    type: "TraceIcon";
    id?: string;
    icon: "check" | "terminal" | "diff" | "file-media" | "circle-small-filled" | "chevron-right" | "checklist" | "debug-pause" | "circle-large-outline" | "info" | "warning" | "error" | "globe" | "plug" | "fold";
  }

  /** A process row. A standalone root row is supported for compatibility. */
  export interface UiTraceLine {
    type: "TraceLine";
    id?: string;
    status?: "pending" | "in_progress" | "completed" | "skipped" | "failed" | "paused" | "waiting" | "blocked"; // Omitted by default.
    tone?: "normal" | "muted" | "info" | "warning" | "error" | "success"; // Defaults to "normal".
    children: UiTraceLineChild[];
  }

  /** A read-only node that can appear inside a trace line. */
  export type UiTraceLineChild = UiTrace | UiTraceIcon | UiTraceTitle | UiTraceDescription | UiFileTree | UiKeyValue | UiToast | UiLoading | UiSkeleton | UiDiff | UiTerminalOutput | UiTable | UiProgress | UiSteps | UiTooltip | UiImage | UiVideo | UiCanvas | UiText | UiMarkdown | UiCode | UiCodeBlock | UiSeparator | UiBadge | UiSpinner | UiAlert;

  /** The title of a process row. */
  export interface UiTraceTitle {
    type: "TraceTitle";
    id?: string;
    text: string;
  }

  /** A collapsible branch. Nest Tree children to create a hierarchy. */
  export interface UiTree {
    type: "Tree";
    id?: string;
    motion?: UiTreeMotionConfig;
    title: string;
    selectable?: boolean;
    open?: boolean;
    children: UiLayoutChild[]; // Display children in declaration order. An empty array is allowed.
  }

  /** Play a local MP4, WebM or OGV with native controls. Codec support depends on the Webview. */
  export interface UiVideo {
    type: "Video";
    id?: string;
    src: string;
    label: string;
  }

  export interface UiMotionFrame { offset: number; opacity?: number; x?: number; y?: number; scale?: number; rotate?: number }

  export type UiMotionEffect<E extends string> = E extends string ? {
    effect: E; durationMs?: number; delayMs?: number; repeat?: number;
  } & ({ ease?: "linear" | "easeIn" | "easeOut" | "easeInOut" } | { ease: "spring"; bounce?: number })
    & (E extends "keyframes" ? { frames: UiMotionFrame[] } :
      E extends "lift" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "shake" ? { distance?: number } :
      E extends "press" | "bounce" | "scale" | "scaleIn" | "scaleOut" ? { scale?: number } : {}) : never;

  export interface UiMotionOptions {
    Grid: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; order?: "stagger" | "sequence" | "parallel" | "grid"; from?: "first" | "last" | "center"; staggerMs?: number; timeline?: { id: string; atMs: number; enter: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> }[] };
    Stack: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; order?: "stagger" | "sequence" | "parallel" | "grid"; from?: "first" | "last" | "center"; staggerMs?: number; timeline?: { id: string; atMs: number; enter: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> }[] };
    Inline: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; order?: "stagger" | "sequence" | "parallel" | "grid"; from?: "first" | "last" | "center"; staggerMs?: number; timeline?: { id: string; atMs: number; enter: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> }[] };
    Flex: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; order?: "stagger" | "sequence" | "parallel" | "grid"; from?: "first" | "last" | "center"; staggerMs?: number; timeline?: { id: string; atMs: number; enter: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> }[] };
    Box: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; hover?: UiMotionEffect<"lift" | "scale" | "highlight">; update?: UiMotionEffect<"highlight" | "crossfade"> };
    Section: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; hover?: UiMotionEffect<"lift" | "scale" | "highlight">; update?: UiMotionEffect<"highlight" | "crossfade"> };
    Card: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; hover?: UiMotionEffect<"lift" | "scale" | "highlight">; update?: UiMotionEffect<"highlight" | "crossfade">; shared?: string };
    Text: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; update?: UiMotionEffect<"crossfade" | "highlight">; active?: UiMotionEffect<"shimmer"> };
    Badge: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; update?: UiMotionEffect<"crossfade" | "highlight">; active?: UiMotionEffect<"pulse"> };
    Alert: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; success?: UiMotionEffect<"check" | "pulse">; error?: UiMotionEffect<"shake" | "pulse"> };
    Image: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
    KeyValue: { update?: UiMotionEffect<"roll" | "count" | "highlight" | "crossfade"> };
    Button: { hover?: UiMotionEffect<"lift" | "scale" | "highlight">; press?: UiMotionEffect<"press" | "ripple" | "bounce">; focus?: UiMotionEffect<"highlight" | "ring">; active?: UiMotionEffect<"spin"> };
    Switch: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight">; press?: UiMotionEffect<"press" | "bounce">; update?: UiMotionEffect<"highlight" | "crossfade"> };
    CheckboxGroup: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight">; press?: UiMotionEffect<"press" | "bounce">; update?: UiMotionEffect<"highlight" | "crossfade"> };
    RadioGroup: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight">; press?: UiMotionEffect<"press" | "bounce">; update?: UiMotionEffect<"highlight" | "crossfade"> };
    Input: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight"> };
    Textarea: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight"> };
    NumberInput: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight"> };
    PasswordInput: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight"> };
    SearchInput: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight"> };
    Slider: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight"> };
    Select: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight">; enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
    MultiSelect: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight">; enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
    Menu: { focus?: UiMotionEffect<"highlight" | "ring">; error?: UiMotionEffect<"shake" | "highlight">; enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
    Spinner: { active?: UiMotionEffect<"spin"> };
    Loading: { active?: UiMotionEffect<"spin"> };
    Skeleton: { active?: UiMotionEffect<"sweep"> };
    Progress: { update?: UiMotionEffect<"advance">; success?: UiMotionEffect<"pulse" | "highlight">; active?: UiMotionEffect<"sweep"> };
    Steps: { update?: UiMotionEffect<"advance">; success?: UiMotionEffect<"pulse" | "highlight">; error?: UiMotionEffect<"shake" | "highlight">; active?: UiMotionEffect<"pulse"> };
    List: { layout?: UiMotionEffect<"move">; enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; exit?: UiMotionEffect<"fade" | "scaleOut" | "slideLeft" | "slideRight"> };
    Table: { layout?: UiMotionEffect<"move">; enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; exit?: UiMotionEffect<"fade" | "scaleOut" | "slideLeft" | "slideRight"> };
    Disclosure: { expand?: UiMotionEffect<"height" | "fade" | "scaleIn">; collapse?: UiMotionEffect<"height" | "fade" | "scaleOut"> };
    Tree: { expand?: UiMotionEffect<"height" | "fade" | "scaleIn">; collapse?: UiMotionEffect<"height" | "fade" | "scaleOut"> };
    FileTree: { expand?: UiMotionEffect<"height" | "fade" | "scaleIn">; collapse?: UiMotionEffect<"height" | "fade" | "scaleOut"> };
    Tabs: { update?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; layout?: UiMotionEffect<"shared"> };
    Pagination: { update?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
    Toast: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; exit?: UiMotionEffect<"fade" | "scaleOut" | "slideLeft" | "slideRight"> };
    Dialog: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; exit?: UiMotionEffect<"fade" | "scaleOut" | "slideLeft" | "slideRight"> };
    Form: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
    Drawer: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; exit?: UiMotionEffect<"fade" | "scaleOut" | "slideLeft" | "slideRight">; drag?: { effect: "slideLeft" | "slideRight"; threshold?: number; ease?: "linear" | "easeIn" | "easeOut" | "easeInOut" | "spring"; bounce?: number } };
    Popover: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes">; exit?: UiMotionEffect<"fade" | "scaleOut" | "slideLeft" | "slideRight"> };
    Tooltip: { enter?: UiMotionEffect<"fade" | "fadeUp" | "fadeDown" | "slideLeft" | "slideRight" | "scaleIn" | "reveal" | "keyframes"> };
  }

  export interface UiMotion<K extends keyof UiMotionOptions> {
    /** Return a new definition. A different effect replaces the previous stage. */
    with(patch: Partial<UiMotionOptions[K]>): UiMotion<K>;
    /** Return an independent plain configuration for a component. */
    build(): UiMotionOptions[K];
  }

  export type UiGroupMotion = Omit<UiMotionOptions["Grid"], "enter"> & { enter?: UiMotionOptions["Grid"]["enter"] | "fade" | "fadeUp" | "scaleIn" };

  export type UiCardMotion = Omit<UiMotionOptions["Card"], "enter" | "update"> & { enter?: UiMotionOptions["Card"]["enter"] | "fadeUp"; update?: UiMotionOptions["Card"]["update"] | "highlight" };

  export type UiGridMotionConfig = UiGroupMotion | "none" | "auto";

  export type UiStackMotionConfig = UiGroupMotion | "none" | "auto";

  export type UiInlineMotionConfig = UiGroupMotion | "none" | "auto";

  export type UiFlexMotionConfig = UiGroupMotion | "none" | "auto";

  export type UiBoxMotionConfig = UiMotionOptions["Box"] | "none" | "auto";

  export type UiSectionMotionConfig = UiMotionOptions["Section"] | "none" | "auto";

  export type UiCardMotionConfig = UiCardMotion | "none" | "auto";

  export type UiTextMotionConfig = UiMotionOptions["Text"] | "none" | "auto" | "shimmer";

  export type UiBadgeMotionConfig = UiMotionOptions["Badge"] | "none" | "auto" | "pulse";

  export type UiAlertMotionConfig = UiMotionOptions["Alert"] | "none" | "auto" | "check" | "shake";

  export type UiImageMotionConfig = UiMotionOptions["Image"] | "none" | "auto";

  export type UiKeyValueMotionConfig = UiMotionOptions["KeyValue"] | "none" | "auto" | "roll";

  export type UiButtonMotionConfig = UiMotionOptions["Button"] | "none" | "auto" | "ripple";

  export type UiSwitchMotionConfig = UiMotionOptions["Switch"] | "none" | "auto";

  export type UiCheckboxGroupMotionConfig = UiMotionOptions["CheckboxGroup"] | "none" | "auto";

  export type UiRadioGroupMotionConfig = UiMotionOptions["RadioGroup"] | "none" | "auto";

  export type UiInputMotionConfig = UiMotionOptions["Input"] | "none" | "auto";

  export type UiTextareaMotionConfig = UiMotionOptions["Textarea"] | "none" | "auto";

  export type UiNumberInputMotionConfig = UiMotionOptions["NumberInput"] | "none" | "auto";

  export type UiPasswordInputMotionConfig = UiMotionOptions["PasswordInput"] | "none" | "auto";

  export type UiSearchInputMotionConfig = UiMotionOptions["SearchInput"] | "none" | "auto";

  export type UiSliderMotionConfig = UiMotionOptions["Slider"] | "none" | "auto";

  export type UiSelectMotionConfig = UiMotionOptions["Select"] | "none" | "auto";

  export type UiMultiSelectMotionConfig = UiMotionOptions["MultiSelect"] | "none" | "auto";

  export type UiMenuMotionConfig = UiMotionOptions["Menu"] | "none" | "auto";

  export type UiSpinnerMotionConfig = UiMotionOptions["Spinner"] | "none" | "auto";

  export type UiLoadingMotionConfig = UiMotionOptions["Loading"] | "none" | "auto";

  export type UiSkeletonMotionConfig = UiMotionOptions["Skeleton"] | "none" | "auto";

  export type UiProgressMotionConfig = UiMotionOptions["Progress"] | "none" | "auto";

  export type UiStepsMotionConfig = UiMotionOptions["Steps"] | "none" | "auto";

  export type UiListMotionConfig = UiMotionOptions["List"] | "none" | "auto";

  export type UiTableMotionConfig = UiMotionOptions["Table"] | "none" | "auto";

  export type UiDisclosureMotionConfig = UiMotionOptions["Disclosure"] | "none" | "auto";

  export type UiTreeMotionConfig = UiMotionOptions["Tree"] | "none" | "auto";

  export type UiFileTreeMotionConfig = UiMotionOptions["FileTree"] | "none" | "auto";

  export type UiTabsMotionConfig = UiMotionOptions["Tabs"] | "none" | "auto" | "shared";

  export type UiPaginationMotionConfig = UiMotionOptions["Pagination"] | "none" | "auto";

  export type UiToastMotionConfig = UiMotionOptions["Toast"] | "none" | "auto";

  export type UiDialogMotionConfig = UiMotionOptions["Dialog"] | "none" | "auto";

  export type UiFormMotionConfig = UiMotionOptions["Form"] | "none" | "auto";

  export type UiDrawerMotionConfig = UiMotionOptions["Drawer"] | "none" | "auto" | "drag";

  export type UiPopoverMotionConfig = UiMotionOptions["Popover"] | "none" | "auto";

  export type UiTooltipMotionConfig = UiMotionOptions["Tooltip"] | "none" | "auto";

  export interface UiFieldReference { $field: string }

  type UiTemplateNode<N> = N extends unknown ? {
    [P in keyof N as P extends "id" ? never : P]: P extends "children" ? UiItemTemplate[]
      : P extends "title" | "description" | "meta" | "text" | "tone" | "status" | "source" | "code" | "label" | "value" ? N[P] | UiFieldReference : N[P]
  } : never;
  export type UiItemTemplate = UiTemplateNode<UiText | UiMarkdown | UiBadge | UiCode | UiCodeBlock | UiKeyValue | UiAlert | UiSeparator | UiDisclosure | UiStack | UiInline | UiBox | UiCard | UiSection | UiFlex | UiFlexItem | UiGrid>;

  export type UiControl = UiSearchInput | UiPasswordInput | UiNumberInput | UiInput | UiEditor | UiTextarea | UiMenu | UiSwitch | UiSlider | UiSelect | UiMultiSelect | UiRadioGroup | UiCheckboxGroup;

  export type UiPanel = Omit<UiTab, "children"> & { children: UiBody[] };

  export type UiBody = UiControl | UiActionMenu | UiButton | Exclude<UiLayoutChild, UiGrid | UiBox | UiCard | UiScrollArea | UiList | UiTree | UiPagination | UiPopover | UiDrawer | UiStack | UiInline | UiSection | UiFlex | UiFlexItem | UiToolbar | UiDisclosure | UiTabs>
    | (Omit<UiTabs, "children"> & { children: UiPanel[] })
    | (Omit<UiGrid, "children"> & { children: UiBody[] })
    | (Omit<UiBox, "children"> & { children: UiBody[] })
    | (Omit<UiCard, "children"> & { children: UiBody[] })
    | (Omit<UiScrollArea, "children"> & { children: UiBody[] })
    | (Omit<UiList, "children"> & { children: UiBody[] })
    | (Omit<UiTree, "children"> & { children: UiBody[] })
    | (Omit<UiPagination, "children"> & { children: UiBody[] })
    | (Omit<UiPopover, "children"> & { children: UiBody[] })
    | (Omit<UiDrawer, "children"> & { children: UiBody[] })
    | (Omit<UiStack, "children"> & { children: UiBody[] })
    | (Omit<UiInline, "children"> & { children: UiBody[] })
    | (Omit<UiSection, "children"> & { children: UiBody[] })
    | (Omit<UiFlex, "children"> & { children: UiBody[] })
    | (Omit<UiFlexItem, "children"> & { children: UiBody[] })
    | (Omit<UiToolbar, "children"> & { children: UiBody[] })
    | (Omit<UiDisclosure, "children"> & { children: UiBody[] });

  type UiFields<T> = T extends UiControl ? T : T extends UiLayoutChild ? never : T extends { children: (infer C)[] }
    ? UiBody extends C ? UiControl : UiFields<C> : never;

  type UiValue<F extends UiControl> = {
    [C in UiControl as C["type"]]: C extends { defaultValue?: infer V } ? NonNullable<V> : string
  }[F["type"]];

  export type UiValues<T> = {
    [F in UiFields<T> as F["name"]]: UiValue<F>
      | (false extends F["required"] ? undefined : true extends F["hidden"] | F["disabled"] ? undefined : never)
  };

  type UiMembers<T> = T extends unknown ? T
    | (T extends { children: (infer C)[] } ? UiBody extends C ? UiBody | UiNode
      : UiLayoutChild extends C ? UiNode : UiTraceLine extends C ? UiTraceLine | UiTraceLineChild : UiMembers<C> : never)
    | (T extends { footer?: (infer B extends UiButton)[] } ? B : never) : never;

  export type UiOpenAction<T> = Exclude<Extract<UiMembers<T>, UiButton>["action"], "cancel">;

  export type UiActionPatch = Partial<Pick<UiButton, "motion" | "icon" | "label" | "disabled" | "loading">>
    & (Required<Pick<UiButton, "motion">> | Required<Pick<UiButton, "icon">> | Required<Pick<UiButton, "label">> | Required<Pick<UiButton, "disabled">> | Required<Pick<UiButton, "loading">>);

  export type UiFieldErrors<T> = keyof UiValues<T> extends never
    ? Record<string, never> : Partial<Record<keyof UiValues<T>, string>>;

  export type UiFieldPatch<F extends UiControl> = {
    motion?: Extract<UiControl, { type: F["type"] }> extends { motion?: infer M } ? M : never;
    value?: UiValue<F> | null;
    hidden?: boolean; disabled?: boolean; required?: boolean;
    options?: F extends { options: unknown } ? UiSelect["options"] : never;
  };

  type UiEditableValues<T> = Omit<UiValues<T>, Extract<UiFields<T>, UiPasswordInput>["name"]>;

  export type UiFieldUpdates<T> = {
    [F in Exclude<UiFields<T>, UiPasswordInput> as F["name"]]?: UiFieldPatch<F>;
  };

  export type UiChangeEvent<T> = {
    [K in keyof UiEditableValues<T>]-?: { name: K; value: UiEditableValues<T>[K] | undefined; values: Partial<UiEditableValues<T>> }
  }[keyof UiEditableValues<T>];

  export type UiOpenResult<T> = Omit<UiShowResult, "values" | "action" | "status"> & (
    | { status: "submitted"; action: UiOpenAction<T>; values: Partial<UiValues<T>> }
    | { status: "cancelled"; action: "cancel"; values: {} }
  );

  export interface UiDataQuery {
    page: number;
    pageSize: number;
    search: string;
    filters: { field: string; values: (string | number | boolean)[] }[];
    sort?: { field: string; direction: "asc" | "desc" };
  }

  type UiComponentPatch<N> = N extends UiButton ? UiActionPatch
    : N extends UiActionMenu ? Partial<Pick<UiActionMenu, "items" | "label" | "motion">>
    : N extends { type: "Tree" } ? { open: boolean; motion?: UiTreeMotionConfig } | { motion: UiTreeMotionConfig }
    : N extends { type: "Disclosure" } ? Partial<Pick<UiDisclosure, "title" | "meta" | "open" | "motion">>
    : N extends UiDataList ? (Pick<UiDataList, "dataSource"> & Partial<Pick<UiDataList, "pagination" | "motion">>) | { motion: UiListMotionConfig }
    : N extends UiPasswordInput ? never : N extends UiControl ? UiFieldPatch<N>
    : N extends { type: "Tabs" } ? { value: string; motion?: UiTabsMotionConfig } | { motion: UiTabsMotionConfig }
    : N extends { type: "Pagination" } ? { value: number; children?: UiLayoutChild[]; total?: number; motion?: UiPaginationMotionConfig } | { motion: UiPaginationMotionConfig }
    : N extends UiNode ? N extends { children: unknown } | UiSeparator ? never : Partial<Omit<N, "type" | "id">> : never;

  export type UiComponentUpdates<T> = {
    [N in UiMembers<T> as N extends { id?: infer I extends string }
      ? UiComponentPatch<N> extends never ? never : I & N["id"] : never]: UiComponentPatch<N>
  };

  type UiEventFor<N> = N extends { id?: infer I extends string }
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
    : never : never;

  export type UiComponentEvent<T> = UiEventFor<UiMembers<T>>;

  export interface UiView<Updates = Record<string, UiComponentPatch<UiNode>>> {
    /** Identifies this instance during the current run. */
    readonly id: string;
    /** Patch a component by its unique id without replacing siblings. */
    updateComponent<I extends keyof Updates>(id: I, patch: Updates[NoInfer<I>]): Promise<void>;
  }

  export interface UiRenderView extends UiView {
    /** Replace the entire output in its original position. The last valid content is saved. */
    updateContent(content: UiNode | { nodes: UiNode[] }): Promise<void>;
  }

  export interface UiOpenControls<T> extends UiView<UiComponentUpdates<T>> {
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
  }

  export interface UiOpenView<T> extends UiOpenControls<T> {
    /** Wait for submission, cancellation or programmatic close (undefined). */
    readonly closed: Promise<UiOpenResult<T> | undefined>;
  }

  export interface UiOpenHandlers<T> {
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
  }

  /** @deprecated Use UiRenderView. */
  export type UiDisplayView = UiRenderView;

  /** @deprecated Use UiOpenView. */
  export type UiInteractiveView<T> = UiOpenView<T>;

  /** @deprecated Use UiOpenView. */
  export type UiLiveHandle<T> = UiOpenView<T>;

  /** @deprecated Use UiOpenControls. */
  export type UiLiveControls<T> = UiOpenControls<T>;

  /** @deprecated Use UiOpenHandlers. */
  export type UiLiveHandlers<T> = UiOpenHandlers<T>;

  /** @deprecated Use UiOpenAction. */
  export type UiLiveAction<T> = UiOpenAction<T>;

  /** @deprecated Use UiOpenResult. */
  export type UiLiveSubmission<T> = UiOpenResult<T>;

  /** @deprecated Use UiShowResult. */
  export type UiSubmission<T> = UiShowResult<T>;

  /** Ask — Hold a read-only conversation about a string input with optional inline Dext references. */
  export function ask(options: { input: string | Ref | readonly Ref[]; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli?: undefined; model?: "sonnet" | "opus" | AgentModelOptions | AgentPiModelOptions } | { input: string | Ref | readonly Ref[]; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "codex"; model?: AgentModelOptions } | { input: string | Ref | readonly Ref[]; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "claude"; model?: "sonnet" | "opus" } | { input: string | Ref | readonly Ref[]; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "deepseek-harness"; model?: { model: string; reasoning?: string } } | { input: string | Ref | readonly Ref[]; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "pi"; model?: AgentPiModelOptions }): Promise<AskResult>;

  /** Plan — Generate an implementation plan and optionally save it in Dext Plan storage. */
  export function plan(options: { input: string | Ref | readonly Ref[]; save?: boolean; location?: "global" | "workspace"; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli?: undefined; model?: "sonnet" | "opus" | AgentModelOptions | AgentPiModelOptions } | { input: string | Ref | readonly Ref[]; save?: boolean; location?: "global" | "workspace"; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "codex"; model?: AgentModelOptions } | { input: string | Ref | readonly Ref[]; save?: boolean; location?: "global" | "workspace"; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "claude"; model?: "sonnet" | "opus" } | { input: string | Ref | readonly Ref[]; save?: boolean; location?: "global" | "workspace"; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "deepseek-harness"; model?: { model: string; reasoning?: string } } | { input: string | Ref | readonly Ref[]; save?: boolean; location?: "global" | "workspace"; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "pi"; model?: AgentPiModelOptions }): Promise<PlanResult>;

  /** Execute Plan — Queue one saved Plan for execution after the current Code turn succeeds. The result acknowledges the queue request. Follow the Plan turn for progress and completion. */
  export function executePlan(options: { planPath: string; planHash: string }): Promise<PlanResult>;

  /** Agent — Run a continuous task from text or Dext references. By default, the selected Agent may modify a trusted workspace. */
  export function agent(options: { input: string | Ref | readonly Ref[]; apply?: boolean; patch?: boolean; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli?: undefined; model?: "sonnet" | "opus" | AgentModelOptions | AgentPiModelOptions } | { input: string | Ref | readonly Ref[]; apply?: boolean; patch?: boolean; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "codex"; model?: AgentModelOptions } | { input: string | Ref | readonly Ref[]; apply?: boolean; patch?: boolean; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "claude"; model?: "sonnet" | "opus" } | { input: string | Ref | readonly Ref[]; apply?: boolean; patch?: boolean; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "deepseek-harness"; model?: { model: string; reasoning?: string } } | { input: string | Ref | readonly Ref[]; apply?: boolean; patch?: boolean; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "pi"; model?: AgentPiModelOptions }): Promise<AgentResult>;

  /** Render Template — Render text from a Dext template. The template declares the fields and the model only supplies their values, so the structure, section order and list markers always come from the template; the rendered output is validated as markdown, text, json, toml or yaml. Use it whenever an API emits a document — notes, reports, changelog entries, scaffolds — instead of concatenating text around an ask result. It returns text only and writes nothing: import Node's fs and write it yourself. */
  export function template(options: { input: string | Ref | readonly Ref[]; source: string; values?: Record<string, unknown>; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli?: undefined; model?: "sonnet" | "opus" | AgentModelOptions | AgentPiModelOptions } | { input: string | Ref | readonly Ref[]; source: string; values?: Record<string, unknown>; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "codex"; model?: AgentModelOptions } | { input: string | Ref | readonly Ref[]; source: string; values?: Record<string, unknown>; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "claude"; model?: "sonnet" | "opus" } | { input: string | Ref | readonly Ref[]; source: string; values?: Record<string, unknown>; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "deepseek-harness"; model?: { model: string; reasoning?: string } } | { input: string | Ref | readonly Ref[]; source: string; values?: Record<string, unknown>; skills?: string | string[]; rules?: string | string[]; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "pi"; model?: AgentPiModelOptions }): Promise<TemplateResult>;

  /** Apply Patch — Apply the patch carried by an AgentResult. A valid AgentResult without a patch is allowed and returns unchanged; malformed patch payloads still throw. */
  export function apply(options: { result: DextResult }): Promise<ApplyResult>;

  /** Run Terminal Command — Run a command in a trusted local workspace and return captured output. The command runs without a confirmation prompt, so a workflow decides what is safe to run. */
  export function terminal(options: { command: string; cwd?: string; env?: Record<string, unknown>; timeout_ms?: number }): Promise<TerminalResult>;

  /** Run Skill — Load and execute a standard SKILL.md from the configured project skill directories. Skill calls are read-only by default. */
  export function skill(options: { skill: string; input: string; apply?: boolean; workspace?: DirectoryReference | DirRef; echo?: boolean; cli?: undefined; model?: "sonnet" | "opus" | AgentModelOptions | AgentPiModelOptions } | { skill: string; input: string; apply?: boolean; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "codex"; model?: AgentModelOptions } | { skill: string; input: string; apply?: boolean; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "claude"; model?: "sonnet" | "opus" } | { skill: string; input: string; apply?: boolean; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "deepseek-harness"; model?: { model: string; reasoning?: string } } | { skill: string; input: string; apply?: boolean; workspace?: DirectoryReference | DirRef; echo?: boolean; cli: "pi"; model?: AgentPiModelOptions }): Promise<SkillResult>;

  export const api: {
    /** api.create — Open the resource creation form. Positional arguments prefill the form. Submit to generate an API, rule or skill, or review a GitHub skill import. Cancel to finish without creating a resource. */
    create(type?: "api" | "rule" | "skill", scope?: "project" | "global", input?: string, echo?: boolean): Promise<AskResult>;
    /** api.refactor — Open the refactor form in a Code conversation. Options prefill the target, scope and instructions. Review current Structure findings before generating a draft. Review the diff and choose Apply or Discard. */
    refactor(options?: { path?: string; input?: string; scope?: "project" | "global"; range?: "single" | "dependencies" | "namespace"; directory?: string; shared?: boolean; mode?: "single" | "split" | "modules"; cleanup?: boolean; echo?: boolean }): Promise<AskResult>;
    /** api.list — List managed resources by type, location and search text. Set modules to include private API modules. */
    list(options?: { type?: "api" | "rule" | "skill" | "mcp"; scope?: "project" | "global"; query?: string; modules?: boolean; echo?: boolean }): Promise<ApiListResult>;
    /** api.check — Check one API path, a namespace or the entire scope. Returns Structure findings and unavailable files. */
    check(options?: { path?: string; namespace?: string; scope?: "project" | "global"; echo?: boolean }): Promise<ApiCheckResult>;
    /** api.references — Find direct and indirect static callers of an API module in one scope. */
    references(options: { path: string; scope?: "project" | "global"; open?: boolean; echo?: boolean }): Promise<ApiReferencesResult>;
    /** api.edit — Review instructions for a saved resource and generate a draft. Choose Apply in the diff to write changes. */
    edit(options: { type?: "api" | "rule" | "skill" | "mcp"; scope?: "project" | "global"; path: string; input?: string; echo?: boolean }): Promise<ApiEditResult>;
    /** api.format — Apply the VS Code formatter to a module or its namespace. Changes stay in the editor for review. */
    format(options: { path: string; scope?: "project" | "global"; range?: "single" | "namespace"; shared?: boolean; echo?: boolean }): Promise<ApiFormatResult>;
    /** api.delete — Confirm the affected files before moving a resource to Trash. Removing an imported Skill removes its whole pack. */
    delete(options: { type?: "api" | "rule" | "skill" | "mcp"; scope?: "project" | "global"; path: string; echo?: boolean }): Promise<ApiDeleteResult>;
    /** api.flow — Inspect static functions and calls without executing a module. */
    flow(options: { path: string; scope?: "project" | "global"; echo?: boolean }): Promise<ApiFlowResult>;
    /** api.verify — Verify a configured MCP server by name or choose one interactively. */
    verify(options?: { mcp?: string; echo?: boolean }): Promise<ApiVerifyResult>;
  };

  export const problems: {
    /** problems.list — List active workspace errors and warnings. */
    list(options?: { path?: string; severity?: "error" | "warning"; source?: string; limit?: number; echo?: boolean }): Promise<ProblemsListResult>;
    /** problems.fix — Review a proposed patch for selected diagnostics and check the result. */
    fix(options?: { ids?: string | string[]; path?: string; severity?: "error" | "warning"; input?: string; echo?: boolean }): Promise<ProblemsFixResult>;
  };

  export const review: {
    /** review.collect — Read pending diff comments without consuming them. */
    collect(options?: { ids?: string | string[]; interactive?: boolean; echo?: boolean }): Promise<ReviewCollectResult>;
    /** review.fix — Review a proposed patch for pending diff comments. */
    fix(options?: { ids?: string | string[]; input?: string; echo?: boolean }): Promise<ReviewFixResult>;
  };

  export const skills: {
    /** skills.list — List installed Skill packs and their available actions. */
    list(options?: { scope?: "project" | "global"; echo?: boolean }): Promise<SkillsListResult>;
    /** skills.check — Compare installed packs with their upstream sources without writing. */
    check(options?: { pack?: string | string[]; scope?: "project" | "global"; echo?: boolean }): Promise<SkillsCheckResult>;
    /** skills.upgrade — Review pack changes and install the approved versions. */
    upgrade(options?: { pack?: string | string[]; scope?: "project" | "global"; echo?: boolean }): Promise<SkillsUpgradeResult>;
    /** skills.install — Confirm and run the installed pack's install.mjs. */
    install(options?: { pack?: string; scope?: "project" | "global"; echo?: boolean }): Promise<SkillsInstallResult>;
    /** skills.update — Confirm and run the installed pack's update.mjs. */
    update(options?: { pack?: string; scope?: "project" | "global"; echo?: boolean }): Promise<SkillsUpdateResult>;
  };

  export const history: {
    /** history.list — List workspace conversation summaries, newest first. */
    list(options?: { query?: string; archived?: boolean; offset?: number; limit?: number; echo?: boolean }): Promise<HistoryListResult>;
    /** history.changes — Inspect recorded changes and available snapshots. */
    changes(options?: { sessionId?: string; turnId?: string; echo?: boolean }): Promise<HistoryChangesResult>;
    /** history.export — Preview Markdown or choose where to save it. */
    export(options?: { sessionId?: string; turnId?: string; save?: boolean; echo?: boolean }): Promise<HistoryExportResult>;
    /** history.summarize — Confirm the transcript range and request a read-only summary. */
    summarize(options?: { sessionId?: string; turnId?: string; echo?: boolean }): Promise<HistorySummarizeResult>;
  };

  /** Interactive questions and read-only output for the current turn. */
  export const ui: {
    /** Create a reusable local motion definition. Pass .build() to the component. */
    motion<K extends keyof UiMotionOptions>(type: K, config: UiMotionOptions[NoInfer<K>]): UiMotion<K>;
    /** Reference a scalar field of the current List record inside itemTemplate. */
    field(name: string): UiFieldReference;
    /** Grid of 1–12 columns, or auto-fit with minColumnWidth in pixels (default 180). Choose one. Use motion.enter and motion.order to animate child entry. */
    Grid<const C extends UiBody[], const I extends string = never>(props: Omit<UiGrid, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiGrid, "children"> & { children: C; id?: NoInfer<I> };
    /** Group children with themed padding, optional border and vertical spacing. */
    Box<const C extends UiBody[], const I extends string = never>(props: Omit<UiBox, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiBox, "children"> & { children: C; id?: NoInfer<I> };
    /** A bordered section with optional description, entry and child update motion. */
    Card<const C extends UiBody[], const I extends string = never>(props: Omit<UiCard, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiCard, "children"> & { children: C; id?: NoInfer<I> };
    /** A named scrolling region. maxHeight is 32–4096 pixels (default 240). In fullscreen forms, outer report regions adapt to the available height. */
    ScrollArea<const C extends UiBody[], const I extends string = never>(props: Omit<UiScrollArea, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiScrollArea, "children"> & { children: C; id?: NoInfer<I> };
    /** A numeric field with optional bounds and step. */
    NumberInput<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiNumberInput, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiNumberInput & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A search field with a clear action. */
    SearchInput<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiSearchInput, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiSearchInput & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A secret field omitted from drafts, change events and history. */
    PasswordInput<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiPasswordInput, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiPasswordInput & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** Browse children or dataSource records. Use motion: "auto" with rowKey for insertions, removals and sorting. Use itemTemplate and ui.field(name) for keyed records. In ui.open, pagination.total triggers queryChange for on-demand browsing. */
    List<const C extends UiBody[], const I extends string = never>(props: Omit<UiList, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiList, "children"> & { children: C; id?: NoInfer<I> };
    /** A collapsible branch. Nest Tree children to create a hierarchy. */
    Tree<const C extends UiBody[], const I extends string = never>(props: Omit<UiTree, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiTree, "children"> & { children: C; id?: NoInfer<I> };
    /** One labelled value. Use motion: "roll" to roll numeric updates. Use variant: "metric" in a responsive Grid for a few headline numbers. The default keeps the label and value on one row when possible. */
    KeyValue<const I extends string = never>(props: Omit<UiKeyValue, "type" | "id"> & { id?: I }): UiKeyValue & { id?: NoInfer<I> };
    /** Page through children locally (pageSize 1–500, default 10). For on-demand pages in ui.open, set total, id and value, supply only the current display children and update value and children together in onEvent. */
    Pagination<const C extends UiBody[], const I extends string = never>(props: Omit<UiPagination, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiPagination, "children"> & { children: C; id?: NoInfer<I> };
    /** Dismissible status message. Inline by default. Use placement: "floating" for a queue in live views. durationMs defaults to 5000 floating or 0 inline. Zero keeps it until dismissed. */
    Toast<const I extends string = never>(props: Omit<UiToast, "type" | "id"> & { id?: I }): UiToast & { id?: NoInfer<I> };
    /** Centered loading state for a content area. Replace it with the result or an error when ready. */
    Loading<const I extends string = never>(props: Omit<UiLoading, "type" | "id"> & { id?: I }): UiLoading & { id?: NoInfer<I> };
    /** Open contextual content from a labelled button. Set motion to none to skip the fade. */
    Popover<const C extends UiBody[], const I extends string = never>(props: Omit<UiPopover, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiPopover, "children"> & { children: C; id?: NoInfer<I> };
    /** Open a side panel from a labelled button. Set motion to drag to drag its heading right to dismiss. Set motion to none to skip the slide. */
    Drawer<const C extends UiBody[], const I extends string = never>(props: Omit<UiDrawer, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiDrawer, "children"> & { children: C; id?: NoInfer<I> };
    /** Loading placeholder with 1–12 lines (default 3). Set motion to none to stop the sweep. */
    Skeleton<const I extends string = never>(props: Omit<UiSkeleton, "type" | "id"> & { id?: I }): UiSkeleton & { id?: NoInfer<I> };
    /** Read-only unified patch of up to 4096 lines. Use inline (default) for a single view or side-by-side for Before and After columns. */
    Diff<const I extends string = never>(props: Omit<UiDiff, "type" | "id"> & { id?: I }): UiDiff & { id?: NoInfer<I> };
    /** Display up to 500 relative paths as folders and files. Does not read files. */
    FileTree<const I extends string = never>(props: Omit<UiFileTree, "type" | "id"> & { id?: I }): UiFileTree & { id?: NoInfer<I> };
    /** Read-only terminal transcript. Does not run commands. */
    TerminalOutput<const I extends string = never>(props: Omit<UiTerminalOutput, "type" | "id"> & { id?: I }): UiTerminalOutput & { id?: NoInfer<I> };
    /** Flexbox container. Defaults to row, stretch, start, no wrap and md spacing. */
    Flex<const C extends UiBody[], const I extends string = never>(props: Omit<UiFlex, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiFlex, "children"> & { children: C; id?: NoInfer<I> };
    /** Size one group of children inside Flex. Basis is auto, pixels or an integer percentage. */
    FlexItem<const C extends UiBody[], const I extends string = never>(props: Omit<UiFlexItem, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiFlexItem, "children"> & { children: C; id?: NoInfer<I> };
    /** A wrapping row. Use compact for inline fields and trailing to align the last child to the end. */
    Toolbar<const C extends UiBody[], const I extends string = never>(props: Omit<UiToolbar, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiToolbar, "children"> & { children: C; id?: NoInfer<I> };
    /** A group of 1–32 tabs. Set motion to shared to connect cards with matching motion.shared keys. Use value for controlled selection, defaultValue for local selection, or a zero-based selected index. */
    Tabs<const C extends UiPanel[], const I extends string = never>(props: Omit<UiTabs, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiTabs, "children"> & { children: C; id?: NoInfer<I> };
    /** One titled panel inside Tabs. */
    Tab<const C extends UiBody[], const I extends string = never>(props: Omit<UiTab, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiTab, "children"> & { children: C; id?: NoInfer<I> };
    /** A collapsible group. Collapsed by default. Use motion: "auto" to animate the height. */
    Disclosure<const C extends UiBody[], const I extends string = never>(props: Omit<UiDisclosure, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiDisclosure, "children"> & { children: C; id?: NoInfer<I> };
    /** Labelled table (32 columns, 500 rows, 4096 cells). Use motion: "auto" and rowKey for row transitions. Use rows or keyed dataSource for local browsing. In ui.open, pagination.total enables on-demand queries and cross-page selection by rowKey. Use queryChange to load pages and selectionChange for selected keys. */
    Table<const I extends string = never>(props: Omit<UiTable, "type" | "id"> & { id?: I }): UiTable & { id?: NoInfer<I> };
    /** Responsive sequence of 1–128 stages. Update items to change progress. See Workflow progress for a complete panel. */
    Steps<const I extends string = never>(props: Omit<UiSteps, "type" | "id"> & { id?: I }): UiSteps & { id?: NoInfer<I> };
    /** Progress from zero to max (default 100). Omit value for indeterminate progress. Set motion to none for a static indicator. */
    Progress<const I extends string = never>(props: Omit<UiProgress, "type" | "id"> & { id?: I }): UiProgress & { id?: NoInfer<I> };
    /** A text label with additional help on focus or hover. */
    Tooltip<const I extends string = never>(props: Omit<UiTooltip, "type" | "id"> & { id?: I }): UiTooltip & { id?: NoInfer<I> };
    /** A single-choice field or a grouped action menu with items and onEvent. Items can show an icon, description and checked state (true, false or mixed). */
    Menu<const I extends string>(props: Omit<UiActionMenu, "type" | "id"> & { id: I }): UiActionMenu & { id: I };
    Menu<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiMenu, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiMenu & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A boolean toggle. */
    Switch<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiSwitch, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiSwitch & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A numeric range control. */
    Slider<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiSlider, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiSlider & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A vertical sequence. Use motion.enter and motion.order to animate child entry. */
    Stack<const C extends UiBody[], const I extends string = never>(props: Omit<UiStack, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiStack, "children"> & { children: C; id?: NoInfer<I> };
    /** A horizontal sequence that wraps by default. */
    Inline<const C extends UiBody[], const I extends string = never>(props: Omit<UiInline, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiInline, "children"> & { children: C; id?: NoInfer<I> };
    /** A titled section. The first section heading is h3 and nested sections increment to h6. */
    Section<const C extends UiBody[], const I extends string = never>(props: Omit<UiSection, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiSection, "children"> & { children: C; id?: NoInfer<I> };
    /** An explicitly empty state. */
    Empty<const I extends string = never>(props: Omit<UiEmpty, "type" | "id"> & { id?: I }): UiEmpty & { id?: NoInfer<I> };
    /** Plain text. Use motion: "shimmer" during ongoing work. */
    Text<const I extends string = never>(props: Omit<UiText, "type" | "id"> & { id?: I }): UiText & { id?: NoInfer<I> };
    /** Read-only Markdown with inert links, images and raw HTML. */
    Markdown<const I extends string = never>(props: Omit<UiMarkdown, "type" | "id"> & { id?: I }): UiMarkdown & { id?: NoInfer<I> };
    /** Display a local PNG, JPEG, GIF, WebP or BMP from the workspace or Dext attachments. */
    Image<const I extends string = never>(props: Omit<UiImage, "type" | "id"> & { id?: I }): UiImage & { id?: NoInfer<I> };
    /** Play a local MP4, WebM or OGV with native controls. Codec support depends on the Webview. */
    Video<const I extends string = never>(props: Omit<UiVideo, "type" | "id"> & { id?: I }): UiVideo & { id?: NoInfer<I> };
    /** Draw up to 512 shapes in order. Dimensions are 1–2048 pixels. Colors are #RRGGBB or #RRGGBBAA. */
    Canvas<const I extends string = never>(props: Omit<UiCanvas, "type" | "id"> & { id?: I }): UiCanvas & { id?: NoInfer<I> };
    /** Editable text or code for ui.show and ui.open. Text wraps by default. Code shows line numbers and uses language for highlighting. Returns a string. */
    Editor<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiEditor, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiEditor & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** Inline code with literal text. */
    Code<const I extends string = never>(props: Omit<UiCode, "type" | "id"> & { id?: I }): UiCode & { id?: NoInfer<I> };
    /** Preformatted code with literal text. Script output keeps its copy control disabled. */
    CodeBlock<const I extends string = never>(props: Omit<UiCodeBlock, "type" | "id"> & { id?: I }): UiCodeBlock & { id?: NoInfer<I> };
    /** A thematic break with no additional fields. */
    Separator(props?: Omit<UiSeparator, "type">): UiSeparator;
    /** A visible label. Pulse motion applies only to in_progress. */
    Badge<const I extends string = never>(props: Omit<UiBadge, "type" | "id"> & { id?: I }): UiBadge & { id?: NoInfer<I> };
    /** A read-only busy indicator. */
    Spinner<const I extends string = never>(props: Omit<UiSpinner, "type" | "id"> & { id?: I }): UiSpinner & { id?: NoInfer<I> };
    /** Feedback message. Use check on success or shake on error for one-shot motion. */
    Alert<const I extends string = never>(props: Omit<UiAlert, "type" | "id"> & { id?: I }): UiAlert & { id?: NoInfer<I> };
    /** A list of process rows. */
    Trace<const C extends UiTraceLine[], const I extends string = never>(props: Omit<UiTrace, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiTrace, "children"> & { children: C; id?: NoInfer<I> };
    /** A process row. A standalone root row is supported for compatibility. */
    TraceLine<const C extends UiTraceLineChild[], const I extends string = never>(props: Omit<UiTraceLine, "type" | "children" | "id"> & { children: C; id?: I }): Omit<UiTraceLine, "children"> & { children: C; id?: NoInfer<I> };
    /** A decorative icon for a process row. */
    TraceIcon<const I extends string = never>(props: Omit<UiTraceIcon, "type" | "id"> & { id?: I }): UiTraceIcon & { id?: NoInfer<I> };
    /** The title of a process row. */
    TraceTitle<const I extends string = never>(props: Omit<UiTraceTitle, "type" | "id"> & { id?: I }): UiTraceTitle & { id?: NoInfer<I> };
    /** A description for a process row. */
    TraceDescription<const I extends string = never>(props: Omit<UiTraceDescription, "type" | "id"> & { id?: I }): UiTraceDescription & { id?: NoInfer<I> };
    /** A single-line text field. */
    Input<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiInput, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiInput & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A multiline text field. */
    Textarea<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiTextarea, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiTextarea & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** Choose one option from a dropdown. */
    Select<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiSelect, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiSelect & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** Choose multiple options from a dropdown. */
    MultiSelect<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiMultiSelect, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiMultiSelect & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** Choose one radio option. */
    RadioGroup<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiRadioGroup, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiRadioGroup & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** Choose multiple options. */
    CheckboxGroup<const N extends string, R extends boolean = true, H extends boolean = false, D extends boolean = false, const I extends string = never>(props: Omit<UiCheckboxGroup, "type" | "name" | "id" | "required" | "hidden" | "disabled"> & { name: N; id?: I; required?: R; hidden?: H; disabled?: D }): UiCheckboxGroup & { name: N; id?: NoInfer<I>; required?: NoInfer<R>; hidden?: NoInfer<H>; disabled?: NoInfer<D> };
    /** A body action or footer submit button. Text actions use a light ripple. Ghost and icon-only buttons use state colors. Set motion to ripple to request it explicitly. With iconOnly, the label remains its accessible name. Use action cancel to dismiss. The danger variant changes appearance only. */
    Button<const A extends string, const I extends string = never>(props: Omit<UiButton, "type" | "action" | "id"> & { action: A; id?: I }): UiButton & { action: A; id?: NoInfer<I> };
    /** A modal form for ui.show or ui.open. Set motion to none to disable entry, exit and content motion. Optional collapsible title, help, metaId (Text) and summaryId (Inline with Text or Badge). */
    Dialog<const C extends UiBody[], const F extends UiButton[] = [(Omit<UiButton, "id"> & { id?: never; action: "submit" })]>(props: Omit<UiSurface, "type" | "children" | "footer" | "motion"> & { motion?: UiDialogMotionConfig; children: C; footer?: F }): Omit<UiSurface, "children" | "footer"> & { type: "Dialog"; children: C; footer?: F };
    /** An inline form for ui.show or ui.open. Set motion to none to disable content motion. Use metaId for title metadata (Text) and summaryId for an Inline of Text or Badge that remains visible when collapsed. */
    Form<const C extends UiBody[], const F extends UiButton[] = [(Omit<UiButton, "id"> & { id?: never; action: "submit" })]>(props: Omit<UiSurface, "type" | "children" | "footer" | "motion"> & { motion?: UiFormMotionConfig; children: C; footer?: F }): Omit<UiSurface, "children" | "footer"> & { type: "Form"; children: C; footer?: F };
    List<const I extends string = never>(props: Omit<UiDataList, "type" | "id"> & { id?: I }): UiDataList & { id?: NoInfer<I> };
    Text(props: Omit<UiTemplateNode<UiText>, "type">): UiTemplateNode<UiText>;
    Markdown(props: Omit<UiTemplateNode<UiMarkdown>, "type">): UiTemplateNode<UiMarkdown>;
    Badge(props: Omit<UiTemplateNode<UiBadge>, "type">): UiTemplateNode<UiBadge>;
    Code(props: Omit<UiTemplateNode<UiCode>, "type">): UiTemplateNode<UiCode>;
    CodeBlock(props: Omit<UiTemplateNode<UiCodeBlock>, "type">): UiTemplateNode<UiCodeBlock>;
    KeyValue(props: Omit<UiTemplateNode<UiKeyValue>, "type">): UiTemplateNode<UiKeyValue>;
    Alert(props: Omit<UiTemplateNode<UiAlert>, "type">): UiTemplateNode<UiAlert>;
    Disclosure(props: Omit<UiTemplateNode<UiDisclosure>, "type">): UiTemplateNode<UiDisclosure>;
    Stack(props: Omit<UiTemplateNode<UiStack>, "type">): UiTemplateNode<UiStack>;
    Inline(props: Omit<UiTemplateNode<UiInline>, "type">): UiTemplateNode<UiInline>;
    Box(props: Omit<UiTemplateNode<UiBox>, "type">): UiTemplateNode<UiBox>;
    Card(props: Omit<UiTemplateNode<UiCard>, "type">): UiTemplateNode<UiCard>;
    Section(props: Omit<UiTemplateNode<UiSection>, "type">): UiTemplateNode<UiSection>;
    Flex(props: Omit<UiTemplateNode<UiFlex>, "type">): UiTemplateNode<UiFlex>;
    FlexItem(props: Omit<UiTemplateNode<UiFlexItem>, "type">): UiTemplateNode<UiFlexItem>;
    Grid(props: Omit<UiTemplateNode<UiGrid>, "type">): UiTemplateNode<UiGrid>;
    /** ui.show — wait for a single action, with values inferred from named controls. Set notify: true to request a response reminder. */
    show<const T extends UiSurface>(view: T): Promise<UiShowResult<T>>;
    show(view: UiSurface): Promise<UiShowResult>;
    /** ui.open — open an interactive form or dialog. Set notify: true to request a response reminder. Await view.closed to keep it active. */
    open<const T extends UiSurface>(view: T, handlers?: UiOpenHandlers<T>): Promise<UiOpenView<T>>;
    /** Append a display. Update the same output until this run ends. */
    render(node: UiNode): Promise<UiRenderView>;
    /** ui.select — Request select interaction and wait for the user's response. */
    select(options: { label: string; options: string[]; multiple?: boolean; placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiSelectResult>;
    /** ui.radio — Request radio interaction and wait for the user's response. */
    radio(options: {
      label: string;
      options: string[];
      allowCustom?: boolean;
      /** @deprecated Use allowCustom. */
      allow_custom?: boolean;
      customPlaceholder?: string;
      /** @deprecated Use customPlaceholder. */
      custom_placeholder?: string;
      presentation?: "inline" | "dialog"
    }): Promise<UiRadioResult>;
    /** ui.checkbox — Request checkbox interaction and wait for the user's response. */
    checkbox(options: {
      label: string;
      options: string[];
      allowCustom?: boolean;
      /** @deprecated Use allowCustom. */
      allow_custom?: boolean;
      customPlaceholder?: string;
      /** @deprecated Use customPlaceholder. */
      custom_placeholder?: string;
      presentation?: "inline" | "dialog"
    }): Promise<UiCheckboxResult>;
    /** ui.input — Request input interaction and wait for the user's response. */
    input(options: { label: string; placeholder?: string; multiline?: boolean; presentation?: "inline" | "dialog" }): Promise<UiInputResult>;
    /** ui.confirm — Request confirm interaction and wait for the user's response. */
    confirm(options: {
      message: string;
      confirmLabel?: string;
      /** @deprecated Use confirmLabel. */
      confirm_label?: string;
      cancelLabel?: string;
      /** @deprecated Use cancelLabel. */
      cancel_label?: string;
      onCancel?: "return" | "abort";
      /** @deprecated Use onCancel. */
      on_cancel?: "return" | "abort";
      presentation?: "inline" | "dialog"
    }): Promise<UiConfirmResult>;
    /** ui.alert — Request alert interaction and wait for the user's response. */
    alert(options: {
      message: string;
      acknowledgeLabel?: string;
      /** @deprecated Use acknowledgeLabel. */
      acknowledge_label?: string;
      presentation?: "inline" | "dialog"
    }): Promise<UiAlertResult>;
    /** ui.form — Request form interaction and wait for the user's response. */
    form(options: {
      title: string;
      fields: UiField[];
      description?: string;
      submitLabel?: string;
      /** @deprecated Use submitLabel. */
      submit_label?: string;
      cancelLabel?: string;
      /** @deprecated Use cancelLabel. */
      cancel_label?: string;
      showCancel?: boolean;
      /** @deprecated Use showCancel. */
      show_cancel?: boolean;
      actions?: UiAction[];
      onCancel?: "return" | "abort";
      /** @deprecated Use onCancel. */
      on_cancel?: "return" | "abort";
      presentation?: "inline" | "dialog"
    }): Promise<UiFormResult>;
    /** ui.render — Append display components to Output. Lists and tables support local browsing during execution and in History. Returns a UiRenderView. Call updateComponent(id, patch) or updateContent(content) during this run to update the original output. */
    render(options: { nodes: UiNode[] }): Promise<UiRenderView>;
  };

  /** Construct references locally. Only resolve reads from the editor or storage. */
  export const ref: {
    /** Workspace path or file URI, optionally ending in #L1,1-L3,1. */
    file(path: string): FileRef;
    dir(path: string): DirectoryReference;
    attachment(path: string): AttachmentRef;
    selection(): { kind: "selection" };
    activeFile(): { kind: "activeFile" };
    symbol(name: string): { kind: "symbol"; name: string };
    snapshot(source: string): ReviewRef | OutputRef;
    isRef(value: unknown): value is Ref;
    /** Find readable chips in text, in source order, without I/O. */
    parse(text: string): RefOccurrence[];
    /** Preserve order and duplicates. A failed read rejects with its index. */
    resolve(input: DirectoryReference): Promise<DirRef[]>;
    resolve(input: FileRef | AttachmentRef): Promise<(CodeRef | MediaRef)[]>;
    resolve(input: Exclude<ContextReference, FileRef>): Promise<CodeRef[]>;
    resolve(input: string | Ref | readonly Ref[]): Promise<ResolvedRef[]>;
  };

  /**
   * `mcp.<server>.<tool>` — call a configured MCP tool. Servers and tools are
   * configured per project, so the proxy is declared by index signature.
   */
  export const mcp: { [server: string]: { [tool: string]: (options?: Record<string, unknown>) => Promise<McpRawResult> } };
}
