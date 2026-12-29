import { isRuleId, MAX_SELECTED_RULES } from "../../dextApi/contracts/rule.js";
import { z } from "zod";
import type { AgentStreamEvent, TurnTiming, InputExecutionResponse, WorkflowStepResponse, PlanAcceptanceItem, PlanExecutionOutcome } from "../../../shared/contracts/types.js";
import { UI_LIMITS, uiQueryResponseSchema, uiComponentResponseSchema, uiChangeSchema, uiFormResultSchema } from "../../../shared/ui/contracts/uiForm.js";
import type { AgentSelection } from "../../agents/contracts/agent.js";
import type { ResourceSession } from "../../resources/contracts/resourceSession.js";
import type { DextHistorySession, PlanStatus } from "./history.js";
import type { TurnChange } from "../domain/turnDiff.js";

/** Conversation, execution, plan and patch messages. The global protocol in
 * `src/platform/webviewProtocol.ts` composes this list with the other features, so a
 * conversation change never edits the host's whole message union. */

export interface SidebarHistorySession extends DextHistorySession { previewCount?: number }

export const markdownImageRequestSchema = z.object({
  type: z.literal("resolveMarkdownImage"),
  video: z.literal(true).optional(),
  source: z.string().min(1).max(8192)
});
export type MarkdownImageRequest = z.infer<typeof markdownImageRequestSchema>;
export interface MarkdownImageResponse {
  type: "markdownImage";
  video?: true;
  source: string;
  uri?: string;
}

export const processFilterRequestSchema = z.object({ type: z.literal("setProcessFilter"), textOnly: z.boolean() });

export const compactForkRequestSchema = z.object({
  type: z.literal("compactFork"),
  sessionId: z.string().min(1),
  turnId: z.string().min(1).optional(),
  forkMode: z.enum(["clean", "selective", "choose"]),
  selectedIds: z.array(z.string().min(1)).min(1).optional()
}).strict();
export type CompactForkRequest = z.infer<typeof compactForkRequestSchema>;
export interface ForkChoices {
  type: "forkChoices";
  sessionId: string;
  turnId: string;
  turns: { id: string; input: string; answer: string; chars: number }[];
}

