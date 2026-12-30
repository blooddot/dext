import type { Ref } from "../contracts/fileReference.js";
import type { AgentCallOptions } from "../contracts/agentModels.js";
import type { CallableDefinition, DextResult, DirectoryReference, DirRef, FieldDefinition, InvocationValue, RuntimeResponse } from "../contracts/types.js";

const CONTEXTS = ["selection", "activeFile", "file", "symbol"] as const;

/** The display option every model-backed call accepts: the result always reaches the
 * caller, but it only reaches Output when the call asks for it. Output starts silent
 * so a run reads as the code it ran, not as a pile of tool results. */
function echoField() {
  return { name: "echo", type: "boolean", default: false, description: "Set true to show this call's result in Output. By default it stays out of Output; the caller still receives it." } as const;
}

function defineMethods<const T extends CallableDefinition[]>(definitions: T): T {
  return definitions;
}

function resourceEnum<const N extends string, const V extends string[]>(name: N, ...values: V) {
  return { name, type: "enum", values } as const;
}

const resourceScope = { ...resourceEnum("scope", "project", "global"), default: "project" };
const resourceKind = resourceEnum("type", "api", "rule", "skill", "mcp");
const resourcePath = { name: "path", type: "string", required: true, description: "Path relative to the resource type directory." } as const;
const resourceTarget = [{ ...resourceKind, default: "api" }, resourceScope, resourcePath] as const;
const resourceExecutor = { kind: "deterministic", handler: "resourceOperation" } as const;

