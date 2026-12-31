import { parse, type Expression, type ObjectExpression, type SpreadElement } from "acorn";
import { patchDisplay } from "../../../shared/ui/components/liveComponents.js";
import { composeUiForm, type UiBody, type UiSurface } from "../../../shared/ui/contracts/uiComposition.js";
import { uiViewResultSchema, type UiNode, type UiTab } from "../../../shared/ui/contracts/uiView.js";
import { ui, UI_COMPONENTS } from "../../../shared/ui/api/uiComponents.js";
import { repairReport } from "./reportExamples.js";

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
  Stack: ui.Stack({ gap: "md", motion: { enter: "fade", order: "stagger" }, children: badges() }),
  Inline: ui.Inline({ gap: "sm", wrap: true, children: badges() }),
  Flex: ui.Flex({ direction: "row", gap: 12, align: "center", justify: "space-between", wrap: true, children: badges() }),
  FlexItem: ui.FlexItem({ grow: 1, shrink: 1, basis: "60%", children: [ui.Box({ padding: "sm", border: true, children: notes() })] }),
  Grid: ui.Grid({ columns: 2, gap: "sm", motion: { enter: "fade", order: "stagger" }, children: ["Windows", "Linux", "macOS", "Web"].map(title =>
    ui.Card({ title, children: [ui.Badge({ text: "Ready", status: "completed" })] })) }),
  Box: ui.Box({ padding: "md", gap: "sm", border: true, children: badges() }),
  Card: ui.Card({ title: "Build 142", motion: { enter: "fadeUp" }, description: "Desktop · main", children: [ui.Progress({ label: "Checks", value: 72 })] }),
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
  Text: ui.Text({ text: "Ready to deploy", tone: "info", motion: { enter: { effect: "reveal" } } }),
  Markdown: ui.Markdown({ source: "**Build complete**\n\n- Checks passed\n- Ready to review" }),
  Code: ui.Code({ text: "npm run build" }),
  CodeBlock: ui.CodeBlock({ code: "const targets = ['desktop', 'web'];\nconsole.log(targets);" }),
  KeyValue: ui.KeyValue({ label: "Branch", value: "main" }),
  List: ui.List({
    rowKey: "id",
    dataSource: [
      { id: 1, title: "Build", content: "**Passed** on all platforms.", passed: true },
      { id: 2, title: "Tests", content: "One **timeout**.", passed: false },
      { id: 3, title: "Lint", content: "No warnings.", passed: true }
    ],
    itemTemplate: ui.Disclosure({ title: ui.field("title"), children: [ui.Markdown({ source: ui.field("content") })] })
  }),
  Table: ui.Table({ id: "builds", label: "Build durations", searchable: true, rowKey: "id", selectable: true,
    columns: [{ key: "target", title: "Platform" }, { key: "seconds", title: "Seconds", sortable: true }],
    pagination: { pageSize: 10 },
    dataSource: ["Windows", "macOS", "Linux"].flatMap((os, i) =>
      ["x64", "arm64"].flatMap((arch, j) => ["Debug", "Release"].map((build, k) => ({
        id: [os, arch, build].join("-"), target: [os, arch, build].join(" · "), seconds: 48 - i * 9 + j * 4 + k * 18
      })))) }),
  Tree: ui.Tree({ id: "tree", title: "Pipeline", open: true, selectable: true, children: tasks() }),
  Badge: ui.Badge({ text: "Passed", status: "completed" }),
  Steps: ui.Steps({ items: [
    { title: "Prepare", status: "completed" }, { title: "Build", status: "completed" },
    { title: "Test", status: "in_progress" }, { title: "Review", status: "pending" },
    { title: "Package", status: "pending" }, { title: "Release", status: "pending" }
  ] }),
  Progress: ui.Progress({ id: "build", label: "Build progress", value: 0, max: 100,
    motion: { update: { effect: "advance", durationMs: 800, ease: "easeOut" } } }),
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
  "Run summary": {
    description: "Lead with the outcome. Keep the three comparable numbers together and the artifact path selectable.",
    surface: ui.Section({ title: "Desktop build ready", description: "Release 1.8.2 · Windows x64", children: [
      ui.Inline({ gap: "lg", children: [
        ui.KeyValue({ label: "Built", value: 12, variant: "metric" }),
        ui.KeyValue({ label: "Cached", value: 8, variant: "metric" }),
        ui.KeyValue({ label: "Duration", value: "43 s", variant: "metric" })
      ] }),
      ui.Inline({ children: [ui.Text({ text: "Artifact", tone: "muted" }), ui.Code({ text: "dist/desktop-1.8.2-win-x64.zip" })] })
    ] })
  },
  "Repair report": {
    description: "Compare original, candidate and saved results. Open the investigation or the exact regression cases independently.",
    surface: repairReport(false)
  },
  "Diagnostic review": {
    description: "Partial success. Put unresolved failures first and explain omissions without implying a pass.",
    surface: ui.Section({ title: "2 of 6 findings resolved", children: [
      ui.Alert({ tone: "warning", text: "Release blocked by a failing export test. Saved fixes are intact." }),
      ui.List({ children: [
        ui.Disclosure({ title: "Export drops the header", meta: "Failed", open: true, children: [
          ui.Code({ text: "src/export/csv.py:42" }),
          ui.Text({ text: "An empty batch produced a blank file. Restore the header write and rerun the CSV suite." })
        ] }),
        ui.Disclosure({ title: "Overwrite an existing file", meta: "Review needed", children: [
          ui.Code({ text: "src/export/paths.py:96" }),
          ui.Text({ text: "Confirm the overwrite policy with the owner before applying the patch." })
        ] }),
        ui.Disclosure({ title: "Streaming export", meta: "No regression record", children: [
          ui.Code({ text: "src/export/stream.py:23" }),
          ui.Text({ text: "The saved run contains no test log. Run the streaming suite before approval." })
        ] }),
        ui.Disclosure({ title: "Legacy CSV adapter", meta: "Skipped", children: [
          ui.Code({ text: "generated/legacy.py:80" }),
          ui.Text({ text: "Generated source. Update the generator before rebuilding this adapter." })
        ] })
      ] })
    ] })
  },
  "Verification results": {
    description: "Keep the unsuccessful case visible. Compare suites, then search or page through individual checks.",
    surface: ui.Section({ title: "11 of 12 checks passed", children: [
      ui.Alert({ tone: "error", text: "Windows restore timed out after 30 s. Check the cache service and rerun that case." }),
      ui.Table({ label: "Platform checks", columns: ["Platform", "Check", "Result"], searchable: true, pagination: { pageSize: 10 },
        rows: ["Windows", "macOS", "Linux"].flatMap(os => ["Restore", "Build", "Test", "Package"].map(step =>
          [os, step, os === "Windows" && step === "Restore" ? "Timeout" : "Passed"])) })
    ] })
  },
  "Recover a run": {
    description: "Identify the last safe checkpoint and offer a bounded retry. This example only collects the decision.",
    surface: ui.Form({ title: "Upload failed", children: [
      ui.Alert({ tone: "error", text: "The registry is offline. Nothing was published." }),
      ui.Text({ text: "Reconnect to the VPN. Retry uploads the verified archive without rebuilding it." }),
      ui.Code({ text: "dist/desktop-1.8.2-win-x64.zip" })
    ], footer: [
      ui.Button({ action: "cancel", label: "Close", variant: "ghost" }),
      ui.Button({ action: "retry", label: "Retry upload", variant: "primary" })
    ] })
  },
  "Simple result": {
    description: "One useful fact and its location fit on a wrapping line.",
    surface: ui.Inline({ gap: "md", children: [ui.Text({ text: "Snapshot saved" }), ui.Code({ text: "reports/baseline.json" })] })
  },
  "Empty result": {
    description: "Explain the empty scope and a next step. Omit the empty table and browsing controls.",
    surface: ui.Empty({ text: "No staged files. Stage a change to start the review." })
  },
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
          ui.Text({ text: "Integration tests" }), ui.Badge({ text: "Running", status: "in_progress" })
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
          ui.Text({ text: "The pool is shared by all build tasks. Peak memory may increase." }),
          ui.Table({ label: "Verification", columns: ["Check", "Result"],
            rows: [["Types", "Passed"], ["Unit tests", "36 passed"], ["Peak memory", "Not measured"]] })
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
    surface: ui.Dialog({ title: "Discard changes?", notify: true, children: [
      ui.Text({ text: "Unsaved edits in two files will be lost." })
    ], footer: [
      ui.Button({ action: "cancel", label: "Keep editing", variant: "ghost" }),
      ui.Button({ action: "discard", label: "Discard changes", variant: "danger" })
    ] })
  }
} satisfies Record<string, { description: string; surface: UiSurface | UiBody }>;