const conversationSchemaList = [
  compactForkRequestSchema,
  processFilterRequestSchema,
  markdownImageRequestSchema,
  z.object({ type: z.literal("inputNotificationAction"), id: z.string().min(1), open: z.boolean() }),
  z.object({
    type: z.literal("executeInput"),
    mode: z.enum(["agent", "ask", "plan", "code"]),
    source: z.string().min(1),
    queuedAgent: z.object({ profileId: z.string(), model: z.string(), reasoningEffort: z.string(), speed: z.string(), serviceTier: z.string() }).optional(),
    planPath: z.string().min(1).max(512).optional(),
    resourceSource: z.enum(["describe", "import"]).optional(),
    // A queued message is sent from another tab, so it names the conversation
    // the host must run instead of relying on the one on screen.
    sessionId: z.string().min(1).max(128).optional()
  }),
  z.object({
    type: z.literal("steer"), sessionId: z.string().min(1), turnId: z.string().min(1),
    source: z.string().trim().min(1)
  }),
  z.object({ type: z.literal("stopExecution"), turnId: z.string().min(1) }),
  z.object({
    type: z.literal("agentInputResponse"),
    sessionId: z.string().min(1), turnId: z.string().min(1), requestId: z.string().min(1),
    // A multi-select question reports every chosen label, and a single-select
    // question can carry one chosen option plus a custom answer, so one answer
    // per question is wrong: the bound matches the checkbox answer shape.
    answers: z.record(z.string().min(1).max(256), z.object({
      answers: z.array(z.string().min(1).max(20000)).min(1).max(UI_LIMITS.options + 1)
    })).nullable()
  }),
  z.object({
    type: z.literal("uiResponse"),
    sessionId: z.string().min(1).max(128), turnId: z.string().min(1).max(128), requestId: z.string().min(1).max(128),
    revision: z.number().int().nonnegative().optional(), response: z.union([uiFormResultSchema, uiChangeSchema, uiComponentResponseSchema, uiQueryResponseSchema])
  }).strict(),
  z.object({ type: z.literal("retryTurn"), turnId: z.string().min(1), sessionId: z.string().min(1).optional() }),
  z.object({ type: z.literal("forkFromTurn"), turnId: z.string().min(1), sessionId: z.string().min(1).optional() }),
  z.object({ type: z.literal("deleteTurn"), turnId: z.string().min(1), sessionId: z.string().min(1).optional() }),
  z.object({ type: z.literal("copyTurn"), turnId: z.string().min(1), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("addTurnToDext"), turnId: z.string().min(1), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("openSpillFile"), sessionId: z.string().min(1), turnId: z.string().min(1), line: z.number().int().nonnegative().optional() }),
  z.object({
    type: z.literal("openTurnDiff"), sessionId: z.string().min(1), turnId: z.string().min(1), path: z.string().min(1).optional()
  }),
  z.object({
    type: z.literal("addTurnChangeToInput"), sessionId: z.string().min(1), turnId: z.string().min(1), path: z.string().min(1)
  }),
  z.object({ type: z.literal("buildPlan"), planPath: z.string().min(1).max(512) }),
  z.object({
    type: z.literal("togglePlanAcceptance"),
    planPath: z.string().min(1).max(512),
    itemId: z.string().min(1).max(128),
    checked: z.boolean()
  }),
  z.object({ type: z.literal("correctPlan"), planPath: z.string().min(1).max(512) }),
  z.object({ type: z.literal("choosePlan") }),
  z.object({ type: z.literal("detachPlan"), sessionId: z.string().min(1), planPath: z.string().min(1).max(512) }),
  z.object({ type: z.literal("newConversation") }),
  z.object({ type: z.literal("reopenClosedConversation") }),
  z.object({ type: z.literal("openHistory") }),
  z.object({ type: z.literal("renameConversation"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("findConversation"), sessionId: z.string().min(1), query: z.string().trim().min(1).max(1024) }),
  z.object({ type: z.literal("selectConversation"), sessionId: z.string().min(1), switchId: z.number().int().positive().optional() }),
  z.object({ type: z.literal("loadStoredTurn"), sessionId: z.string().min(1), turnId: z.string().min(1) }),
  z.object({ type: z.literal("outputSessionRefMiss"), sessionId: z.string().min(1), signature: z.string(), switchId: z.number().int().positive().optional(), hostInitiated: z.literal(true).optional() }),
  z.object({ type: z.literal("closeConversation"), sessionId: z.string().min(1) }),
  z.object({
    type: z.literal("moveConversation"),
    sessionId: z.string().min(1),
    beforeSessionId: z.string().min(1).nullable()
  }),
  z.object({
    type: z.literal("pinConversation"),
    sessionId: z.string().min(1),
    pinned: z.boolean()
  }),
  z.object({
    type: z.literal("agentSelection"),
    selection: z.object({
      mode: z.enum(["agent", "ask", "plan", "code"]),
      permission: z.enum(["workspace-write", "full-access"]),
      profileId: z.string(),
      agentPreset: z.string().max(128).optional(),
      model: z.string(),
      reasoningEffort: z.string(),
      speed: z.string(),
      serviceTier: z.string(),
      rules: z.array(z.string().refine(isRuleId)).max(MAX_SELECTED_RULES).optional(),
      skills: z.array(z.string().min(1).max(64)).max(64).optional(),
      piPlugins: z.array(z.string().min(1).max(256)).max(32).optional()
    }).strict()
  }),
  z.object({ type: z.literal("harnessPresetAction"), action: z.enum(["create", "copy", "edit", "refresh"]) }),
  // The host keeps the unsent draft, so it outlives the document that typed it.
  z.object({
    type: z.literal("composerDraft"),
    sessionId: z.string().min(1).max(128),
    source: z.string(),
    attachments: z.array(z.object({
      relativePath: z.string().min(1).max(8192).regex(/^[^\r\n]+$/),
      name: z.string().min(1).max(512)
    }).strict()).max(200)
  })
] as const;

/** A tuple, not a widened array: spreading it into the global discriminated
 * union keeps every message's inferred type. */
export const conversationRequestSchemas = conversationSchemaList;

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  turnCount: number;
  pinned: boolean;
  running: boolean;
}

