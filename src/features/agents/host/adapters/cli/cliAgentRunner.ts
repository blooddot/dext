import { agentCapabilities } from "../../../domain/agentCapabilities.js";
import { spawn } from "node:child_process";
import { cliInvocation } from "../../../../../platform/node/cliInvocation.js";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripNullProperties } from "../../../../../shared/protocol/resultBoundary.js";
import { ExecutionCancelledError } from "../../../../../shared/protocol/executionErrors.js";
import type { AgentMcpServer, AgentPermission, AgentProfile } from "../../../contracts/agent.js";
import type { AgentStreamEvent, AgentStreamPhase, AgentTokenUsage } from "../../../../../shared/contracts/types.js";
import { compactionEvent } from "../../../domain/contextCompaction.js";
import { cliCompletion } from "../../../domain/cliCompletion.js";
import { agentTimeout, DEFAULT_AGENT_TIMEOUT_MS, DEFAULT_AGENT_IDLE_TIMEOUT_MS } from "../../../domain/agentTimeout.js";
import { trackCliToolActivity } from "../../../domain/agentToolActivity.js";
import { nativeRuleFile } from "../../components/nativeRuleFile.js";
import { prepareNativeSkills, skillInput, type NativeSkills } from "../../components/nativeSkills.js";
import { claudeDiscovery, codexDiscovery } from "./cliDiscovery.js";
import { CodexConversationConnection } from "../codex/codexConversationConnection.js";
import { codexAppServerArguments, runCodexConversation, supportsCodexAppServer } from "../codex/codexConversationRunner.js";
import { codexErrorMessage } from "../../../domain/codexError.js";
import { conversationInstructionDelivery } from "../../../domain/conversationInstructions.js";
import { structuredApiInput, structuredApiInstructions } from "../../../domain/structuredInstructions.js";
import type { AgentRepairRequest, AgentDiscovery, AgentExecutionRequest, AgentConversationRequest, AgentStructuredRequest, AgentAdapter } from "../../../contracts/agentRunner.js";
import { agentPayload, bootstrappedConversationInput } from "../../components/agentInput.js";
import { resolveCliCommand } from "../../components/cliCommand.js";
import { boundedTail, extractJson, isStructuredAgentResult, agentTokenUsage } from "./cliOutput.js";
import { extractClaudeResult, extractClaudeSessionId, ClaudeStreamState, parseClaudeStreamEvents, claudeFailure, claudeCliArguments, claudeConversationArguments, claudeControlArguments, claudeAppendArguments, runClaudeConversation, claudeConversationText } from "../claude/claudeConversationRunner.js";

interface ProcessResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

type ProcessRunner = typeof runProcess;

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

function extractAgentValue(output: string, provider: AgentProfile["provider"]): unknown {
  if (provider === "codex") {
    let finalText = "";
    for (const line of output.split(/\r?\n/)) {
      const event = extractJson(line);
      if (!event || typeof event !== "object") continue;
      const item = (event as { item?: { type?: string; text?: string } }).item;
      if (item?.type === "agent_message" && typeof item.text === "string") finalText = item.text;
    }
    // The runtime's result boundary owns tolerant extraction, so hand it the
    // final message text instead of partially parsing here.
    return stripNullProperties(finalText);
  }
  return extractClaudeResult(output);
}

/** Extracts a normal assistant reply without attempting to parse it as a
 * Dext result. A conversation is allowed to contain arbitrary text or JSON. */
export function extractConversationText(output: string, provider: AgentProfile["provider"]): string {
  if (provider === "codex") {
    let finalText = "";
    for (const line of output.split(/\r?\n/)) {
      const event = extractJson(line);
      if (!event || typeof event !== "object") continue;
      const item = (event as { item?: { type?: string; text?: string } }).item;
      if (item?.type === "agent_message" && typeof item.text === "string") finalText = item.text;
    }
    return finalText || output.trim();
  }
  return claudeConversationText(output);
}

/**
 * Restores the intended "absent" meaning in a native structured answer.
 *
 * Codex strict structured output requires every object property to be required,
 * so the schema Dext sends marks the optional ones nullable and the model answers
 * `null` where it means "omitted". Dext's contracts declare those fields as
 * merely optional, which rejects null, so drop null properties before the caller
 * validates. No Dext contract has a nullable field, so this can only
 * turn an invalid answer into a valid one. Text that is not JSON is returned
 * unchanged, so a caller still sees what the model actually produced.
 */
