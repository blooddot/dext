import type { ResourceDocument, ResourceSession, ResourceTarget } from "../../resources/contracts/resourceSession.js";
import type { AgentStreamEvent, TurnTiming, AgentTodoItem, InputExecutionResponse, PlanAcceptanceItem, PlanExecutionOutcome } from "../../../shared/contracts/types.js";
import type { NativeConversationBaseline, ProviderInstructionBaseline } from "../../../shared/contracts/conversationInstructions.js";

/** Persisted conversation shape. This contract is safe to import from the
 * browser bundle: it has no VS Code, filesystem or timer dependency. */

export const TRANSCRIPT_PAGE_SIZE = 48;

export interface DextHistoryLimits {
  /** Turns kept across all conversations. The oldest are dropped first.
   * `0` keeps every turn: nothing is trimmed. */
  maxTurns: number;
  /** Characters kept per stored string before it is truncated. */
  maxOutputLength: number;
}

/** 64k mirrors the CLI harnesses (dsh 64 KB, Pi 50 KB): a turn that needs more
 * is spilled to a file, not carried through the extension host. `maxTurns: 0`
 * matches Codex and Claude: history is kept until the user deletes it. */
export const DEFAULT_HISTORY_LIMITS: DextHistoryLimits = { maxTurns: 0, maxOutputLength: 64_000 };

export type PlanStatus = "new" | "active" | "running" | "completed" | "failed";

/** The one progress record per conversation: Agent-owned tasks drive completion,
 * user-owned acceptance only records what the user has confirmed. */
export interface PlanProgress {
  path: string;
  todos: AgentTodoItem[];
  acceptance?: PlanAcceptanceItem[];
}

/** A `/command` invocation captured with the turn so retry and audit can show
 * what template ran without re-resolving it against a changed skill set. */
export interface TurnCommandSnapshot {
  id: string;
  skillId: string;
}

export type ResourceSourceKind = "describe" | "import";

export type SpillSource = "input" | "error" | "process" | number;
export type SpillLines = Partial<Record<SpillSource, number>>;

export interface HistorySpillPart {
  source: SpillSource;
  text: string;
}

export interface DextHistoryRecord {
  sourceTurnId?: string;
  /** Completed provider boundary for an exact branch, independent of Dext's row ID. */
  providerTurn?: { provider: string; sessionId: string; id: string };
  id: string;
  /** Optional display name; the original input remains unchanged. */
  title?: string;
  createdAt: number;
  input: string;
  process: AgentStreamEvent[];
  output: string;
  /** The mode the turn ran in, so that retrying it reproduces the same run.
   * Absent on turns recorded before Dext started tracking it. */
  mode?: "agent" | "ask" | "plan" | "code";
  /** Preserve Plan execution presentation even when a run fails without a response. */
  executePlan?: boolean;
  planPath?: string;
  planOutcome?: PlanExecutionOutcome;
  response?: InputExecutionResponse;
  error?: string;
  /** File holding the text this turn's truncation removed, opened on demand. */
  spillPath?: string;
  /** Zero-based lines in the overflow file. Numeric keys identify stored Process rows. */
  spillLines?: SpillLines;
  /** Skills that were enabled for this turn. */
  skills?: string[];
  /** Scope-qualified rule paths in selection order. */
  rules?: string[];
  /** The command this turn invoked, if any. */
  command?: TurnCommandSnapshot;
  /** Which creation mode produced a resource draft. */
  resourceSource?: ResourceSourceKind;
  /** Workspace-relative paths this turn wrote, bounded; no diff content. */
  changedFiles?: string[];
  timing?: TurnTiming;
}

/** The Plan context fields a turn stores with its record. */
export type TurnPlanContext = Pick<DextHistoryRecord, "executePlan" | "planPath" | "planOutcome">;

/** Everything the coordinator records beside a turn's result. */
export type TurnRecordContext = TurnPlanContext
  & Pick<DextHistoryRecord, "skills" | "rules" | "command" | "resourceSource" | "changedFiles" | "providerTurn" | "timing">;

export interface ForkSource {
  sessionId: string;
  turnId: string;
  mode: "native" | "clean" | "selective";
  recall: boolean;
}

export interface DextHistorySession {
  /** Remains set if the turn that reported compaction was deleted or trimmed. */
  priorCompaction?: true;
  forkSource?: ForkSource;
  id: string;
  createdAt: number;
  updatedAt: number;
  turns: DextHistoryRecord[];
  /** Provider-owned session ids, keyed by provider name, used for native
   * resume/fork operations. */
  providerSessions?: Record<string, string>;
  /** Provider session ids from the source conversation. A child consumes the
   * matching entry when its first turn is sent. */
  forkProviderSessions?: Record<string, string>;
  forkBoundary?: DextHistoryRecord["providerTurn"];
  /** Verified native instruction state, tied to the current or fork session ID. */
  providerInstructionBaselines?: Record<string, ProviderInstructionBaseline>;
  /** Explicit Plan target and lifecycle, kept with the conversation tab. */
  resource?: ResourceSession;
  activePlanPath?: string;
  planStatus?: PlanStatus;
  planProgress?: PlanProgress;
  /** Archived conversations remain available but are hidden from the default history view. */
  archivedAt?: number;
}

