# Workflows and custom APIs

Start with the component defaults. Override individual stages as needed and use `ui.motion()` for reusable settings. Try the interaction on the component page or replay the current example. Explore individual effects in the **Motion** category.

[Code workflows](#code-workflows) · [Custom APIs](#custom-apis) · [Interactive UI](#interactive-ui)

## Code workflows

Paste a complete TypeScript module into **Code**. This example lists Git changes and displays a report without calling a model.

```ts
import { terminal, ui } from "dext";

const check = await terminal({ command: "git status --short" });
const text = check.status === "succeeded"
  ? check.stdout.trimEnd() || "Working tree clean"
  : check.stderr || check.status;
await ui.render(ui.CodeBlock({ code: text }));
```

Code supports top-level `await`, ES modules, Node built-ins, and dependencies it can resolve. Use erasable types. Avoid enums and constructor parameter properties that require JavaScript generation. Most built-ins take an options object. Read the result with `await`. Pass JSON data across the host boundary, converting Map, Set, and bigint to plain objects, arrays, or strings first.

### Choosing a built-in API

- **Analysis and editing**  Use `ask` for read-only analysis. `agent` allows writes by default. Setting only `apply: false` restricts writes by the agent process, but the host still applies returned patches and removes them from the result. For advice only, set both `apply: false, patch: false`.
- **Patches**  Check the result summary for automatic application status. For another result containing a patch, call `apply({ result })`. Check for `applied`, `unchanged`, or `conflict`. Reread files after a conflict.
- **Planning**  `plan` saves by default. Set `save: false` for text only. Give `executePlan` the saved path and SHA-256 digest of the exact file bytes. Execution is queued after the Code run succeeds. Check the subsequent Plan turns for completion.
- **Models and output**  Use the current backend and model or specify `cli` and `model` where supported. Set `echo: true` to show model output in Output. Use `console.log` for progress, `template` for formatted text, and `skill` to invoke a Skill explicitly.
- **Commands and tools**  `terminal` uses the local shell. Check `status`, `exit_code`, `stdout`, and `stderr`. Neither `terminal` nor `apply` prompts automatically. When a person must decide, call `ui.confirm` first and check `confirmed`. Use `mcp` for external services.
- **Input**  For simple questions, use `ui.input`, `ui.select`, `ui.radio`, `ui.checkbox`, `ui.confirm`, or `ui.alert`. For multiple fields, use `ui.form`. See [Interactive UI](#interactive-ui) to compose a page.

### Read references with ref

Import `ref` from `dext` in Code. Use `FileRef` for one file, `Ref` for one structured reference, or `readonly Ref[]` for several. Declare a union such as `string | Ref` when a parameter accepts multiple forms. Paste, drag and drop, and Add to Dext use the parameter type to insert a string or constructor call. Existing strings keep readable chips.

- `ref.file`, `ref.dir` and `ref.attachment` construct path references. `ref.selection()`, `ref.activeFile()` and `ref.symbol(name)` bind to the current editor or workspace symbol when consumed. Construction performs no file reads.
- `ref.parse(text)` returns each chip's `ref`, `expression` and zero-based half-open `start` and `end` offsets in order. Narrow unknown values with `ref.isRef(value)`.
- `await ref.resolve(input)` returns `ResolvedRef[]` in order with duplicates. Failed reads report the reference index.
- Pass references directly to the model with `await ask({ input: ref.selection() })`. The `input` of `ask`, `agent`, `plan` and `template` accepts `string | Ref | readonly Ref[]`. Only the call's own references contribute context. Explicit reads do not publish steps or send results to the model.

### Built-in method reference

This table lists required fields in each method's options object, drawn from the built-in registry. `ui.show` accepts a form or dialog directly. `ui.render` also accepts a display node. See [Interactive UI](#interactive-ui) for component builders and ongoing interaction with `ui.open`. See [MCP tools](./resources.md#mcp-tools) for project-defined tools.

| Call | Required fields | Result after await |
| --- | --- | --- |
{{methods}}

**Create** in Resources starts a Code conversation, shows the actual call and opens the creation form. You can also run `api.create()` yourself. Its optional positional arguments are the type, destination, initial description and `echo`. The form defaults to API and Project, or Global when no project is available. Edit the defaults and submit to start generation, or cancel to end the call. A Code turn can generate one resource. The files are saved when the whole turn succeeds. To import a Skill, choose **Skill from GitHub**, review the selection and click **Install**.

```ts
import { api } from "dext";

await api.create("rule", "global");
```

### Manage resources

Resources shows the Code calls for listing, checking, finding references, editing, formatting and deleting. Scripts can read the return values directly. Use `echo: true` to show the results too. Paths are relative to the resource type directory, so use `team/explain.ts` for `api/team/explain.ts`.

```ts
import { api } from "dext";

const { items } = await api.list({ type: "api", scope: "project" });
const entry = items.find(item => item.path === "team/explain.ts");
if (entry) {
  const { path, scope } = entry;
  const report = await api.check({ path, scope, echo: true });
  if (report.issues.length) {
    await api.references({ path, scope, echo: true });
  }
}
```

- `api.list()` searches available locations for APIs, rules, Skills and MCP configurations. Set `modules: true` to include private modules. Other actions default to the project. Pass `scope: "global"` for global resources.
- `api.check()` checks every API in the location. Narrow it by `path` or `namespace`. Inspect both `issues` and the files in `unavailable`. `api.references()` returns direct and indirect static callers.
- `api.edit({ type: "rule", path: "review.md" })` opens the edit form. Review the diff and choose **Apply** to save the draft.
- `api.format({ path: "team/explain.ts" })` leaves unsaved edits in VS Code. Use `range: "namespace"` to format the namespace. Dext asks about shared modules unless you specify `shared`.
- `api.delete({ type: "rule", path: "review.md" })` always requires confirmation. Deleting an imported Skill uninstalls the entire pack. Confirmed items go to Trash immediately. A later script failure does not undo deletion.

### Compose built-in operations

Choose the relevant snippets in Code. Replace sample paths, server and pack names. Use a trusted local workspace. `echo: true` displays results. Required choices and confirmations are independent of echo.

```ts
import { api, problems, review, skills, history } from "dext";

await api.flow({ path: "team/explain.ts", echo: true });
await api.verify({ mcp: "docs", echo: true });

const errors = await problems.list({ severity: "error", limit: 20 });
if (errors.items.length) {
  await problems.fix({ ids: errors.items.map(item => item.id), echo: true });
}
const notes = await review.collect({ interactive: true });
if (notes.items.length) {
  await review.fix({ ids: notes.items.map(item => item.id), echo: true });
}

const pack = { pack: "demo", scope: "project" } as const;
if ((await skills.check(pack)).updateAvailable) {
  await skills.upgrade({ ...pack, echo: true });
}

const recent = await history.list({ limit: 1 });
if (recent.items.length) {
  await history.changes({ sessionId: recent.items[0]!.id, echo: true });
}
```

- `api.flow` reads static calls. Omit `mcp` in `api.verify` to select a server. Results distinguish `passed`, `failed`, `unavailable` and `cancelled`.
- `problems.list` reads workspace errors and warnings by default. Filter by `path`, `source`, `severity` or `limit`. `review.collect` leaves comments pending. Both `fix` methods require patch review. Refresh on `conflict`, inspect remaining items on `partial` and recheck diagnostics on `unverified`.
- `skills.list` includes project and global packs by default. `skills.check` leaves metadata untouched. `skills.upgrade` asks once and commits serially. `skills.install` and `skills.update` run only the corresponding installed scripts after explicit confirmation. Omit the target to choose a pack.
- `history.list` starts at `offset: 0` with the latest 50 active conversations. Set `archived: true` for archived items only. `query` searches titles. `history.changes` reports per-turn snapshot availability. `history.export` returns Markdown, offers a preview with echo and accepts `save: true` to request saving. `history.summarize` confirms before sending inputs and answers to a read-only model, keeping the beginning and end above 24,000 characters. All three take `sessionId` and an optional `turnId`.

## Custom APIs

Check **Resources → Project → API** for existing modules first. To add a team entry point, save this code in `.dext/api/team/explain.ts`. Use a named export matching the filename.

```ts
import { ask, type AskResult } from "dext";

export async function explain(topic: string): Promise<AskResult> {
  return ask({ input: "Find the implementation and tests for " + topic });
}
```

Collect public entries in `.dext/api/team/index.ts`. Create maintains this file automatically. Update it alongside manual changes.

```ts
import { explain } from "./explain.ts";
export const team = { explain };
```

The Resources API list and search show only public entries registered in `index.ts`. Expand **Modules** to inspect source, find references, check structure or format a helper. Refactoring a module does not register it in the index.

Use **Refactor** on an entry to change only that file or include static dependencies. The namespace action includes entries and helpers, even files without static references. Shared modules stay read-only unless you explicitly include them after reviewing affected entries. Static references are limited to the current Project or Global scope. Check dynamically constructed paths manually.

You can also start **Refactor** from a directory under **Modules**. Combine code refactoring and module reorganization in the same selection. Include the callers when extracting shared functions. Refactor chooses the nearest shared directory from their imports. For example, `prefab.design` and `prefab.verify` share helpers in `api/prefab/shared/`, while `prefab` and `dev` share them in `api/shared/`. Keep single-use helpers with their caller. Reorganization supports moving, renaming and splitting modules. Only merge or cleanup options allow deleting old files. Listed callers outside the selection may only change imports. Review additions, moves, deletions, callers and side effects before applying.

**Refactor** in Resources runs `api.refactor(...)` in a Code conversation. Calling `await api.refactor()` opens the same Dext form. Confirm the module path, scope and allowed changes, then review the affected files and **Structure** findings. Each finding shows its function, location and suggestion and starts selected. Deselect findings, choose goals or enter instructions before choosing **Generate draft**. Dext sends the selected requirements with the source. The progress panel shows generation, validation and repair attempts. Review the diff and choose **Apply** to write the changes. This example prefills the path, scope and instructions.

```ts
import { api } from "dext";

await api.refactor({
  path: "team/explain.ts",
  range: "dependencies",
  input: "Extract the duplicated formatting logic",
  echo: true
});
```

Import the namespace in Code. Select a configured agent before running.

```ts
import { team } from "dext/api/team";

const answer = await team.explain("search result pagination");
console.log(answer.text);
```

- Dext searches `.dext/api`, directories in `dext.apiDirectories`, then global APIs. Global resources are local to one machine. Keep shared dependencies in the project.
- When the project has `.dext/api/**/*.ts`, Dext syncs `.dext/api/dext.d.ts` for signatures, result types, and project MCP tools, and `.dext/tsconfig.json` for module mappings. Dext creates `.dext/package.json` only if missing. Keep `"type": "module"`.
- For Node types, install project dependencies in `.dext` and add `/// <reference types="node" />` at the top of the API source. You can use `import fs from "node:fs/promises"`. The runtime supplies `dext`, so there is no need to install a package of that name.

### API authoring guidelines

{{apiGuidance}}

## Interactive UI

Before designing a workflow interface, read the [Dext UI Guide](./ui-guide.md) and choose the closest composition. Lead with the outcome and exceptions, then organize evidence. Check the rendered result against the guide before delivery. You can also open it from **UI Kit → UI Guide**. **Compositions** lists examples built from the [component catalog](./ui-guide.md#component-index).

Run **Dext: View Resources** and open **UI Kit**. Find a component by name and edit the TypeScript example to preview it. Click **Copy** or **Insert in Input** and run it in Code. The preview renders supported examples only.

Start with the component defaults. Pass a `motion` object for a local adjustment. For a reusable definition, call `ui.motion()`, derive a variant with `.with()` and pass `.build()` to the component. See [Motion examples](./ui-examples.md#motion-examples). Avoid delaying workflow steps to simulate animations.

For dialogs, floating messages and changes to data, see [Motion and examples](./ui-guide.md#motion-guidelines). Use **Play** in **UI Kit → Motion**. Choose sequential, staggered or parallel entry with `motion` on `Stack` or `Grid`. See [Choreography and interaction](./ui-guide.md#choreography-and-interaction) and [Standards and implementation references](./ui-guide.md#standards-and-implementation-references). For numbers and lists, call `view.updateComponent` with the same `id` so the view can animate from the previous state. History keeps the final result.

| Goal | Call | Reading the result |
| --- | --- | --- |
| Display a report | `const view = await ui.render(node)` | Writes to Output. Search, filter, and page through lists and tables in history |
| Submit once | `await ui.show(ui.Form(...))` inline or `ui.Dialog(...)` in a popup | Check `status`, then read `action` and `values` by field name |
| Update a preview or handle events | `const view = await ui.open(surface, handlers)` | Await `view.closed` and handle cancellation or close the view yourself |
| Ask for several fields | `await ui.form({ title, fields })` | Read `answers` by field ID after submission |

`await ui.render(node)` returns a `UiRenderView`. `await ui.open(form, handlers)` returns a `UiOpenView<T>`. Both expose `view.id` and `updateComponent`. Replace a whole display with `await view.updateContent(node)`. History keeps the final valid content. Use `await view.closed` to wait for the interaction to end. For a single submission or cancellation, `await ui.show(form)` returns a `UiShowResult<T>`.

The `ui.Form`, `ui.Dialog` or plain object passed to `ui.open` or `ui.show` accepts `notify?: boolean`. Omitting it or passing `false` keeps the panel silent. Set `notify: true` to request a response reminder in Dext or VS Code. This setting affects only the current panel's reminder. Waiting and interaction behavior stay the same. Shortcuts such as `ui.confirm` still send reminders.

`ui.render`, `ui.show`, `ui.open` and view updates omit plain object properties whose value is `undefined`. For example, `id: selectable ? "files1" : undefined` omits `id` when `selectable` is `false`. Missing required properties and `undefined` array elements still cause errors. Patches keep omitted properties unchanged. To clear a form field, use `await view.updateField("note", { value: null })` or `await view.setValues({ note: null })`.

Use `ui.List({ dataSource: ["Build", "Test"] })` for a short list. Add `searchable: true` and `pagination: { pageSize: 10 }` for larger collections that need lookup. For arrays of objects, supply a unique `rowKey` and an `itemTemplate` such as `ui.Markdown({ source: ui.field("content") })`. During a run, use `await view.updateComponent("report", { dataSource: rows })` to replace data in the list or table with `id: "report"`. Search terms stay in the UI and are excluded from form answers. History retains the final data and template.

This example displays a selection only after submission. Component builders return data synchronously. Compose a page with `children`. Pass handlers to `ui.open` for live events.

```ts
import { ui } from "dext";

const reply = await ui.show(ui.Dialog({
  title: "Choose what to check",
  children: [ui.Select({ name: "scope", label: "Scope", options: ["Current changes", "All files"] })]
}));
if (reply.status === "submitted") {
  await ui.render(ui.Text({ text: reply.values.scope }));
}
```
