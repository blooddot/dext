import { worktreeRoot, type WorktreeExecutionScope } from "../../../shared/contracts/worktree.js";
import { uiCallForm, uiCallResult, validateUiFormResult, type UiAction } from "../../../shared/contracts/uiForm.js";
import type { UiNode } from "../../../shared/contracts/uiView.js";
import { performance } from "node:perf_hooks";
import { isAbsolute, join, relative, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AxAdapter, type AxMethodContract } from "../../agents/domain/axAdapter.js";
import { parseTemplate, renderTemplateText, templateInstruction, templateOutputSchema, templatePreset, templateValues, type TemplatePreset, type TemplateSpec } from "../domain/templateRender.js";
import { parseAgentResult, stripNullProperties } from "../../../shared/protocol/resultBoundary.js";
import type { ResultRepairEvent, ResultRepairOutcome } from "../../agents/host/resultRepair.js";
import { builtinCliFields, builtinCliMetadata, CLI_BUILTIN_IDS, specializeBuiltinCli } from "../../agents/domain/builtinCli.js";
import type { ContextResolver } from "./contextResolver.js";
import type { MethodRegistry } from "../domain/registry.js";
import type { AgentResult, DirRef, McpRawResult } from "../../../shared/contracts/types.js";
import { ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";
import { patchResultFrom } from "../../../shared/protocol/patch.js";
import { insideRealRoot } from "../../../platform/node/insideRoot.js";
import { CONVERSATION_METHODS } from "../domain/methodSignature.js";
import type { AgentMcpServer, AgentPermission, AgentProfile, AgentProvider, AgentSelection, WritableAgentPermission } from "../../agents/contracts/agent.js";
import { DefaultAgentRunner } from "../../agents/host/agentRouter.js";
import type { AgentRunner } from "../../agents/host/agentRunner.js";
import { DEFAULT_HARNESS_PRESET, harnessPresetOrDefault } from "../../agents/domain/harnessPresetDefault.js";
import { outputLanguageInstruction, type ResolvedOutputLanguage } from "../../agents/domain/outputLanguage.js";
import {
  CONVERSATION_SKILL_MANIFEST_HEADER,
  LAZY_SKILL_INSTRUCTION,
  type ConversationTurnContext
} from "../../agents/domain/conversationInstructions.js";
import { PLAN_REPORT_SCHEMA } from "../../conversations/domain/planTodoProgress.js";
import { guardPlanDocumentEvents } from "../../conversations/domain/planDocumentStream.js";
import { PLAN_DOCUMENT_END, PLAN_DOCUMENT_START, PLAN_RESPONSE_SCHEMA } from "../../conversations/domain/planResponse.js";
import { DEFAULT_PLAN_INSTRUCTION, PLAN_FOLLOW_UP_INSTRUCTION } from "../../conversations/domain/planTemplate.js";
import type {
  AgentStreamEvent,
  ApplyResult,
  CodeRef,
  DextResult,
  ExecutionMetadata,
  InvocationAst,
  InvocationValue,
  RuntimeResponse
} from "../../../shared/contracts/types.js";

import type { DeterministicHandler, WorkflowRuntime } from "../contracts/runtime.js";
import type { ConversationSkillEntry } from "../contracts/skill.js";

export type { DeterministicHandler } from "../contracts/runtime.js";

function stringListArgument(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
    throw new Error(`${name} must be an array of strings.`);
  }
  return [...new Set(value.map((item) => item.trim()).filter(Boolean))];
}

function validationValue(value: unknown): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && "kind" in value && value.kind === "input"
    ? value
    : value;
}

function normalizeAgentResult(kind: string, value: unknown): DextResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Agent output must be a JSON object.");
  }
  // Every Agent-method result passes through here, and no built-in result has a
  // nullable field: an explicit JSON null therefore means "absent". That is also
  // the only way a Codex model can express an omitted optional field, because the
  // strict schema Dext sends it marks those fields required-but-nullable, so the
  // nulls are dropped before zod decides they are a type error. The raw envelope
  // keeps its nulls for the diagnostics and the repair prompt.
  const record = stripNullProperties(value) as Record<string, unknown>;
  if (record.kind === undefined) return { kind, ...record } as DextResult;
  if (record.kind !== kind) throw new Error(`Agent output kind '${typeof record.kind === "string" ? record.kind : "unknown"}' does not match '${kind}'.`);
  return record as unknown as DextResult;
}

/**
 * `agent.text` is free-form by contract, so a whole turn that answers in
 * Markdown without the JSON envelope has still produced a valid Agent result.
 * This builds that envelope and is deliberately narrow: only the text-shaped
 * `agent` kind, only a non-empty raw string, and never a turn that wrote to the
 * workspace when it asked for a patch, whose result must stay an auditable
 * structured patch. Every other kind (`apply`, `codeRef`, ...) keeps failing
 * exactly as before, and the wrapped object still has to pass the same
 * contract, so a text-only result cannot satisfy a declaration that requires
 * `patch` or `files`.
 *
 * A write-enabled turn that asked for no patch (`patch: false`, as `git.commit`
 * does) has no payload to protect: the report it wrote is the whole result.
 */
function plainTextAgentResult(
  kind: string,
  raw: unknown,
  allowWorkspaceWrite: boolean,
  includePatch: boolean
): DextResult | undefined {
  if (kind !== "agent" || (allowWorkspaceWrite === true && includePatch)) return undefined;
  if (typeof raw !== "string" || !raw) return undefined;
  return { kind: "agent", text: raw };
}

/**
 * Tells "a message that happens to contain JSON" from "a JSON payload with
 * nothing else in it". The plain-text fallback exists because an `agent` answer
 * may be prose; a body that is only a JSON object (optionally in a single fence)
 * is a malformed envelope with no text answer to salvage, so wrapping it would
 * turn `{}` into a successful result with the meaningless text `{}`.
 */
