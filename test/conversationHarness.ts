import { vi } from "vitest";
import type { AgentProfile, AgentSelection } from "../src/features/agents/contracts/agent.js";
import type { ConversationHistoryStore, DextHistorySession } from "../src/features/conversations/contracts/history.js";
import type { ConversationLayout } from "../src/features/conversations/contracts/preferences.js";
import type { ConversationWebviewResponse } from "../src/features/conversations/contracts/protocol.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { MemoryHistoryBackend } from "./historyBackend.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import { AgentEventStream } from "../src/features/conversations/host/agentEventStream.js";
import { ConversationController } from "../src/features/conversations/host/conversationController.js";
import { InteractionController } from "../src/features/conversations/host/interactionController.js";
import { PlanController } from "../src/features/conversations/host/planController.js";
import { TurnExecutionCoordinator } from "../src/features/conversations/host/turnExecutionCoordinator.js";
import type { ExecutionMetadata, InputExecutionResponse } from "../src/shared/contracts/types.js";
import type { ResourceDocument, ResourceSession } from "../src/features/resources/contracts/resourceSession.js";
import type { SkillCommandResolution } from "../src/features/dextApi/contracts/skill.js";
import type { TurnExecutionHost } from "../src/features/conversations/contracts/execution.js";

/** A shared in-memory memento for controllers and preferences. */
export class HarnessState {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string, fallback: T): T {
    return (this.values.has(key) ? this.values.get(key) as T : fallback);
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
  async update(key: string, value: unknown): Promise<void> {
    this.values.set(key, structuredClone(value));
  }
}

export const defaultSelection: AgentSelection = {
  mode: "agent",
  permission: "workspace-write",
  profileId: "codex",
  model: "model",
  reasoningEffort: "",
  speed: "",
  serviceTier: ""
};

export interface ConversationHarnessOptions {
  draftCodeResource?: TurnExecutionHost["draftCodeResource"];
  finishResourceDraft?: TurnExecutionHost["finishResourceDraft"];
  state?: HarnessState;
  profiles?: AgentProfile[];
  sessions?: DextHistorySession[];
  layout?: Partial<ConversationLayout>;
  pinned?: string[];
  selection?: Partial<AgentSelection>;
  outputLanguage?: TurnExecutionHost["outputLanguage"];
  executeConversation?: TurnExecutionHost["executeConversation"];
  executeInput?: (source: string, metadata: Readonly<ExecutionMetadata>) => Promise<InputExecutionResponse>;
  draftResource?: (resource: ResourceSession, source: string, metadata: Readonly<ExecutionMetadata>) => Promise<{ draft: ResourceDocument; response: InputExecutionResponse }>;
  planText?: string;
  trusted?: boolean;
  running?: (sessionId: string) => boolean;
  resolveSkillCommand?: (id: string, selectedSkillIds: readonly string[], args: string) => SkillCommandResolution;
}

/** Builds the real conversation stack for tests: controller, coordinator, plan
 * and patch controllers, event stream and interactions, with no VS Code. */
