import { imageInput, providerAnswers } from "../../components/imageInput.js";
import { spawn } from "node:child_process";
import { cliInvocation } from "../../../../../platform/node/cliInvocation.js";
import { randomUUID } from "node:crypto";
import { stripNullProperties } from "../../../../../shared/protocol/resultBoundary.js";
import { ExecutionCancelledError } from "../../../../../shared/protocol/executionErrors.js";
import type { AgentMcpServer, AgentPermission } from "../../../contracts/agent.js";
import type { AgentStreamEvent, AgentTokenUsage, AgentInputAnswers, AgentInputQuestion } from "../../../../../shared/contracts/types.js";
import { ClaudeTodoTracker, isClaudeTodoTool } from "../../../domain/agentTodoTracking.js";
import { compactionEvent } from "../../../domain/contextCompaction.js";
import { resultToolParameters } from "../../../domain/structuredInstructions.js";
import { planTodoReports } from "../../../domain/planReporting.js";
import { elicitationFormQuestions, elicitationFormResponse } from "../../../domain/elicitationForm.js";
import { agentTimeout } from "../../../domain/agentTimeout.js";
import { trackCliToolActivity } from "../../../domain/agentToolActivity.js";
import { approveToolCall, requestToolApproval } from "../../components/toolApproval.js";
import type { AgentConversationRequest } from "../../../contracts/agentRunner.js";
import { boundedTail, extractJson, isStructuredAgentResult, record, tokenCount, agentTokenUsage } from "../cli/cliOutput.js";

export function extractClaudeResult(output: string): unknown {
  let finalResult: unknown;
  for (const line of output.split(/\r?\n/)) {
    const event = extractJson(line);
    if (!event || typeof event !== "object" || (event as { type?: unknown }).type !== "result") continue;
    const result = event as { structured_output?: unknown; result?: unknown };
    if (result.structured_output !== undefined) finalResult = result.structured_output;
    // Keep the raw final message: when it is not valid JSON the caller must
    // still receive the original text so the boundary/repair can diagnose it.
    else if (typeof result.result === "string") finalResult = result.result;
    else if (result.result !== undefined) finalResult = result.result;
  }
  if (finalResult !== undefined) return stripNullProperties(finalResult);
  const parsed = extractJson(output);
  if (parsed && typeof parsed === "object" && "result" in parsed) {
    const result = (parsed as { result?: unknown }).result;
    if (typeof result === "string") return result;
    return stripNullProperties(result);
  }
  return stripNullProperties(parsed ?? output);
}

/** Claude emits the durable session id on its JSONL envelope (usually on the
 * initial system event, and again on the final result). */
export function extractClaudeSessionId(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const event = extractJson(line);
    if (!event || typeof event !== "object") continue;
    const sessionId = (event as { session_id?: unknown }).session_id;
    if (typeof sessionId === "string" && sessionId.trim()) return sessionId;
  }
  return undefined;
}

function claudeContentText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return undefined;
  const text = value.flatMap((item) => {
    const block = record(item);
    if (!block || block.type === "thinking") return [];
    if (typeof block.text === "string") return [block.text];
    if (typeof block.content === "string") return [block.content];
    return [];
  }).join("");
  return text || undefined;
}

function claudeToolText(block: Record<string, unknown>): string {
  const input = record(block.input);
  if (!input) return typeof block.input === "string" ? block.input : "";
  if (typeof input.command === "string") return input.command;
  return Object.keys(input).length ? JSON.stringify(input) : "";
}