/** A bounded append applies the same head/tail preview as the host's saved row. */
export type LiveAgentEvent = AgentStreamEvent & { previewLimit?: number };

/** Responses owned by the conversation feature. */
export type ConversationWebviewResponse =
  | { type: "conversationMatches"; sessionId: string; query: string; turnIds: string[] }
  | ForkChoices
  | MarkdownImageResponse
  | { type: "processFilter"; textOnly: boolean }
  | { type: "inputNotifications"; ids: string[] }
  | { type: "steering"; sessionId: string; turnId: string; available: boolean }
  | { type: "steerResult"; sessionId: string; turnId: string; error?: string }
  | { type: "queueRejected"; sessionId: string; message: string }
  | { type: "storedTurn"; sessionId: string; turn: DextHistorySession["turns"][number] }
  | { type: "outputSession"; session: SidebarHistorySession; liveTurnId?: string; switchId?: number; hostInitiated?: true }
  | { type: "outputSessionRef"; sessionId: string; signature: string; switchId?: number; hostInitiated?: true }
  | {
    type: "activeConversation";
    activeId: string;
    selection: AgentSelection;
    planPath?: string;
    planStatus: PlanStatus;
    resource?: ResourceSession;
    switchId?: number;
    hostInitiated?: true;
  }
  | { type: "planContext"; sessionId: string; path?: string; status: PlanStatus }
  /** The host's acceptance state after a user toggle, keyed by the plan it
   * belongs to so every visible matching turn can re-render. */
  | { type: "planAcceptance"; sessionId: string; planPath: string; items: PlanAcceptanceItem[] }
  | {
    type: "composerDrafts";
    /** Drafts kept for a hidden, reloaded or restarted Webview. The attachment
     * URI is minted for the document that receives them. */
    drafts: Record<string, { source: string; attachments: { relativePath: string; webviewUri: string; name: string }[] }>;
  }
  | { type: "resourceContext"; sessionId: string; resource: ResourceSession; busy?: boolean }
  | {
    type: "conversations";
    sessions: ConversationSummary[];
    activeId: string;
    /** Active conversation-scoped controls, sent with the tab update so a
     * tab switch does not need to resend the full sidebar state. */
    selection?: AgentSelection;
    planPath?: string;
    planStatus?: PlanStatus;
    resource?: ResourceSession;
    switchId?: number;
    hostInitiated?: true;
  }
  | { type: "display"; sessionId: string; turnId: string; index: number; step: WorkflowStepResponse; componentId?: string }
  | { type: "execution"; sessionId: string; turnId: string; response: InputExecutionResponse }
  | { type: "executionFailed"; sessionId: string; turnId: string; message: string; planOutcome?: PlanExecutionOutcome; response?: InputExecutionResponse }
  | { type: "agentEvent"; sessionId: string; event: LiveAgentEvent }
  | { type: "turnTiming"; sessionId: string; turnId: string; timing: TurnTiming }
  | { type: "focusAgentInput"; sessionId: string; turnId: string; requestId: string; kind: "agent" | "ui" }
  | { type: "agentEvents"; sessionId: string; events: AgentStreamEvent[]; switchId?: number }
  | { type: "executing"; displays?: WorkflowStepResponse[]; queued?: true; canSteer?: boolean; sessionId: string; value: boolean; turnId: string; source?: string; mode?: "agent" | "ask" | "plan" | "code"; planPath?: string; executePlan?: boolean; startedAt?: number; switchId?: number; hostInitiated?: true; timing?: TurnTiming; changes?: TurnChange[] };
