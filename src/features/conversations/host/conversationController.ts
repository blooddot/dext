import { removeHistoryRows } from "../domain/conversationFork.js";
import { randomBytes } from "node:crypto";
import type { AgentSelection } from "../../agents/contracts/agent.js";
import type { ResourceSession } from "../../resources/contracts/resourceSession.js";
import type { ConversationHistoryStore, DextHistorySession, DextHistorySummary } from "../contracts/history.js";
import type { ConversationLayout, ConversationPreferences } from "../contracts/preferences.js";
import type {
  ConversationSummary,
  ConversationWebviewResponse
} from "../contracts/protocol.js";
import { orderedConversationIds } from "../domain/conversationOrder.js";
import { turnSearchText } from "../domain/historyResponse.js";
import { conversationTitle } from "../presentation/historyRender.js";
import { defaultConversationSelection, withoutConversationResources } from "../domain/agentSelection.js";
import type { AgentTodoItem, PlanAcceptanceItem } from "../../../shared/contracts/types.js";

/** Everything the controller publishes. The sidebar implements it with the
 * Webview's IPC channel; the controller never touches `vscode` itself. */
export interface ConversationPublisher {
  post: (message: ConversationWebviewResponse) => Promise<void>;
  postWhenReady: (message: ConversationWebviewResponse) => void;
}

/** The application capabilities a conversation controller may use. Composer
 * selection is shared with execution, which is why it is passed in rather than
 * read from a global. */
export interface ConversationApplication {
  currentSelection: () => AgentSelection;
  setAgentSelection: (selection: AgentSelection) => void;
  endAgentSession: (sessionId: string) => void;
}

/** Execution is owned by the coordinator; the controller only asks whether a
 * conversation is running and restores its live row after a tab switch. */
export interface ConversationExecution {
  running: (sessionId: string) => boolean;
  postActiveExecution: (sessionId: string, switchId?: number, hostInitiated?: boolean) => Promise<void>;
}

export interface ConversationControllerOptions {
  history: ConversationHistoryStore;
  preferences: ConversationPreferences;
  publisher: ConversationPublisher;
  application: ConversationApplication;
  execution: ConversationExecution;
  /** Injected so tests do not wait for real timers. */
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (handle: ReturnType<typeof setTimeout>) => void;
}

const MAX_CLOSED_TABS = 20;

function outputSession(): DextHistorySession {
  const now = Date.now();
  return {
    id: randomBytes(12).toString("hex"),
    createdAt: now,
    updatedAt: now,
    turns: []
  };
}

function sessionSignature(session: DextHistorySession): string {
  const last = session.turns.at(-1);
  return `${session.updatedAt}:${session.turns.length}:${last?.id ?? ""}:${last?.process.length ?? 0}`;
}

/** Owns the in-memory conversation set: which tabs are open, which one is
 * active, the per-tab composer selection and the saved layout. Execution,
 * plan state lives in its own controller. */
export class ConversationController {
  private activeSession = outputSession();
  private readonly sessions = new Map<string, DextHistorySession>();
  // Every composer control belongs to its conversation tab. The application
  // still receives the active tab's selection so execution uses the same
  // runtime path, but no tab can overwrite another tab's controls.
  private readonly conversationSelections = new Map<string, AgentSelection>();
  // Conversations behave like editor tabs: the strip only shows the ones that
  // are open, while every conversation stays reachable through history.
  private openConversations: string[] = [this.activeSession.id];
  // Keep bodies on disk. A new, empty tab may have no history record yet.
  private recentlyClosed: { id: string; emptyCreatedAt?: number }[] = [];
  private reopenQueue = Promise.resolve();
  // Metadata for every conversation: a tab's title and turn count must render
  // without reading the conversation body.
  private readonly summaries = new Map<string, DextHistorySummary>();
  private selectionRevision = 0;
  private hydration?: Promise<void>;
  private readonly pendingSelectionSaves = new Map<string, Promise<void> | undefined>();
  private readonly postedSessionSignatures = new Map<string, string>();
  private layoutWriteTimer: ReturnType<typeof setTimeout> | undefined;
  private layoutWriteInFlight: Promise<void> | undefined;
  private layoutWritePending = false;
  private disposed = false;
  private static readonly layoutWriteDebounceMs = 750;