function buildStages() {
  return ["Check sources", "Run tests", "Publish report"].map((title, index) =>
    ui.Card({ title, children: [ui.Badge({ text: ["Passed", "Running", "Waiting"][index]! })] }));
}

export const motionExamples = {
  "Spring card": {
    description: "Adjust the distance, duration and bounce. Hover the card for a separate lift.",
    surface: ui.Form({ title: "Review", children: [
      ui.Card({ title: "Check complete", motion: {
        enter: { effect: "fadeUp", durationMs: 520, distance: 20, ease: "spring", bounce: .34 },
        hover: { effect: "lift", distance: 3 }
      }, children: [ui.Text({ text: "No issues found." })] })
    ], footer: [] })
  },
  "Text reveal": {
    description: "Reveal the complete, selectable label without typing one character at a time.",
    surface: ui.Form({ title: "Report", children: [
      ui.Text({ text: "All checks passed", motion: { enter: { effect: "reveal", durationMs: 460 } } })
    ], footer: [] })
  },
  "Count up": {
    description: "Update repeatedly. Copy always uses the latest value.",
    surface: ui.Form({ title: "Tests", children: [
      ui.KeyValue({ label: "Passed", variant: "metric", id: "count", value: 48, motion: { update: { effect: "count", durationMs: 480 } } })
    ], footer: [] })
  },
  "Draw check": {
    description: "Draw a check once for a successful result.",
    surface: ui.Form({ title: "Build", children: [
      ui.Alert({ tone: "success", text: "Build passed.", motion: { success: { effect: "check", durationMs: 440 } } })
    ], footer: [] })
  },
  "Grid wave": {
    description: "Expand from the center of the visible grid. Resize the preview to change the tracks.",
    surface: ui.Form({ title: "Stages", children: [
      ui.Grid({ columns: 3, motion: { enter: { effect: "scaleIn", scale: .8, durationMs: 340 }, order: "grid", from: "center", staggerMs: 100 },
        children: ["Read", "Plan", "Build", "Test", "Check", "Ship"].map(text => ui.Badge({ text })) })
    ], footer: [] })
  },
  "Timed stages": {
    description: "Each start time is measured from the start of the group.",
    surface: ui.Form({ title: "Checks", children: [
      ui.Stack({ motion: { timeline: [
        { id: "types", atMs: 0, enter: { effect: "fadeUp" } },
        { id: "tests", atMs: 240, enter: { effect: "slideRight", distance: 16 } }
      ] }, children: [ui.Text({ id: "types", text: "Types passed" }), ui.Text({ id: "tests", text: "Tests passed" })] })
    ], footer: [] })
  },
  "Custom frames": {
    description: "A short overshoot ending at the normal size.",
    surface: ui.Form({ title: "Ready", children: [
      ui.Card({ title: "Review ready", motion: { enter: { effect: "keyframes", durationMs: 420, frames: [
        { offset: 0, opacity: 0, scale: .94 }, { offset: .7, opacity: 1, scale: 1.02 }, { offset: 1, opacity: 1, scale: 1 }
      ] } }, children: [ui.Text({ text: "Open the report to see details." })] })
    ], footer: [] })
  },
  "Stagger in": {
    description: "Replay the grid to see work stages arrive in reading order. Change from to center or last.",
    surface: ui.Form({ title: "Build stages", children: [
      ui.Grid({ motion: { enter: "fadeUp", order: "stagger", from: "first" }, children: buildStages() })
    ], footer: [] })
  },
  "Timeline": {
    description: "Each stage starts when the preceding animation finishes. Replay to review the sequence.",
    surface: ui.Form({ title: "Build stages", children: [
      ui.Stack({ motion: { enter: "fadeUp", order: "sequence" }, children: buildStages() })
    ], footer: [] })
  },
  "Parallel entry": {
    description: "Reveal related metrics together. No action or data update waits for the animation.",
    surface: ui.Form({ title: "Summary", children: [
      ui.Grid({ motion: { enter: "scaleIn", order: "parallel" }, children: [
        ui.KeyValue({ label: "Files", value: 36, variant: "metric" }),
        ui.KeyValue({ label: "Checks", value: 128, variant: "metric" })
      ] })
    ], footer: [] })
  },
  "Button feedback": {
    description: "Compare default feedback, a custom press and a static action. Use the same control with a pointer or keyboard.",
    surface: ui.Form({ title: "Button feedback", children: [ui.Toolbar({ label: "Compare feedback", children: [
      ui.Button({ action: "default", label: "Default" }),
      ui.Button({ action: "explicit", label: "Ripple", motion: "ripple" }),
      ui.Button({ action: "custom", label: "Custom press", motion: { press: { effect: "press", durationMs: 140 } } }),
      ui.Button({ action: "static", label: "Static", motion: "none" }),
      ui.Button({ action: "copy", label: "Copy", icon: "copy", iconOnly: true }),
      ui.Button({ action: "building", label: "Building", loading: true })
    ] })], footer: [] })
  },
  "Ripple button": {
    description: "Press the button or activate it with Enter or Space. Focus remains on the action.",
    surface: ui.Form({ title: "Actions", children: [
      ui.Button({ action: "preview", label: "Preview report", variant: "primary", motion: "ripple" })
    ], footer: [] })
  },
  "Success check": {
    description: "Replay a one-time confirmation with a readable result.",
    surface: ui.Form({ title: "Validation", children: [
      ui.Alert({ text: "All checks passed.", tone: "success", motion: "check" })
    ], footer: [] })
  },
  "Error shake": {
    description: "Briefly draw attention to a blocking error. Leave the recovery instruction visible.",
    surface: ui.Form({ title: "Validation", children: [
      ui.Alert({ text: "Choose a target before continuing.", tone: "error", motion: "shake" })
    ], footer: [] })
  },
  "Skeleton sweep": {
    description: "Reserve the expected space while loading. Use motion none for a static placeholder.",
    surface: ui.Form({ title: "Report", children: [
      ui.Skeleton({ label: "Loading report", lines: 3, motion: "auto" })
    ], footer: [] })
  },
  "Tab switch": {
    description: "Select a tab by clicking it or using the arrow keys.",
    surface: ui.Form({ title: "Changes", children: [ui.Tabs({ label: "Review", motion: "auto", children: [
      ui.Tab({ title: "Files", children: notes() }),
      ui.Tab({ title: "Checks", children: [ui.Text({ text: "All checks passed." })] })
    ] })], footer: [] })
  },
  "Shared card": {
    description: "Switch between Overview and Details. The report card moves between panels using the same shared key.",
    surface: ui.Form({ title: "Build", children: [ui.Tabs({ label: "Report", motion: "shared", children: [
      ui.Tab({ title: "Overview", children: [
        ui.Card({ title: "Test report", motion: { shared: "report" }, children: [ui.Text({ text: "128 tests" })] })
      ] }),
      ui.Tab({ title: "Details", children: [
        ui.KeyValue({ label: "Target", value: "Windows" }),
        ui.Card({ title: "Test report", motion: { shared: "report" }, children: [
          ui.Text({ text: "128 tests" }), ui.Badge({ text: "All passed", tone: "success" })
        ] })
      ] })
    ] })], footer: [] })
  },
  "Drag drawer": {
    description: "Drag the heading right by one third to close. A shorter drag snaps back. Close and Escape also work.",
    surface: ui.Form({ title: "Changes", children: [
      ui.Drawer({ label: "Changed files", motion: "drag", children: notes() })
    ], footer: [] })
  },
  "Dialog entry": {
    description: "Open the dialog to see its entrance and backdrop. Escape restores focus immediately as the dialog fades out.",
    surface: ui.Dialog({ title: "Save settings?", motion: "auto", children: notes(), footer: footer() })
  },
  "Toast message": {
    description: "A short message slides in and stays readable. Dismiss it to see the exit, then replay to show it again.",
    surface: ui.Form({ title: "Settings", children: [ui.Toast({ text: "Settings saved", tone: "success", motion: "auto" })], footer: [] })
  },
  "Toast queue": {
    description: "Three messages fit at once. Hover or focus a message to pause it. Dismiss one to reveal the next.",
    surface: ui.Form({ title: "Export", children: [ui.Stack({ children: [
      ui.Text({ text: "Report exported. Notifications appear at the top right." }),
      ...["Report saved", "Charts exported", "Archive created", "Link copied"].map(text =>
        ui.Toast({ text, tone: "success", placement: "floating" }))
    ] })], footer: [] })
  },
  "Number roll": {
    description: "Update the value to roll a metric in the direction of change.",
    surface: ui.Form({ title: "Build", children: [
      ui.KeyValue({ id: "checks", label: "Checks passed", value: 98, variant: "metric", motion: "roll" })
    ], footer: [] })
  },
  "List changes": {
    description: "Update the list to insert, remove and move keyed items in one revision.",
    surface: ui.Form({ title: "Build queue", children: [ui.List({
      id: "queue", motion: "auto", rowKey: "id", itemTemplate: ui.Text({ text: ui.field("title") }),
      dataSource: [{ id: 1, title: "Linux" }, { id: 2, title: "Windows" }, { id: 3, title: "macOS" }]
    })], footer: [] })
  },
  "Table sort": {
    description: "Sort by duration to follow each platform as its row changes position.",
    surface: ui.Form({ title: "Timings", children: [ui.Table({
      label: "Build durations", motion: "auto", rowKey: "id",
      columns: [{ key: "id", title: "Platform" }, { key: "seconds", title: "Seconds", sortable: true }],
      dataSource: [{ id: "Linux", seconds: 58 }, { id: "Windows", seconds: 72 }, { id: "macOS", seconds: 34 }]
    })], footer: [] })
  },
  "Expand details": {
    description: "Toggle the summary to expand the content in place.",
    surface: ui.Form({ title: "Review", children: [
      ui.Disclosure({ title: "Changed files", motion: "auto", children: notes() })
    ], footer: [] })
  },
  "Popover reveal": {
    description: "Open the details and press Escape to dismiss the anchored panel.",
    surface: ui.Form({ title: "Changes", children: [{ ...examples.Popover, motion: { enter: { effect: "fadeUp", durationMs: 320 } } }], footer: [] })
  },
  "Drawer slide": {
    description: "Open the report to slide it in from the right edge. Close it or press Escape to slide it out.",
    surface: ui.Form({ title: "Build", children: [{ ...examples.Drawer, motion: "auto" }], footer: [] })
  },
  Shimmer: {
    description: "Use one moving highlight on a short task label. Set motion to none when work stops.",
    surface: ui.Form({ title: "Review", children: [ui.Text({ id: "task", text: "Analyzing dependencies…", motion: "shimmer" })], footer: [] })
  },
  Pulse: {
    description: "Draw attention to one active status. Pulse stops when the badge leaves in_progress.",
    surface: ui.Form({ title: "Deployment", children: [ui.Badge({ id: "build", status: "in_progress", text: "Building", motion: "pulse" })], footer: [] })
  },
  "Progress advance": {
    description: "Adjust durationMs, ease or the target value in updateComponent.",
    surface: examples.Progress,
    update: { value: 64 }
  },
  Spin: {
    description: "Use Spinner for a short inline wait or Loading for an empty content area.",
    surface: ui.Form({ title: "Workspace", children: [ui.Spinner({ label: "Reading settings…", motion: { active: { effect: "spin", durationMs: 900 } } })], footer: [] })
  },
  Sweep: {
    description: "Omit value when the total is unknown. Switch to real numbers as soon as a total is available.",
    surface: ui.Form({ title: "Scan", children: [ui.Progress({ id: "scan", label: "Indexing files" })], footer: [] })
  },
  "Fade up & highlight": {
    description: "Introduce a new card once. Update a child to briefly highlight its card and ease the progress bar forward.",
    surface: ui.Form({ title: "Lint", children: [
      ui.Card({ title: "Review", motion: { enter: "fadeUp", update: "highlight" }, children: [
        ui.Progress({ id: "review", label: "Reviewed batches", value: 3, max: 10 })
      ] })
    ], footer: [] })
  },
  "Step transition": {
    description: "Update the stage statuses together. Keep titles stable to move the emphasis without rebuilding the steps.",
    surface: ui.Form({ title: "Release", children: [ui.Steps({ id: "stages", motion: { update: { effect: "advance", durationMs: 480 } }, items: [
      { title: "Build", status: "completed" }, { title: "Test", status: "in_progress" }, { title: "Ship", status: "pending" }
    ] })], footer: [] })
  }
} satisfies Record<string, { description: string; surface: UiSurface | UiNode; update?: { value: number } }>;