/** The index keeps what a tab and a title need. The resource document itself is
 * stored beside the conversation body, so one large draft cannot make every
 * history write rewrite megabytes. */
export type ResourceSessionRef = Pick<ResourceSession, "type" | "scope" | "saved" | "created" | "origin"> & {
  target?: Pick<ResourceTarget, "name" | "path">;
  draft?: Pick<ResourceDocument, "name">;
};

/** One conversation's metadata. Listing, tabs and titles read only this, so
 * rendering History never parses a conversation body. */
export interface DextHistorySummary {
  priorCompaction?: true;
  forkSource?: ForkSource;
  id: string;
  createdAt: number;
  updatedAt: number;
  turnCount: number;
  /** Changes when saved turn contents are replaced, even when updatedAt stays the same. */
  contentVersion?: string;
  /** The first turn's input, kept so a conversation has a title without
   * reading its body. */
  firstInput?: string;
  archivedAt?: number;
  resource?: ResourceSessionRef;
  activePlanPath?: string;
  planStatus?: PlanStatus;
  planProgress?: PlanProgress;
  providerSessions?: Record<string, string>;
  forkProviderSessions?: Record<string, string>;
  forkBoundary?: DextHistoryRecord["providerTurn"];
  providerInstructionBaselines?: Record<string, ProviderInstructionBaseline>;
  /** Where each turn's truncated text was spilled, keyed by turn id. Kept in
   * the index so pruning overflow never has to read a body. */
  spills?: Record<string, string>;
}

export function recordProviderSession(
  state: Pick<DextHistorySummary, "providerSessions" | "providerInstructionBaselines">,
  provider: string,
  sessionId: string,
  baseline?: NativeConversationBaseline
): void {
  state.providerSessions = { ...state.providerSessions, [provider]: sessionId };
  const prior = state.providerInstructionBaselines?.[provider];
  if (baseline) {
    state.providerInstructionBaselines = { ...state.providerInstructionBaselines, [provider]: { ...baseline, sessionId } };
  } else if (prior && prior.sessionId !== sessionId) {
    const baselines = { ...state.providerInstructionBaselines };
    delete baselines[provider];
    if (Object.keys(baselines).length) state.providerInstructionBaselines = baselines;
    else delete state.providerInstructionBaselines;
  }
}

export interface HistorySearchTurn { id: string; content: string }
export interface HistorySearchHit { turnId: string; number: number; snippet: string }

/** The two-tier persistence the store sits on: an index of summaries that is
 * loaded whole, and one body per conversation that is read on demand. */
export interface HistoryBackend {
  referencedAttachments(): Promise<ReadonlySet<string>>;
  /** Every conversation's metadata, in creation order. Synchronous: the index
   * is the only thing an activation reads. */
  summaries(): DextHistorySummary[];
  read(sessionId: string): Promise<DextHistorySession | undefined>;
  searchTurns?(sessionId: string): Promise<HistorySearchTurn[]>;
  /** Appends one turn to a conversation, creating it when absent. */
  appendTurn(sessionId: string, turn: DextHistoryRecord): Promise<void>;
  /** Replaces a conversation's turns and its summary. */
  writeTurns(session: DextHistorySession): Promise<void>;
  /** Rewrites one conversation's metadata and leaves its body alone. */
  writeMeta(summary: DextHistorySummary, resource?: ResourceSession): Promise<void>;
  remove(sessionId: string): Promise<void>;
  setOrder(order: readonly string[]): Promise<void>;
  /** Re-reads what another window may have committed since this one loaded. */
  refresh(): Promise<void>;
  /** Writes removed text and returns where it went. */
  writeSpill?(parts: readonly HistorySpillPart[]): Promise<{ path: string; lines: SpillLines } | undefined>;
}

/** An index entry and a conversation body are two views of one conversation;
 * these two helpers are the only converters, so the index cannot drift into a
 * different shape from the body. */