  constructor(private readonly options: ConversationControllerOptions) {}

  private get history(): ConversationHistoryStore {
    return this.options.history;
  }

  private get preferences(): ConversationPreferences {
    return this.options.preferences;
  }

  active(): DextHistorySession {
    return this.activeSession;
  }

  session(sessionId: string): DextHistorySession | undefined {
    return this.sessions.get(sessionId);
  }

  sessionsList(): DextHistorySession[] {
    return [...this.sessions.values()];
  }

  selection(sessionId: string): AgentSelection | undefined {
    return this.conversationSelections.get(sessionId);
  }

  /** Loads the conversations the user can see: the open tabs, the pinned ones
   * and the active one. Everything else stays on disk until it is opened. */
  async hydrate(): Promise<void> {
    this.hydration ??= this.hydrateOnce();
    await this.hydration;
    await Promise.all([...this.pendingSelectionSaves.keys()].map((id) => this.savePendingSelection(id)));
  }

  private async savePendingSelection(sessionId: string): Promise<void> {
    const inFlight = this.pendingSelectionSaves.get(sessionId);
    if (inFlight) return inFlight;
    const selection = this.conversationSelections.get(sessionId);
    if (!selection) {
      this.pendingSelectionSaves.delete(sessionId);
      return;
    }
    const save = this.preferences.setConversationSelection(sessionId, selection).then(() => {
      if (this.pendingSelectionSaves.get(sessionId) === save) this.pendingSelectionSaves.delete(sessionId);
    }, () => {
      // The tab is ready in memory. Retry the latest selection on the next request.
      if (this.pendingSelectionSaves.get(sessionId) === save) this.pendingSelectionSaves.set(sessionId, undefined);
    });
    this.pendingSelectionSaves.set(sessionId, save);
    return save;
  }

  private async hydrateOnce(): Promise<void> {
    const layout = this.preferences.conversationLayout();
    const pinned = this.preferences.pinned();
    const stored = this.history.summaries(true);
    for (const summary of stored) {
      this.resetStalePlan(summary);
      this.summaries.set(summary.id, summary);
    }
    const opened = new Set([
      ...layout.openConversationIds,
      ...pinned,
      ...(layout.activeConversationId ? [layout.activeConversationId] : [])
    ]);
    // A layout written before tabs existed names nothing. Start from the
    // conversation the user last touched instead of an empty sidebar.
    if (!opened.size && stored.length) {
      opened.add([...stored].sort((left, right) => right.updatedAt - left.updatedAt)[0]!.id);
    }
    const latest = [...opened].map(id => this.summaries.get(id)).filter(summary => summary !== undefined)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
    const selected = layout.activeConversationId ? this.summaries.get(layout.activeConversationId) ?? latest : latest;
    const initialSession = this.activeSession;
    if (selected) this.activeSession = await this.readSession(selected.id) ?? initialSession;
    this.sessions.set(this.activeSession.id, this.activeSession);
    const restored = layout.openConversationIds.filter(id => this.summaries.has(id));
    const storedSelection = this.preferences.conversationSelection(this.activeSession.id);
    const isNew = this.activeSession === initialSession && !this.summaries.has(initialSession.id);
    const initialSelection = storedSelection ?? defaultConversationSelection(this.options.application.currentSelection());
    this.conversationSelections.set(this.activeSession.id, initialSelection);
    this.options.application.setAgentSelection(initialSelection);
    if (isNew && !storedSelection) {
      this.pendingSelectionSaves.set(initialSession.id, undefined);
    }
    // Keep every tab the user left open, including non-pinned ones. Pins still
    // provide a backwards-compatible fallback for layouts saved before this
    // state was introduced.
    const pinnedOpen = pinned.filter((id) => this.summaries.has(id));
    this.openConversations = [...new Set([...restored, ...pinnedOpen, this.activeSession.id])];
  }

