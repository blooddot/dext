import { agentCapabilities } from "../../../domain/agentCapabilities.js";
import { spawn } from "node:child_process";
import { cliInvocation } from "../../../../../platform/node/cliInvocation.js";
import { stripNullProperties } from "../../../../../shared/protocol/resultBoundary.js";
import { ExecutionCancelledError } from "../../../../../shared/protocol/executionErrors.js";
import type { AgentPermission, AgentProfile } from "../../../contracts/agent.js";
import type { AgentStreamEvent, AgentTokenUsage } from "../../../../../shared/contracts/types.js";
import { cliCompletion } from "../../../domain/cliCompletion.js";
import { agentTimeout, DEFAULT_AGENT_TIMEOUT_MS, DEFAULT_AGENT_IDLE_TIMEOUT_MS } from "../../../domain/agentTimeout.js";
import { trackCliToolActivity } from "../../../domain/agentToolActivity.js";
import { structuredApiInput, structuredApiInstructions } from "../../../domain/structuredInstructions.js";
import type { AgentRepairRequest, AgentDiscovery, AgentExecutionRequest, AgentConversationRequest, AgentStructuredRequest, AgentAdapter } from "../../../contracts/agentRunner.js";
import { agentPayload, apiTaskInstruction, permissionForWrite } from "../../components/agentInput.js";
import { resolveCliCommand } from "../../components/cliCommand.js";
import { boundedTail, extractJson, agentTokenUsage } from "./cliOutput.js";

interface ProcessResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

type ProcessRunner = typeof runProcess;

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

export type SchemaCall = AgentStructuredRequest | AgentExecutionRequest;

export function cliCommand(request: AgentRepairRequest | SchemaCall | AgentConversationRequest): string {
  if (!request.profile.command?.trim()) throw new Error(`Agent '${request.profile.label}' has no CLI command configured.`);
  if (request.signal?.aborted) throw new ExecutionCancelledError();
  const configuredCommand = request.profile.command.trim();
  const command = resolveCliCommand(configuredCommand, request.profile.provider);
  if (!command) {
    throw new Error(`CLI '${configuredCommand}' is not installed or not available on PATH. Install ${request.profile.label}.`);
  }
  return command;
}

export function schemaInput(request: SchemaCall, permission: AgentPermission, native = false, prefix = ""): string {
  if (!("method" in request)) return request.input;
  const input = agentPayload(request);
  const progressInstruction = "While working, emit concise progress updates that summarize what you are inspecting and why, without exposing hidden chain-of-thought. The final agent message must contain only JSON matching the native structured-output schema.";
  const instruction = apiTaskInstruction(request, permission);
  const fixed = request.structuredApi ? structuredApiInstructions("provider-schema") : undefined;
  return request.structuredApi
    ? structuredApiInput(`${instruction}\n\nDext JSON payload:\n${input}`, native ? undefined : fixed)
    : `Read the Dext JSON payload from stdin. ${["agent", "template"].includes(request.method.id) ? "" : "Values tagged kind=dext-result are prior typed API results; inspect their value field. "}${instruction} ${progressInstruction}\n\n${prefix}${input}`;
}

export abstract class CliAgentRunner implements AgentAdapter {
  protected abstract conversationText(output: string): string;
  protected abstract repairArguments(args: readonly string[]): string[];
  protected abstract readonly provider: "codex" | "claude";
  abstract discoverModels(profile: AgentProfile, cwd: string, args: readonly string[]): Promise<AgentDiscovery>;
  abstract runConversation(request: AgentConversationRequest): Promise<string>;
  protected abstract schemaTurn(request: SchemaCall, schema: object, permission: AgentPermission): Promise<unknown>;
  protected abstract streamParser(): (line: string) => AgentStreamEvent[];
  protected abstract sessionId(line: string): string | undefined;
  protected abstract failure(output: string): string | undefined;

  protected readonly sessions = new Map<string, string>();
  supportsConversationSchema(provider: AgentProfile["provider"]): boolean {
    return agentCapabilities(provider).structuredOutput === "native";
  }

