# Agent configuration

English | [简体中文](agents.zh-CN.md)

[Back to README](../README.md)

Dext supports Codex CLI, Claude CLI, DeepSeek Harness, and optional Pi CLI. Install and authenticate your chosen CLI, then select the Agent and model in Dext. Run **Dext: Configure Agent** to change executable paths.

Codex conversations use the CLI's App Server to show native questions as cards above Process. Select an option or type an answer, then submit; asynchronous questions let the agent continue working while you answer. Completed or interrupted turns close unanswered cards, and history shows read-only answers. Existing text-only questions cannot be answered retroactively. This uses your normal Codex login and configuration, independently of Dext's completion account. Interactive conversations accept `--config`, `--enable`, and `--disable` overrides in `dext.agentCliArgs`; other CLI flags produce an explicit configuration error. Typed calls use ephemeral App Server turns with `outputSchema`. Calls without Skills can fall back to `codex exec` for CLI-only flags.

In trusted workspaces, Dext uses the effective permissions for each turn.

- **Full access** gives writable turns the backend’s highest permissions. Dext skips tool approval prompts and keeps questions, plan decisions and workflow forms interactive. Commands can modify files outside the workspace.
- **Workspace write** permits changes inside the workspace. Dext shows an approval card for supported one-time requests for extra access. Pi does not support this tier.
- **Ask** starts read-only even after a **Full access** turn. Codex uses `read-only` with `on-request` and user review. Codex and DeepSeek Harness command escalations and supported Claude Code shell or read requests appear inline. **Allow once** authorizes that call only. A command may change files. **Deny** refuses it. The card cannot approve direct edits or grant turn-wide or session-wide access. Previews and resource drafts do not enable these approvals.

Claude conversations run the CLI's bidirectional control protocol, so the questions and permission prompts it would have asked its own terminal arrive as Dext cards instead. See [Claude Code](#claude-code).