  private async readSession(sessionId: string): Promise<DextHistorySession | undefined> {
    const session = await this.history.session(sessionId);
    const status = this.summaries.get(sessionId)?.planStatus;
    if (session?.planStatus === "running" && status !== undefined) session.planStatus = status;
    return session;
  }

  /** Restore a background tab on demand, preserving the live instance if another request opened it. */
  async loadOpenSession(sessionId: string): Promise<DextHistorySession | undefined> {
    const existing = this.sessions.get(sessionId);
    if (existing || !this.openConversations.includes(sessionId)) return existing;
    const body = await this.readSession(sessionId);
    if (!body || !this.openConversations.includes(sessionId)) return undefined;
    const session = this.sessions.get(sessionId) ?? body;
    this.sessions.set(sessionId, session);
    return session;
  }

  async select(sessionId: string, switchId?: number): Promise<void> {
    const revision = ++this.selectionRevision;
    const session = this.sessions.get(sessionId) ?? await this.loadOpenSession(sessionId);
    if (revision === this.selectionRevision && session && this.openConversations.includes(sessionId)) {
      this.activate(session, switchId);
    }
  }

  /** A plan that was running when the window closed can never still be running.
   * Resetting it from the index keeps an unopened conversation body unread. */
  private resetStalePlan(summary: DextHistorySummary): void {
    if (summary.planStatus !== "running" || this.options.execution.running(summary.id)) return;
    summary.planStatus = summary.activePlanPath ? "active" : "new";
    void this.history.updatePlanContext(summary.id, summary.activePlanPath, summary.planStatus).catch(() => undefined);
  }

  layout(): ConversationLayout {
    return {
      openConversationIds: this.openConversations,
      activeConversationId: this.activeSession.id
    };
  }

  async persistLayout(): Promise<void> {
    await this.preferences.setConversationLayout(this.layout());
  }

  scheduleLayoutPersist(): void {
    if (this.disposed) return;
    this.layoutWritePending = true;
    if (this.layoutWriteTimer) this.cancelTimer(this.layoutWriteTimer);
    this.layoutWriteTimer = this.scheduleTimer(() => {
      this.layoutWriteTimer = undefined;
      void this.flushScheduledLayout();
    }, ConversationController.layoutWriteDebounceMs);
  }

  private scheduleTimer(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    return this.options.schedule ? this.options.schedule(callback, delayMs) : setTimeout(callback, delayMs);
  }

  private cancelTimer(handle: ReturnType<typeof setTimeout>): void {
    if (this.options.cancelSchedule) this.options.cancelSchedule(handle);
    else clearTimeout(handle);
  }

  async flushScheduledLayout(): Promise<void> {
    if (this.layoutWriteInFlight || !this.layoutWritePending) return;
    this.layoutWritePending = false;
    const write = this.persistLayout();
    this.layoutWriteInFlight = write;
    try {
      await write;
    } catch {
      // persistLayout already records the error. A deferred UI write must not
      // turn a tab click into an unhandled rejection.
    } finally {
      this.layoutWriteInFlight = undefined;
      // If another switch happened while the write was in flight, give the
      // user another idle window instead of immediately issuing a second
      // globalState write.
      if (this.layoutWritePending) {
        if (this.disposed) {
          this.layoutWritePending = false;
          void this.persistLayout().catch(() => undefined);
        } else {
          this.scheduleLayoutPersist();
        }
      }
    }
  }

  ordered(): string[] {
    return orderedConversationIds(this.openConversations, (id) => this.preferences.isPinned(id));
  }

