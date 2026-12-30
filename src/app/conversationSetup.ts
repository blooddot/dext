import type { AgentProfile, AgentSelection } from "../features/agents/contracts/agent.js";
import type { ResourceDocument, ResourceSession } from "../features/resources/contracts/resourceSession.js";
import type { ConversationHistoryStore } from "../features/conversations/contracts/history.js";
import type { ConversationPreferences } from "../features/conversations/contracts/preferences.js";
import type { TurnExecutionHost } from "../features/conversations/contracts/execution.js";
import type { SkillCommandResolution } from "../features/dextApi/contracts/skill.js";
import type { ExecutionMetadata, InputExecutionResponse } from "../shared/contracts/types.js";
import type { WebviewResponse } from "../platform/webviewProtocol.js";
import { AgentEventStream } from "../features/conversations/host/agentEventStream.js";
import { ConversationController } from "../features/conversations/host/conversationController.js";
import { InteractionController } from "../features/conversations/host/interactionController.js";
import type { InputNotificationTarget } from "../features/conversations/host/inputNotifications.js";
import { PlanController } from "../features/conversations/host/planController.js";
import { TurnExecutionCoordinator } from "../features/conversations/host/turnExecutionCoordinator.js";
import { DEFAULT_HISTORY_LIMITS } from "../features/conversations/contracts/history.js";
import { turnChanges } from "../features/conversations/domain/turnDiff.js";

/** What the sidebar still owns: Webview lifecycle, VS Code adapters and the
 * features outside this round. Everything below is passed in as a narrow
 * function, never as the sidebar or the whole application object. */
export interface ConversationSetupDependencies {
  history: ConversationHistoryStore;
  preferences: ConversationPreferences;
  post: (message: WebviewResponse) => Promise<void>;
  postWhenReady: (message: WebviewResponse) => void;
  currentSelection: () => AgentSelection;
  validateInstalledResources: (selection: AgentSelection) => AgentSelection;
  setAgentSelection: (selection: AgentSelection) => void;
  endAgentSession: (sessionId: string) => void;
  profiles: () => readonly AgentProfile[];
  outputLanguage: TurnExecutionHost["outputLanguage"];
  executeConversation: TurnExecutionHost["executeConversation"];
  executeInput: (
    source: string,
    metadata: Readonly<ExecutionMetadata>
  ) => Promise<InputExecutionResponse>;
  draftResource: (resource: ResourceSession, source: string, metadata: Readonly<ExecutionMetadata>) => Promise<{ draft: ResourceDocument; response: InputExecutionResponse }>;
  finishResourceDraft: TurnExecutionHost["finishResourceDraft"];
  draftCodeResource: TurnExecutionHost["draftCodeResource"];
  resolveSkillCommand?: (id: string, selectedSkillIds: readonly string[], args: string, agent?: string) => SkillCommandResolution;
  isTrustedLocalWorkspace: () => boolean;
  readPlan: (planPath: string) => Promise<string>;
  knownPlan: (reference: string) => boolean;
  activeSessionId: () => string;
  disposed: () => boolean;
  maxEventTextLength?: () => number;
  resourceBusy: (sessionId: string) => boolean;
  /** Workspace paths a turn wrote since a timestamp, plus the paths the turn's
   * own tool steps reported writing; absent when the workspace has no baseline
   * to compare the turn against. */
  changedFiles?: (since: number, sessionId: string, turnId: string, written: readonly string[]) => Promise<string[] | undefined>;
  /** Records what the workspace looked like before the turn's first write. */
  turnStarted?: (turnId: string) => void | Promise<void>;
  notifyInput: (signal: AbortSignal) => PromiseLike<boolean>;
  openInputTarget: (target: InputNotificationTarget) => Promise<void>;
  postActiveExecution: (sessionId: string, switchId?: number, hostInitiated?: boolean) => Promise<void>;
  flushAttachmentDeletes: () => Promise<void>;
  /** Mirrors `dext.running` into VS Code's context keys. */
  runningChanged: () => void;
}

export interface ConversationServices {
  controller: ConversationController;
  coordinator: TurnExecutionCoordinator;
  events: AgentEventStream;
  interactions: InteractionController;
  plans: PlanController;
  dispose(): void;
}

/** Builds the single conversation stack. Called once by the sidebar provider;
 * no second instance, subscription or timer is created for a Webview reload. */