/** Parse the public `stream-json` events emitted by Claude Code's print mode. */
export function parseClaudeStreamLine(line: string, messageIds?: Map<string, string>): AgentStreamEvent | undefined {
  const parsed = extractJson(line);
  const event = record(parsed);
  if (!event) return undefined;
  const eventType = typeof event.type === "string" ? event.type : "";
  if (!eventType || eventType === "system") return undefined;
  const usage = agentTokenUsage(event.usage);
  if (eventType === "result") {
    return usage ? { phase: "status", text: "", eventType, done: true, usage } : undefined;
  }

  if (eventType === "stream_event") {
    const stream = record(event.event);
    const streamType = typeof stream?.type === "string" ? stream.type : "";
    // Block indexes restart for each message. Keep the provider message ID so
    // the final assistant snapshot replaces its streamed text, including when
    // a subagent's events are interleaved with the parent conversation.
    const scope = typeof event.parent_tool_use_id === "string" ? event.parent_tool_use_id : "";
    if (streamType === "message_start") {
      const message = record(stream?.message);
      if (typeof message?.id === "string") messageIds?.set(scope, message.id);
      else messageIds?.delete(scope);
      return undefined;
    }
    if (streamType === "content_block_delta") {
      const delta = record(stream?.delta);
      if (delta?.type === "thinking_delta" || typeof delta?.thinking === "string") return undefined;
      const text = typeof delta?.text === "string" ? delta.text : undefined;
      if (!text) return undefined;
      const index = typeof stream?.index === "number" ? stream.index : 0;
      return { id: messageIds?.get(scope) ?? `claude-stream-${index}`, phase: "message", text, eventType };
    }
    if (streamType === "content_block_start") {
      const block = record(stream?.content_block);
      if (block?.type !== "tool_use") return undefined;
      const id = typeof block.id === "string" ? block.id : undefined;
      const title = typeof block.name === "string" ? block.name : "Tool";
      if (isClaudeTodoTool(title)) return undefined;
      const text = claudeToolText(block) || title;
      return { ...(id ? { id } : {}), phase: "tool", title, text, eventType };
    }
    return undefined;
  }

  const message = record(event.message);
  const blocks = Array.isArray(message?.content) ? message.content : [];
  if (eventType === "assistant") {
    const tool = blocks.map(record).find((block) => block?.type === "tool_use");
    if (tool) {
      const id = typeof tool.id === "string" ? tool.id : undefined;
      const title = typeof tool.name === "string" ? tool.name : "Tool";
      const text = claudeToolText(tool) || title;
      return { ...(id ? { id } : {}), phase: "tool", title, text, eventType };
    }
    const text = claudeContentText(message?.content);
    if (!text || isStructuredAgentResult(text)) return undefined;
    const id = typeof message?.id === "string" ? message.id : undefined;
    return { ...(id ? { id } : {}), phase: "message", text, eventType, replace: true, done: true };
  }
  if (eventType === "user") {
    const result = blocks.map(record).find((block) => block?.type === "tool_result");
    if (!result) return undefined;
    const id = typeof result.tool_use_id === "string" ? result.tool_use_id : undefined;
    const text = claudeContentText(result.content) || "Completed";
    return { ...(id ? { id } : {}), phase: "tool", text, replace: true, done: true, eventType };
  }
  return undefined;
}

export class ClaudeStreamState {
  readonly todos = new ClaudeTodoTracker();
  readonly messageIds = new Map<string, string>();
  compactionId: string | undefined;
  stoppedCompactionId: string | undefined;
}

/** A Claude message can carry a task call alongside ordinary tool or text
 * blocks. Emit both the snapshot and the remaining process content. */
