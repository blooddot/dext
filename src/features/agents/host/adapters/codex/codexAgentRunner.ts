import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripNullProperties } from "../../../../../shared/protocol/resultBoundary.js";
import { ExecutionCancelledError } from "../../../../../shared/protocol/executionErrors.js";
import type { AgentMcpServer, AgentPermission, AgentProfile } from "../../../contracts/agent.js";
import type { AgentStreamEvent, AgentStreamPhase } from "../../../../../shared/contracts/types.js";
import { compactionEvent } from "../../../domain/contextCompaction.js";
import { codexDiscovery } from "../cli/cliDiscovery.js";
import { CodexConversationConnection } from "./codexConversationConnection.js";
import { codexAppServerArguments, runCodexConversation, supportsCodexAppServer } from "./codexConversationRunner.js";
import { codexErrorMessage } from "../../../domain/codexError.js";
import { conversationInstructionDelivery } from "../../../domain/conversationInstructions.js";
import type { AgentDiscovery, AgentExecutionRequest, AgentConversationRequest } from "../../../contracts/agentRunner.js";
import { bootstrappedConversationInput } from "../../components/agentInput.js";
import { resolveCliCommand } from "../../components/cliCommand.js";
import { extractJson, isStructuredAgentResult, agentTokenUsage } from "../cli/cliOutput.js";
import { CliAgentRunner, cliCommand, schemaInput, type SchemaCall } from "../cli/cliAgentRunner.js";

export function agentProcessEnvironment(
  provider: AgentProfile["provider"],
  usesChatGptLogin: boolean,
  source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv | undefined {
  if (provider !== "codex" || !usesChatGptLogin) return undefined;
  const env = { ...source };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  return env;
}

type JsonSchema = Record<string, unknown>;

function nullableSchema(schema: JsonSchema): JsonSchema {
  if (schema.type === "null") return schema;
  if (typeof schema.type === "string") {
    return { ...schema, type: [schema.type, "null"] };
  }
  if (Array.isArray(schema.type) && !schema.type.includes("null")) {
    return { ...schema, type: [...schema.type.filter((item): item is string => typeof item === "string"), "null"] };
  }
  return { anyOf: [schema, { type: "null" }] };
}

/** Codex strict structured output requires every object property to be required. */
export function codexOutputSchema(value: object): object {
  return codexSchema(value, false) as object;
}

function codexSchema(value: unknown, optional = false): unknown {
  if (Array.isArray(value)) return value.map((item) => codexSchema(item));
  if (typeof value !== "object" || value === null) return value;
  const schema = { ...(value as JsonSchema) };
  if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
    const properties = schema.properties as Record<string, unknown>;
    const declaredRequired = new Set(
      Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : []
    );
    schema.properties = Object.fromEntries(Object.entries(properties).map(([key, child]) => [
      key,
      codexSchema(child, !declaredRequired.has(key))
    ]));
    schema.required = Object.keys(properties);
  }
  if ("items" in schema) schema.items = codexSchema(schema.items);
  for (const key of ["additionalProperties", "anyOf", "oneOf", "allOf"]) {
    if (key in schema) schema[key] = codexSchema(schema[key]);
  }
  return optional ? nullableSchema(schema) : schema;
}

function codexFinalMessage(output: string): string {
  let finalText = "";
  for (const line of output.split(/\r?\n/)) {
    const event = extractJson(line);
    if (!event || typeof event !== "object") continue;
    const item = (event as { item?: { type?: string; text?: string } }).item;
    if (item?.type === "agent_message" && typeof item.text === "string") finalText = item.text;
  }
  return finalText;
}

export function codexConversationText(output: string): string {
  return codexFinalMessage(output) || output.trim();
}

/** The public JSONL stream announces the durable Codex thread before any turn
 * events. Dext keeps that provider ID separate from its own conversation ID so
 * several open tabs can resume independently without relying on `--last`. */
export function extractCodexThreadId(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const event = extractJson(line);
    if (!event || typeof event !== "object") continue;
    const record = event as { type?: unknown; thread_id?: unknown };
    if (record.type === "thread.started" && typeof record.thread_id === "string" && record.thread_id.trim()) {
      return record.thread_id;
    }
  }
  return undefined;
}

function eventText(event: Record<string, unknown>, item?: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [
    event.delta,
    event.text,
    event.message,
    item?.delta,
    item?.text,
    item?.message,
    item?.command,
    item?.aggregated_output,
    item?.summary,
    item?.content
  ];
  const findText = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return value.map(findText).filter((part): part is string => Boolean(part)).join("") || undefined;
    }
    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      if (typeof record.text === "string") return record.text;
      if (typeof record.delta === "string") return record.delta;
      return findText(record.content) ?? findText(record.summary);
    }
    return undefined;
  };
  return candidates.map(findText).find((value): value is string => Boolean(value));
}

