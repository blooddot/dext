# Dext Handbook

For **Dext {{version}}** and VS Code `{{vscode}}`.

## On this page

- [Getting started](#getting-started)
- [References and review](#references-and-review)
- [Conversations and history](#conversations-and-history)
- [Plans and builds](#plans-and-builds)
- [Troubleshooting](#troubleshooting)
- [Commands and settings](#commands-and-settings)

## Guides

{{chapters}}

[Motion guidelines](./handbook/ui-guide.md#motion-guidelines) · [Motion examples](./handbook/ui-examples.md#motion-examples)

## Getting started

1. Open a project folder in VS Code. To use AI, install and sign in to Codex CLI, Claude Code, DeepSeek Harness, or Pi locally. Run **Dext: Configure Agent** to configure the CLI. For Pi, link your existing installation.
2. Run **Dext: Focus Input** and choose a backend and model. Expand **More options** if necessary. Available models, reasoning levels, presets, and tools depend on the backend and local configuration.
3. Select code in the editor and click **Add to Dext**. Switch to **Ask** and send “Trace the calls in this selection. Where are the entry point and tests?” Check the paths in the answer before proceeding.

| Goal | Mode | Try it |
| --- | --- | --- |
| Understand code or investigate an error | **Ask**, read-only | Which inputs trigger this error? Show the evidence. |
| Edit files and run checks | **Agent** | Fix the exception on empty input, add a regression test, and report the results. |
| Agree on a plan and implement it in stages | **Plan**, then **Build** | Plan pagination for search results. Include API changes, compatibility, and acceptance checks. |
| Repeat steps or generate reports | **Code**, runs TypeScript | Try the [Code workflow example](./handbook/workflows.md#code-workflows) and save frequently used steps as a project API. |

In chat, Enter sends and Shift+Enter inserts a newline. Turn off `dext.submitOnEnter` to send with Ctrl+Enter or Cmd+Enter on macOS. In Code, always use Ctrl/Cmd+Enter or **Run**.

**Permissions**  Enable project resources only if you trust the project. Ask starts read-only. Check the command and target path before approving a tool request. **Allow once** may permit writes. **Deny** declines that request. The **Permission** selection in Agent and Plan applies to the current conversation. **Workspace write** allows writes within the project. **Full access** permits access outside the project and skips tool permission prompts. Code scripts can use Node directly. Review scripts, dependencies, and external calls before running them.

| Backend | Tips |
| --- | --- |
| Codex | Models and defaults come from the local CLI. Choose Reasoning and Speed where supported. |
| Claude Code | Uses your CLI sign-in. Tool approvals and questions appear in the conversation. |
| DeepSeek Harness | Check the permissions required by the preset. Some presets are available only for writes or Build. |
| Pi | Configure models and credentials in Pi. Use Plugins to enable packages for the conversation. Planning stays read-only. Edits and Build require explicit Full access. Pi does not support Workspace write. |

## References and review

- **Files and selections**  Type `@` in Input to pick a file, or hold Shift and drag files from Explorer. Use `@src/index.ts` for a file, `@src/index.ts#L3,1-L8,5` for a range, and `@src/` for a directory. Try “Read @.dext/handbook/workflows.md and show how to reuse this step.”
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

## About this handbook

Dext syncs this handbook and the chapters in `.dext/handbook/` in trusted local workspaces at startup, on API reload, and when the handbook language changes. Keep team conventions in project rules. Dext replaces edits to these generated files when it syncs.

**For agents consulting this guide**  Read the sections relevant to the task. Check project files and the generated `.dext/api/dext.d.ts`, if present, for available resources, arguments, and return fields. The Code kernel provides the `dext` module. A chat agent may have different tools. Examples grant no permission to execute. Distinguish suggested UI actions, steps actually performed, and results that still need verification.
