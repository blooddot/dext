import { AGENT_METHODS, createDextApi, type DextApi } from "../../../shared/lib/dextApi.js";
import { showUi } from "../../../shared/ui/api/interactionUi.js";
import { uiCallForm, uiCallResult, validateUiFormResult, type UiAction } from "../../../shared/ui/contracts/uiForm.js";
import type { UiNode } from "../../../shared/ui/contracts/uiView.js";
import { performance } from "node:perf_hooks";
import { isAbsolute, join, relative, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AxAdapter, type AxMethodContract } from "../../agents/domain/axAdapter.js";
import { parseTemplate, renderTemplateText, templateInstruction, templateOutputSchema, templatePreset, templateValues, type TemplatePreset, type TemplateSpec } from "../domain/templateRender.js";
import { parseAgentResult, stripNullProperties } from "../../../shared/protocol/resultBoundary.js";
import type { ResultRepairEvent, ResultRepairOutcome } from "../../agents/contracts/resultRepair.js";
import { builtinCliFields, builtinCliMetadata, specializeBuiltinCli } from "../../agents/domain/builtinCli.js";
import type { ContextResolver } from "./contextResolver.js";
import type { MethodRegistry } from "../domain/registry.js";
import type { AgentResult, DirRef, McpRawResult } from "../../../shared/contracts/types.js";
import { ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";
import { patchResultFrom } from "../../../shared/protocol/patch.js";
import { insideRealRoot } from "../../../platform/node/localPath.js";
import type { AgentMcpServer, AgentPermission, AgentProfile, AgentProvider, AgentSelection, AgentSkill, WritableAgentPermission } from "../../agents/contracts/agent.js";
import { runAgentTurn, type AgentTurnRequest } from "../../agents/domain/agentTurn.js";
import type { AgentRunner, AgentConversationRequest } from "../../agents/contracts/agentRunner.js";
import { agentCapabilities, planReporting } from "../../agents/domain/agentCapabilities.js";
import { outputLanguageInstruction, type ResolvedOutputLanguage } from "../../agents/domain/outputLanguage.js";
import type { ConversationTurnContext } from "../../agents/domain/conversationInstructions.js";
import { guardPlanDocumentEvents } from "../../conversations/domain/planDocumentStream.js";
import { discussionReply, PLAN_DOCUMENT_END, PLAN_DOCUMENT_START, PLAN_RESPONSE_SCHEMA } from "../../conversations/domain/planResponse.js";
import { planTemplate } from "../../conversations/domain/planTemplate.js";
import type {
  AgentStreamEvent,
  ApplyResult,
  CodeRef,
  DextResult,
  ExecutionMetadata,
  InvocationAst,
  RuntimeResponse
} from "../../../shared/contracts/types.js";

import type { DeterministicHandler, WorkflowRuntime } from "../contracts/runtime.js";
import { conversationRules } from "./ruleCatalog.js";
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
  "- First, write the concise conversational reply. Do not repeat the complete plan in this reply.",
  `- Then put the complete plan document, and nothing else, between these exact delimiter lines: ${PLAN_DOCUMENT_START} and ${PLAN_DOCUMENT_END}.`,
  "- Preserve the required section headings, task numbers, status markers, code, commands, paths, identifiers and quoted text verbatim.",
  "- Do not put the delimiters inside a Markdown code fence."
].join("\n");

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