/** Methods shared by the host, kernel, declarations and API reference. */
export const DEXT_METHODS = defineMethods([
  {
    id: "ask",
    title: "Ask",
    description: "Hold a read-only conversation about a string input with optional inline Dext references.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", acceptsRefs: true, required: true, description: "Question or analysis request. Accepts text with @path chips, a Ref or a readonly Ref array." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this Ask call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this Ask call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: { kind: "ask" },
    context: [...CONTEXTS],
    executor: { kind: "agent", handler: "askRespond", access: "read-only" }
  },
  {
    id: "plan",
    title: "Plan",
    description: "Generate an implementation plan and optionally save it in Dext Plan storage.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", acceptsRefs: true, required: true, description: "Goal to plan for. Accepts text with @path chips, a Ref or a readonly Ref array." },
      { name: "save", type: "boolean", default: true, description: "Save the plan as a file and return its planPath. Set false to return the plan text only, with no file and no planPath." },
      { name: "location", type: "enum", values: ["global", "workspace"], description: "Where to save this plan: Dext's global storage or the project plan directory. Defaults to dext.storage.location and applies to this call only." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this Plan call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this Plan call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: { kind: "plan" },
    context: [...CONTEXTS],
    executor: { kind: "agent", handler: "askRespond", access: "plan" }
  },
  {
    id: "api.create",
    title: "Create resource",
    description: "Open the resource creation form. Positional arguments prefill the form. Submit to generate an API, rule or skill, or review a GitHub skill import. Cancel to finish without creating a resource.",
    kind: "command", version: "1.0.0",
    input: [
      { name: "type", type: "enum", values: ["api", "rule", "skill"], default: "api", description: "Initial resource type." },
      { name: "scope", type: "enum", values: ["project", "global"], default: "project", description: "Where to save the generated resource." },
      { name: "input", type: "string", description: "Initial description. The user can edit it before submitting." },
      { name: "echo", type: "boolean", default: true, description: "Show the result in Output." }
    ],
    output: { kind: "ask" },
    executor: { kind: "deterministic", handler: "draftCodeResource" }
  },
  {
    id: "api.refactor",
    title: "Refactor API",
    description: "Open the refactor form in a Code conversation. Options prefill the target, scope and instructions. Review current Structure findings before generating a draft. Review the diff and choose Apply or Discard.",
    kind: "command", version: "1.0.0",
    input: [
      { name: "path", type: "string", description: "Initial module path relative to the selected api/ directory." },
      { name: "input", type: "string", description: "Initial refactoring instructions." },
      { name: "scope", type: "enum", values: ["project", "global"], default: "project" },
      { name: "range", type: "enum", values: ["single", "dependencies", "namespace"], default: "single" },
      { name: "directory", type: "string", description: "Select this module subdirectory instead of range." },
      { name: "shared", type: "boolean", default: false, description: "Include shared modules in the writable selection." },
      { name: "mode", type: "enum", values: ["single", "split", "modules"], default: "single", description: "Edit selected files, split helpers, or reorganize modules." },
      { name: "cleanup", type: "boolean", default: false, description: "Allow obsolete file deletion in modules mode." },
      echoField()
    ],
    output: { kind: "ask" },
    executor: { kind: "deterministic", handler: "draftCodeResource" }
  },
  {
    id: "api.list", title: "List resources", kind: "command", version: "1.0.0",
    description: "List managed resources by type, location and search text. Set modules to include private API modules.",
    input: [resourceKind, { name: "scope", type: "enum", values: ["project", "global"], description: "Defaults to all available locations." },
      { name: "query", type: "string" }, { name: "modules", type: "boolean", default: false }, echoField()],
    output: { kind: "apiList" }, executor: resourceExecutor
  },
  {
    id: "api.check", title: "Check API structure", kind: "command", version: "1.0.0",
    description: "Check one API path, a namespace or the entire scope. Returns Structure findings and unavailable files.",
    input: [{ ...resourcePath, required: false }, { name: "namespace", type: "string" }, resourceScope, echoField()],
    output: { kind: "apiCheck" }, executor: resourceExecutor
  },
  {
    id: "api.references", title: "Find references", kind: "command", version: "1.0.0",
    description: "Find direct and indirect static callers of an API module in one scope.",
    input: [resourcePath, resourceScope, { name: "open", type: "boolean", default: false, description: "Offer to open a caller in the editor." }, echoField()],
    output: { kind: "apiReferences" }, executor: resourceExecutor
  },
  {
    id: "api.edit", title: "Edit resource", kind: "command", version: "1.0.0",
    description: "Review instructions for a saved resource and generate a draft. Choose Apply in the diff to write changes.",
    input: [...resourceTarget, { name: "input", type: "string", description: "Initial change request." }, echoField()],
    output: { kind: "apiEdit" }, executor: { kind: "deterministic", handler: "draftCodeResource" }
  },
  {
    id: "api.format", title: "Format API", kind: "command", version: "1.0.0",
    description: "Apply the VS Code formatter to a module or its namespace. Changes stay in the editor for review.",
    input: [resourcePath, resourceScope, { name: "range", type: "enum", values: ["single", "namespace"], default: "single" },
      { name: "shared", type: "boolean", description: "Include shared modules. Omit to review shared files when present." }, echoField()],
    output: { kind: "apiFormat" }, executor: resourceExecutor
  },
  {
    id: "api.delete", title: "Delete resource", kind: "command", version: "1.0.0",
    description: "Confirm the affected files before moving a resource to Trash. Removing an imported Skill removes its whole pack.",
    input: [...resourceTarget, echoField()],
    output: { kind: "apiDelete" }, executor: resourceExecutor
  },
  {
    id: "api.flow", title: "Api Flow", kind: "command", version: "1.0.0",
    description: "Inspect static functions and calls without executing a module.",
    input: [resourcePath, resourceScope, echoField()],
    output: { kind: "apiFlow" }, executor: resourceExecutor
  },
  {
    id: "api.verify", title: "Api Verify", kind: "command", version: "1.0.0",
    description: "Verify a configured MCP server by name or choose one interactively.",
    input: [{ name: "mcp", type: "string" }, echoField()],
    output: { kind: "apiVerify" }, executor: resourceExecutor
  },
  {
    id: "problems.list", title: "Problems List", kind: "command", version: "1.0.0",
    description: "List active workspace errors and warnings.",
    input: [{ name: "path", type: "string" }, resourceEnum("severity", "error", "warning"), { name: "source", type: "string" }, { name: "limit", type: "number" }, echoField()],
    output: { kind: "problemsList" }, executor: resourceExecutor
  },
  {
    id: "problems.fix", title: "Problems Fix", kind: "command", version: "1.0.0",
    description: "Review a proposed patch for selected diagnostics and check the result.",
    input: [{ name: "ids", type: "string", multiple: true }, { name: "path", type: "string" }, resourceEnum("severity", "error", "warning"), { name: "input", type: "string" }, echoField()],
    output: { kind: "problemsFix" }, executor: resourceExecutor
  },
  {
    id: "review.collect", title: "Review Collect", kind: "command", version: "1.0.0",
    description: "Read pending diff comments without consuming them.",
    input: [{ name: "ids", type: "string", multiple: true }, { name: "interactive", type: "boolean" }, echoField()],
    output: { kind: "reviewCollect" }, executor: resourceExecutor
  },
  {
    id: "review.fix", title: "Review Fix", kind: "command", version: "1.0.0",
    description: "Review a proposed patch for pending diff comments.",
    input: [{ name: "ids", type: "string", multiple: true }, { name: "input", type: "string" }, echoField()],
    output: { kind: "reviewFix" }, executor: resourceExecutor
  },
  {
    id: "skills.list", title: "Skills List", kind: "command", version: "1.0.0",
    description: "List installed Skill packs and their available actions.",
    input: [resourceEnum("scope", "project", "global"), echoField()],
    output: { kind: "skillsList" }, executor: resourceExecutor
  },
  {
    id: "skills.check", title: "Skills Check", kind: "command", version: "1.0.0",
    description: "Compare installed packs with their upstream sources without writing.",
    input: [{ name: "pack", type: "string", multiple: true }, resourceEnum("scope", "project", "global"), echoField()],
    output: { kind: "skillsCheck" }, executor: resourceExecutor
  },
  {
    id: "skills.upgrade", title: "Skills Upgrade", kind: "command", version: "1.0.0",
    description: "Review pack changes and install the approved versions.",
    input: [{ name: "pack", type: "string", multiple: true }, resourceEnum("scope", "project", "global"), echoField()],
    output: { kind: "skillsUpgrade" }, executor: resourceExecutor
  },
  {
    id: "skills.install", title: "Skills Install", kind: "command", version: "1.0.0",
    description: "Confirm and run the installed pack's install.mjs.",
    input: [{ name: "pack", type: "string" }, resourceEnum("scope", "project", "global"), echoField()],
    output: { kind: "skillsInstall" }, executor: resourceExecutor
  },
  {
    id: "skills.update", title: "Skills Update", kind: "command", version: "1.0.0",
    description: "Confirm and run the installed pack's update.mjs.",
    input: [{ name: "pack", type: "string" }, resourceEnum("scope", "project", "global"), echoField()],
    output: { kind: "skillsUpdate" }, executor: resourceExecutor
  },
  {
    id: "history.list", title: "History List", kind: "command", version: "1.0.0",
    description: "List workspace conversation summaries, newest first.",
    input: [{ name: "query", type: "string" }, { name: "archived", type: "boolean" }, { name: "offset", type: "number" }, { name: "limit", type: "number" }, echoField()],
    output: { kind: "historyList" }, executor: resourceExecutor
  },
  {
    id: "history.changes", title: "History Changes", kind: "command", version: "1.0.0",
    description: "Inspect recorded changes and available snapshots.",
    input: [{ name: "sessionId", type: "string" }, { name: "turnId", type: "string" }, echoField()],
    output: { kind: "historyChanges" }, executor: resourceExecutor
  },
  {
    id: "history.export", title: "History Export", kind: "command", version: "1.0.0",
    description: "Preview Markdown or choose where to save it.",
    input: [{ name: "sessionId", type: "string" }, { name: "turnId", type: "string" }, { name: "save", type: "boolean" }, echoField()],
    output: { kind: "historyExport" }, executor: resourceExecutor
  },
  {
    id: "history.summarize", title: "History Summarize", kind: "command", version: "1.0.0",
    description: "Confirm the transcript range and request a read-only summary.",
    input: [{ name: "sessionId", type: "string" }, { name: "turnId", type: "string" }, echoField()],
    output: { kind: "historySummarize" }, executor: resourceExecutor
  },
  {
    id: "executePlan",
    title: "Execute Plan",
    description: "Queue one saved Plan for execution after the current Code turn succeeds. The result acknowledges the queue request. Follow the Plan turn for progress and completion.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "planPath", type: "string", required: true, description: "Saved Plan path returned by plan(), or its Dext Plan reference." },
      { name: "planHash", type: "string", required: true, description: "SHA-256 hash of the saved Plan bytes. Dext checks it again before starting the Plan turn." }
    ],
    output: { kind: "plan" },
    executor: { kind: "deterministic", handler: "queuePlanExecution" }
  },
  {
    id: "agent",
    title: "Agent",
    description: "Run a continuous task from text or Dext references. By default, the selected Agent may modify a trusted workspace.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", acceptsRefs: true, required: true, description: "Task request. Accepts text with @path chips, a Ref or a readonly Ref array." },
      { name: "apply", type: "boolean", default: true, description: "Allow trusted workspace changes. Set false to require a preview-only patch." },
      { name: "patch", type: "boolean", default: true, description: "Include a patch in the result. Set false to report conclusions as text without producing a patch." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this Agent call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this Agent call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: {
      kind: "agent",
      description: "Continuous Agent task result. Preview-only edits include an applicable patch."
    },
    context: [...CONTEXTS],
    executor: { kind: "agent", handler: "agentRespond", access: "apply" }
  },
  {
    id: "template",
    title: "Render Template",
    description: "Render text from a Dext template. The template declares the fields and the model only supplies their values, so the structure, section order and list markers always come from the template; the rendered output is validated as markdown, text, json, toml or yaml. Use it whenever an API emits a document — notes, reports, changelog entries, scaffolds — instead of concatenating text around an ask result. It returns text only and writes nothing: import Node's fs and write it yourself.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "input", type: "string", acceptsRefs: true, required: true, description: "What the rendered text should say. Accepts text with @path chips, a Ref or a readonly Ref array." },
      { name: "source", type: "string", required: true, description: "Workspace-relative path of the template: YAML front matter declaring dext-template fields and the required format, then a body using {{field}} placeholders." },
      { name: "values", type: "object", default: {}, description: "Field values Dext supplies itself. Those fields are excluded from the model contract and always win over the model's output." },
      { name: "skills", type: "string", multiple: true, internal: true, description: "Optional Dext skill identifiers loaded only for this template call." },
      { name: "rules", type: "string", multiple: true, internal: true, description: "Optional .dext/rules-relative files loaded only for this template call." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: {
      kind: "template",
      description: "Text rendered by Dext from the template. It is not written anywhere: decide the destination and write it with Node's fs yourself."
    },
    context: [...CONTEXTS],
    executor: { kind: "agent", handler: "templateRender", access: "read-only" }
  },
  {
    id: "apply",
    title: "Apply Patch",
    description: "Apply the patch carried by an AgentResult. A valid AgentResult without a patch is allowed and returns unchanged; malformed patch payloads still throw.",
    kind: "command",
    version: "1.0.0",
    input: [{ name: "result", type: "result", required: true, description: "A Dext result containing an applicable patch, usually an AgentResult. An AgentResult may legitimately contain no patch." }],
    output: { kind: "apply" },
    executor: { kind: "deterministic", handler: "applyPatch" }
  },
  {
    id: "terminal",
    title: "Run Terminal Command",
    description: "Run a command in a trusted local workspace and return captured output. The command runs without a confirmation prompt, so a workflow decides what is safe to run.",
    kind: "command",
    version: "1.0.0",
    input: [
      { name: "command", type: "string", required: true, description: "Command passed to the platform default shell." },
      { name: "cwd", type: "string", default: ".", description: "Workspace-contained working directory." },
      { name: "env", type: "object", default: {}, description: "Optional string environment variables available to the command." },
      { name: "timeout_ms", type: "number", default: 120000, description: "Timeout in milliseconds, up to 600000." }
    ],
    output: { kind: "terminal" },
    executor: { kind: "deterministic", handler: "terminalRun" }
  },
  {
    id: "skill",
    title: "Run Skill",
    description: "Load and execute a standard SKILL.md from the configured project skill directories. Skill calls are read-only by default.",
    kind: "skill",
    version: "1.0.0",
    input: [
      { name: "skill", type: "string", required: true, description: "Discovered skill identifier." },
      { name: "input", type: "string", required: true, description: "Direct task input for the skill." },
      { name: "apply", type: "boolean", default: false, description: "Allow this skill to modify a trusted workspace and run commands. Defaults to false: skill calls are read-only." },
      { name: "workspace", type: "dir", description: "Optional workspace directory; defaults to the current project root." },
      echoField()
    ],
    output: { kind: "skill" },
    executor: { kind: "agent", handler: "runSkill", access: "apply" }
  }
]);