export function parseClaudeStreamEvents(line: string, state: ClaudeStreamState): AgentStreamEvent[] {
  const event = record(extractJson(line));
  if (!event) return [];
  const { todos, messageIds } = state;
  if (event.type === "system" && !event.parent_tool_use_id) {
    if (event.subtype === "status" && event.status === "compacting") {
      state.stoppedCompactionId = undefined;
      state.compactionId ??= randomUUID();
      return [compactionEvent(state.compactionId, "in_progress")];
    }
    if (event.subtype === "compact_boundary") {
      const id = state.compactionId ?? state.stoppedCompactionId ?? (typeof event.uuid === "string" ? event.uuid : randomUUID());
      state.compactionId = undefined;
      state.stoppedCompactionId = undefined;
      const counts = record(event.compact_metadata);
      return [compactionEvent(id, "completed", { before: counts?.pre_tokens, after: counts?.post_tokens })];
    }
    // A status reset alone does not confirm success. A boundary may still follow.
    if (event.subtype === "status" && event.status === null && state.compactionId) {
      state.stoppedCompactionId = state.compactionId;
      state.compactionId = undefined;
      return [compactionEvent(state.stoppedCompactionId, "stopped")];
    }
    return [];
  }
  const message = record(event.message);
  const content = Array.isArray(message?.content) && !event.parent_tool_use_id
    ? message.content.filter((raw) => {
      const block = record(raw);
      return !(block?.type === "tool_use" && isClaudeTodoTool(block.name))
        && !(block?.type === "tool_result" && todos.ownsCall(block.tool_use_id));
    }) : undefined;
  const todo = todos.consume(event);
  const process = content?.length === 0 ? undefined
    : parseClaudeStreamLine(content ? JSON.stringify({ ...event, message: { ...message, content } }) : line, messageIds);
  return [...(todo ? [todo] : []), ...(process ? [process] : [])];
}

export function claudeFailure(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const event = extractJson(line);
    if (!event || typeof event !== "object" || (event as { type?: unknown }).type !== "result") continue;
    const result = event as { is_error?: unknown; result?: unknown; subtype?: unknown };
    if (result.is_error === true || result.subtype === "error") {
      return typeof result.result === "string" ? result.result : "Claude Code returned an error result.";
    }
  }
  return undefined;
}

/** Claude names the tiers after what it will do without asking. `plan` refuses
 * every edit, `acceptEdits` takes file edits, and `bypassPermissions` stops
 * asking altogether. */
export function claudePermissionMode(permission: AgentPermission): string {
  if (permission === "full-access") return "bypassPermissions";
  return permission === "workspace-write" ? "acceptEdits" : "plan";
}

/** Claude accepts extra stdio servers as one JSON document; no user file is written.
 * Print mode cannot ask, so the injected servers' own tools are allowed up front:
 * otherwise every call is refused as an unapproved permission. */
function claudeMcpArguments(servers: readonly AgentMcpServer[]): string[] {
  if (!servers.length) return [];
  return [
    "--mcp-config",
    JSON.stringify({ mcpServers: Object.fromEntries(servers.map(server => [server.name, {
      type: "stdio", command: server.command, args: [...server.args], env: { ...server.env }
    }])) }),
    "--allowedTools",
    ...servers.map(server => `mcp__${server.name}`)
  ];
}

function claudeSchemaArguments(schema: object): string[] {
  // Claude Code rejects Zod's draft 2020-12 URI before contacting the model.
  const parameters = "$schema" in schema && schema.$schema === "https://json-schema.org/draft/2020-12/schema"
    ? resultToolParameters(schema) : schema;
  return ["--json-schema", JSON.stringify(parameters)];
}

/** Arguments for Claude Code's non-interactive, structured streaming mode. */
export function claudeCliArguments(
  options: { model?: string; reasoningEffort?: string; permission: AgentPermission },
  outputSchema: object,
  extraArguments: readonly string[] = []
): string[] {
  return [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...claudeSchemaArguments(outputSchema),
    "--no-session-persistence",
    "--permission-mode", claudePermissionMode(options.permission),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.reasoningEffort ? ["--effort", options.reasoningEffort] : []),
    ...extraArguments
  ];
}

/** Claude's stream mode without a Dext output contract. */
export function claudeConversationArguments(
  options: { model?: string; reasoningEffort?: string; permission: AgentPermission; resumeId?: string; forkSession?: boolean; forkAt?: string; mcpServers?: readonly AgentMcpServer[] },
  extraArguments: readonly string[] = []
): string[] {
  return [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...(options.resumeId ? ["--resume", options.resumeId] : []),
    ...(options.forkSession ? ["--fork-session", ...(options.forkAt ? ["--resume-session-at", options.forkAt] : [])] : []),
    "--permission-mode", claudePermissionMode(options.permission),
    ...claudeMcpArguments(options.mcpServers ?? []),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.reasoningEffort ? ["--effort", options.reasoningEffort] : []),
    ...extraArguments
  ];
}

