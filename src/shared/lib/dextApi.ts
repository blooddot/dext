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

/** Top-level methods shared by the host, kernel, declarations and API reference. */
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

export type DextApi<Response> = {
  [M in Method as M["id"]]: (options: Options<M>) => Promise<Response extends RuntimeResponse
    ? Response & { result: Extract<DextResult, { kind: M["output"]["kind"] }> }
    : Response>
};

/** Bind the same methods to in-process execution or kernel RPC. */
export function createDextApi<Response>(
  invoke: (method: Method["id"], options: Record<string, InvocationValue>) => Promise<Response>
): DextApi<Response> {
  const methods = DEXT_METHODS.map(({ id }) => [
    id, (options: Record<string, InvocationValue>) => invoke(id, options)
  ] as const);
  // The runtime validates each result against the same catalog entry.
  const api: Partial<DextApi<Response>> = Object.fromEntries(methods);
  return api as DextApi<Response>;
}