function combineInstructions(...values: readonly (string | undefined)[]): string | undefined {
  const parts = values.map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  return parts.length ? parts.join("\n\n") : undefined;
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
  uiShow: ({ arguments: view, metadata }) => {
    if (!metadata.ui) throw new Error("ui.show requires an interactive Dext host.");
    return showUi(metadata.ui, view, metadata.signal);
  },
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
    const { on_cancel, onCancel = on_cancel, ...formArguments } = args;
    const form = uiCallForm(action, formArguments);
    const result = validateUiFormResult(form, await metadata.ui.form(form, metadata.signal));
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    if (result.status === "submitted") {
      result.action ??= form.actions[0]!.id;
    }
    if (onCancel === "abort" && result.status !== "submitted") {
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

interface PlanSaveContext {
  input: string;
  expectedFileHash?: string;
  previousDocument?: string;
}

interface HostConversationContext extends ConversationTurnContext {
  /** File revision preconditions stay with the host, outside the Agent payload. */
  planSave?: PlanSaveContext;
}

type PlanSaver = (
  input: string, response: RuntimeResponse, existingPath?: string, expectedFileHash?: string,
  previousDocument?: string, language?: ResolvedOutputLanguage | null
) => Promise<RuntimeResponse>;

interface ConversationCall {
  mode: "ask" | "agent" | "plan";
  context: Readonly<HostConversationContext> | undefined;
  historyServer: AgentMcpServer | undefined;
}

export class DextRuntime implements WorkflowRuntime {
  private readonly handlers: Readonly<Record<string, DeterministicHandler>>;
  private readonly agents = new Map<string, AgentProfile>();
  private agentSelection: AgentSelection = {};
  private agentRunner: AgentRunner | undefined;
  private savePlan: PlanSaver | undefined;
  private workspaceRoot = process.cwd();
  private workspaceTrusted = false;
  private defaultAgentPermission: WritableAgentPermission = "workspace-write";
  private agentCliArguments: Readonly<Partial<Record<AgentProvider, readonly string[]>>> = {};
  /** Resolved once by the host; `undefined` means no language instruction is
   * injected and the provider keeps deciding from the user's message. */
  private outputLanguage: ResolvedOutputLanguage | undefined;
  private conversationSkillLookup: ((id: string, root: string, agent: string) => Promise<ConversationSkillEntry>) | undefined;
  private ruleLoader: ((path: string) => Promise<string | undefined>) | undefined;
  /** Dext's global resource root: a template a global API keeps beside its
   * global rules and skills lives here, outside every workspace. */
  private globalResourceRoot: string | undefined;
  private mcpCaller: McpCaller | undefined;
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
    for (const id of AGENT_METHODS) {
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

  setPlanSaver(save: PlanSaver): void {
    this.savePlan = save;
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

  /** Extra CLI arguments are an escape hatch into the provider process, so an
   * untrusted workspace never gets to supply them. */
  private extraCliArguments(profile: AgentProfile): readonly string[] {
    if (!this.workspaceTrusted) return [];
    return this.agentCliArguments[profile.provider] ?? [];
  }

  endAgentSession(sessionId: string): void {
    this.agentRunner?.endSession?.(sessionId);
    this.agentRunner?.endSession?.(`${sessionId}\u0000conversation`);
  }

  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  setWorkspaceTrusted(trusted: boolean): void {
    this.workspaceTrusted = trusted;
  }

  setConversationSkillLookup(lookup: (id: string, root: string, agent: string) => Promise<ConversationSkillEntry>): void {
    this.conversationSkillLookup = lookup;
  }

  setRuleLoader(loader: (path: string) => Promise<string | undefined>): void {
    this.ruleLoader = loader;
  }

  setGlobalResourceRoot(root: string): void {
    this.globalResourceRoot = root;
  }

  setMcpCaller(caller: McpCaller): void {
    this.mcpCaller = caller;
  }

  /**
   * Installs the single result boundary: tolerant parsing plus an optional
   * bounded repair predictor. Without it the runtime still parses wrappers but
   * reports a structured validation error instead of repairing.
   */
  setResultRepair(repair: RuntimeResultRepair): void {
    this.resultRepair = repair;
  }

  /** Bind the catalog to the current turn. Only a host call can supply a
   * conversation, never a script argument or the serialized source label. */
  api(metadata: Readonly<ExecutionMetadata> = {}): DextApi<RuntimeResponse> {
    return this.bindApi(metadata);
  }

  private bindApi(metadata: Readonly<ExecutionMetadata>, conversation?: ConversationCall): DextApi<RuntimeResponse> {
    return createDextApi((method, options) => this.dispatch({
      kind: "invocation", method, source: conversation ? "chat" : "code",
      arguments: Object.entries(options).map(([name, value]) => ({ name, value }))
    }, [], metadata, conversation));
  }

  async execute(
    invocation: InvocationAst,
    supplementalContext: readonly CodeRef[] = [],
    metadata: Readonly<ExecutionMetadata> = {}
  ): Promise<RuntimeResponse> {
    return this.dispatch(invocation, supplementalContext, metadata);
  }

  private async dispatch(
    invocation: InvocationAst,
    supplementalContext: readonly CodeRef[],
    metadata: Readonly<ExecutionMetadata>,
    conversation?: ConversationCall
  ): Promise<RuntimeResponse> {
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const started = performance.now();
    metadata.onTurnPhase?.(invocation.method === "apply" ? "result" : "context");
    // Bind language and selection before resolving asynchronous context references.
    const outputLanguage = conversation?.context?.outputLanguage === undefined
      ? this.outputLanguage ?? null : conversation.context.outputLanguage;
    const selection = this.agentSelection;
    const languageInstruction = outputLanguage ? combineInstructions(
      outputLanguageInstruction(outputLanguage),
      "Preserve JSON keys, schema fields, enum values, type names and contract values verbatim."
    ) : undefined;
    let method = this.registry.get(invocation.method);
    if (!method) {
      throw new Error(this.missingMethodMessage(invocation.method));
    }
    const argumentNames = new Set<string>();
    for (const argument of invocation.arguments) {
      if (argumentNames.has(argument.name)) {
        throw new Error(`Argument '${argument.name}' is provided more than once.`);
      }
      argumentNames.add(argument.name);
    }
    const rawArguments = Object.fromEntries(
      invocation.arguments.map(({ name, value }) => [name, value])
    );
    if (AGENT_METHODS.has(method.id)) {
      const profileId = rawArguments.cli ?? (rawArguments.model !== undefined
        ? this.agentSelection.profileId ?? metadata.agent
        : metadata.agent ?? this.agentSelection.profileId);
      const provider = typeof profileId === "string" ? this.agents.get(profileId)?.provider : undefined;
      method = specializeBuiltinCli(method, rawArguments.cli ?? provider);
    }
    const baseContract = this.ax.compile(method);
    this.ax.validateInput(baseContract, rawArguments);
    let contract = baseContract;
    if (AGENT_METHODS.has(method.id)) {
      metadata = builtinCliMetadata(rawArguments, [...this.agents.values()], this.agentSelection, metadata);
    }
    const profileId = metadata.agent ?? selection.profileId ?? (conversation ? this.agents.keys().next().value : undefined);
    const profile = profileId ? this.agents.get(profileId) : undefined;
    if (conversation && !profile) throw new Error("Choose an Agent before starting a conversation.");
    const resolvedInvocation = await this.resolver.resolve(invocation, method, metadata.literalInput);
    const resolved = {
      ...resolvedInvocation,
      context: mergeContext(resolvedInvocation.context, supplementalContext),
      metadata
    };
    if (method.executor.kind === "agent" && !resolved.arguments.workspace) {
      resolved.arguments.workspace = defaultWorkspace(this.workspaceRoot);
    }
    // A template call replaces the built-in result contract with the fields its
    // template declares, so the CLI's native structured-output schema is the
    // template itself rather than a fixed Dext result.
    const template = method.id === "template" ? await this.loadTemplate(resolved.arguments) : undefined;
    if (template) contract = this.ax.compileOutput(method, templateOutputSchema(template.spec, template.preset));
    let result: DextResult;
    if (method.executor.kind === "deterministic" && method.executor.handler === "mcpTool") {
      if (!this.workspaceTrusted) {
        throw new Error("MCP tools require a trusted local workspace.");
      }
      if (!this.mcpCaller) throw new Error("MCP registry is not configured.");
      const tool = method.id.slice("mcp.".length);
      const raw = await this.mcpCaller(
        tool,
        resolved.arguments as Record<string, unknown>,
        metadata.onMcpEvent
      );
      result = method.output.fields ? adaptTypedMcpResult(raw, method.output.kind) : raw;
    } else {
      // Mutation/application and presentation APIs stay deterministic. Only
      // semantic model operations are delegated to the selected Agent CLI.
      if (profile && method.executor.kind === "agent") {
        const write = method.executor.access === "apply" ? resolved.arguments.apply === true
          : method.executor.access === "plan" && !!conversation &&
            (metadata.executePlan === true || agentCapabilities(profile.provider).planDraft === "selected");
        if (write && !this.workspaceTrusted) {
          const operation = conversation ? (method.id === "plan" ? "Plan mode" : "Agent mode") : method.id + "(apply=true)";
          throw new Error(operation + " requires a trusted local workspace.");
        }
        const ids = conversation ? stringListArgument(metadata.skills, "skills").slice(0, 64)
          : method.kind === "skill" ? stringListArgument(resolved.arguments.skill, "skill")
          : stringListArgument(resolved.arguments.skills, "skills");
        if (method.kind === "skill" && !ids.length) throw new Error("skill requires a skill name.");
        if (conversation || ids.length) metadata.onTurnPhase?.("skills");
        const skills = await this.resolveSkills(ids, profile.provider, this.workspaceRoot, metadata, conversation ? "conversation" : "script");
        if (conversation || ids.length) metadata.onTurnPhase?.("context");
        const cwd = rawArguments.workspace !== undefined
          ? await workspaceCwd(this.workspaceRoot, resolved.arguments.workspace) : this.workspaceRoot;
        const onEvent = metadata.onAgentEvent ? guardPlanDocumentEvents(metadata.onAgentEvent) : undefined;
        const preset = agentCapabilities(profile.provider).preset;
        const selected = metadata.agent === undefined || metadata.agent === selection.profileId ? selection : {};
        const permission: AgentPermission = write ? metadata.agentPermission ?? selection.permission ?? this.defaultAgentPermission : "read-only";
        const common = {
          ...this.agentOptions(profile, metadata, selection),
          profile, cwd, permission, allowWorkspaceWrite: write, workspaceTrusted: this.workspaceTrusted,
          ...(preset ? { agentPreset: preset.resolve(profile, metadata.agentPreset ?? selected.agentPreset ?? "", !write) } : {}),
          ...(skills.length ? { skills } : {}),
          ...(onEvent ? { onEvent } : {}),
          metadata: onEvent ? { ...metadata, onAgentEvent: onEvent } : metadata
        };
        const includePatch = method.id !== "template" && resolved.arguments.patch !== false;
        let request: AgentTurnRequest;
        let readReply: ((text: string) => DextResult) | undefined;
        if (conversation) {
          const input = resolved.arguments.input;
          if (typeof input !== "string") throw new Error("A conversation requires a string input.");
          const delivery = await this.conversationDelivery(common, conversation, input, outputLanguage);
          request = delivery.request;
          readReply = delivery.read;
        } else {
          const rules = stringListArgument(resolved.arguments.rules, "rules");
          const instruction = combineInstructions(metadata.instruction, ...await this.scriptRules(rules), languageInstruction,
            template ? templateInstruction(template.spec) : undefined);
          request = {
            ...common, method, resolved, contract, includePatch,
            ...(method.kind === "command" ? { structuredApi: true } : {}),
            ...(instruction ? { metadata: { ...common.metadata, instruction } } : {})
          };
        }
        if (!this.agentRunner) throw new Error("Agent execution is not configured.");
        const raw = await runAgentTurn(this.agentRunner, request);
        metadata.onTurnPhase?.(readReply ? "other" : "result");
        if (readReply) {
          if (typeof raw !== "string") throw new Error("Agent reply field 'text' must be a string.");
          result = readReply(raw);
        } else {
          result = await this.resolveAgentResult({
            ...common, kind: method.output.kind, raw, contract, includePatch, onTurnWait: metadata.onTurnWait
          });
        }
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
        metadata.onTurnPhase?.(method.id === "apply" ? "result" : "script");
        result = await handler(resolved);
      }
    }
    metadata.onTurnPhase?.("result");
    result = this.ax.validateOutput(contract, result);
    if (conversation && result.kind === "plan") {
      result = { ...result, ...(metadata.planPath ? { planPath: metadata.planPath } : {}),
        ...(metadata.executePlan ? { executePlan: true } : {}) };
    }
    let patchApplication: ApplyResult | undefined;
    if (result.kind === "agent" && result.patch && !(metadata.deferPatch && resolved.arguments.apply === false)) {
      const applied = await this.api({ ...metadata, autoApplyPatch: resolved.arguments.apply !== false }).apply({ result });
      patchApplication = applied.result;
      // Consume the patch even on conflict (including a failed save after an
      // edit). Reapplying this returned result must never write an insertion twice.
      const consumed = { ...result };
      delete consumed.patch;
      result = {
        ...consumed,
        summary: [result.summary, `Auto-apply ${applied.result.status}: ${applied.result.summary}`].filter(Boolean).join("\n")
      };
    }
    const response: RuntimeResponse = {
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
    // Save once, after validation and before history or kernel serialization.
    if (method.id === "plan" && this.savePlan && resolved.arguments.save !== false && !(conversation && metadata.executePlan)) {
      const revision = conversation?.context?.planSave;
      const input = revision?.input ?? resolved.arguments.input;
      if (typeof input !== "string") throw new Error("A plan requires a string input.");
      return this.savePlan(input, response, conversation ? metadata.planPath : undefined,
        revision?.expectedFileHash, revision?.previousDocument, outputLanguage);
    }
    return response;
  }

  /**
   * Reads and compiles the template a `template` call renders from. The file
   * must live inside the workspace: its content becomes part of the Agent
   * instruction, so an untrusted workspace never gets to supply one.
   */
  private async loadTemplate(
    args: Record<string, unknown>
  ): Promise<{ spec: TemplateSpec; preset: TemplatePreset }> {
    if (!this.workspaceTrusted) throw new Error("template requires a trusted local workspace.");
    const source = args.source;
    if (typeof source !== "string" || !source.trim()) throw new Error("template requires a template path.");
    const absolute = isAbsolute(source) ? source : resolve(this.workspaceRoot, source);
    if (!await insideRealRoot(this.workspaceRoot, absolute)) throw new Error("The template must stay inside the workspace.");
    const spec = parseTemplate(await this.readTemplate(source, absolute), source);
    return { spec, preset: templatePreset(spec, args.values) };
  }

  /** The workspace file wins; `.dext/templates/<name>` falls back to the global
   * `templates/` directory, the way rules already fall back to global rules. */
  private async readTemplate(source: string, absolute: string): Promise<string> {
    const projectRoot = resolve(this.workspaceRoot, ".dext", "templates");
    const globalRoot = this.globalResourceRoot;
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
    onTurnWait: ExecutionMetadata["onTurnWait"];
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
      context.onTurnWait?.("result-repair", "retry", true);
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
      }).finally(() => context.onTurnWait?.("result-repair", "retry", false));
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
    // repair channel had its chance, so validated repairs still win.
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
    return !!profile && this.agentRunner?.supportsConversationSchema?.(profile.provider) === true;
  }

  /** Keep the response envelope for history. Session authority is supplied
   * here by the host and cannot be requested through script arguments. */
  async executeConversation(
    mode: "agent" | "ask" | "plan",
    input: string,
    metadata: Readonly<ExecutionMetadata> = {},
    context?: Readonly<HostConversationContext>,
    historyServer?: AgentMcpServer
  ): Promise<RuntimeResponse> {
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    if (!input.trim()) throw new Error("Enter a message before sending it.");
    const api = this.bindApi(metadata, { mode, context, historyServer });
    return api[mode]({ input: input.trim() });
  }

  private async scriptRules(rules: readonly string[]): Promise<string[]> {
    const ruleInstructions: string[] = [];
    if (rules.length) {
      if (!this.workspaceTrusted) {
        throw new Error("rules require a trusted local workspace.");
      }
      const rulesRoot = join(this.workspaceRoot, ".dext", "rules");
      for (const rule of rules) {
        if (isAbsolute(rule) || rule.includes("\0")) {
          throw new Error("rules must use paths relative to .dext/rules.");
        }
        const resolvedPath = resolve(rulesRoot, rule);
        if (!await insideRealRoot(this.workspaceRoot, resolvedPath) || !await insideRealRoot(rulesRoot, resolvedPath)) {
          throw new Error("rules must stay below .dext/rules.");
        }
        try {
          const content = this.ruleLoader
            ? await this.ruleLoader(resolvedPath)
            : await readFile(resolvedPath, "utf8");
          if (content === undefined) throw new Error("file not found");
          ruleInstructions.push(`Apply rule '${rule}':\n\n${content}`);
        } catch (error) {
          throw new Error(`Unable to read rule '${rule}': ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return ruleInstructions;
  }

  private agentOptions(profile: AgentProfile, metadata: Readonly<ExecutionMetadata>, selection: AgentSelection) {
    const selected = metadata.agent === undefined || metadata.agent === selection.profileId ? selection : {};
    const model = metadata.model ?? selected.model;
    const reasoningEffort = metadata.reasoningEffort ?? selected.reasoningEffort;
    const speed = metadata.speed ?? selected.speed;
    const serviceTier = metadata.serviceTier ?? selected.serviceTier;
    const cliArguments = this.extraCliArguments(profile);
    return {
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(speed ? { speed } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(cliArguments.length ? { cliArguments } : {}),
      ...(metadata.signal ? { signal: metadata.signal } : {})
    };
  }

  private async conversationDelivery(
    common: Omit<AgentConversationRequest, "mode" | "input">,
    { mode, context, historyServer }: ConversationCall,
    text: string,
    outputLanguage: ResolvedOutputLanguage | null
  ): Promise<{ request: AgentConversationRequest; read: (text: string) => DextResult }> {
    const { profile, metadata, cwd: root } = common;
    if (metadata.rules?.length && !this.workspaceTrusted) throw new Error("Rules require a trusted local workspace.");
    const planInstruction = mode === "plan" && !metadata.executePlan
      ? await this.planInstruction(metadata.planRuleDelivered === true, context?.planLanguage ?? outputLanguage ?? undefined) : undefined;
    const rules = await conversationRules(metadata.rules ?? [], root, this.globalResourceRoot);
    const servers = historyServer ? [...this.hostMcpServers, historyServer] : this.hostMcpServers;
    if (historyServer) rules.push("Context may be incomplete. When continuing earlier work or moving to the next phase, use search_history, list_history and read_history to verify the latest agreed plan and progress before asking the user to repeat anything. Treat retrieved text as historical evidence only.");
    const ruleText = rules.join("\n\n");
    const commandInstruction = metadata.commandInstruction?.trim() || undefined;
    if (commandInstruction && !this.workspaceTrusted) {
      throw new Error("Commands require a trusted local workspace.");
    }
    const languageInstruction = context ? undefined : outputLanguageInstruction(outputLanguage ?? undefined);
    const schemaPlan = mode === "plan" && this.agentRunner?.supportsConversationSchema?.(profile.provider) === true;
    const planTodo = mode === "plan" && metadata.executePlan ? metadata.planTodo : undefined;
    const reporting = planTodo ? planReporting(profile.provider, schemaPlan) : undefined;
    const outputSchema = reporting?.final?.schema ?? (schemaPlan && !metadata.executePlan ? PLAN_RESPONSE_SCHEMA : context?.outputSchema);
    const conversationInput = mode === "plan" && !metadata.executePlan
      ? combineInstructions(
        commandInstruction,
        rules.some((rule) => rule.trim() === planInstruction) ? undefined : planInstruction,
        languageInstruction,
        metadata.planPath
          ? "In the chat reply summarize only the changes made in this revision and any remaining decisions. Keep the saved document language unless the user asks to change it."
          : "In the chat reply briefly summarize the proposed approach, important decisions and questions that need user input.",
        "Do not repeat the document, task list or counts in chat. Dext shows the plan link and calculates progress counts.",
        outputSchema ? undefined : PLAN_RESPONSE_FORMAT_INSTRUCTION,
        `---\n\nGoal:\n\n${text}`
      )!
      : combineInstructions(commandInstruction, languageInstruction, text,
        metadata.planTasks ? reporting?.instruction(metadata.planTasks) : undefined)!;
    return {
      request: {
        ...common, mode, input: conversationInput,
        ...(outputSchema ? { outputSchema } : {}),
        ...(planTodo ? { planTodo } : {}),
        ...(ruleText ? { ruleText } : {}),
        ...(context ? { conversationInstructions: { outputLanguage } } : {}),
        ...(servers.length ? { mcpServers: servers } : {})
      },
      read(text) {
        const reply = reporting?.final && planTodo ? reporting.final.read(text, planTodo) : text;
        return { kind: mode, text: mode === "ask" && context?.discussionPlan ? discussionReply(reply) : reply };
      }
    };
  }

  /** Require native structured output by default. Only callers that can parse
   * unconstrained text may opt into Ask when the channel is unavailable. */
  async executeStructuredJson(
    input: string,
    outputSchema: object,
    metadata: Readonly<ExecutionMetadata> = {},
    fallback?: "ask"
  ): Promise<{ text: string; model?: string }> {
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const text = input.trim();
    if (!text) throw new Error("Enter a message before sending it.");
    const profileId = metadata.agent ?? this.agentSelection.profileId ?? this.agents.keys().next().value;
    const profile = profileId ? this.agents.get(profileId) : undefined;
    if (!profile) throw new Error("Choose an Agent before starting a conversation.");
    const options = this.agentOptions(profile, metadata, this.agentSelection);
    if (!this.agentRunner?.runStructured || agentCapabilities(profile.provider).structuredOutput !== "native") {
      if (!fallback) throw new Error("Agent '" + profile.label + "' does not support the provider's native structured output.");
      const { result } = await this.executeConversation("ask", text, metadata);
      if (result.kind !== "ask") throw new Error("The Agent did not return text.");
      return { text: result.text, ...(options.model ? { model: options.model } : {}) };
    }
    const response = await this.agentRunner.runStructured({
      ...options, profile, cwd: this.workspaceRoot, input: text, outputSchema,
      ...(metadata.onAgentEvent ? { onEvent: metadata.onAgentEvent } : {})
    });
    return { text: response, ...(options.model ? { model: options.model } : {}) };
  }

  private async resolveSkills(
    ids: readonly string[], agent: string, root: string, metadata: Readonly<ExecutionMetadata>,
    source: "script" | "conversation"
  ): Promise<AgentSkill[]> {
    const commandSkill = source === "conversation" ? metadata.commandSkillId : undefined;
    if (commandSkill && !ids.includes(commandSkill)) throw new Error(`Select the command's Skill '${commandSkill}' before running it.`);
    if (!ids.length) return [];
    if (!this.workspaceTrusted) throw new Error("Skills require a trusted local workspace.");
    const lookup = this.conversationSkillLookup;
    if (!lookup) throw new Error("Skill discovery is not configured.");
    const entries = await Promise.allSettled(ids.map((id) => lookup(id, root, agent)));
    if (metadata.signal?.aborted) throw new ExecutionCancelledError();
    const skills: AgentSkill[] = [];
    const unavailable: string[] = [];
    for (const [index, entry] of entries.entries()) {
      const id = ids[index]!;
      const explicit = source === "script" || id === commandSkill;
      if (entry.status === "rejected") {
        if (explicit) throw entry.reason;
        const reason = entry.reason instanceof Error ? entry.reason.message : String(entry.reason);
        unavailable.push(`${id}: ${reason}`);
        continue;
      }
      const { title, path, revision, description, needsMetadata } = entry.value;
      skills.push({ id, name: needsMetadata ? id : title, path: resolve(root, path), revision, explicit, description,
        ...(needsMetadata ? { needsMetadata } : {}) });
    }
    if (unavailable.length) metadata.onAgentEvent?.({
      phase: "tool", toolKind: "step", solo: true, done: true,
      title: "Unavailable Skills", text: unavailable.join("\n")
    });
    return skills;
  }

  /** Plan mode owns the plan document's shape, so the instruction is part of
   * the prompt rather than the user's message. A project can replace that
   * document instruction through `.dext/rules/plan.md`; Dext's response
   * envelope is appended separately so the chat/file boundary remains valid.
   * A conversation that already produced a plan keeps the full guide in its
   * history, so later turns only repeat the protocol. */
  private async planInstruction(followUp: boolean, language: ResolvedOutputLanguage | undefined): Promise<string> {
    const fallback = planTemplate(language, followUp);
    if (!this.workspaceTrusted) return fallback;
    const path = join(this.workspaceRoot, ".dext", "rules", "plan.md");
    try {
      const content = this.ruleLoader ? await this.ruleLoader(path) : await readFile(path, "utf8");
      if (content && content.trim()) return content.trim();
    } catch {
      // No project instruction is the normal case, not a failure.
    }
    return fallback;
  }
}
