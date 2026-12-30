# Workflow and API reference

English | [简体中文](workflows.zh-CN.md)

[Back to README](../README.md)

Compose calls in Code mode and save repeated workflows as project APIs. This reference covers the TypeScript module a Code turn runs, built-in APIs, code references, custom APIs, Skills, and conversation history.

[Workflow language](#workflow-language) · [Built-in API](#built-in-api) · [Templates](#templates) · [File and selection references](#file-and-selection-references) · [Custom APIs and Skills](#custom-apis-and-skills) · [Conversation history](#conversation-history) · [Imports, Skills, and rules](#imports-skills-and-rules) · [Custom result types](#custom-result-types) · [Execution and previews](#execution-and-previews)

## Workflow language

Input uses Monaco in its existing panel, with the Code selector and footer controls in the same positions. Enter inserts a line in Code and Ctrl/Cmd+Enter runs it. Chat modes retain the configured send behavior; Shift+Enter inserts a line. An open completion list takes priority over sending.

Completion, hover, parameter help and diagnostics come from Monaco's TypeScript service, in Code mode only: Agent, Chat and Plan compose plain text, so a prompt there offers no TypeScript symbols at all. In Code, call trigger characters start parameter help, Escape dismisses it, and Ctrl/Cmd+Shift+Space requests it explicitly. F12 or Ctrl/Cmd+click opens the generated `dext` declaration. The composer paints the active VS Code theme — token colors *and* their italics or bold, names and punctuation included — and a Code turn's source in the conversation is colorized by the same grammar and theme, so the transcript looks like the input it came from. Agent, Chat and Plan prompts stay plain text there too.

File and image chips support atomic selection, deletion and undo. Copying, saved drafts and execution retain complete `@path` source. Long labels are shortened; hover shows the full path. Alt+Enter beside a chip opens the reference, and Ctrl/Cmd+Shift+V pastes literal text. Replace a chip to change its path. Native Find searches ordinary editing text, not the full paths hidden inside chips.

In Code mode, natural language belongs in an API string argument; text that is not valid TypeScript is a compile error.

```ts
import { agent, apply, ask } from "dext";

const analysis = await ask({ input: "Explain this implementation and give refactoring requirements:" });

const edited = await agent({
  input: "Implement the requested refactoring",
  apply: false,
});

// Report conclusions as text without producing a patch.
const summary = await agent({
  input: "Summarize the refactoring plan",
  apply: false,
  patch: false,
});

// The patch was automatically processed and consumed; reapplying is unchanged.
const applied = await apply({ result: edited });
```

Every patch returned by an Agent is automatically applied through the existing `apply()` host before the call completes, including `apply: false` results; there is no manual review. `apply: true` retains its direct-write permission and already-written changes that match their after-image are skipped. `apply: false` restricts the Agent process, but does not prevent the host from applying its result. Use `apply: false, patch: false` for text-only, read-only work.

After the attempt, the returned `AgentResult.patch` is cleared, including conflict/unchanged outcomes, and `summary` includes the status and original error. Calling `apply({ result })` again deterministically returns `unchanged` without writing. Execution history separately stores the application outcome; Conversation and History display one line with the file count or real error. Public `apply()` still validates programmatically constructed patches using the existing range, content, hash and workspace checks. Legacy patches are marked ignored; opening history never applies them.

A Code turn is an ordinary ES module. The whole TypeScript language is available — variables, functions, classes, `if`/`for`/`while`, `try`/`catch`, `async`/`await`, the standard library, and any Node built-in or npm package the workspace can resolve. Top-level `await` works because the entry file is imported as ESM.

Dext runs the file in one long-lived Node child process per workspace, started from VS Code's Electron binary with `ELECTRON_RUN_AS_NODE=1`. Every run re-registers the module loader with a fresh generation, so every workspace module is evaluated again and module-level state cannot leak between runs. Cancelling a turn kills the kernel, and the next run starts a fresh one; a crash in user code cannot take the extension host down. A run may call Dext APIs concurrently — for example with `Promise.all` — and `dext.workflow.maxConcurrency` (default 4, maximum 16) caps how many calls are in flight at once; calls beyond the limit wait in a queue.

A run waits for built-in Dext requests and for Promises returned by direct calls to functions statically imported from `dext/api/...`. For example, this keeps the turn open through the whole `fix` workflow, including awaited native file IO, timers and confirmation forms:

```ts
import { fix } from "dext/api/dev/fix";
fix("", "https://www.teambition.com/task/6ab36fad730476294198dade");
```

Automatic tracking applies at TypeScript (`.ts` / `.mts`, including Code mode) call sites: named imports (including `as` aliases), default imports, and member calls below either of them — `api.fix()` and `api["fix"]()` on a namespace, `release.audit()` on an exported object. The imported module can reexport the function. Calls retain their ordinary execution order and concurrency; tracking does not insert `await`. Use `await` to consume a result or order dependent work. A `main()` exported by the Code-mode buffer itself is still awaited. Unhandled workflow rejections fail the current run; `await`/`catch` and Promise combinators can handle them normally. Existing built-in API failures still fail the run.

This is an import-call boundary, not a wait for every asynchronous task in Node. Calls through copied function references, callbacks, `.call`/`.apply`, dynamic imports, relative imports and JavaScript call sites need explicit `await` (or a returned Promise awaited by their caller). Detached timers, listeners and background work started inside a workflow are not covered by its returned Promise: await that work inside the workflow when it must finish before the turn closes. Dext requests and output from a closed run cannot enter the next run. Cancelling kills the kernel; already dispatched host work may finish, but its late response is discarded.

There is no separate workflow language and no interpreter to learn. Files from the old Python-like `.dx` language are not read: migrate one with `node scripts/migrateDxToTs.mjs <file.dx>`, which rewrites what it can and reports what it could not convert for a human to finish.

### Text and value expressions

Expressions are ordinary TypeScript. Dext is not involved: the kernel evaluates the whole module, so any JavaScript expression behaves exactly as it does anywhere else in Node.

| Form | Example | Notes |
| --- | --- | --- |
| Template literal | `` `${answer.text} (${checked.exit_code})` `` | Interpolates any expression |
| Concatenation and arithmetic | `"Review: " + text`, `2 + 3 * 4`, `7 / 2`, `2 ** 8` | `7 / 2` is `3.5`; use `Math.floor(7 / 2)` for integer division |
| Arrays and objects | `["a", "b"]`, `{ id, label }` | Literals, spread and destructuring work normally |
| Indexing and slicing | `text[0]`, `text.slice(1, 4)`, `[...text].reverse()` | `slice`'s end is exclusive; strings are immutable |
| Membership and search | `text.includes("done")`, `list.indexOf(value)`, `"key" in record` | Use whichever the value supports |
| Equality | `a === b`, `a !== b` | Strict equality; `==` applies type conversion |
| Comparison and logic | `a < b`, `a && b`, `a \|\| b`, `!a`, `a ?? b` | Operands follow normal JavaScript rules |
| Optional chaining | `result.patch?.title ?? ""` | Reads a field only when the value is present |

`Math`, `JSON`, `Number`, `String`, `Array`, `Object` and `Date` are the standard built-ins, and there is no Dext-specific list of methods or helpers to learn. A few forms from the removed language have no direct equivalent: use a template literal instead of an f-string or `%` formatting, `Math.floor` instead of `//`, an array instead of a tuple, and `Number(value)` instead of `int(value)` or `float(value)`.

A plain assignment is not a workflow step. `ask`, `plan`, `agent`, `template` and `skill` accept `echo`: without `echo: true` their step stays out of Output, while the caller still receives the result. `ui.render` appends its read-only component tree to Output by default. Interactive UI calls, `terminal`, `apply` and `mcp.*` keep their results out of Output. `console.log` and `console.error` add process-output steps that carry text only, with no invocation and no duration.

The old interpreter's resource limits (`while` iteration count, `range` size, folded items, import depth) went with the interpreter. Standard Node and TypeScript limits apply.

## Built-in API

- In **Resources**, choose **New API**, **New Rule** or **New Skill** to start a Code conversation showing the `api.create` call. Check the **Project / Global** destination in the form, enter a description and click **Create**. Dext validates the files, creates them and opens the main file. Click its name to open supporting files. APIs also have an execution flow action. **Undo creation** moves the group to the trash if all files are unchanged. Continue in the same tab to revise the files, review the VS Code diff and click **Apply**. Conflicts keep your draft available. Changing the destination copies supporting files too.
- **New MCP** generates an editable connection configuration. Review the command or URL before clicking **Discover tools**, select tools and click **Save MCP**. For **New Skill → Skill from GitHub**, check the GitHub candidates and files before clicking **Install**.
- `ask({ input, workspace?, cli?, model?, echo? }) -> AskResult`
- `plan({ input, save=true, location?, workspace?, cli?, model?, echo? }) -> PlanResult` — `save=false` returns the plan text only, with no file and no `planPath`; `location` (`"global"` or `"workspace"`) chooses where this call saves and defaults to `dext.storage.location`.
- `agent({ input, apply=true, patch=true, workspace?, cli?, model?, echo? }) -> AgentResult` — `patch=false` reports conclusions as text without producing a patch.
- `template({ input, source, values={}, workspace?, cli?, model?, echo? }) -> TemplateResult` — renders text from a template file ([templates](#templates)).
- `apply({ result }) -> ApplyResult` — an `AgentResult` without a patch returns `unchanged`; a malformed patch still throws.
- `terminal({ command, cwd=".", env={}, timeout_ms=120000 }) -> TerminalResult` — runs an arbitrary command in the platform shell. `env` supplies string environment variables to that command.
- `skill({ skill, input, apply=false, workspace?, cli?, model?, echo? }) -> SkillResult`
- `mcp.<server>.<tool>({...})` — calls a configured MCP tool.
- `ui.select | ui.radio | ui.checkbox | ui.input | ui.confirm | ui.alert | ui.form` — see [UI interactions and forms](#ui-interactions-and-forms).

Every one of them is an export of the `dext` module:

```ts
import { ask, agent, ui } from "dext";
```

Each call takes exactly one object of named arguments and returns a promise of a JSON-serializable value. `cli` and `model` remain per-call overrides; `reasoning` and `speed` are fields of the Codex `model` object, and [Agent configuration](agents.md#general-configuration) describes each form:

```ts
const answer = await ask({ input: "Explain this code", cli: "claude", model: "sonnet" });
```

Node built-ins and workspace packages work directly, because the code runs in a real Node process: `import fs from "node:fs/promises"` and `import path from "node:path"` behave exactly as they do in any other Node program. There is no capability gate and no `node.*` or `js.*` namespace: model-written code in the kernel has the user's full permissions. `terminal` and `apply` have no confirmation dialog; the existing workspace-trust checks remain, but they are no longer a security boundary.

**Dext: View Resources** opens the resource tab. Its **Project** and **Global** scopes list the file APIs, MCP manifests, rules and Skills of that scope; its **Dext** scope lists the callable APIs Dext ships and, beside them, a read-only **node** and **js** reference: one entry per Node built-in module (`node:fs/promises`, `node:path`, `node:url`, …) and per global Node or ECMAScript provides (`process`, `Buffer`, `fetch`, `setTimeout`, `JSON`, `Array`, `Intl`, …). The reference is generated from the declaration files themselves — `@types/node` and TypeScript's own `lib.es*.d.ts` — so every signature is the one the editor and the kernel resolve and every description is the JSDoc the declaration carries; no description is written by hand. Opening an entry lists every member with its signature, parameters, return value and documentation, and the specifier line copies the exact module specifier. These entries document what code may `import` or read as a global; they are not Dext APIs, so they offer no Insert reference action and cannot be called as `node.*` or `js.*`.

`print` is gone. `console.log(...)` and `console.error(...)` are captured as process-output steps and forwarded to the real streams, but they are not Dext results: they carry no invocation and no duration. Return a value, or call an API, when the run needs a typed result.

The kernel and extension host exchange JSON. Dext omits `undefined` properties of plain objects and rejects `undefined` at the root or in arrays. Functions, symbols, `bigint`, non-finite numbers (`NaN` and `±Infinity`), `Map`, `Set`, `Buffer`, typed arrays and circular references cannot cross this boundary. General API calls convert `Date` to ISO strings and accept classes with `toJSON()`, with a nesting limit of 64 levels. UI component trees and updates require plain JSON and have separate size and depth limits. Errors identify the offending path. For example, `{ cache: new Map() }` fails at `cache`.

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

### Plan documents

Plan is the single planning entry, including `plan()`. A Plan turn investigates the workspace and writes a document; Building that document re-reads the file, so edits the user made in the editor are what the Agent executes. Tasks report progress through the plan task list, and completion requires those reports rather than a claim in prose. Custom `.dext/rules/plan.md` changes presentation only. No Spec mode, `spec()` API, or separate execution engine is introduced.

A Plan turn returns a chat reply plus a Markdown document that Dext saves as a `.plan.md` file. Calling `plan()` from code saves the same way: `save` defaults to `true` and the result carries a `planPath`, while `save: false` returns the text only. `location` picks Dext's global storage or the project plan directory for that call alone; it never changes `dext.storage.location` or `dext.planDirectory`. Under `global` storage `planPath` is the file's absolute path, which any Node `fs` call can read; under `workspace` storage it stays the workspace-relative plan path that Plan history stores. A failed write fails the call, and an empty plan or an untrusted workspace returns no `planPath` instead of a path that does not exist.

Each conversation can have one selected plan. Generate or choose a document in Plan and switch to Ask to discuss the latest saved version. Open it by clicking its name, choose another from the menu, click Edit to return to Plan, or use × to detach it without deleting the file. Agent and Code hide the toolbar and retain the selection. A successful Build clears the selection. A stopped or failed Build retains it.

Ask receives a read-only reference and answers the current question. Plan saves the complete document and shows a short proposal or revision summary. Dext counts phases, tasks and user checks from the document, including changes in task count. It also counts files when listed as one backtick-quoted path per bullet.

Headings, table headers, captions and verification labels follow `dext.outputLanguage` for English, Simplified and Traditional Chinese, Japanese and Korean. The default `native` lets the model choose from the request. Select `auto` to follow the operating system language. Revisions preserve the document language unless you request a translation. Code, commands, paths and protocol markers stay unchanged.

A small plan includes an overview, goal, design, files, tasks and verification. Add context, decisions, open questions, user acceptance, risks, rollback and scope when relevant. Older English plans remain readable. The setting, its workspace override, and the limit on hidden model reasoning are described in [Agent configuration](agents.md#interaction-language).

Diagrams are ordinary fenced `mermaid` blocks inside the document. Open the plan and press `Ctrl+Shift+V` (`Cmd+Shift+V` on macOS, or **Open Preview to the Side**) to render them with VS Code's built-in Markdown Preview; Dext adds no renderer or preview command. The instruction keeps each diagram deliberately small — at most 12 nodes and 3 subgraphs, quoted node labels, no HTML or custom styling — and requires one sentence of prose after it, so the file still reads correctly as raw Markdown or on a host without Mermaid.

`## Tasks` is also the input to Dext's task panel when the plan is built. Keep every task as a flat, top-level numbered checkbox. Dext parses every checklist line in that section, so a nested checklist adds phantom tasks; a `##` subheading ends the section, and only `###` phase headings may group tasks. The panel shows one row per phase with its `done/total` step count, and expanding it reveals the steps with their own status, so an unfinished or failed step stays visible. A phase without tasks is not a row. Dext numbers the parsed tasks in order as `plan-1`, `plan-2`, and so on, and a new task stays unchecked.

`## Acceptance` is the other half of that panel: the checks only the user can perform, in their own environment, interface or business system. Dext counts it as its own group with its own `checked/total` header, so `17/17` tasks with `0/3` acceptance reads as "the Agent finished, the user has not confirmed yet". Only the user can check an acceptance box; the Agent's task reports never touch that group, and no acceptance item can appear as a development task. Acceptance never blocks or continues execution: the turn still ends when every task is reported complete and final verification passes. A plan without `## Acceptance` is unaffected — no migration, and its execution, resume and completion behaviour is exactly as before.

To replace this template, create `.dext/rules/plan.md` in the workspace. Its contents become the whole plan-document instruction, so a project can use its own sections; the response delimiters that separate the chat reply from the saved document are appended by Dext and are not part of the overridable rule. Dext still applies the configured interaction language, so a custom template keeps its headings and structure while the body follows `dext.outputLanguage`.

### Templates

A rule can only ask a model to follow a template, so a model that drifts changes the output's structure. `template` removes that: the model fills the template's fields, and Dext renders the headings, the section order and the list markers from the template file itself. A model can therefore never add, rename, reorder or drop a section.

Use it whenever an API emits a document — release notes, reports, changelog entries, generated scaffolds — rather than asking for prose and assembling markdown around the result: the skeleton belongs in the template file, so a later edit to the layout never touches the API code.

A template is a text file whose YAML front matter declares the required `format` and one entry per field, followed by the body that places those fields with `{{field}}` placeholders. A field entry is either a description string or a mapping:

```markdown
---
dext-template:
  format: markdown
  number: Four-digit record number, for example "0081"
  title: Short title naming the decision
  status:
    type: enum
    values: [accepted, rejected, deprecated]
    description: Decision status
  positive:
    type: lines
    description: One benefit per line
  sources:
    type: lines
    optional: true
    description: External sources; leave empty for a purely local decision
---

# ADR-{{number}}: {{title}}

## Status

{{status}}

## Consequences

### Positive

- {{positive}}

## References

- {{sources}}
```

- `format` is required, and is `markdown`, `text`, `json`, `toml` or `yaml`. It belongs to the template rather than to the call, and it is read when the template is loaded, so a missing or misspelled one is reported there instead of being guessed from the file name. Markdown owns the section rules described below; every other format is rendered literally. `json`, `toml` and `yaml` are parsed after rendering, so an answer that does not produce a valid document is rejected and asked for once more with the parser's own error. `format` is reserved: no field may take its name.
- `type` is `string` (default), `lines` or `enum`. An `enum` needs `values`, and the field's value is validated against them.
- A `lines` field is a newline-separated list. Every item repeats the placeholder's line, so the template's own `- ` prefix becomes the bullet. List markers a model adds anyway are stripped in a Markdown template only; in every other format they are part of the value. `separator` is inserted *between* those repeats — the indentation stays the placeholder line's own, so a JSON array needs `separator: ",\n"` and no trailing comma on the line.
- `optional: true` lets a field come back empty. The placeholder's line disappears, and if that leaves the section with no content its heading disappears too — that is how `sources` above vanishes for a purely local decision.
- Every declared field must appear in the body and every placeholder must be declared; a mismatch is reported when the template is read.
- `values` pins fields Dext owns. Those fields are excluded from the model's contract and win over anything the model returns, which keeps a counter or a module name out of the model's hands. Its entries are validated against the template.
- The call returns `text` and writes nothing. Deciding whether the result becomes a file, and where, is the caller's job: `fs.writeFile(path, created.text)`. A field the file name should follow is the caller's own value — pass it in `values` and reuse the same variable in the path, so the name and the text can never disagree.

The same template contract renders any text format, so a JSON artifact is a template too:

```markdown
---
dext-template:
  format: json
  name: Package name, kebab-case
  version: Version, for example 0.1.0
  keywords:
    type: lines
    separator: ",\n"
    description: One item per line, each written as a quoted JSON string
---

{
  "name": "{{name}}",
  "version": "{{version}}",
  "keywords": [
    {{keywords}}
  ]
}
```

A field value is inserted verbatim where its placeholder sits, so the field's `description` is where a template states the quoting a position needs; the structure around it, including the comma between array items, comes from the template. For a parsed format the render is part of the model's contract: an answer whose render does not parse fails validation and gets the same single repair, with the parser's error as the diagnostic, while `z.toJSONSchema` still sends Codex and Claude the plain field schema. `format` is a reserved option and never a field, so it is never offered to the model.

The call returns the rendered text and nothing else, so the workflow decides what to do with it — here `number` and `slug` come from the workflow's own scope, ride into the template through `values`, and name the file the same way the heading names the record:

```ts
import { template } from "dext";
import fs from "node:fs/promises";

const number = "0081";
const slug = "medoid-selection";

const created = await template({
  input: "Record the decision we just made about medoid selection.",
  source: ".agents/skills/adr/references/adr-template.md",
  values: { module: "optimize", number, slug },
});
await fs.writeFile(`docs/decisions/${number}-${slug}.md`, created.text);
```

The call is read-only: it never edits the workspace, so it can always be repaired when its output does not match the template, including a render that does not parse as the declared format. It also never chooses a destination, so the same template can render to any path — and a name that must follow a field is composed by the caller from the value it supplied. Codex and Claude receive the template's fields as their native structured-output schema; DeepSeek Harness has no schema field in ACP, so its answer is validated against the same contract in Dext instead. The template must come from a trusted local workspace or from Dext's own global storage, because its content becomes part of the Agent instruction: `.dext/templates/<name>` is read from the workspace first and then from the global `templates` directory, which is where a global API keeps its own.

Project APIs live as TypeScript modules under `.dext/api/`. A module is imported by its path below that directory, so `.dext/api/workflow/feature.ts` is `import { feature } from "dext/api/workflow/feature"`. Global APIs are stored in Dext global storage and are available in every workspace; a project API with the same id takes precedence. The `dext.apiDirectories` setting adds further workspace-relative API directories, and `.dext/api` is always searched first.

A project-local API composes typed MCP, `agent`, and UI calls directly rather than importing intermediate phase APIs. A typical feature workflow reads context, makes a plan, gates on `ui.confirm`, implements, gates again, then validates. Rules live under `.dext/rules/`; every Agent phase declares the ordered rules it uses, and confirmable actions such as code generation and commit stay explicit UI gates.

UI APIs return a result and resume the current workflow; they do not require a separate callback registration. Assign the result when later steps need it:

```ts
import { ui } from "dext";

const confirmation = await ui.confirm({ message: "Apply this change?" });
if (confirmation.confirmed) {
  console.log("Continue");
}
```

The selected value, confirmation state, or input text is also rendered in Output and History after the interaction completes.

APIs that return a result use the shared `Result` contract. The public result kinds are `ask`, `plan`, `agent`, `template`, `apply`, `terminal`, `skill`, `ui` and `mcpRaw`, plus the generated `mcp.<server>.<tool>` kind for structured MCP tools. `ask`, `skill` and `template` are three names for the same `{ kind, text }` shape, and `PatchResult` is not a result kind: it is the shape of `AgentResult.patch`. Result variables and fields such as `AgentResult.patch` are typed by the generated declaration, so completion and hover work in the composer and in `.dext/api/*.ts`. Agent CLIs receive prior results as versioned `dext-result` JSON envelopes instead of interpolated strings.

`ask` is always read-only. `skill` is read-only by default and takes the same scope as `agent` when it is called with `apply: true`, because command execution is only granted by the write scopes. `agent` and `plan` use the composer's `Workspace write` or `Full access` scope; in a trusted local workspace, `Workspace write` limits edits to the selected workspace. Code mode has no permission picker, so typed `agent({ apply: true })` calls use `Full access` by default. Dext itself can always persist Plan documents in its managed global storage. Both APIs default `workspace` to the current project root.

```ts
const answer = await ask({ input: "Explain this code:" });
const result = await agent({ input: "Implement the requested change" });
```

`terminal` is available only in a trusted local `file` workspace. Its `cwd` must stay inside the workspace, the timeout is capped at 10 minutes, and captured output is bounded. It runs without a confirmation prompt, so the workflow decides what is safe to run. It returns `TerminalStatus = "succeeded" | "failed" | "timed_out"`; a nonzero exit code is a typed failed result.

`console.log` and `console.error` render values in Dext Output and are forwarded to the process streams; they never write to the integrated terminal. Strings and primitive values are
shown as text. An object or array argument is rendered as indented JSON, with no depth limit, so a logged payload arrives whole instead of as `util.inspect`'s `[Object]`; a value JSON
cannot carry — a `Map`, a cycle — falls back to `util.inspect` at full depth. Format specifiers and the space join are Node's own, so `console.log("label", payload)` still reads as a label
followed by the value.

## File and selection references

Context is attached through readable `@path` tokens inside an API string argument:

- Copying a VS Code selection or choosing a file or folder inserts an `@workspace/path` token; a selection carries its range as `#Lstart,startChar-Lend,endChar`. A file outside the workspace uses a `@file:///...` token instead, with the same optional range. A document with no path of its own — a diff view, a local-history snapshot, an unsaved editor — has no token to point at: Dext adds nothing and says so, and the text stays ordinary input rather than becoming a copy.
- A directory token ends with a slash and references the directory without reading or expanding its contents.
- The token is rendered as an atomic Chip, can be removed atomically, and participates in undo/redo. Existing legacy marker, f-string, and nested-quote reference forms are migrated to this representation when loaded.

Selecting code in any editor, inside or outside the workspace, shows **Add to Dext** in a floating editor hover near the active selection cursor after a brief pause. The hover overlays the editor without adding a row or shifting code, and keeps keyboard focus in the editor. Click it to add the selected file range to Input. VS Code controls the hover's appearance and placement; symbol information may share the same hover. Toggle `dext.selectionActions.enabled` in Settings to show or hide this action immediately. Editor, file list, and file tab context menus use the same **Add to Dext** label and remain available when the selection action is disabled. Several files selected in the file list are all added in one go.

Press Ctrl+C (Cmd+C on macOS) on files in Explorer/Open Editors, an editor tab, or inside a file with no text selected, then Ctrl+V in Dext Input to insert references to the original paths. Multiple files and image files are supported without creating attachments. A visible editor hover keeps VS Code's normal content-copy shortcut. Ctrl+Shift+V pastes plain text rather than a reference. VS Code keeps its own copy wherever it has one: an Explorer copy still pastes the files themselves — into this window's Explorer or another one — and a file editor with nothing selected still copies the line. Only Open Editors and the editor tab area, which have no copy shortcut of their own, receive the path text — a tab that renders a webview panel keeps its own copy of the selection. Set `dext.copyFilePathOnCopy` to `false` to stop staging file paths on copy.

Hover over an editor error or warning and click **Add to Dext** to insert its file range, severity, source, code and message into the draft. If multiple errors or warnings overlap at the pointer, Dext adds them together.

Select terminal output and click **Add to Dext** in the terminal toolbar or context menu to attach the selected text as a log. Ctrl+Shift+C (Cmd+C on macOS) copies the output for pasting into Dext later. Ctrl+C still interrupts the running command.

The token stays readable text in the submitted input, and Dext never inlines file contents into the prompt: the Agent reads the referenced file itself. `ask`, `agent`, `plan` and `template` all accept these tokens in `input`.

The composer is Monaco's TypeScript editor, so highlighting, indentation, bracket matching and native editing behavior come from the TypeScript grammar. Code mode is plain TypeScript and nothing more: Dext adds the generated `dext` declaration, the workspace's own `.dext/api` modules, and the APIs in Dext's global storage as extra libraries, resolved by the same `dext/api/*` mapping the generated project gives VS Code (global modules use one appended virtual directory, after the project's candidates), and then completion, auto-import, signature help, hover, Go to Definition and diagnostics are the editor's own. `import { commit } from "dext/api/git/commit"` therefore resolves and type-checks in the composer, and its import specifier and named exports complete like any other module's. An export that is not imported yet is completed together with the import that binds it — typing `ask` offers `ask` with `import { ask } from "dext";`, and typing `commi` offers the workspace API's own `commit` with its `import { commit } from "dext/api/git/commit";`; inside `import { … } from "…"` the module's exports are offered without any edit. The names are read out of the declaration and the API sources, never guessed from a name's shape: `git` is a directory, not an export, so typing it offers nothing and `.dx`-style qualified calls are not translated. A run that still used one of those names without importing it fails with the import to write: `git is not defined` is followed by `use: import { commit } from "dext/api/git/commit";`.

### Read references with ref

Import `ref` from `dext` in Code. Use `FileRef` for one file, `Ref` for one structured reference, or `readonly Ref[]` for several. Declare a union such as `string | Ref` when a parameter accepts multiple forms. Paste, drag and drop, and Add to Dext use the parameter type to insert a string or constructor call. Existing strings keep readable chips.

```ts
import { ref, type Ref } from "dext";

export async function analyze(target: string | Ref | readonly Ref[]) {
  const sources = await ref.resolve(target);
  return sources.map(source =>
    source.kind === "codeRef" ? source.content : source
  );
}

await analyze("@src/Test.ts#L10,1-L30,1");
await analyze([ref.file("src/Test.ts"), ref.dir("src")]);
```

- `ref.file`, `ref.dir` and `ref.attachment` construct path references. `ref.selection()`, `ref.activeFile()` and `ref.symbol(name)` bind to the current editor or workspace symbol when consumed. Construction performs no file reads.
- `ref.parse(text)` returns each chip's `ref`, `expression` and zero-based half-open `start` and `end` offsets in order. Narrow unknown values with `ref.isRef(value)`.
- `await ref.resolve(input)` always returns an array in input order, including duplicates. Empty input, ordinary text, bare paths, URLs and unrecognized tokens contribute no references. Invalid explicit ranges throw. A failed read rejects the batch with its index. Resolve individually to handle partial failures.
- Reads require a trusted local workspace. The VS Code document includes unsaved edits. Text coordinates are one-based and structured ranges are zero-based, with UTF-16 columns and an exclusive end. External paths can be displayed and opened. Reads are limited to workspace files and Dext-owned attachments, including global storage.
- Narrow `ResolvedRef` by `kind`. A `codeRef` contains text, a `dirRef` omits directory contents and `media` carries image or video metadata, URI and path. `ref.snapshot(source)` accepts a single Dext snapshot. A `review` preserves the side, range and original text. An `output` carries the selected response.
- Pass references directly to the model with `await ask({ input: ref.selection() })`. The `input` of `ask`, `agent`, `plan` and `template` accepts `string | Ref | readonly Ref[]`. Only the call's own references contribute context. Explicit reads do not publish steps or send results to the model.

## Custom APIs and Skills

Custom APIs live in `.dext/api/**/*.ts`. Directory segments become namespaces and each file is an ordinary ES module:

```ts
// .dext/api/team/analyze.ts -> "dext/api/team/analyze"
import { ask, type AskResult } from "dext";

export async function analyze(input: string): Promise<AskResult> {
  return await ask({ input });
}
```

Import one by its path below `.dext/api`:

```ts
import { analyze } from "dext/api/team/analyze";

const answer = await analyze("Explain task filtering and its tests");
console.log(answer.text);
```

The file's entry function is named after the file: `analyze` for `analyze.ts`. Dext looks for that name when the module is itself the run's entry point — a different name is not recognised — and an importer decides how to call it. The export is not special otherwise — anything the module exports is available to the importer.

Split a longer API into helpers the ordinary way:

```ts
// .dext/api/playground/develop.ts
import type { TerminalResult } from "dext";
import { verify } from "dext/api/playground/verify";

function report(checked: TerminalResult): void {
  if (checked.status !== "succeeded") console.error(checked.stderr);
  else console.log(checked.stdout);
}

export async function develop(): Promise<void> {
  report(await verify());
}
```

Helpers are ordinary functions: a module may export as many values as it likes, another module imports any of them, and recursion, classes, generics and npm packages all work. There is no required result type — the entry function may return a Dext result, a plain value, or nothing. Completion, signature help and hover in `.dext/api/*.ts` come from VS Code's TypeScript service against the generated declaration.

### Managing APIs

Use one public API per file. Give the entry function the same name as the file. Collect public entries in the namespace root's `index.ts`. For `team.analyze`, use this `.dext/api/team/index.ts` file.

```ts
import { analyze } from "./analyze.ts";
export const team = { analyze };
```

In Code, use `import { team } from "dext/api/team"` and call `team.analyze(input)`. Top-level entries use named re-exports in `api/index.ts`. Create updates standard indexes, Undo restores the original, and deleting an API in Resources removes its export. Dext stops if custom index logic prevents a safe edit. Keep the index in sync when editing manually or with an Agent.

In **Resources → Project / Global → API**, use the following actions.

- **Check all APIs** checks saved entries in the current scope. **Check API** opens details with clickable source lines. The next list read invalidates results when the entry or index changes.
- **Structure** flags files over 300 lines, entries over 40 lines, other functions over 50 lines, more than five parameters or three control-flow levels, identical function bodies, extra exported functions and missing namespace exports. Complexity hints are advisory.
- **List resources in Code**, structure checks and reference searches run `api.list()`, `api.check()` and `api.references()`. Copy the calls to use their results in workflows. `api.format()` leaves unsaved edits in VS Code. `api.delete()` lists the affected files for confirmation before moving them to Trash.
- Switch scopes in the list. In API details, use **Open source** to format the document in VS Code or **Edit in Dext** to describe changes. Use **Insert reference** beside the signature or refresh **Structure** to check again.
- **Refactor** opens a Code conversation with a prefilled `api.refactor(...)` call. Calling `await api.refactor()` opens the same form. Review the scope, select Structure findings and add instructions. The progress panel shows generation, checks and repair attempts. It edits the entry by default. Opt into splitting to include private TypeScript modules in the entry's sibling directory of the same name. Avoid naming exported helpers after their files so they stay out of the API list. Dext checks the Agent's draft for structure, types and entry compatibility. It compares conditions, constants, prompts, call order and arguments, awaits, error handling and side effects against the original files. If checks fail, the Agent receives the diagnostics and can make up to two automatic repairs. Remaining problems are reported without writing files.
- Refactoring must resolve duplicate bodies, long functions and new structure issues. The entry may have up to 40 lines and other functions up to 50. With splitting enabled, keep each file within 300 lines. An existing file length warning can remain in single-file mode. Each repair receives structure and behavior diagnostics together with a list of improvements to keep.
- Drafts and repairs follow the same static checks. Keep expressions at their original evaluation sites and avoid creating argument objects early. A synchronous validator can compute a constant, throw on invalid input and return that constant. A single-use nested function can return a report in one expression if it takes no arguments and directly initializes a constant in the same function body. When the checker cannot establish equivalence, it reports the difference and flags new calls to review so the Agent can inline just those expressions.
- Compare main file and entry lengths, duplicate bodies and warning counts in the result table. Review remaining advisories and the diff. **Apply** repeats the checks before saving. **Discard** drops the draft. Static analysis recognizes some function extractions, async wrapper merges and renames without executing the workflow. It cannot prove equivalence. Use **Edit in Dext** to change behavior.

### Execution flow

Every API detail page shows an **Execution flow** between its signature and Source. It is built statically from the module with tree-sitter; the module is never imported or executed. The main diagram is the statement-level control flow of the entry function, in source order: the entry node on top, one node per call (`prepare L4`), a `{…}` decision for each `if` with its yes and no branches, a loop node with its back edge for `while`/`for`/`do`, `try` as one step, and an `([结束])` node wherever a branch returns. A condition keeps its short string literals (`source.label === "no-plan"`) and folds a long one to `…`. Assignments, `console.log` and comments are not steps, and a statement the analyser does not recognise is skipped. A step that calls one of the six labelled top-level APIs directly, or a local wrapper of one, carries a `· ask`-style label. Only the entry function is walked: what happens inside a called function is not expanded.

The diagram is Mermaid rendered in the Webview: the entry flow as `flowchart TB`, or the function call graph as `flowchart LR` — each function with its source line, wrappers in the subroutine shape with their `· ask` label, rectangular helpers, `unused` dashes for a function no export reaches, and an outline for a creation-rule violation — when the entry function is missing, ambiguous or does not parse. Expand **Mermaid source** to read or copy it, and **Functions** for each node's line, role and outgoing calls. The section first shows a rendering status; if Mermaid fails it reports the failure and opens the source rather than leaving a blank area.

Only direct identifier calls are graphed. `.call`/`.apply`, callbacks, nested functions, dynamic imports, copied function references and calls below an exported object are outside the graph; calls inside comments and strings are ignored.

#### The single-purpose wrapper rule

Give every function one responsibility. A function that calls one of the six labelled top-level APIs must contain only that call: no second top-level API and no local helper call. Entry functions compose the wrappers and ordinary helpers:

```ts
import { ask, agent, type AskResult, type AgentResult } from "dext";

async function askForPlan(input: string): Promise<AskResult> {
  return ask({ input: `Plan: ${input}` });
}

async function runAgent(input: string): Promise<AgentResult> {
  return agent({ input });
}

export async function <leaf>(input: string): Promise<AgentResult> {
  await askForPlan(input);
  return runAgent(input);
}
```

Creating a new API is blocked when a function makes two labelled calls (including repeated calls to one API), or when a labelled wrapper also calls a local helper. The generated draft text and the detail page name the function, line and a fix. Existing APIs still save, so an upgrade cannot make a historical workflow uneditable; their detail page still shows the issues. The rule is deliberately strict: move argument preparation into the entry function or into a separate helper that the entry calls.

### Generated types

Dext generates the `dext` project a workspace's editor reads, and the workspace commits it. It is written on every API reload, and every path in it is relative, so the same files work on another machine and in CI:

- `.dext/api/dext.d.ts` — the `dext` module: every built-in API, the `ui` group, the `mcp` group, every result interface, the JSON-boundary rule, and the MCP tools this project's own `.dext/mcp/**/*.jsonc` manifests declare. **Open built-in API definition** and F12 open this file.
- `.dext/tsconfig.json` — a strict `nodenext` project that maps `dext` at `./api/dext.d.ts` and `dext/api/<id>` at the API module itself (`dext/api/team/analyze` names `api/team/analyze.ts`, the same search order the kernel loader uses, including any directory the project adds to `apiDirs`), and includes `api/**/*.ts`. It sets `erasableSyntaxOnly: true`, so syntax Node's type stripping cannot erase — `enum`, `namespace`, parameter properties and decorators — is an editor error; the kernel refuses it with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`.
- `.dext/package.json` — marks that directory as ESM, so the TypeScript service treats `.dext/api/*.ts` the way the kernel loads it, top-level `await` included, and declares the `@types/node` those files compile against. Dext creates it only when missing; the project owns its dependencies, scripts and other fields after that. Keep `"type": "module"` for the ESM workflow project.

Dext regenerates the declaration and tsconfig on reload and creates `package.json` only if missing. Trusted local workspaces also get the workspace handbook at `.dext/HANDBOOK.md` and task guides under `.dext/handbook/` even without project APIs. Open **UI Kit → UI Guide** for layout guidance and runnable examples. Agent and API drafting prompts point to the available guide for APIs with UI. Each file syncs independently and Dext preserves handwritten files. [Output language](agents.md#interaction-language) selects the language for all of them. Run `npm run check:workspace-types` in the Dext repository to check the generated files, including the handbook, and the presence of the manifest. The check leaves project dependencies untouched. APIs in Dext's global storage stay out of the generated project because a committed file cannot name these machine-local paths; the composer registers them separately as virtual extra libraries, so Code mode still completes and type-checks a global `dext/api/<id>`. A global MCP manifest is likewise absent from the declaration (see [MCP configuration](mcp.md)).

Node built-ins are ordinary imports — `import fs from "node:fs/promises"`, the way a custom API reads or writes a file — and it takes two steps before the editor agrees. Install the declared definitions once with `npm install` in `.dext`. The project also sets `types: []`, so that an unrelated `@types/*` package in the workspace cannot leak its globals into these files; that keeps `@types/node`'s ambient modules out of the program until a file asks for them, so a file that imports a Node built-in starts with `/// <reference types="node" />` — one such file is enough, because the types it pulls in belong to the whole program, and a project that imports no Node built-in needs neither the line nor the install. Code mode has no such line to write, so it reads the same declaration files from `.dext/node_modules/@types/node` — or from the workspace's own `node_modules/@types/node` when the project has none — and hands them to the composer's TypeScript service; that install is what makes `import fs from "node:fs/promises"` type-check and complete in a Code turn, and without it the import is a `Cannot find module` that also disables Run. Declare workflow dependencies directly in `.dext/package.json` and install them in `.dext`; commit the manifest and lockfile with the workflows.

The build also writes `dist/dext.d.ts` — the same declaration without any project's MCP tools. It is not read at runtime: `npm run check` runs `generate:dext-types --check` against it to prove the built-in surface still matches the registry, and it ships in the VSIX so the API surface can be inspected from the package.

VS Code's own TypeScript service then gives completion, hover, F12 and diagnostics in `.dext/api/*.ts`, and Monaco is handed the same declaration in memory for the composer. There is no separate API checker: **Dext: Reload APIs** refreshes the declaration and reloads the registry.

## Steering, queues and context references

During a turn, use Enter (Ctrl/Cmd+Enter if Enter to send is off) to queue messages in that conversation. Drag messages to reorder them. Hover over a message or tab to its buttons to reveal Steer (when available), Edit and Withdraw. The queue waits while you edit and continues after you save or cancel. If the queue was paused manually or after a failure or stop, choose **Resume queue** to continue. You can also clear the queue. Each message retains its mode, Agent and model. Permissions apply when the turn starts.

When Codex, Claude Code or Pi accepts live instructions, click the curved arrow (**Steer the running turn**) beside a queued message to send it to the running turn. Only that message leaves the queue once accepted. To send a draft directly, press Ctrl+Shift+Enter (Cmd+Shift+Enter on macOS). Accepted instructions appear under **User instruction** in Process. A rejected draft stays in the composer. A rejected queued message stays in the queue and pauses it for review. Steer uses the running model and sends eligible images through its native image input. Claude Code can start a second response if the first one ends before the instruction arrives.

Expand **Turn details** below the answer for timing and token usage. Elapsed time updates every second during a run. Conversation and History show the saved breakdown after completion. Dext summarizes the measured percentages locally without calling a model.

**Time breakdown** divides elapsed time among the agent and network, tool execution, blocking waits and local Dext work. Expand the rows for agent startup and execution time, tool counts and peak concurrency, reasons for waiting, context preparation, Skill loading, attachments and change detection. Code mode also shows the number of agent calls and breaks down local work further into Code initialization, script execution and result processing.

The bar counts overlapping time once. Blocking waits take priority, followed by tools, the agent and local work. Tool subtotals count each call separately and exclude blocking waits. The ranking shows up to three completed calls with measured durations.

**First response** measures time from the start of the turn to the first reasoning, text or tool activity. **First text** measures time to the first nonempty message. **Final answer stream** requires an explicitly identified final answer with streamed text. These measurements do not add to elapsed time. The context ring shows the latest reported occupancy. Cache and reasoning counts are included in the totals. Average output uses the entire turn duration. Costs, when available, are estimates. Details missing from older records or unavailable from a provider are omitted.

Pi clones the current session or forks before the next user message when Dext can verify a saved turn boundary. Otherwise Dext restores the selected visible history.

To add context to a queued edit or an answer, click in that field first. Paste an image, video or copied code selection, drop files, or use **Add to Dext** from the editor or Explorer. The field shows a chip for each reference. This also works for custom answers under single- and multiple-choice questions. Passwords stay plain password fields. Click the main input to direct new references there again.

Select code in a Dext or Git diff and choose **Comment** in the floating menu. Type directly below the selection. You can also right-click and choose **Dext: Add Diff Comment**.

- **Save for Review** keeps the comment beside the code. You can edit or delete it there. Comments last for the lifetime of the current extension process.
- **Add to Input** or the paper plane puts each comment on its own line. The chip shows the file, line numbers and diff side. Hover to inspect the original code and edit the comment beside the chip. The snapshot travels in the message body without a separate attachment. The original comment stays in the diff with an **Added to Input** label. Edits to it leave earlier snapshots unchanged.
- **Dext: Add Review Comments to Input...** collects new and edited comments. The picker opens only when multiple comments are pending.

## Conversation history

Enter at least two characters to search conversations, turn titles, prompts, replies and errors. Select a snippet to open the matching turn and highlight visible matches. Each conversation shows five hits at a time. Choose **Show more matches** for the next group.

Dext History is scoped to the current VS Code workspace. Conversations,
favorites, names, and open conversation tabs are restored after restarting VS
Code, but are not shared with other projects.

A search box at the top of History filters conversations by name, by each turn's prompt and by the reply text Dext saved for it, and a matching conversation shows how many of its turns matched.

In Conversation, click the prompt to expand or collapse the turn. Hover over the prompt or process summary to edit or copy the input from the summary row. Expand the process to copy its contents from the top right. The six footer icons let you copy the answer, retry, fork, reference the turn, copy the turn as Markdown or delete it. Expand the adjacent time and token summary for details. Click a file name in the changes table to open the file or use the **Diff** button in its row to review changes. Expand a command in Process to find **Open command output** when history saved more than the preview. A live command that kept only its beginning and end shows the truncation marker inline.

**Copy output** in Conversation and History puts both the original Markdown and an HTML version on the clipboard. Rich text editors can paste tables, headings, code blocks and web links. The HTML uses image descriptions in place of images. To paste the Markdown source, use your editor's **Paste as plain text** action. If the Webview cannot write HTML, Dext copies the original text through VS Code.

History turns offer fork, copy the input only, copy the turn as Markdown, add the turn to Input as an `@` reference, and delete from Dext, in that order, in both their toolbar and context menu. Older turns with an overflow file offer **Open saved turn text**. A turn that recorded the files it changed puts **Open changed files** before fork, and a changed file's path written in the answer's inline code links to that file's diff, with the reason that turn gave for it (`no stated reason` when the turn never named the file) on hover, and the turn body ends with a File / Change table that Dext renders from the record itself, listing every file it changed with the same reasons, each taken whole from the answer's per-file heading and the bullets under it when the answer wrote them, so the table appears whatever the answer happens to mention; clicking that link and clicking the toolbar button open the same VS Code multi-file diff, one tab per turn, against what the turn started from, the copies Dext kept when earlier turns ended (`HEAD` for a file no earlier turn touched), so that tab always keeps the whole folder tree on its left and jumps to the row you clicked. That multi-file diff also turns on VS Code's own changed-files list, so its left side shows those paths as a folder tree. Each row also carries an add-to-Input action: it inserts an `@path#Lstart,startChar-Lend,endChar` reference to the lines the turn changed, computed against the file as it reads now, so the next request can name that part of the diff; a file the turn only removed lines from gets the plain path. History's parent conversation toolbar offers continue, rename, fork, copy conversation as Markdown, add the conversation to Input, favorite, archive, and delete. Rename is available for conversations only.

Deleting a turn removes Dext's saved input/output record only. It does not erase CLI messages or undo file changes, and continuing the bound CLI session may still use the deleted turn's context. Dext retains CLI session IDs, including an empty conversation after its final displayed turn is deleted, so it can request the same session on restart. Resuming still requires that provider session to remain available. Retry appends a new execution to the conversation and can repeat write actions.

## Imports, Skills, and rules

Built-in APIs are imported from the `dext` module and are always available; `import` is ordinary ESM, so it also brings in Node built-ins, workspace files, custom APIs as `dext/api/<id>`, and npm packages. External files are not read until VS Code marks the workspace as trusted.

Skills are explicit packages. `skill({ skill: "name", input })` explicitly invokes the named Skill through the current Agent's native mechanism. Discovery order is `<workspace>/.dext/skills`, then `<workspace>/.dext/third-party`, then the workspace-relative directories in the `dext.skillDirectories` setting, then Dext global storage; earlier directories win duplicate names. `.dext/third-party` and the configured directories are searched at any depth, so a library that generates its own Skill layout (`<vendor>/.agents/skills/<id>/SKILL.md`) is found where it writes; the directory name holding `SKILL.md` is the id. `create` can place a skill in either scope.

### Conversation rules

In a trusted local workspace, open **Rules** at the bottom of the composer. Select individual Markdown files or a whole pack. In either menu, use the arrow beside a pack to collapse or expand it without changing the selection. New conversations start with no rules. Ask, Plan and Agent read the selected files in order on each turn. Code and resource drafts keep their own instructions. Clearing a rule stops new injections on the next turn. Codex can still send earlier developer messages containing the rule as conversation history. Start a new conversation to exclude that history.

Dext sends selected Markdown through each agent’s native instruction channel and keeps it out of the user message. Codex uses `turn/start.additionalContext`. Claude Code uses `--append-system-prompt-file`. Pi uses `--append-system-prompt` and resumes the session in a new process when the rules change. DeepSeek Harness updates the system prompt suffix through Dext’s existing ACP adapter. If the native channel is unavailable, the turn fails with an explanation. Dext leaves repository instruction files untouched.

The **Rules** menu only lists files included in a rule pack. Dext hides the button when neither project nor global packs have rules to show. Resources and workflow APIs can still use files outside packs. To make two existing files under `.dext/rules/` selectable, create `.dext/rule-packs/docs/pack.json` and reload Dext.

```json
{
  "name": "Docs",
  "rules": ["rules/docs/style.md", "rules/docs/audit.md"]
}
```

The file order determines the order when selecting the whole pack. Global resources use the same layout under the global Dext directory. Each pack lists files in its own scope, so project and global files with the same path can be selected separately.

### Conversation Skills and commands

The **Skills** menu lists installed skills declared in project or global `skill-packs/<pack>/pack.json` files. Dext hides the button when there are no entries to show. Click the checkbox or pack name to select all available skills, even when collapsed. Click again to clear the pack. New conversations start with no skills. At the start of each turn Dext resolves the selected variants for that Agent and registers them with the backend. The backend decides which skills to use. Clearing a selection stops Dext from registering it on the next turn. Prior messages and independently installed skills can remain available.

Selections are saved per conversation. Skills and prompt commands require a trusted local workspace. Plan keeps its document format, Ask stays read-only, and ordinary Code input and resource drafts use their own workflows. Script APIs can still load skills explicitly.

Codex registers directories through `skills/extraRoots/set` and accepts explicit `skill` items in `turn/start`. Claude Code loads a temporary `--plugin-dir` containing only selected skills. Pi uses `--no-skills` and repeated `--skill` flags. DeepSeek Harness uses `customSkillDirs`. Pi and Harness restart their process and attempt to resume the session when the selection changes. Claude Code and Pi expand a single leading command, so multiple skills explicitly requested in one script call are packaged in selection order as one temporary `SKILL.md`. Dext cleans up temporary resources when the process closes and leaves user skill directories untouched.

A pack manifest may also install read-only `/command` prompt templates. Type `/` as the first token of a chat message. The completion list shows commands whose skill is selected. A command replaces `$ARGUMENTS` (or appends the remaining text), and its body precedes Plan's instructions. Dext explicitly invokes the command's skill and leaves other selections available on demand. Commands are inert prompt text. Dext rejects shell commands, hooks and positional arguments in prompt templates and reports unsupported syntax at import time.

### Importing a Skill pack from GitHub

Choosing New Skill in Resources runs `await api.create("skill")`. In the Code conversation form, select **Skill** to generate from a description or **Skill from GitHub** to import a public `https://github.com/...` repository, `tree`, `blob` (pointing at `SKILL.md`) or `raw.githubusercontent.com/.../SKILL.md` URL. A bare repository URL installs the repository's latest published GitHub release, not its default branch, so an in-development commit cannot become an installed pack. A `tree`, `blob` or raw URL keeps the branch, tag or commit it names; use a release tag there to pin one. A repository with no published release falls back to its default branch and records that in the import notes. Pasting a GitHub URL into the description prompts you to choose **Skill from GitHub**.

Dext pins a commit and reads the candidate `SKILL.md` files in the linked scope. A repository name match can identify the primary Skill without hiding companions. A root `SKILL.md` can coexist with standalone Skill directories and recognized Skill roots. Nested references remain supporting files. Dext skips Skills that declare `metadata.internal: true` unless you link directly to that Skill directory or file. Agent directory names alone do not indicate internal use.

A single public Skill or a collection of siblings under one logical parent, including the repository root, normally needs no model call. For unrelated paths or possible documentation, example and test copies, the Agent receives only candidate paths, ids, bounded names and descriptions, file counts and validation status. Dext checks the returned paths and confidence. If analysis fails, the error lists direct links to the candidates.

When several Skills are available, the import conversation shows a checklist with names, paths, descriptions and reasons for the suggested choices. Expand **Skipped candidates** to inspect exclusions. Filtering a long list keeps the selections you made. Each selection covers all eligible Agent versions. Click **Continue import** to download supporting files for the selected Skills, in-scope commands, declared hook files and root licenses. Review the files before clicking **Install**. `SOURCE.md` and `pack.json` record the reasons for each selection and omission. Updates retain your changes to the proposed choices.

Selected file downloads share a 50 MiB budget and a 5,000-file limit. If the GitHub API is rate limited or its recursive index is truncated, Dext falls back to an archive capped at 100 MiB compressed and 200 MiB expanded, with 5,000 files. Downloads stop as soon as their byte limit is exceeded, including responses without a declared size. Each network phase has a 60-second timeout and can be stopped. These download limits are separate from the smaller validated pack limits below.

Multi-agent repositories import all eligible versions of each selected Skill without a CLI/version picker. Dext recognizes shared `skills/` and `.agents/skills/` locations, Agent-specific directories such as `.codex/skills/` and `.claude/skills/`, and skill paths declared in Codex/Claude plugin manifests. A Skill appears once in Input. Each turn automatically loads the executing Agent's version, falling back to the shared version; switching Agent updates the resolved version and available commands. When neither version exists, Input marks the Skill unavailable and execution reports the missing version rather than borrowing another CLI's instructions. Unrecognized sources are stored as `unknown` and are not shared fallbacks. Identical copies of the same Agent version are deduplicated using the complete file tree. Different same-Agent sources with the same id are rejected with their paths; import a narrower directory to disambiguate them.

Commands follow the same per-turn Agent-then-shared selection after validation. Compatible OpenCode prompt templates are adapted into shared Dext commands with their original source recorded. Unsupported native templates cannot block a usable shared template. The preview and saved `SOURCE.md` list all imported versions, source paths, ignored command routing fields, and native plugin functionality that was not installed. Each version keeps its own supporting files. Source text is not rewritten to translate Agent-specific tool names or paths, and native hooks are not activated. A manifest that declares `hooks` has those files copied at their repository paths under `.dext/skill-packs/<pack>/upstream/` and its command handlers recorded in the pack manifest, so a hook-only upstream change is part of the content comparison; nothing runs them. New imports use version 2 pack manifests; existing version 1 packs continue using their originally installed contents and need re-importing to acquire additional versions. `version` is the manifest format, not the repository release; a repository import records the published release as `releaseTag`, the repository's declared package/plugin version as `upstreamVersion`, and the resolved commit as `commit`.

Before Install, every selected skill is validated (front matter, scalar description, non-empty body, id, safe paths, at most 999 supporting files per pack, a 1 MiB `SKILL.md`, 25 MiB per supporting file and 50 MiB per pack), and the whole pack is rejected if any selected skill fails. The 32 files, 200 KB per file and 1 MB total that bound other resource drafts do not apply to a Skill pack. Malformed front matter fails, while a missing front matter block is only a warning. The draft places each skill under `skills/<id>/`, adds a manifest and report under `skill-packs/<pack>/`, copies available prompt commands under `skill-packs/<pack>/commands/`, and keeps a repository LICENSE when one exists. Import never writes files. Install writes the bundle as a group, rechecks existing pack and skill directories, and does not enable the new skills; select them in the Skills control afterwards.

To revise an existing resource, open **Resources**, select its **Project / Global** scope, and hover or focus its row for **Edit in Dext**, **Open file**, **Open containing folder**, and **Delete resource**. **Edit in Dext** runs `api.edit(...)` in Code and opens the edit form. Describe the change, review the VS Code diff and click **Apply**. To remove an older version, use the same row's **Delete resource**. A standalone Skill is removed with its supporting directory. Deleting any Skill from an imported pack uninstalls the entire pack, including all Skills, Agent versions, commands, manifest, and report; the confirmation lists the affected paths. Deletion uses the system Trash and is blocked by unsaved files. Resources and Input refresh afterwards.

The **Skill** category groups imported Skills under their pack. The pack row shows its release version (or short commit) and reveals **Update Skill pack** on hover or focus. Updating re-imports the stored GitHub source at its latest published release for a repository URL, or at the branch/tag named by a tree/blob URL, then asks for confirmation before changing anything. The confirmation names the old and new release, lists added and removed Skills, and names every directory that will move to Trash. The update is refused when a file in the pack is unsaved, when another pack or a standalone Skill claims one of the new Skill ids, or when the manifest changes while the confirmation is open. A failed write restores the previous files from memory. Conversation Skill selections are kept; Skills the new version no longer installs become unavailable. A pack at the same commit can still gain a previously missed Skill or hook. If its selection and hooks are unchanged, Dext reports it is up to date.

API, Rule, and MCP deletion removes only the selected file. Built-in and read-only reference entries have no management buttons.

Import does not support private repositories, credentials, ports, query strings, GitLab or Bitbucket, npm packages, binary support files (they are skipped with a warning), or executable hooks. A command-only repository or a direct command-file URL is not a Skill and is rejected.

Rules are ordered policy files under `.dext/rules/`, and a rule path is resolved only below that directory. `.dext/rules/plan.md` replaces the default plan-document instruction used by Plan mode. `agent`, `ask`, `plan` and `template` can also be scoped with `skills` and `rules` for a single call — `await agent({ input: "…", rules: ["review.md"] })`. They are `internal` because they are never forwarded to a provider as control fields, and the generated declaration still lists them on exactly these four APIs, because a caller writes them. Dext explicitly invokes the selected skills through the backend and adds rules in declaration order to the call's instructions. Interactive UI calls wait for a semantic user answer and resume the same workflow.

## Custom result types

Every value a Dext API returns is one of the declared result types: `AskResult`, `PlanResult`, `AgentResult`, `TemplateResult`, `ApplyResult`, `TerminalResult`, `SkillResult`, the `Ui*Result` variants, and `McpRawResult`. A custom API returns one of them like any other value, and there is no per-file result declaration to write. `ask`, `skill` and `template` share the `{ kind, text }` shape, and `PatchResult` is the type of `AgentResult.patch` rather than a result kind of its own.

Declare your own interfaces and types freely for the values a module uses internally — they are ordinary TypeScript. Only the values that cross a Dext API boundary must stay JSON-serializable, and only the declared result types can be handed to `apply`:

```ts
import type { AgentResult } from "dext";

interface ReviewSummary {
  title: string;
  files: string[];
}

function summarize(result: AgentResult): ReviewSummary {
  return {
    title: result.summary ?? result.text,
    files: (result.files ?? []).map((file) => file.uri),
  };
}
```

## Execution and previews

A Code run executes immediately in the Node kernel. Every Dext API call is dispatched to the extension host, where the same typed contract and result validation apply whether or not an Agent profile is selected. `terminal`, `apply` and `ui.*` are always handled by Dext itself.

Without an Agent profile, `ask`, `plan` and `agent` return a deterministic echo of their input and make no workspace changes, and `skill` and `template` report that they need a profile. A preview does not mean an AI task has run. With a profile selected, the call goes to the selected CLI and its structured output is validated before display.

## Retrying a failed Code run

A failed Code turn offers **Retry**. The turn's input and mode are saved, so Retry asks for confirmation and, once confirmed, starts a new turn in the same conversation: the script runs again from the start in the mode it was recorded with. Cancelling the confirmation runs nothing and records no turn. Stop is not a starting point for Retry: it ends the turn.

Every Dext API call in the new turn goes through the Host API and returns the response produced this time. Nothing from the earlier attempt is replayed, so a call that succeeds now always executes again: files are written again, plans are saved again, and external services or agents are called again. That is what the confirmation warns about.

The failed turn keeps its own error and the output it had already produced, so History still shows both after the retry. History's **Continue in Dext** opens a saved conversation instead of running one again.

Old `.dx` checkpoints from earlier versions are not read and cannot be resumed; Code files and their turns start fresh.

## UI interactions and forms

Interactive UI calls wait for the user's answer and produce one workflow step. `presentation: "inline"` places the interaction above Process in its conversation and `"dialog"` uses a dialog. `ui.form` defaults to `"inline"`. The other interactive calls default to `"dialog"`. Waiting pauses only the calling workflow. Stopping the task interrupts the wait and skips subsequent steps.

`await ui.render({ nodes })` records a read-only `UiNode[]` in the current turn's Output and returns a `UiRenderView`. Nodes display in array order and replay in History. The tree supports up to 32 levels, 1,000 nodes and 256 KiB of UTF-8 JSON.

`ui.render`, `ui.show`, `ui.open` and view updates omit plain object properties whose value is `undefined`. For example, `id: selectable ? "files1" : undefined` omits `id` when `selectable` is `false`. Missing required properties and `undefined` array elements still cause errors. Patches keep omitted properties unchanged. To clear a form field, use `await view.updateField("note", { value: null })` or `await view.setValues({ note: null })`.

**Searchable reports**

`ui.render(node)` shows a report while Code runs. You can ignore the returned view. For strings use `ui.List({ dataSource: ["Build", "Test"], searchable: true })`. Existing display children also support search and pagination. For records, choose a unique string or numeric key and a shared template.

```ts
import { ui } from "dext";

const rows = [
  { id: 1, title: "Build", passed: true, content: "**Passed**" },
  { id: 2, title: "Tests", passed: false, content: "Timeout in retry" }
];
const report = ui.List({
  id: "report",
  rowKey: "id",
  dataSource: rows,
  searchable: true,
  searchFields: ["title", "content"],
  filters: [{
    field: "passed", label: "Status", options: [
      { label: "Passed", value: true }, { label: "Failed", value: false }
    ]
  }],
  sortOptions: [{ field: "title", label: "Title" }],
  pagination: { pageSize: 5 },
  itemTemplate: ui.Disclosure({
    title: ui.field("title"),
    children: [ui.Markdown({ source: ui.field("content") })]
  })
});
await ui.render(report);
```

To update results while the script runs, replace the final line above with the following code.

```ts
const view = await ui.render(report);
await view.updateComponent("report", {
  dataSource: [...rows, { id: 3, title: "Lint", passed: true, content: "OK" }]
});
```

`view.id` identifies the instance during this run. Pass a unique component ID to `updateComponent`. Replace the entire report with `await view.updateContent(node)` or `await view.updateContent({ nodes })`. Only IDs in the new content can be updated. Invalid updates throw and leave the previous content intact. History keeps the final snapshot with local search and paging.

For a single submission or cancellation, `await ui.show(form)` returns a `UiShowResult<T>`. To update components, validate fields or respond to events during editing, get a `UiOpenView<T>` with `const view = await ui.open(form, handlers)`. When the user submits or cancels, `await view.closed` returns a `UiOpenResult<T>`. Calling `view.close()` resolves `closed` to `undefined`.

TypeScript infers `T` from `form`. Use `UiOpenHandlers<typeof form>` to declare handlers separately. The callbacks use `UiOpenControls<T>` to update the view.

`ui.field(name)` reads one scalar property of the current record inside a List template. Use Text, Markdown, Badge, Disclosure, Code, CodeBlock, KeyValue, Alert and common layouts. Controls, events, component IDs and expressions are excluded. Templates allow 12 levels and 64 nodes, with up to 10,000 expanded nodes and 1,048,576 text characters. Use up to 500 records, 33 fields per record and 4,096 values in total. Include only data safe to store in History.

`Table` shares `searchable`, `searchFields`, `filters` and `pagination`. Set `sortable: true` on sortable columns. Field filters require keyed records. Legacy `rows` supports search over displayed columns. Search trims whitespace and ignores case. The default scope includes all List record fields or visible Table columns. Filters combine with AND. Set `multiple: true` for alternatives within a filter. Editing the query resets pagination. Updates retain valid pages and expanded items. Searching never submits the form. After closing or reopening History, browse the final data locally. History runs no callbacks and starts with a fresh query.

```ts
ui.select(options: { label: string; options: string[]; multiple?: boolean; placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiSelectResult>
ui.radio(options: { label: string; options: string[]; allow_custom?: boolean; custom_placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiRadioResult>
ui.checkbox(options: { label: string; options: string[]; allow_custom?: boolean; custom_placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiCheckboxResult>
ui.input(options: { label: string; placeholder?: string; multiline?: boolean; presentation?: "inline" | "dialog" }): Promise<UiInputResult>
ui.confirm(options: { message: string; confirm_label?: string; cancel_label?: string; on_cancel?: "return" | "abort"; presentation?: "inline" | "dialog" }): Promise<UiConfirmResult>
ui.alert(options: { message: string; acknowledge_label?: string; presentation?: "inline" | "dialog" }): Promise<UiAlertResult>
ui.form(options: { title: string; fields: UiField[]; description?: string; submit_label?: string; cancel_label?: string; show_cancel?: boolean; actions?: UiFormAction[]; on_cancel?: "return" | "abort"; presentation?: "inline" | "dialog" }): Promise<UiFormResult>
```

| API / field | Control | Result payload |
| --- | --- | --- |
| `ui.select` / `select` | Collapsed single or multiple dropdown | `type: "select"`, `selected` array |
| `ui.radio` / `radio` | Expanded mutually exclusive options | `type: "radio"`, `selected` array and optional `custom` |
| `ui.checkbox` / `checkbox` | Expanded independent checkboxes | `type: "checkbox"`, `selected` array and optional `custom` |
| `ui.input` / `input` | Single or multiline text | `type: "input"`, string `value` |
| `ui.confirm` | Confirm / cancel buttons | `type: "confirm"`, boolean `confirmed` |
| `ui.alert` | Acknowledge information | `type: "alert"`, `status: "acknowledged"` or `"dismissed"` |
| `ui.form` | Submit all fields together | `type: "form"`, `status: "submitted"` or `"cancelled"`, `answers` keyed by field ID, and `action` with the pressed button's id |

API results include `kind: "ui"`. Field answers inside `answers` contain only `type` and their value properties. A field description creates no interaction itself; never put executing API calls inside `fields`.

`ui.form` accepts `actions: UiFormAction[]`, which replace the single `submit_label` button; the pressed button's id comes back as `action`, and a form that declares no action uses the implicit button whose id is `submit`. `ui.confirm` and `ui.form` also accept `on_cancel`: `"return"` (the default) hands cancellation back as a result, while `"abort"` ends the whole workflow with a cancellation error.

```ts
import { ui, type UiField } from "dext";

const fields: UiField[] = [
  { id: "environment", type: "select", label: "Environment", options: [
    { value: "dev", label: "Development", description: "Local environment" },
    { value: "test", label: "Testing" }
  ] },
  { id: "approach", type: "radio", label: "Approach", options: ["inspect", "change"], allow_custom: true },
  { id: "checks", type: "checkbox", label: "Checks", options: ["types", "tests", "build"], required: false },
  { id: "details", type: "input", label: "Details", multiline: true, required: false },
  { id: "run_tests", type: "radio", label: "Run tests?", options: [
    { value: "yes", label: "Yes" }, { value: "no", label: "No" }
  ] }
];
const reply = await ui.form({ title: "Settings", fields, submit_label: "Apply settings" });
if (reply.status === "submitted") {
  if (reply.answers["run_tests"]?.selected?.[0] === "yes") {
    console.log("Run the selected checks");
  }
}
```

The form-level `description` renders Markdown, including headings, lists, code, tables and HTTPS images (`![caption](https://...)`), in both inline and dialog presentations. Images fit the available width and link to the original; failed loads show a fallback link (signed attachment URLs can expire). Raw HTML is displayed as text. Titles, field labels and field descriptions remain plain text. Pass task notes directly as `description`; no extra image field is needed.

Fields have a unique `id`, `label`, optional `description`, `required` (default `true`) and `default`. Without an explicit default, form fields start unanswered. An `input` field shows the Input's chips: a dropped file, a pasted image or a copied editor selection arrives as its `@path` at the caret, Ctrl/Cmd+Shift+V pastes literal text instead of a reference, and the submitted answer keeps the full path. Choice defaults are arrays of option values; input defaults are strings. Default values must satisfy the field contract. Options are nonempty lists of strings or `{value, label, description?}` objects with unique string values. A string option is its own value. `radio` and `checkbox` do not accept `multiple`; only `select` supports it. Dropdowns do not accept custom text. Radio custom text excludes predefined options; checkbox custom text may accompany selections.

Required choices need a selection or allowed custom answer. Required input uses trimmed text to check emptiness, but preserves the submitted text. Optional empty fields are omitted. A yes/no question is an ordinary radio: `["no"]` is a submitted answer, never cancellation or a boolean. Use explicit string comparison in workflow branches.

Shortcuts accept string option lists. `ui.radio` preselects the first item, `ui.checkbox` starts empty and permits an empty submission, and `ui.select` starts at its placeholder and requires a selection. `ui.input` preserves empty strings (`value: ""`) on submission; cancellation omits `value`. Cancelled selection shortcuts return their own result type with `selected: []` and no custom draft. Use `ui.form` to distinguish cancellation from an empty submission.

Cancelling or closing a form returns `status: "cancelled", answers: {}`; submitting an empty-field form returns `status: "submitted", answers: {}`. `fields: []` can express confirmation or information-only dialogs. `show_cancel: false` hides the cancel button, while the close action and stopping the task remain available. Confirm closes as `confirmed: false`. Alert's main button acknowledges; its close button or Escape dismisses. Clicking the backdrop does not dismiss an alert. Acknowledging information does not grant permission for a subsequent operation.

Dropdown Escape closes the option popup first; another Escape closes the container. Radio supports arrow keys, checkboxes support Space, and dialogs restore focus. Pending requests and non-secret drafts survive conversation switches and Webview reconstruction while the host execution remains live. Completed requests show read-only summaries. Historical requests after a host restart are closed.

Workflow and Agent inputs share controls. Native Agent questions still return one answer per question, preserve asynchronous answering and Skip, and clear secret input on submission without storing it in drafts or history. Public fields do not expose secret inputs.

Limits: 32 fields, 8 `actions` per form, 200 options per field, 2,000 characters per label/value, 20,000 per text, 128 characters per field or action id, and 200,000 UTF-8 bytes per form or answer payload. Unsupported fields/attributes, duplicate IDs/options/selections and answers not matching the live request are rejected. Unknown historical results use bounded, escaped read-only text/JSON; they never resume execution. Search, remote options, free creation, virtual lists, conditional fields and nested groups are outside this API version. Ordinary output uses `console.log`; progress remains in Process/Todo.