  /** Search the loaded conversation, including replies omitted from Webview previews. */
  matchingTurns(sessionId: string, query: string): string[] {
    const needle = query.trim().toLocaleLowerCase();
    const session = this.sessions.get(sessionId);
    if (!needle || !session) return [];
    return session.turns.filter(turn => turnSearchText(turn, true).toLocaleLowerCase().includes(needle)).map(turn => turn.id);
  }

  /** What a tab shows: the loaded conversation if this window has it, the index
   * entry otherwise. */
  summarize(sessionId: string): ConversationSummary | undefined {
    const session = this.sessions.get(sessionId);
    const summary = this.summaries.get(sessionId);
    if (!session && !summary) return undefined;
    return {
      id: sessionId,
      title: this.preferences.title(sessionId) ?? conversationTitle(session ?? summary!),
      updatedAt: session?.updatedAt ?? summary!.updatedAt,
      turnCount: session?.turns.length ?? summary!.turnCount,
      pinned: this.preferences.isPinned(sessionId),
      running: this.options.execution.running(sessionId)
    };
  }

  signature(session: DextHistorySession): string {
    return sessionSignature(session);
  }

  markOutputPosted(session: DextHistorySession): void {
    this.postedSessionSignatures.set(session.id, sessionSignature(session));
  }

  forgetOutputSignature(sessionId: string): void {
    this.postedSessionSignatures.delete(sessionId);
  }

  /** A reloaded Webview document has no cached rows, so every session must be
   * sent in full on the next switch. */
  clearOutputSignatures(): void {
    this.postedSessionSignatures.clear();
  }

  async postConversationState(switchId?: number, hostInitiated = false): Promise<void> {
    const conversationPayload = {
      type: "conversations",
      sessions: this.ordered().flatMap((id) => {
        const summary = this.summarize(id);
        return summary ? [summary] : [];
      }),
      activeId: this.activeSession.id,
      selection: this.conversationSelections.get(this.activeSession.id)
        ?? this.options.application.currentSelection(),
      ...(this.activeSession.activePlanPath ? { planPath: this.activeSession.activePlanPath } : {}),
      planStatus: this.activeSession.planStatus ?? "new",
      ...(this.activeSession.resource ? { resource: this.activeSession.resource } : {}),
      ...(switchId !== undefined ? { switchId } : {}),
      ...(hostInitiated ? { hostInitiated: true as const } : {})
    } satisfies ConversationWebviewResponse;
    await this.options.publisher.post(conversationPayload);
  }

