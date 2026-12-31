import { layoutNodes } from "../../../shared/ui/components/liveComponents.js";
import type { ResourceSession } from "../../resources/contracts/resourceSession.js";
import { publicInteractionState } from "../presentation/uiInteractionPresentation.js";
import { normalizeHistoryResponse, turnSearchText } from "../domain/historyResponse.js";
import { compactAgentEvents } from "../domain/agentEventLog.js";
import type { AgentStreamEvent, AgentTodoItem, InputExecutionResponse, PlanAcceptanceItem } from "../../../shared/contracts/types.js";
import type { NativeConversationBaseline, ProviderInstructionBaseline } from "../../../shared/contracts/conversationInstructions.js";
import { normalizeInputReferenceSource } from "../../workspace/domain/fileReference.js";
import {
  DEFAULT_HISTORY_LIMITS,
  recordProviderSession,
  type ConversationHistoryStore,
  type DextHistoryLimits,
  type DextHistoryRecord,
  type DextHistorySession,
  type DextHistorySummary,
  type HistoryBackend,
  type ForkSource,
  type HistorySearchTurn,
  type HistorySpillPart,
  type SpillSource,
  type PlanStatus,
  type TurnRecordContext
} from "../contracts/history.js";
import { cleanForkAnswer, cleanForkTurn, removeHistoryRows } from "../domain/conversationFork.js";
import { truncateMiddle } from "../domain/truncation.js";

function bounded(value: string, limit: number, spill: HistorySpillPart[], source: SpillSource): string {
  if (value.length <= limit) return value;
  spill.push({ source, text: value });
  // Retry resends the saved input verbatim.
  return truncateMiddle(value, limit, source === "input" ? "" : undefined);
}

/** A turn lists the files it wrote, never their diff: 20 paths is enough for a
 * readable Changes view and one screen of History. */
const MAX_CHANGED_FILES = 20;

/** Cut like every other stored string, but never spilled: a path list is not
 * worth an overflow file. */
function boundedChangedFiles(paths: readonly string[], maxOutputLength: number): string[] {
  const limit = Math.min(maxOutputLength, 260);
  return paths.slice(0, MAX_CHANGED_FILES)
    .map((path) => truncateMiddle(path, limit, ""));
}

function serializeResponse(response: InputExecutionResponse, maxOutputLength: number): string {
  try {
    // The structured response already retains the full result for both renderers.
    return truncateMiddle(JSON.stringify(response, null, 2), maxOutputLength);
  } catch {
    return "Unable to serialize execution output.";
  }
}

/** Store final interaction states only. Drafts stay in Webview state; secrets
 * are removed defensively even when a provider supplies them in an event. */
function storedProcess(process: readonly AgentStreamEvent[], limit: number, spill: HistorySpillPart[]): AgentStreamEvent[] {
  process = compactAgentEvents(process);
  const last = new Map<string, number>();
  process.forEach((event, index) => {
    const id = event.uiInteraction ? `ui:${event.uiInteraction.requestId}` : event.userInput ? `agent:${event.userInput.id}` : undefined;
    if (id) last.set(id, index);
  });
  const rows: AgentStreamEvent[] = [];
  process.forEach((event, index) => {
    if (event.answerDisplay) return;
    const next = structuredClone(event);
    if (next.uiInteraction) {
      if (last.get(`ui:${next.uiInteraction.requestId}`) !== index) return;
      next.uiInteraction = publicInteractionState(next.uiInteraction);
      // Keep the selected conversation and action, never a second copy of its transcript.
      if (next.uiInteraction.form.componentId === "history-export-preview") {
        const form = next.uiInteraction.form;
        next.uiInteraction.form = { ...form, layout: form.layout?.filter(node => node.type === "Text") ?? [] };
      }
      delete next.uiInteraction.feedback;
      delete next.uiInteraction.fieldErrors;
      delete next.uiInteraction.fieldUpdates;
      delete next.uiInteraction.watchChanges;
      delete next.uiInteraction.watchEvents;
      delete next.uiInteraction.query;
      delete next.uiInteraction.layoutRevision;
      delete next.uiInteraction.componentUpdates;
      delete next.uiInteraction.resetRevision;
      delete next.uiInteraction.busy;
      if (next.uiInteraction.status === "waiting") next.uiInteraction.status = "closed";
      // A report needs its final validated layout to remain browsable. The preview limit
      // still applies to plain messages and legacy interactions without data views.
      const text = JSON.stringify(next.uiInteraction);
      const report = next.uiInteraction.form.layout && Array.from(layoutNodes(next.uiInteraction.form.layout)).some(node =>
        node.type === "Table" || (node.type === "List" && ("dataSource" in node || node.searchable || node.pagination)));
      if (text.length > limit && !report) {
        next.text = text;
        delete next.uiInteraction;
        next.phase = "message";
      }
    }
    if (next.userInput) {
      if (last.get(`agent:${next.userInput.id}`) !== index) return;
      if (next.userInput.status === "waiting") next.userInput.status = "dismissed";
      for (const question of next.userInput.questions) if (question.isSecret && next.userInput.answers) delete next.userInput.answers[question.id];
      const text = JSON.stringify(next.userInput);
      if (text.length > limit) {
        next.text = text;
        delete next.userInput;
        next.phase = "message";
      }
    }
    const visible = next.phase === "tool" || next.phase === "message" || next.phase === "reasoning";
    next.text = bounded(next.text, limit, spill, visible ? rows.length : "process");
    rows.push(next);
  });
  return rows;
}