function normalizeStructuredAnswer(text: string): string {
  try {
    return JSON.stringify(stripNullProperties(JSON.parse(text)));
  } catch {
    return text;
  }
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

/** Resolve the provider tier for a typed Agent call. The apply flag is the
 * hard write gate; a full-access tier is honored only when that gate is open. */
export function permissionForWrite(
  allowWorkspaceWrite: boolean | undefined,
  requestedPermission?: AgentPermission
): AgentPermission {
  if (allowWorkspaceWrite !== true) return "read-only";
  return requestedPermission === "full-access" ? "full-access" : "workspace-write";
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

export function runProcess(
  command: string,
  args: readonly string[],
  input: string,
  cwd: string,
  signal?: AbortSignal,
  onStdout?: (chunk: string) => void,
  env?: NodeJS.ProcessEnv,
  completion?: { consume: (chunk: string) => number | undefined; graceMs?: number },
  onActivity?: () => void
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const invocation = cliInvocation(command, args);
    const child = spawn(invocation.command, invocation.args, {
      cwd, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, detached: process.platform !== "win32", ...(env ? { env } : {})
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let aborting = false;
    let completionCode: number | undefined;
    let completionTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      if (completionTimer) clearTimeout(completionTimer);
      signal?.removeEventListener("abort", abort);
      callback();
    };
    const finishCompleted = (): void => {
      if (settled || aborting || completionCode === undefined) return;
      const code = completionCode;
      // The provider has ended the turn and emitted its final answer. Allow
      // normal shutdown first, then release the completed CLI and its pipes.
      // Do not kill descendants: a task may intentionally start a service.
      finish(() => resolve({ stdout, stderr, code }));
      child.kill("SIGKILL");
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const abort = (): void => {
      if (aborting || settled) return;
      if (completionCode !== undefined) { finishCompleted(); return; }
      aborting = true;
      const terminate = (): Promise<void> => {
        if (child.pid === undefined) return Promise.resolve();
        if (process.platform !== "win32") {
          // `detached` above makes the CLI lead its own process group, so this
          // also stops the services it started.
          try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
          return Promise.resolve();
        }
        const pid = child.pid;
        return new Promise((done) => {
          const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
            windowsHide: true,
            stdio: "ignore"
          });
          killer.once("error", () => {
            child.kill();
            done();
          });
          killer.once("close", () => done());
        });
      };
      const signalReason: unknown = signal?.reason;
      const reason = signalReason instanceof Error && signalReason.name !== "AbortError"
        ? signalReason
        : new ExecutionCancelledError();
      void terminate().finally(() => finish(() => reject(reason)));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled || aborting) return;
      if (chunk.length) onActivity?.();
      stdout = boundedTail(stdout, chunk);
      onStdout?.(chunk);
      if (completionCode === undefined) {
        completionCode = completion?.consume(chunk);
        if (completionCode !== undefined) completionTimer = setTimeout(finishCompleted, completion?.graceMs ?? 1000);
      }
    });
    child.stderr.on("data", (chunk: string) => {
      if (settled || aborting) return;
      if (chunk.length) onActivity?.();
      stderr = boundedTail(stderr, chunk);
    });
    child.on("error", (error) => {
      if (!aborting) finish(() => reject(new Error(`Unable to start '${command}': ${error.message}`)));
    });
    child.on("close", (code) => {
      if (!aborting) finish(() => resolve({ stdout, stderr, code }));
    });
    child.stdin.end(input);
  });
}

function finalTokenUsage(output: string): AgentTokenUsage | undefined {
  let usage: AgentTokenUsage | undefined;
  for (const line of output.split(/\r?\n/)) {
    const event = extractJson(line);
    if (typeof event !== "object" || event === null) continue;
    const candidate = agentTokenUsage((event as { usage?: unknown }).usage);
    if (candidate) usage = candidate;
  }
  return usage;
}

/**
 * One read-only, single-turn CLI process used by the result-repair predictor.
 * It mirrors the runner's abort/timeout wiring and returns the final message
 * text plus provider-reported usage, never a parsed Dext result.
 */