export function createConversationHarness(options: ConversationHarnessOptions = {}) {
  const state = options.state ?? new HarnessState();
  const backend = new MemoryHistoryBackend();
  const history = new DextHistoryStore(backend);
  const preferences = new DextConversationPreferences(state as never);
  if (options.layout) void preferences.setConversationLayout({ openConversationIds: [], ...options.layout });
  for (const sessionId of options.pinned ?? []) void preferences.setPinned(sessionId, true);
  const messages: ConversationWebviewResponse[] = [];
  const post = async (message: ConversationWebviewResponse): Promise<void> => {
    messages.push(structuredClone(message));
  };
  const postWhenReady = (message: ConversationWebviewResponse): void => {
    messages.push(structuredClone(message));
  };
  const selection = { ...defaultSelection, ...options.selection };
  const open = vi.fn(async () => undefined);
  const notify = vi.fn(async () => true);
  const executeConversation = vi.fn(options.executeConversation ?? (async (): Promise<InputExecutionResponse> => ({ kind: "workflow", executions: [] })));
  const executeInput = vi.fn(options.executeInput ?? (async (): Promise<InputExecutionResponse> => ({ kind: "workflow", executions: [] })));
  const draftResource = vi.fn(options.draftResource ?? (async (): Promise<{ draft: ResourceDocument; response: InputExecutionResponse }> => ({
    draft: { name: "draft", content: "" },
    response: { kind: "workflow", executions: [] }
  })));
  const executionRef: { coordinator?: TurnExecutionCoordinator } = {};
  const endAgentSession = vi.fn();
  const controller = new ConversationController({
    history,
    preferences,
    publisher: { post, postWhenReady },
    application: {
      currentSelection: () => selection,
      setAgentSelection: vi.fn(),
      endAgentSession
    },
    execution: {
      running: (sessionId) => executionRef.coordinator?.running(sessionId) ?? false,
      postActiveExecution: vi.fn(async () => undefined)
    }
  });
  const events = new AgentEventStream({
    activeSessionId: () => controller.active().id,
    disposed: () => false,
    post: postWhenReady,
    observe: (sessionId, event) => interactions.observeEvent(sessionId, event),
    flushDelayMs: 0
  });
  const interactions = new InteractionController({
    notify,
    open,
    turnOf: (sessionId) => executionRef.coordinator?.turnOf(sessionId),
    activeSessionId: () => controller.active().id,
    disposed: () => false
  });
  const plans = new PlanController({
    host: {
      isTrustedLocalWorkspace: () => options.trusted ?? true,
      readPlan: async () => options.planText ?? "",
      knownPlan: () => true
    },
    sessions: {
      active: () => controller.active(),
      savePlanContext: (sessionId, path, status) => controller.savePlanContext(sessionId, path, status),
      savePlanProgress: (sessionId, path, todos, acceptance) => controller.savePlanProgress(sessionId, path, todos, acceptance),
      postPlanContext: () => controller.postPlanContext(),
      postPlanAcceptance: (sessionId, path, items) => controller.postPlanAcceptance(sessionId, path, items)
    },
    running: (sessionId) => executionRef.coordinator?.running(sessionId) ?? false,
    startTurn: (session, mode, source, planPath, executePlan) => executionRef.coordinator!.execute(session, mode, source, {
      ...(planPath !== undefined ? { planPath } : {}),
      executePlan
    })
  });
  const coordinator = new TurnExecutionCoordinator({
    history,
    host: {
      profiles: () => options.profiles ?? [],
      outputLanguage: options.outputLanguage ?? (() => undefined),
      executeConversation,
      executeInput,
      draftResource,
      draftCodeResource: options.draftCodeResource ?? vi.fn(),
      finishResourceDraft: options.finishResourceDraft ?? (async (_id, resource) => resource),
      endAgentSession,
      ...(options.resolveSkillCommand ? { resolveSkillCommand: options.resolveSkillCommand } : {})
    },
    sessions: controller,
    interactions,
    plans,
    events,
    notifier: {
      display: (sessionId, turnId, index, step, componentId) => messages.push({ type: "display", sessionId, turnId, index, step, ...(componentId && { componentId }) }),
      timing: (sessionId, turnId, timing) => messages.push({ type: "turnTiming", sessionId, turnId, timing }),
      started: async (snapshot) => {
        messages.push({
          type: "executing",
          sessionId: snapshot.sessionId,
          value: true,
          turnId: snapshot.turnId,
          source: snapshot.source,
          mode: snapshot.mode,
          startedAt: snapshot.startedAt,
          ...(snapshot.planPath ? { planPath: snapshot.planPath } : {}),
          ...(snapshot.executePlan ? { executePlan: true } : {})
        });
      },
      executed: async (sessionId, turnId, response) => {
        messages.push({ type: "execution", sessionId, turnId, response });
      },
      failed: async (sessionId, turnId, message, planOutcome, response) => {
        messages.push({ type: "executionFailed", sessionId, turnId, message,
          ...(planOutcome ? { planOutcome } : {}), ...(response ? { response } : {}) });
      },
      finished: async (sessionId, turnId) => {
        messages.push({ type: "executing", sessionId, value: false, turnId });
      }
    },
    selection: (sessionId) => controller.selection(sessionId) ?? selection,
    resourceBusy: () => false
  });
  executionRef.coordinator = coordinator;

  /** Stores sessions, then hydrates the controller so they become the tabs. */
  async function seed(sessions: readonly DextHistorySession[], visited = true): Promise<void> {
    backend.seed(sessions);
    // Without an explicit layout, seed the tabs the test just created so they
    // are open and the last one is active.
    if (!options.layout && sessions.length) {
      await preferences.setConversationLayout({
        openConversationIds: sessions.map((session) => session.id),
        activeConversationId: sessions.at(-1)!.id
      });
    }
    await controller.hydrate();
    if (visited) await Promise.all(controller.ordered().map(id => controller.loadOpenSession(id)));
  }

  return {
    state, history, preferences, controller, coordinator, plans, interactions, events,
    messages, post, postWhenReady, executeConversation, executeInput, draftResource, open, notify, endAgentSession, seed,
    dispose: () => {
      events.dispose();
      interactions.dispose();
      controller.dispose();
    }
  };
}

/** A stored conversation with a deterministic id and timestamps. */
export function conversation(id: string, turns: DextHistorySession["turns"] = []): DextHistorySession {
  return { id, createdAt: 1, updatedAt: turns.at(-1)?.createdAt ?? 1, turns };
}

/** Seeds stored sessions into a harness history without going through turns. */
export async function seedHistory(history: ConversationHistoryStore, sessions: readonly DextHistorySession[]): Promise<void> {
  for (const session of sessions) {
    for (const turn of session.turns) {
      await history.addSuccess(turn.input, turn.process, turn.response ?? { kind: "workflow", executions: [] }, session.id, turn.mode, turn.id);
    }
    if (session.activePlanPath || session.planStatus) await history.updatePlanContext(session.id, session.activePlanPath, session.planStatus ?? "new");
    if (session.resource) await history.updateResourceContext(session.id, session.resource);
  }
}
