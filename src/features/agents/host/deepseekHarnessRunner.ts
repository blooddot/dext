import { imageInput, providerAnswers } from "./imageInput.js";
import { z } from "zod";
import { approveToolCall, toolApproval } from "./toolApproval.js";
import { randomUUID } from "node:crypto";
import type { CreateElicitationRequest, CreateElicitationResponse, SessionConfigOption, SessionNotification, RequestPermissionRequest, RequestPermissionResponse, ToolCallUpdate } from "@agentclientprotocol/sdk";
import type { AgentMcpServer, AgentModelOption, AgentPermission, AgentProfile } from "../contracts/agent.js";
import { agentPayload, bootstrappedConversationInput, type AgentRunner, type AgentConversationRequest, type AgentExecutionRequest } from "./agentRunner.js";
import { ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";
import { prepareNativeSkills, skillInput, type NativeSkills } from "./nativeSkills.js";
import { join } from "node:path";
import { createHarnessPolicy, decodeHarnessSession, encodeHarnessSession, harnessBinding, readHarnessLaunchSettings, type HarnessLaunchSettings } from "./deepseekHarnessPolicy.js";
import { DeepSeekHarnessTransport } from "./deepseekHarnessTransport.js";
import { agentTodoEvent, normalizeAgentTodos } from "../domain/agentTodoTracking.js";
import { CompactionUsage } from "../domain/contextCompaction.js";
import { elicitationQuestions, elicitationResponse, harnessInputQuestions, harnessQuestionAnswer, type HarnessQuestionOutcome, type HarnessQuestionRequest } from "../domain/harnessQuestions.js";
import { harnessAcpAdapter, harnessInstallation, harnessNativePersona, harnessPresetLayer, harnessPresetPatch } from "./harnessPresets.js";
import { harnessResultEnvelope } from "../domain/harnessPresetDefault.js";
import { formatDiagnostics, stripNullProperties } from "../../../shared/protocol/resultBoundary.js";
import { HARNESS_RESULT_TOOL, harnessResultTool, type HarnessResultOutcome, type HarnessResultRequest } from "../domain/harnessResultTool.js";
import type { AxMethodContract } from "../domain/axAdapter.js";
import { agentTimeout, DEFAULT_AGENT_TIMEOUT_MS, DEFAULT_AGENT_IDLE_TIMEOUT_MS } from "../domain/agentTimeout.js";
import { conversationBaseline, conversationInstructionDelivery } from "../domain/conversationInstructions.js";
import type { NativeConversationBaseline } from "../../../shared/contracts/conversationInstructions.js";
import { structuredApiInput, structuredApiInstructions } from "../domain/structuredInstructions.js";
import type { AgentInputAnswers, AgentInputQuestion, AgentInputRequest, AgentInputState } from "../../../shared/contracts/types.js";

/** A Harness turn plus the Dext contract its answer must satisfy. `run()` knows
 * the contract; the conversation shape deliberately carries none, so the result
 * tool is offered exactly where a structured answer is required. */
/** ACP's stdio shape for a host-owned tool server. */
export function acpMcpServers(servers: readonly AgentMcpServer[] | undefined): Array<{ type: "stdio"; name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }> {
  return (servers ?? []).map(server => ({
    type: "stdio" as const, name: server.name, command: server.command, args: [...server.args],
    env: Object.entries(server.env).map(([name, value]) => ({ name, value }))
  }));
}

interface TurnRequest extends AgentConversationRequest { contract?: AxMethodContract; structuredInstruction?: string }
const shellEscalation = z.looseObject({
  command: z.string().refine(text => !!text.trim()),
  sandbox_permissions: z.enum(["workspace-write", "danger-full-access"]),
  justification: z.string().trim().min(1)
});
type Request = TurnRequest;
interface Session {
  id: string; binding: string; mcpKey: string; transport: DeepSeekHarnessTransport;
  skills: NativeSkills; skillKey: string;
  policy: Awaited<ReturnType<typeof createHarnessPolicy>>;
  options: SessionConfigOption[]; defaults: Map<string, string>;
  request?: (Request & { compaction: CompactionUsage }) | undefined; messages: Map<string, string>; tools: Map<string, ToolCallUpdate>; fresh: boolean;
  /** The contract-validated value the model submitted through Dext's result
   * tool this turn, as JSON. Preferred over the final message when present. */
  submitted?: string | undefined;
  timeout?: ReturnType<typeof agentTimeout> | undefined;
  /** Set once an update arrived with no turn to attribute it to. */
  lateReported?: boolean;
  baseline?: NativeConversationBaseline;
  nativePersona?: boolean;
  ruleText?: string;
}

export function harnessChoices(options: readonly SessionConfigOption[], id: string): { value: string; name: string; group?: string }[] {
  const option = options.find((item) => item.id === id);
  if (!option || option.type !== "select") return [];
  return option.options.flatMap((item) => "group" in item
    ? item.options.map((choice) => ({ value: choice.value, name: choice.name, group: item.name }))
    : [{ value: item.value, name: item.name }]);
}

export function harnessModelOptions(options: readonly SessionConfigOption[], defaultModel?: string, defaultEffort?: string): AgentModelOption[] {
  const current = options.find((item) => item.id === "model")?.currentValue;
  const effort = defaultEffort ?? options.find((item) => item.id === "reasoning_effort")?.currentValue;
  return harnessChoices(options, "model").map((item) => ({ id: item.value, label: item.name,
    ...(item.group ? { group: item.group } : {}),
    ...(defaultModel ? { isDefault: item.value === defaultModel } : {}),
    ...(item.value === current && typeof effort === "string" && effort ? { defaultReasoningEffort: effort } : {}),
    reasoningEfforts: item.value === current ? harnessChoices(options, "reasoning_effort").map((choice) => choice.value).filter(Boolean) : [],
    speedTiers: [], serviceTiers: [] }));
}

/**
 * ACP capability gap: `PromptRequest` (`@agentclientprotocol/sdk`
 * `types.gen.d.ts:5140-5169`) has no output-schema field, so the harness cannot
 * be constrained natively the way claude/codex are with `--json-schema` /
 * `--output-schema`.
 *
 * What ACP does not carry, Dext's own preset overlay plugin can: before each
 * contract-bearing turn this runner publishes a first-class result tool whose
 * argument schema is the call's contract, and every model submission is
 * validated here and answered with the contract's own diagnostics. The model
 * therefore repairs its answer inside the turn, and the turn reads the
 * validated value instead of parsing the final message.
 *
 * When the session cannot expose the result tool directly, the prompt carries
 * the schema. The shared result boundary also accepts a valid final message.
 *
 * To re-probe after an upstream upgrade, inspect `session.options` from
 * newSession/resumeSession for an output-format config option; a native field
 * would make this channel unnecessary.
 */
export class DeepSeekHarnessRunner implements AgentRunner {
  private readonly sessions = new Map<string, Session>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private disposed = false;
  private readonly controllers = new Set<AbortController>();
  private settingsLoad?: Promise<HarnessLaunchSettings | undefined>;
  onModels?: (profile: AgentProfile, options: AgentModelOption[]) => void;
  constructor(
    private timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
    private readonly transportFactory = (command: string, args: readonly string[], cwd: string, client: ConstructorParameters<typeof DeepSeekHarnessTransport>[3]) => new DeepSeekHarnessTransport(command, args, cwd, client),
    private readonly settingsLoader: () => Promise<HarnessLaunchSettings | undefined> = readHarnessLaunchSettings,
    private idleTimeoutMs = DEFAULT_AGENT_IDLE_TIMEOUT_MS
  ) {}
  setTimeoutMs(value: number): void { this.timeoutMs = value; }
  setIdleTimeoutMs(value: number): void { this.idleTimeoutMs = value; }
  private launchSettings(): Promise<HarnessLaunchSettings | undefined> { return this.settingsLoad ??= this.settingsLoader(); }
  async preloadSettings(): Promise<void> { await this.launchSettings(); }
  async refreshSettings(): Promise<void> { this.settingsLoad = this.settingsLoader(); await this.settingsLoad; }

  private arguments(args: readonly string[], patch: string, presetLayer?: string): string[] {
    for (let i = 0; i < args.length; i += 2) {
      if (args[i] !== "--patch" || !args[i + 1]) throw new Error("Harness extra arguments support only --patch <path> pairs. Dext owns the ACP profile and permission policy.");
    }
    return [...args, "--profile", "acp", ...(presetLayer ? ["--patch", presetLayer] : []), "--patch", patch];
  }

  private async open(request: Request, binding: string, settings?: HarnessLaunchSettings): Promise<Session> {
    if (request.signal?.aborted) throw new ExecutionCancelledError();
    const permission = request.allowWorkspaceWrite ? request.permission ?? "workspace-write" : "read-only";
    const agentModule = request.ruleText || request.conversationInstructions || request.structuredInstruction
      ? harnessNativePersona(request.profile, request.cwd, request.agentPreset) : undefined;
    const acp = settings?.defaultModel ? { ...settings.defaultModel } : {};
    const presetPatch = request.agentPreset
      ? await harnessPresetPatch(request.profile, request.agentPreset, permission, acp, request.cwd, agentModule)
      : agentModule ? [{ id: "acp", disabled: true }, { insert: [harnessAcpAdapter(
        harnessInstallation(request.profile.command, request.cwd), acp, undefined, agentModule
      )] }] : [];
    // 0.2.x ships each preset as its own composition patch, which has to arrive
    // as a launcher layer before Dext's policy overlay.
    const presetLayer = request.agentPreset
      ? harnessPresetLayer(harnessInstallation(request.profile.command, request.cwd), request.agentPreset) : undefined;
    const skills = await prepareNativeSkills("deepseek-harness", request.skills ?? []);
    let policy: Session["policy"] | undefined;
    let session: Session | undefined;
    let transport: DeepSeekHarnessTransport | undefined;
    const onAbort = (): void => { void transport?.close(); };
    request.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const patch = skills.plugin
        ? [...presetPatch, { id: "skill-filesystem", config: { customSkillDirs: [join(skills.plugin, "skills")] } }]
        : presetPatch;
      policy = await createHarnessPolicy(permission, request.cwd, settings, patch, toolApproval(request) === "manual");
      transport = this.transportFactory(request.profile.command, this.arguments(request.cliArguments ?? [], policy.path, presetLayer), request.cwd, {
        sessionUpdate: (event) => { if (session && event.sessionId === session.id) this.update(session, event); },
        requestPermission: (event) => session ? this.permission(session, event, permission) : Promise.resolve({ outcome: { outcome: "cancelled" } }),
        createElicitation: (event) => session ? this.elicitation(session, event) : Promise.resolve({ action: "decline" as const }),
        harnessQuestion: (event) => session ? this.harnessQuestion(session, event) : Promise.resolve({ status: "unavailable" as const }),
        harnessResult: (event) => Promise.resolve(session ? this.submitResult(session, event) : { status: "unavailable" as const })
      });
      await transport.initialize();
      const saved = request.metadata.conversationProviderSessionId ? decodeHarnessSession(request.metadata.conversationProviderSessionId) : undefined;
      const resume = saved?.binding === binding && !request.metadata.conversationForkFrom ? saved.id : undefined;
      if (request.signal?.aborted) throw new ExecutionCancelledError();
      const opened = await this.openSession(transport, request, resume);
      session = { ...opened, binding, skills, skillKey: JSON.stringify(request.skills ?? []), mcpKey: JSON.stringify(request.mcpServers ?? []), transport, policy, defaults: new Map(), messages: new Map(), tools: new Map(),
        ...(agentModule ? { nativePersona: true } : {}) };
      for (const option of session.options) if (option.type === "select") session.defaults.set(option.id, option.currentValue);
      return session;
    } catch (error) { await transport?.close(); await policy?.dispose(); await skills.dispose(); throw error; }
    finally { request.signal?.removeEventListener("abort", onAbort); }
  }

  /** Restore the stored session when the Harness still holds it, and start a fresh one
   * when it does not. A refusal that fails the turn would strand the conversation on a
   * session the user cannot see or fix; a new session keeps the turn alive, and the
   * `fresh` flag makes its prompt carry Dext's own conversation context instead. */
  private async openSession(transport: DeepSeekHarnessTransport, request: Request, resume: string | undefined):
    Promise<{ id: string; options: SessionConfigOption[]; fresh: boolean }> {
    const mcpServers = acpMcpServers(request.mcpServers);
    const create = async (): Promise<{ id: string; options: SessionConfigOption[]; fresh: boolean }> => {
      const response = await transport.wait(transport.connection.newSession({ cwd: request.cwd, mcpServers }));
      return { id: response.sessionId, options: response.configOptions ?? [], fresh: true };
    };
    if (!resume) return create();
    let refused: string;
    try {
      const response = await transport.wait(transport.connection.resumeSession({ sessionId: resume, cwd: request.cwd, mcpServers }));
      return { id: resume, options: response.configOptions ?? [], fresh: false };
    } catch (error) {
      // An aborted turn is a cancellation, not a refusal: keep reporting it as one.
      if (request.signal?.aborted) throw error;
      refused = error instanceof Error ? error.message : String(error);
    }
    const opened = await create();
    request.onEvent?.({ id: `harness-session:${resume}`, phase: "message", group: "work-log",
      text: `Dext could not restore Harness session ${resume} (${refused}). Continuing in a new session with this conversation's context.` });
    return opened;
  }

  private update(session: Session, event: SessionNotification): void {
    const update = event.update;
    const request = session.request;
    if (update.sessionUpdate === "config_option_update") { session.options = update.configOptions; return; }
    if (!request) {
      // Content that arrives between turns would have been recorded; keep the
      // loss diagnosable instead of silent. Once per session, not per chunk.
      if (!session.lateReported && ["agent_message_chunk", "agent_thought_chunk", "plan", "tool_call", "tool_call_update"].includes(update.sessionUpdate)) {
        session.lateReported = true;
        console.warn(`Dext: the DeepSeek Harness sent '${update.sessionUpdate}' while no turn was running; Dext did not record it.`);
      }
      return;
    }
    if (update.sessionUpdate === "plan") {
      const todos = normalizeAgentTodos(update.entries);
      if (todos) request.onEvent?.(agentTodoEvent(todos));
      return;
    }
    if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") {
      if (update.content.type !== "text") return;
      const thought = update.sessionUpdate === "agent_thought_chunk";
      const id = update.messageId ?? (thought ? "thought" : "answer");
      if (!thought) session.messages.set(id, (session.messages.get(id) ?? "") + update.content.text);
      request.onEvent?.({ id: `${session.id}:${id}`, phase: thought ? "reasoning" : "message", text: update.content.text, ...(thought ? {} : { group: "work-log" as const }) });
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const tool = { ...session.tools.get(update.toolCallId), ...update };
      session.tools.set(update.toolCallId, tool);
      if (tool.status === "completed" || tool.status === "failed") session.timeout?.toolFinished(tool.toolCallId);
      else session.timeout?.toolStarted(tool.toolCallId);
      const details = tool.content?.map((item) => item.type === "content" && item.content.type === "text" ? item.content.text : item.type === "diff" ? `${item.path}\n${item.newText}` : "").filter(Boolean).join("\n");
      // A diff content item is ACP's report that this tool wrote `path`.
      const files = (tool.content ?? []).flatMap((item) => item.type === "diff" ? [item.path] : []);
      request.onEvent?.({ id: `${session.id}:${tool.toolCallId}`, phase: "tool", group: "work-log", title: tool.title ?? "Tool", text: details || tool.title || "Tool", replace: true,
        done: tool.status === "completed" || tool.status === "failed", ...(files.length ? { files } : {}),
        toolKind: tool.kind === "execute" ? "command" : tool.kind === "edit" || tool.kind === "read" ? "file" : "step" });
    } else if (update.sessionUpdate === "compaction_update" || update.sessionUpdate === "compaction_summary_chunk") {
      const id = `${session.id}:${update.compactionId}`;
      const status = update.sessionUpdate === "compaction_summary_chunk" ? "in_progress" : update.status;
      if (status === "in_progress") {
        const start = request.compaction.start(id);
        if (start) request.onEvent?.(start);
      } else if (status === "completed" || status === "cancelled" || status === "failed") {
        request.onEvent?.(request.compaction.finish(id, status));
      }
    } else if (update.sessionUpdate === "usage_update") {
      // ACP's `usage_update` is context occupancy, not a per-turn charge: Dext
      // shows it as `used/window context` and never as billed token usage.
      const used = Math.round(update.used);
      const size = Math.round(update.size);
      if (Number.isFinite(used) && used >= 0) {
        const usage = {
          contextTokens: used,
          ...(Number.isFinite(size) && size > 0 ? { contextWindowTokens: size } : {})
        };
        request.onEvent?.({ phase: "status", text: "", usage });
        const compaction = request.compaction.observe(usage);
        if (compaction) request.onEvent?.(compaction);
      }
    }
  }

  private async permission(session: Session, event: RequestPermissionRequest, permission: AgentPermission): Promise<RequestPermissionResponse> {
    const request = session.request;
    const reject = (): RequestPermissionResponse => {
      const option = event.options.find((item) => item.kind === "reject_once");
      return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
    };
    if (event.sessionId !== session.id || !request || request.signal?.aborted) return { outcome: { outcome: "cancelled" } };
    const tool = session.tools.get(event.toolCall.toolCallId);
    const allow = event.options.find((item) => item.kind === "allow_once");
    if (!allow || !tool?.title || tool.status !== "in_progress") return reject();
    const policy = toolApproval(request);
    if (policy === "automatic" && permission === "full-access") return { outcome: { outcome: "selected", optionId: allow.optionId } };
    if (policy !== "manual") return reject();
    // ACP sends just a call id. Match it to a known shell and explicit scope.
    const input = shellEscalation.safeParse(tool.rawInput);
    if (!["bash", "pwsh"].includes(tool.title) || !input.success) return reject();
    const { command, sandbox_permissions: scope, justification, ...options } = input.data;
    const approved = await approveToolCall(request, "DeepSeek Harness · Approve command", {
      Command: command, "Requested access": scope, Reason: justification, Directory: request.cwd,
      Shell: tool.title, Options: Object.keys(options).length ? options : undefined
    }, request.signal);
    if (request.signal?.aborted || session.request !== request || session.tools.get(tool.toolCallId) !== tool) return { outcome: { outcome: "cancelled" } };
    return approved ? { outcome: { outcome: "selected", optionId: allow.optionId } } : reject();
  }

  /**
   * ACP elicitation is the protocol's own channel for asking a human, and the
   * Harness does not use it yet: its `user-questions` seam has no answerer under
   * `dsh --profile acp`, so `ask_user_question` fails closed there. Dext already
   * answers the method, so a Harness release that bridges the two needs no
   * change here; `harnessQuestion` below covers the gap until then.
   */
  private async elicitation(session: Session, event: CreateElicitationRequest): Promise<CreateElicitationResponse> {
    const request = session.request;
    if (!request || request.signal?.aborted || ("sessionId" in event && event.sessionId !== session.id)) return { action: "cancelled" };
    const questions = elicitationQuestions(event);
    if (!questions) return { action: "decline" };
    const answers = await this.ask(session, request, randomUUID(), questions);
    return answers === undefined ? { action: "decline" } : elicitationResponse(event, answers);
  }

  /** Dext's private bridge carries the Harness `user-questions` seam, which the
   * ACP profile otherwise leaves unanswered. Answers land in the same Dext card
   * Codex App Server questions use. */
  private async harnessQuestion(session: Session, event: HarnessQuestionRequest): Promise<HarnessQuestionOutcome> {
    const request = session.request;
    if (!request || request.signal?.aborted) return { status: "unavailable" };
    const questions = harnessInputQuestions(event.questions);
    if (!questions.length) return { status: "unavailable" };
    const answers = await this.ask(session, request, event.id, questions);
    if (answers === undefined) return { status: "unavailable" };
    const answer = harnessQuestionAnswer(questions, answers);
    return answer ? { status: "answered", answer } : { status: "cancelled" };
  }

  /**
   * Validate one model submission against the turn's contract.
   *
   * A rejection is not a failure: its diagnostics travel back as the tool's own
   * error result, which the Harness shows the model as `Error: <diagnostics>`
   * without ending the turn, so the model corrects its answer and submits again
   * for free. Only the accepted value is kept, and the workspace assertions and
   * the one bounded repair still run afterwards on the value this returns, so
   * the layers below see exactly what a well-formed final message would have
   * produced.
   */
  private submitResult(session: Session, request: HarnessResultRequest): HarnessResultOutcome {
    const active = session.request;
    if (!active || active.signal?.aborted) return { status: "unavailable" };
    const contract = active.contract;
    if (!contract) return { status: "unavailable" };
    // A tool schema can mark an optional field required-but-nullable, the way Codex's
    // `--output-schema` does, so an explicit null still means "absent".
    const parsed = contract.outputSchema.safeParse(stripNullProperties(request.args));
    if (!parsed.success) return { status: "rejected", diagnostics: formatDiagnostics(parsed.error) };
    session.submitted = JSON.stringify(parsed.data);
    return { status: "accepted" };
  }

  /** Route one question batch through Dext's shared UI. `undefined` reports that
   * no Dext surface owned the card, which the caller answers by delegating
   * rather than by inventing a reply.
   *
   * The card is published as a `waiting` input event and closed with its
   * outcome, the way the Codex runner does. `metadata.requestAgentInput` only
   * carries the answer back, so both halves — the answer callback and the event
   * sink that renders the card — are required; with either missing the question
   * parks the turn with nothing on screen to answer it. */
  private async ask(session: Session, request: Request, id: string, questions: AgentInputQuestion[]): Promise<AgentInputAnswers | null | undefined> {
    const respond = request.metadata.requestAgentInput;
    const emit = request.onEvent;
    // The card IS the pair of input events below: without the sink there is no
    // question on screen, and waiting for an answer nobody can give would park
    // the turn until it is cancelled. Report no Dext surface instead, so the
    // caller fails closed with an error the model can read.
    if (!respond || !emit) return undefined;
    const signal = request.signal ?? new AbortController().signal;
    const input: AgentInputRequest = { id, questions, blocking: true };
    // Secret answers are never echoed back into the transcript.
    const publish = (status: AgentInputState["status"], answers?: AgentInputAnswers): void => {
      const visible = answers ? Object.fromEntries(questions.filter((question) => !question.isSecret && answers[question.id]).map((question) => [question.id, answers[question.id]!])) : undefined;
      emit({ phase: "input", text: "", userInput: { ...input, status, ...(visible ? { answers: visible } : {}) } });
    };
    // The question parks the turn, so idle detection has to pause with it.
    const key = `user-questions:${id}`;
    session.timeout?.toolStarted(key);
    let published = false;
    try {
      // Register the host callback before publishing the card, so fast replies are safe.
      const reply = respond(input, signal);
      published = true;
      publish("waiting");
      const answers = await reply;
      if (signal.aborted) { publish("dismissed"); return undefined; }
      publish(answers ? "answered" : "dismissed", answers ?? undefined);
      return answers && providerAnswers(request.metadata, questions, answers);
    } catch { if (published) publish("dismissed"); return undefined; }
    finally { session.timeout?.toolFinished(key); }
  }

  private async select(session: Session, request: Request): Promise<void> {
    const model = request.model || session.defaults.get("model");
    if (model) {
      if (!harnessChoices(session.options, "model").some((option) => option.value === model)) throw new Error("The selected Harness model is unavailable. Refresh models using Configure Agent.");
      session.options = (await session.transport.wait(session.transport.connection.setSessionConfigOption({ sessionId: session.id, configId: "model", value: model }))).configOptions;
    }
    const effort = request.reasoningEffort;
    const efforts = harnessChoices(session.options, "reasoning_effort");
    if (effort && !efforts.some((item) => item.value === effort)) throw new Error("This Harness model does not support the selected reasoning effort.");
    if (!session.defaults.has(`reasoning:${model}`)) {
      const current = session.options.find((option) => option.id === "reasoning_effort");
      if (current?.type === "select") session.defaults.set(`reasoning:${model}`, current.currentValue);
    }
    const target = effort || session.defaults.get(`reasoning:${model}`);
    if (target !== undefined && efforts.some((item) => item.value === target)) {
      session.options = (await session.transport.wait(session.transport.connection.setSessionConfigOption({ sessionId: session.id, configId: "reasoning_effort", value: target }))).configOptions;
    }
    const defaultModel = session.defaults.get("model");
    this.onModels?.({ ...request.profile, defaults: {
      ...(defaultModel ? { model: defaultModel } : {}),
      ...(session.defaults.get("reasoning_effort") ? { reasoningEffort: session.defaults.get("reasoning_effort")! } : {})
    } }, harnessModelOptions(session.options, defaultModel, session.defaults.get(`reasoning:${model}`)).filter((item) => item.id === model));
  }

  discoverModels(profile: AgentProfile, cwd: string, args: readonly string[] = []): Promise<AgentModelOption[]> {
    const key = randomUUID();
    const operation = this.discover(profile, cwd, args);
    this.queues.set(key, operation);
    void operation.finally(() => this.queues.delete(key)).catch(() => undefined);
    return operation;
  }

  private async discover(profile: AgentProfile, cwd: string, args: readonly string[]): Promise<AgentModelOption[]> {
    if (this.disposed) throw new ExecutionCancelledError();
    const controller = new AbortController();
    this.controllers.add(controller);
    let session: Session | undefined;
    const onAbort = (): void => { void session?.transport.close(); };
    controller.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const request: Request = { profile, cwd, cliArguments: args, mode: "ask", input: "", metadata: {}, allowWorkspaceWrite: false, signal: controller.signal };
      const settings = await this.launchSettings();
      const binding = await harnessBinding(cwd, "read-only", profile.command, args, settings);
      session = await this.open(request, binding, settings);
      if (controller.signal.aborted) throw new ExecutionCancelledError();
      const models: AgentModelOption[] = [];
      for (const choice of harnessChoices(session.options, "model")) {
        session.options = (await session.transport.wait(session.transport.connection.setSessionConfigOption({ sessionId: session.id, configId: "model", value: choice.value }))).configOptions;
        models.push(harnessModelOptions(session.options, session.defaults.get("model")).find((item) => item.id === choice.value)!);
      }
      return models;
    } finally {
      controller.signal.removeEventListener("abort", onAbort);
      this.controllers.delete(controller);
      if (session) await this.close(session);
    }
  }

  async run(request: AgentExecutionRequest): Promise<unknown> {
    const includePatch = request.includePatch !== false;
    const patchInstruction = request.allowWorkspaceWrite
      ? includePatch
        ? "Execute the API within the workspace and include an auditable patch when possible."
        : "Execute the API within the workspace. Do not include a patch; report conclusions in text only."
      : includePatch
        ? "This is a read-only API call. For requested changes return a complete applicable patch without editing files."
        : "This is a read-only API call. Do not include a patch; report conclusions in text only.";
    const input = `${patchInstruction}\nDext JSON payload:\n${agentPayload(request)}`;
    const metadata = { ...request.metadata };
    delete metadata.agentSessionId; delete metadata.conversationProviderSessionId; delete metadata.conversationForkFrom; delete metadata.onAgentSessionId;
    delete metadata.conversationInstructionBaseline;
    return this.runConversation({ ...request, input, mode: "ask", allowWorkspaceWrite: Boolean(request.allowWorkspaceWrite), metadata,
      ...(request.structuredApi ? { structuredInstruction: structuredApiInstructions("result-tool") } : {}) });
  }

  runConversation(request: Request): Promise<string> {
    const key = request.metadata.agentSessionId ?? randomUUID();
    const prior = this.queues.get(key) ?? Promise.resolve();
    const operation = prior.catch(() => undefined).then(() => this.execute(key, request));
    this.queues.set(key, operation);
    void operation.finally(() => { if (this.queues.get(key) === operation) this.queues.delete(key); }).catch(() => undefined);
    return operation;
  }

  private async execute(key: string, request: Request): Promise<string> {
    if (this.disposed || request.signal?.aborted) throw new ExecutionCancelledError();
    const controller = new AbortController();
    this.controllers.add(controller);
    const cancel = (): void => controller.abort(new ExecutionCancelledError());
    request.signal?.addEventListener("abort", cancel, { once: true });
    const timeout = agentTimeout(controller, this.timeoutMs, this.idleTimeoutMs);
    const active = { ...request, signal: controller.signal, compaction: new CompactionUsage() };
    let session: Session | undefined;
    let prompting = false;
    let offeredResultTool = false;
    const abortTransport = (): void => { if (!prompting) void session?.transport.close(); };
    controller.signal.addEventListener("abort", abortTransport, { once: true });
    try {
      const permission = request.allowWorkspaceWrite ? request.permission ?? "workspace-write" : "read-only";
      const settings = await this.launchSettings();
      const binding = await harnessBinding(request.cwd, permission, request.profile.command, request.cliArguments ?? [], settings, request.agentPreset, toolApproval(request) === "manual");
      const mcpKey = JSON.stringify(request.mcpServers ?? []);
      session = this.sessions.get(key);
      const skillsChanged = session && session.skillKey !== JSON.stringify(request.skills ?? []);
      if (session && skillsChanged && session.binding === binding && !active.metadata.conversationProviderSessionId && !active.metadata.conversationForkFrom) {
        active.metadata = { ...active.metadata, conversationProviderSessionId: encodeHarnessSession(session.id, binding) };
      }
      if (session && (session.binding !== binding || session.mcpKey !== mcpKey || skillsChanged || !session.transport.alive)) {
        await this.close(session); this.sessions.delete(key); session = undefined;
      }
      session ??= await this.open(active, binding, settings);
      this.sessions.set(key, session);
      session.transport.onActivity = timeout.activity;
      session.timeout = timeout;
      if (controller.signal.aborted) throw controller.signal.reason;
      session.request = active; session.messages.clear(); session.tools.clear(); session.submitted = undefined;
      await this.select(session, active);
      if (controller.signal.aborted) throw controller.signal.reason;
      // Harness verifies the assembled persona before acknowledging a replacement.
      const language = active.conversationInstructions;
      const delivery = conversationInstructionDelivery(active.input, language, session.baseline);
      let message = delivery.input;
      const rulesChanged = active.ruleText !== session.ruleText;
      if (rulesChanged || (language && delivery.turnInstruction !== undefined && session.nativePersona)) {
        const preference = conversationInstructionDelivery(active.input, language, "install");
        const suffix = [active.ruleText, preference.nativeInstructions].filter(Boolean).join("\n\n");
        if (session.nativePersona && await session.transport.appendPersona(session.id, suffix, controller.signal)) {
          if (active.ruleText) session.ruleText = active.ruleText;
          else delete session.ruleText;
          session.baseline = conversationBaseline(language ?? { outputLanguage: null });
          message = active.input;
        } else if (active.ruleText || session.ruleText) {
          throw new Error("DeepSeek Harness could not apply conversation rules to the native system prompt.");
        } else {
          delete session.baseline;
          session.nativePersona = false;
        }
      }
      const sessionId = encodeHarnessSession(session.id, binding);
      if (session.baseline) request.metadata.onAgentSessionId?.("deepseek-harness", sessionId, session.baseline);
      else request.metadata.onAgentSessionId?.("deepseek-harness", sessionId);
      const current = session;
      // Publish the turn's result tool before the prompt so the model's first
      // request already carries it, and only where the call has a contract: a
      // conversation turn has none to submit against.
      const tool = active.contract ? harnessResultTool(active.contract.outputJsonSchema) : undefined;
      offeredResultTool = tool !== undefined;
      const visible = tool !== undefined && await session.transport.publishResultTool(tool, controller.signal, session.id);
      const nativeStructured = session.nativePersona && request.structuredInstruction &&
        await session.transport.appendPersona(session.id, request.structuredInstruction, controller.signal);
      if (controller.signal.aborted) throw controller.signal.reason;
      if (request.structuredInstruction) {
        message = structuredApiInput(request.input, nativeStructured ? undefined : request.structuredInstruction);
      }
      if (active.contract) {
        const instruction = visible ? "Submit the result through " + HARNESS_RESULT_TOOL + "." : harnessResultEnvelope(active.contract.outputJsonSchema);
        message += "\n\n" + instruction;
      }
      const media = await imageInput({ ...request, input: message }, session.transport.capabilities?.agentCapabilities?.promptCapabilities?.image === true);
      const turnInput = session.fresh ? bootstrappedConversationInput(request.metadata.conversationContext, media.text) : media.text;
      session.fresh = false;
      let abortListener: (() => void) | undefined;
      try {
        prompting = true;
        request.metadata.onTurnPhase?.("agent");
        const result = await Promise.race([
          // The turn watchdog handles total and idle limits. A fixed RPC timer
          // here would still terminate a long turn that is actively streaming.
          session.transport.wait(session.transport.connection.prompt({ sessionId: session.id, prompt: [{ type: "text", text: skillInput(session.skills, turnInput) }, ...media.images] }), 0),
          new Promise<never>((_, reject) => {
            abortListener = () => {
              void current.transport.connection.cancel({ sessionId: current.id }).catch(() => undefined);
              reject(controller.signal.reason instanceof Error ? controller.signal.reason : new ExecutionCancelledError());
            };
            controller.signal.addEventListener("abort", abortListener, { once: true });
            if (controller.signal.aborted) abortListener();
          })
        ]);
        if (result.stopReason === "cancelled") throw new ExecutionCancelledError();
        if (result.stopReason !== "end_turn") throw new Error(`Harness stopped before completion: ${result.stopReason}`);
        // A submission is the answer the model actually certified against the
        // contract, so it outranks whatever prose it wrote afterwards. The final
        // message is the fallback for a model that never called the tool.
        const text = session.submitted ?? [...session.messages.values()].at(-1)?.trim();
        if (!text) throw new Error("DeepSeek Harness returned no text response.");
        return text;
      } finally { prompting = false; if (abortListener) controller.signal.removeEventListener("abort", abortListener); }
    } catch (error) {
      if (session) { await this.close(session); this.sessions.delete(key); }
      throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
      timeout.dispose(); this.controllers.delete(controller); request.signal?.removeEventListener("abort", cancel);
      controller.signal.removeEventListener("abort", abortTransport);
      controller.abort();
      // Withdraw the tool with the turn: a leftover registration would offer the
      // next turn a contract Dext is no longer validating against. Awaited
      // because this session is usually closed right after, and a clear still in
      // flight would die with the socket; publishes and clears share one socket,
      // so the next turn's registration can never be overtaken by this one.
      if (offeredResultTool && session) await session.transport.publishResultTool(undefined).catch(() => false);
      if (session) { session.request = undefined; session.transport.onActivity = undefined; session.timeout = undefined; session.submitted = undefined; }
      if (session && !request.metadata.agentSessionId) { await this.close(session); this.sessions.delete(key); }
    }
  }

  private async close(session: Session): Promise<void> {
    try { if (session.transport.alive) await session.transport.wait(session.transport.connection.closeSession({ sessionId: session.id }), 1500); }
    catch { /* Shutdown also cancels work owned by this connection. */ }
    finally { await session.transport.close(); await session.policy.dispose(); await session.skills.dispose(); }
  }
  endSession(key: string): void {
    const session = this.sessions.get(key);
    if (session) { this.sessions.delete(key); void this.close(session).catch(() => undefined); }
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const controller of this.controllers) controller.abort(new ExecutionCancelledError());
    await Promise.allSettled([...this.queues.values()]);
    await Promise.allSettled([...this.sessions.values()].map((session) => this.close(session)));
    this.sessions.clear();
  }
}