  activate(session: DextHistorySession, switchId?: number, hostInitiated = false): void {
    this.selectionRevision++;
    const wasOpen = this.openConversations.includes(session.id);
    this.activeSession = session;
    const cachedSelection = this.conversationSelections.get(session.id);
    const storedSelection = cachedSelection ? undefined : this.preferences.conversationSelection(session.id);
    const selection = cachedSelection
      ?? storedSelection
      ?? defaultConversationSelection(this.options.application.currentSelection());
    this.conversationSelections.set(session.id, selection);
    this.options.application.setAgentSelection(selection);
    if (!wasOpen) {
      this.recentlyClosed = this.recentlyClosed.filter(tab => tab.id !== session.id);
      this.openConversations.push(session.id);
    }
    // Persistence and UI messages are independent. Do not make the webview
    // wait for global-state I/O before it can paint the selected conversation.
    // Layout persistence is intentionally outside the critical path. Rapid tab
    // changes are coalesced and written once after the UI settles.
    this.scheduleLayoutPersist();
    if (!cachedSelection && !storedSelection) {
      void this.preferences.setConversationSelection(session.id, selection).catch(() => {
        // Selection persistence is best effort and must not block switching.
      });
    }
    const sendActiveConversation = (): Promise<void> => this.options.publisher.post({
      type: "activeConversation",
      activeId: session.id,
      selection,
      ...(session.activePlanPath ? { planPath: session.activePlanPath } : {}),
      planStatus: session.planStatus ?? "new",
      ...(session.resource ? { resource: session.resource } : {}),
      ...(switchId !== undefined ? { switchId } : {}),
      ...(hostInitiated ? { hostInitiated: true as const } : {})
    });
    const sendOutputSession = (): Promise<void> => {
      const signature = sessionSignature(session);
      // A running conversation has no stable cached DOM: its live row and
      // buffered events must be restored after the historical payload. Never
      // take the ref path here, because a stale/evicted cache would require a
      // second request that can race the executing replay and leave the view
      // stuck in its loading state.
      const running = this.options.execution.running(session.id);
      if (!running && this.postedSessionSignatures.get(session.id) === signature) {
        return this.options.publisher.post({ type: "outputSessionRef", sessionId: session.id, signature, ...(switchId !== undefined ? { switchId } : {}), ...(hostInitiated ? { hostInitiated: true as const } : {}) });
      }
      this.postedSessionSignatures.set(session.id, signature);
      return this.options.publisher.post({ type: "outputSession", session, ...(switchId !== undefined ? { switchId } : {}), ...(hostInitiated ? { hostInitiated: true as const } : {}) });
    };
    // Keep the historical payload ahead of the live execution replay. If the
    // two posts race, an `executing` row can be rendered first and then be
    // erased when outputSession rebuilds the result pane.
    const switchMessages = async (): Promise<void> => {
      await sendActiveConversation();
      await sendOutputSession();
      await this.options.execution.postActiveExecution(session.id, switchId, hostInitiated);
      // Always republish, not only for a tab that was closed: the running flags
      // in this payload are what the composer sends a queued message from, and a
      // turn that finished while another tab was shown would otherwise keep
      // saying "running" on an already open tab.
      await this.postConversationState(switchId, hostInitiated);
    };
    // The webview paints the selected tab from its local state. Do not make
    // the click handler wait for VS Code's postMessage delivery.
    void switchMessages().catch(() => undefined);
  }

  // A new conversation opens its own tab, while clearing replaces the
  // conversation shown in the tab that is already active.
  async start(replaceActiveTab = false, resource?: ResourceSession, mode?: "code"): Promise<DextHistorySession> {
    this.selectionRevision++;
    const previousSelection = this.conversationSelections.get(this.activeSession.id) ?? this.options.application.currentSelection();
    const index = replaceActiveTab ? this.openConversations.indexOf(this.activeSession.id) : -1;
    if (replaceActiveTab) this.options.application.endAgentSession(this.activeSession.id);
    const session = outputSession();
    if (resource) session.resource = resource;
    this.activeSession = session;
    this.sessions.set(session.id, session);
    const selection = resource
      ? { ...defaultConversationSelection({ ...previousSelection, agentPreset: "" }), mode: "ask" as const }
      : { ...defaultConversationSelection(previousSelection), ...(mode && { mode }) };
    this.conversationSelections.set(session.id, selection);
    this.options.application.setAgentSelection(selection);
    if (index === -1) this.openConversations.push(session.id);
    else this.openConversations[index] = session.id;
    await this.preferences.setConversationSelection(session.id, selection);
    if (resource) await this.history.updateResourceContext(session.id, resource);
    await this.persistLayout();
    // Another tab can be opened while preferences are being written.
    if (this.activeSession.id !== session.id) return session;
    await this.postConversationState(undefined, true);
    return session;
  }

  /** Replaces a conversation's composer controls and synchronizes the active selection. */
  setSelection(sessionId: string, selection: AgentSelection): void {
    this.conversationSelections.set(sessionId, selection);
    if (sessionId === this.activeSession.id) this.options.application.setAgentSelection(selection);
  }

