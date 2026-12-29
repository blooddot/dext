import type { DextHistorySession } from "../contracts/history.js";
import type { ConversationSummary } from "../contracts/protocol.js";

const MAX_VISITS = 100;

export interface ConversationLocation {
  sessionId: string;
  /** Anchor to a row so prepending earlier history cannot shift the destination. */
  rowId: string | undefined;
  offset: number;
  expandedId: string | undefined;
}

function sameLocation(a: ConversationLocation | undefined, b: ConversationLocation): boolean {
  return a?.sessionId === b.sessionId && a.rowId === b.rowId && a.expandedId === b.expandedId
    && Math.abs(a.offset - b.offset) < 2;
}

export class ConversationNavigation {
  private back: ConversationLocation[] = [];
  private forward: ConversationLocation[] = [];

  retain(openIds: readonly string[]): void {
    const open = new Set(openIds);
    this.back = this.back.filter(location => open.has(location.sessionId));
    this.forward = this.forward.filter(location => open.has(location.sessionId));
  }

  /** A normal jump starts a new branch, unlike a back/forward traversal. */
  record(location: ConversationLocation): void {
    this.forward.length = 0;
    if (sameLocation(this.back.at(-1), location)) return;
    this.back.push(location);
    if (this.back.length > MAX_VISITS) this.back.shift();
  }

  navigate(direction: -1 | 1, current: ConversationLocation): ConversationLocation | undefined {
    const [from, to] = direction === -1 ? [this.back, this.forward] : [this.forward, this.back];
    while (sameLocation(from.at(-1), current)) from.pop();
    const destination = from.pop();
    if (destination) to.push(current);
    return destination;
  }
}

/** Identity and render generation for the browser conversation view. The
 * Webview can receive a delayed IPC payload after the reader selected another
 * tab, so every asynchronous render callsite compares its generation and the
 * switch id it was created for. */
export class ConversationBrowser {
  private tabs: readonly string[] = [];
  /** The tab the reader selected locally. */
  activeId: string | undefined;
  /** Monotonically identifies the latest tab click. */
  switchId = 0;
  /** Rendering a restored conversation can include Markdown, highlighting and
   * diffs; keep the switch responsive by invalidating older deferred renders. */
  renderGeneration = 0;
  /** The conversation whose DOM is currently painted in the result pane. */
  renderedId: string | undefined;
  /** Signature of that painted DOM, used to restore it from the view cache. */
  renderedSignature: string | undefined;

  /** Commits a tab press locally and returns the id its responses must carry. */
  beginSelection(sessionId: string): number {
    this.setActiveId(sessionId);
    return ++this.switchId;
  }

  /** Host messages without a switch id must not undo a committed local press. */
  acceptsHostActiveId(activeId: string, hostInitiated: boolean, switchId: number | undefined): boolean {
    if (switchId !== undefined) return switchId === this.switchId;
    return hostInitiated || !this.activeId || activeId === this.activeId;
  }

  setActiveId(activeId: string): boolean {
    if (this.activeId === activeId) return false;
    this.activeId = activeId;
    return true;
  }

  setTabs(ids: readonly string[]): void {
    this.tabs = ids;
  }

  adjacentTab(direction: -1 | 1): string | undefined {
    const index = this.activeId ? this.tabs.indexOf(this.activeId) : -1;
    if (index < 0 || this.tabs.length < 2) return undefined;
    return this.tabs[(index + direction + this.tabs.length) % this.tabs.length];
  }

  /** Starts a render and returns the generation a deferred callback checks. */
  beginRender(): number {
    return ++this.renderGeneration;
  }

  isCurrentRender(generation: number, sessionId: string): boolean {
    return generation === this.renderGeneration && this.activeId === sessionId && this.renderedId === sessionId;
  }

  setRendered(sessionId: string, signature: string): void {
    this.renderedId = sessionId;
    this.renderedSignature = signature;
  }

  clearRendered(): void {
    this.renderedId = undefined;
    this.renderedSignature = undefined;
  }

  matchesRendered(sessionId: string, signature: string): boolean {
    return this.renderedId === sessionId && this.renderedSignature === signature;
  }
}

/** A stable identity for the DOM of one conversation. */
export function conversationSignature(session: DextHistorySession): string {
  const last = session.turns.at(-1);
  return `${session.updatedAt}:${session.turns.length}:${last?.id ?? ""}:${last?.process.length ?? 0}`;
}

/** Keep the rendered DOM for recently visited conversations. Rebuilding a long
 * conversation means reparsing every process event and rerendering every diff,
 * which made an ordinary tab switch scale with conversation size. */
export const MAX_CONVERSATION_VIEW_CACHE = 6;

export interface CachedConversationView {
  signature: string;
}

/** Re-inserting a cached conversation makes it the most recently used entry. */
export function putConversationView<T extends CachedConversationView>(
  cache: Map<string, T>,
  sessionId: string,
  view: T
): void {
  cache.delete(sessionId);
  cache.set(sessionId, view);
  while (cache.size > MAX_CONVERSATION_VIEW_CACHE) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

/** Recently visited conversation DOM. The controller owns the cache and its
 * eviction order; the payload is whatever the transcript renderer needs, so the
 * browser controller never imports transcript internals. */
export class ConversationViewStore<T extends CachedConversationView> {
  private readonly views = new Map<string, T>();

  get(sessionId: string): T | undefined {
    return this.views.get(sessionId);
  }

  /** Re-inserting a cached conversation makes it the most recently used entry. */
  put(sessionId: string, view: T): void {
    putConversationView(this.views, sessionId, view);
  }

  delete(sessionId: string): void {
    this.views.delete(sessionId);
  }

  retain(openIds: readonly string[]): void {
    for (const id of this.views.keys()) if (!openIds.includes(id)) this.views.delete(id);
  }

  clear(): void {
    this.views.clear();
  }

  get size(): number {
    return this.views.size;
  }
}

export function takeConversationView<T>(cache: Map<string, T>, sessionId: string): T | undefined {
  return cache.get(sessionId);
}

/** The host can deliver a trimmed or reordered tab strip; the tab actions still
 * address conversations by id, never by position. */
export function conversationTabIds(sessions: readonly ConversationSummary[]): string[] {
  return sessions.map((session) => session.id);
}