export function parseCodexStreamLine(
  line: string,
  streamPhases: Map<string, AgentStreamPhase> = new Map()
): AgentStreamEvent | undefined {
  const parsed = extractJson(line);
  if (!parsed || typeof parsed !== "object") return undefined;
  const event = parsed as Record<string, unknown>;
  const eventType = typeof event.type === "string" ? event.type : undefined;
  if (!eventType || eventType === "thread.started" || eventType === "turn.started") return undefined;
  const usage = agentTokenUsage(event.usage);
  const item = typeof event.item === "object" && event.item !== null
    ? event.item as Record<string, unknown>
    : undefined;
  const eventItemId = typeof event.item_id === "string" ? event.item_id : undefined;
  const itemType = typeof item?.type === "string" ? item.type : undefined;
  if (itemType === "context_compaction" && typeof item?.id === "string" && item.id &&
    (eventType === "item.started" || eventType === "item.completed")) {
    return compactionEvent(item.id, eventType === "item.started" ? "in_progress" : "completed");
  }
  // Codex echoes the request as a `user_message` item in its JSONL stream.
  // That payload can contain the entire Plan prompt and current document; it
  // is input, rather than agent progress, so never surface it in Process. A
  // few CLI versions put the item kind in the envelope's `type` instead of
  // `item.type`, so cover both shapes while keeping agent messages visible.
  const isInputMessageType = (value: string | undefined): boolean => {
    const kind = value?.replace(/^item[._-]/i, "").replace(/[-_]/g, "").toLowerCase();
    return kind === "usermessage" || kind === "developermessage";
  };
  if (isInputMessageType(itemType) || isInputMessageType(eventType)) {
    // Preserve token accounting if a CLI version attaches usage metadata to
    // the echoed request envelope, while still omitting its prompt text.
    return usage ? { phase: "status", text: "", eventType, usage } : undefined;
  }
  const text = eventText(event, item);
  const eventId = typeof event.id === "string"
    ? event.id
    : typeof item?.id === "string" ? item.id : eventItemId;
  let phase: AgentStreamPhase = eventItemId ? streamPhases.get(eventItemId) ?? "message" : "status";
  if (itemType === "reasoning" || itemType === "analysis" || eventType.includes("reasoning")) phase = "reasoning";
  else if (itemType === "agent_message" || eventType.includes("message") || eventType.includes("output_text")) phase = "message";
  else if (itemType === "command_execution" || itemType === "tool_call" || eventType.includes("tool")) phase = "tool";
  if (eventId && (eventType === "item.started" || itemType)) streamPhases.set(eventId, phase);
  const command = typeof item?.command === "string" ? item.command : undefined;
  const aggregatedOutput = typeof item?.aggregated_output === "string" ? item.aggregated_output : undefined;
  const statusText = phase === "tool" ? (aggregatedOutput || command || text || "")
    : (text ?? "");
  if ((!statusText && !usage) || (phase === "message" && isStructuredAgentResult(statusText))) return undefined;
  return {
    ...(eventId ? { id: eventId } : {}),
    phase,
    text: statusText,
    ...(command ? { title: command } : {}),
    ...(eventType === "item.updated" || eventType === "item.completed" ? { replace: true } : {}),
    ...(eventType.endsWith("completed") || eventType.endsWith("done") ? { done: true } : {}),
    eventType,
    ...(usage ? { usage } : {})
  };
}

function codexFailure(output: string): string | undefined {
  let message: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    const parsed = extractJson(line);
    if (!parsed || typeof parsed !== "object") continue;
    const event = parsed as Record<string, unknown>;
    if (event.type === "turn.failed") message = codexErrorMessage(event.error, "Codex turn failed.");
    else if (event.type === "error") message = codexErrorMessage(event.error ?? event, "Codex turn failed.");
  }
  return message;
}

/** Codex names the tiers after the sandbox it puts the process in. */
export function codexSandbox(permission: AgentPermission): string {
  if (permission === "full-access") return "danger-full-access";
  return permission === "workspace-write" ? "workspace-write" : "read-only";
}