/** Arguments for Claude's bidirectional control protocol. Print mode runs with
 * no host, so the CLI answers its own questions or fails. `--input-format
 * stream-json` opens the reverse channel and `--permission-prompt-tool stdio`
 * routes every tool that needs a human — `AskUserQuestion` included — to the
 * caller as a `can_use_tool` control request. */
export function claudeControlArguments(
  options: { model?: string; reasoningEffort?: string; permission: AgentPermission; outputSchema?: object; resumeId?: string; forkSession?: boolean; forkAt?: string; mcpServers?: readonly AgentMcpServer[] },
  extraArguments: readonly string[] = []
): string[] {
  return [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompt-tool", "stdio",
    ...(options.resumeId ? ["--resume", options.resumeId] : []),
    ...(options.forkSession ? ["--fork-session", ...(options.forkAt ? ["--resume-session-at", options.forkAt] : [])] : []),
    "--permission-mode", claudePermissionMode(options.permission),
    ...claudeMcpArguments(options.mcpServers ?? []),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.reasoningEffort ? ["--effort", options.reasoningEffort] : []),
    ...(options.outputSchema ? claudeSchemaArguments(options.outputSchema) : []),
    ...extraArguments
  ];
}

/** Claude accepts one appended prompt. Report a conflict when a configured
 * file or ambiguous arguments prevent a safe merge. */
export function claudeAppendArguments(extra: readonly string[], instructions: string): string[] | undefined {
  const args = [...extra];
  let appendIndex = -1;
  let appendLength = 0;
  let existing = "";
  for (const [index, value] of extra.entries()) {
    const name = value.split("=", 1)[0]!;
    if (["--", "--append-system-prompt-file", "--system-prompt-snapshot", "--resume", "-r",
      "--continue", "-c", "--fork-session", "--teleport", "--from-pr"].includes(name)) return undefined;
    if (name !== "--append-system-prompt") continue;
    if (appendIndex !== -1) return undefined;
    appendIndex = index;
    const equals = value.indexOf("=");
    appendLength = equals < 0 ? 2 : 1;
    existing = equals < 0 ? extra[index + 1] ?? "" : value.slice(equals + 1);
    if (!existing || (equals < 0 && existing.startsWith("-"))) return undefined;
  }
  if (appendIndex === -1) args.push("--append-system-prompt", instructions);
  else args.splice(appendIndex, appendLength, "--append-system-prompt", `${existing}\n\n${instructions}`);
  return args;
}

/** Claude asks by tool call rather than by question id, so Dext synthesizes
 * stable ids and keeps the question text that its answer map is keyed by. */
export function claudeAskUserQuestion(input: unknown): { questions: AgentInputQuestion[]; texts: Map<string, string> } | undefined {
  const raw = record(input)?.questions;
  if (!Array.isArray(raw) || !raw.length || raw.length > 4) return undefined;
  const questions: AgentInputQuestion[] = [];
  const texts = new Map<string, string>();
  for (const [index, value] of raw.entries()) {
    const item = record(value);
    const question = typeof item?.question === "string" ? item.question.trim() : "";
    if (!question) return undefined;
    const id = `question-${index + 1}`;
    const options = Array.isArray(item?.options) ? item.options.flatMap((option) => {
      const entry = record(option);
      const label = typeof entry?.label === "string" ? entry.label : "";
      return label ? [{ label, description: typeof entry?.description === "string" ? entry.description : "" }] : [];
    }) : [];
    texts.set(id, question);
    questions.push({ id, header: typeof item?.header === "string" ? item.header : "", question, options,
      ...(item?.multiSelect === true ? { multiSelect: true } : {}) });
  }
  return { questions, texts };
}

