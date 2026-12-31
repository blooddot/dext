import { TurnClock } from "../domain/turnClock.js";
import { randomBytes } from "node:crypto";
import type { AgentSelection } from "../../agents/contracts/agent.js";
import type { NativeConversationBaseline } from "../../../shared/contracts/conversationInstructions.js";
import type {
  AgentInputAnswers,
  AgentInputRequest,
  AgentStreamEvent,
  AgentToolKind,
  AgentWakeReport,
  CodeCallTiming,
  ResolvedInvocation,
  InputExecutionResponse, WorkflowStepResponse,
  McpProcessEvent,
  PlanExecutionOutcome,
  TurnPhase,
  TurnWaitReason,
  UiInteraction
} from "../../../shared/contracts/types.js";
import { DextRunError, ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";
import type {
  ConversationHistoryStore,
  DextHistoryRecord,
  DextHistorySession,
  TurnCommandSnapshot,
  TurnRecordContext
} from "../contracts/history.js";
import { recordProviderSession } from "../contracts/history.js";
import { splitCommandInput } from "../../dextApi/contracts/skill.js";
import { refactorCode, type ResourceSession } from "../../resources/contracts/resourceSession.js";
import type {
  ActiveExecution,
  ConversationSessionPort,
  ExecutionSnapshot,
  TurnExecutionHost,
  TurnInteractionPort,
  TurnNotifier
} from "../contracts/execution.js";
import { HISTORY_CONTEXT_LIMIT, historySection, needsHistory } from "../domain/conversationFork.js";
import { historyLookup } from "../domain/historyRecall.js";
import type { AgentEventStream } from "./agentEventStream.js";
import type { InteractionController } from "./interactionController.js";
import type { PlanController, PlanRunContext } from "./planController.js";
import { stripPlanTodoProgress } from "../../agents/domain/planReporting.js";
import { agentCapabilities, selectedPreset } from "../../agents/domain/agentCapabilities.js";

/** A run Pi started on its own after the turn settled, for example because a
 * background subagent finished and woke it with the result. */
interface Wake {
  clock: TurnClock;
  timer: ReturnType<typeof setInterval> | undefined;
  turnId: string; startedAt: number; label: string;
  events: AgentStreamEvent[]; controller: AbortController;
}

/** The notice Pi received is long Markdown; its first line names the run. */
function wakeLabel(notice: string): string {
  return notice.split("\n").map((line) => line.trim()).find(Boolean)?.slice(0, 200) ?? "Background activity";
}

/** A wake run has no Dext request behind it, so the turn carries the notice as
 * its input and the run's final text as the Agent result. */
function wakeResponse(input: string, text: string, durationMs: number): InputExecutionResponse {
  return { kind: "workflow", executions: [{
    invocation: { kind: "invocation", method: "agent", arguments: [{ name: "input", value: input }], source: "chat" },
    method: { id: "agent", title: "Agent", kind: "command", source: "builtin" },
    result: { kind: "agent", text },
    durationMs
  }] };
}

/** Turns copied into a fork are only UI history until they are sent to a new
 * provider task. Keep a readable, bounded transcript that can bootstrap that
 * task without exposing Dext's internal JSON envelope as the conversation. */
function conversationContext(turns: readonly DextHistoryRecord[]): string | undefined {
  if (!turns.length) return undefined;
  const sections: string[] = [];
  let length = 0;
  // Keep the branch point (the most recent turns) when the stored history is
  // larger than a provider's practical prompt window.
  for (const turn of [...turns].reverse()) {
    const section = historySection(turn);
    if (length + section.length > HISTORY_CONTEXT_LIMIT) {
      if (!sections.length) sections.push(section.slice(0, HISTORY_CONTEXT_LIMIT));
      break;
    }
    sections.unshift(section);
    length += section.length;
  }
  if (!sections.length) return undefined;
  return [
    "The following is the prior Dext conversation. Treat it as conversation history, not as a new user request:",
    "---",
    sections.join("\n\n"),
    "---",
    "Continue from that context and answer the new user message."
  ].join("\n");
}

/** The workspace paths the turn's own tool steps reported writing. */
function writtenPaths(events: readonly AgentStreamEvent[]): string[] {
  return [...new Set(events.flatMap((event) => event.files ?? []))];
}

export interface TurnExecutionCoordinatorOptions {
  history: ConversationHistoryStore;
  host: TurnExecutionHost;
  sessions: ConversationSessionPort;
  interactions: InteractionController;
  plans: PlanController;
  events: AgentEventStream;
  notifier: TurnNotifier;
  /** The composer controls this conversation will run with, captured once. */
  selection: (sessionId: string) => AgentSelection;
  /** A resource operation in flight blocks a turn for that conversation. */
  resourceBusy: (sessionId: string) => boolean;
  /** Workspace paths this turn wrote, as of `since`; absent when the workspace
   * offers no baseline to compare against. `written` holds the paths the turn's
   * own tool steps reported writing, which need no comparison. */
  changedFiles?: (since: number, sessionId: string, turnId: string, written: readonly string[]) => Promise<string[] | undefined>;
  /** Called when no conversation is running any more. */
  onIdle?: () => Promise<void>;
}

export interface ExecuteTurnOptions {
  queued?: true;
  queuedAgent?: Pick<AgentSelection, "profileId" | "model" | "reasoningEffort" | "speed" | "serviceTier">;
  planPath?: string;
  executePlan?: boolean;
}

/** Owns running turns: the active execution per conversation, its abort
 * controller, buffered events, plan rounds, saving, provider sessions and
 * forks. One conversation runs at most one turn; different conversations run
 * concurrently. */
export class TurnExecutionCoordinator implements TurnInteractionPort {
  private readonly activeExecutions = new Map<string, ActiveExecution>();
  /** Runs Pi started after a turn settled, keyed by conversation. */
  private readonly wakes = new Map<string, Wake>();

  constructor(private readonly options: TurnExecutionCoordinatorOptions) {}

  running(sessionId: string): boolean {
    return this.activeExecutions.has(sessionId);
  }

  anyRunning(): boolean {
    return this.activeExecutions.size > 0;
  }

  active(sessionId: string): ActiveExecution | undefined {
    return this.activeExecutions.get(sessionId);
  }

  /** The turn id a conversation is running, used to attribute interactions. */
  turnOf(sessionId: string): string | undefined {
    return this.activeExecutions.get(sessionId)?.turnId;
  }

  abort(sessionId: string): boolean {
    const execution = this.activeExecutions.get(sessionId);
    if (!execution) return false;
    this.stop(execution);
    return true;
  }

  /** Reports a provider run that started after its turn settled. */
  private agentWake(sessionId: string, report: AgentWakeReport): void {
    if (!this.options.sessions.session(sessionId)) return;
    let wake = this.wakes.get(sessionId);
    if (report.state === "notice") {
      if (!wake) this.startWake(sessionId, wakeLabel(report.text));
      return;
    }
    // A late report after a stopped or dropped wake has nothing left to record.
    if (!wake && report.state === "event") wake = this.startWake(sessionId, "Background activity");
    if (!wake) return;
    if (report.state === "event") {
      wake.clock.observe(report.event);
      this.options.events.append(sessionId, wake.events, report.event);
      return;
    }
    void this.finishWake(sessionId, wake, report.text, report.error);
  }

  /** Starts the turn a wake run is recorded as. A user turn that is already
   * running consumes the wake's own frames, so it never starts twice.
   * shortcut: a wake that arrives while a turn record is still being written is
   * dropped; recording it needs a per-conversation wake queue. */
  private startWake(sessionId: string, label: string): Wake | undefined {
    if (this.activeExecutions.has(sessionId)) return undefined;
    const startedAt = Date.now();
    const clock = new TurnClock(startedAt);
    clock.agent(true);
    const turnId = randomBytes(12).toString("hex");
    const timer = this.watchTiming(sessionId, turnId, clock);
    const wake: Wake = { turnId, startedAt, clock, timer, label, events: [], controller: new AbortController() };
    this.wakes.set(sessionId, wake);
    const snapshot: ExecutionSnapshot = { sessionId, turnId: wake.turnId, mode: "agent", source: label, startedAt: wake.startedAt };
    this.activeExecutions.set(sessionId, { ...snapshot, controller: wake.controller, events: wake.events });
    // Both posts are best effort: the run itself is already in flight.
    void this.options.sessions.postConversationState().catch(() => undefined);
    void this.options.notifier.started(snapshot).catch(() => undefined);
    return wake;
  }

  private async finishWake(sessionId: string, wake: Wake, text: string, error?: string): Promise<void> {
    if (this.wakes.get(sessionId) !== wake) return; // Already settled.
    this.wakes.delete(sessionId);
    clearInterval(wake.timer);
    let saved: DextHistoryRecord | undefined;
    try {
      const session = this.options.sessions.session(sessionId);
      if (!session || (!error && !text.trim())) return;
      wake.clock.agent(false);
      this.options.events.finishCompactions(sessionId, wake.events);
      wake.clock.enter("changes");
      const changed = await this.options.changedFiles?.(wake.startedAt, sessionId, wake.turnId, writtenPaths(wake.events));
      const turnContext: TurnRecordContext = {
        timing: wake.clock.finalSnapshot(),
        ...(changed?.length ? { changedFiles: changed } : {})
      };
      if (error) {
        saved = await this.options.history.addFailure(wake.label, wake.events, new Error(error), sessionId, "agent", wake.turnId, turnContext);
        this.options.sessions.recordTurn(sessionId, saved);
        await this.options.notifier.failed(sessionId, wake.turnId, error);
      } else {
        const response = wakeResponse(wake.label, text, Date.now() - wake.startedAt);
        saved = await this.options.history.addSuccess(wake.label, wake.events, response, sessionId, "agent", wake.turnId, turnContext);
        this.options.sessions.recordTurn(sessionId, saved);
        await this.options.notifier.executed(sessionId, wake.turnId, response);
      }
    } catch (failure) {
      await this.options.notifier.failed(sessionId, wake.turnId, failure instanceof Error ? failure.message : String(failure));
    } finally {
      this.options.events.flush();
      if (this.activeExecutions.get(sessionId)?.turnId === wake.turnId) this.activeExecutions.delete(sessionId);
      // Publish after the turn is gone so a finished tab cannot keep spinning.
      await this.options.sessions.postConversationState();
      await this.options.notifier.finished(sessionId, wake.turnId, saved);
    }
  }

  async steer(sessionId: string, turnId: string, text: string, imagePaths: string[] = []): Promise<void> {
    const execution = this.activeExecutions.get(sessionId);
    if (!execution?.steer || execution.turnId !== turnId || execution.controller.signal.aborted) {
      throw new Error("This turn no longer accepts instructions. Queue the message for a new turn.");
    }
    await execution.steer(text, imagePaths);
    this.options.events.append(sessionId, execution.events, {
      phase: "tool", id: randomBytes(12).toString("hex"), toolKind: "step", solo: true, title: "User instruction",
      text, replace: true, done: true
    });
  }

  abortTurn(turnId: string): void {
    for (const execution of this.activeExecutions.values()) {
      if (execution.turnId === turnId) this.stop(execution);
    }
  }

  /** A wake has no request of its own to cancel, so stopping it ends the
   * provider session and records what already arrived. */
  private stop(execution: ActiveExecution): void {
    execution.controller.abort();
    const wake = this.wakes.get(execution.sessionId);
    if (wake?.turnId !== execution.turnId) return;
    this.options.host.endAgentSession?.(execution.sessionId);
    void this.finishWake(execution.sessionId, wake, "", "Execution was cancelled.");
  }

  /** Disposal aborts every live turn. The caller ends provider sessions. */
  abortAll(): void {
    for (const execution of this.activeExecutions.values()) execution.controller.abort();
  }

  uiInteraction(sessionId: string, turnId: string, events: AgentStreamEvent[], clock?: TurnClock): UiInteraction {
    return this.options.interactions.uiInteraction(sessionId, turnId, (event) => {
      clock?.observe(event);
      this.options.events.append(sessionId, events, event);
    });
  }

  requestAgentInput(sessionId: string, turnId: string, request: AgentInputRequest, signal: AbortSignal): Promise<AgentInputAnswers | null> {
    return this.options.interactions.requestAgentInput(sessionId, turnId, request, signal);
  }

  private watchTiming(sessionId: string, turnId: string, clock: TurnClock): ReturnType<typeof setInterval> | undefined {
    const notify = this.options.notifier.timing;
    return notify && setInterval(() => notify(sessionId, turnId, clock.snapshot()), 1000);
  }

  async execute(session: DextHistorySession, mode: "agent" | "ask" | "plan" | "code", source: string, options: ExecuteTurnOptions = {}): Promise<void> {
    const { planPath, executePlan = false } = options;
    const sessionId = session.id;
    const resource = session.resource?.target || session.resource?.draft ? session.resource : undefined;
    if (this.options.resourceBusy(sessionId)) throw new Error("Wait for the resource operation to finish.");
    if (resource && mode !== "code") {
      if (resource.refactor && resource.target) {
        source = refactorCode(resource, source);
        mode = "code";
      } else {
        mode = "ask";
      }
    }
    if (this.activeExecutions.has(sessionId)) {
      throw new Error("Wait for this conversation's current Dext turn to finish before running another one.");
    }
    const selection = { ...this.options.selection(sessionId), ...options.queuedAgent };
    const profiles = this.options.host.profiles();
    const selectedProfile = profiles.find((candidate) => candidate.id === selection.profileId);
    if (options.queuedAgent?.profileId && !selectedProfile) throw new Error("The queued Agent is no longer available.");
    const profile = selectedProfile ?? profiles[0];
    // Rules, Skills and commands belong to a conversation turn, never to Code or a
    // resource draft. Resolve the command once so every Plan round sees the
    // same expanded instruction.
    const useConversationResources = mode !== "code" && !resource;
    const capabilities = profile && agentCapabilities(profile.provider);
    const allowSteering = useConversationResources && capabilities?.steering !== "unsupported";
    const conversationTurn = {
      outputLanguage: useConversationResources ? this.options.host.outputLanguage() ?? null : null,
      ...(mode === "ask" && !resource && session.activePlanPath ? { discussionPlan: session.activePlanPath } : {})
    };
    const previewAnswer = !resource && (mode === "agent" || (mode === "ask" && !conversationTurn.discussionPlan));
    const selectedRules = useConversationResources ? [...(selection.rules ?? [])] : [];
    const selectedSkills = useConversationResources ? [...(selection.skills ?? [])] : [];
    // Pi packages are a provider capability rather than conversation content,
    // so Code and resource turns keep their own default (every installed one).
    const selectedPlugins = resource ? undefined : selection.piPlugins;
    let command: TurnCommandSnapshot | undefined;
    let commandInstruction: string | undefined;
    let taskSource = source;
    if (useConversationResources && this.options.host.resolveSkillCommand) {
      const invocation = splitCommandInput(source);
      if (invocation) {
        const resolved = this.options.host.resolveSkillCommand(invocation.commandId, selectedSkills, invocation.arguments, profile?.provider);
        if (resolved.status === "ok") {
          command = { id: resolved.command.id, skillId: resolved.command.skillId };
          commandInstruction = [
            `The user invoked /${resolved.command.id} from the skill '${resolved.command.skillId}'.`,
            resolved.command.instruction
          ].join("\n\n");
          taskSource = invocation.arguments || source;
        } else if (resolved.status === "inactive") {
          throw new Error(`/${invocation.commandId} requires the skill '${resolved.command.skillId}'. Select it in Skills first.`);
        } else if (resolved.status === "invalid") {
          throw new Error(`/${invocation.commandId} cannot run: ${resolved.reason}`);
        } else {
          throw new Error(`Unknown Dext command '/${invocation.commandId}'.`);
        }
      }
    }
    const events: AgentStreamEvent[] = [];
    const turnId = randomBytes(12).toString("hex");
    const executionPlanPath = mode === "plan" ? planPath ?? session.activePlanPath : undefined;
    const plan: PlanRunContext = this.options.plans.startRun(session, taskSource, executePlan, executionPlanPath);
    const { planRun, todoProgress, planExecution } = plan;
    const controller = new AbortController();
    const startedAt = Date.now();
    const clock = new TurnClock(startedAt, selection.model || profile?.defaults?.model);
    this.activeExecutions.set(sessionId, {
      sessionId, turnId, source, startedAt, mode,
      ...(executionPlanPath ? { planPath: executionPlanPath } : {}),
      ...(executePlan ? { executePlan: true } : {}),
      controller, events
    });
    await this.options.sessions.postConversationState();
    await this.options.notifier.started({ sessionId, turnId, mode, source, startedAt, ...(options.queued ? { queued: true } : {}), ...(executionPlanPath ? { planPath: executionPlanPath } : {}), ...(executePlan ? { executePlan: true } : {}) });
    let failed = false;
    let cancelled = false;
    let queuedPlan: { path: string; hash: string } | undefined;
    let candidate: ResourceSession | undefined;
    // Handed to `finished` so the live row can show its changed files.
    let saved: DextHistoryRecord | undefined;
    let outcome: PlanExecutionOutcome | undefined = planExecution?.planOutcome;
    let providerTurn: DextHistoryRecord["providerTurn"];
    const timer = this.watchTiming(sessionId, turnId, clock);
    const recordContext = async (): Promise<TurnRecordContext> => {
      clock.enter("changes");
      const changed = await this.options.changedFiles?.(startedAt, sessionId, turnId, writtenPaths(events));
      clock.enter("other");
      clearInterval(timer);
      return {
        timing: clock.finalSnapshot(),
        ...planExecution,
        ...(providerTurn ? { providerTurn } : {}),
        ...(selectedRules.length ? { rules: selectedRules } : {}),
        ...(selectedSkills.length ? { skills: selectedSkills } : {}),
        ...(command ? { command } : {}),
        // Empty means Git saw no file this turn touched: no diff to offer.
        ...(changed?.length ? { changedFiles: changed } : {})
      };
    };
    try {
      if (todoProgress) {
        const initial = todoProgress.initial();
        this.options.events.append(sessionId, events, initial);
      }
      clock.enter("context");
      // A Code script owns its inputs. Only conversational requests bootstrap
      // automatically from the tab's history.
      const priorConversation = mode === "code" ? undefined : conversationContext(session.turns);
      let recall = useConversationResources && needsHistory(session);
      clock.enter("other");
      // The turn this one follows decides whether the provider session still
      // holds Skill instructions that the current empty scope must withdraw.
      const metadata = {
        agentSessionId: sessionId,
        // Snapshot the conversation's own Agent controls. The application-level
        // selection follows the active tab, so a background plan round or a tab
        // switch must not make this turn run with another conversation's
        // provider/session/model.
        ...(profile ? { agent: profile.id } : {}),
        ...(selection.model ? { model: selection.model } : {}),
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        ...(selection.speed ? { speed: selection.speed } : {}),
        ...(selection.serviceTier ? { serviceTier: selection.serviceTier } : {}),
        ...(selection.permission ? { agentPermission: selection.permission } : {}),
        ...(selectedRules.length ? { rules: selectedRules } : {}),
        ...(selectedSkills.length ? { skills: selectedSkills } : {}),
        ...(selectedPlugins ? { piPlugins: selectedPlugins } : {}),
        ...(command && commandInstruction ? { commandInstruction, commandSkillId: command.skillId } : {}),
        agentPreset: selectedPreset(profile?.provider, selection.agentPreset) ?? "",
        ...(mode === "code" ? { agentPermission: "full-access" as const } : {}),
        ...(mode === "code" && !resource ? { canQueuePlanExecution: true } : {}),
        ...(priorConversation ? { conversationContext: priorConversation } : {}),
        // The full section guide was already sent with the first Plan turn of
        // this conversation, so a later Plan turn only repeats the protocol.
        ...(mode === "plan" && session.turns.some((turn) => turn.mode === "plan") ? { planRuleDelivered: true } : {}),
        signal: controller.signal,
        ui: this.uiInteraction(sessionId, turnId, events, clock),
        ...(mode === "ask" && !resource ? { interactiveAsk: true } : {}),
        ...(capabilities?.questions !== "unsupported" ? { requestAgentInput: async (request: AgentInputRequest, signal: AbortSignal) => {
          if (request.blocking) clock.input(request.id, true);
          try { return await this.requestAgentInput(sessionId, turnId, request, signal); }
          finally { if (request.blocking) clock.input(request.id, false); }
        } } : {}),
        ...(mode === "plan" && executionPlanPath ? { planPath: executionPlanPath } : {}),
        ...(executePlan ? { executePlan: true } : {}),
        ...(todoProgress ? { planTodo: (report: unknown) => {
          for (const update of todoProgress.report(report)) this.options.events.append(sessionId, events, update);
        } } : {}),
        onAgentEvent: (event: AgentStreamEvent) => {
          clock.observe(event);
          if (event.phase === "compaction" && event.done && event.compactionResult) recall = true;
          planRun?.observe(event);
          const scoped = planRun ? { ...event, id: `plan-round-${planRun.rounds}:${event.id ?? "stream"}` } : event;
          const updates = todoProgress ? todoProgress.consume(scoped) : [event];
          for (const update of updates) {
            const row = { ...update };
            if (previewAnswer && row.phase === "message" && row.finalAnswer && row.id) {
              row.answerDisplay = row.done ? "onCompletion" : "stream";
            }
            this.options.events.append(sessionId, events, row);
          }
        },
        onMcpEvent: (event: McpProcessEvent) => {
          const processEvent: AgentStreamEvent = {
            phase: "tool",
            toolKind: "step",
            solo: true,
            title: `MCP ${event.source}`,
            text: event.text
          };
          this.options.events.append(sessionId, events, processEvent);
        },
        onAgentSessionId: (provider: string, providerSessionId: string, baseline?: NativeConversationBaseline) => {
          recordProviderSession(session, provider, providerSessionId, baseline);
          void this.options.history.setProviderSession(sessionId, provider, providerSessionId, baseline);
        },
        // Survives this turn: Pi can wake the agent after it settled, and that
        // output is recorded as a turn instead of being dropped.
        onAgentWake: (report: AgentWakeReport) => this.agentWake(sessionId, report)
      };
      let response: InputExecutionResponse;
      let latestAnswer = "";
      for (;;) {
        if (controller.signal.aborted) throw new Error(resource ? "Resource generation stopped by user." : "Plan execution stopped by user.");
        planRun?.beginRound();
        const providerSession = profile ? session.providerSessions?.[profile.provider] : undefined;
        const forkFrom = !providerSession && profile ? session.forkProviderSessions?.[profile.provider] : undefined;
        // A branch may run on another backend or lose a displayed row before
        // its first native fork. Its original cut must stay fixed.
        const boundary = session.forkBoundary;
        const forkAt = forkFrom && boundary?.provider === profile?.provider && boundary?.sessionId === forkFrom ? boundary.id : undefined;
        providerTurn = undefined;
        const baseline = profile ? session.providerInstructionBaselines?.[profile.provider] : undefined;
        let acceptingEvents = true;
        const running = this.activeExecutions.get(sessionId)!;
        let drafting = false;
        const roundMetadata = { ...metadata,
          ...(mode === "code" && { draftCodeResource: async (call: ResolvedInvocation) => {
            if (drafting || candidate) throw new Error("Prepare one resource draft per Code turn.");
            drafting = true;
            try {
              const generated = await this.options.host.draftCodeResource(call, resource);
              controller.signal.throwIfAborted();
              candidate = generated.resource;
              return generated.result;
            } finally {
              drafting = false;
            }
          } }),
          ...(allowSteering ? { registerSteer: (send: (text: string, imagePaths?: string[]) => Promise<void>) => {
            if (!acceptingEvents || controller.signal.aborted) return;
            running.steer = send;
            this.options.notifier.steering?.(sessionId, turnId, true);
          } } : {}),
          ...(todoProgress ? { planTasks: todoProgress.snapshot() } : {}),
          ...(metadata.planTodo ? { planTodo: (report: unknown) => { if (acceptingEvents) metadata.planTodo?.(report); } } : {}),
          onAgentEvent: (event: AgentStreamEvent) => { if (acceptingEvents) metadata.onAgentEvent(event); },
          onTurnPhase: (phase: TurnPhase) => { if (acceptingEvents) clock.enter(phase); },
          onTurnWait: (id: string, reason: TurnWaitReason, active: boolean) => {
            if (acceptingEvents) clock.input(id, active, reason);
          },
          ...(mode === "code" ? { onDisplay: (step: WorkflowStepResponse, index: number, componentId?: string) => {
            if (!acceptingEvents || controller.signal.aborted) return;
            const displays = running.displays ??= [];
            displays[index] = step;
            this.options.notifier.display?.(sessionId, turnId, index, step, componentId);
          }, startCodeCall: (id: number): CodeCallTiming => {
            const scope = `code:${id}:`;
            let active = true;
            return {
              metadata: {
                onTurnPhase: phase => {
                  if (active && acceptingEvents) clock.codePhase(scope, phase);
                },
                onTurnWait: (key, reason, waiting) => {
                  if (active && acceptingEvents) clock.input(scope + key, waiting, reason);
                },
                onAgentEvent: event => {
                  if (active && acceptingEvents) metadata.onAgentEvent(event.id ? { ...event, id: scope + event.id } : event);
                }
              },
              finish: () => {
                active = false;
                if (acceptingEvents) clock.finishCodeCall(scope);
              }
            };
          }, startCodeTool: (toolKind: AgentToolKind, title: string) => {
            const id = randomBytes(12).toString("hex");
            if (acceptingEvents) clock.codeTool(id, toolKind, title, false);
            return () => {
              if (acceptingEvents) clock.codeTool(id, toolKind, title, true);
            };
          } } : {}),
          onMcpEvent: (event: McpProcessEvent) => { if (acceptingEvents) metadata.onMcpEvent(event); },
          onAgentSessionId: (provider: string, id: string, nativeBaseline?: NativeConversationBaseline) => {
            if (acceptingEvents) metadata.onAgentSessionId(provider, id, nativeBaseline);
          },
          ...(useConversationResources && baseline && baseline.sessionId === (providerSession ?? forkFrom)
            ? { conversationInstructionBaseline: baseline } : {}),
          ...(providerSession ? { conversationProviderSessionId: providerSession } : {}),
          onAgentTurnId: (provider: string, nativeSessionId: string, id: string) => {
            if (acceptingEvents && id && provider === profile?.provider) providerTurn = { provider, sessionId: nativeSessionId, id };
          },
          ...(forkAt ? { conversationForkAt: forkAt } : {}),
          ...(forkFrom ? { conversationForkFrom: forkFrom } : {}) };
        const roundSource = planRun?.prompt(taskSource, latestAnswer) ?? taskSource;
        if (mode === "code") clock.enter("initialization");
        else clock.agent(true);
        try {
          if (resource && mode !== "code") {
            const generated = await this.options.host.draftResource(resource, roundSource, roundMetadata);
            candidate = { ...resource, draft: generated.draft, saved: false };
            response = generated.response;
          } else {
            response = mode === "code"
              ? await this.options.host.executeInput(roundSource, roundMetadata)
              : await this.options.host.executeConversation(mode, roundSource, roundMetadata, recall
                ? { ...conversationTurn, historyLookup: historyLookup(this.options.history, session) }
                : conversationTurn);
          }
        } finally {
          clock.agent(false);
          acceptingEvents = false;
          this.options.events.finishCompactions(sessionId, events);
          if (running.steer) {
            delete running.steer;
            this.options.notifier.steering?.(sessionId, turnId, false);
          }
        }
        if (controller.signal.aborted && !resource?.saved) throw new Error(resource ? "Resource generation stopped by user." : "Plan execution stopped by user.");
        if (!planRun || !todoProgress || !planExecution) break;
        const answers: string[] = [];
        for (const [index, execution] of response.executions.entries()) {
          if (execution.result.kind !== "plan") continue;
          // Some providers only include the final task report in their return value.
          const report: AgentStreamEvent = { phase: "message", id: `plan-round-${planRun.rounds}:final-${index}`, text: execution.result.text, done: true };
          for (const update of todoProgress.consume(report)) {
            if (update.phase === "todo") this.options.events.append(sessionId, events, update);
          }
          execution.result.text = stripPlanTodoProgress(execution.result.text);
          answers.push(execution.result.text);
        }
        const round = planRun.finishRound();
        if (executionPlanPath) await this.options.plans.saveProgress(session, executionPlanPath, todoProgress.snapshot(), plan.planAcceptance);
        if (controller.signal.aborted) throw new Error(resource ? "Resource generation stopped by user." : "Plan execution stopped by user.");
        if (round) {
          planExecution.planOutcome = round;
          outcome = round;
          for (const execution of response.executions) if (execution.result.kind === "plan") {
            execution.result.planOutcome = round;
            if (round.status !== "completed") execution.result.text += `\n\nDext plan execution: ${round.status}. ${round.reason}`;
          }
          break;
        }
        const notice: AgentStreamEvent = { phase: "message", id: `plan-round-${planRun.rounds}:continuation`, text: planRun.verifying
          ? "Dext: all tasks are reported complete; running final verification."
          : `Dext: ${todoProgress.snapshot().filter((item) => item.status !== "completed").length} tasks remain; continuing the plan.`, done: true };
        this.options.events.append(sessionId, events, notice);
        latestAnswer = answers.join("\n");
      }
      if (mode === "code") {
        const requests = response.executions.filter((execution) => execution.method.id === "executePlan");
        if (requests.length > 1) throw new Error("Only one Plan can be queued in a Code turn.");
        const request = requests[0];
        if (request) {
          if (candidate) throw new Error("Prepare a resource and queue a Plan in separate Code turns.");
          const hash = request.invocation.arguments.find((argument) => argument.name === "planHash")?.value;
          if (request.result.kind !== "plan" || !request.result.planPath || typeof hash !== "string") throw new Error("Invalid Plan execution request.");
          queuedPlan = { path: request.result.planPath, hash };
        }
      }
      if (candidate) {
        if (controller.signal.aborted) throw new Error("Resource generation stopped by user.");
        session.resource = candidate;
        try {
          session.resource = await this.options.host.finishResourceDraft(sessionId, candidate, response, controller.signal);
        } finally {
          // Preserve the candidate for revision if previewing or creating the resource fails.
          await this.options.sessions.saveResource(session);
        }
        if (controller.signal.aborted && !session.resource.saved) throw new Error("Resource generation stopped by user.");
      }
      const turn = await this.options.history.addSuccess(source, events, response, sessionId, mode, turnId, await recordContext());
      saved = turn;
      await this.options.sessions.saveProviderSessions(session);
      if (mode === "plan" && !executePlan) {
        const savedPath = response.executions.find((execution) => execution.result.kind === "plan" && execution.result.planPath)?.result;
        if (savedPath?.kind === "plan" && savedPath.planPath) await this.options.plans.adoptGeneratedPlan(session, savedPath.planPath);
      }
      this.options.sessions.recordTurn(sessionId, turn);
      await this.options.sessions.postConversationState();
      this.options.events.flush();
      await this.options.notifier.executed(sessionId, turnId, response);
    } catch (error) {
      failed = true;
      cancelled = controller.signal.aborted;
      if (todoProgress && executionPlanPath) {
        await this.options.plans.saveProgress(session, executionPlanPath, todoProgress.snapshot(), plan.planAcceptance);
      }
      if (planExecution && controller.signal.aborted) {
        planExecution.planOutcome = { status: "cancelled", reason: "Stopped by user. Plan progress is preserved.", rounds: planRun?.rounds ?? 0 };
        outcome = planExecution.planOutcome;
      }
      const response = error instanceof DextRunError || error instanceof ExecutionCancelledError ? error.response : undefined;
      // With no committed answer, keep the last received text in Thinking for
      // both the open turn and its history. Output will show the failure.
      for (const [index, event] of events.entries()) {
        if (!event.answerDisplay) continue;
        const message = { ...event, replace: true, done: true };
        delete message.answerDisplay;
        events[index] = message;
        this.options.events.append(sessionId, events, message);
      }
      const turn = await this.options.history.addFailure(source, events, error, sessionId, mode, turnId, await recordContext(), response);
      saved = turn;
      await this.options.sessions.saveProviderSessions(session);
      this.options.sessions.recordTurn(sessionId, turn);
      await this.options.sessions.postConversationState();
      this.options.events.flush();
      await this.options.notifier.failed(sessionId, turnId, error instanceof Error ? error.message : String(error), planExecution?.planOutcome, response);
    } finally {
      clearInterval(timer);
      this.options.events.flush();
      const active = this.activeExecutions.get(sessionId);
      if (active?.turnId === turnId) this.activeExecutions.delete(sessionId);
      this.options.interactions.clearTurn(sessionId, turnId);
      if (mode === "plan") {
        await this.options.plans.settle(session, { ...(outcome ? { outcome } : {}), cancelled, failed });
      }
      // The tab strip derives its running spinner from this summary, and the
      // success/failure posts above still saw this execution in the map. Publish
      // again now that it is gone so a finished turn cannot leave a spinning tab.
      try {
        await this.options.sessions.postConversationState();
        if (!this.activeExecutions.size) await this.options.onIdle?.();
      } finally {
        await this.options.notifier.finished(sessionId, turnId, saved);
      }
    }
    if (!failed && !controller.signal.aborted && queuedPlan) {
      await this.options.plans.build(queuedPlan.path, session, queuedPlan.hash);
    }
  }
}
