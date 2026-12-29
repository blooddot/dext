# Dext Handbook

For **Dext {{version}}** and VS Code `{{vscode}}`. Dext syncs `.dext/HANDBOOK.md` in trusted local workspaces at startup, on API reload, and when the handbook language changes. Keep team conventions in project rules. Dext replaces edits to this generated file when it syncs.

[Getting started](#getting-started) · [References and review](#references-and-review) · [Conversations and history](#conversations-and-history) · [Plans and builds](#plans-and-builds) · [Code workflows](#code-workflows) · [Custom APIs](#custom-apis) · [Interactive UI](#interactive-ui) · [Managing resources](#managing-resources) · [Skills and rules](#skills-and-rules) · [MCP tools](#mcp-tools) · [Troubleshooting](#troubleshooting) · [Commands and settings](#commands-and-settings)

## Getting started

1. Open a project folder in VS Code. To use AI, install and sign in to Codex CLI, Claude Code, DeepSeek Harness, or Pi locally. Run **Dext: Configure Agent** to configure the CLI. For Pi, link your existing installation.
2. Run **Dext: Focus Input** and choose a backend and model. Expand **More options** if necessary. Available models, reasoning levels, presets, and tools depend on the backend and local configuration.
3. Select code in the editor and click **Add to Dext**. Switch to **Ask** and send “Trace the calls in this selection. Where are the entry point and tests?” Check the paths in the answer before proceeding.

| Goal | Mode | Try it |
| --- | --- | --- |
| Understand code or investigate an error | **Ask**, read-only | Which inputs trigger this error? Show the evidence. |
| Edit files and run checks | **Agent** | Fix the exception on empty input, add a regression test, and report the results. |
| Agree on a plan and implement it in stages | **Plan**, then **Build** | Plan pagination for search results. Include API changes, compatibility, and acceptance checks. |
| Repeat steps or generate reports | **Code**, runs TypeScript | Try the workflow below and save frequently used steps as a project API. |

In chat, Enter sends and Shift+Enter inserts a newline. Turn off `dext.submitOnEnter` to send with Ctrl+Enter or Cmd+Enter on macOS. In Code, always use Ctrl/Cmd+Enter or **Run**.

**Permissions**  Enable project resources only if you trust the project. Ask starts read-only. Check the command and target path before approving a tool request. **Allow once** may permit writes. **Deny** declines that request. The **Permission** selection in Agent and Plan applies to the current conversation. **Workspace write** allows writes within the project. **Full access** permits access outside the project and skips tool permission prompts. Code scripts can use Node directly. Review scripts, dependencies, and external calls before running them.

| Backend | Tips |
| --- | --- |
| Codex | Models and defaults come from the local CLI. Choose Reasoning and Speed where supported. |
| Claude Code | Uses your CLI sign-in. Tool approvals and questions appear in the conversation. |
| DeepSeek Harness | Check the permissions required by the preset. Some presets are available only for writes or Build. |
| Pi | Configure models and credentials in Pi. Use Plugins to enable packages for the conversation. Planning stays read-only. Edits and Build require explicit Full access. Pi does not support Workspace write. |

**For agents consulting this guide**  Read the sections relevant to the task. Check project files and the generated `.dext/api/dext.d.ts`, if present, for available resources, arguments, and return fields. The Code kernel provides the `dext` module. A chat agent may have different tools. Examples grant no permission to execute. Distinguish suggested UI actions, steps actually performed, and results that still need verification.

## References and review

- **Files and selections**  Type `@` in Input to pick a file, or hold Shift and drag files from Explorer. Use `@src/index.ts` for a file, `@src/index.ts#L3,1-L8,5` for a range, and `@src/` for a directory. Try “Read Custom APIs in @.dext/HANDBOOK.md and show how to reuse this step.”
- **Pasting**  Copy an editor selection or file and paste into Input to insert a reference. Use Ctrl/Cmd+Shift+V for plain text. The agent reads file references on demand. Recheck locations after edits.
- **Diagnostics and logs**  On an error or warning, choose **Add to Dext** to attach the diagnostic or **Fix with Dext** to start a fix. Select terminal output and add it from the context menu. Check logs for sensitive information before sending.
- **Images and video**  Paste or drop an attachment and open its preview to mark areas of interest. For video, select a frame. Media support depends on the backend and model. When answering a question or editing a queued message, focus the target input before adding attachments.
- **Reviewing edits**  Open a diff from the turn's changed files. Select code in the diff editor and click **Comment**. Choose **Add to Input** to include it immediately, or collect comments with **Save for Review**, then run **Dext: Add Review Comments to Input...**.

## Conversations and history

- Ctrl+Tab / Ctrl+Shift+Tab cycle through tabs in display order. Alt+← / Alt+→ go back or forward through visited tabs and reading positions within a conversation. Closing a tab removes its positions.
- Home / End jump to the previous or next exchange. In text fields they still move the caret. Ctrl+Home / Ctrl+End jump to the top or latest message.
- Ctrl+F finds questions and answers in the current conversation. Enter / Shift+Enter move between matching turns. Esc closes Find. With focus in the Code editor or an empty conversation's input, Ctrl+F searches the input. Ctrl+H opens History. F2 renames the current conversation.
- With focus in the Dext sidebar, press Ctrl+T to start a conversation, Ctrl+W to close the active tab, or Ctrl+Shift+T to reopen closed tabs, most recent first. On macOS, use ⌘ instead of Ctrl except for Ctrl+Tab and Ctrl+Shift+Tab. Each window remembers up to 20 closed tabs until it reloads. Discarded drafts and queued messages stay discarded.
- Use **Dext: New Conversation** to separate tasks. Switch tabs to follow progress. Expand **Thinking** for details. Answer questions and handle approvals in the conversation that raised them. **Turn details** shows elapsed time and usage reported by the backend.
- **Queue** a new task by sending it during a run. Drag to reorder, edit, or withdraw queued messages. If the queue pauses after a failure or stop, review pending messages before clicking **Resume queue**.
- **Steer** the current task with **Steer the running turn** or Ctrl/Cmd+Shift+Enter when available in Codex, Claude Code, or Pi. Look for **User instruction** in the activity log to confirm delivery. With DeepSeek Harness, use the queue.
- **Stop and retry**  Stopping leaves prior writes in place. **Retry** on a failed Code turn starts over after confirmation. Check files and external calls first to avoid repeating side effects.
- Use **Dext: Open History** to resume, favorite, archive, or copy conversations, or add a turn to a new input. Deleting history leaves disk changes and may leave context stored by the CLI.

| Fork | When to use it | Context sent to the new conversation |
| --- | --- | --- |
| Fork conversation / Fork from here | Explore a different approach from the current or a selected turn | As much original context as the backend supports |
| Clean Fork | Keep the discussion while reducing the influence of old tool output | Questions and answers only. Earlier Thinking remains visible in the UI |
| Selective Fork | Continue part of a discussion | Selected questions and answers |

## Plans and builds

1. In **Plan**, describe the goal, scope, constraints, and verification steps. Click the resulting filename to view the `.plan.md` file. Plans default to global storage. To save new plans in the project, set `dext.storage.location` to `workspace`. Choose the directory with `dext.planDirectory`. Existing files stay in place.
2. Discuss a linked plan in **Ask**. Click **Edit** to revise it in Plan, or edit and save it in the editor. Confirm the selected plan and saved contents before clicking **Build**. Unlinking keeps the file.
3. Build executes the saved plan. Dext continues while work remains and progress is possible. Once all tasks report completion, final automated verification must pass for **Completed** status. Check off manual acceptance items separately.
4. **Stopped** means execution was interrupted. **Blocked** means remaining tasks cannot proceed. **Incomplete** can indicate repeated lack of progress or a turn limit. Resolve the issue and run Build again to reuse progress on unchanged tasks.

When editing by hand, put top-level numbered checkboxes under `## Tasks`. Group phases with third-level headings if needed. Reserve `## Acceptance` for checks that require a person.

```md
## Tasks
1. [ ] Handle empty input and run the relevant unit tests.
2. [ ] Update the examples and check that they run.

## Acceptance
1. [ ] Check the empty state message in the actual client.
```

Customize plan instructions in `.dext/rules/plan.md`. Keep recognizable task and acceptance headings so the progress panel can read them.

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

This table lists required fields in each method's options object, drawn from the built-in registry. `ui.show` accepts a form or dialog directly. `ui.render` also accepts a display node. See below for component builders, ongoing interaction with `ui.open`, and project-defined `mcp` tools.

| Call | Required fields | Result after await |
| --- | --- | --- |
{{methods}}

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

Import the namespace in Code. Select a configured agent before running.

```ts
import { team } from "dext/api/team";

const answer = await team.explain("search result pagination");
console.log(answer.text);
```

- Dext searches `.dext/api`, directories in `dext.apiDirectories`, then global APIs. Global resources are local to one machine. Keep shared dependencies in the project.
- When the project has `.dext/api/**/*.ts`, Dext syncs `.dext/api/dext.d.ts` for signatures, result types, and project MCP tools, and `.dext/tsconfig.json` for module mappings. Dext creates `.dext/package.json` only if missing. Keep `"type": "module"`.
- For Node types, install project dependencies in `.dext` and add `/// <reference types="node" />` at the top of the API source. You can use `import fs from "node:fs/promises"`. The runtime supplies `dext`, so there is no need to install a package of that name.

{{apiGuidance}}

## Interactive UI

Before designing a workflow interface, read the [Dext UI Guide](./UI-GUIDE.md) and choose the closest composition. Lead with the outcome and exceptions, then organize evidence. Check the rendered result against the guide before delivery. You can also open it from **UI Kit → UI Guide**. **Compositions** lists examples built from the components in the table below.

Run **Dext: View Resources** and open **UI Kit**. Find a component by name and edit the TypeScript example to preview it. Click **Copy** or **Insert in Input** and run it in Code. The preview renders supported examples only.

For dialogs, floating messages and changes to data, see [Motion and examples](./UI-GUIDE.md#motion). Use **Replay** in **UI Kit → Motion**. Choose sequential, staggered or parallel entry with `motion` on `Stack` or `Grid`. See [Choreography and interaction](./UI-GUIDE.md#choreography-and-interaction) and [Standards and implementation references](./UI-GUIDE.md#standards-and-implementation-references). For numbers and lists, call `view.updateComponent` with the same `id` so the view can animate from the previous state. History keeps the final result.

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

| UI Kit category | Builders |
| --- | --- |
{{components}}

## Managing resources

Run **Dext: View Resources**. **Project** contains team resources. **Global** contains local resources. **Dext** includes built-in APIs and Node and JavaScript references. Import Node modules by name and use JavaScript globals directly.

1. Choose **New API / New MCP / New Skill / New Rule**. Check the resource type and Project or Global scope. Use **Edit in Dext** for existing entries.
2. For an API, a rule, or a Skill created with **Describe**, describe the goal and sample inputs. Dext validates the draft, creates the files, and opens the main file. Click filenames to inspect related files. For APIs, check **Execution flow**. Before further edits, **Undo creation** moves the newly created files to the trash. Dext blocks undo if there are unsaved or external changes.
3. Continue editing in the same conversation or choose **Edit in Dext** on a resource. Review changes in the VS Code diff editor and choose **Apply** to save or discard the draft. If a filename or save conflict occurs, the draft remains available for revision.
4. Confirm the connection and tools for MCP, or the installation for a GitHub Skill. After saving, try the resource where you intend to use it. Removing one Skill from an imported pack uninstalls the whole pack.

| Project path | Purpose |
| --- | --- |
| `.dext/api/` | Importable TypeScript workflow modules |
| `.dext/templates/` | Common template location. Pass the file path as `source` to `template` |
| `.dext/skills/<id>/SKILL.md` | Reusable task instructions and supporting files |
| `.dext/skill-packs/` | Conversation menu manifests, imported pack sources, versions, and commands |
| `.dext/rules/` and `.dext/rule-packs/` | Rule text and conversation menu manifests |
| `.dext/mcp/` | MCP server and tool manifests |

**Template example**  Save this as `.dext/templates/summary.md`. Set known fields with `values`. The model fills the remaining fields. The caller can save the rendered text returned by `template`.

```md
---
dext-template:
  format: markdown
  title: Report title
  summary: Summarize this change in one sentence
---
# {{title}}

{{summary}}
```

```ts
import { template } from "dext";

const report = await template({
  source: ".dext/templates/summary.md",
  input: "The search box now lets users clear the query.",
  values: { title: "Release notes" }
});
console.log(report.text);
```

## Skills and rules

The **Skills** and **Rules** menus in Input show installed resources listed in project and global pack manifests. A button is hidden when its menu has no entries. Standalone Skills remain available in Code and APIs.

For example, if `.dext/skills/review/SKILL.md` exists, create `.dext/skill-packs/team/pack.json` and reload resources to list it under **Skills**.

```json
{
  "name": "Team",
  "skills": [{ "id": "review" }]
}
```

**Skills describe how to perform tasks.** Select a Skill under **Skills** to make it available to the backend in the current conversation. Type `/` at the start of a chat message to find commands provided by selected Skills. To invoke one explicitly in Code, use `await skill({ skill: "review", input: "Review current changes" })` with an installed ID. Skills default to read-only. Pass `apply: true` only to allow writes.

**Installation and updates**  When creating a Skill, select **Describe** to author it or **Import** to paste a public GitHub repository, directory, or SKILL.md link. A repository URL defaults to the latest stable release when available. Use a tag or commit link to pin a version. Review the source and candidates, click **Install**, then select the Skill under Skills. Use **Update Skill pack** for updates. After switching backends, check for a matching or shared variant.

**Rules describe conventions to follow.** Save the text in `.dext/rules/review.md`. To make the rule selectable under **Rules**, create `.dext/rule-packs/team/pack.json` and reload resources.

```json
{
  "name": "Team",
  "rules": ["rules/review.md"]
}
```

New conversations start with no rules selected. Ask, Agent, and Plan load rules in selection order. Deselecting a rule takes effect next turn. Start a new conversation to exclude old instructions from history. In Code, pass `rules: ["review.md"]` and `skills: ["review"]` to individual calls to `ask`, `agent`, `plan`, or `template`, using available resources.

## MCP tools

1. In **New MCP**, specify a server and scope. For stdio, supply a command and arguments. For HTTP, supply the endpoint. Review the command or address before connecting. Store tokens with **Dext: Set MCP Access Token** to keep credentials out of project manifests.
2. Confirm the configuration and click **Discover tools** to run the command or connect. Select only the tools you want to expose. Click **Save MCP** to save and open the `.jsonc` manifest. Replace the example command `my-docs-mcp` with your installed server.

```jsonc
{
  "name": "docs",
  "transport": "stdio",
  "command": "my-docs-mcp",
  "args": ["--stdio"],
  "tools": [{
    "name": "read",
    "description": "Read a document",
    "inputSchema": {
      "type": "object",
      "properties": { "uri": { "type": "string" } },
      "required": ["uri"]
    }
  }]
}
```

3. Check the connection and manifest diagnostics in Resources. Test with known read-only input. In Code, use `import { mcp } from "dext"` and call `await mcp.docs.read({ uri: "README.md" })`. For hyphenated names, use `mcp["team-docs"]["read-file"](...)`.
4. Check required and unknown arguments against the manifest. Read the declared output fields when a schema is present. Otherwise inspect `content`, `structured`, or `images` in the `mcpRaw` result. Project manifests can contribute types. Global manifests are local to this machine. Check chat CLI tool configuration separately from Code.

## Troubleshooting

| Symptom | Check first | How to verify |
| --- | --- | --- |
| No model or startup failure | Check the CLI path and login in a terminal, then review Configure Agent | Start a new Ask conversation and try a simple question |
| Missing project resources | Workspace trust, project root, scope, and discovery directories | Refresh Resources and inspect names and diagnostics |
| Code fails to run | Editor diagnostics, imports, and type dependencies | Use Alt+/ for completion in Input and run a minimal example |
| Unexpected built-in signature | Installed extension version and `.dext/api/dext.d.ts` | Reload the window and inspect the regenerated file. Avoid editing declarations manually |
| Unavailable Skill or command | Conversation selections, hidden Skills, pack manifest, and backend | Switch to a supported backend and type `/` to check commands |
| MCP completion works but a call fails | Manifest, connection, authentication, and arguments | Inspect the actual response. Declarations describe the contract |
| A turn appears stuck | Pending questions, approvals, and queue state | Open Turn details to distinguish user waits, tool execution time, and agent timeouts |

## Commands and settings

Find these commands in the VS Code Command Palette. Some require an active run or pending comments. The table lists default shortcuts. Search by command ID in Keyboard Shortcuts for your bindings.

| Command | ID | Windows and Linux / macOS |
| --- | --- | --- |
{{commands}}

Search for `@ext:blooddot.dext` in VS Code Settings. This table lists extension defaults. Check user and workspace values for the current project. Durations ending in `Ms` are in milliseconds.

| Setting | Default | Purpose |
| --- | --- | --- |
{{settings}}