  /** Explicit resource removal also clears saved checkboxes, so re-importing a
   * package does not silently re-enable it in an older conversation. */
  async reconcileInstalledResources(installed: ReadonlySet<string>, installedRules: ReadonlySet<string>): Promise<void> {
    await this.hydrate();
    // Selections outlive the bodies, so every stored conversation is visited,
    // including a tab this window has not saved yet.
    const sessionIds = new Set([...this.history.summaries(true).map((summary) => summary.id), ...this.sessions.keys()]);
    for (const sessionId of sessionIds) {
      const previous = this.conversationSelections.get(sessionId) ?? this.preferences.conversationSelection(sessionId);
      if (!previous?.skills?.length && !previous?.rules?.length) continue;
      const skills = previous.skills?.filter((id) => installed.has(id));
      const rules = previous.rules?.filter((id) => installedRules.has(id));
      if (skills?.length === previous.skills?.length && rules?.length === previous.rules?.length) continue;
      const selection = {
        ...withoutConversationResources(previous),
        ...(skills?.length ? { skills } : {}),
        ...(rules?.length ? { rules } : {})
      };
      this.conversationSelections.set(sessionId, selection);
      if (sessionId === this.activeSession.id) this.options.application.setAgentSelection(selection);
      await this.preferences.setConversationSelection(sessionId, selection);
    }
  }

  // History hands over its own copy of a conversation; an already open one
  // keeps the in-memory instance so that a running turn stays attached to it.
  async open(session: DextHistorySession, initialSelection?: AgentSelection): Promise<void> {
    await this.hydrate();
    const existing = this.sessions.get(session.id) ?? session;
    this.sessions.set(existing.id, existing);
    // Preserve the asynchronous command contract used by history actions;
    // the actual tab activation itself is deliberately detached from IPC.
    await Promise.resolve();
    if (initialSelection) this.conversationSelections.set(existing.id, initialSelection);
    this.activate(existing, undefined, true);
    if (initialSelection) void this.savePendingSelection(existing.id);
  }

  /** Restore one tab per shortcut, even when a previous read is still pending. */
  reopenLastClosed(): Promise<void> {
    const next = this.reopenQueue.then(() => this.restoreClosedTab());
    this.reopenQueue = next.catch(() => undefined);
    return next;
  }

  private async restoreClosedTab(): Promise<void> {
    const revision = this.selectionRevision;
    while (this.recentlyClosed.length) {
      const tab = this.recentlyClosed.at(-1)!;
      let session = await this.readSession(tab.id);
      // A newer selection, closure or deletion wins over a slow history read.
      if (revision !== this.selectionRevision || this.recentlyClosed.at(-1) !== tab) return;
      if (!session && tab.emptyCreatedAt !== undefined) {
        session = { id: tab.id, createdAt: tab.emptyCreatedAt, updatedAt: tab.emptyCreatedAt, turns: [] };
      }
      if (!session) {
        this.recentlyClosed.pop();
        continue;
      }
      this.sessions.set(tab.id, session);
      this.activate(session, undefined, true);
      return;
    }
  }

