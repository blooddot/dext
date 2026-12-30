import type { ApiEditResult } from "../../../shared/contracts/resourceResults.js";
import type { AgentProfile } from "../../agents/contracts/agent.js";
import type { ConversationTurnContext } from "../../agents/domain/conversationInstructions.js";
import type { ResolvedOutputLanguage } from "../../agents/domain/outputLanguage.js";
import type { ResourceDocument, ResourceSession } from "../../resources/contracts/resourceSession.js";
import type {
  AgentInputAnswers,
  AgentInputRequest,
  AgentStreamEvent,
  AgentTodoItem,
  AskResult,
  ExecutionMetadata,
  InputExecutionResponse, WorkflowStepResponse,
  PlanAcceptanceItem,
  PlanExecutionOutcome,
  ResolvedInvocation,
  TurnTiming,
  UiInteraction
} from "../../../shared/contracts/types.js";
import type { DextHistoryRecord, DextHistorySession } from "./history.js";
import type { SkillCommandResolution } from "../../dextApi/contracts/skill.js";

/** A conversation turn mode. */
export type ConversationMode = "agent" | "ask" | "plan" | "code";

/** The identity a running turn is pinned to. A tab switch, a late provider
 * event or a stale webview callback compares against this snapshot, never
 * against the currently visible conversation. */
export interface ExecutionSnapshot {
  queued?: true;
  sessionId: string;
  turnId: string;
  mode: ConversationMode;
  source: string;
  startedAt: number;
  planPath?: string;
  executePlan?: boolean;
}

export interface ActiveExecution extends ExecutionSnapshot {
  displays?: WorkflowStepResponse[];
  steer?: (text: string, imagePaths?: string[]) => Promise<void>;
  controller: AbortController;
  /** Buffered events, replayed when the user returns to this conversation. */
  events: AgentStreamEvent[];
}

/** The application capabilities one turn needs. Deliberately not the whole
 * application: a conversation module cannot reach settings, resources or
 * provider discovery through it. */
export interface TurnExecutionHost {
  profiles: () => readonly AgentProfile[];
  outputLanguage: () => ResolvedOutputLanguage | undefined;
  executeConversation: (
    mode: "agent" | "ask" | "plan",
    source: string,
    metadata: Readonly<ExecutionMetadata>,
    context: Readonly<ConversationTurnContext>
  ) => Promise<InputExecutionResponse>;
  executeInput: (
    source: string,
    metadata: Readonly<ExecutionMetadata>
  ) => Promise<InputExecutionResponse>;
  draftResource: (
    resource: ResourceSession,
    source: string,
    metadata: Readonly<ExecutionMetadata>
  ) => Promise<{ draft: ResourceDocument; response: InputExecutionResponse }>;
  draftCodeResource: (call: ResolvedInvocation, current?: ResourceSession) => Promise<{ resource?: ResourceSession; result: AskResult | ApiEditResult }>;
  finishResourceDraft: (sessionId: string, resource: ResourceSession, response: InputExecutionResponse, signal: AbortSignal) => Promise<ResourceSession>;
  /** Ends a conversation's provider session, e.g. to stop a run that has no
   * Dext request of its own. */
  endAgentSession?: (sessionId: string) => void;
  /** Resolves an installed `/command` against the turn's selected skills.
   * Absent in hostless tests, where slash text stays ordinary input. */
  resolveSkillCommand?: (
    id: string,
    selectedSkillIds: readonly string[],
    args: string,
    agent?: string
  ) => SkillCommandResolution;
}

/** Interaction ownership for the turn: the coordinator passes the session and
 * turn id, and the broker decides whether a response still matches. */
export interface TurnInteractionPort {
  uiInteraction: (sessionId: string, turnId: string, events: AgentStreamEvent[]) => UiInteraction;
  requestAgentInput: (
    sessionId: string,
    turnId: string,
    request: AgentInputRequest,
    signal: AbortSignal
  ) => Promise<AgentInputAnswers | null>;
}

/** Session ownership. The conversation controller is the single writer of the
 * in-memory session map; the coordinator reports what happened and never
 * mutates tabs, layout or the active conversation. */
export interface ConversationSessionPort {
  session: (sessionId: string) => DextHistorySession | undefined;
  recordTurn: (sessionId: string, turn: DextHistoryRecord) => void;
  saveProviderSessions: (session: DextHistorySession) => Promise<void>;
  savePlanProgress: (sessionId: string, path: string, todos: readonly AgentTodoItem[], acceptance?: readonly PlanAcceptanceItem[]) => Promise<void>;
  savePlanContext: (sessionId: string, path: string | undefined, status: NonNullable<DextHistorySession["planStatus"]>) => Promise<void>;
  saveResource: (session: DextHistorySession) => Promise<void>;
  postConversationState: () => Promise<void>;
  postPlanContext: () => Promise<void>;
}

/** Everything the coordinator publishes, without owning the IPC channel. */
export interface TurnNotifier {
  display?: (sessionId: string, turnId: string, index: number, step: WorkflowStepResponse, componentId?: string) => void;
  timing?: (sessionId: string, turnId: string, timing: TurnTiming) => void;
  steering?: (sessionId: string, turnId: string, available: boolean) => void;
  started: (snapshot: ExecutionSnapshot) => Promise<void>;
  executed: (sessionId: string, turnId: string, response: InputExecutionResponse) => Promise<void>;
  failed: (sessionId: string, turnId: string, message: string, planOutcome?: PlanExecutionOutcome, response?: InputExecutionResponse) => Promise<void>;
  finished: (sessionId: string, turnId: string, turn?: DextHistoryRecord) => Promise<void>;
}