export function historySummaryOf(session: DextHistorySession): DextHistorySummary {
  const spills: Record<string, string> = {};
  for (const turn of session.turns) if (turn.spillPath) spills[turn.id] = turn.spillPath;
  return {
    id: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turnCount: session.turns.length,
    ...(session.turns[0] ? { firstInput: session.turns[0].input } : {}),
    ...(session.archivedAt !== undefined ? { archivedAt: session.archivedAt } : {}),
    ...(session.resource ? { resource: session.resource } : {}),
    ...(session.activePlanPath !== undefined ? { activePlanPath: session.activePlanPath } : {}),
    ...(session.planStatus !== undefined ? { planStatus: session.planStatus } : {}),
    ...(session.planProgress ? { planProgress: session.planProgress } : {}),
    ...(session.providerSessions ? { providerSessions: session.providerSessions } : {}),
    ...(session.priorCompaction ? { priorCompaction: true as const } : {}),
    ...(session.forkSource ? { forkSource: session.forkSource } : {}),
    ...(session.forkBoundary ? { forkBoundary: session.forkBoundary } : {}),
    ...(session.forkProviderSessions ? { forkProviderSessions: session.forkProviderSessions } : {}),
    ...(session.providerInstructionBaselines ? { providerInstructionBaselines: session.providerInstructionBaselines } : {}),
    ...(Object.keys(spills).length ? { spills } : {})
  };
}

export function historySessionOf(summary: DextHistorySummary, turns: readonly DextHistoryRecord[], resource?: ResourceSession): DextHistorySession {
  // Without the stored document, the index's name-only entry stands in; that is
  // all a reader needs until the resource is chosen again.
  const sessionResource = resource ?? summary.resource as ResourceSession | undefined;
  return {
    id: summary.id,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    turns: [...turns],
    ...(sessionResource ? { resource: sessionResource } : {}),
    ...(summary.activePlanPath !== undefined ? { activePlanPath: summary.activePlanPath } : {}),
    ...(summary.planStatus !== undefined ? { planStatus: summary.planStatus } : {}),
    ...(summary.planProgress ? { planProgress: summary.planProgress } : {}),
    ...(summary.providerSessions ? { providerSessions: summary.providerSessions } : {}),
    ...(summary.priorCompaction ? { priorCompaction: true as const } : {}),
    ...(summary.forkSource ? { forkSource: summary.forkSource } : {}),
    ...(summary.forkBoundary ? { forkBoundary: summary.forkBoundary } : {}),
    ...(summary.forkProviderSessions ? { forkProviderSessions: summary.forkProviderSessions } : {}),
    ...(summary.providerInstructionBaselines ? { providerInstructionBaselines: summary.providerInstructionBaselines } : {}),
    ...(summary.archivedAt !== undefined ? { archivedAt: summary.archivedAt } : {})
  };
}

/** Older history kept flat one-turn records; each becomes a conversation. */
export function legacyHistorySession(item: DextHistoryRecord | DextHistorySession): DextHistorySession {
  return "turns" in item
    ? item
    : { id: `legacy-${item.id}`, createdAt: item.createdAt, updatedAt: item.createdAt, turns: [item] };
}

/** The persistence capabilities a conversation controller needs. The host store
 * implements it; tests and the coordinator depend only on this shape. */
export interface ConversationHistoryStore {
  referencedAttachments(): Promise<ReadonlySet<string>>;
  searchTurns(sessionId: string): Promise<HistorySearchTurn[]>;
  summaries(includeArchived?: boolean): DextHistorySummary[];
  session(sessionId: string): Promise<DextHistorySession | undefined>;
  sessions(includeArchived?: boolean): Promise<DextHistorySession[]>;
  setArchived(sessionId: string, archived: boolean): Promise<boolean>;
  remove(sessionId: string): Promise<void>;
  updateResourceContext(sessionId: string, resource: ResourceSession): Promise<void>;
  updatePlanContext(sessionId: string, activePlanPath: string | undefined, planStatus: PlanStatus): Promise<void>;
  updatePlanProgress(sessionId: string, path: string, todos: readonly AgentTodoItem[], acceptance?: readonly PlanAcceptanceItem[]): Promise<void>;
  removeTurn(sessionId: string, turnId: string, providerSessions?: Readonly<Record<string, string>>): Promise<boolean>;
  fork(
    turns: readonly DextHistoryRecord[],
    providerSessions?: Readonly<Record<string, string>>,
    providerInstructionBaselines?: Readonly<Record<string, ProviderInstructionBaseline>>,
    source?: ForkSource
  ): Promise<DextHistorySession>;
  setProviderSession(sessionId: string, provider: string, providerSessionId: string, baseline?: NativeConversationBaseline): Promise<void>;
  /** Where this turn's truncated text was spilled, if it was. */
  spillPath(sessionId: string, turnId: string): string | undefined;
  addSuccess(
    input: string,
    process: readonly AgentStreamEvent[],
    response: InputExecutionResponse,
    sessionId?: string,
    mode?: DextHistoryRecord["mode"],
    turnId?: string,
    turnContext?: TurnRecordContext
  ): Promise<DextHistoryRecord>;
  addFailure(
    input: string,
    process: readonly AgentStreamEvent[],
    error: unknown,
    sessionId?: string,
    mode?: DextHistoryRecord["mode"],
    turnId?: string,
    turnContext?: TurnRecordContext,
    response?: InputExecutionResponse
  ): Promise<DextHistoryRecord>;
}