/** Turns saved before reference storage changed still point at inline markers. */
function normalizeSession(session: DextHistorySession): DextHistorySession {
  return {
    ...session,
    turns: session.turns.map((turn) => ({
      ...turn,
      input: normalizeInputReferenceSource(turn.input),
      ...(turn.response ? { response: normalizeHistoryResponse(turn.response, turn.mode) } : {})
    }))
  };
}

export class DextHistoryStore implements ConversationHistoryStore {
  private mutation = Promise.resolve();

  /** Limits are read per write rather than captured once, so changing the
   * setting takes effect on the next turn instead of the next window. */
  constructor(
    private readonly backend: HistoryBackend,
    private readonly readLimits: () => DextHistoryLimits = () => DEFAULT_HISTORY_LIMITS
  ) {}

  private limits(): DextHistoryLimits {
    const { maxTurns, maxOutputLength } = this.readLimits();
    return {
      // 0 is the default and means "keep every turn"; only a negative or
      // non-integer value falls back.
      maxTurns: Number.isInteger(maxTurns) && maxTurns >= 0 ? maxTurns : DEFAULT_HISTORY_LIMITS.maxTurns,
      maxOutputLength: Number.isInteger(maxOutputLength) && maxOutputLength > 0
        ? maxOutputLength
        : DEFAULT_HISTORY_LIMITS.maxOutputLength
    };
  }

  /** Metadata only: History, the tab strip and titles never wait for a body. */
  summaries(includeArchived = false): DextHistorySummary[] {
    const all = this.backend.summaries();
    return includeArchived ? all : all.filter((summary) => !summary.archivedAt);
  }

  async session(sessionId: string): Promise<DextHistorySession | undefined> {
    return this.readSession(sessionId, new Set());
  }

  private async readSession(sessionId: string, seen: Set<string>): Promise<DextHistorySession | undefined> {
    const stored = await this.backend.read(sessionId);
    if (!stored) return undefined;
    const session = normalizeSession(stored);
    // Older compact forks flattened Code results into one agent message. Recover
    // only those rows in memory, leaving the saved branch and its IDs intact.
    const source = session.forkSource;
    if (!source || source.mode === "native") return session;
    const flattened = session.turns.filter(turn => turn.sourceTurnId && turn.mode === "code" && !turn.response?.steps);
    seen.add(sessionId);
    if (!flattened.length || seen.has(source.sessionId)) return session;
    const parent = await this.readSession(source.sessionId, seen).catch(() => undefined);
    if (!parent) return session;
    const originals = new Map(parent.turns.map(turn => [turn.id, turn]));
    for (const turn of flattened) {
      const original = originals.get(turn.sourceTurnId!);
      if (original?.mode === "code") Object.assign(turn, cleanForkAnswer(original));
    }
    return session;
  }

  async searchTurns(sessionId: string): Promise<HistorySearchTurn[]> {
    if (this.backend.searchTurns) return this.backend.searchTurns(sessionId);
    const session = await this.session(sessionId);
    return session?.turns.map(turn => ({ id: turn.id, content: turnSearchText(turn) })) ?? [];
  }

  referencedAttachments(): Promise<ReadonlySet<string>> {
    return this.mutate(() => this.backend.referencedAttachments());
  }

  async sessions(includeArchived = false): Promise<DextHistorySession[]> {
    const sessions: DextHistorySession[] = [];
    for (const summary of this.summaries(includeArchived)) {
      const session = await this.session(summary.id);
      if (session) sessions.push(session);
    }
    return sessions;
  }

  private summary(sessionId: string): DextHistorySummary | undefined {
    const summary = this.backend.summaries().find((item) => item.id === sessionId);
    return summary ? structuredClone(summary) : undefined;
  }