function jsonOnlyMessage(raw: string): boolean {
  const trimmed = raw.trim();
  const fenced = /^```[a-z]*\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  const body = fenced ? fenced[1]!.trim() : trimmed;
  if (!body) return false;
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

/**
 * A number of MCP servers publish an outputSchema but still serialize the
 * response as a JSON string in content (instead of returning
 * structuredContent). Accept that interoperable wire shape when the text is
 * a JSON object; non-JSON/plain-text responses must still fail because they
 * cannot satisfy a TypedDict contract.
 */
function structuredMcpContent(result: McpRawResult): Record<string, unknown> | undefined {
  if (result.structured) return result.structured;
  if (typeof result.content !== "string") return undefined;
  // A few MCP servers (including the Teambition OpenAPI server) wrap their
  // JSON response in a human-readable prefix such as
  // `API Response (Status: 200):\n{ ... }`. Try the complete text first,
  // then the outermost JSON object embedded in that text.
  const text = result.content.trim();
  const candidates = [text];
  const objectStart = text.indexOf("{");
  const objectEnd = text.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) {
    candidates.push(text.slice(objectStart, objectEnd + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Keep trying the embedded form; plain text still cannot satisfy a
      // TypedDict output contract.
    }
  }
  return undefined;
}

function adaptTypedMcpResult(result: McpRawResult, kind: string): DextResult {
  const structured = structuredMcpContent(result);
  if (!structured) {
    throw new Error("A TypedDict custom API requires structuredContent (or JSON object content) from a typed MCP tool call.");
  }
  return { ...structured, kind } as DextResult;
}

/** Kept outside the project-overridable plan rule: a custom rule controls the
 * plan's content, but Dext still needs this boundary between chat and file. */
const PLAN_RESPONSE_FORMAT_INSTRUCTION = [
  "Response format required by Dext:",
  "- First, write a concise conversational reply in the configured interaction language, or in the user's language when no language is configured. State what you investigated, the important decisions, and—when revising an existing plan—what changed. Do not repeat the complete plan in this reply.",
  `- Then put the complete plan document, written in that same language, and nothing else, between these exact delimiter lines: ${PLAN_DOCUMENT_START} and ${PLAN_DOCUMENT_END}.`,
  "- Do not put the delimiters inside a Markdown code fence."
].join("\n");

const AGENT_METHODS = new Set(["ask", "plan", "agent", "skill", "template"]);
function defaultWorkspace(root: string): DirRef {
  return { kind: "dirRef", uri: pathToFileURL(root).toString(), path: "." };
}

function workspaceCwd(root: string, workspace: unknown): Promise<string> {
  if (!workspace || typeof workspace !== "object" || !("kind" in workspace) || workspace.kind !== "dirRef"
    || !("uri" in workspace) || typeof workspace.uri !== "string") {
    return Promise.resolve(root);
  }
  let candidate: string;
  try {
    const uri = new URL(workspace.uri);
    if (uri.protocol !== "file:") throw new Error();
    candidate = fileURLToPath(uri);
  } catch {
    throw new Error("ask/agent workspace must be a local workspace directory.");
  }
  return insideRealRoot(root, candidate).then((inside) => {
    if (!inside) throw new Error("ask/agent workspace must stay inside the current project.");
    return candidate;
  });
}

function workspaceDirectory(workspace: unknown, root: string): DirRef {
  return workspace
    && typeof workspace === "object"
    && "kind" in workspace
    && workspace.kind === "dirRef"
    && "uri" in workspace
    && typeof workspace.uri === "string"
    && "path" in workspace
    && typeof workspace.path === "string"
    ? { kind: "dirRef", uri: workspace.uri, path: workspace.path }
    : defaultWorkspace(root);
}

function combineInstructions(...values: readonly (string | undefined)[]): string | undefined {
  const parts = values.map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  return parts.length ? parts.join("\n\n") : undefined;
}

export function usesAgentRunner(methodId: string): boolean {
  return AGENT_METHODS.has(methodId);
}

export const DEFAULT_HANDLERS: Readonly<Record<string, DeterministicHandler>> = {
  askRespond: ({ arguments: args, method }) => ({
    kind: method.id === "plan" ? "plan" : "ask",
    text: typeof args.input === "string" ? args.input : ""
  }),
  agentRespond: ({ arguments: args }) => ({
    kind: "agent",
    text: typeof args.input === "string" ? args.input : "",
    summary: "No Agent profile is selected; no workspace changes were made."
  } satisfies AgentResult),
  applyPatch: ({ arguments: args }) => {
    const patch = patchResultFrom(args.result);
    if (!patch) {
      return {
        kind: "apply",
        status: "unchanged",
        files: [],
        summary: "The result contains no patch; nothing to apply."
      };
    }
    const changed = patch.changes.filter((change) => change.before !== change.after);
    if (changed.length) {
      throw new Error("apply requires a workspace patch host for non-empty changes.");
    }
    return {
      kind: "apply",
      status: "unchanged",
      files: [],
      summary: "The patch contains no changes; no workspace files were written."
    };
  },
  uiSelect: uiHandler("select"),
  uiRadio: uiHandler("radio"),
  uiCheckbox: uiHandler("checkbox"),
  uiInput: uiHandler("input"),
  uiConfirm: uiHandler("confirm"),
  uiAlert: uiHandler("alert"),
  uiForm: uiHandler("form"),
  uiRender: ({ arguments: { nodes } }) => ({ kind: "view", nodes: nodes as UiNode[] }),
  runSkill: () => {
    throw new Error("skill requires a configured Agent profile.");
  },
  templateRender: () => {
    throw new Error("template requires a configured Agent profile: Dext renders the template, but a model has to fill its fields.");
  }
};

function mergeContext(resolved: readonly CodeRef[], supplemental: readonly CodeRef[]): CodeRef[] {
  const seen = new Set<string>();
  return [...resolved, ...supplemental].filter((reference) => {
    const key = `${reference.uri}|${reference.contentHash}|${JSON.stringify(reference.range ?? null)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function uiHandler(action: UiAction): DeterministicHandler {
  return async ({ arguments: args, metadata }) => {
    if (!metadata.ui) throw new Error(`ui.${action} requires an interactive Dext host.`);
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const { on_cancel, ...formArguments } = args;
    const form = uiCallForm(action, formArguments);
    const result = validateUiFormResult(form, await metadata.ui.form(form, metadata.signal));
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    if (result.status === "submitted") {
      result.action ??= form.actions[0]!.id;
    }
    if (on_cancel === "abort" && result.status !== "submitted") {
      throw new ExecutionCancelledError("User cancelled the UI step.");
    }
    return uiCallResult(action, result);
  };
}

/** Everything the runtime knows about the failed result repair request. The
 * application adds the workspace snapshot and the read-only CLI transport,
 * because only the host can resolve URIs and load ignore rules. */
export interface RuntimeResultRepairRequest {
  kind: string;
  raw: string;
  diagnostics: string;
  contract: AxMethodContract;
  profile: AgentProfile;
  cwd: string;
  signal?: AbortSignal;
  /** Result repair is always read-only. */
  allowWorkspaceWrite: false;
  includePatch: boolean;
  model?: string;
  onEvent?: (event: ResultRepairEvent) => void;
}

export interface RuntimeResultRepair {
  /** Overrides the default tolerant parser. Must not throw. */
  parse?: (kind: string, raw: unknown) => Record<string, unknown> | undefined;
  repair?: (request: RuntimeResultRepairRequest) => Promise<ResultRepairOutcome>;
}

type McpCaller = (
  tool: string,
  input: Record<string, unknown>,
  onProcessEvent?: ExecutionMetadata["onMcpEvent"]
) => Promise<McpRawResult>;

export class DextRuntime implements WorkflowRuntime {
  private readonly handlers: Readonly<Record<string, DeterministicHandler>>;
  private readonly agents = new Map<string, AgentProfile>();
  private agentSelection: AgentSelection = {};
  private agentRunner: AgentRunner;
  private workspaceRoot = process.cwd();
  private workspaceTrusted = false;
  private defaultAgentPermission: WritableAgentPermission = "workspace-write";
  private agentCliArguments: Readonly<Partial<Record<AgentProvider, readonly string[]>>> = {};
  /** Resolved once by the host; `undefined` means no language instruction is
   * injected and the provider keeps deciding from the user's message. */
  private outputLanguage: ResolvedOutputLanguage | undefined;
  private skillLoader: ((skill: string, workspace: DirRef, agent: string, root: string) => Promise<{ instructions: string; sourcePath: string }>) | undefined;
  private conversationSkillLookup: ((id: string, root: string, agent: string) => Promise<ConversationSkillEntry>) | undefined;
  private ruleLoader: ((path: string, root: string) => Promise<string | undefined>) | undefined;
  /** Dext's global resource root: a template a global API keeps beside its
   * global rules and skills lives here, outside every workspace. */
  private templateRoot: string | undefined;
  private mcpCaller: McpCaller | undefined;
  private globalMcp: { registry: MethodRegistry; call: McpCaller } | undefined;
  private scopedResolver: ((scope: WorktreeExecutionScope) => ContextResolver) | undefined;
  private resultRepair: RuntimeResultRepair | undefined;
  /** Host-owned tools every provider is handed, so a Dext capability is available
   * whichever CLI the reader picked. */
  private hostMcpServers: readonly AgentMcpServer[] = [];
  /** MCP tool ids a manifest declares, whether or not their server is running. */
  private declaredMcpTools: ReadonlySet<string> = new Set();
  /** Why a configured MCP server was rejected during the last reload, by name. */
  private mcpServerReasons: ReadonlyMap<string, readonly string[]> = new Map();

  constructor(
    private readonly registry: MethodRegistry,
    private readonly resolver: ContextResolver,
    private readonly ax = new AxAdapter(),
    handlers: Readonly<Record<string, DeterministicHandler>> = {}
  ) {
    this.handlers = { ...DEFAULT_HANDLERS, ...handlers };
    this.agentRunner = new DefaultAgentRunner();
  }

  /** Every MCP tool a loaded manifest declares, including ones whose server is
   * not connected; that difference is what separates "unknown name" from
   * "server is down". */
  setDeclaredMcpTools(ids: readonly string[]): void {
    this.declaredMcpTools = new Set(ids);
  }

  /** Registry diagnostics from the last reload. A rejected server is absent
   * from the registry, so these reasons are the only trace that it ever
   * existed; keeping them turns "not connected" into "rejected because ...". */
  setMcpServerDiagnostics(diagnostics: readonly string[]): void {
    const reasons = new Map<string, string[]>();
    for (const message of diagnostics) {
      const match = /^MCP server '([^']+)' (.+)$/.exec(message);
      const name = match?.[1];
      const reason = match?.[2];
      if (!name || !reason) continue;
      const group = reasons.get(name) ?? [];
      group.push(reason);
      reasons.set(name, group);
    }
    this.mcpServerReasons = reasons;
  }

  private mcpRejectionAdvice(server: string): string | undefined {
    const reasons = this.mcpServerReasons.get(server);
    return reasons?.length ? `MCP server '${server}' was rejected: ${reasons.join(" ")}` : undefined;
  }

  /** A method id that is not registered at all. */
  private missingMethodMessage(id: string): string {
    const mcp = /^mcp\.([^.]+)\./.exec(id);
    if (mcp && this.declaredMcpTools.has(id) && !this.registry.get(id)) {
      const rejection = this.mcpRejectionAdvice(mcp[1]!);
      if (rejection) return `Unknown Dext API '${id}'. ${rejection}`;
      return `MCP server '${mcp[1]}' is not connected or the tool is not registered: unknown Dext API '${id}'.`;
    }
    return `Unknown method '${id}'.`;
  }


  setAgentProfiles(profiles: readonly AgentProfile[]): void {
    this.agents.clear();
    for (const profile of profiles) this.agents.set(profile.id, profile);
    for (const id of CLI_BUILTIN_IDS) {
      const method = this.registry.get(id);
      if (method?.source !== "builtin") continue;
      this.registry.register({ ...method, input: [
        ...method.input.filter((field) => field.name !== "cli" && field.name !== "model"),
        ...builtinCliFields(profiles)
      ] }, "builtin");
    }
  }

  setAgentSelection(selection: AgentSelection): void {
    this.agentSelection = { ...selection };
  }

  setAgentRunner(runner: AgentRunner): void {
    this.agentRunner = runner;
  }

  /** The tier a fresh conversation starts at when the composer has not chosen
   * one, so a project can be careful by default. */
  setDefaultAgentPermission(permission: WritableAgentPermission): void {
    this.defaultAgentPermission = permission;
  }

  setHostMcpServers(servers: readonly AgentMcpServer[]): void {
    this.hostMcpServers = [...servers];
  }

  setAgentCliArguments(argumentsByProvider: Readonly<Partial<Record<AgentProvider, readonly string[]>>>): void {
    this.agentCliArguments = { ...argumentsByProvider };
  }

  /** A resolved interaction language, or `undefined` for "let the model
   * decide". The next conversation turn snapshots this value. */
  setOutputLanguage(language: ResolvedOutputLanguage | undefined): void {
    this.outputLanguage = language;
  }

  private agentPermission(): WritableAgentPermission {
    return this.agentSelection.permission ?? this.defaultAgentPermission;
  }

  /** Every Harness conversation runs a preset from the installed catalog. A
   * preset whose tools run outside the Harness sandbox cannot be applied to a
   * read-only turn: the sandbox policy would not confine it. Substitute the
   * confined Harness default so plan generation, and typed previews, stay
   * read-only, while the writable turn (Agent, building a plan, or an applying
   * API call) gets the preset the user selected. */
  private harnessPreset(profile: AgentProfile, requested: string, readOnly: boolean): string {
    const presets = profile.presets ?? [];
    // An installed Harness without the preset catalog has no preset to mount,
    // and its own ACP profile composition is the only configuration left.
    if (!presets.length) return "";
    const selected = harnessPresetOrDefault(requested);
    if (!readOnly) return selected;
    const option = presets.find((preset) => preset.id === selected);
    if (!(option?.writableTurnsOnly ?? option?.requiresFullAccess)) return selected;
    return presets.some((preset) => preset.id === DEFAULT_HARNESS_PRESET) ? DEFAULT_HARNESS_PRESET : "";
  }

  /** Extra CLI arguments are an escape hatch into the provider process, so an
   * untrusted workspace never gets to supply them. */
  private extraCliArguments(profile: AgentProfile): readonly string[] {
    if (!this.workspaceTrusted) return [];
    return this.agentCliArguments[profile.provider] ?? [];
  }

  endAgentSession(sessionId: string): void {
    this.agentRunner.endSession?.(sessionId);
    this.agentRunner.endSession?.(`${sessionId}\u0000conversation`);
  }

  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  setWorkspaceTrusted(trusted: boolean): void {
    this.workspaceTrusted = trusted;
  }

  setSkillLoader(loader: (skill: string, workspace: DirRef, agent: string, root: string) => Promise<{ instructions: string; sourcePath: string }>): void {
    this.skillLoader = loader;
  }

  setConversationSkillLookup(lookup: (id: string, root: string, agent: string) => Promise<ConversationSkillEntry>): void {
    this.conversationSkillLookup = lookup;
  }

  setRuleLoader(loader: (path: string, root: string) => Promise<string | undefined>): void {
    this.ruleLoader = loader;
  }

  setTemplateRoot(root: string): void {
    this.templateRoot = root;
  }

  setMcpCaller(caller: McpCaller): void {
    this.mcpCaller = caller;
  }

  setGlobalMcp(registry: MethodRegistry, call: McpCaller): void {
    this.globalMcp = { registry, call };
  }

  setScopedContextResolver(resolve: (scope: WorktreeExecutionScope) => ContextResolver): void {
    this.scopedResolver = resolve;
  }

  /**
   * Installs the single result boundary: tolerant parsing plus an optional
   * bounded repair predictor. Without it the runtime still parses wrappers but
   * reports a structured validation error instead of repairing.
   */
  setResultRepair(repair: RuntimeResultRepair): void {
    this.resultRepair = repair;
  }

  async execute(
    invocation: InvocationAst,
    supplementalContext: readonly CodeRef[] = [],
    metadata: Readonly<ExecutionMetadata> = {}
  ): Promise<RuntimeResponse> {
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const started = performance.now();
    // Snapshot before the first await, like executeConversation: a configuration
    // change while skills, rules, or the template load must not split one call
    // across two language preferences. Code-mode Agent calls otherwise reach the
    // provider without the interaction-language instruction.
    const languageInstruction = outputLanguageInstruction(this.outputLanguage);
    const root = metadata.worktree ? worktreeRoot(metadata.worktree) : this.workspaceRoot;
    const external = metadata.worktree !== undefined && relative(this.workspaceRoot, root) !== "";
    const globalOnly = external && invocation.method.startsWith("mcp.");
    const globalMcp = this.globalMcp;
    let method = (globalOnly ? globalMcp?.registry : this.registry)?.get(invocation.method);
    if (!method) {
      throw new Error(globalOnly
        ? `MCP tool '${invocation.method}' is unavailable. External worktree conversations can only use global MCP tools.`
        : this.missingMethodMessage(invocation.method));
    }
    const argumentNames = new Set<string>();
    for (const argument of invocation.arguments) {
      if (argumentNames.has(argument.name)) {
        throw new Error(`Argument '${argument.name}' is provided more than once.`);
      }
      argumentNames.add(argument.name);
    }
    const rawArguments = Object.fromEntries(
      invocation.arguments.map((argument) => [argument.name, validationValue(argument.value)])
    ) as Record<string, InvocationValue>;
    if (CLI_BUILTIN_IDS.has(method.id)) {
      const profileId = rawArguments.cli ?? (rawArguments.model !== undefined
        ? this.agentSelection.profileId ?? metadata.agent
        : metadata.agent ?? this.agentSelection.profileId);
      const provider = typeof profileId === "string" ? this.agents.get(profileId)?.provider : undefined;
      method = specializeBuiltinCli(method, rawArguments.cli ?? provider);
    }
    const baseContract = this.ax.compile(method);
    this.ax.validateInput(baseContract, rawArguments);
    let contract = baseContract;
    if (CLI_BUILTIN_IDS.has(method.id)) {
      metadata = builtinCliMetadata(rawArguments, [...this.agents.values()], this.agentSelection, metadata);
    }
    const resolver = metadata.worktree ? this.scopedResolver?.(metadata.worktree) ?? this.resolver : this.resolver;
    const resolvedInvocation = await resolver.resolve(invocation, method);
    const resolved = {
      ...resolvedInvocation,
      context: mergeContext(resolvedInvocation.context, supplementalContext),
      metadata
    };
    if (["skill", "ask", "agent", "template"].includes(method.id) && !resolved.arguments.workspace) {
      resolved.arguments.workspace = defaultWorkspace(root);
    }
    // A template call replaces the built-in result contract with the fields its
    // template declares, so the CLI's native structured-output schema is the
    // template itself rather than a fixed Dext result.
    if (metadata.worktree && resolved.arguments.workspace) await workspaceCwd(root, resolved.arguments.workspace);
    const template = method.id === "template" ? await this.loadTemplate(resolved.arguments, root) : undefined;
    if (template) contract = this.ax.compileOutput(method, templateOutputSchema(template.spec, template.preset));
    let result: DextResult;
    if (method.executor.kind === "deterministic" && method.executor.handler === "mcpTool") {
      if (!this.workspaceTrusted) {
        throw new Error("MCP tools require a trusted local workspace.");
      }
      const call = globalOnly ? globalMcp?.call : this.mcpCaller;
      if (!call) throw new Error("MCP registry is not configured.");
      const tool = method.id.slice("mcp.".length);
      const raw = await call(
        tool,
        resolved.arguments as Record<string, unknown>,
        metadata.onMcpEvent
      );
      result = method.output.fields ? adaptTypedMcpResult(raw, method.output.kind) : raw;
    } else {
      const profileId = metadata.agent ?? this.agentSelection.profileId;
      const profile = profileId ? this.agents.get(profileId) : undefined;
      // Mutation/application and presentation APIs stay deterministic. Only
      // semantic model operations are delegated to the selected Agent CLI.
      if (profile && usesAgentRunner(method.id)) {
        // agent applies by default; skill must opt in, so existing skill()
        // callers keep the read-only contract.
        const agentWriteEnabled = method.id === "agent"
          ? resolved.arguments.apply !== false
          : method.id === "skill" && resolved.arguments.apply === true;
        if (agentWriteEnabled && !this.workspaceTrusted) {
          throw new Error(`${method.id}(apply=true) requires a trusted local workspace.`);
        }
        let runnerMetadata = metadata;
        if (CONVERSATION_METHODS.has(method.id)) {
          const directory = workspaceDirectory(resolved.arguments.workspace, root);
          const skills = stringListArgument(resolved.arguments.skills, "skills");
          const skillInstructions: string[] = [];
          if (skills.length) {
            if (!this.workspaceTrusted) {
              throw new Error("Skills require a trusted local workspace.");
            }
            if (!this.skillLoader) throw new Error("Agent call skill loading is not configured.");
            for (const skill of skills) {
              const loaded = await this.skillLoader(skill, directory, profile.provider, root);
              skillInstructions.push([
                `Follow the skill '${skill}' from ${loaded.sourcePath} for this ${method.id} call.`,
                loaded.instructions
              ].join("\n\n"));
            }
          }
          const rules = stringListArgument(resolved.arguments.rules, "rules");
          const ruleInstructions: string[] = [];
          if (rules.length) {
            if (!this.workspaceTrusted) {
              throw new Error("rules require a trusted local workspace.");
            }
            const rulesRoot = join(root, ".dext", "rules");
            for (const rule of rules) {
              if (isAbsolute(rule) || rule.includes("\0")) {
                throw new Error("rules must use paths relative to .dext/rules.");
              }
              const resolvedPath = resolve(rulesRoot, rule);
              if (!await insideRealRoot(root, resolvedPath) || !await insideRealRoot(rulesRoot, resolvedPath)) {
                throw new Error("rules must stay below .dext/rules.");
              }
              try {
                const content = this.ruleLoader
                  ? await this.ruleLoader(resolvedPath, root)
                  : await readFile(resolvedPath, "utf8");
                if (content === undefined) throw new Error("file not found");
                ruleInstructions.push(`Apply rule '${rule}':\n\n${content}`);
              } catch (error) {
                throw new Error(`Unable to read rule '${rule}': ${error instanceof Error ? error.message : String(error)}`);
              }
            }
          }
          // The template's own format requirement goes last: it is the API's
          // hard output contract, so a project rule cannot restate it away.
          const callInstruction = combineInstructions(
            combineInstructions(undefined, ...skillInstructions),
            ...ruleInstructions,
            languageInstruction,
            template ? templateInstruction(template.spec) : undefined
          );
          const instruction = combineInstructions(metadata.instruction, callInstruction);
          if (instruction) runnerMetadata = { ...metadata, instruction };
        }
        if (method.id === "skill") {
          if (!this.skillLoader) throw new Error("Skill discovery is not configured.");
          const workspace = resolved.arguments.workspace;
          const directory: DirRef = workspace
            && typeof workspace === "object"
            && "kind" in workspace
            && workspace.kind === "dirRef"
            && "uri" in workspace
            && typeof workspace.uri === "string"
            && "path" in workspace
            && typeof workspace.path === "string"
            ? { kind: "dirRef", uri: workspace.uri, path: workspace.path }
            : defaultWorkspace(root);
          const skill = resolved.arguments.skill;
          if (typeof skill !== "string") throw new Error("skill requires a skill name.");
          if (metadata.worktree) await workspaceCwd(root, directory);
          const loaded = await this.skillLoader(skill, directory, profile.provider, root);
          runnerMetadata = {
            ...metadata,
            // Skill calls are not conversation methods, so the language
            // instruction has to be prepended here or a skill replies in
            // whatever language its own template uses.
            instruction: combineInstructions(
              languageInstruction,
              [
                `Execute the standard skill '${skill}' from ${loaded.sourcePath}.`,
                "Follow its instructions for the direct input below. Do not expose private reasoning.",
                "SKILL.md:",
                loaded.instructions
              ].join("\n\n")
            )!
          };
        }
        const onEvent = runnerMetadata.onAgentEvent ? guardPlanDocumentEvents(runnerMetadata.onAgentEvent) : undefined;
        const cwd = CONVERSATION_METHODS.has(method.id)
          ? await workspaceCwd(root, resolved.arguments.workspace)
          : root;
        const includePatch = method.id !== "template" && resolved.arguments.patch !== false;
        const raw = await this.agentRunner.run({
          profile,
          ...(CONVERSATION_METHODS.has(method.id) ? { structuredApi: true } : {}),
          workspaceTrusted: this.workspaceTrusted,
          ...(profile.provider === "deepseek-harness" ? { agentPreset: this.harnessPreset(profile, metadata.agentPreset ?? this.agentSelection.agentPreset ?? "", !agentWriteEnabled) } : {}),
          ...(metadata.model || this.agentSelection.model ? { model: metadata.model ?? this.agentSelection.model } : {}),
          ...((metadata.reasoningEffort ?? this.agentSelection.reasoningEffort) ? { reasoningEffort: metadata.reasoningEffort ?? this.agentSelection.reasoningEffort } : {}),
          ...((metadata.speed ?? this.agentSelection.speed) ? { speed: metadata.speed ?? this.agentSelection.speed } : {}),
          ...((metadata.serviceTier ?? this.agentSelection.serviceTier) ? { serviceTier: metadata.serviceTier ?? this.agentSelection.serviceTier } : {}),
          cwd,
          method,
          resolved,
          contract,
          metadata: onEvent ? { ...runnerMetadata, onAgentEvent: onEvent } : runnerMetadata,
          allowWorkspaceWrite: agentWriteEnabled,
          permission: agentWriteEnabled ? metadata.agentPermission ?? this.agentPermission() : "read-only",
          includePatch,
          ...(this.extraCliArguments(profile).length ? { cliArguments: this.extraCliArguments(profile) } : {}),
          ...(metadata.signal ? { signal: metadata.signal } : {}),
          ...(onEvent ? { onEvent } : {})
        });
        result = await this.resolveAgentResult({
          kind: method.output.kind,
          raw,
          contract,
          profile,
          cwd,
          allowWorkspaceWrite: agentWriteEnabled,
          includePatch,
          ...(metadata.signal ? { signal: metadata.signal } : {}),
          ...((metadata.model ?? this.agentSelection.model) ? { model: metadata.model ?? this.agentSelection.model } : {}),
          ...(onEvent ? { onEvent } : {})
        });
        if (template) {
          // The model answered with field values only. Dext renders the text
          // from the template, then restores the built-in contract so the
          // rendered result is validated like any other Dext result.
          const values = templateValues(template.spec, result as unknown as Record<string, unknown>, template.preset.values);
          result = {
            kind: "template",
            text: renderTemplateText(template.spec, values)
          };
          contract = baseContract;
        }
      } else {
        const handler = this.handlers[method.executor.handler];
        if (!handler) {
          throw new Error(`Executor '${method.executor.handler}' is not available.`);
        }
        result = await handler(resolved);
      }
    }
    result = this.ax.validateOutput(contract, result);
    let patchApplication: ApplyResult | undefined;
    if (result.kind === "agent" && result.patch) {
      const applied = await this.execute({
        kind: "invocation", method: "apply", source: invocation.source,
        arguments: [{ name: "result", value: result }]
      }, [], { ...metadata, autoApplyPatch: resolved.arguments.apply !== false });
      patchApplication = applied.result as ApplyResult;
      // Consume the patch even on conflict (including a failed save after an
      // edit). Reapplying this returned result must never write an insertion twice.
      const consumed = { ...result };
      delete consumed.patch;
      result = {
        ...consumed,
        summary: [result.summary, `Auto-apply ${patchApplication.status}: ${patchApplication.summary}`].filter(Boolean).join("\n")
      };
    }
    return {
      invocation,
      method: {
        id: method.id,
        title: method.title,
        kind: method.kind,
        source: method.source
      },
      result,
      ...(patchApplication ? { patchApplication } : {}),
      durationMs: performance.now() - started,
      ...(metadata.instruction ? { instruction: metadata.instruction } : {})
    };
  }

  /**
   * Reads and compiles the template a `template` call renders from. The file
   * must live inside the workspace: its content becomes part of the Agent
   * instruction, so an untrusted workspace never gets to supply one.
   */
  private async loadTemplate(
    args: Record<string, unknown>,
    root: string
  ): Promise<{ spec: TemplateSpec; preset: TemplatePreset }> {
    if (!this.workspaceTrusted) throw new Error("template requires a trusted local workspace.");
    const source = args.source;
    if (typeof source !== "string" || !source.trim()) throw new Error("template requires a template path.");
    const absolute = isAbsolute(source) ? source : resolve(root, source);
    if (!await insideRealRoot(root, absolute)) throw new Error("The template must stay inside the workspace.");
    const spec = parseTemplate(await this.readTemplate(source, absolute, root), source);
    return { spec, preset: templatePreset(spec, args.values) };
  }

  /** The workspace file wins; `.dext/templates/<name>` falls back to the global
   * `templates/` directory, the way rules already fall back to global rules. */
  private async readTemplate(source: string, absolute: string, root: string): Promise<string> {
    const projectRoot = resolve(root, ".dext", "templates");
    const globalRoot = this.templateRoot;
    const fallback = globalRoot && await insideRealRoot(projectRoot, absolute)
      ? resolve(globalRoot, "templates", relative(projectRoot, absolute))
      : undefined;
    let failure: unknown;
    for (const candidate of fallback === undefined ? [absolute] : [absolute, fallback]) {
      try {
        return await readFile(candidate, "utf8");
      } catch (error) {
        failure = error;
      }
    }
    throw new Error(`Unable to read the template '${source}': ${failure instanceof Error ? failure.message : String(failure)}`);
  }

  private canAttemptRepair(context: { allowWorkspaceWrite: boolean; signal?: AbortSignal }, rawText: string): boolean {
    return !context.signal?.aborted
      && context.allowWorkspaceWrite !== true
      && rawText.length <= 20_000;
  }

  private failAgentResult(kind: string, rawText: string, diagnostics: string): never {
    const snippet = rawText.slice(0, 200);
    throw new Error(
      `Agent output for '${kind}' failed validation.\n${diagnostics}\n`
      + `Raw output (first 200 characters):\n${snippet || "(empty)"}`
    );
  }

  private repairEventSink(onEvent: (event: AgentStreamEvent) => void): (event: ResultRepairEvent) => void {
    return (event) => {
      onEvent({
        phase: "status",
        text: "",
        title: `Result repair: ${event.calls} call(s) in ${Math.round(event.durationMs)}ms`,
        ...(event.usage ? { usage: event.usage } : {})
      });
    };
  }

  /**
   * Parses, validates, and (when configured) repairs one Agent result. The
   * repair channel is bounded: at most one attempt per execution, only for
   * results the boundary could not accept, only when the turn did not write to
   * the workspace, and only for a reasonably sized raw output.
   */
  private async resolveAgentResult(context: {
    kind: string;
    raw: unknown;
    contract: AxMethodContract;
    profile: AgentProfile;
    cwd: string;
    allowWorkspaceWrite: boolean;
    includePatch: boolean;
    signal?: AbortSignal;
    model?: string;
    onEvent?: (event: AgentStreamEvent) => void;
  }): Promise<DextResult> {
    // A missing payload is reported as empty text rather than the literal string "undefined".
    const rawText = typeof context.raw === "string"
      ? context.raw
      : context.raw === undefined || context.raw === null
        ? ""
        : JSON.stringify(context.raw) ?? "";
    const parse = this.resultRepair?.parse ?? parseAgentResult;
    const parsed = parse(context.kind, context.raw);
    let diagnostics: string;
    // One turn gets at most one plain-text attempt: the missing-envelope branch
    // already makes it, so the envelope-shaped branch must not repeat it.
    let plainTextAttempted = false;
    if (parsed === undefined) {
      diagnostics = `No '${context.kind}' JSON object could be extracted from the Agent output.`;
      const wrapped = plainTextAgentResult(context.kind, context.raw, context.allowWorkspaceWrite, context.includePatch);
      if (wrapped) {
        plainTextAttempted = true;
        // A missing envelope is common enough to be worth counting, and this
        // status event is the visible diagnostic that reports it. The fallback
        // is a real result, so it still has to pass the contract below.
        context.onEvent?.({
          phase: "status",
          text: "",
          title: "Agent result fell back to plain-text wrapping: the Agent returned no JSON envelope, so its full message became the result text."
        });
        const inspected = this.ax.inspectOutput(context.contract, wrapped);
        if (inspected.success) return inspected.data;
        // Keep the original parse diagnostic too: the fallback must never hide
        // why the object was missing in the first place.
        diagnostics = `${diagnostics}\nPlain-text wrapping failed validation: ${inspected.diagnostics}`;
      }
    } else {
      let normalized: DextResult | undefined;
      let normalizeError: string | undefined;
      try {
        normalized = normalizeAgentResult(context.kind, parsed);
      } catch (error) {
        // A result of the wrong kind is exactly what the predictor can fix, so it stays
        // on the same path as a missing or schema-invalid object instead of failing here.
        normalizeError = error instanceof Error ? error.message : String(error);
      }
      if (normalized) {
        const inspected = this.ax.inspectOutput(context.contract, normalized);
        if (inspected.success) return inspected.data;
        diagnostics = inspected.diagnostics;
      } else {
        diagnostics = normalizeError ?? `Agent output for '${context.kind}' could not be normalized.`;
      }
    }
    const repair = this.resultRepair?.repair;
    if (repair && this.canAttemptRepair(context, rawText)) {
      const repaired = await repair({
        kind: context.kind,
        raw: rawText,
        diagnostics,
        contract: context.contract,
        profile: context.profile,
        cwd: context.cwd,
        allowWorkspaceWrite: false,
        includePatch: context.includePatch,
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.model ? { model: context.model } : {}),
        ...(context.onEvent ? { onEvent: this.repairEventSink(context.onEvent) } : {})
      });
      if (repaired.result) {
        const inspected = this.ax.inspectOutput(context.contract, repaired.result);
        if (inspected.success) return inspected.data;
        diagnostics = `${diagnostics}\nRepair returned invalid output: ${inspected.diagnostics}`;
      } else if (repaired.diagnostics) {
        diagnostics = `${diagnostics}\nRepair failed: ${repaired.diagnostics}`;
      }
    }
    // A JSON object that is not the result envelope is exactly as recoverable as
    // no JSON at all: Pi answers "a sentence plus a business JSON body", and that
    // whole message is a valid `agent.text`. This runs only after the structured
    // repair channel had its chance, so codex/claude repairs still win.
    if (!plainTextAttempted && !jsonOnlyMessage(rawText)) {
      const wrapped = plainTextAgentResult(context.kind, context.raw, context.allowWorkspaceWrite, context.includePatch);
      if (wrapped) {
        const inspected = this.ax.inspectOutput(context.contract, wrapped);
        if (inspected.success) {
          context.onEvent?.({
            phase: "status",
            text: "",
            title: "Agent result fell back to plain-text wrapping: the Agent's JSON object does not match the result envelope, so its full message became the result text."
          });
          return inspected.data;
        }
        diagnostics = `${diagnostics}\nPlain-text wrapping failed validation: ${inspected.diagnostics}`;
      }
    }
    return this.failAgentResult(context.kind, rawText, diagnostics);
  }

  supportsConversationSchema(metadata: Readonly<ExecutionMetadata>): boolean {
    const id = metadata.agent ?? this.agentSelection.profileId ?? this.agents.keys().next().value;
    const profile = id ? this.agents.get(id) : undefined;
    return !!profile && this.agentRunner.supportsConversationSchema?.(profile.provider) === true;
  }

  /** Runs a normal Agent, Ask, or Plan turn without compiling it as Dext code
   * or imposing a typed API response on the selected provider. */
  async executeConversation(
    mode: "agent" | "ask" | "plan",
    input: string,
    metadata: Readonly<ExecutionMetadata> = {},
    context?: Readonly<ConversationTurnContext>
  ): Promise<RuntimeResponse> {
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    // Snapshot before the first await: a configuration change while skills,
    // commands, or plan rules are loading must not split one turn across two
    // language preferences. Reads are synchronous from here on.
    const outputLanguage = context?.outputLanguage === undefined ? this.outputLanguage ?? null : context.outputLanguage;
    const languageInstruction = context ? undefined : outputLanguageInstruction(outputLanguage ?? undefined);
    const text = input.trim();
    if (!text) throw new Error("Enter a message before sending it.");
    const method = this.registry.get(mode);
    if (!method) throw new Error(`Built-in conversation mode '${mode}' is not available.`);
    const profileId = metadata.agent ?? this.agentSelection.profileId ?? this.agents.keys().next().value;
    const profile = profileId ? this.agents.get(profileId) : undefined;
    if (!profile) throw new Error("Choose an Agent before starting a conversation.");
    if (!this.agentRunner.runConversation) {
      throw new Error(`Agent '${profile.label}' does not support normal conversation mode.`);
    }
    const readOnly = mode === "ask" || (["deepseek-harness", "pi"].includes(profile.provider) && mode === "plan" && !metadata.executePlan);
    const permission: AgentPermission = readOnly ? "read-only" : metadata.agentPermission ?? this.agentPermission();
    const allowWorkspaceWrite = !readOnly;
    if (allowWorkspaceWrite && !this.workspaceTrusted) {
      throw new Error(`${mode === "plan" ? "Plan" : "Agent"} mode requires a trusted local workspace.`);
    }
    // Skills and commands are user-installed text, so they share the rules
    // trust boundary. The command body already contains its arguments; the
    // remaining input is the task that follows it.
    const root = metadata.worktree ? worktreeRoot(metadata.worktree) : this.workspaceRoot;
    const skillInstruction = await this.conversationSkillInstruction(metadata, profile.provider, context !== undefined, root);
    const commandInstruction = metadata.commandInstruction?.trim() || undefined;
    if (commandInstruction && !this.workspaceTrusted) {
      throw new Error("Commands require a trusted local workspace.");
    }
    const conversationInstruction = combineInstructions(skillInstruction, commandInstruction);
    const schemaPlan = mode === "plan" && this.supportsConversationSchema(metadata);
    const structuredReport = schemaPlan && metadata.executePlan && metadata.planTodo;
    const outputSchema = structuredReport ? PLAN_REPORT_SCHEMA
      : schemaPlan && !metadata.executePlan ? PLAN_RESPONSE_SCHEMA : context?.outputSchema;
    const conversationInput = mode === "plan" && !metadata.executePlan
      ? combineInstructions(
        conversationInstruction,
        await this.planInstruction(root, metadata.worktree !== undefined, metadata.planRuleDelivered === true),
        languageInstruction,
        outputSchema ? undefined : PLAN_RESPONSE_FORMAT_INSTRUCTION,
        `---\n\nGoal:\n\n${text}`
      )!
      : combineInstructions(conversationInstruction, languageInstruction, text)!;
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const started = performance.now();
    const sessionId = metadata.agentSessionId
      ? `${metadata.agentSessionId}\u0000conversation`
      : undefined;
    // A project may explicitly select a different CLI from the composer. In
    // that case, don't carry the active conversation's model, reasoning, speed,
    // or Harness preset into the selected profile.
    const sameSelectedAgent = metadata.agent === undefined || metadata.agent === this.agentSelection.profileId;
    const selectedModel = metadata.model ?? (sameSelectedAgent ? this.agentSelection.model : undefined);
    const selectedReasoning = metadata.reasoningEffort ?? (sameSelectedAgent ? this.agentSelection.reasoningEffort : undefined);
    const selectedSpeed = metadata.speed ?? (sameSelectedAgent ? this.agentSelection.speed : undefined);
    const selectedServiceTier = metadata.serviceTier ?? (sameSelectedAgent ? this.agentSelection.serviceTier : undefined);
    const selectedPreset = metadata.agentPreset ?? (sameSelectedAgent ? this.agentSelection.agentPreset : undefined);
    const onEvent = metadata.onAgentEvent ? guardPlanDocumentEvents(metadata.onAgentEvent) : undefined;
    let response = await this.agentRunner.runConversation({
      ...(outputSchema ? { outputSchema } : {}),
      ...(metadata.planTodo ? { planTodo: metadata.planTodo } : {}),
      profile,
      workspaceTrusted: this.workspaceTrusted,
      ...(profile.provider === "deepseek-harness" ? { agentPreset: this.harnessPreset(profile, selectedPreset ?? "", readOnly) } : {}),
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedReasoning ? { reasoningEffort: selectedReasoning } : {}),
      ...(selectedSpeed ? { speed: selectedSpeed } : {}),
      ...(selectedServiceTier ? { serviceTier: selectedServiceTier } : {}),
      cwd: root,
      input: conversationInput,
      ...(context ? { conversationInstructions: { outputLanguage } } : {}),
      mode,
      metadata: {
        ...metadata,
        ...(sessionId ? { agentSessionId: sessionId } : {}),
        ...(onEvent ? { onAgentEvent: onEvent } : {})
      },
      allowWorkspaceWrite,
      permission,
      ...(this.extraCliArguments(profile).length ? { cliArguments: this.extraCliArguments(profile) } : {}),
      ...(this.hostMcpServers.length ? { mcpServers: this.hostMcpServers } : {}),
      ...(metadata.signal ? { signal: metadata.signal } : {}),
      ...(onEvent ? { onEvent } : {})
    });
    if (structuredReport) {
      const report: unknown = JSON.parse(response);
      if (!report || typeof report !== "object" || !("text" in report) || typeof report.text !== "string") {
        throw new Error("The Agent returned an invalid Plan report.");
      }
      structuredReport(report);
      response = report.text;
    }
    return {
      invocation: {
        kind: "invocation",
        method: mode,
        arguments: [{ name: "input", value: text }],
        source: "chat"
      },
      method: { id: mode, title: method.title, kind: method.kind, source: method.source },
      result: {
        kind: mode,
        text: response,
        ...(metadata.planPath ? { planPath: metadata.planPath } : {}),
        ...(metadata.executePlan ? { executePlan: true } : {})
      },
      durationMs: performance.now() - started
    };
  }

  /**
   * One read-only, single-turn call that carries its JSON schema through the
   * provider's own structured-output channel instead of a conversation: Codex
   * `outputSchema` (CLI fallback `--output-schema`), Claude `--json-schema`, applied by the provider rather
   * than merely described in the prompt. The returned text is the
   * schema-conforming message, not a parsed Dext result, so the caller keeps its
   * own contract validation, evidence checks and repair loop.
   */
  async executeStructuredJson(
    input: string,
    outputSchema: object,
    metadata: Readonly<ExecutionMetadata> = {}
  ): Promise<{ text: string; model?: string }> {
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const text = input.trim();
    if (!text) throw new Error("Enter a message before sending it.");
    const profileId = metadata.agent ?? this.agentSelection.profileId ?? this.agents.keys().next().value;
    const profile = profileId ? this.agents.get(profileId) : undefined;
    if (!profile) throw new Error("Choose an Agent before starting a conversation.");
    if (!this.agentRunner.runStructured) {
      throw new Error(`Agent '${profile.label}' does not support the provider's native structured output.`);
    }
    // The same selection rules as a conversation: a project that explicitly
    // picks another CLI does not inherit the active conversation's overrides.
    const sameSelectedAgent = metadata.agent === undefined || metadata.agent === this.agentSelection.profileId;
    const selectedModel = metadata.model ?? (sameSelectedAgent ? this.agentSelection.model : undefined);
    const selectedReasoning = metadata.reasoningEffort ?? (sameSelectedAgent ? this.agentSelection.reasoningEffort : undefined);
    const selectedSpeed = metadata.speed ?? (sameSelectedAgent ? this.agentSelection.speed : undefined);
    const selectedServiceTier = metadata.serviceTier ?? (sameSelectedAgent ? this.agentSelection.serviceTier : undefined);
    const extraArguments = this.extraCliArguments(profile);
    const response = await this.agentRunner.runStructured({
      profile,
      cwd: metadata.worktree ? worktreeRoot(metadata.worktree) : this.workspaceRoot,
      input: text,
      outputSchema,
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedReasoning ? { reasoningEffort: selectedReasoning } : {}),
      ...(selectedSpeed ? { speed: selectedSpeed } : {}),
      ...(selectedServiceTier ? { serviceTier: selectedServiceTier } : {}),
      ...(extraArguments.length ? { cliArguments: extraArguments } : {}),
      ...(metadata.signal ? { signal: metadata.signal } : {})
    });
    return { text: response, ...(selectedModel ? { model: selectedModel } : {}) };
  }

  private async conversationSkillInstruction(
    metadata: Readonly<ExecutionMetadata>,
    agent: string,
    separateFixedRules: boolean,
    root: string
  ): Promise<string | undefined> {
    const ids = [...new Set((metadata.skills ?? []).map((skill) => skill.trim()).filter(Boolean))].slice(0, 64);
    const commandSkill = metadata.commandSkillId;
    if (commandSkill && !ids.includes(commandSkill)) throw new Error(`Select the command's Skill '${commandSkill}' before running it.`);
    let instruction: string | undefined;
    if (ids.length) {
      if (!this.workspaceTrusted) throw new Error("Skills require a trusted local workspace.");
      if (metadata.skillLoading === "on-demand") {
        const explicit = commandSkill ? await this.loadConversationSkills([commandSkill], agent, root) : undefined;
        const available = ids.filter((id) => id !== commandSkill);
        const list = available.length ? await this.conversationSkillList(available, agent, metadata, root) : undefined;
        // The Lazy list already defines the scope for this turn, including resumed conversations.
        if (list) return combineInstructions(explicit, list, separateFixedRules ? undefined : LAZY_SKILL_INSTRUCTION);
        instruction = explicit;
      } else {
        instruction = await this.loadConversationSkills(ids, agent, root);
      }
    }

    // A runner can resume by its in-memory session key even without a saved provider ID.
    const resumed = Boolean(metadata.agentSessionId || metadata.conversationProviderSessionId || metadata.conversationForkFrom);
    if (instruction) {
      // A natively installed manifest or Skill body already scopes this turn.
      if (separateFixedRules || !resumed) return instruction;
      return combineInstructions("Follow the conversation Skill scope supplied for this turn. Use Skill instructions from earlier turns only when this turn explicitly allows their reuse.", instruction);
    }
    // Only a conversation turn declares a loading mode, and only the turn that
    // follows a Skill-loading turn has instructions to withdraw. Script calls,
    // resource drafts and Skill-free conversations pay nothing here.
    if (metadata.skillLoading === undefined || !resumed || metadata.conversationPriorSkills !== true) return undefined;
    // The fixed lazy rule already reads an empty manifest as "no on-demand
    // Skills for this turn", so the manifest alone withdraws an unchecked Skill.
    return `${CONVERSATION_SKILL_MANIFEST_HEADER}\n[]`;
  }

  private async conversationSkillList(ids: readonly string[], agent: string, metadata: Readonly<ExecutionMetadata>, root: string): Promise<string | undefined> {
    const lookup = this.conversationSkillLookup;
    if (!lookup) throw new Error("Conversation Skill lookup is not configured.");
    const entries = await Promise.allSettled(ids.map((id) => lookup(id, root, agent)));
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const list: Array<{ name: string; path: string; revision: string; description: string; id?: string }> = [];
    const unavailable: string[] = [];
    for (const [index, entry] of entries.entries()) {
      if (entry.status === "fulfilled") {
        const { id, title, path, revision, description } = entry.value;
        list.push({ name: title, path, revision, description, ...(id === title ? {} : { id }) });
      } else {
        const reason = entry.reason instanceof Error ? entry.reason.message : String(entry.reason);
        unavailable.push(`${ids[index]}: ${reason}`);
      }
    }
    if (unavailable.length) {
      metadata.onAgentEvent?.({
        phase: "tool", toolKind: "step", solo: true, done: true,
        title: "Unavailable Skills", text: unavailable.join("\n")
      });
    }
    if (!list.length) return undefined;
    const serialized = JSON.stringify(list).replace(/[<>&\u2028\u2029]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
    return `${CONVERSATION_SKILL_MANIFEST_HEADER}\n${serialized}`;
  }

  private async loadConversationSkills(ids: readonly string[], agent: string, root: string): Promise<string> {
    if (!this.skillLoader) throw new Error("Skill loading is not configured.");
    const workspace = defaultWorkspace(root);
    const instructions: string[] = [];
    for (const id of ids) {
      const loaded = await this.skillLoader(id, workspace, agent, root);
      instructions.push([
        `Follow the skill '${id}' from ${loaded.sourcePath}.`,
        "Read any files the skill references relative to that directory.",
        loaded.instructions
      ].join("\n\n"));
    }
    return instructions.join("\n\n");
  }

  /** Plan mode owns the plan document's shape, so the instruction is part of
   * the prompt rather than the user's message. A project can replace that
   * document instruction through `.dext/rules/plan.md`; Dext's response
   * envelope is appended separately so the chat/file boundary remains valid.
   * A conversation that already produced a plan keeps the full guide in its
   * history, so later turns only repeat the protocol. */
  private async planInstruction(root: string, scoped: boolean, followUp: boolean): Promise<string> {
    const fallback = followUp ? PLAN_FOLLOW_UP_INSTRUCTION : DEFAULT_PLAN_INSTRUCTION;
    if (!this.workspaceTrusted) return fallback;
    const path = join(root, ".dext", "rules", "plan.md");
    try {
      if (scoped && !await insideRealRoot(root, path)) return fallback;
      const content = this.ruleLoader ? await this.ruleLoader(path, root) : await readFile(path, "utf8");
      if (content && content.trim()) return content.trim();
    } catch {
      // No project instruction is the normal case, not a failure.
    }
    return fallback;
  }
}
