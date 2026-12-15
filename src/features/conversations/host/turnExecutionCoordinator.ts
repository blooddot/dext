import { randomBytes } from "node:crypto";
import type { WorktreeConflictScene } from "../../../platform/node/worktreeConflict.js";
import { requestWorktreeRepair, type WorktreeRepairProposal } from "./worktreeRepairAgent.js";
import type { AgentSelection } from "../../agents/contracts/agent.js";
import type { NativeConversationBaseline } from "../../../shared/contracts/conversationInstructions.js";
import type {
  AgentInputAnswers,
  AgentInputRequest,
  AgentStreamEvent,
  AgentWakeReport,
  InputExecutionResponse,
  McpProcessEvent,
  PlanExecutionOutcome,
  UiInteraction
} from "../../../shared/contracts/types.js";
import { DextRunError, ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";
import type {
  ConversationHistoryStore,
  DextHistoryRecord,
  DextHistorySession,
  ResourceSourceKind,
  TurnCommandSnapshot,
  TurnRecordContext
} from "../contracts/history.js";
import { recordProviderSession } from "../contracts/history.js";
import { splitCommandInput } from "../../workflow/contracts/skill.js";
import type {
  ActiveExecution,
  ConversationSessionPort,
  ExecutionSnapshot,
  TurnExecutionHost,
  TurnInteractionPort,
  TurnNotifier
} from "../contracts/execution.js";
import { readHistoryResponse } from "../domain/historyResponse.js";
import type { AgentEventStream } from "./agentEventStream.js";
import type { InteractionController } from "./interactionController.js";
import type { PlanController, PlanRunContext } from "./planController.js";
import { planTodoInstruction, stripPlanTodoProgress } from "../domain/planTodoProgress.js";
import { harnessPresetOrDefault } from "../../agents/domain/harnessPresetDefault.js";

/** A run Pi started on its own after the turn settled, for example because a
 * background subagent finished and woke it with the result. */
interface Wake {
  turnId: string; startedAt: number; label: string;
  worktree?: DextHistoryRecord["worktree"];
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
    const responseText = readHistoryResponse(turn)?.executions
      .map((execution) => execution.result.kind === "ask" || execution.result.kind === "plan" || execution.result.kind === "skill" || execution.result.kind === "agent" || execution.result.kind === "template"
        ? execution.result.text
        : JSON.stringify(execution.result))
      .filter(Boolean)
      .join("\n") || turn.output || (turn.error ? `[error] ${turn.error}` : "");
    const section = `User: ${turn.input}\nAssistant: ${responseText}`;
    if (length + section.length > 120_000) break;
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
  changedFiles?: (since: number, sessionId: string, turnId: string, written: readonly string[], worktree?: DextHistoryRecord["worktree"]) => Promise<string[] | undefined>;
  /** Called when no conversation is running any more. */
  onIdle?: () => Promise<void>;
}

export interface ExecuteTurnOptions {
  planPath?: string;
  executePlan?: boolean;
  /** Creation mode a resource draft was requested from. Defaults to describe. */
  resourceSource?: ResourceSourceKind;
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
  private agentWake(sessionId: string, report: AgentWakeReport, worktree?: DextHistoryRecord["worktree"]): void {
    if (!this.options.sessions.session(sessionId)) return;
    const wake = this.wakes.get(sessionId);
    if (report.state === "notice") {
      if (!wake) this.startWake(sessionId, wakeLabel(report.text), worktree);
      return;
    }
    // A late report after a stopped or dropped wake has nothing left to record.
    if (!wake) {
      if (report.state === "event") this.startWake(sessionId, "Background activity", worktree);
      return;
    }
    if (report.state === "event") { this.options.events.append(sessionId, wake.events, report.event); return; }
    void this.finishWake(sessionId, wake, report.text, report.error);
  }

  /** Starts the turn a wake run is recorded as. A user turn that is already
   * running consumes the wake's own frames, so it never starts twice.
   * shortcut: a wake that arrives while a turn record is still being written is
   * dropped; recording it needs a per-conversation wake queue. */
  private startWake(sessionId: string, label: string, worktree?: DextHistoryRecord["worktree"]): Wake | undefined {
    if (this.activeExecutions.has(sessionId)) return undefined;
    const wake: Wake = {
      turnId: randomBytes(12).toString("hex"), startedAt: Date.now(), label, events: [], controller: new AbortController(),
      ...(worktree ? { worktree } : {})
    };
    this.wakes.set(sessionId, wake);
    const snapshot: ExecutionSnapshot = {
      sessionId, turnId: wake.turnId, mode: "agent", source: label, startedAt: wake.startedAt,
      ...(worktree ? { worktree } : {})
    };
    this.activeExecutions.set(sessionId, { ...snapshot, controller: wake.controller, events: wake.events });
    // Both posts are best effort: the run itself is already in flight.
    void this.options.sessions.postConversationState().catch(() => undefined);
    void this.options.notifier.started(snapshot).catch(() => undefined);
    return wake;
  }

  private async finishWake(sessionId: string, wake: Wake, text: string, error?: string): Promise<void> {
    if (this.wakes.get(sessionId) !== wake) return; // Already settled.
    this.wakes.delete(sessionId);
    let saved: DextHistoryRecord | undefined;
    try {
      const session = this.options.sessions.session(sessionId);
      if (!session || (!error && !text.trim())) return;
      const changed = await this.options.changedFiles?.(wake.startedAt, sessionId, wake.turnId, writtenPaths(wake.events), wake.worktree);
      const turnContext: TurnRecordContext = {
        ...(session.initialSkillLoading ? { initialSkillLoading: session.initialSkillLoading } : {}),
        ...(wake.worktree ? { worktree: wake.worktree } : {}),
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

  uiInteraction(sessionId: string, turnId: string, events: AgentStreamEvent[]): UiInteraction {
    return this.options.interactions.uiInteraction(sessionId, turnId, (event) => this.options.events.append(sessionId, events, event));
  }

  requestAgentInput(sessionId: string, turnId: string, request: AgentInputRequest, signal: AbortSignal): Promise<AgentInputAnswers | null> {
    return this.options.interactions.requestAgentInput(sessionId, turnId, request, signal);
  }

  async resolveWorktreeConflict(session: DextHistorySession, scene: WorktreeConflictScene): Promise<WorktreeRepairProposal> {
    const sessionId = session.id;
    if (this.activeExecutions.has(sessionId)) throw new Error("Wait for this conversation's current Dext turn to finish.");
    if (!session.worktree || session.worktree.identity.gitDir !== scene.state.identity.gitDir || session.resource) {
      throw new Error("Choose a conversation bound to this worktree before resolving with AI.");
    }
    const selection = this.options.selection(sessionId);
    const profile = this.options.host.profiles().find((candidate) => candidate.id === selection.profileId);
    if (!profile) throw new Error("Choose an available Agent in the task conversation before resolving with AI.");
    const controller = new AbortController();
    const turnId = randomBytes(12).toString("hex");
    const isolatedSessionId = `${sessionId}:repair:${turnId}`;
    const worktree = Object.freeze({ identity: scene.state.identity, locked: true });
    const source = `Resolve Git conflicts in ${worktree.identity.root}`;
    const snapshot: ExecutionSnapshot = { sessionId, turnId, source, startedAt: Date.now(), mode: "ask", worktree };
    const events: AgentStreamEvent[] = [];
    const prior = conversationContext(session.turns);
    const publish = (event: AgentStreamEvent) => this.options.events.append(sessionId, events, event);
    const validateWorktree = async () => {
      if (!this.options.sessions.validateWorktree) throw new Error("This worktree cannot be validated by the current host.");
      await this.options.sessions.validateWorktree(worktree);
    };
    this.activeExecutions.set(sessionId, { ...snapshot, controller, events });
    let saved: DextHistoryRecord | undefined;
    try {
      await validateWorktree();
      await this.options.sessions.postConversationState();
      await this.options.notifier.started(snapshot);
      const proposal = await requestWorktreeRepair(scene, {
        signal: controller.signal, publish,
        requestInput: (request, signal) => this.requestAgentInput(sessionId, turnId, request, signal),
        ask: async (prompt) => {
          const response = await this.options.host.executeConversation("ask", prompt, {
            worktree, validateWorktree, agentSessionId: isolatedSessionId, agent: profile.id,
            model: selection.model ?? "", reasoningEffort: selection.reasoningEffort ?? "", speed: selection.speed ?? "",
            serviceTier: selection.serviceTier ?? "", agentPreset: harnessPresetOrDefault(selection.agentPreset),
            piPlugins: [], signal: controller.signal, onAgentEvent: publish,
            ...(prior ? { conversationContext: prior } : {}),
            requestAgentInput: (request, signal) => this.requestAgentInput(sessionId, turnId, request, signal),
            ui: this.uiInteraction(sessionId, turnId, events)
          }, { outputLanguage: null });
          const answer = response.executions.find((execution) => execution.result.kind === "ask")?.result;
          return answer?.kind === "ask" ? answer.text : "";
        }
      });
      const response = wakeResponse(source, proposal.summary, Date.now() - snapshot.startedAt);
      saved = await this.options.history.addSuccess(source, events, response, sessionId, "ask", turnId, { worktree });
      this.options.sessions.recordTurn(sessionId, saved);
      await this.options.notifier.executed(sessionId, turnId, response);
      const executedChecks = events.filter((event) => event.phase === "tool" && event.toolKind === "command" && event.done && event.title)
        .map((event) => ({ command: event.title!, output: event.text }));
      return { ...proposal, ...(executedChecks.length ? { executedChecks } : {}) };
    } catch (error) {
      const failure = controller.signal.aborted ? new Error("Worktree AI repair was stopped.") : error;
      saved = await this.options.history.addFailure(source, events, failure, sessionId, "ask", turnId, { worktree });
      this.options.sessions.recordTurn(sessionId, saved);
      await this.options.notifier.failed(sessionId, turnId, failure instanceof Error ? failure.message : String(failure));
      throw failure;
    } finally {
      this.options.host.endAgentSession?.(isolatedSessionId);
      this.options.events.flush();
      this.activeExecutions.delete(sessionId);
      this.options.interactions.clearTurn(sessionId, turnId);
      await this.options.sessions.postConversationState();
      await this.options.notifier.finished(sessionId, turnId, saved);
      if (!this.activeExecutions.size) await this.options.onIdle?.();
    }
  }

  async execute(session: DextHistorySession, mode: "agent" | "ask" | "plan" | "code", source: string, options: ExecuteTurnOptions = {}): Promise<void> {
    const { planPath, executePlan = false, resourceSource = "describe" } = options;
    const sessionId = session.id;
    if (session.resource) {
      mode = "ask";
      if (this.options.resourceBusy(sessionId)) throw new Error("Wait for the resource operation to finish.");
    }
    if (this.activeExecutions.has(sessionId)) {
      throw new Error("Wait for this conversation's current Dext turn to finish before running another one.");
    }
    const selection = this.options.selection(sessionId);
    const profile = this.options.host.profiles().find((candidate) => candidate.id === selection.profileId)
      ?? this.options.host.profiles()[0];
    // Skills and commands belong to a conversation turn, never to Code or a
    // resource draft. Resolve the command once so every Plan round sees the
    // same expanded instruction.
    const useConversationSkills = mode !== "code" && !session.resource;
    const conversationTurn = { outputLanguage: useConversationSkills ? this.options.host.outputLanguage() ?? null : null };
    const selectedSkills = useConversationSkills ? [...(selection.skills ?? [])] : [];
    // Pi packages are a provider capability rather than conversation content,
    // so Code and resource turns keep their own default (every installed one).
    const selectedPlugins = session.resource ? undefined : selection.piPlugins;
    let command: TurnCommandSnapshot | undefined;
    let commandInstruction: string | undefined;
    let taskSource = source;
    const events: AgentStreamEvent[] = [];
    const turnId = randomBytes(12).toString("hex");
    const executionPlanPath = executePlan ? planPath ?? session.activePlanPath : planPath;
    const controller = new AbortController();
    const startedAt = Date.now();
    const snapshot: ExecutionSnapshot = {
      sessionId, turnId, source, startedAt, mode,
      ...(executionPlanPath ? { planPath: executionPlanPath } : {}),
      ...(executePlan ? { executePlan: true } : {})
    };
    this.activeExecutions.set(sessionId, { ...snapshot, controller, events });
    let worktree: DextHistoryRecord["worktree"];
    let plan: PlanRunContext;
    try {
      if (useConversationSkills && this.options.host.resolveSkillCommand) {
        const invocation = splitCommandInput(source);
        if (invocation) {
          const resolve = this.options.host.resolveSkillCommand;
          const args = [invocation.commandId, selectedSkills, invocation.arguments, profile?.provider] as const;
          if (session.worktree) await this.options.sessions.validateWorktree?.(session.worktree);
          const resolved = await (session.worktree ? resolve(...args, session.worktree) : resolve(...args));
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
      controller.signal.throwIfAborted();
      plan = this.options.plans.startRun(session, taskSource, executePlan, executionPlanPath);
      worktree = await this.options.sessions.prepareWorktree?.(session, controller.signal);
      controller.signal.throwIfAborted();
      if (worktree) this.activeExecutions.set(sessionId, { ...snapshot, controller, events, worktree });
    } catch (error) {
      this.activeExecutions.delete(sessionId);
      throw error;
    }
    const { planRun, todoProgress, planExecution } = plan;
    await this.options.sessions.postConversationState();
    await this.options.notifier.started({ ...snapshot, ...(worktree ? { worktree } : {}) });
    let failed = false;
    let cancelled = false;
    let queuedPlan: { path: string; hash: string } | undefined;
    // Handed to `finished` so the live row can show its changed files.
    let saved: DextHistoryRecord | undefined;
    let outcome: PlanExecutionOutcome | undefined = planExecution?.planOutcome;
    let providerTurn: DextHistoryRecord["providerTurn"];
    const recordContext = async (): Promise<TurnRecordContext> => {
      const changed = await this.options.changedFiles?.(startedAt, sessionId, turnId, writtenPaths(events), worktree);
      return {
        ...planExecution,
        ...(providerTurn ? { providerTurn } : {}),
        ...(session.initialSkillLoading ? { initialSkillLoading: session.initialSkillLoading } : {}),
        ...(worktree ? { worktree } : {}),
        ...(selectedSkills.length ? { skills: selectedSkills } : {}),
        ...(command ? { command } : {}),
        ...(session.resource ? { resourceSource } : {}),
        // Empty means Git saw no file this turn touched: no diff to offer.
        ...(changed?.length ? { changedFiles: changed } : {})
      };
    };
    try {
      if (todoProgress) {
        const initial = todoProgress.initial();
        this.options.events.append(sessionId, events, initial);
      }
      const priorConversation = conversationContext(session.turns);
      // The turn this one follows decides whether the provider session still
      // holds Skill instructions that the current empty scope must withdraw.
      const priorSkills = Boolean(session.turns.at(-1)?.skills?.length);
      const metadata = {
        agentSessionId: sessionId,
        ...(worktree ? { worktree, validateWorktree: async () => {
          if (!this.options.sessions.validateWorktree) throw new Error("This worktree cannot be validated by the current host.");
          await this.options.sessions.validateWorktree(worktree);
        } } : {}),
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
        ...(selectedSkills.length ? { skills: selectedSkills } : {}),
        ...(useConversationSkills ? { skillLoading: selection.skillLoading ?? "every-turn" } as const : {}),
        ...(priorSkills ? { conversationPriorSkills: true } : {}),
        ...(selectedPlugins ? { piPlugins: selectedPlugins } : {}),
        ...(command && commandInstruction ? { commandInstruction, commandSkillId: command.skillId } : {}),
        ...(session.resource ? { resourceSource } : {}),
        agentPreset: harnessPresetOrDefault(selection.agentPreset),
        ...(mode === "code" ? { agentPermission: "full-access" as const } : {}),
        ...(mode === "code" ? { canQueuePlanExecution: true } : {}),
        ...(priorConversation ? { conversationContext: priorConversation } : {}),
        // The full section guide was already sent with the first Plan turn of
        // this conversation, so a later Plan turn only repeats the protocol.
        ...(mode === "plan" && session.turns.some((turn) => turn.mode === "plan") ? { planRuleDelivered: true } : {}),
        signal: controller.signal,
        ui: this.uiInteraction(sessionId, turnId, events),
        requestAgentInput: (request: AgentInputRequest, signal: AbortSignal) =>
          this.requestAgentInput(sessionId, turnId, request, signal),
        ...(mode === "plan" && executionPlanPath ? { planPath: executionPlanPath } : {}),
        ...(executePlan ? { executePlan: true } : {}),
        // Same parser as the comment channel: one source of truth for task state.
        ...(todoProgress ? { planTodo: (report: unknown) => {
          for (const update of todoProgress.consume({ id: "plan-tool", phase: "message", text: `<!-- dext-todo:${JSON.stringify(report)}-->` })) {
            if (update.phase === "todo") this.options.events.append(sessionId, events, update);
          }
        } } : {}),
        onAgentEvent: (event: AgentStreamEvent) => {
          planRun?.observe(event);
          const scoped = planRun ? { ...event, id: `plan-round-${planRun.rounds}:${event.id ?? "stream"}` } : event;
          // A normal turn has no plan to update, so a provider's own task list
          // would only freeze on its first snapshot: the Todo panel is Plan's.
          const updates = todoProgress ? todoProgress.consume(scoped) : event.phase === "todo" ? [] : [event];
          for (const update of updates) {
            this.options.events.append(sessionId, events, { ...update });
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
        onAgentWake: (report: AgentWakeReport) => this.agentWake(sessionId, report, worktree)
      };
      let response: InputExecutionResponse;
      let roundSource = todoProgress ? `${taskSource}\n\nCurrent host task state (takes precedence over the document's unchecked boxes):\n${planTodoInstruction(todoProgress.snapshot())}` : taskSource;
      for (;;) {
        if (controller.signal.aborted) throw new Error(session.resource ? "Resource generation stopped by user." : "Plan execution stopped by user.");
        planRun?.beginRound();
        const providerSession = profile ? session.providerSessions?.[profile.provider] : undefined;
        const forkFrom = providerSession ? undefined : profile ? session.forkProviderSessions?.[profile.provider] : undefined;
        // A branch may run on another backend or lose a displayed row before
        // its first native fork. Its original cut must stay fixed.
        const boundary = session.forkBoundary;
        const forkAt = forkFrom && boundary?.provider === profile?.provider && boundary?.sessionId === forkFrom ? boundary.id : undefined;
        providerTurn = undefined;
        const baseline = profile ? session.providerInstructionBaselines?.[profile.provider] : undefined;
        let acceptingEvents = true;
        const roundMetadata = { ...metadata,
          onAgentEvent: (event: AgentStreamEvent) => { if (acceptingEvents) metadata.onAgentEvent(event); },
          onMcpEvent: (event: McpProcessEvent) => { if (acceptingEvents) metadata.onMcpEvent(event); },
          onAgentSessionId: (provider: string, id: string, nativeBaseline?: NativeConversationBaseline) => {
            if (acceptingEvents) metadata.onAgentSessionId(provider, id, nativeBaseline);
          },
          ...(useConversationSkills && baseline && baseline.sessionId === (providerSession ?? forkFrom)
            ? { conversationInstructionBaseline: baseline } : {}),
          ...(providerSession ? { conversationProviderSessionId: providerSession } : {}),
          onAgentTurnId: (provider: string, nativeSessionId: string, id: string) => {
            if (acceptingEvents && id && provider === profile?.provider) providerTurn = { provider, sessionId: nativeSessionId, id };
          },
          ...(forkAt ? { conversationForkAt: forkAt } : {}),
          ...(forkFrom ? { conversationForkFrom: forkFrom } : {}) };
        if (planRun?.verifying) roundSource = planRun.prompt(taskSource);
        try {
          if (session.resource) {
            const generated = await this.options.host.draftResource(session.resource, roundSource, roundMetadata);
            if (controller.signal.aborted) throw new Error("Resource generation stopped by user.");
            session.resource = { ...session.resource, draft: generated.draft, saved: false };
            await this.options.sessions.saveResource(session);
            response = generated.response;
          } else {
            response = mode === "code"
              ? await this.options.host.executeInput(roundSource, roundMetadata)
              : await this.options.host.executeConversation(mode, roundSource, roundMetadata, conversationTurn);
          }
        } finally { acceptingEvents = false; }
        if (controller.signal.aborted) throw new Error(session.resource ? "Resource generation stopped by user." : "Plan execution stopped by user.");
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
        if (controller.signal.aborted) throw new Error(session.resource ? "Resource generation stopped by user." : "Plan execution stopped by user.");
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
        roundSource = planRun.prompt(taskSource, answers.join("\n"));
      }
      if (mode === "code") {
        const requests = response.executions.filter((execution) => execution.method.id === "executePlan");
        if (requests.length > 1) throw new Error("Only one Plan can be queued in a Code turn.");
        const request = requests[0];
        if (request) {
          const hash = request.invocation.arguments.find((argument) => argument.name === "planHash")?.value;
          if (request.result.kind !== "plan" || !request.result.planPath || typeof hash !== "string") throw new Error("Invalid Plan execution request.");
          queuedPlan = { path: request.result.planPath, hash };
        }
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
      const turn = await this.options.history.addFailure(source, events, error, sessionId, mode, turnId, await recordContext(), response);
      saved = turn;
      await this.options.sessions.saveProviderSessions(session);
      this.options.sessions.recordTurn(sessionId, turn);
      await this.options.sessions.postConversationState();
      await this.options.notifier.failed(sessionId, turnId, error instanceof Error ? error.message : String(error), planExecution?.planOutcome, response);
    } finally {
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
      if (worktree) await this.options.sessions.validateWorktree?.(worktree);
      await this.options.plans.build(queuedPlan.path, session, queuedPlan.hash, worktree);
    }
  }
}