  async setArchived(sessionId: string, archived: boolean): Promise<boolean> {
    return this.mutate(async () => {
      const summary = this.summary(sessionId);
      if (!summary) return false;
      if (archived) summary.archivedAt ??= Date.now();
      else delete summary.archivedAt;
      await this.backend.writeMeta(summary);
      return true;
    });
  }

  async remove(sessionId: string): Promise<void> {
    await this.mutate(() => this.backend.remove(sessionId));
  }

  async updateResourceContext(sessionId: string, resource: ResourceSession): Promise<void> {
    await this.mutate(async () => {
      const summary = this.summary(sessionId) ?? { id: sessionId, createdAt: Date.now(), updatedAt: Date.now(), turnCount: 0 };
      summary.resource = structuredClone(resource);
      await this.backend.writeMeta(summary, resource);
    });
  }

  async updatePlanContext(sessionId: string, activePlanPath: string | undefined, planStatus: PlanStatus): Promise<void> {
    await this.mutate(async () => {
      const summary = this.summary(sessionId);
      if (!summary) return;
      if (activePlanPath) summary.activePlanPath = activePlanPath;
      else delete summary.activePlanPath;
      summary.planStatus = planStatus;
      await this.backend.writeMeta(summary);
    });
  }

  async updatePlanProgress(sessionId: string, path: string, todos: readonly AgentTodoItem[], acceptance?: readonly PlanAcceptanceItem[]): Promise<void> {
    await this.mutate(async () => {
      const summary = this.summary(sessionId)
        ?? { id: sessionId, createdAt: Date.now(), updatedAt: Date.now(), turnCount: 0, activePlanPath: path, planStatus: "running" as const };
      // A round only writes tasks. Keeping the stored acceptance unless this call
      // carries one is what stops a running turn from erasing a user's clicks.
      const kept = acceptance ?? summary.planProgress?.acceptance;
      summary.planProgress = {
        path, todos: todos.map((item) => ({ ...item })),
        ...(kept ? { acceptance: kept.map((item) => ({ ...item })) } : {})
      };
      await this.backend.writeMeta(summary);
    });
  }

  /** Remove a Dext record, without modifying the CLI transcript. Keep an empty
   * conversation if it owns provider bindings so reload can still resume it. */
  async removeTurn(sessionId: string, turnId: string, providerSessions?: Readonly<Record<string, string>>): Promise<boolean> {
    return this.mutate(async () => {
      const session = await this.backend.read(sessionId);
      if (!session) return false;
      const index = session.turns.findIndex((turn) => turn.id === turnId);
      if (index === -1) return false;
      if (providerSessions && Object.keys(providerSessions).length) {
        session.providerSessions = { ...session.providerSessions, ...providerSessions };
      }
      removeHistoryRows(session, index, 1);
      if (!session.resource && !session.turns.length && !Object.keys(session.providerSessions ?? {}).length
        && !Object.keys(session.forkProviderSessions ?? {}).length) {
        await this.backend.remove(sessionId);
      } else {
        if (session.turns.length) {
          session.createdAt = session.turns[0]!.createdAt;
          session.updatedAt = session.turns.at(-1)!.createdAt;
        }
        await this.backend.writeTurns(session);
      }
      return true;
    });
  }