export async function runSingleTurnCli(request: AgentRepairRequest): Promise<{ text: string; usage?: AgentTokenUsage }> {
  const provider = request.profile.provider;
  if (provider !== "codex" && provider !== "claude") {
    throw new Error(`Single-turn CLI calls are not available for '${request.profile.label}'.`);
  }
  if (!request.profile.command?.trim()) {
    throw new Error(`Agent '${request.profile.label}' has no CLI command configured.`);
  }
  const configuredCommand = request.profile.command.trim();
  const command = resolveCliCommand(configuredCommand, provider);
  if (!command) {
    throw new Error(`CLI '${configuredCommand}' is not installed or not available on PATH. Install ${request.profile.label}.`);
  }
  const extraArguments = request.cliArguments ?? [];
  const args = provider === "codex"
    ? codexConversationArguments({ permission: "read-only" }, undefined, extraArguments)
    : claudeConversationArguments({ permission: "read-only" }, extraArguments);
  const controller = new AbortController();
  const timeout = agentTimeout(
    controller,
    request.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS,
    request.idleTimeoutMs ?? DEFAULT_AGENT_IDLE_TIMEOUT_MS
  );
  const cancel = (): void => controller.abort(new ExecutionCancelledError());
  request.signal?.addEventListener("abort", cancel, { once: true });
  if (request.signal?.aborted) cancel();
  try {
    const result = await runProcess(
      command,
      args,
      request.prompt,
      request.cwd,
      controller.signal,
      undefined,
      undefined,
      { consume: cliCompletion(provider) },
      timeout.activity
    );
    if (result.code !== 0) {
      const details = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
      throw new Error(`${request.profile.label} exited with code ${result.code ?? "unknown"}${details ? `:\n${details}` : ""}`);
    }
    const text = extractConversationText(result.stdout, provider).trim();
    if (!text) throw new Error(`${request.profile.label} returned no result text.`);
    const usage = finalTokenUsage(result.stdout);
    return usage ? { text, usage } : { text };
  } finally {
    timeout.dispose();
    request.signal?.removeEventListener("abort", cancel);
  }
}

export class CliAgentRunner implements AgentAdapter {
  supportsConversationSchema(provider: AgentProfile["provider"]): boolean {
    return agentCapabilities(provider).structuredOutput === "native";
  }

  readonly repair = runSingleTurnCli;
  private codexUsesChatGpt: boolean | undefined;
  /** Dext owns the stable UI conversation key; Codex owns the resumable thread
   * UUID. This map joins them while the extension host is alive. */
  private readonly codexConversationSessions = new Map<string, string>();
  /** App-server permits one active writer per thread. Keep turns for one Dext
   * conversation ordered even though separate UI events can arrive together. */
  private readonly codexConversationQueues = new Map<string, Promise<void>>();
  /** Claude's session UUID is likewise kept separate from Dext's conversation
   * id so a provider-native fork can target the source session. */
  private readonly claudeConversationSessions = new Map<string, string>();
  private readonly claudeCapabilities = new Map<string, { identity: string; supportsAppend: boolean }>();

  constructor(
    private timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
    private readonly processRunner: ProcessRunner = runProcess,
    private idleTimeoutMs = DEFAULT_AGENT_IDLE_TIMEOUT_MS
  ) {}

  /** A long agent turn is cut off by this timer, so it has to follow the
   * setting rather than be fixed when the runner was built. */
  setTimeoutMs(timeoutMs: number): void {
    this.timeoutMs = timeoutMs;
  }

  setIdleTimeoutMs(timeoutMs: number): void {
    this.idleTimeoutMs = timeoutMs;
  }

  endSession(sessionId: string): void {
    this.codexConversationSessions.delete(sessionId);
    this.claudeConversationSessions.delete(sessionId);
  }