type Method = typeof DEXT_METHODS[number];
export type OperationId = Extract<Method["id"], `${string}.${string}`>;
type Namespace = OperationId extends `${infer N}.${string}` ? N : never;
export const OPERATION_NAMESPACES = [...new Set(DEXT_METHODS.filter(m => m.id.includes(".")).map(m => m.id.split(".")[0]!))];
const agentMethods = DEXT_METHODS.filter(method => method.executor.kind === "agent");
export const AGENT_METHODS: ReadonlySet<string> = new Set(agentMethods.map(method => method.id));
export const CONVERSATION_METHODS: ReadonlySet<string> = new Set(
  agentMethods.filter(method => method.kind === "command").map(method => method.id)
);

type FieldValue<F extends FieldDefinition> =
  F extends { acceptsRefs: true } ? string | Ref | readonly Ref[] :
  F extends { multiple: true } ? string | string[] :
  F extends { type: "boolean" } ? boolean :
  F extends { type: "number" } ? number :
  F extends { type: "string" } ? string :
  F extends { type: "dir" } ? DirectoryReference | DirRef :
  F extends { type: "result" } ? DextResult :
  F extends { type: "object" } ? Record<string, unknown> :
  F extends { values: (infer Value)[] } ? Value : InvocationValue;

type Options<M extends Method> = {
  [F in M["input"][number] as F extends { required: true } ? F["name"] : never]: FieldValue<F>
} & {
  [F in M["input"][number] as F extends { required: true } ? never : F["name"]]?: FieldValue<F>
} & (M["executor"]["kind"] extends "agent"
  ? AgentCallOptions : unknown);