  // A fork copies turns into a conversation of its own so that continuing it
  // never appends to the conversation it came from.
  async fork(
    turns: readonly DextHistoryRecord[],
    providerSessions?: Readonly<Record<string, string>>,
    providerInstructionBaselines?: Readonly<Record<string, ProviderInstructionBaseline>>,
    source?: ForkSource
  ): Promise<DextHistorySession> {
    return this.mutate(async () => {
      const createdAt = Date.now();
      const compact = source && source.mode !== "native";
      const boundary = compact ? undefined : turns.at(-1)?.providerTurn;
      const session: DextHistorySession = {
        ...(source ? { forkSource: source } : {}),
        ...(boundary && providerSessions?.[boundary.provider] === boundary.sessionId ? { forkBoundary: { ...boundary } } : {}),
        id: `fork-${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt,
        updatedAt: createdAt,
        turns: turns.map((turn, index) => ({
          ...(compact ? cleanForkTurn(turn) : turn),
          ...(source ? { sourceTurnId: turn.id } : {}),
          id: `${createdAt}-${index}-${Math.random().toString(36).slice(2, 8)}`
        })),
        ...(!compact && providerSessions && Object.keys(providerSessions).length
          ? { forkProviderSessions: { ...providerSessions } }
          : {}),
        ...(!compact && providerInstructionBaselines && Object.keys(providerInstructionBaselines).length
          ? { providerInstructionBaselines: { ...providerInstructionBaselines } } : {})
      };
      await this.backend.writeTurns(session);
      return session;
    });
  }

  async setProviderSession(sessionId: string, provider: string, providerSessionId: string, baseline?: NativeConversationBaseline): Promise<void> {
    await this.mutate(async () => {
      const summary = this.summary(sessionId);
      if (!summary) return;
      recordProviderSession(summary, provider, providerSessionId, baseline);
      await this.backend.writeMeta(summary);
    });
  }

  spillPath(sessionId: string, turnId: string): string | undefined {
    return this.backend.summaries().find((summary) => summary.id === sessionId)?.spills?.[turnId];
  }

  async addSuccess(
    input: string,
    process: readonly AgentStreamEvent[],
    response: InputExecutionResponse,
    sessionId?: string,
    mode?: DextHistoryRecord["mode"],
    turnId?: string,
    turnContext?: TurnRecordContext
  ): Promise<DextHistoryRecord> {
    const { maxOutputLength } = this.limits();
    const spill: HistorySpillPart[] = [];
    return this.add({
      input: bounded(input, maxOutputLength, spill, "input"),
      process: storedProcess(process, maxOutputLength, spill),
      output: serializeResponse(response, maxOutputLength),
      ...(mode ? { mode } : {}),
      ...turnContext,
      response
    }, sessionId, turnId, spill);
  }

  async addFailure(
    input: string,
    process: readonly AgentStreamEvent[],
    error: unknown,
    sessionId?: string,
    mode?: DextHistoryRecord["mode"],
    turnId?: string,
    turnContext?: TurnRecordContext,
    response?: InputExecutionResponse
  ): Promise<DextHistoryRecord> {
    const message = error instanceof Error ? error.message : String(error);
    const { maxOutputLength } = this.limits();
    const spill: HistorySpillPart[] = [];
    return this.add({
      input: bounded(input, maxOutputLength, spill, "input"),
      process: storedProcess(process, maxOutputLength, spill),
      output: response ? serializeResponse(response, maxOutputLength) : "",
      ...(mode ? { mode } : {}),
      ...turnContext,
      error: bounded(message, maxOutputLength, spill, "error"),
      ...(response ? { response } : {})
    }, sessionId, turnId, spill);
  }

  private async add(
    record: Omit<DextHistoryRecord, "id" | "createdAt">,
    requestedSessionId?: string,
    requestedTurnId?: string,
    spill: readonly HistorySpillPart[] = []
  ): Promise<DextHistoryRecord> {
    return this.mutate(async () => {
      const createdAt = Date.now();
      const { maxOutputLength } = this.limits();
      const turn: DextHistoryRecord = {
        ...record,
        ...(record.changedFiles ? { changedFiles: boundedChangedFiles(record.changedFiles, maxOutputLength) } : {}),
        id: requestedTurnId ?? `${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt
      };
      // A failed overflow write must never cost the turn: the clipped text stays.
      const overflow = spill.length ? await this.backend.writeSpill?.(spill) : undefined;
      if (overflow) {
        turn.spillPath = overflow.path;
        turn.spillLines = overflow.lines;
      }
      await this.backend.appendTurn(requestedSessionId ?? `single-${turn.id}`, turn);
      await this.trim();
      return turn;
    });
  }

  /** `maxTurns: 0` keeps every turn. A positive limit drops the oldest turns
   * across all conversations, dropping a conversation once it runs out. */
  private async trim(): Promise<void> {
    const maxTurns = this.limits().maxTurns;
    if (maxTurns <= 0) return;
    const summaries = this.backend.summaries();
    let total = summaries.reduce((count, summary) => count + summary.turnCount, 0);
    for (const summary of summaries) {
      if (total <= maxTurns) return;
      if (!summary.turnCount) continue;
      const session = await this.backend.read(summary.id);
      if (!session) {
        await this.backend.remove(summary.id);
        continue;
      }
      const drop = Math.min(session.turns.length, total - maxTurns);
      removeHistoryRows(session, 0, drop);
      const turns = session.turns;
      total -= drop;
      if (!turns.length) await this.backend.remove(summary.id);
      else await this.backend.writeTurns({ ...session, turns, createdAt: turns[0]!.createdAt });
    }
  }

  /** Agent work may finish in parallel, but the index is a whole-file write.
   * Queue only that short read/modify/write section so one completed
   * conversation cannot overwrite another. */
  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      // Another window's committed metadata must be seen before this one
      // rewrites the index over it.
      await this.backend.refresh();
      return operation();
    };
    const result = this.mutation.then(run, run);
    this.mutation = result.then(() => undefined, () => undefined);
    return result;
  }
}