  private async processEnvironment(
    command: string,
    request: Pick<AgentExecutionRequest | AgentConversationRequest, "profile" | "cwd" | "signal">
  ): Promise<NodeJS.ProcessEnv | undefined> {
    if (request.profile.provider === "claude") return { ...process.env, CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" };
    if (request.profile.provider !== "codex") return undefined;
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
    if (profile.provider === "codex") {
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
    if (profile.provider !== "claude") throw new Error("Unsupported CLI discovery.");
    const input = ["initialize", "get_settings"].map((subtype) =>
      JSON.stringify({ type: "control_request", request_id: subtype, request: { subtype } })).join("\n") + "\n";
    // Carry only settings flags into a metadata-only handshake. Positional
    // arguments would make discovery submit an unsolicited prompt.
    const settings: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      if (/^--(?:settings|setting-sources)=/.test(arg)) settings.push(arg);
      else if ((arg === "--settings" || arg === "--setting-sources") && args[index + 1]) settings.push(arg, args[++index]!);
    }
    const result = await this.processRunner(command, ["-p", "--input-format", "stream-json", "--output-format",
      "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", ...settings], input, cwd, signal, undefined, env);
    if (result.code !== 0) throw new Error("Claude model discovery failed.");
    return claudeDiscovery(result.stdout);
  }

  private async claudeSupportsNativeInstructions(command: string, cwd: string, signal?: AbortSignal): Promise<boolean> {
    if (/\.(cmd|bat)$/i.test(command)) return false;
    try {
      const info = await stat(command);
      const identity = `${info.size}:${info.mtimeMs}`;
      const cached = this.claudeCapabilities.get(command);
      if (cached?.identity === identity) return cached.supportsAppend;
      const timeout = AbortSignal.timeout(10_000);
      const result = await this.processRunner(command, ["--help"], "", cwd, signal ? AbortSignal.any([signal, timeout]) : timeout);
      const supportsAppend = result.code === 0 && /^\s*--append-system-prompt\s/m.test(result.stdout);
      this.claudeCapabilities.set(command, { identity, supportsAppend });
      return supportsAppend;
    } catch {
      if (signal?.aborted) throw new ExecutionCancelledError();
      return false;
    }
  }

  async run(request: AgentExecutionRequest): Promise<unknown> {
    if (request.profile.provider !== "codex" && request.profile.provider !== "claude") {
      throw new Error("This provider requires its own Agent runner.");
    }
    if (!request.profile.command) throw new Error(`Agent '${request.profile.label}' has no CLI command configured.`);
    if (request.signal?.aborted) throw new ExecutionCancelledError();
    const configuredCommand = request.profile.command.trim();
    const command = resolveCliCommand(configuredCommand, request.profile.provider);
    if (!command) {
      throw new Error(`CLI '${configuredCommand}' is not installed or not available on PATH. Install ${request.profile.label}.`);
    }
    const outputSchema = request.profile.provider === "codex"
      ? codexOutputSchema(request.contract.outputJsonSchema)
      : request.contract.outputJsonSchema;
    const input = agentPayload(request);
    const progressInstruction = "While working, emit concise progress updates that summarize what you are inspecting and why, without exposing hidden chain-of-thought. The final agent message must contain only JSON matching the native structured-output schema.";
    const includePatch = request.includePatch !== false;
    const permission = permissionForWrite(request.allowWorkspaceWrite, request.permission);
    const writeInstruction = permission === "workspace-write"
      ? "You may modify files only inside the current trusted workspace. Do not install packages."
      : "Do not install packages.";
    const instruction = request.method.id === "agent" && permission !== "read-only"
        ? `${writeInstruction} Return an AgentResult${includePatch ? ", including an auditable patch whenever changes can be represented" : " without a patch; report conclusions in text only"}.`
        : request.method.id === "agent"
          ? `This is preview-only: do not modify workspace files, install packages, or run state-changing commands. Return an AgentResult${includePatch ? ". When the task requests a change, include a complete applicable patch with exact before and after content." : " without a patch; report conclusions in text only."}`
          : request.method.id === "template"
            ? "Do not modify workspace files, install packages, or run state-changing commands. Answer with the template's fields and nothing else: every field's value carries only that field's content, so never repeat the template's headings or section structure, which Dext renders from the template itself. A field declared as a line list takes one item per line and no list markers. Fields with fixed allowed values must use one of them verbatim."
            : permission !== "read-only"
              ? `Execute the requested API. ${writeInstruction}`
              : "Execute the requested API without modifying workspace files, installing packages, or running state-changing commands.";
    const serviceTier = request.speed === "fast" ? "priority" : request.speed === "standard" ? "default" : request.serviceTier || undefined;
    const processEnv = await this.processEnvironment(command, request);
    const extraArguments = request.cliArguments ?? [];
    let directory: string | undefined;
    let skills: NativeSkills | undefined;
    try {
      if (request.profile.provider === "claude" && request.skills?.length) {
        request.metadata.onTurnPhase?.("skills");
        skills = await prepareNativeSkills("claude", request.skills);
        request.metadata.onTurnPhase?.("startup");
      }
      const fixed = request.structuredApi ? structuredApiInstructions("provider-schema") : undefined;
      const appended = fixed && request.profile.provider === "claude" &&
        !extraArguments.some((arg) => /^--(?:json-schema|output-format|input-format|session-id)(?:=|$)/.test(arg))
        ? claudeAppendArguments(extraArguments, fixed) : undefined;
      const native = appended && await this.claudeSupportsNativeInstructions(command, request.cwd, request.signal);
      const stdin = request.structuredApi
        ? structuredApiInput(`${instruction}\n\nDext JSON payload:\n${input}`, native ? undefined : fixed)
        : `Read the Dext JSON payload from stdin. ${["agent", "template"].includes(request.method.id) ? "" : "Values tagged kind=dext-result are prior typed API results; inspect their value field. "}${instruction} ${progressInstruction}\n\n${request.profile.provider === "codex" ? "" : "Dext JSON payload:\n"}${input}`;
      if (request.profile.provider === "codex" && (request.skills?.length || supportsCodexAppServer(extraArguments))) {
        const text = await runCodexConversation({
          ...request, input: stdin, mode: "ask",
          // Code calls are stateless. Forward timing without linking the conversation session.
          metadata: request.metadata.onTurnPhase ? { onTurnPhase: request.metadata.onTurnPhase } : {},
          permission, allowWorkspaceWrite: Boolean(request.allowWorkspaceWrite)
        }, { command, env: processEnv, timeoutMs: this.timeoutMs, idleTimeoutMs: this.idleTimeoutMs,
          serviceTier, outputSchema, onThread: () => {} });
        return stripNullProperties(text);
      }
      let args: string[];
      if (request.profile.provider === "codex") {
        directory = await mkdtemp(join(tmpdir(), "dext-agent-"));
        const schemaPath = join(directory, "output-schema.json");
        await writeFile(schemaPath, JSON.stringify(outputSchema), "utf8");
        args = codexCliArguments(request, schemaPath, permission, serviceTier, extraArguments);
      } else {
        args = claudeCliArguments({ ...request, permission }, outputSchema, native ? appended : extraArguments);
        if (skills?.plugin) args.push("--plugin-dir", skills.plugin);
      }
      request.metadata.onTurnPhase?.("agent");
      const result = await this.runStreamingCli({
        provider: request.profile.provider,
        label: request.profile.label,
        command,
        args,
        stdin: skillInput(skills, stdin),
        cwd: request.cwd,
        ...(processEnv ? { env: processEnv } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.onEvent ? { onEvent: request.onEvent } : {})
      });
      const value = extractAgentValue(result.stdout, request.profile.provider);
      if (value === undefined || value === "") throw new Error(`${request.profile.label} returned no structured result.`);
      return value;
    } finally {
      await skills?.dispose();
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * Shared provider-stream plumbing for one CLI turn: abort and idle/timeout
   * wiring, the JSONL line dispatch that turns raw provider output into Dext
   * stream events, and the provider-specific process failure text. Both the
   * typed execution path above and the schema-carrying path below use it so
   * their timeout, cancellation and progress behavior cannot drift apart.
   */
  private async runStreamingCli(options: {
    provider: "codex" | "claude";
    label: string;
    command: string;
    args: readonly string[];
    stdin: string;
    cwd: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    onEvent?: (event: AgentStreamEvent) => void;
  }): Promise<ProcessResult> {
    const { provider } = options;
    const controller = new AbortController();
    const timeout = agentTimeout(controller, this.timeoutMs, this.idleTimeoutMs);
    const cancel = (): void => controller.abort(new ExecutionCancelledError());
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) cancel();
    let eventBuffer = "";
    const streamPhases = new Map<string, AgentStreamPhase>();
    const claudeStream = new ClaudeStreamState();
    const emitLine = (line: string): void => {
      trackCliToolActivity(provider, line, timeout);
      if (provider === "codex") {
        const event = parseCodexStreamLine(line, streamPhases);
        if (event) options.onEvent?.(event);
        return;
      }
      for (const event of parseClaudeStreamEvents(line, claudeStream)) options.onEvent?.(event);
    };
    const onStdout = (chunk: string): void => {
      eventBuffer += chunk;
      const lines = eventBuffer.split(/\r?\n/);
      eventBuffer = lines.pop() ?? "";
      for (const line of lines) emitLine(line);
    };
    try {
      const result = await this.processRunner(options.command, [...options.args], options.stdin, options.cwd, controller.signal,
        onStdout, options.env, { consume: cliCompletion(provider) }, timeout.activity);
      if (eventBuffer) emitLine(eventBuffer);
      if (result.code !== 0) {
        const structuredFailure = provider === "codex"
          ? codexFailure(result.stdout)
          : provider === "claude" ? claudeFailure(result.stdout) : undefined;
        const details = structuredFailure ?? [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
        throw new Error(`${options.label} exited with code ${result.code ?? "unknown"}${details ? `:\n${details}` : ""}`);
      }
      return result;
    } finally {
      timeout.dispose();
      options.signal?.removeEventListener("abort", cancel);
    }
  }

  /**
   * One read-only turn constrained by the provider's own structured-output
   * channel. The schema is written for Codex and inlined for Claude, exactly as
   * a typed Dext call is, but the answer comes back as text so the caller keeps
   * its own contract, repair loop and evidence checks.
   */
  async runStructured(request: AgentStructuredRequest): Promise<string> {
    const provider = request.profile.provider;
    if (provider !== "codex" && provider !== "claude") {
      throw new Error(`Agent '${request.profile.label}' does not support the provider's native structured output.`);
    }
    if (!request.profile.command?.trim()) throw new Error(`Agent '${request.profile.label}' has no CLI command configured.`);
    if (request.signal?.aborted) throw new ExecutionCancelledError();
    const configuredCommand = request.profile.command.trim();
    const command = resolveCliCommand(configuredCommand, provider);
    if (!command) {
      throw new Error(`CLI '${configuredCommand}' is not installed or not available on PATH. Install ${request.profile.label}.`);
    }
    const serviceTier = request.speed === "fast" ? "priority" : request.speed === "standard" ? "default" : request.serviceTier || undefined;
    const extraArguments = request.cliArguments ?? [];
    // Codex strict structured output requires every object property to be
    // required, so the two providers do not receive the same document.
    const outputSchema = provider === "codex" ? codexOutputSchema(request.outputSchema) : request.outputSchema;
    const processEnv = await this.processEnvironment(command, request);
    if (provider === "codex" && supportsCodexAppServer(extraArguments)) {
      const result = await runCodexConversation({ ...request, metadata: {}, mode: "ask", allowWorkspaceWrite: false },
        { command, env: processEnv, timeoutMs: this.timeoutMs, idleTimeoutMs: this.idleTimeoutMs,
          serviceTier, outputSchema, onThread: () => {} });
      return normalizeStructuredAnswer(result);
    }
    const directory = provider === "codex" ? await mkdtemp(join(tmpdir(), "dext-structured-")) : undefined;
    const schemaPath = directory ? join(directory, "output-schema.json") : "";
    const cliOptions = {
      ...(request.model ? { model: request.model } : {}),
      ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {})
    };
    const args = provider === "codex"
      ? codexCliArguments(cliOptions, schemaPath, "read-only", serviceTier, extraArguments)
      : claudeCliArguments({ ...cliOptions, permission: "read-only" }, outputSchema, extraArguments);
    try {
      if (directory) await writeFile(schemaPath, JSON.stringify(outputSchema), "utf8");
      const result = await this.runStreamingCli({
        provider,
        label: request.profile.label,
        command,
        args,
        stdin: request.input,
        cwd: request.cwd,
        ...(processEnv ? { env: processEnv } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.onEvent ? { onEvent: request.onEvent } : {})
      });
      const text = extractConversationText(result.stdout, provider).trim();
      if (!text) throw new Error(`${request.profile.label} returned no structured result.`);
      return normalizeStructuredAnswer(text);
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  async runConversation(request: AgentConversationRequest): Promise<string> {
    if (request.profile.provider === "claude" && (request.skills?.length || request.ruleText)) {
      let skills: NativeSkills | undefined;
      let file: Awaited<ReturnType<typeof nativeRuleFile>> | undefined;
      try {
        if (request.skills?.length) {
          request.metadata.onTurnPhase?.("skills");
          skills = await prepareNativeSkills("claude", request.skills);
          request.metadata.onTurnPhase?.("startup");
        }
        if (!request.ruleText) return await this.runConversationNow(request, skills);
        // Some Claude versions reject using both append flags. Preserve any
        // configured appendix and the language in the same native prompt file.
        const delivery = conversationInstructionDelivery(request.input, request.conversationInstructions, "install");
        const text = [request.ruleText, delivery.nativeInstructions].filter(Boolean).join("\n\n");
        const args = claudeAppendArguments(request.cliArguments ?? [], text);
        if (!args) throw new Error("Claude cannot combine conversation rules with the configured system prompt arguments.");
        const index = args.indexOf("--append-system-prompt");
        file = await nativeRuleFile(args[index + 1]!);
        args.splice(index, 2, "--append-system-prompt-file", file.path);
        return await this.runConversationNow({ ...request, cliArguments: args }, skills);
      } finally {
        await Promise.all([file?.dispose(), skills?.dispose()]);
      }
    }
    if (request.profile.provider !== "codex") return this.runConversationNow(request);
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

  private async runConversationNow(request: AgentConversationRequest, skills?: NativeSkills): Promise<string> {
    if (request.profile.provider !== "codex" && request.profile.provider !== "claude") {
      throw new Error("This provider requires its own Agent runner.");
    }
    if (!request.profile.command) throw new Error(`Agent '${request.profile.label}' has no CLI command configured.`);
    if (request.signal?.aborted) throw new ExecutionCancelledError();
    const command = resolveCliCommand(request.profile.command.trim(), request.profile.provider);
    if (!command) {
      throw new Error(`CLI '${request.profile.command.trim()}' is not installed or not available on PATH. Install ${request.profile.label}.`);
    }
    const serviceTier = request.speed === "fast" ? "priority" : request.speed === "standard" ? "default" : request.serviceTier || undefined;
    // A tier that would write is only honoured when the caller also opened the
    // write gate, so a read-only mode can never be talked into full access.
    const permission = request.allowWorkspaceWrite
      ? request.permission ?? "workspace-write"
      : "read-only";
    const extraArguments = request.cliArguments ?? [];
    const conversationKey = request.metadata.agentSessionId;
    const providerSessions = request.profile.provider === "codex"
      ? this.codexConversationSessions
      : this.claudeConversationSessions;
    const resumeId = conversationKey
      ? providerSessions.get(conversationKey) ?? request.metadata.conversationProviderSessionId
      : request.metadata.conversationProviderSessionId;
    if (conversationKey && resumeId) providerSessions.set(conversationKey, resumeId);
    const forkFromId = !resumeId ? request.metadata.conversationForkFrom : undefined;
    if (request.profile.provider === "codex" && (request.ruleText || request.metadata.conversationInstructionBaseline?.hasRules || request.outputSchema || request.metadata.requestAgentInput || request.skills?.length || request.metadata.imagePaths?.length || request.metadata.conversationForkAt)) {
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
    const sourceId = resumeId ?? forkFromId;
    // Claude rebuilds the print-mode system prompt on every launch, including resume and fork.
    const proposed = conversationInstructionDelivery(request.input, request.conversationInstructions, "install");
    const appended = request.profile.provider === "claude" && !request.ruleText && proposed.nativeInstructions
      ? claudeAppendArguments(extraArguments, proposed.nativeInstructions)
      : undefined;
    const native = appended && await this.claudeSupportsNativeInstructions(command, request.cwd, request.signal);
    const delivery = request.ruleText || native ? proposed : conversationInstructionDelivery(request.input, request.conversationInstructions);
    const cliArguments = skills?.plugin ? [...(native ? appended : extraArguments), "--plugin-dir", skills.plugin]
      : native ? appended : extraArguments;
    const reportSession = (id: string): void => {
      if (conversationKey) providerSessions.set(conversationKey, id);
      if (delivery.baseline) request.metadata.onAgentSessionId?.(request.profile.provider, id, delivery.baseline);
      else request.metadata.onAgentSessionId?.(request.profile.provider, id);
    };
    const input = skillInput(skills, sourceId ? delivery.input : bootstrappedConversationInput(request.metadata.conversationContext, delivery.input));
    const claudeOptions = {
      ...request, permission, ...(sourceId ? { resumeId: sourceId } : {}),
      forkSession: Boolean(forkFromId), ...(forkFromId && request.metadata.conversationForkAt ? { forkAt: request.metadata.conversationForkAt } : {})
    };
    // The control protocol needs a Dext surface to answer with; without one the
    // CLI keeps its own print-mode behaviour rather than being denied everything.
    if (request.profile.provider === "claude" && ((request.metadata.requestAgentInput && request.metadata.ui) || request.metadata.imagePaths?.length || request.outputSchema)) {
      return runClaudeConversation({ ...request, input }, {
        command,
        args: claudeControlArguments(claudeOptions, request.outputSchema ? [...cliArguments, "--json-schema", JSON.stringify(request.outputSchema)]
          : request.metadata.registerSteer ? [...cliArguments, "--replay-user-messages"] : cliArguments),
        env: await this.processEnvironment(command, request),
        timeoutMs: this.timeoutMs, idleTimeoutMs: this.idleTimeoutMs,
        onSession: reportSession
      });
    }
    const args = request.profile.provider === "codex"
      ? codexConversationArguments(
          { ...request, permission },
          serviceTier,
          extraArguments,
          { persist: Boolean(conversationKey), ...(resumeId ? { resumeId } : {}), ...(forkFromId ? { forkFromId } : {}), ...(request.mcpServers?.length ? { mcpServers: request.mcpServers } : {}) }
        )
      : claudeConversationArguments(claudeOptions, cliArguments);
    const processEnv = await this.processEnvironment(command, request);
    request.metadata.onTurnPhase?.("agent");
    const controller = new AbortController();
    const timeout = agentTimeout(controller, this.timeoutMs, this.idleTimeoutMs);
    const cancel = (): void => controller.abort(new ExecutionCancelledError());
    request.signal?.addEventListener("abort", cancel, { once: true });
    if (request.signal?.aborted) cancel();
    let eventBuffer = "";
    const streamPhases = new Map<string, AgentStreamPhase>();
    const claudeStream = new ClaudeStreamState();
    const onStdout = (chunk: string): void => {
      eventBuffer += chunk;
      const lines = eventBuffer.split(/\r?\n/);
      eventBuffer = lines.pop() ?? "";
      for (const line of lines) {
        trackCliToolActivity(request.profile.provider, line, timeout);
        const providerSessionId = request.profile.provider === "codex"
          ? extractCodexThreadId(line)
          : extractClaudeSessionId(line);
        if (conversationKey && providerSessionId) reportSession(providerSessionId);
        if (request.profile.provider === "codex") {
          const event = parseCodexStreamLine(line, streamPhases);
          if (event) request.onEvent?.(event);
        } else {
          for (const event of parseClaudeStreamEvents(line, claudeStream)) request.onEvent?.(event);
        }
      }
    };
    try {
      const result = await this.processRunner(command, args, input, request.cwd, controller.signal, onStdout, processEnv,
        { consume: cliCompletion(request.profile.provider) }, timeout.activity);
      if (eventBuffer) {
        trackCliToolActivity(request.profile.provider, eventBuffer, timeout);
        const providerSessionId = request.profile.provider === "codex"
          ? extractCodexThreadId(eventBuffer)
          : extractClaudeSessionId(eventBuffer);
        if (conversationKey && providerSessionId) reportSession(providerSessionId);
        if (request.profile.provider === "codex") {
          const event = parseCodexStreamLine(eventBuffer, streamPhases);
          if (event) request.onEvent?.(event);
        } else {
          for (const event of parseClaudeStreamEvents(eventBuffer, claudeStream)) request.onEvent?.(event);
        }
      }
      if (result.code !== 0) {
        const details = request.profile.provider === "codex"
          ? codexFailure(result.stdout)
          : claudeFailure(result.stdout);
        throw new Error(`${request.profile.label} exited with code ${result.code ?? "unknown"}${details ? `:\n${details}` : ""}`);
      }
      const text = extractConversationText(result.stdout, request.profile.provider);
      if (!text) throw new Error(`${request.profile.label} returned no response.`);
      return text;
    } finally {
      timeout.dispose();
      request.signal?.removeEventListener("abort", cancel);
    }
  }
}