/** Read back as question text -> answer string; multi-select joins with commas. */
export function claudeAnswerMap(questions: readonly AgentInputQuestion[], texts: Map<string, string>, answers: AgentInputAnswers | null): Record<string, string> | undefined {
  if (!answers) return undefined;
  const result: Record<string, string> = {};
  for (const question of questions) {
    const text = texts.get(question.id);
    const values = answers[question.id]?.answers.map((value) => value.trim()).filter(Boolean) ?? [];
    if (!text || !values.length) return undefined;
    result[text] = values.join(", ");
  }
  return result;
}

/** One line describing the tool call a permission request is about. */
function claudePermissionDetail(request: Record<string, unknown>): string {
  const input = record(request.input);
  const parts: string[] = [];
  for (const value of [request.description, request.decision_reason, request.blocked_path]) {
    if (typeof value === "string" && value.trim()) parts.push(value.trim());
  }
  const command = typeof input?.command === "string" ? input.command : undefined;
  const path = typeof input?.file_path === "string" ? input.file_path : undefined;
  if (command ?? path) parts.push(command ?? path!);
  else if (input && Object.keys(input).length) parts.push(JSON.stringify(input));
  return parts.join("\n");
}

type ClaudeControlReply = { subtype: "success"; response: unknown } | { subtype: "error"; error: string };

/**
 * One Claude conversation over the bidirectional control protocol. Every
 * decision the CLI would have asked its own terminal for arrives here as a
 * `can_use_tool` control request and is answered with Dext's cards.
 */
