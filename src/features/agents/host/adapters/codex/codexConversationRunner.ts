import { imageInput, providerAnswers } from "../../components/imageInput.js";
import { dirname } from "node:path";
import { localPathKey, lookupLocalPath } from "../../../../../platform/node/localPath.js";
import { prepareNativeSkills, type NativeSkills } from "../../components/nativeSkills.js";
import { randomUUID } from "node:crypto";
import type { AgentConversationRequest } from "../../../contracts/agentRunner.js";
import type { AgentMcpServer } from "../../../contracts/agent.js";
import type { AgentInputAnswers, AgentInputRequest } from "../../../../../shared/contracts/types.js";
import { agentTimeout } from "../../../domain/agentTimeout.js";
import { ExecutionCancelledError } from "../../../../../shared/protocol/executionErrors.js";
import { CodexConversationConnection, type CodexRpcMessage } from "./codexConversationConnection.js";
import { approveToolCall, toolApproval } from "../../components/toolApproval.js";
import { CodexTurnUsage, codexConversationEvent, codexInputQuestions, object } from "../../../domain/codexConversationEvents.js";
import { codexErrorMessage } from "../../../domain/codexError.js";
import { outputLanguageInstruction } from "../../../domain/outputLanguage.js";
import { conversationBaseline, conversationInstructionDelivery } from "../../../domain/conversationInstructions.js";
import type { NativeConversationBaseline } from "../../../../../shared/contracts/conversationInstructions.js";
const stringValue = (value: unknown): string => typeof value === "string" ? value : "";

export function supportsCodexAppServer(extra: readonly string[]): boolean {
  try { codexAppServerArguments(extra); return true; } catch { return false; }
}

export function codexAppServerArguments(extra: readonly string[], mcpServers: readonly AgentMcpServer[] = []): string[] {
  const args = ["app-server"];
  for (const server of mcpServers) {
    const key = `mcp_servers.${server.name}`;
    args.push("--config", `${key}.command=${JSON.stringify(server.command)}`,
      "--config", `${key}.args=${JSON.stringify([...server.args])}`);
    for (const [name, value] of Object.entries(server.env)) args.push("--config", `${key}.env.${name}=${JSON.stringify(value)}`);
  }
  for (let index = 0; index < extra.length; index++) {
    const arg = extra[index]!;
    if (["-c", "--config", "--enable", "--disable"].includes(arg) && extra[index + 1]) {
      args.push(arg, extra[++index]!);
    } else if (/^--(?:config|enable|disable)=.+/.test(arg)) args.push(arg);
    else throw new Error(`Codex interactive conversations do not support '${arg}' in dext.agentCliArgs. Use --config overrides instead.`);
  }
  return args;
}

