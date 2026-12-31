import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { categories, galleryExample } from "../src/features/resources/presentation/uiGallery.js";
import { UI_COMPONENTS } from "../src/shared/ui/api/uiComponents.js";
import { bundledUiGuide, workspaceHandbooks } from "../src/app/handbook.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { dextFiles, dextModuleDeclaration, dextSharedDeclaration, dextStorageFiles, dextTsconfig } from "../src/features/dextApi/domain/dextApiTypes.js";
import { parseMcpManifest } from "../src/features/mcp/domain/mcpManifest.js";
import { methodReturnType } from "../src/features/dextApi/domain/methodSignature.js";

/**
 * Decision (recorded for the kernel/editor contract): Dext keeps Node's native
 * **strip** semantics and does not switch to `--experimental-transform-types`.
 *
 * The kernel's loader calls `module.stripTypeScriptTypes(source, { mode: "strip" })`.
 * That is the same rule tsserver enforces for the workspace through
 * `erasableSyntaxOnly: true` in the generated `.dext/tsconfig.json`, so the
 * editor and the runtime agree on what a valid run file is. Constructs that
 * need emitted runtime code — `enum`, `namespace` with runtime members, and
 * parameter properties — are rejected with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`,
 * which `src/runner/dextLoader.mjs` passes to the caller unchanged.
 *
 * `--experimental-transform-types` (or `mode: "transform"`) would instead
 * rewrite those constructs into runtime helpers. Dext deliberately does not do
 * that: run files are plain TypeScript whose only output is what the kernel
 * records, and silently injecting helpers would make the run differ from what
 * the editor type-checked.
 */

const run = promisify(execFile);
const script = resolve("scripts", "generateDextTypes.mjs");
const roots: string[] = [];

function typecheckConfig(configPath: string) {
  const diagnostics: ts.Diagnostic[] = [];
  const config = ts.getParsedCommandLineOfConfigFile(configPath, { noEmit: true }, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => { diagnostics.push(diagnostic); }
  });
  if (config) {
    const program = ts.createProgram({
      rootNames: config.fileNames, options: config.options,
      ...(config.projectReferences ? { projectReferences: config.projectReferences } : {})
    });
    diagnostics.push(...config.errors, ...ts.getPreEmitDiagnostics(program));
  }
  return diagnostics.filter(({ category }) => category === ts.DiagnosticCategory.Error).map(({ code, messageText }) => ({
    code, message: ts.flattenDiagnosticMessageText(messageText, "\n")
  }));
}

function typecheckWorkspace(root: string) {
  return typecheckConfig(join(root, ".dext", "tsconfig.json"));
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

async function tempWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dext-types-"));
  roots.push(root);
  return root;
}

interface ExecFailure {
  code?: number;
  stdout: string;
  stderr: string;
}