type BoundMethods<Response> = {
  [M in Method as M["id"]]: (options: Options<M>) => Promise<Response extends RuntimeResponse
    ? Response & { result: Extract<DextResult, { kind: M["output"]["kind"] }> }
    : Response>
};

type Groups<R> = {
  [N in Namespace]: {
    [M in Method as M["id"] extends `${N}.${infer K}` ? K : never]:
      M["id"] extends "api.create" ? (type?: "api" | "rule" | "skill", scope?: "project" | "global", input?: string, echo?: boolean) => ReturnType<BoundMethods<R>["api.create"]> :
      Record<never, never> extends Options<M> ? (options?: Options<M>) => ReturnType<BoundMethods<R>[M["id"]]> : BoundMethods<R>[M["id"]]
  }
};

/** Bind the same methods to in-process execution or kernel RPC. */
export function createDextApi<Response>(
  invoke: (method: Method["id"], options: Record<string, InvocationValue>) => Promise<Response>
) {
  const bindings: Record<string, unknown> = {};
  const groups: Record<string, Record<string, unknown>> = {};
  for (const { id } of DEXT_METHODS) {
    const [group, key] = id.split(".");
    const call = (options: Record<string, InvocationValue> = {}) => invoke(id, options);
    if (key) (groups[group!] ??= {})[key] = call;
    else bindings[id] = call;
  }
  groups.api!.create = (type = "api", scope = "project", input?: string, echo = true) =>
    invoke("api.create", { type, scope, ...(input !== undefined && { input }), echo });
  return { ...bindings, ...groups } as Omit<BoundMethods<Response>, OperationId> & Groups<Response>;
}

export type DextApi<Response> = ReturnType<typeof createDextApi<Response>>;