/** Codex reads the same injection through `--config` overrides. */
function codexMcpArguments(servers: readonly AgentMcpServer[]): string[] {
  return servers.flatMap(server => {
    const key = `mcp_servers.${server.name}`;
    return [
      "--config", `${key}.command=${JSON.stringify(server.command)}`,
      "--config", `${key}.args=${JSON.stringify([...server.args])}`,
      ...Object.entries(server.env).flatMap(([name, value]) => ["--config", `${key}.env.${name}=${JSON.stringify(value)}`])
    ];
  });
}

/** Arguments for Codex's structured execution mode. Workspace writes are only
 * enabled for an explicitly trusted agent(apply=true) request. */
export function codexCliArguments(
  options: { model?: string; reasoningEffort?: string },
  schemaPath: string,
  permission: AgentPermission,
  serviceTier?: string,
  extraArguments: readonly string[] = []
): string[] {
  const sandbox = codexSandbox(permission);
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--sandbox", sandbox,
    "--output-schema", schemaPath,
    ...(sandbox === "read-only" ? [] : ["--skip-git-repo-check"]),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.reasoningEffort ? ["--config", 'model_reasoning_effort="' + options.reasoningEffort + '"'] : []),
    "--config", 'model_reasoning_summary="detailed"',
    ...(serviceTier ? ["--config", 'service_tier="' + serviceTier + '"'] : []),
    ...extraArguments,
    "-"
  ];
}

/** Codex's JSON event stream is used only for Process rendering. No JSON
 * schema is passed, so the final assistant message remains ordinary text. */
export function codexConversationArguments(
  options: { model?: string; reasoningEffort?: string; permission: AgentPermission },
  serviceTier?: string,
  extraArguments: readonly string[] = [],
  session: { persist?: boolean; resumeId?: string; forkFromId?: string; mcpServers?: readonly AgentMcpServer[] } = {}
): string[] {
  const sandbox = codexSandbox(options.permission);
  return [
    "exec",
    "--json",
    ...(session.persist ? [] : ["--ephemeral"]),
    "--sandbox", sandbox,
    ...(sandbox === "read-only" ? [] : ["--skip-git-repo-check"]),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.reasoningEffort ? ["--config", 'model_reasoning_effort="' + options.reasoningEffort + '"'] : []),
    "--config", 'model_reasoning_summary="detailed"',
    ...(serviceTier ? ["--config", 'service_tier="' + serviceTier + '"'] : []),
    ...codexMcpArguments(session.mcpServers ?? []),
    ...extraArguments,
    ...(session.forkFromId ? ["fork", session.forkFromId] : session.resumeId ? ["resume", session.resumeId] : []),
    "-"
  ];
}

function tier(request: SchemaCall | AgentConversationRequest): string | undefined {
  return request.speed === "fast" ? "priority" : request.speed === "standard" ? "default" : request.serviceTier || undefined;
}

export class CodexAgentRunner extends CliAgentRunner {
  protected readonly provider = "codex";
  protected readonly conversationText = codexConversationText;

  protected repairArguments(args: readonly string[]) {
    return codexConversationArguments({ permission: "read-only" }, undefined, args);
  }

  protected readonly sessionId = extractCodexThreadId;
  protected readonly failure = codexFailure;
  private codexUsesChatGpt: boolean | undefined;
  /** App-server permits one active writer per thread. Keep turns for one Dext
   * conversation ordered even though separate UI events can arrive together. */
  private readonly codexConversationQueues = new Map<string, Promise<void>>();

  protected streamParser() {
    const phases = new Map<string, AgentStreamPhase>();
    return (line: string) => {
      const event = parseCodexStreamLine(line, phases);
      return event ? [event] : [];
    };
  }

  private async processEnvironment(
    command: string,
    request: Pick<AgentExecutionRequest | AgentConversationRequest, "profile" | "cwd" | "signal">
  ): Promise<NodeJS.ProcessEnv | undefined> {
    if (this.codexUsesChatGpt === undefined) {
      try {
        const status = await this.processRunner(command, ["login", "status"], "", request.cwd, request.signal);
        this.codexUsesChatGpt = status.code === 0 && /logged in using chatgpt/i.test(`${status.stdout}\n${status.stderr}`);
      } catch (error) {
        if (error instanceof ExecutionCancelledError) throw error;
        this.codexUsesChatGpt = false;
      }
    }
    return agentProcessEnvironment(request.profile.provider, this.codexUsesChatGpt);
  }