describe("generated Dext TypeScript surface", () => {
  it("checks custom ref signatures and narrows resolved values without accepting raw strings as files", async () => {
    const root = await tempWorkspace(), directory = join(root, ".dext");
    for (const file of dextFiles()) {
      const target = join(directory, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
    await writeFile(join(directory, "api", "refs.ts"), [
      'import {api, problems, review, skills, history, ref, ask, plan, agent, template, type Ref, type FileRef, type ResolvedRef} from "dext";',
      'await api.create(); await api.create("rule", "global", "Review", false);',
      '// @ts-expect-error create takes positional arguments',
      'await api.create({type: "rule"});',
      'const first = (await api.list({type:"api", modules:true})).items[0]!;',
      'const target = {scope:first.scope, path:first.path};',
      '(await api.verify({mcp:"docs"})).durationMs.toFixed();',
      '// @ts-expect-error no unimplemented targets',
      'await api.verify({server:"docs"});',
      'await problems.fix({ ids: (await problems.list()).items.map(item => item.id) });',
      'await review.fix({ ids: (await review.collect()).items.map(item => item.id) });',
      'if ((await skills.check({pack:"demo"})).updateAvailable) await skills.upgrade({pack:"demo"});',
      'await history.changes({sessionId:(await history.list()).items[0]!.id});',
      'for (const issue of (await api.check(target)).issues) issue.suggestion.trim();',
      'for (const caller of (await api.references(target)).callers) caller.path.trim();',
      'const edited = await api.edit({...target, type:"rule", input:"Update"});',
      'if (edited.status === "draft") edited.text.trim();',
      '(await api.format({...target, range:"namespace"})).changed.map(path => path.trim());',
      '(await api.delete(target)).targets.map(path => path.trim());',
      '// @ts-expect-error deletion requires an explicit path',
      'await api.delete({scope:"project"});',
      '// @ts-expect-error confirmation cannot be suppressed',
      'await api.delete({...target, confirm:false});',
      'type RefInput = string | Ref | readonly Ref[];',
      'export const analyze = async (target: RefInput): Promise<ResolvedRef[]> => ref.resolve(target);',
      'export const one = (target: FileRef) => target.range?.end.line;',
      'export const many = (targets: readonly Ref[]) => analyze(targets);',
      'one(ref.file("file.ts")); await many([ref.file("file.ts"), ref.selection()] as const);',
      'for (const entry of await analyze("@src/Test.ts")) if(entry.kind === "codeRef") entry.content.trim();',
      'await ask({input:ref.selection()}); await agent({input:ref.activeFile()});',
      'await plan({input:[ref.dir("src")]}); await template({input:ref.symbol("Foo"), source:"a.md"});',
      '// @ts-expect-error a file-only API cannot receive a string',
      'one("@src/Test.ts");',
      '// @ts-expect-error directories do not expose file fields',
      'one(ref.dir("src"));',
      '// @ts-expect-error arrays require structured references',
      'many(["@src/Test.ts"]);'
    ].join("\n"));
    expect(typecheckWorkspace(root)).toEqual([]);
  }, 60000);

  it("type-checks Pi overrides and rejects provider-specific options for the wrong CLI", async () => {
    const root = await tempWorkspace(), directory = join(root, ".dext");
    for (const file of dextFiles()) { const target = join(directory, ...file.path.split("/")); await mkdir(dirname(target), { recursive: true }); await writeFile(target, file.content); }
    await writeFile(join(directory, "api", "pi.ts"), [
      'import { ask, agent, plan, skill, template } from "dext";',
      'await ask({ input: "x", cli: "pi", model: { model: "deepseek/flash", reasoning: "off" } });',
      'await agent({ input: "x", cli: "pi", apply: false });',
      'await plan({ input: "x", cli: "pi" });',
      'await skill({ input: "x", skill: "review", cli: "pi" });',
      'await template({ input: "x", source: "a.md", cli: "pi" });',
      '// @ts-expect-error Pi does not accept Codex speed',
      'await ask({ input: "x", cli: "pi", model: { model: "deepseek/flash", speed: "fast" } });',
      '// @ts-expect-error Codex does not accept Pi thinking off',
      'await ask({ input: "x", cli: "codex", model: { model: "gpt", reasoning: "off" } });',
      '// @ts-expect-error Claude model remains an alias',
      'await ask({ input: "x", cli: "claude", model: { model: "local/flash" } });'
    ].join("\n"));
    expect(typecheckWorkspace(root)).toEqual([]);
  }, 60000);
  it("follows both model union members into the shipped declaration", () => {
    const declaration = dextModuleDeclaration();
    expect(declaration).toContain('"pi"');
    expect(declaration).toContain("interface AgentPiModelOptions");
    expect(declaration).toContain("AgentModelOptions | AgentPiModelOptions");
  });
  it("declares every built-in API in the dext module", () => {
    const declaration = dextModuleDeclaration();
    expect(declaration).toContain('declare module "dext"');
    for (const method of BUILTIN_METHODS) {
      expect(declaration, `missing ${method.id}`).toContain(method.id);
      expect(declaration, `missing result type of ${method.id}`).toContain(`Promise<${methodReturnType(method)}>`);
    }
    expect(declaration).not.toMatch(/export (type|interface) RefInput\b/);
    expect(declaration).toContain("export const ui:");
    expect(declaration).toContain("export const api:");
    expect(declaration).toContain("refactor(options?:");
    expect(declaration).not.toContain("refactorApi");
    expect(declaration).toContain("export const mcp:");
    expect(declaration).toContain("mcp.<server>.<tool>");
    expect(declaration).toContain("JSON-serializable");
  });

  it("lists the per-call skills and rules on the APIs that accept them", () => {
    const declaration = dextModuleDeclaration();
    const options = (id: string): string =>
      new RegExp(`export function ${id}\\(options: ([\\s\\S]*?)\\): Promise<`).exec(declaration)?.[1] ?? "";
    // `skills`/`rules` are `internal` because they are never forwarded to a provider as
    // control fields, but on these four APIs they are options the caller writes.
    for (const id of ["ask", "plan", "agent", "template"]) {
      expect(options(id), id).toContain("skills?: string | string[]");
      expect(options(id), id).toContain("rules?: string | string[]");
    }
    // Anywhere else an `internal` field stays runtime-only.
    expect(options("skill")).not.toContain("skills?:");
    expect(options("skill")).not.toContain("rules?:");
  });

  it("never mentions PrintResult and only uses PatchResult for AgentResult.patch", () => {
    const declaration = dextModuleDeclaration();
    expect(declaration).not.toContain("PrintResult");
    expect([...declaration.matchAll(/PatchResult/g)]).toHaveLength(2);
    expect(declaration).toContain("export interface PatchResult {");
    expect(declaration).toContain("patch?: PatchResult;");
    expect(declaration).not.toContain("Promise<PatchResult>");
  });

  it("derives result shapes from the registry and the type catalog", () => {
    const types = dextSharedDeclaration();
    for (const name of ["AskResult", "TerminalResult", "AgentResult", "McpRawResult", "PatchChange", "PatchResult", "UiSelectResult", "UiFormResult"]) {
      expect(types, `missing ${name}`).toContain(`interface ${name}`);
    }
    expect(types).toContain("export interface AgentResult {");
    expect(types).toContain("export type DextResult = ");
    expect(types).toContain("images?: Array<{");
    expect(types).toContain("imageError?: string;");
  });

  it("type-checks UI views, inferred results and legacy aliases in a workspace", async () => {
    const root = await tempWorkspace(), directory = join(root, ".dext");
    for (const file of dextFiles()) {
      const target = join(directory, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
    const declaration = dextModuleDeclaration();
    expect(declaration).toContain("render(options: { nodes: UiNode[] }): Promise<UiRenderView>;");
    expect(declaration).toContain("show<const T extends UiSurface>(view: T): Promise<UiShowResult<T>>;");
    expect(declaration).toContain("show(view: UiSurface): Promise<UiShowResult>;");
    expect(declaration).toContain("export type UiNode = ");
    expect(declaration).toContain("children: UiTraceLineChild[];");
    expect(declaration).not.toContain("ViewResult");
    await writeFile(join(directory, "api", "view.ts"), [
      'import { ui, type UiGap, type UiGroupMotion, type UiNode, type UiSection } from "dext";',
      'import type { UiRenderView, UiOpenView, UiOpenHandlers, UiOpenControls, UiOpenResult, UiOpenAction, UiShowResult } from "dext";',
      'import type { UiDisplayView, UiInteractiveView, UiLiveHandle, UiLiveHandlers, UiLiveControls, UiLiveSubmission, UiLiveAction, UiSubmission } from "dext";',
      'await ui.confirm({message:"Continue?", confirmLabel:"Go", cancelLabel:"Back", onCancel:"return"});',
      'await ui.confirm({message:"Continue?", confirm_label:"Go", cancel_label:"Back", on_cancel:"abort"});',
      'await ui.alert({message:"OK", acknowledgeLabel:"Done"});',
      'await ui.checkbox({label:"Pick", options:["one"], allowCustom:true, customPlaceholder:"More"});',
      'await ui.form({title:"Edit", submitLabel:"Go", showCancel:false, fields:[{id:"a",type:"radio",label:"A",options:["X"],allowCustom:true}]});',
      '// @ts-expect-error Cancellation behavior is a policy, not an event handler.',
      'await ui.confirm({message:"Continue?", onCancel: () => {}});',
      'const raw = await ui.show({type:"Form", title:"Run", children:[{type:"NumberInput", name:"amount", label:"Amount"}]});',
      'if (raw.status === "submitted") raw.values.amount?.toFixed();',
      'const grouped = ui.Form({title:"Build", children:[ui.Grid({children:[ui.Card({ title:"Settings", children:[',
      '  ui.PasswordInput({name:"token",label:"Token"}), ui.NumberInput({name:"count",label:"Count",min:0}),',
      '  ui.SearchInput({name:"filter",label:"Filter", required:false})]})]})]});',
      'const submitted = await ui.show(grouped);',
      'type Grouped = typeof grouped;',
      'const groupedAnswer: UiShowResult<Grouped> = submitted;',
      'const oldAnswer: UiSubmission<Grouped> = groupedAnswer;',
      'if (groupedAnswer.status === "cancelled") {',
      '  const cancel: "cancel" = groupedAnswer.action;',
      '  // @ts-expect-error Cancellation never includes draft values',
      '  groupedAnswer.values.count;',
      '}',
      'declare const untyped: UiShowResult;',
      'const values: Record<string, unknown> = untyped.values;',
      'if (submitted.status === "submitted") { const count: number = submitted.values.count; const token: string = submitted.values.token; }',
      'const editor = await ui.open(grouped, { onChange(event) {',
      '  // @ts-expect-error Secrets are omitted from change events',
      '  event.values.token;',
      '} });',
      'await editor.setValues({count:0, filter:null});',
      'const typedEditor: UiOpenView<Grouped> = editor;',
      'const oldEditor: UiLiveHandle<Grouped> = typedEditor;',
      'const oldView: UiInteractiveView<Grouped> = oldEditor;',
      'const done: Promise<UiOpenResult<Grouped> | undefined> = typedEditor.closed;',
      'const oldDone: Promise<UiLiveSubmission<Grouped> | undefined> = done;',
      'const handlers: UiOpenHandlers<Grouped> = { onOpen(controls: UiOpenControls<Grouped>) { const old: UiLiveControls<Grouped> = controls; } };',
      'const oldHandlers: UiLiveHandlers<Grouped> = handlers;',
      '// @ts-expect-error Password fields cannot be updated from a script',
      'await editor.updateField("token", {value:"unsafe"});',
      '// @ts-expect-error Password fields cannot have a default',
      'ui.PasswordInput({name:"token",label:"Token",defaultValue:"unsafe"});',
      'const controls = ui.Tabs({label:"Tabs",children:[ui.Tab({title:"Settings",children:[',
      '  ui.Flex({gap:8,wrap:true,children:[ui.FlexItem({grow:1,basis:"50%",children:[',
      '    ui.Toolbar({label:"Tools",children:[ui.Menu({name:"item",label:"Item",options:["One"]})]}),',
      '    ui.Disclosure({title:"Options",children:[ui.Switch({name:"run",label:"Run"}),ui.Slider({name:"speed",label:"Speed"})]})',
      '  ]})]})]})]});',
      'const settings = ui.Form({title:"Settings",children:[controls]});',
      'const saved = await ui.show(settings);',
      'if(saved.status==="submitted"){saved.values.speed.toFixed();saved.values.run.valueOf();saved.values.item.trim();}',
      'const windowHandle = await ui.open(settings);',
      'await windowHandle.setValues({run:true, speed:3, item:"One"});',
      '// @ts-expect-error Slider needs a number',
      'await windowHandle.updateField("speed",{value:"3"});',
      '// @ts-expect-error Switch needs a boolean',
      'await windowHandle.setValues({run:1});',
      '// @ts-expect-error A control inside a tab still requires a form',
      'await ui.render(controls);',
      'await ui.render(ui.Table({label:"Results",columns:["name","score"],rows:[["foo",10]]}));',
      'const snippet = ui.Editor({ mode: "code", name: "source", label: "Code", language: "javascript" });',
      'const notes = ui.Editor({ mode: "text", name: "notes", label: "Notes" });',
      'const draft = await ui.show(ui.Form({ title: "Draft", children: [notes] }));',
      'if (draft.status === "submitted") draft.values.notes.toUpperCase();',
      '// @ts-expect-error Editor requires a mode',
      'ui.Editor({ name: "source", label: "Code" });',
      '// @ts-expect-error Markdown is a highlighting language, not an editing mode',
      'ui.Editor({ mode: "markdown", name: "source", label: "Code" });',
      '// @ts-expect-error The old builder has been removed',
      'ui.CodeEditor({ name: "source", label: "Code" });',
      'const media = ui.Dialog({ title: "Preview", notify: true, children: [ui.Image({ src: "demo.png", alt: "Demo" }), ui.Video({ src: "clip.mp4", label: "Clip" }), snippet] });',
      '// @ts-expect-error notify is a boolean',
      'ui.Form({ title: "Run", notify: "false", children: [snippet] });',
      'await ui.show(ui.Dialog({ title: "Saved", motion: "none", children: [ui.Toast({ text: "Saved", motion: "auto" })] }));',
      'ui.Toast({ text: "Exported", placement: "floating", durationMs: 5000 });',
      'ui.KeyValue({ label: "Files", value: 120, motion: "roll" });',
      '// @ts-expect-error a toast cannot run a number transition',
      'ui.Toast({ text: "Exported", motion: "roll" });',
      'const baseMotion = ui.motion("Card", { enter: { effect: "fadeUp", distance: 10 } });',
      'ui.Card({ title: "Run", motion: baseMotion.with({ hover: { effect: "lift" } }).build(), children: [] });',
      '// @ts-expect-error An action preset cannot roll text.',
      'ui.motion("Text", { press: { effect: "roll" } });',
      '// @ts-expect-error The component expects a built configuration.',
      'ui.Card({ title: "Invalid", motion: baseMotion, children: [] });',
      'const entrance: UiGroupMotion = { enter: "fade", order: "sequence", from: "last" };',
      'ui.Stack({ motion: entrance, children: [ui.Alert({ text: "Done", tone: "success", motion: "check" })] });',
      'ui.Drawer({ label: "Files", motion: "drag", children: [ui.Card({ title: "File", motion: { shared: "file" }, children: [] })] });',
      '// @ts-expect-error timelines accept only the built-in ordering modes',
      'ui.Grid({ motion: { enter: "scaleIn", order: "random" }, children: [] });',
      '// @ts-expect-error arbitrary animation names are not surface presets',
      'ui.Dialog({ title: "Save", motion: "bounce", children: [] });',
      'const edited = await ui.show(media); if (edited.status === "submitted") edited.values.source.toUpperCase();',
      'await ui.render(ui.Canvas({ label: "Plot", width: 200, height: 50, shapes: [{ type: "rect", x: 0, y: 0, width: 1, height: 1, color: "#112233" }] }));',
      '// @ts-expect-error Editor requires an interactive surface',
      'await ui.render(snippet);',
      'const nodes: UiNode[] = [{ type: "Trace", children: [{ type: "TraceLine", children: [{ type: "Trace", children: [] }] }] }];',
      'await ui.render(ui.Stack({ children: [ui.Text({ text: "Report" }), ui.Separator()] }));',
      'const scope = ui.Select({ name: "scope", label: "Scope", options: ["Project"] });',
      'const dialog = ui.Dialog({ title: "Settings", children: [ui.Section({ title: "Run", children: [scope,',
      '  ui.Input({ name: "note", label: "Note", required: false }),',
      '  ui.CheckboxGroup({ name: "checks", label: "Checks", options: ["Build"] })] })],',
      '  footer: [ui.Button({ label: "Save", action: "save", variant: "primary" })] });',
      'const action: UiOpenAction<typeof dialog> = "save";',
      'const oldAction: UiLiveAction<typeof dialog> = action;',
      '// @ts-expect-error Actions are inferred from the dialog buttons',
      'const missingAction: UiOpenAction<typeof dialog> = "other";',
      'const live = await ui.open(dialog, { async onChange(event, controls) {',
      '  if (event.name === "checks") { const checks: string[] | undefined = event.value; }',
      '  await controls.updateField("scope", { options: ["Project"], value: "Project" });',
      '  await controls.updateFields({ note: { hidden: true }, checks: { disabled: false, value: ["Build"] } });',
      '  await controls.setValues({ note: null, checks: [] });',
      '  // @ts-expect-error Only a selection field accepts options',
      '  await controls.updateField("note", { options: ["X"] });',
      '  // @ts-expect-error Checkboxes take an array',
      '  await controls.setValues({ checks: "Build" });',
      '  // @ts-expect-error Unknown field',
      '  await controls.updateField("missing", { hidden: true });',
      '}, async onAction(event, controls) {',
      '  const action: "save" = event.action;',
      '  const checks: string[] = event.values.checks ?? [];',
      '  await controls.setErrors({ note: "Please enter a note", checks: "Pick one" });',
      '  // @ts-expect-error No such field in this dialog',
      '  await controls.setErrors({ missing: "Unknown" });',
      '  await controls.setErrors({});',
      '  await controls.setStatus(checks.join(", "));',
      '  await controls.update(action, { label: "Confirm", disabled: false });',
      '  if (event.values.scope) return "submit";',
      '} });',
      '// @ts-expect-error The action has to belong to this dialog',
      'await live.update("missing", { disabled: true });',
      'await live.update("save", { icon: "save" });',
      '// @ts-expect-error Empty updates are invalid',
      'await live.update("save", {});',
      'const final = await live.closed;',
      'if (final?.status === "submitted") { const scope: string | undefined = final.values.scope; }',
      'const answer = await ui.show(dialog);',
      'if (answer.status === "submitted") {',
      '  const scope: string = answer.values.scope;',
      '  const checks: string[] = answer.values.checks;',
      '  // @ts-expect-error Optional inputs can be absent',
      '  const note: string = answer.values.note;',
      '  // @ts-expect-error Undeclared field',
      '  answer.values.unknown;',
      '} else {',
      '  // @ts-expect-error Cancelled forms have no answers',
      '  answer.values.scope;',
      '}',
      '// @ts-expect-error Input fields cannot appear in read-only trees',
      'await ui.render(ui.Stack({ children: [scope] }));',
      'const dataPanel = await ui.open(ui.Dialog({title: "Rows", children: [',
      '  ui.Input({name:"name",label:"Name",rules:[{minLength:2,message:"Too short"}]}),',
      '  ui.PasswordInput({name:"secret",label:"Secret"}),',
      '  ui.Menu({id:"tools",label:"Tools",items:[{label:"Save",action:"save",group:"File",submenu:"More"}]}),',
      '  ui.Tree({id:"tree",title:"Root",selectable:true,children:[]}),',
      '  ui.Video({id:"movie",src:"a.mp4",label:"Demo"}),',
      '  ui.Table({id:"people",label:"People",rowKey:"id",columns:[{key:"age",title:"Age",sortable:true}],',
      '    dataSource:[{id:"a",age:3}],pagination:{pageSize:5},selectable:true})',
      ']}),{async onEvent(event, view){',
      '  if(event.type === "action"){const id: "tools" = event.id; const action: string = event.action;}',
      '  if(event.type === "selectionChange"){const keys: (string | number)[] = event.value;}',
      '  if(event.type === "sort"){const dir: "asc"|"desc" = event.direction;}',
      '  if(event.type === "play"){const id: "movie" = event.id;}',
      '  const valid:boolean = await view.validateField("name");',
      '  if(!valid) await view.focus("name");',
      '  const draft = await view.getValues();',
      '  const name: string|undefined = draft.name;',
      '  // @ts-expect-error no passwords in draft',
      '  draft.secret;',
      '  await view.resetFields(["name"]);',
      '  // @ts-expect-error menus are not fields',
      '  await view.validateField("tools");',
      '  await view.updateComponent("tree",{open:true});',
      '  await view.updateComponent("people",{dataSource:[]});',
      '}});',
      'const items = ui.List({ id: "items", dataSource: [], rowKey: "id", searchable: true, pagination: {pageSize: 5},',
      '  filters: [{field:"status",label:"Status",options:[{label:"OK",value:true}]}],',
      '  itemTemplate: ui.Disclosure({title: ui.field("title"), children: [ui.Badge({text:"Status",tone:ui.field("tone")}),',
      '    ui.Markdown({source: ui.field("body")})]}) });',
      'await ui.render(items);',
      'const feed = await ui.open(ui.Form({title:"Items",children:[items]}));',
      'await feed.updateComponent("items",{dataSource:[{id:1,title:"One",status:true,tone:"info",body:"Hello"}]});',
      '// @ts-expect-error data updates cannot replace the template',
      'await feed.updateComponent("items",{itemTemplate:ui.Text({text:"bad"})});',
      '// @ts-expect-error references are only valid inside templates',
      'await ui.render(ui.Text({ text: ui.field("title") }));',
      'const remote = ui.Table({ id: "jobs", label:"Jobs", rowKey:"id", columns:[{key:"name",title:"Task"}],',
      '  dataSource:[], pagination:{pageSize:10,total:100,value:1}, selectable:true, selectedRowKeys:["a"] });',
      'const remoteList = ui.List({id:"more",dataSource:[], pagination:{pageSize:10,total:100,value:1}});',
      'await ui.open(ui.Form({title:"Results", children:[remote,remoteList]}), { async onEvent(event, view){',
      '  if(event.type === "queryChange"){',
      '    const {page,pageSize,search,filters,sort} = event.value;',
      '    await view.updateComponent(event.id,{dataSource:[],pagination:{pageSize,total:0,value:1}});',
      '  }',
      '  if(event.type === "selectionChange") await view.updateComponent("jobs", { selectedRowKeys: event.value });',
      '} });',
      'const review = ui.Pagination({ id: "review", label: "Review", value: 1, total: 100, pageSize: 1, children: [ui.Text({text: "First"})] });',
      'await ui.open(ui.Form({title: "Review", children: [review]}), { async onEvent(event, view) {',
      '  if (event.component === "Pagination") {',
      '    await view.updateComponent(event.id, { value: event.value, children: [ui.Text({ text: "Next" })] });',
      '  }',
      '} });',
      'const interactive = await ui.open(ui.Form({ title: "Run", notify: false, collapsible: true, help: "Help", summaryId: "summary", metaId: "count", children: [',
      '  ui.Text({id:"count",text:"1 / 1"}),',
      '  ui.Inline({id:"summary",children:[ui.Text({id:"task",text:"Build"}),ui.Badge({id:"state",text:"Running"})]}),',
      '  ui.Steps({id:"stages",items:[{title:"Build"}]}),',
      '  ui.Toolbar({label: "Tools", children: [ui.Button({ id: "run", label: "Run", action: "start" })]}),',
      '  ui.Progress({id: "progress", label: "Progress", value: 0}),',
      '  ui.Tabs({id: "mode", label: "Mode", children:[ui.Tab({title:"Main", children:[ui.Switch({name:"ok",id:"flag",label:"OK"})]})]}),',
      '  ui.PasswordInput({id:"secret", name:"password", label:"Password"})',
      '] }), { async onEvent(event, view) {',
      '  if (event.id === "flag") { const checked: boolean | undefined = event.value; }',
      '  if (event.id === "run") { const action: "start" = event.action; }',
      '  if (event.id === "mode") { const key: string = event.value; }',
      '  await view.updateComponent("task", {text:"Review"});',
      '  await view.updateComponent("state", {text:"Waiting",status:"waiting"});',
      '  await view.updateComponent("stages", {task:"Review", items:[{title:"Review",status:"waiting"}]});',
      '  // @ts-expect-error Unknown step state',
      '  await view.updateComponent("stages", {items:[{title:"Review",status:"unregistered"}]});',
      '  await view.updateComponent("progress", {value: 50});',
      '  await view.updateComponent("flag", {value: false});',
      '  await view.updateComponent("run", {loading: true});',
      '  await view.updateComponent("run", {icon: "play"});',
      '  // @ts-expect-error A button patch needs at least one property',
      '  await view.updateComponent("run", {});',
      '  // @ts-expect-error An icon is a Codicon name',
      '  await view.updateComponent("run", {icon: 42});',
      '  // @ts-expect-error A password is never writable',
      '  await view.updateComponent("secret", {value: "no"});',
      '  // @ts-expect-error Unknown component',
      '  await view.updateComponent("missing", {value: 20});',
      '  // @ts-expect-error Progress requires a number',
      '  await view.updateComponent("progress", {value: "wrong"});',
      '} });',
      '// @ts-expect-error Custom event handlers are not serializable',
      'ui.Input({ name: "key", label: "Key", onChange: () => {} });',
      'const gap: UiGap = "lg";',
      'const report: UiSection = { type: "Section", title: "Overview", children: [{ type: "Stack", gap, children: [{ type: "Inline", wrap: false, children: [{ type: "Badge", text: "Passed", status: "completed", tone: "info" }, { type: "Empty", text: "No failures" }] }] }] };',
      'const reportForm = ui.Form({ title: "Review", children: [report, ui.Trace({ children: [] }), scope] });',
      'const reviewed = await ui.show(reportForm);',
      'if (reviewed.status === "submitted") reviewed.values.scope.toUpperCase();',
      'await ui.render({ nodes: [report, { type: "TraceLine", children: [] }] });',
      '// @ts-expect-error Section accepts full Trace rather than loose TraceLine',
      'await ui.render({ nodes: [{ type: "Section", title: "Overview", children: [{ type: "TraceLine", children: [] }] }] });',
      '// @ts-expect-error TraceLine keeps its original children',
      'await ui.render({ nodes: [{ type: "TraceLine", children: [{ type: "Stack", children: [] }] }] });',
      '// @ts-expect-error gap is a fixed enumeration',
      'await ui.render({ nodes: [{ type: "Inline", gap: "xl", children: [] }] });',
      'const result = await ui.render({ nodes });',
      'const renderView: UiRenderView = result;',
      'const oldRender: UiDisplayView = renderView;',
      'const displayId: string = result.id;',
      'await result.updateContent(ui.Text({ id: "msg", text: "Loading" }));',
      'await result.updateComponent("msg", { text: "Done" });',
      'await result.updateContent({ nodes: [items] });',
      'await result.updateComponent("items", { dataSource: [] });',
      '// @ts-expect-error displays have no form actions',
      'await result.close();',
      '// @ts-expect-error interactive views keep their form structure',
      'await feed.updateContent(items);',
      '// @ts-expect-error the view does not expose serialized nodes',
      'result.nodes;',
      '// @ts-expect-error Trace accepts TraceLine only',
      'await ui.render({ nodes: [{ type: "Trace", children: [{ type: "Text", text: "bad" }] }] });',
      '// @ts-expect-error reserved blocks have no callable representation',
      'await ui.render({ nodes: [{ type: "Table" }] });',
      '// @ts-expect-error a script cannot attach arbitrary DOM fields',
      'await ui.render({ nodes: [{ type: "Text", text: "node", class: "class" }] });'
    ].join("\n"));
    expect(typecheckWorkspace(root)).toEqual([]);
  }, 60000);

  it("writes api/dext.d.ts, tsconfig.json and the ESM marker", () => {
    const files = dextFiles();
    expect(files.map((file) => file.path)).toEqual(["api/dext.d.ts", "tsconfig.json", "package.json"]);
    expect(files[0]!.content).toBe(dextSharedDeclaration());
    expect(files[1]!.content).toBe(dextTsconfig());
    // Without `"type": "module"` tsserver would read runs/*.ts as CommonJS and
    // reject the top-level `await` the kernel supports; the dependency is what lets a
    // workspace's own API file type-check a `node:` import after `npm install` here.
    expect(JSON.parse(files[2]!.content)).toEqual({ type: "module", devDependencies: { "@types/node": "^22" } });
  });

  it("names a project's own MCP servers and their tools", () => {
    const manifest = parseMcpManifest(JSON.stringify({
      name: "docs",
      transport: "stdio",
      command: "my-docs-mcp",
      tools: [{
        name: "read",
        description: "Read a document",
        inputSchema: { type: "object", properties: { uri: { type: "string" }, limit: { type: "integer" } }, required: ["uri"] },
        outputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] }
      }, {
        // No output schema: the runtime returns the raw envelope.
        name: "ping",
        description: "Check the server",
        inputSchema: { type: "object", properties: {} }
      }]
    }), "docs.jsonc");
    const declaration = dextModuleDeclaration(manifest.methods);
    expect(declaration).toContain("export interface DocsReadResult {");
    expect(declaration).toContain('kind: "mcp.docs.read";');
    expect(declaration).toContain("read(options?: Record<string, unknown>): Promise<DocsReadResult>;");
    expect(declaration).toContain("ping(options?: Record<string, unknown>): Promise<McpRawResult>;");
    // The argument contract the widened parameter cannot express rides the hover text.
    expect(declaration).toContain("Arguments: uri: string, limit?: number");
    // The floor keeps a globally configured server callable — walked segment by
    // segment, like the runtime proxy — so its result is the whole union, and the
    // named tools are added to it.
    expect(declaration).toContain("type McpTool = ((options?: Record<string, unknown>) => Promise<DextResult>) & { [segment: string]: McpTool };");
    expect(declaration).toContain("export const mcp: { [server: string]: McpTool } & {");
    expect(declaration).toMatch(/export type DextResult = [^;]*DocsReadResult[^;]*;/);
    // A server or tool name that is not an identifier is quoted, not dropped.
    const dashed = parseMcpManifest(JSON.stringify({
      name: "teambition-user",
      transport: "stdio",
      command: "tb",
      tools: [{ name: "list-tasks", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", properties: { id: { type: "string" } } } }]
    }), "tb.jsonc");
    const dashedDeclaration = dextModuleDeclaration(dashed.methods);
    expect(dashedDeclaration).toContain('"teambition-user": {');
    expect(dashedDeclaration).toContain('"list-tasks"(options?: Record<string, unknown>): Promise<TeambitionUserListTasksResult>;');
  });

  it("types a tool whose name contains a dot under the spelling the runtime resolves", async () => {
    // The kernel resolves `mcp.<server>.<tool>` by joining the property names it was
    // reached through, so the declaration nests by the id's own segments: a tool named
    // `b.c` is called as `mcp.docs.b.c`, and a name that is not an identifier is quoted
    // and reached with brackets instead.
    const root = await tempWorkspace();
    const manifest = parseMcpManifest(JSON.stringify({
      name: "docs",
      transport: "stdio",
      command: "my-docs-mcp",
      tools: [{
        name: "b.c",
        description: "Nested name",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { nested: { type: "string" } }, required: ["nested"] }
      }, {
        // Declared both as a tool and as a step toward `b.c`.
        name: "b",
        description: "Prefix tool",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { prefix: { type: "string" } }, required: ["prefix"] }
      }]
    }), join(root, ".dext", "mcp", "docs.jsonc"));
    const declaration = dextModuleDeclaration(manifest.methods);
    expect(declaration).toContain("export interface DocsBCResult {");
    expect(declaration).toContain("export interface DocsBResult {");
    // The node is a member that is callable *and* has children; the consumer below is
    // what proves both live under `b`.
    expect(declaration).toMatch(/\n\s+b: \{/);
    expect(declaration).toContain("(options?: Record<string, unknown>): Promise<DocsBResult>;");
    expect(declaration).toContain("c(options?: Record<string, unknown>): Promise<DocsBCResult>;");

    const directory = join(root, ".dext");
    for (const file of dextFiles(manifest.methods)) {
      const target = join(directory, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, "utf8");
    }
    const consumer = join(directory, "api", "consumer.ts");
    await writeFile(consumer, [
      'import { mcp } from "dext";',
      "",
      "const nested = await mcp.docs.b.c({});",
      "console.log(nested.nested);",
      "const prefix = await mcp.docs.b({});",
      "console.log(prefix.prefix);",
      ""
    ].join("\n"), "utf8");
    expect(typecheckWorkspace(root)).toEqual([]);
  }, 60_000);

  it("keeps two tools that render the same result name apart", () => {
    // The runtime names a tool's result from its server and tool, so `a-b` + `c` and
    // `a` + `b-c` both render `ABCResult`. One shared interface would describe the wrong
    // fields for one of them.
    const manifest = (server: string, tool: string, field: string): string => JSON.stringify({
      name: server,
      transport: "stdio",
      command: "fixture-mcp",
      tools: [{
        name: tool,
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { [field]: { type: "string" } }, required: [field] }
      }]
    });
    const first = parseMcpManifest(manifest("a-b", "c", "one"), "one.jsonc");
    const second = parseMcpManifest(manifest("a", "b-c", "two"), "two.jsonc");
    const declaration = dextModuleDeclaration([...first.methods, ...second.methods]);
    expect(declaration).toContain("export interface ABCResult {");
    expect(declaration).toContain("export interface ABCResultMcpABC {");
    expect(declaration).toContain("  one: string;");
    expect(declaration).toContain("  two: string;");
    // Each tool returns its own interface, not the first one's.
    expect(declaration).toMatch(/ c\(options\?: Record<string, unknown>\): Promise<ABCResult>;/);
    expect(declaration).toMatch(/ "b-c"\(options\?: Record<string, unknown>\): Promise<ABCResultMcpABC>;/);
    expect(declaration).toMatch(/export type DextResult = [^;]*ABCResultMcpABC[^;]*;/);
  });

  it("compiles a manifest whose names do not form an identifier", async () => {
    // `resultTypeName("1", "2")` is `12Result`, which is not a type name — emitting it
    // would break the committed declaration, so it is qualified.
    const root = await tempWorkspace();
    const manifest = parseMcpManifest(JSON.stringify({
      name: "1",
      transport: "stdio",
      command: "fixture-mcp",
      tools: [{
        name: "2",
        description: "Numbered tool",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { pong: { type: "string" } }, required: ["pong"] }
      }]
    }), join(root, ".dext", "mcp", "digits.jsonc"));
    expect(dextModuleDeclaration(manifest.methods)).not.toMatch(/interface \d/);
    const directory = join(root, ".dext");
    for (const file of dextFiles(manifest.methods)) {
      const target = join(directory, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, "utf8");
    }
    const consumer = join(directory, "api", "digits.ts");
    await writeFile(consumer, [
      'import { mcp } from "dext";',
      "",
      'const pong = await mcp["1"]["2"]({});',
      "console.log(pong.pong);",
      ""
    ].join("\n"), "utf8");
    expect(typecheckWorkspace(root)).toEqual([]);
  }, 60_000);

  it("declares a tool once when two directories declare it", () => {
    const manifest = parseMcpManifest(JSON.stringify({
      name: "docs",
      transport: "stdio",
      command: "my-docs-mcp",
      tools: [{
        name: "read",
        description: "Read a document",
        inputSchema: { type: "object", properties: { uri: { type: "string" } }, required: ["uri"] },
        outputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] }
      }]
    }), "docs.jsonc");
    const declaration = dextModuleDeclaration([...manifest.methods, ...manifest.methods]);
    expect([...declaration.matchAll(/read\(options\?: Record<string, unknown>\)/g)]).toHaveLength(1);
    expect([...declaration.matchAll(/export interface DocsReadResult \{/g)]).toHaveLength(1);
  });

  it("leaves a workspace without manifests on the raw MCP proxy", () => {
    // The shape every project without MCP manifests has always seen: `structured`
    // stays reachable without narrowing.
    const declaration = dextModuleDeclaration();
    expect(declaration).toContain("export const mcp: { [server: string]: { [tool: string]: (options?: Record<string, unknown>) => Promise<McpRawResult> } };");
    expect(declaration).not.toContain("DextResult> };");
  });

  it("keeps exactly one declaration in the generated project", () => {
    const files = dextFiles();
    expect(files.map((file) => file.path)).toEqual(["api/dext.d.ts", "tsconfig.json", "package.json"]);
    expect(files[0]!.content).toBe(dextSharedDeclaration());
    expect(files[1]!.content).toBe(dextTsconfig());
    // Without `"type": "module"` tsserver would read runs/*.ts as CommonJS and
    // reject the top-level `await` the kernel supports; the dependency is what lets a
    // workspace's own API file type-check a `node:` import after `npm install` here.
    expect(JSON.parse(files[2]!.content)).toEqual({ type: "module", devDependencies: { "@types/node": "^22" } });
    const config = JSON.parse(files[1]!.content) as { compilerOptions: { paths: Record<string, string[]> } };
    // The mapping is relative, so the three files can be committed and shared.
    expect(config.compilerOptions.paths.dext).toEqual(["./api/dext.d.ts"]);
    expect(JSON.stringify(files)).not.toContain(":/");
  });

  it("maps `dext` for the global API root beside the declaration", { timeout: 60_000 }, async () => {
    const files = dextStorageFiles();
    expect(files.map((file) => file.path)).toEqual(["tsconfig.json", "package.json"]);
    // The storage layout is a workspace's `.dext` directory: `api/`, `dext/dext.d.ts`.
    const config = JSON.parse(files[0]!.content) as { compilerOptions: { paths: Record<string, string[]> } };
    expect(config.compilerOptions.paths).toEqual({
      dext: ["./dext/dext.d.ts"],
      "dext/api/*": ["./api/*.ts", "./api/*.mts", "./api/*/index.ts"]
    });
    expect(files[1]!.createOnly).toBe(true);
    // A global API is a real file in Dext's storage, so the compiler must accept it.
    const root = await tempWorkspace();
    for (const file of files) await writeFile(join(root, file.path), file.content);
    await mkdir(join(root, "dext"), { recursive: true });
    await writeFile(join(root, "dext", "dext.d.ts"), dextSharedDeclaration());
    await mkdir(join(root, "api", "git"), { recursive: true });
    await writeFile(join(root, "api", "shared.ts"), "export function answer(): number { return 42; }\n");
    await writeFile(join(root, "api", "git", "commit.ts"), [
      'import { agent, type AgentResult } from "dext";',
      'import { answer } from "dext/api/shared";',
      'export const asked = await agent({ input: `x ${answer()}` });',
      'export type Result = AgentResult;'
    ].join("\n"));
    expect(typecheckConfig(join(root, "tsconfig.json"))).toEqual([]);
  });

  it("sets erasableSyntaxOnly and nodenext in the generated tsconfig", () => {
    const config = JSON.parse(dextTsconfig()) as {
      compilerOptions: Record<string, unknown>;
      include: string[];
    };
    expect(config.compilerOptions.strict).toBe(true);
    expect(config.compilerOptions.erasableSyntaxOnly).toBe(true);
    expect(config.compilerOptions.module).toBe("nodenext");
    expect(config.compilerOptions.moduleResolution).toBe("nodenext");
    expect(config.compilerOptions.target).toBe("es2022");
    expect(config.compilerOptions.noEmit).toBe(true);
    expect(config.compilerOptions.allowImportingTsExtensions).toBe(true);
    expect(config.compilerOptions.types).toEqual([]);
    expect(config.compilerOptions.paths).toEqual({
      dext: ["./api/dext.d.ts"],
      "dext/api/*": ["./api/*.ts", "./api/*.mts", "./api/*/index.ts"]
    });
    // A run buffer lives in Dext's storage, so the project holds only its APIs.
    expect(config.include).toEqual(["api/**/*.ts"]);
  });

  it.each([
    ["zh-TW", "en", "zh", "# Dext 使用手册"],
    ["en", "zh-cn", "en", "# Dext Handbook"],
    ["auto", "zh-cn", "zh", "# Dext 使用手册"],
    ["native", "ja", "en", "# Dext Handbook"]
  ] as const)("generates the %s handbook on %s and type-checks its Code examples", async (setting, osLocale, edition, heading) => {
    const root = await tempWorkspace();
    await mkdir(join(root, ".vscode"), { recursive: true });
    await writeFile(join(root, ".vscode/settings.json"), JSON.stringify({ "dext.outputLanguage": setting }));
    await run(process.execPath, [script, "--workspace", root], {
      env: { ...process.env, VSCODE_NLS_CONFIG: JSON.stringify({ osLocale }) }
    });
    const directory = join(root, ".dext");
    const index = await readFile(join(directory, "HANDBOOK.md"), "utf8");
    const guide = await readFile(join(directory, "handbook/ui-guide.md"), "utf8");
    expect(index).toBe(workspaceHandbooks[edition].index.content);
    expect(index).toContain(heading);
    expect(index).toContain("](./handbook/ui-guide.md)");
    const links = Array.from(index.matchAll(/^- \[([^\]]+)\]\(\.\/(handbook\/[\w-]+\.md)\)$/gm));
    expect(links.map(link => link[2])).toEqual([
      "handbook/workflows.md", "handbook/resources.md", "handbook/ui-guide.md", "handbook/ui-examples.md"
    ]);
    expect(new Set(links.map(link => link[2])).size).toBe(links.length);
    const chapters = await Promise.all(links.map(async ([, title, file]) => {
      const chapter = await readFile(join(directory, file!), "utf8");
      expect(chapter).toContain(`\n# ${title}\n`);
      return chapter;
    }));
    const content = [index, ...chapters].join("\n");
    expect(guide).toBe(workspaceHandbooks[edition].guide.content);
    expect(guide).toContain(edition === "zh" ? "# Dext 界面设计指南" : "# Dext UI Guide");
    expect(guide).not.toContain("{{");
    const motion = edition === "zh" ? "动效规范" : "Motion guidelines";
    expect(guide).toContain("](#" + motion.toLowerCase().replaceAll(" ", "-") + ")");
    const motionSection = guide.split("## " + motion + "\n")[1];
    for (const name of categories.Motion) expect(motionSection).toContain("**" + name + "**");
    if (edition === "en") expect(guide).not.toMatch(/[\u4e00-\u9fff、]/);
    expect(chapters[3]).not.toContain("{{");
    for (const component of Object.keys(UI_COMPONENTS)) expect(motionSection).toContain(component);
    expect(chapters[3]).toContain("ui.motion(");
    const bundled = bundledUiGuide(workspaceHandbooks[edition]);
    const exampleAnchor = edition === "zh" ? "动效示例" : "motion-examples";
    expect(bundled).toContain("](#" + exampleAnchor + ")");
    expect(bundled).not.toMatch(/\]\(\.\/ui-(guide|examples)\.md/);
    expect(index).toContain("](./handbook/ui-examples.md#" + exampleAnchor + ")");
    expect(chapters[0]).toContain("](./ui-examples.md#" + exampleAnchor + ")");
    for (const name of [...categories.Compositions, "Progress advance", "Custom frames", "Timed stages", "Count up", "Draw check", "Text reveal"] as const) {
      expect(chapters[3]).toContain(galleryExample(name, edition === "zh"));
      expect(content).not.toContain("ui." + name);
    }
    const rows = guide.split("\n").filter(line => /^\| \w+ \| `ui\.[A-Z]/.test(line));
    const builders = [...rows.join("\n").matchAll(/`ui\.(\w+)`/g)].map(match => match[1]);
    expect(builders.sort()).toEqual(Object.keys(UI_COMPONENTS).sort());
    if (edition === "en") expect(index + content).not.toMatch(/[\u4e00-\u9fff、]/);
    expect(content).toContain("Dext: Focus Input");
    expect(content).toContain("`dext.agentPermission`");
    expect(content).toContain("`ui.Dialog`");
    for (const method of BUILTIN_METHODS) expect(content).toContain(`| \`${method.id}\` |`);

    const samples = Array.from(content.matchAll(/```ts\n([\s\S]*?)\n```/g), match => match[1]!);
    expect(samples.length).toBeGreaterThanOrEqual(5);
    await mkdir(join(directory, "api", "team"));
    for (const [index, source] of samples.entries()) {
      const name = source.includes("export async function explain(") ? "team/explain.ts"
        : source.includes("export const team =") ? "team/index.ts" : `sample${index}.ts`;
      await writeFile(join(directory, "api", name), source);
    }
    expect(typecheckWorkspace(root)).toEqual([]);
  });

  it("passes --check when the on-disk .dext directory is up to date", { timeout: 60_000 }, async () => {
    const root = await tempWorkspace();
    await run(process.execPath, [script, "--workspace", root]);
    const result = await run(process.execPath, [script, "--workspace", root, "--check"]);
    expect(result.stdout).toContain("up to date");
  });

  it("reports obsolete generated pages in check mode and preserves handwritten pages during migration", async () => {
    const root = await tempWorkspace();
    const generated = join(root, ".dext", "UI-GUIDE.md");
    const handwritten = join(root, ".dext/handbook/custom-apis.md");
    await run(process.execPath, [script, "--workspace", root]);
    await writeFile(generated, "<!-- Generated by Dext. Do not edit. -->\r\n# Dext UI Guide\r\n");
    await writeFile(handwritten, "# Team notes");

    await expect(run(process.execPath, [script, "--workspace", root, "--check"])).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining("Obsolete generated handbook file")
    });
    await run(process.execPath, [script, "--workspace", root]);

    await expect(readFile(generated)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(handwritten, "utf8")).toBe("# Team notes");
  });

  it.each(["HANDBOOK.md", "handbook/workflows.md", "handbook/ui-guide.md"])("preserves a handwritten %s during CLI generation", async name => {
    const root = await tempWorkspace();
    const target = join(root, ".dext", name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, "# Team notes");

    await expect(run(process.execPath, [script, "--workspace", root])).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining("Preserved existing user file")
    });
    expect(await readFile(target, "utf8")).toBe("# Team notes");
    expect(await readFile(join(root, ".dext/handbook/resources.md"), "utf8")).toContain("mcp.docs.read");
  });

  it("compiles the skeleton we generate, and rejects a bare result annotation", async () => {
    // A result interface is exported by the `dext` module, not declared globally, so
    // `Promise<AskResult>` only compiles when the type is imported. The recorder and
    // the `.dx` codemod both emit that import; this verifies it with the compiler.
    const root = await tempWorkspace();
    await run(process.execPath, [script, "--workspace", root]);
    const api = join(root, ".dext", "api", "sample.ts");
    const body = [
      "export async function sample(input: string): Promise<AskResult> {",
      "  return await ask({ input });",
      "}",
      ""
    ].join("\n");
    await writeFile(api, ['import { ask, type AskResult } from "dext";', "", body].join("\n"), "utf8");
    expect(typecheckWorkspace(root)).toEqual([]);

    await writeFile(api, ['import { ask } from "dext";', "", body].join("\n"), "utf8");
    expect(typecheckWorkspace(root)).toEqual([{ code: 2304, message: expect.stringContaining("Cannot find name 'AskResult'") }]);
  }, 60_000);

  it("resolves dext/api/<id> imports the way the kernel loader does", async () => {
    // `import { analyze } from "dext/api/team/analyze"` is the documented way to call
    // another API module, and the kernel loader resolves it from the file stem. The
    // project resolves modules like Node (`nodenext`), which never guesses a missing
    // extension, so the `paths` substitution itself has to name one: with `./api/*`
    // every such import was `Cannot find module`.
    const root = await tempWorkspace();
    await run(process.execPath, [script, "--workspace", root]);
    const directory = join(root, ".dext", "api", "team");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "analyze.ts"),
      ['import { ask, type AskResult } from "dext";', "", "export async function analyze(): Promise<AskResult> {", '  return await ask({ input: "explain" });', "}", ""].join("\n"),
      "utf8"
    );
    await writeFile(
      join(directory, "index.ts"),
      ['export async function index(): Promise<string> {', '  return "index";', "}", ""].join("\n"),
      "utf8"
    );
    await writeFile(
      join(root, ".dext", "api", "consumer.ts"),
      [
        'import { analyze } from "dext/api/team/analyze";',
        'import { index as fromIndex } from "dext/api/team";',
        "",
        "console.log(await analyze(), await fromIndex());",
        ""
      ].join("\n"),
      "utf8"
    );
    expect(typecheckWorkspace(root)).toEqual([]);
  }, 60_000);

  it("type-checks a project's MCP calls against its own manifest", async () => {
    // The declaration a project commits is generated from the project's manifests, so
    // `mcp.docs.read(...)` is typed even though the built-in registry knows nothing
    // about that server, and an unlisted server stays callable through the floor.
    const root = await tempWorkspace();
    const manifest = parseMcpManifest(JSON.stringify({
      name: "docs",
      transport: "stdio",
      command: "my-docs-mcp",
      tools: [{
        name: "read",
        description: "Read a document",
        inputSchema: { type: "object", properties: { uri: { type: "string" } }, required: ["uri"] },
        outputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] }
      }]
    }), join(root, ".dext", "mcp", "docs.jsonc"));
    const directory = join(root, ".dext");
    for (const file of dextFiles(manifest.methods)) {
      const target = join(directory, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, "utf8");
    }
    const consumer = join(directory, "api", "consumer.ts");
    const body = [
      'import { mcp } from "dext";',
      "",
      'const document = await mcp.docs.read({ uri: "README.md" });',
      "console.log(document.content);",
      "const raw = await mcp.personal.someTool({ anything: 1 });",
      'if (raw.kind === "mcpRaw") console.log(raw.structured);',
      ""
    ].join("\n");
    await writeFile(consumer, body, "utf8");
    expect(typecheckWorkspace(root)).toEqual([]);

    // The named tool returns the manifest's shape rather than `any`.
    await writeFile(consumer, `${body}console.log(document.missing);\n`, "utf8");
    expect(typecheckWorkspace(root)).toEqual([{ code: 2339, message: expect.stringContaining("Property 'missing' does not exist") }]);
  }, 60_000);

  it("accepts a checkout that handed the generated files back as CRLF", { timeout: 60_000 }, async () => {
    // `core.autocrlf` turns the committed LF into CRLF on checkout, which is not a
    // reason to call the project out of date — or to rewrite it on every reload.
    const root = await tempWorkspace();
    await run(process.execPath, [script, "--workspace", root]);
    for (const path of ["api/dext.d.ts", "tsconfig.json", "package.json", "HANDBOOK.md", "handbook/workflows.md", "handbook/ui-guide.md"]) {
      const file = join(root, ".dext", path);
      await writeFile(file, (await readFile(file, "utf8")).replace(/\n/g, "\r\n"), "utf8");
    }
    const regenerated = await run(process.execPath, [script, "--workspace", root]);
    expect(regenerated.stdout).not.toContain("wrote");
    const result = await run(process.execPath, [script, "--workspace", root, "--check"]);
    expect(result.stdout).toContain("up to date");
  });

  it("preserves workspace package dependencies and scripts on regeneration and check", { timeout: 60_000 }, async () => {
    const root = await tempWorkspace();
    await run(process.execPath, [script, "--workspace", root]);
    const manifest = join(root, ".dext", "package.json");
    const content = JSON.stringify({
      type: "module",
      private: true,
      dependencies: { parse5: "7.3.0" },
      devDependencies: { "@types/node": "22.18.0" },
      scripts: { test: "node --test" }
    }, null, 4) + "\r\n";
    await writeFile(manifest, content, "utf8");
    await run(process.execPath, [script, "--workspace", root]);
    expect(await readFile(manifest, "utf8")).toBe(content);
    const result = await run(process.execPath, [script, "--workspace", root, "--check"]);
    expect(result.stdout).toContain("up to date");
    expect(await readFile(manifest, "utf8")).toBe(content);
  });

  it("maps the API directories the workspace settings configure", async () => {
    // The kernel resolves `dext/api/<id>` against `.dext/api` plus `dext.apiDirectories`,
    // so the generated project has to map those too — relatively, because the file is
    // committed — and `--check` has to read the same settings.
    const root = await tempWorkspace();
    await mkdir(join(root, ".dext", "api"), { recursive: true });
    await mkdir(join(root, ".vscode"), { recursive: true });
    await writeFile(join(root, ".vscode", "settings.json"), `${JSON.stringify({
      "dext.apiDirectories": [".dext/api", "tools/api"]
    }, null, 2)}\n`, "utf8");
    await mkdir(join(root, "tools", "api"), { recursive: true });
    await writeFile(join(root, "tools", "api", "greet.ts"), [
      'import { ask, type AskResult } from "dext";',
      "",
      "export async function greet(): Promise<AskResult> {",
      '  return await ask({ input: "hello" });',
      "}",
      ""
    ].join("\n"), "utf8");
    await writeFile(join(root, ".dext", "api", "consumer.ts"), [
      'import { greet } from "dext/api/greet";',
      "",
      "console.log((await greet()).text);",
      ""
    ].join("\n"), "utf8");
    await run(process.execPath, [script, "--workspace", root]);
    const config = JSON.parse(await readFile(join(root, ".dext", "tsconfig.json"), "utf8")) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(config.compilerOptions.paths["dext/api/*"]).toContain("../tools/api/*.ts");
    expect(typecheckWorkspace(root)).toEqual([]);
    const result = await run(process.execPath, [script, "--workspace", root, "--check"]);
    expect(result.stdout).toContain("up to date");
  }, 60_000);

  it("skips an API directory a committed file cannot name", () => {
    // Absolute paths and anything climbing out of the workspace are machine-specific,
    // and `.dext` itself holds no APIs.
    const config = JSON.parse(dextTsconfig(undefined, [".dext/api", "C:/elsewhere/api", "../outside", ".dext", "./tools/api/"])) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(config.compilerOptions.paths["dext/api/*"]).toEqual([
      "./api/*.ts", "./api/*.mts", "./api/*/index.ts",
      "../tools/api/*.ts", "../tools/api/*.mts", "../tools/api/*/index.ts"
    ]);
  });

  it("reads the MCP directories the workspace settings add", async () => {
    // The extension searches `.dext/mcp` plus `dext.mcpDirectories`, and the committed
    // declaration has to be the same text it writes — so `--check` has to read those
    // settings too, or a workspace that moved its manifests fails its CI.
    const root = await tempWorkspace();
    await mkdir(join(root, ".dext"), { recursive: true });
    await mkdir(join(root, ".vscode"), { recursive: true });
    await writeFile(join(root, ".vscode", "settings.json"), `${JSON.stringify({
      "dext.mcpDirectories": ["tools/mcp"]
    }, null, 2)}\n`, "utf8");
    const tools = join(root, "tools", "mcp");
    await mkdir(tools, { recursive: true });
    await writeFile(join(tools, "extra.jsonc"), JSON.stringify({
      name: "extra",
      transport: "stdio",
      command: "extra-mcp",
      tools: [{
        name: "lookup",
        description: "Look something up",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] }
      }]
    }), "utf8");
    await run(process.execPath, [script, "--workspace", root]);
    const declaration = await readFile(join(root, ".dext", "api", "dext.d.ts"), "utf8");
    expect(declaration).toContain("ExtraLookupResult");
    expect(declaration).toContain("lookup(options?: Record<string, unknown>): Promise<ExtraLookupResult>;");
    const result = await run(process.execPath, [script, "--workspace", root, "--check"]);
    expect(result.stdout).toContain("up to date");
  }, 60_000);

  it.each(["api/dext.d.ts", "HANDBOOK.md", "handbook/workflows.md", "handbook/ui-guide.md"])("reports a mismatch after a manual edit to %s", async path => {
    const root = await tempWorkspace();
    await run(process.execPath, [script, "--workspace", root]);
    const target = join(root, ".dext", path);
    await writeFile(target, `${await readFile(target, "utf8")}\n// tampered\n`, "utf8");
    const failure = await run(process.execPath, [script, "--workspace", root, "--check"]).then(
      () => undefined,
      (error: unknown) => error as ExecFailure
    );
    expect(failure).toBeDefined();
    expect(failure!.code).toBe(1);
    const output = `${failure!.stdout}${failure!.stderr}`;
    expect(output).toContain("out of date");
    expect(output).toContain("differs");
  });
});

describe("erasable syntax boundary", () => {
  it("rejects the enum fixture with the native code and a readable message", async () => {
    const source = await readFile(resolve("test", "fixtures", "languageEnum.ts"), "utf8");
    expect(source).toMatch(/\benum\b/);
    expect(source).toContain("DEFAULT_PHASE_LABEL");
    const failure = (() => {
      try {
        stripTypeScriptTypes(source, { mode: "strip" });
        return undefined;
      } catch (error: unknown) {
        return error as { code?: string; message: string };
      }
    })();
    expect(failure).toBeDefined();
    expect(failure!.code).toBe("ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
    expect(failure!.message).toMatch(/enum/i);
  });

  it("keeps the loader on native strip semantics and surfaces the error verbatim", async () => {
    const loader = await readFile(resolve("src", "runner", "dextLoader.mjs"), "utf8");
    expect(loader).toContain("stripTypeScriptTypes");
    expect(loader).toContain('mode: "strip"');
    // The native error code is copied and its message is interpolated unchanged,
    // so a user sees Node's ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX explanation.
    expect(loader).toContain("wrapped.code = code");
    expect(loader).toContain("${detail}");
    expect(loader).not.toContain("experimental-transform-types");
  });
});