export async function runCodexConversation(request: AgentConversationRequest, options: {
  outputSchema?: object;
  command: string; env?: NodeJS.ProcessEnv | undefined; resumeId?: string | undefined; forkFromId?: string | undefined;
  timeoutMs: number; idleTimeoutMs: number; serviceTier?: string | undefined;
  onThread: (id: string, baseline?: NativeConversationBaseline) => void;
}): Promise<string> {

  const controller = new AbortController();
  const timeout = agentTimeout(controller, options.timeoutMs, options.idleTimeoutMs);
  // Initialization/thread loading have their own RPC timeout. Idle detection
  // starts when generation begins, not while a cold CLI is loading config.
  timeout.toolStarted("connection-startup");
  const cancel = (): void => controller.abort(new ExecutionCancelledError());
  request.signal?.addEventListener("abort", cancel, { once: true });
  let threadId = "";
  let turnId = "";
  let finished = false;
  let lateReported = false;
  let finalText = "";
  let lastMessage = "";
  const inputs = new Map<string, { controller: AbortController; request: AgentInputRequest }>();
  const approvals = new Map<string, AbortController>();
  const approval = toolApproval(request);
  const manualReview = approval === "manual";
  const fileChanges = new Map<string, unknown[]>();
  const seenAsync = new Set<string>();
  const asyncItems = new Set<string>();
  let resolveTurn!: (text: string) => void;
  let rejectTurn!: (error: Error) => void;
  const completed = new Promise<string>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
  // Connection errors can arrive during initialization, before awaiting the turn.
  void completed.catch(() => {});
  const emitInput = (input: AgentInputRequest, status: "waiting" | "answered" | "dismissed", answers?: AgentInputAnswers): void => {
    const visibleAnswers = answers ? Object.fromEntries(input.questions.filter((q) => !q.isSecret && answers[q.id]).map((q) => [q.id, answers[q.id]!])) : undefined;
    request.onEvent?.({ phase: "input", text: "", userInput: { ...input, status, ...(visibleAnswers ? { answers: visibleAnswers } : {}) } });
  };
  const clearInputs = (): void => {
    for (const pending of approvals.values()) pending.abort();
    approvals.clear();
    for (const input of inputs.values()) {
      input.controller.abort(); emitInput(input.request, "dismissed");
    }
    inputs.clear();
  };
  const fail = (error: Error): void => {
    if (finished) return;
    finished = true; clearInputs(); rejectTurn(error);
  };
  const modelId = request.model || request.profile.defaults?.model;
  const selected = request.profile.modelOptions?.find((item) => modelId ? item.id === modelId : item.isDefault);
  const steer = async (text: string, imagePaths: string[] = []): Promise<void> => {
    const media = await imageInput(request, selected?.supportsImages === true, true, text, imagePaths);
    if (finished || controller.signal.aborted) throw new Error("This Codex turn has ended.");
    await connection.request("turn/steer", {
      threadId, expectedTurnId: turnId, input: [{ type: "text", text: media.text, text_elements: [] }, ...media.paths]
    });
  };
  const ask = async (key: string, input: AgentInputRequest, rpcId?: string | number): Promise<void> => {
    if (!request.metadata.requestAgentInput || !input.questions.length) { if (rpcId !== undefined) connection.reject(rpcId); return; }
    const pending = { controller: new AbortController(), request: input };
    inputs.set(key, pending);
    if (input.blocking) timeout.toolStarted(`input:${key}`);
    try {
      // Register the host callback before publishing the card, so fast replies are safe.
      const reply = request.metadata.requestAgentInput(input, pending.controller.signal);
      emitInput(input, "waiting");
      const answers = await reply;
      if (finished || pending.controller.signal.aborted) return;
      const replyAnswers = answers && providerAnswers(request.metadata, input.questions, answers);
      if (rpcId !== undefined) connection.respond(rpcId, { answers: replyAnswers ?? {} });
      else if (replyAnswers) {
        await steer(input.questions.map((q) => q.question + "\n" + (replyAnswers[q.id]?.answers.join("\n") ?? "")).join("\n\n"));
      }
      if (!finished && !pending.controller.signal.aborted) emitInput(input, answers ? "answered" : "dismissed", answers ?? undefined);
    } catch (error) {
      if (!finished && !pending.controller.signal.aborted) fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      inputs.delete(key); pending.controller.abort();
      if (input.blocking) timeout.toolFinished(`input:${key}`);
    }
  };
  const approveItem = async (id: string | number, params: Record<string, unknown>, file: boolean): Promise<void> => {
    const key = JSON.stringify(id);
    if (approvals.has(key)) return;
    const decisions = params.availableDecisions;
    const command = stringValue(params.command);
    const network = object(params.networkApprovalContext);
    const changes = fileChanges.get(stringValue(params.itemId));
    const valid = file
      ? request.allowWorkspaceWrite && !!stringValue(params.itemId) && params.grantRoot == null && (approval === "automatic" || !!changes?.length)
      : (params.kind == null || params.kind === "command") && !!(command.trim() || stringValue(network.host).trim());
    if (approval === "deny" || !valid || !turnId || params.turnId !== turnId || params.threadId !== threadId
      || (decisions != null && (!Array.isArray(decisions) || !decisions.includes("accept")))) {
      connection.respond(id, { decision: "decline" });
      return;
    }
    const pending = new AbortController();
    approvals.set(key, pending);
    timeout.toolStarted(`approval:${key}`);
    try {
      const allowed = file ? await approveToolCall(request, "Codex · Approve file changes", {
        Changes: changes, Reason: params.reason
      }, pending.signal) : await approveToolCall(request, "Codex · Approve command", {
        Command: command, Directory: params.cwd ?? request.cwd, Reason: params.reason,
        Network: params.networkApprovalContext, "Additional permissions": params.additionalPermissions,
        Environment: params.environmentId
      }, pending.signal);
      if (!finished && !pending.signal.aborted) connection.respond(id, { decision: allowed ? "accept" : "decline" });
    } finally {
      approvals.delete(key);
      timeout.toolFinished(`approval:${key}`);
    }
  };
  const tokens = new CodexTurnUsage(request.onEvent);
  const message = ({ id, method, params }: CodexRpcMessage): void => {
    if (finished) {
      // A frame that would have been recorded had the turn still been running.
      if (!lateReported && (method === "turn/started" || (method === "item/completed" && object(params.item).type === "agentMessage"))) {
        lateReported = true;
        console.warn("Dext: Codex produced a response after its turn finished; Dext did not record it.");
      }
      return;
    }
    timeout.activity();
    if (id !== undefined) {
      if (method === "item/commandExecution/requestApproval") {
        void approveItem(id, params, false);
      } else if (method === "item/fileChange/requestApproval") {
        void approveItem(id, params, true);
      } else if (method === "item/permissions/requestApproval") {
        // This protocol grants access for a whole turn or session, never one call.
        connection.respond(id, { permissions: {}, scope: "turn" });
      } else if ((method === "item/tool/requestUserInput" || method === "tool/requestUserInput") && params.threadId === threadId) {
        void ask(JSON.stringify(id), { id: randomUUID(), questions: codexInputQuestions(params.questions),
          blocking: params.isBlocking !== false }, id);
      } else connection.reject(id);
      return;
    }
    if (params.threadId !== threadId || !threadId) return;
    if (method === "serverRequest/resolved") {
      approvals.get(JSON.stringify(params.requestId))?.abort();
      const input = inputs.get(JSON.stringify(params.requestId));
      if (input) { inputs.delete(JSON.stringify(params.requestId)); input.controller.abort(); emitInput(input.request, "dismissed"); }
      return;
    }
    if (method === "turn/started") turnId = stringValue(object(params.turn).id);
    if (params.turnId && turnId && params.turnId !== turnId) return;
    if (method === "turn/completed") {
      const turn = object(params.turn);
      if (turnId && turn.id !== turnId) return;
      if (turn.status !== "completed") { fail(new Error(codexErrorMessage(turn.error, `Codex turn ${stringValue(turn.status) || "failed"}.`))); return; }
      finished = true; clearInputs(); resolveTurn(finalText || lastMessage); return;
    }
    if (method === "error" && params.willRetry !== true) { fail(new Error(codexErrorMessage(params.error, "Codex turn failed."))); return; }
    const item = object(params.item);
    if (manualReview && request.allowWorkspaceWrite && item.type === "fileChange" && typeof item.id === "string") {
      if (method === "item/started" && Array.isArray(item.changes)
        && item.changes.every(change => stringValue(object(change).path).trim() && typeof object(change).diff === "string")) {
        fileChanges.set(item.id, item.changes);
      } else if (method === "item/completed") fileChanges.delete(item.id);
    }
    if (item.type === "agentMessage" && item.delivery === "async") asyncItems.add(String(item.id));
    if (method === "item/agentMessage/delta" && asyncItems.has(String(params.itemId))) return;
    if (method === "item/completed" && item.type === "agentMessage") {
      const questions = item.delivery === "async" ? codexInputQuestions(item.questions, true) : [];
      if (questions.length) {
        const key = `async:${String(item.id)}`;
        if (!seenAsync.has(key)) { seenAsync.add(key); void ask(key, { id: randomUUID(), questions, blocking: false }); }
      } else if (typeof item.text === "string") {
        lastMessage = item.text;
        if (item.phase === "final_answer") finalText = item.text;
      }
    }
    const event = codexConversationEvent(method, params, tokens);
    // Structured results go through the API result boundary, never the chat trace.
    const commentary = method === "item/completed" && item.phase === "commentary";
    if (event && (!options.outputSchema || event.phase !== "message" || commentary)) {
      if (event.phase === "tool" && event.id) {
        if (event.done) timeout.toolFinished(event.id);
        else timeout.toolStarted(event.id);
      }
      request.onEvent?.(event);
    }
  };
  let skills: NativeSkills | undefined;
  const connection = new CodexConversationConnection(message, fail);
  const abort = (): void => {
    const error = controller.signal.reason instanceof Error ? controller.signal.reason : new ExecutionCancelledError();
    fail(error);
    if (threadId && turnId) void connection.request("turn/interrupt", { threadId, turnId }).catch(() => {});
    connection.close(error);
  };
  controller.signal.addEventListener("abort", abort, { once: true });
  try {
    if (request.signal?.aborted) cancel();
    if (controller.signal.aborted) throw controller.signal.reason;
    await connection.start(options.command, codexAppServerArguments(request.cliArguments ?? [], request.mcpServers ?? []), request.cwd, options.env);
    if (request.skills?.length) {
      request.metadata.onTurnPhase?.("skills");
      skills = await prepareNativeSkills("codex", request.skills);
      await connection.request("skills/extraRoots/set", { extraRoots: skills.files.map((file) => dirname(file.path)) });
      const { data } = await connection.request("skills/list", { cwds: [request.cwd], forceReload: true });
      const found = new Map<string, { name: string; path: string }>();
      for (const entry of Array.isArray(data) ? data : []) {
        const list = object(entry).skills;
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const { name, path, enabled } = object(item);
          if (typeof name === "string" && name && typeof path === "string" && enabled !== false) found.set(localPathKey(path), { name, path });
        }
      }
      for (const file of skills.files) {
        const registered = await lookupLocalPath(found, file.path);
        if (!registered) throw new Error(`Codex did not register Skill '${file.id}' from ${file.path}.`);
        file.name = registered.name;
        file.path = registered.path;
      }
      request.metadata.onTurnPhase?.("startup");
    }
    const permission = request.allowWorkspaceWrite ? request.permission ?? "workspace-write" : "read-only";
    const config = { cwd: request.cwd, approvalPolicy: manualReview ? "on-request" : "never",
      ...(manualReview ? { approvalsReviewer: "user" } : {}),
      sandbox: permission === "full-access" ? "danger-full-access" : permission,
      ...(request.model ? { model: request.model } : {}),
      ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
      config: { model_reasoning_summary: "detailed", ...(request.reasoningEffort ? { model_reasoning_effort: request.reasoningEffort } : {}) } };
    const lastTurnId = options.forkFromId && !options.resumeId ? request.metadata.conversationForkAt : undefined;
    const forkFrom = lastTurnId && !await connection.supportsField("lastTurnId", options.command, request.cwd, options.env, controller.signal)
      ? undefined : options.forkFromId;
    const sourceId = options.resumeId ?? forkFrom;
    // Rule text must stay replaceable across resume and fork. A thread's
    // developerInstructions would keep the first selection indefinitely.
    const previous = request.metadata.conversationInstructionBaseline;
    const replaceRules = Boolean(request.ruleText || (sourceId && previous?.sessionId === sourceId && previous.hasRules));
    if (replaceRules && !await connection.supportsAdditionalContext(options.command, request.cwd, options.env, controller.signal)) {
      throw new Error("Conversation rules require Codex turn/start additionalContext support.");
    }
    let native: "install" | NativeConversationBaseline | undefined;
    if (request.conversationInstructions) {
      if (sourceId) {
        // A cold resume or fork retains its original developer instructions.
        // Passing a replacement here does not reliably replace that baseline.
        const baseline = request.metadata.conversationInstructionBaseline;
        if (baseline?.sessionId === sourceId) native = baseline;
      } else if (!replaceRules && request.conversationInstructions.outputLanguage) {
        // Never replace a configured developer prompt with a language preference.
        const effective = await connection.request("config/read", { cwd: request.cwd, includeLayers: false }).catch(() => undefined);
        if (object(effective?.config).developer_instructions === null) native = "install";
      }
    }
    const media = await imageInput(request, selected?.supportsImages === true, true);
    let delivery = conversationInstructionDelivery(media.text, request.conversationInstructions, native);
    const method = options.resumeId ? "thread/resume" : forkFrom ? "thread/fork" : "thread/start";
    const params = { ...config, ...(sourceId ? { threadId: sourceId, excludeTurns: true, ...(lastTurnId ? { lastTurnId } : {}) } : { ephemeral: !request.metadata.agentSessionId }) };
    let thread;
    try {
      thread = await connection.request(method, delivery.nativeInstructions
        ? { ...params, developerInstructions: delivery.nativeInstructions } : params);
    } catch (error) {
      // Only an explicit invalid-parameter response is safe to retry. No user
      // message has been submitted, and an unrelated failure must surface.
      const rpc = object(error instanceof Error ? error.cause : undefined);
      if (!delivery.nativeInstructions || rpc.code !== -32602 || !/developerInstructions/.test(stringValue(rpc.message))) throw error;
      delivery = conversationInstructionDelivery(media.text, request.conversationInstructions);
      thread = await connection.request(method, params);
    }
    threadId = stringValue(object(thread.thread).id);
    if (!threadId) throw new Error("Codex did not return a conversation ID.");
    const expectedSandbox = request.allowWorkspaceWrite ? "workspaceWrite" : "readOnly";
    if (manualReview && ((thread.approvalsReviewer != null && thread.approvalsReviewer !== "user")
      || (thread.sandbox != null && object(thread.sandbox).type !== expectedSandbox))) {
      throw new Error(`Codex did not apply the requested ${permission} sandbox and manual review for ${request.allowWorkspaceWrite ? "Workspace write" : "Ask"}.`);
    }
    const useContext = replaceRules || (delivery.turnInstruction !== undefined && request.conversationInstructions &&
      await connection.supportsAdditionalContext(options.command, request.cwd, options.env, controller.signal));
    // Replacing one key replaces the whole map, including the language.
    const language = outputLanguageInstruction(request.conversationInstructions?.outputLanguage);
    const context = useContext ? {
      ...(language ? { dext_language: { kind: "application", value: language } } : {}),
      ...(request.ruleText ? { dext_rules: { kind: "application", value: request.ruleText } } : {})
    } : undefined;
    if (!context) {
      if (delivery.baseline) options.onThread(threadId, delivery.baseline);
      else options.onThread(threadId);
    }
    const prior = !sourceId ? request.metadata.conversationContext?.trim() : undefined;
    const messageText = context ? media.text : delivery.input;
    const input = prior ? `${prior}\n\nNew user message:\n${messageText}` : messageText;
    const explicit = skills?.files.filter((file) => file.explicit).map(({ name, path }) => ({ type: "skill", name, path })) ?? [];
    request.metadata.onTurnPhase?.("agent");
    const turn = await connection.request("turn/start", { threadId, input: [{ type: "text", text: input, text_elements: [] }, ...media.paths, ...explicit],
      // An empty map clears the client context. Omitting it keeps the old value.
      ...(context ? { additionalContext: context } : {}),
      ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
      ...(request.reasoningEffort ? { effort: request.reasoningEffort } : {}) });
    // A rejected turn must not leave an instruction recorded as delivered.
    if (context) options.onThread(threadId, {
      ...conversationBaseline(request.conversationInstructions ?? { outputLanguage: null }),
      ...(request.ruleText ? { hasRules: true } : {})
    });
    turnId ||= stringValue(object(turn.turn).id);
    timeout.toolFinished("connection-startup");
    if (turnId && !finished) request.metadata.registerSteer?.(steer);
    const result = await completed;
    if (!result) throw new Error("Codex returned no response.");
    if (turnId) request.metadata.onAgentTurnId?.("codex", threadId, turnId);
    return result;
  } finally {
    finished = true; clearInputs(); timeout.dispose();
    request.signal?.removeEventListener("abort", cancel);
    controller.signal.removeEventListener("abort", abort);
    connection.close();
    await skills?.dispose();
  }
}