  /**
   * One read-only, single-turn CLI process used by the result-repair predictor.
   * It mirrors the runner's abort/timeout wiring and returns the final message
   * text plus provider-reported usage, never a parsed Dext result.
   */
  async repair(request: AgentRepairRequest): Promise<{ text: string; usage?: AgentTokenUsage }> {
    const command = cliCommand(request);
    const args = this.repairArguments(request.cliArguments ?? []);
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
      const result = await this.processRunner(
        command,
        args,
        request.prompt,
        request.cwd,
        controller.signal,
        undefined,
        undefined,
        { consume: cliCompletion(this.provider) },
        timeout.activity
      );
      if (result.code !== 0) {
        const details = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
        throw new Error(`${request.profile.label} exited with code ${result.code ?? "unknown"}${details ? `:\n${details}` : ""}`);
      }
      const text = this.conversationText(result.stdout).trim();
      if (!text) throw new Error(`${request.profile.label} returned no result text.`);
      const usage = finalTokenUsage(result.stdout);
      return usage ? { text, usage } : { text };
    } finally {
      timeout.dispose();
      request.signal?.removeEventListener("abort", cancel);
    }
  }

  constructor(
    protected timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
    protected readonly processRunner: ProcessRunner = runProcess,
    protected idleTimeoutMs = DEFAULT_AGENT_IDLE_TIMEOUT_MS
  ) {}

  /** A long agent turn is cut off by this timer, so it has to follow the
   * setting rather than be fixed when the runner was built. */
  setTimeoutMs(timeoutMs: number): void {
    this.timeoutMs = timeoutMs;
  }

  setIdleTimeoutMs(timeoutMs: number): void {
    this.idleTimeoutMs = timeoutMs;
  }

  endSession(sessionId: string): void { this.sessions.delete(sessionId); }

  protected session(request: AgentConversationRequest) {
    const conversationKey = request.metadata.agentSessionId;
    const providerSessions = this.sessions;
    const resumeId = conversationKey
      ? providerSessions.get(conversationKey) ?? request.metadata.conversationProviderSessionId
      : request.metadata.conversationProviderSessionId;
    if (conversationKey && resumeId) providerSessions.set(conversationKey, resumeId);
    const forkFromId = !resumeId ? request.metadata.conversationForkFrom : undefined;
    return { conversationKey, providerSessions, resumeId, forkFromId };
  }

  async run(request: AgentExecutionRequest): Promise<unknown> {
    const permission = permissionForWrite(request.allowWorkspaceWrite, request.permission);
    const value = await this.schemaTurn(request, request.contract.outputJsonSchema, permission);
    if (value === undefined || value === "") throw new Error(request.profile.label + " returned no structured result.");
    return value;
  }

  async runStructured(request: AgentStructuredRequest): Promise<string> {
    if (request.profile.provider !== this.provider) {
      throw new Error(request.profile.label + " does not support this adapter's native structured output.");
    }
    const text = await this.schemaTurn(request, request.outputSchema, "read-only");
    if (typeof text !== "string" || !text.trim()) throw new Error(request.profile.label + " returned no structured result.");
    return normalizeStructuredAnswer(text.trim());
  }

  protected async print(request: AgentConversationRequest | SchemaCall, command: string,
    args: string[], stdin: string, env: NodeJS.ProcessEnv | undefined, reportSession?: (id: string) => void): Promise<string> {
    const { profile, signal, onEvent, cwd } = request;
    if ("metadata" in request) request.metadata.onTurnPhase?.("agent");
    const provider = this.provider;
    const controller = new AbortController();
    const timeout = agentTimeout(controller, this.timeoutMs, this.idleTimeoutMs);
    const cancel = (): void => controller.abort(new ExecutionCancelledError());
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    let eventBuffer = "";
    const parse = this.streamParser();
    const emitLine = (line: string): void => {
      trackCliToolActivity(provider, line, timeout);
      if (reportSession) {
        const id = this.sessionId(line);
        if (id) reportSession(id);
      }
      for (const event of parse(line)) onEvent?.(event);
    };
    const onStdout = (chunk: string): void => {
      eventBuffer += chunk;
      const lines = eventBuffer.split(/\r?\n/);
      eventBuffer = lines.pop() ?? "";
      for (const line of lines) emitLine(line);
    };
    try {
      const result = await this.processRunner(command, args, stdin, cwd, controller.signal,
        onStdout, env, { consume: cliCompletion(this.provider) }, timeout.activity);
      if (eventBuffer) emitLine(eventBuffer);
      if (result.code !== 0) {
        const structuredFailure = this.failure(result.stdout);
        const details = structuredFailure ?? (reportSession ? "" : [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n"));
        throw new Error(`${profile.label} exited with code ${result.code ?? "unknown"}${details ? `:\n${details}` : ""}`);
      }
      return result.stdout;
    } finally {
      timeout.dispose();
      signal?.removeEventListener("abort", cancel);
    }
  }

  protected async printConversation(request: AgentConversationRequest, command: string, args: string[], input: string,
    env: NodeJS.ProcessEnv | undefined, reportSession: (id: string) => void): Promise<string> {
    const output = await this.print(request, command, args, input, env, reportSession);
    const text = this.conversationText(output);
    if (!text) throw new Error(request.profile.label + " returned no response.");
    return text;
  }
}