  async close(sessionId: string, reason: "close" | "forget" = "close"): Promise<void> {
    const visible = this.ordered();
    const index = visible.indexOf(sessionId);
    if (index === -1) return;
    if (this.options.execution.running(sessionId)) {
      throw new Error("Stop this Dext turn before closing its conversation.");
    }
    this.options.application.endAgentSession(sessionId);
    if (reason === "close") {
      const closed = this.sessions.get(sessionId);
      const empty = closed && !closed.turns.length && !closed.resource && !this.summaries.has(sessionId);
      this.recentlyClosed.push({ id: sessionId, ...(empty && { emptyCreatedAt: closed.createdAt }) });
      if (this.recentlyClosed.length > MAX_CLOSED_TABS) this.recentlyClosed.shift();
    }
    this.openConversations = this.openConversations.filter((id) => id !== sessionId);
    this.sessions.delete(sessionId);
    this.postedSessionSignatures.delete(sessionId);
    // Closing is an explicit dismissal, so a pinned conversation must not come
    // back on the next reload — and the Webview already discarded its draft.
    if (this.preferences.isPinned(sessionId)) await this.preferences.setPinned(sessionId, false);
    await this.preferences.setComposerDraft(sessionId, { source: "", attachments: [] });
    if (sessionId !== this.activeSession.id) {
      await this.persistLayout();
      await this.postConversationState();
      return;
    }
    const remaining = visible.filter((id) => id !== sessionId);
    const neighbour = remaining[index] ?? remaining[index - 1];
    const revision = ++this.selectionRevision;
    const session = neighbour ? this.sessions.get(neighbour) ?? await this.loadOpenSession(neighbour) : undefined;
    if (revision !== this.selectionRevision) return;
    if (!session) {
      await this.start();
      return;
    }
    this.activeSession = session;
    const selection = this.conversationSelections.get(session.id)
      ?? this.preferences.conversationSelection(session.id)
      ?? defaultConversationSelection(this.options.application.currentSelection());
    this.conversationSelections.set(session.id, selection);
    this.options.application.setAgentSelection(selection);
    await this.preferences.setConversationSelection(session.id, selection);
    await this.persistLayout();
    await this.postConversationState(undefined, true);
    await this.options.publisher.post({ type: "outputSession", session: this.activeSession, hostInitiated: true });
    await this.options.execution.postActiveExecution(session.id, undefined, true);
  }

  async move(sessionId: string, beforeSessionId: string | null): Promise<void> {
    await this.hydrate();
    const ordered = this.ordered();
    if (!ordered.includes(sessionId) || sessionId === beforeSessionId) return;
    const pinned = this.preferences.isPinned(sessionId);
    const group = ordered.filter((id) => this.preferences.isPinned(id) === pinned && id !== sessionId);
    // Resolve against current tabs, so a late drop cannot reopen a closed tab
    // or move a tab across the pinned boundary.
    if (beforeSessionId !== null && !group.includes(beforeSessionId)) return;
    group.splice(beforeSessionId === null ? group.length : group.indexOf(beforeSessionId), 0, sessionId);
    const other = ordered.filter((id) => this.preferences.isPinned(id) !== pinned);
    this.openConversations = pinned ? [...group, ...other] : [...other, ...group];
    this.scheduleLayoutPersist();
    await this.postConversationState();
  }

  async pin(sessionId: string, pinned: boolean): Promise<void> {
    await this.hydrate();
    await this.preferences.setPinned(sessionId, pinned);
    await this.persistLayout();
    await this.postConversationState();
  }

  // Renaming only replaces the label a conversation is listed under. The agent
  // runners key their provider sessions on the conversation id, which the
  // rename never touches, so a renamed conversation keeps answering in the same
  // agent session it always did.
  async rename(sessionId: string, title: string): Promise<void> {
    await this.preferences.setTitle(sessionId, title);
    await this.postConversationState();
  }

  async forget(sessionId: string): Promise<void> {
    if (this.options.execution.running(sessionId)) {
      throw new Error("Stop this Dext turn before deleting its conversation.");
    }
    await this.hydrate();
    this.recentlyClosed = this.recentlyClosed.filter(tab => tab.id !== sessionId);
    this.sessions.delete(sessionId);
    this.summaries.delete(sessionId);
    this.pendingSelectionSaves.delete(sessionId);
    this.conversationSelections.delete(sessionId);
    await this.preferences.forgetConversationSelection(sessionId);
    if (this.openConversations.includes(sessionId)) {
      await this.close(sessionId, "forget");
      return;
    }
    if (sessionId === this.activeSession.id) await this.start();
    else await this.persistLayout();
  }

