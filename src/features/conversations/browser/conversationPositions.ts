import { ConversationNavigation, type ConversationLocation } from "./conversationController.js";

const WHEEL_GESTURE_GAP_MS = 450;

interface PositionOptions {
  viewport: HTMLElement;
  rows: HTMLElement;
  sessionId(): string | undefined;
  expanded(): HTMLElement | undefined;
  reveal(id: string): HTMLDetailsElement | undefined;
  expand(row: HTMLDetailsElement): void;
  hold(): void;
}

/** Only explicit reader actions create history. Stream growth and layout
 * corrections can move the scrollbar without changing the reader's intent. */
export class ConversationPositions {
  private readonly history = new ConversationNavigation();
  private pending: ConversationLocation | undefined;
  private gesture: ConversationLocation | undefined;
  private lastWheel = -Infinity;

  constructor(private readonly options: PositionOptions) {}

  retain(ids: readonly string[]): void {
    this.history.retain(ids);
  }

  private current(): ConversationLocation | undefined {
    const sessionId = this.options.sessionId();
    if (!sessionId) return;
    if (this.pending?.sessionId === sessionId) return this.pending;
    const { viewport, rows } = this.options;
    const top = viewport.getBoundingClientRect().top;
    // Find the row crossing the top edge without measuring every history row.
    let low = 0;
    let high = rows.children.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (rows.children[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1;
      else high = mid;
    }
    const row = rows.children[low];
    const expanded = this.options.expanded();
    return {
      sessionId, rowId: row?.getAttribute("data-turn-id") ?? undefined,
      offset: row ? top - row.getBoundingClientRect().top : viewport.scrollTop,
      expandedId: expanded?.hasAttribute("open") ? expanded.dataset.turnId : undefined
    };
  }

  record(): void {
    const current = this.current();
    this.reset();
    if (current) this.history.record(current);
  }

  private reset(): void {
    this.pending = undefined;
    this.gesture = undefined;
    this.lastWheel = -Infinity;
  }

  beginScroll(wheel = false): void {
    const now = performance.now();
    if (!wheel || now - this.lastWheel > WHEEL_GESTURE_GAP_MS) {
      this.pending = undefined;
      this.gesture = this.current();
    }
    this.lastWheel = wheel ? now : -Infinity;
  }

  scrolled(): void {
    if (!this.gesture) return;
    this.history.record(this.gesture);
    this.gesture = undefined;
  }

  navigate(direction: -1 | 1): string | undefined {
    const current = this.current();
    if (!current) return;
    const target = this.history.navigate(direction, current);
    if (!target) return;
    this.reset();
    this.pending = target;
    return target.sessionId;
  }

  /** Reapply the row offset once a lazy answer arrives and has its real height. */
  restore(loadedId?: string): boolean {
    const location = this.pending;
    if (!location || location.sessionId !== this.options.sessionId()) return false;
    if (loadedId && loadedId !== location.expandedId) return false;
    const { viewport } = this.options;
    const row = location.rowId ? this.options.reveal(location.rowId) : undefined;
    const expanded = location.expandedId ? this.options.reveal(location.expandedId) : undefined;
    // A cached row can already be open while the stepping controls still
    // point at the newest turn. Restore their anchor along with the viewport.
    if (expanded && (!expanded.open || this.options.expanded() !== expanded)) this.options.expand(expanded);
    const align = (): void => {
      this.options.hold();
      if (row) viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top + location.offset;
      else viewport.scrollTop = location.offset;
    };
    align();
    // Reattached collapsed rows initially use their intrinsic height. Correct
    // the offset after Chromium lays out the rows around the restored viewport.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (this.pending !== location || location.sessionId !== this.options.sessionId()) return;
      if (!row || row.isConnected) align();
      if (!expanded?.dataset.awaitingStoredTurn) this.pending = undefined;
    }));
    return true;
  }
}