export async function runClaudeConversation(request: AgentConversationRequest, options: {
  command: string; args: readonly string[]; env?: NodeJS.ProcessEnv | undefined;
  timeoutMs: number; idleTimeoutMs: number; onSession: (id: string) => void;
}): Promise<string> {
  const controller = new AbortController();
  const media = await imageInput(request, true);
  if (request.signal?.aborted) throw new ExecutionCancelledError();
  const timeout = agentTimeout(controller, options.timeoutMs, options.idleTimeoutMs);
  const cancel = (): void => controller.abort(new ExecutionCancelledError());
  request.signal?.addEventListener("abort", cancel, { once: true });
  const invocation = cliInvocation(options.command, options.args);
  const child = spawn(invocation.command, invocation.args, {
    cwd: request.cwd, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"], ...(options.env ? { env: options.env } : {})
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  let stdout = "";
  let stderr = "";
  let buffer = "";
  let finished = false;
  let structured: string | undefined;
  const outputCalls = new Set<string>();
  let resultSeen = false;
  let lateReported = false;
  let resultError: string | undefined;
  let abortReason: Error | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let reportedSession = "";
  const open = new Map<string, AbortController>();
  const claudeStream = new ClaudeStreamState();
  let resolveTurn!: (text: string) => void;
  let rejectTurn!: (error: Error) => void;
  const completed = new Promise<string>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
  void completed.catch(() => {});

  /** Terminate the CLI and every descendant: a Claude turn can start services. */
  const terminate = (): Promise<void> => {
    if (child.pid === undefined) return Promise.resolve();
    if (process.platform !== "win32") {
      // `detached` above makes the CLI lead its own process group, so the group
      // signal also reaches the commands it started.
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
      return Promise.resolve();
    }
    const pid = child.pid;
    return new Promise((done) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", () => { child.kill(); done(); });
      killer.once("close", () => done());
    });
  };
  const write = (value: unknown): void => {
    if (child.stdin.destroyed) return;
    child.stdin.write(`${JSON.stringify(value)}\n`);
  };
  const reply = (requestId: string, value: ClaudeControlReply): void => {
    write(value.subtype === "success"
      ? { type: "control_response", response: { subtype: "success", request_id: requestId, response: value.response } }
      : { type: "control_response", response: { subtype: "error", request_id: requestId, error: value.error } });
  };
  // A pipe write only confirms delivery to the OS. Claude echoes the original
  // UUID with --replay-user-messages when it consumes an input.
  let responseText: string | undefined;
  const claudeTotals: AgentTokenUsage = {};
  let lastContext: { tokens: number; model: string } | undefined;
  const instructions = new Map<string, { resolve(): void; reject(error: Error): void }>();
  const userFrame = (input: typeof media) => ({
    type: "user", parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "text", text: input.text }, ...input.images.map(({ data, mimeType }) =>
      ({ type: "image", source: { type: "base64", media_type: mimeType, data } }))] }
  });
  child.stdin.on("error", (error) => { if (!resultSeen) fail(error); });
  const closeInputs = (): void => {
    for (const item of instructions.values()) item.reject(new Error("Claude ended without confirming the instruction."));
    instructions.clear();
    for (const pending of open.values()) pending.abort();
    open.clear();
  };
  const fail = (error: Error): void => {
    if (finished) return;
    finished = true;
    closeInputs();
    if (settle) clearTimeout(settle);
    rejectTurn(error);
  };
  const complete = (): void => {
    if (finished) return;
    finished = true;
    closeInputs();
    if (settle) clearTimeout(settle);
    if (request.outputSchema && !structured) {
      rejectTurn(new Error("Claude did not return the required structured output."));
      return;
    }
    resolveTurn(structured ?? responseText ?? claudeConversationText(stdout));
  };

  /** Answer one control request through the same Dext surfaces the other
   * providers use; a missing surface answers fail-closed. */
  const decide = async (control: Record<string, unknown>, signal: AbortSignal): Promise<ClaudeControlReply> => {
    const toolName = typeof control.tool_name === "string" ? control.tool_name : "";
    const subtype = typeof control.subtype === "string" ? control.subtype : "";
    const ui = request.metadata.ui;
    if (toolName === "AskUserQuestion") {
      const asked = claudeAskUserQuestion(control.input);
      if (!asked || !request.metadata.requestAgentInput) return { subtype: "error", error: "Dext cannot render this question." };
      const answers = await request.metadata.requestAgentInput({ id: randomUUID(), questions: asked.questions, blocking: true }, signal);
      const mapped = claudeAnswerMap(asked.questions, asked.texts, answers && providerAnswers(request.metadata, asked.questions, answers));
      return mapped ? { subtype: "success", response: { behavior: "allow", updatedInput: { ...record(control.input), answers: mapped } } }
        : { subtype: "success", response: { behavior: "deny", message: "The user dismissed the question." } };
    }
    if (subtype === "elicitation") {
      const questions = elicitationFormQuestions(control.requested_schema);
      if (!questions || !ui) return { subtype: "success", response: { action: "decline" } };
      const answers = await request.metadata.requestAgentInput?.({ id: randomUUID(), questions, blocking: true }, signal) ?? null;
      return { subtype: "success", response: elicitationFormResponse(control.requested_schema, answers) };
    }
    // Anything else is a protocol surface Dext did not ask for; answering it as a
    // permission decision would misread the request.
    if (subtype !== "can_use_tool") return { subtype: "error", error: `Dext does not handle the '${subtype}' control request.` };
    // A plan hand-off or a user decision is never implied by tool permissions.
    const interaction = control.requires_user_interaction === true || toolName === "ExitPlanMode";
    if (!interaction) {
      const input = record(control.input);
      const shell = toolName === "Bash" || toolName === "PowerShell";
      const supported = shell ? typeof input?.command === "string" && input.command.trim().length > 0
        : request.mode !== "ask" || ["Read", "Glob", "Grep", "WebFetch", "WebSearch"].includes(toolName);
      const { command, ...options } = input ?? {};
      const allowed = supported && toolName && input && await approveToolCall(request, "Claude Code · Approve tool", {
        Tool: toolName, Command: command, Directory: request.cwd, Reason: control.decision_reason,
        "Blocked path": control.blocked_path, Input: Object.keys(options).length ? options : undefined
      }, signal);
      return allowed ? { subtype: "success", response: { behavior: "allow", updatedInput: input } }
        : { subtype: "success", response: { behavior: "deny", message: "This call was not approved." } };
    }
    if (!request.allowWorkspaceWrite) {
      return { subtype: "success", response: { behavior: "deny", message: "This turn is read-only." } };
    }
    if (!ui) return { subtype: "success", response: { behavior: "deny", message: "Dext has no surface to approve this call." } };
    const title = typeof control.display_name === "string" && control.display_name ? control.display_name : toolName || "Tool";
    const detail = claudePermissionDetail(control);
    const allowed = await requestToolApproval(ui, "dialog", "Confirm", [title, detail].filter(Boolean).join("\n\n"), signal);
    return allowed
      ? { subtype: "success", response: { behavior: "allow" } }
      : { subtype: "success", response: { behavior: "deny", message: "The user denied this call." } };
  };

  const receive = (line: string): void => {
    if (finished) {
      // Output that would have been recorded had the turn still been running.
      if (!lateReported && !abortReason && line.trim()) {
        lateReported = true;
        console.warn(`Dext: the Claude CLI produced output after its turn finished; Dext did not record it: ${line.slice(0, 200)}`);
      }
      return;
    }
    if (!line.trim()) return;
    timeout.activity();
    trackCliToolActivity("claude", line, timeout);
    const frame = record(extractJson(line));
    if (!frame) return;
    const sessionId = typeof frame.session_id === "string" ? frame.session_id : undefined;
    // Claude repeats the id on every frame; a fork is the one time it changes.
    if (sessionId && sessionId !== reportedSession) { reportedSession = sessionId; options.onSession(sessionId); }
    if (frame.type === "assistant" && !frame.parent_tool_use_id) {
      const message = record(frame.message);
      // Schema mode suppresses chat events below. Read only the main assistant's
      // complete text blocks, even when a tool call shares the same message.
      if (request.outputSchema && request.planTodo) {
        const content = message?.content;
        const text = Array.isArray(content)
          ? claudeContentText(content.filter(block => record(block)?.type === "text")) : content;
        if (typeof text === "string") {
          for (const { report } of planTodoReports(text)) request.planTodo(report);
        }
      }
      const usage = agentTokenUsage(message?.usage);
      if (usage?.inputTokens !== undefined && typeof message?.model === "string") {
        lastContext = { model: message.model, tokens: usage.inputTokens + (usage.outputTokens ?? 0) };
      }
    }
    if (frame.type === "assistant" && !frame.parent_tool_use_id && sessionId && typeof frame.uuid === "string") {
      request.metadata.onAgentTurnId?.("claude", sessionId, frame.uuid);
    }
    if (frame.type === "user" && typeof frame.uuid === "string" && instructions.has(frame.uuid)) {
      instructions.get(frame.uuid)?.resolve();
      instructions.delete(frame.uuid);
      return;
    }
    if (frame.type === "control_request") {
      const requestId = typeof frame.request_id === "string" ? frame.request_id : undefined;
      const control = record(frame.request);
      if (!requestId || !control || typeof control.subtype !== "string") return;
      const pending = new AbortController();
      open.set(requestId, pending);
      // A pending Dext card parks the turn, so idle detection pauses with it.
      const key = `claude-input:${requestId}`;
      timeout.toolStarted(key);
      void decide(control, pending.signal).then((value) => {
        if (!pending.signal.aborted) reply(requestId, value);
      }, (error: unknown) => {
        if (pending.signal.aborted) return;
        reply(requestId, { subtype: "error", error: error instanceof Error ? error.message : "Dext could not answer this request." });
      }).finally(() => {
        timeout.toolFinished(key);
        open.delete(requestId);
      });
      return;
    }
    if (frame.type === "control_cancel_request") {
      const requestId = typeof frame.request_id === "string" ? frame.request_id : "";
      open.get(requestId)?.abort();
      return;
    }
    if (frame.type === "result") {
      if (request.outputSchema && record(frame.structured_output)) structured = JSON.stringify(frame.structured_output);
      resultError = claudeFailure(line);
      if (typeof frame.result === "string") responseText = frame.result;
      // Each Claude result carries usage for one response. A late instruction
      // can produce another response in this same Dext turn.
      const usageEvent = parseClaudeStreamLine(line);
      if (usageEvent?.usage) {
        for (const key of ["inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "totalTokens"] as const) {
          const current = usageEvent.usage[key];
          if (current !== undefined) claudeTotals[key] = (claudeTotals[key] ?? 0) + current;
        }
        usageEvent.usage = { ...claudeTotals };
        if (lastContext) {
          const window = tokenCount(record(record(frame.modelUsage)?.[lastContext.model])?.contextWindow);
          usageEvent.usage.contextTokens = lastContext.tokens;
          if (window) usageEvent.usage.contextWindowTokens = window;
        }
        // Resumed sessions can include earlier spend in the SDK estimate.
        if (!options.args.includes("--resume") && typeof frame.total_cost_usd === "number" && frame.total_cost_usd >= 0) {
          usageEvent.usage.estimatedCostUsd = frame.total_cost_usd;
        }
        request.onEvent?.(usageEvent);
      }
      // Keep stdin open if this result raced an unacknowledged instruction.
      if (instructions.size && !resultError) return;
      resultSeen = true;
      // The CLI stays alive for more input, so the turn ends with stdin. A failed
      // result still ends it; the close handler reports the reason.
      child.stdin.end();
      if (!resultError) settle = setTimeout(() => { void terminate().finally(complete); }, 3000);
      return;
    }
    for (const event of parseClaudeStreamEvents(line, claudeStream)) {
      if (request.outputSchema) {
        if (event.title === "StructuredOutput") {
          if (event.id) outputCalls.add(event.id);
          continue;
        }
        if (event.phase === "message" || (event.id && outputCalls.has(event.id))) continue;
      }
      request.onEvent?.(event);
    }
  };

  child.stdout.on("data", (chunk: string) => {
    if (finished) return;
    // stdout here only feeds failure diagnostics, so it matches the truncated stderr.
    stdout = boundedTail(stdout, chunk, 16000);
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) receive(line);
  });
  child.stderr.on("data", (chunk: string) => {
    if (chunk.length) timeout.activity();
    stderr = boundedTail(stderr, chunk, 16000);
  });
  child.on("error", (error) => fail(new Error(`Unable to start '${options.command}': ${error.message}`)));
  child.on("close", (code) => {
    if (finished) return;
    // Cancellation kills the CLI, so its exit must not be reported as a crash.
    if (abortReason) { fail(abortReason); return; }
    if (buffer.trim()) receive(buffer);
    if (resultSeen && !resultError) { complete(); return; }
    const detail = resultError ?? claudeFailure(stdout) ?? [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
    fail(new Error(resultError ? `${request.profile.label}: ${detail}`
      : `${request.profile.label} exited with code ${code ?? "unknown"}${detail ? `:\n${detail}` : ""}`));
  });
  const abort = (): void => {
    abortReason = controller.signal.reason instanceof Error ? controller.signal.reason : new ExecutionCancelledError();
    void terminate().finally(() => fail(abortReason!));
  };
  controller.signal.addEventListener("abort", abort, { once: true });
  if (controller.signal.aborted) abort();

  try {
    request.metadata.onTurnPhase?.("agent");
    write(userFrame(media));
    if (!request.outputSchema) request.metadata.registerSteer?.(async (text, imagePaths = []) => {
      const input = await imageInput(request, true, false, text, imagePaths);
      if (finished || resultSeen || controller.signal.aborted || child.stdin.destroyed || !child.stdin.writable) throw new Error("This Claude turn has ended.");
      const uuid = randomUUID();
      await new Promise<void>((resolve, reject) => {
        instructions.set(uuid, { resolve, reject });
        write({ ...userFrame(input), uuid, session_id: reportedSession });
      });
    });
    return await completed;
  } finally {
    if (settle) clearTimeout(settle);
    timeout.dispose();
    request.signal?.removeEventListener("abort", cancel);
    controller.signal.removeEventListener("abort", abort);
    if (child.exitCode === null && !child.killed) void terminate();
  }
}

export function claudeConversationText(output: string): string {
  const result = extractClaudeResult(output);
  return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}