  async deleteTurn(turnId: string, sessionId = this.activeSession.id): Promise<DextHistorySession | undefined> {
    await this.hydrate();
    if (this.options.execution.running(sessionId)) {
      throw new Error("Stop this Dext turn before deleting a conversation turn.");
    }
    const session = await this.loadOpenSession(sessionId) ?? await this.history.session(sessionId);
    const index = session?.turns.findIndex((turn) => turn.id === turnId) ?? -1;
    if (!session || index === -1) throw new Error("Conversation turn not found.");
    const removed = await this.history.removeTurn(sessionId, turnId, session.providerSessions);
    if (!removed) throw new Error("Conversation turn not found.");
    removeHistoryRows(session, index, 1);
    session.updatedAt = session.turns.at(-1)?.createdAt ?? session.createdAt;
    if (session.turns.length) session.createdAt = session.turns[0]!.createdAt;
    // Deletion only edits Dext history. Keep the provider session bindings and
    // runner state intact, including when this was the final displayed turn.
    this.postedSessionSignatures.delete(sessionId);
    await this.postConversationState();
    await this.options.publisher.post({ type: "outputSession", session });
    return session;
  }

  // ---- Session ownership used by the execution coordinator ----

  recordTurn(sessionId: string, turn: DextHistorySession["turns"][number]): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.turns.push(turn);
    session.updatedAt = turn.createdAt;
    this.sessions.set(sessionId, session);
  }

  async saveProviderSessions(session: DextHistorySession): Promise<void> {
    // The CLI can report its ID before the first history record exists. Save
    // it again after the turn is stored so the first turn survives a reload.
    for (const [provider, providerSessionId] of Object.entries(session.providerSessions ?? {})) {
      const baseline = session.providerInstructionBaselines?.[provider];
      await this.history.setProviderSession(session.id, provider, providerSessionId, baseline?.sessionId === providerSessionId ? baseline : undefined);
    }
  }

  async savePlanProgress(sessionId: string, path: string, todos: readonly AgentTodoItem[], acceptance?: readonly PlanAcceptanceItem[]): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      // Without a provided list the same plan's stored acceptance survives, so a
      // task-only write during a run cannot drop the user's checks.
      const kept = acceptance ?? (session.planProgress?.path === path ? session.planProgress.acceptance : undefined);
      session.planProgress = {
        path, todos: todos.map((item) => ({ ...item })),
        ...(kept ? { acceptance: kept.map((item) => ({ ...item })) } : {})
      };
    }
    await this.history.updatePlanProgress(sessionId, path, todos, acceptance);
  }

  /** The acceptance group only ever changes from a user's click, so the host
   * answers every accepted toggle with the state it just persisted. */
  async postPlanAcceptance(sessionId: string, path: string, items: readonly PlanAcceptanceItem[]): Promise<void> {
    await this.options.publisher.post({ type: "planAcceptance", sessionId, planPath: path, items: items.map((item) => ({ ...item })) });
  }

  async savePlanContext(sessionId: string, path: string | undefined, status: NonNullable<DextHistorySession["planStatus"]>): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      if (path) session.activePlanPath = path;
      else delete session.activePlanPath;
      session.planStatus = status;
    }
    await this.history.updatePlanContext(sessionId, path, status);
  }

  async saveResource(session: DextHistorySession): Promise<void> {
    if (!session.resource) return;
    await this.history.updateResourceContext(session.id, session.resource);
    await this.options.publisher.post({ type: "resourceContext", sessionId: session.id, resource: session.resource });
    await this.postConversationState();
  }

  async postPlanContext(): Promise<void> {
    await this.options.publisher.post({ type: "planContext", sessionId: this.activeSession.id, ...(this.activeSession.activePlanPath ? { path: this.activeSession.activePlanPath } : {}), status: this.activeSession.planStatus ?? "new" });
  }

  markDisposed(): void {
    this.disposed = true;
  }

  dispose(): void {
    this.markDisposed();
    if (this.layoutWriteTimer) this.cancelTimer(this.layoutWriteTimer);
    this.layoutWriteTimer = undefined;
    // Do not lose the latest tab layout when the extension is disposed during
    // the debounce window. This is a single small global-state write and does
    // not affect the normal tab-switch path.
    void this.flushScheduledLayout();
  }
}