[General configuration](#general-configuration) · [Claude Code](#claude-code) · [DeepSeek Harness](#deepseek-harness) · [Pi](#pi)

`agent({ apply: false })` restricts the Agent process permission; if the result contains a patch, the Dext host automatically applies it and clears the returned patch. Also pass `patch: false` for read-only conclusions. Conversation and the result summary report the application status and real errors. Legacy history patches are explicitly ignored without writing on load.

## General configuration

Agent profiles are stored in VS Code extension global storage. The input area exposes Agent, Model, Reasoning, and Speed selectors where supported by the provider. In trusted local workspaces, Codex supplies models, reasoning levels and speed tiers through `model/list` and defaults through `config/read`. Claude Code supplies models through `initialize` and defaults through `get_settings`. Dext keeps these results in memory alongside configured custom models. An API call may override the Agent and Model for that call with its own `cli` and `model` arguments; otherwise the input selection is used. `Dext: Configure Agent` edits executable commands and custom model labels without handling credentials.

The built-in `agent`, `ask`, `plan`, `template`, and `skill` APIs also accept optional per-call `cli` and `model` arguments. `cli` is `"codex"`, `"claude"`, `"deepseek-harness"`, or `"pi"`; see below for the Harness and Pi model objects. Resource creation uses the Resources conversation, rather than a public `create()` API. For Claude, `model` is `"sonnet"` or `"opus"`; for Codex it is a dictionary with a required `model` ID from the configured Codex model list, optional `reasoning` (`"low"`, `"medium"`, `"high"`, `"xhigh"`, `"max"`, `"ultra"`), and optional `speed` (`"standard"`, `"fast"`). The selected model must support the requested reasoning level and Fast mode. If no local model list is available, Codex IDs are accepted as strings until the catalog is available.

```ts
await ask({ input: "Explain this code", cli: "claude", model: "sonnet" });
await agent({ input: "Implement the change", cli: "codex" });
```

Omit both `cli` and `model` to use the current Input selection. Providing only `cli` uses that CLI's own default configuration, without inheriting the Input model, reasoning, or speed settings—even when the CLI matches Input. Providing both uses the explicit model options and leaves omitted reasoning/speed options to the CLI defaults. Providing only `model` uses Input's selected CLI; unspecified options retain Input settings when the model is unchanged, otherwise they use CLI defaults. These overrides apply only to the current call. Codex Speed controls Standard/Fast processing directly.

The `dext.agentCli` setting controls which built-in Agent profiles are shown in the composer. It defaults to `codex`, `claude`, `deepseek-harness`, and `pi`; remove an ID to hide that profile, or add it back to restore it.

### Interaction language

Search VS Code Settings for `dext.outputLanguage` to choose the language of replies, progress updates, visible reasoning summaries, and plan bodies. Workspace settings override user settings. Changes apply on the next turn.

- `native` (default) leaves the response language to the agent. Dext adds no language instructions and leaves the agent's configuration unchanged. Instructions already in the conversation history can still influence replies.
- `auto` follows the preferred language of the operating system. The agent chooses the language if Dext does not support that locale.
- `zh-CN`, `zh-TW`, `en`, `ja`, and `ko` select Simplified Chinese, Traditional Chinese, English, Japanese, and Korean respectively.

The workspace handbook (`.dext/HANDBOOK.md`) and its task guides (`.dext/handbook/`) use Simplified Chinese for `zh-CN` and `zh-TW`, and English for all other languages. With `native` or `auto`, the documents follow the operating system language. Switching editions refreshes the generated files immediately. The command-line generator reads `dext.outputLanguage` from `.vscode/settings.json` and uses the system locale when the setting is absent.

When Dext resolves a specific language, ordinary conversations use native agent instructions when available. Dext leaves global settings unchanged. Codex uses `developerInstructions` for new threads with no custom developer instructions. It prefers `additionalContext` for legacy threads, language changes, and existing custom instructions. Claude Code and Pi use `--append-system-prompt`. DeepSeek Harness verifies the assembled persona suffix. If native delivery is unavailable, Dext prefixes the message with one short language preference.

Plan generation preserves required headings, task numbers, status markers, and delimiters. Structured API calls preserve JSON fields and contract values. An explicit request in the current turn, such as a translation, overrides the setting for that turn. Dext can steer visible text, but the language a provider uses for hidden internal reasoning is controlled by the model and cannot be guaranteed.

Built-in APIs are always available. Code input is plain TypeScript: a `.dext/api` module is an ordinary ES module, so a custom API is scoped with an `import` statement, and completion, hover and F12 come from the editor's TypeScript service against the generated declaration.

### Turn timeouts

Dext defaults to `dext.agent.timeoutMs: 0` (no total time limit) and `dext.agent.idleTimeoutMs: 600000` (ten minutes without process output while no tool is reported active). Each stdout or stderr chunk restarts the idle timer. Codex, Claude, and ACP tool start events pause idle detection; after every outstanding tool completes or fails, a fresh idle interval starts. Concurrent tools and duplicate lifecycle events are tracked by call ID. Silent commands are therefore not mistaken for a stalled model while their tool call remains active.

Tool execution retains its provider-specific limits. A reported active tool is not proof that its process is healthy: a hung tool or a missing completion event can keep idle detection paused. Stop and an explicitly configured total time limit remain effective. If a provider does not report an identifiable tool start, the ordinary idle timeout still applies.

Set either value to `0` to disable that limit. An explicitly configured positive `dext.agent.timeoutMs` remains a hard limit regardless of output; remove an old override or set it to `0` to use activity-based timing alone. Changes apply to new turns, and Stop remains available. Provider network timeouts and individual tool timeouts remain independent. The same two limits also budget the one-shot result repair Dext runs when a turn's final message is not a valid result, so no separate internal cap applies to it.

Codex and Claude use native schemas for resource drafts, Plan documents and Plan execution reports. Ordinary chats display the provider's task list. When executing a saved Plan, Dext accepts status updates for matching task IDs and still requires separate final verification. Acceptance checks remain user-controlled.

In trusted local workspaces, vision-capable backends can receive PNG, JPEG, GIF or WebP attachments. Codex receives local paths via `localImage`. Claude, Pi and DeepSeek Harness receive Base64 data in their image fields. Each backend sets its own per-turn image count and total size limits. `dext.attachments.maxBytes` still controls the size of each pasted attachment at storage time. Unsupported attachments and external file references keep their file paths. Video inspection still uses the frame tool.

## Claude Code

Claude conversations run the CLI's bidirectional control protocol: `--input-format stream-json` opens the reverse channel and `--permission-prompt-tool stdio` routes every decision the CLI would have asked its own terminal for to Dext. Typed API calls keep using the CLI's one-shot print mode with `--json-schema`, because a typed call has no human in the loop.

### Questions and permissions

`AskUserQuestion` appears in the same Dext card Codex and Harness questions use, above Process, and the selected options return to the tool. Claude sends questions as tool calls without ids, so Dext synthesizes stable ones; a multi-select answer returns as a comma-separated list and a typed answer returns as free text. Workspace write prompts for tools that need extra permissions. Full access still leaves plan decisions to the user. A request the CLI withdraws closes its card, and MCP elicitation is routed to the same question card.

Ask uses Claude's `plan` mode, Workspace write uses `acceptEdits`, and Full access uses `bypassPermissions`. Claude can run exploratory commands in `plan` mode. Its own permission rules determine which commands require review, and shell commands can still change files. Conversations resume the provider session with `--resume`, and a fork starts from the source session with `--fork-session`. Dext uses `--resume-session-at` for a recorded Claude message and `lastTurnId` for a recorded Codex turn. Historical cuts without a usable position use visible history. Without a Dext surface the runner keeps the CLI's own print-mode behavior rather than denying every call.

## DeepSeek Harness

### Installation and models

Install the DeepSeek Harness desktop app, configure its model credentials in Harness, then select **DeepSeek Harness** in Dext. **Dext: Configure Agent** accepts the executable path (the app's `dsh` launcher on PATH is used by default) and discovers model and reasoning choices over ACP; leaving the model unset uses the Harness default. First selection also discovers models. Dext reads the settings-defined `llm-pi-ai.providers`, `llm-deepseek` models and `agent-default-model` route from `$DSH_HOME/settings.yaml` once at extension startup; any field that file leaves undefined falls back to the desktop profile's `$DSH_HOME/profiles/desktop/cordis.patch.yml`, which is where the Harness app saves models added in its UI. Both paths resolve from `$DSH_HOME` (or `~/.dsh` when unset), so Windows and macOS use the same code. Dext refreshes them when Harness is newly selected or configured, then applies the cached result in a temporary ACP overlay. It never copies or changes the user's profile files or `.credentials.yaml`. Dext does not install Harness or manage its credentials.

Dext speaks ACP and pins ACP SDK `1.4.0`, the version the supported Harness releases use. The [official CLI](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md) exposes `dsh --profile acp`; the launcher Dext invokes was checked for initialize, new/resume/close, model configuration, prompt and cancellation. New installations show all four backends. `dext.agentCli` can restrict that list.

The desktop launcher is started through its bundled Electron (`--expose-internals`, `ELECTRON_RUN_AS_NODE`) because the ACP entry lives inside `app.asar`, where plain node cannot read it.

### Presets and customization

The model menu includes **Agent preset**, which lists exactly the installed Harness preset catalog: Standard, PTC, Minimal and Create. Standard is the default for a new conversation; choose another before the first message, because an existing conversation keeps its preset. Dext mounts the selected preset through an ACP factory adapter without changing the installed Harness files, and it never runs the profile's own agent composition in place of a preset. A conversation saved by an earlier version without a preset runs Standard.

The catalog comes from the installation: Harness declares its presets as composition patches inside the installation, and Dext lists and runs them through the preset registry without changing the installed files. Dext does not copy or edit presets in this Harness generation; create and edit them in the Harness app. **Refresh presets** re-reads the installation, and the catalog is cached between refreshes. Standard and PTC support Dext's restricted permissions. Minimal, Create and custom plugins require **Full access**; their native tools or plugin code can bypass the host sandbox. Dext never raises that permission when selecting a preset.

### Code calls

A typed API or Code run can use `await ask({ input: "Explain this repository", cli: "deepseek-harness" })`. An optional model object takes `model` (the opaque ACP option value) and `reasoning`; use the composer for human-readable model names. Speed and service-tier controls are unavailable. Invalid output reports failure without automatically repeating work that may already have changed files.

ACP's `PromptRequest` has no output-schema field, so a typed Harness call cannot use a native schema the way Codex (`--output-schema`) and Claude (`--json-schema`) do. Dext fills that gap through its own preset overlay: before the prompt it registers one first-class tool, `dext_submit_result`, whose argument schema is the call's own output contract, and the model submits the result by calling it. Arguments arrive as losslessly materialized JSON — no fence, no envelope, no escaped string — and Dext validates every submission against the contract, returning the exact errors as the tool's result so the model fixes its answer inside the same turn instead of the turn failing. When the session exposes this tool directly to the model, the prompt asks it to submit the result. If visibility cannot be confirmed or the contract cannot be registered, the prompt includes the schema once and requests a final JSON response. The tool is registered per typed call and withdrawn with it.

### Sessions and permissions

Dext launches one ACP process per active conversation, reuses its session, and stores the native session ID with a versioned workspace/permission/launch binding. Closing releases the process; persisted sessions remain available for resume. A permission change starts a new session with Dext's recorded context. Forks also start new sessions with the selected history because ACP does not provide native fork. Internal tool state is not copied. A failed resume is reported explicitly.

Ask, preview calls and Plan generation run read-only. Agent and explicit plan execution use the selected write scope. Dext's final configuration overlay pins all Harness permission presets to that scope, including a user's saved default. Full access uses `danger-full-access` with `never`. Interactive Ask and Workspace write match the ACP call ID to a live `bash` or `pwsh` invocation. Only a known command with an explicit scope and justification can request one-time approval. Other restricted turns deny escalation. [Windows ACL confinement is partial](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sandbox/sandbox-local/README.md), including Everyone-writable objects and hard links; it is not strict isolation. Harness also permits its platform temporary areas in workspace-write mode.

### Questions

Harness questions appear in the same Dext card Codex questions use, above Process, and the answer returns to the tool. Because the card sits above a Process timeline a long turn can grow past the viewport, a question that newly appears while the turn is waiting scrolls itself into view and pauses the auto-follow until it is answered; **Jump to latest** returns to the live end. The published `dsh-acp` bridge answers `approval/request` but registers no answerer for the `user-questions/request` seam, so `ask_user_question` fails closed under `dsh --profile acp`. ACP elicitation is the protocol's own replacement: Dext advertises `elicitation.form` and answers `elicitation/create`, so a Harness release that bridges the seam needs no Dext change. Until then Dext registers the answerer through its own preset overlay, which reaches the extension over a loopback endpoint named by a one-time token and opened only for that Harness process. When no Dext card owns a question the answerer delegates, which preserves the shipped fail-closed behavior.

### Advanced configuration and compatibility

`dext.agentCliArgs.deepseek-harness` accepts repeated `--patch <path>` launcher pairs in trusted workspaces. Dext owns the ACP profile and appends its permission patch last. Plugins are trusted code: overlays must preserve the shipped sandbox wiring and keep stdout exclusively JSON-RPC. Configuration changes require a new connection. Turns use the total and idle limits described above; ACP setup and model configuration requests retain their separate timeouts. Updates arrive as committed messages and tool events, not token-by-token deltas. ACP's `usage_update` appears in Process as `used/window context` (context occupancy), never as billed token usage.

AIOA/CDP support has been removed. Old AIOA conversations have no compatibility or migration support.

## Pi

Prepare Pi 1.4.0 or newer yourself, including authentication and models; Dext is currently verified through 1.5.2. Pi is listed by default; run **Dext: Configure Agent**, select Pi, and associate `pi` on PATH or an existing executable path. Dext checks the command version and required RPC interfaces. Missing commands, startup failures and incompatible protocols are reported separately; Dext never downloads Pi, changes PATH, selects a Node runtime, or repairs your environment.

Upgrading Pi needs three checks, all on Pi's side. Pi 1.5.0 moved its built-in catalog to models.dev v2, which no longer lists realtime and image-only models as chat models, so a stored provider/modelId may be gone: refresh the catalog and reselect the model in **Dext: Configure Agent**; a failed `set_model` now also points there. Pi 1.5.0 validates every tool argument with its own schema and applies coercion before a tool runs, so an optional property submitted as `null` is dropped and a single value for an array parameter becomes a one-element array; Dext forwards what it receives and does not repeat that coercion. Pi 1.5.1 changed `cacheWarming` to default to `"idle"`, which keeps warming the prompt cache for up to 30 minutes while the session is idle and bills it to the session; set `"cacheWarming": "off"` in Pi's own `settings.json` if you do not want that cost, because Dext exposes no setting for it.

Model discovery reads Pi's own authenticated model catalog without making a model request. Refresh by configuring Pi again; selecting a model discovers its supported thinking levels. Clear Model/Reasoning to restore the CLI startup defaults rather than retain the previous override. Model IDs include their provider, for example:

```ts
await ask({ input: "Review the change", cli: "pi", model: { model: "deepseek/deepseek-v4-flash", reasoning: "off" } });
```

Use an ID actually returned by your Pi catalog. Pi model options do not accept Codex speed/service tiers or Harness presets. Ordinary chat, Code, Plan, Dext Rules/Skills, templates, resource generation and Skill import use the existing host flows. Code `ui.*` and `mcp.*` remain deterministic host calls. Resource drafts require explicit saving.

In trusted workspaces, interactive Ask offers `dext_shell` when a local Codex CLI (`codex.exe` on Windows) is on PATH. The tool runs PowerShell or Bash via `codex sandbox --permission-profile :read-only` with a 30-second timeout. It makes no Codex model calls and stops if the sandbox fails. The sandbox covers the command only. Ask, previews and plan generation restrict its active tools and reject non-allowlisted tool calls; native MCP is disabled in those turns. In a trusted workspace every Pi turn, read-only or **Full access**, can read a web page through `dext_fetch`, which refuses local and private addresses and never sends credentials. GitHub file URLs (`raw.githubusercontent.com`, `blob` and `raw` links) are read through `cdn.jsdelivr.net` first and fall back to the original URL, so use a commit or tag rather than a branch name for a stable copy. Writes and plan execution require a trusted local workspace and an explicit **Full access** selection, which can reach outside the workspace. **Workspace write** is disabled for Pi and never silently upgraded. This tool restriction does not provide OS isolation of Pi or executable user configuration. A plan execution also receives `dext_update_todos`, which reports a task's status as a tool call rather than a `dext-todo` comment; a turn without a plan rejects it.

Dext loads its shipped extension plus the Pi packages listed in the user's own Pi settings (`pi install`), and disables automatic project extensions, Skills, templates, themes and package updates. The composer's **Plugins** row, next to Model and Reasoning, chooses which installed packages a conversation runs with; a new conversation starts with all of them. Package tools reach the model through the wildcard tool selection, so a read-only turn excludes `write`, `edit`, `bash` and `powershell` from the selection and blocks them again in the Dext extension. Without `pi-subagents` nothing else changes; with it, a read-only turn also caps its child sessions at read-only tools, because a child's tools come from its agent file rather than from this turn. Preserves trusted project text instructions such as AGENTS.md/CLAUDE.md. Extra `dext.agentCliArgs.pi` accepts only repeated `--append-system-prompt`, value pairs. Untrusted requests disable project context discovery. User-level model and authentication files remain owned by Pi.

Questions support single/multiple choices and custom answers; native select/confirm/input/editor requests use Dext forms. Secret answers are omitted from displayed events. Cancellation, dismissal and timeouts close pending requests. Asynchronous questions, arbitrary TUI embedding, native schema mode, independent result repair and native-entry forks are not supported. Typed calls register `dext_submit_result` for the turn. Pi checks the active tools at turn start. When the result tool is active, Pi asks for submission through it and can remind the model once before the turn settles. Otherwise the prompt includes the schema once and asks for JSON. They do not automatically retry write operations. That coercion is Pi's: an optional property submitted as `null` never reaches the extension, and an array parameter reaches it already wrapped, so Dext neither normalizes `null` nor wraps arrays again.

Conversations reuse one RPC process in order. Restore uses only the recorded session within Dext global `pi-sessions`; a missing or corrupt session is an error, and a session whose recorded workspace no longer exists is reported before Pi starts, because Pi would exit without producing a response. Pi clones a branch when the recorded session still matches the selected turn. Earlier cuts and incompatible configurations start fresh with visible history. Stop clears queued work, cancels retry and aborts before terminating the process. Message usage and session deltas count only this turn, including compaction; context occupancy is shown separately when known. Real provider quality/speed and platform-specific behavior still depend on your installed CLI and model.