  async discoverModels(profile: AgentProfile, cwd: string, args: readonly string[]): Promise<AgentDiscovery> {
    const command = resolveCliCommand(profile.command ?? "", profile.provider);
    if (!command) throw new Error("Agent CLI is unavailable.");
    const signal = AbortSignal.timeout(15_000);
    const env = await this.processEnvironment(command, { profile, cwd, signal });
    signal.throwIfAborted();
    const connection = new CodexConversationConnection(() => {}, () => {});
    const close = () => connection.close();
    signal.addEventListener("abort", close, { once: true });
    try {
      await connection.start(command, codexAppServerArguments(args), cwd, env);
      return await codexDiscovery(connection, cwd);
    } finally {
      signal.removeEventListener("abort", close);
      close();
    }
  }

  protected async schemaTurn(request: SchemaCall, schema: object, permission: AgentPermission): Promise<unknown> {
    const command = cliCommand(request);
    const outputSchema = codexOutputSchema(schema);
    const input = schemaInput(request, permission);
    const serviceTier = tier(request);
    const env = await this.processEnvironment(command, request);
    const extra = request.cliArguments ?? [];
    const api = "method" in request;
    if ((api && request.skills?.length) || supportsCodexAppServer(extra)) {
      const text = await runCodexConversation({
        ...request, input, mode: "ask", permission, allowWorkspaceWrite: permission !== "read-only",
        metadata: api && request.metadata.onTurnPhase ? { onTurnPhase: request.metadata.onTurnPhase } : {}
      }, { command, env, timeoutMs: this.timeoutMs, idleTimeoutMs: this.idleTimeoutMs,
        serviceTier, outputSchema, onThread: () => {} });
      return api ? stripNullProperties(text) : text;
    }
    const directory = await mkdtemp(join(tmpdir(), "dext-agent-"));
    try {
      const schemaPath = join(directory, "output-schema.json");
      await writeFile(schemaPath, JSON.stringify(outputSchema), "utf8");
      const args = codexCliArguments(request, schemaPath, permission, serviceTier, extra);
      const output = await this.print(request, command, args, input, env);
      return api ? stripNullProperties(codexFinalMessage(output)) : codexConversationText(output);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async runConversation(request: AgentConversationRequest): Promise<string> {
    const queueKey = request.metadata.agentSessionId ?? request.metadata.conversationProviderSessionId;
    if (!queueKey) return this.runConversationNow(request);
    const previous = this.codexConversationQueues.get(queueKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.catch(() => undefined).then(() => gate);
    this.codexConversationQueues.set(queueKey, queued);
    await previous.catch(() => undefined);
    try {
      return await this.runConversationNow(request);
    } finally {
      release();
      if (this.codexConversationQueues.get(queueKey) === queued) this.codexConversationQueues.delete(queueKey);
    }
  }

  private async runConversationNow(request: AgentConversationRequest): Promise<string> {
    const command = cliCommand(request);
    const serviceTier = tier(request);
    const permission = request.allowWorkspaceWrite ? request.permission ?? "workspace-write" : "read-only";
    const { conversationKey, providerSessions, resumeId, forkFromId } = this.session(request);
    if (request.ruleText || request.metadata.conversationInstructionBaseline?.hasRules || request.outputSchema || request.metadata.requestAgentInput || request.skills?.length || request.metadata.imagePaths?.length || request.metadata.conversationForkAt) {
      return runCodexConversation(request, {
        command, env: await this.processEnvironment(command, request), resumeId, forkFromId, serviceTier,
        timeoutMs: this.timeoutMs, idleTimeoutMs: this.idleTimeoutMs,
        ...(request.outputSchema ? { outputSchema: codexOutputSchema(request.outputSchema) } : {}),
        onThread: (id, baseline) => {
          if (conversationKey) providerSessions.set(conversationKey, id);
          if (baseline) request.metadata.onAgentSessionId?.("codex", id, baseline);
          else request.metadata.onAgentSessionId?.("codex", id);
        }
      });
    }
    const delivery = conversationInstructionDelivery(request.input, request.conversationInstructions);
    const input = resumeId || forkFromId ? delivery.input : bootstrappedConversationInput(request.metadata.conversationContext, delivery.input);
    const args = codexConversationArguments({ ...request, permission }, serviceTier, request.cliArguments, {
      persist: Boolean(conversationKey), ...(resumeId ? { resumeId } : {}), ...(forkFromId ? { forkFromId } : {}),
      ...(request.mcpServers?.length ? { mcpServers: request.mcpServers } : {})
    });
    return this.printConversation(request, command, args, input, await this.processEnvironment(command, request), id => {
      if (!conversationKey) return;
      providerSessions.set(conversationKey, id);
      request.metadata.onAgentSessionId?.("codex", id);
    });
  }
}