export function createConversationServices(dependencies: ConversationSetupDependencies): ConversationServices {
  // The ports below are created before the coordinator, so they read it
  // through this holder once it exists. Nothing calls them during setup.
  const executionRef: { coordinator?: TurnExecutionCoordinator } = {};
  const controller = new ConversationController({
    history: dependencies.history,
    preferences: dependencies.preferences,
    publisher: {
      post: (message) => dependencies.post(
        (message.type === "activeConversation" || message.type === "conversations") && message.selection
          ? { ...message, selection: dependencies.validateInstalledResources(message.selection) }
          : message
      ),
      postWhenReady: dependencies.postWhenReady
    },
    application: {
      currentSelection: dependencies.currentSelection,
      setAgentSelection: dependencies.setAgentSelection,
      endAgentSession: sessionId => {
        events.resetSession(sessionId);
        dependencies.endAgentSession(sessionId);
      }
    },
    execution: {
      running: (sessionId) => executionRef.coordinator?.running(sessionId) ?? false,
      postActiveExecution: (sessionId, switchId, hostInitiated) => dependencies.postActiveExecution(sessionId, switchId, hostInitiated)
    }
  });
  const events = new AgentEventStream({
    activeSessionId: dependencies.activeSessionId,
    disposed: dependencies.disposed,
    maxTextLength: dependencies.maxEventTextLength ?? (() => DEFAULT_HISTORY_LIMITS.maxOutputLength),
    post: dependencies.postWhenReady,
    observe: (sessionId, event) => interactions.observeEvent(sessionId, event)
  });
  const interactions = new InteractionController({
    notify: dependencies.notifyInput,
    open: dependencies.openInputTarget,
    turnOf: (sessionId) => executionRef.coordinator?.turnOf(sessionId),
    activeSessionId: dependencies.activeSessionId,
    disposed: dependencies.disposed
  });
  const plans = new PlanController({
    host: {
      isTrustedLocalWorkspace: dependencies.isTrustedLocalWorkspace,
      readPlan: dependencies.readPlan,
      knownPlan: dependencies.knownPlan
    },
    sessions: {
      active: () => controller.active(),
      savePlanContext: (sessionId, path, status) => controller.savePlanContext(sessionId, path, status),
      savePlanProgress: (sessionId, path, todos, acceptance) => controller.savePlanProgress(sessionId, path, todos, acceptance),
      postPlanContext: () => controller.postPlanContext(),
      postPlanAcceptance: (sessionId, path, items) => controller.postPlanAcceptance(sessionId, path, items)
    },
    running: (sessionId) => executionRef.coordinator?.running(sessionId) ?? false,
    startTurn: async (session, mode, source, planPath, executePlan) => {
      await coordinator.execute(session, mode, source, {
        ...(planPath !== undefined ? { planPath } : {}),
        executePlan
      });
    }
  });
  const coordinator = new TurnExecutionCoordinator({
    history: dependencies.history,
    host: {
      profiles: dependencies.profiles,
      outputLanguage: dependencies.outputLanguage,
      executeConversation: dependencies.executeConversation,
      executeInput: dependencies.executeInput,
      draftResource: dependencies.draftResource,
      draftCodeResource: dependencies.draftCodeResource,
      finishResourceDraft: dependencies.finishResourceDraft,
      endAgentSession: dependencies.endAgentSession,
      ...(dependencies.resolveSkillCommand ? { resolveSkillCommand: dependencies.resolveSkillCommand } : {})
    },
    sessions: controller,
    interactions,
    plans,
    events,
    notifier: {
      timing: (sessionId, turnId, timing) => {
        if (sessionId === dependencies.activeSessionId() && !dependencies.disposed()) {
          void dependencies.post({ type: "turnTiming", sessionId, turnId, timing });
        }
      },
      steering: (sessionId, turnId, available) => {
        void dependencies.post({ type: "steering", sessionId, turnId, available });
      },
      started: async (snapshot) => {
        await dependencies.turnStarted?.(snapshot.turnId);
        await dependencies.post({
          type: "executing",
          sessionId: snapshot.sessionId,
          value: true,
          turnId: snapshot.turnId,
          source: snapshot.source,
          ...(snapshot.queued ? { queued: true } : {}),
          startedAt: snapshot.startedAt,
          mode: snapshot.mode,
          ...(snapshot.planPath ? { planPath: snapshot.planPath } : {}),
          ...(snapshot.executePlan ? { executePlan: true } : {})
        });
        dependencies.runningChanged();
      },
      display: (sessionId, turnId, index, step, componentId) => {
        if (sessionId === dependencies.activeSessionId() && !dependencies.disposed()) {
          void dependencies.post({ type: "display", sessionId, turnId, index, step, ...(componentId && { componentId }) });
        }
      },
      executed: async (sessionId, turnId, response) => {
        await dependencies.post({
          type: "execution",
          sessionId,
          turnId,
          response
        });
      },
      failed: async (sessionId, turnId, message, planOutcome, response) => {
        await dependencies.post({
          type: "executionFailed",
          sessionId,
          turnId,
          ...(planOutcome ? { planOutcome } : {}),
          ...(response ? { response } : {}),
          message
        });
      },
      finished: async (sessionId, turnId, turn) => {
        dependencies.runningChanged();
        // The live row kept its stream, so it learns its changed files here
        // instead of from a stored record it will never read.
        const changes = turn ? turnChanges(turn) : [];
        await dependencies.post({
          type: "executing",
          sessionId,
          value: false,
          turnId,
          ...(turn?.timing ? { timing: turn.timing } : {}),
          ...(changes.length ? { changes } : {})
        });
      }
    },
    // A saved conversation may still reference rules removed from a pack since its last turn.
    selection: (sessionId) => dependencies.validateInstalledResources(controller.selection(sessionId) ?? dependencies.currentSelection()),
    resourceBusy: dependencies.resourceBusy,
    ...(dependencies.changedFiles ? { changedFiles: dependencies.changedFiles } : {}),
    onIdle: dependencies.flushAttachmentDeletes
  });
  executionRef.coordinator = coordinator;
  return {
    controller,
    coordinator,
    events,
    interactions,
    plans,
    dispose: () => {
      coordinator.abortAll();
      events.dispose();
      interactions.dispose();
      controller.dispose();
    }
  };
}