export const galleryGroups = { ...compositions, ...motionExamples };
export type ExampleName = GalleryName | keyof typeof galleryGroups;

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
  Motion: Object.keys(motionExamples) as (keyof typeof motionExamples)[],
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
      : Array.isArray(value) && value.every(item => JSON.stringify(item).length <= 96)
      ? "[\n" + value.map(item => nested + "  " + JSON.stringify(item)).join(",\n") + "\n" + nested + "]"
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
        component, ui.Badge({ text: "Building", status: "in_progress", motion: "pulse" }), ui.Badge({ text: "Queued", status: "pending" }),
        ui.Badge({ text: "Waiting", status: "waiting" }), ui.Badge({ text: "Failed", status: "failed" })
      ] });
    case "Alert": case "Toast":
      return ui.Stack({ gap: "md", children: [
        { ...component, tone: "info", text: "Checking the release." },
        { ...(component.type === "Alert" ? { ...component, motion: "check" as const } : component), tone: "success", text: "All tests passed." },
        { ...component, tone: "warning", text: "Two checks need attention." },
        { ...(component.type === "Alert" ? { ...component, motion: "shake" as const } : component), tone: "error", text: "Build failed. Review the log and retry." }
      ] });
    default: return component;
  }
}

export function galleryExample(name: ExampleName, zh = false): string {
  if (name === "Progress" || name === "Progress advance") {
    const { surface, update } = motionExamples["Progress advance"];
    return 'import { ui } from "dext";\n\nconst view = await ui.render(' + expression(surface) +
      ');\nawait view.updateComponent("' + surface.id + '", { value: ' + update.value + ' });';
  }
  const component = isGalleryName(name) ? examples[name] : name === "Repair report" && zh ? repairReport(true) : galleryGroups[name].surface;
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
  const handlers = Object.hasOwn(motionExamples, name) ? "{ onEvent() {} }" : OPEN_EVENTS;
  const snippet = mode === "open"
    ? "await (await ui.open(" + body + ", " + handlers + ")).closed;"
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
  // Accept one literal patch to a single rendered component. Never evaluate the script.
  if (body.length === 3 && statement?.type === "VariableDeclaration" && statement.kind === "const" && statement.declarations.length === 1) {
    const variable = statement.declarations[0]!;
    const render = variable.init?.type === "AwaitExpression" ? variable.init.argument : undefined;
    const last = body[2];
    const update = last?.type === "ExpressionStatement" && last.expression.type === "AwaitExpression" ? last.expression.argument : undefined;
    if (variable.id.type !== "Identifier" || variable.id.name !== "view" ||
        render?.type !== "CallExpression" || uiMethod(render) !== "render" || render.arguments.length !== 1 ||
        render.arguments[0]?.type !== "CallExpression" || update?.type !== "CallExpression" ||
        update.callee.type !== "MemberExpression" || update.callee.computed ||
        update.callee.object.type !== "Identifier" || update.callee.object.name !== "view" ||
        update.callee.property.type !== "Identifier" || update.callee.property.name !== "updateComponent" ||
        update.arguments.length !== 2 || update.arguments[0]?.type !== "Literal" || typeof update.arguments[0].value !== "string" ||
        update.arguments[1]?.type !== "ObjectExpression") throw new Error("Keep the view.updateComponent example wrapper.");
    const { nodes } = uiViewResultSchema.parse({ kind: "view", nodes: [readValue(render.arguments[0])] }, { jitless: true });
    const id = update.arguments[0].value;
    const patch = readProperties(update.arguments[1], 0);
    const next = patchDisplay(nodes, id, patch);
    const initial = composeUiForm(previewForm(nodes[0]));
    const definition = composeUiForm(previewForm(next[0]));
    return { definition, transition: { initial, id }, mode: "render", code, snippet: code.slice(declaration.end).trimStart() };
  }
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
  if (events && !["{onEvent(){}}", OPEN_EVENTS.replace(/\s/g, "")].includes(code.slice(events.start, events.end).replace(/\s/g, ""))) {
    throw new Error("Keep the example's onEvent handler unchanged.");
  }
  const root = readValue(call.arguments[0]);
  if (mode === "render") uiViewResultSchema.parse({ kind: "view", nodes: [root] }, { jitless: true });
  const definition = composeUiForm(mode === "render" ? previewForm(root) : root, live);
  return { definition, mode, code, snippet: code.slice(declaration.end).trimStart() };
}
