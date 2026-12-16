/** The mode and provider belong to the queued message. Permissions remain
 * controlled by the host when the conversation becomes idle. */
export interface QueuedTurn {
  mode: "agent" | "ask" | "plan" | "code";
  source: string;
  queuedAgent?: { profileId: string; model: string; reasoningEffort: string; speed: string; serviceTier: string };
  planPath?: string;
  resourceSource?: "describe" | "import";
}

export class QueuedTurns {
  private readonly turns = new Map<string, QueuedTurn[]>();
  private readonly sending = new Map<string, { index: number; turnId?: string }>();
  private readonly paused = new Set<string>();

  queue(sessionId: string, turn: QueuedTurn): void {
    const queue = this.turns.get(sessionId) ?? [];
    queue.push(turn);
    this.turns.set(sessionId, queue);
  }

  list(sessionId: string): readonly QueuedTurn[] {
    return this.turns.get(sessionId) ?? [];
  }

  pending(sessionId: string): boolean { return this.sending.has(sessionId); }
  isPaused(sessionId: string): boolean { return this.paused.has(sessionId); }

  pause(sessionId: string): void {
    if (this.turns.has(sessionId)) this.paused.add(sessionId);
  }

  resume(sessionId: string): void { this.paused.delete(sessionId); }

  move(sessionId: string, from: number, to: number): void {
    const queue = this.turns.get(sessionId);
    if (!queue?.[from] || !queue[to] || this.pending(sessionId)) return;
    const [turn] = queue.splice(from, 1);
    queue.splice(to, 0, turn!);
  }

  remove(sessionId: string, index: number): void {
    if (this.pending(sessionId)) return;
    const queue = this.turns.get(sessionId);
    queue?.splice(index, 1);
    if (!queue?.length) this.delete(sessionId);
  }

  /** Hold the head until the host accepts it. Multiple idle notifications
   * can arrive between posting executeInput and receiving executing. */
  dispatch(sessionId: string): QueuedTurn | undefined {
    const head = this.list(sessionId)[0];
    if (!head || this.pending(sessionId) || this.isPaused(sessionId)) return undefined;
    this.sending.set(sessionId, { index: 0 });
    return head;
  }

  /** Explicit steering can bypass a paused queue. While awaiting the result
   * only appends are allowed, so even identical messages keep their index. */
  steer(sessionId: string, index: number, turnId: string): QueuedTurn | undefined {
    const turn = this.list(sessionId)[index];
    if (!turn || this.pending(sessionId)) return undefined;
    this.sending.set(sessionId, { index, turnId });
    return turn;
  }

  steeringIndex(sessionId: string): number | undefined {
    const pending = this.sending.get(sessionId);
    return pending?.turnId ? pending.index : undefined;
  }

  acknowledge(sessionId: string, accepted: boolean, turnId?: string): boolean {
    const pending = this.sending.get(sessionId);
    if (!pending || pending.turnId !== turnId) return false;
    this.sending.delete(sessionId);
    if (accepted) this.remove(sessionId, pending.index);
    else this.pause(sessionId);
    return true;
  }

  delete(sessionId: string): void {
    this.turns.delete(sessionId);
    this.paused.delete(sessionId);
    this.sending.delete(sessionId);
  }

  retain(sessionIds: readonly string[]): void {
    for (const id of this.turns.keys()) if (!sessionIds.includes(id)) this.delete(id);
  }

  sessions(): IterableIterator<string> { return this.turns.keys(); }

  replace(turns: Record<string, QueuedTurn | QueuedTurn[]>, paused: string[] = []): void {
    this.turns.clear();
    this.sending.clear();
    this.paused.clear();
    for (const [id, queue] of Object.entries(turns)) {
      for (const turn of Array.isArray(queue) ? queue : [queue]) this.queue(id, turn);
    }
    for (const id of paused) this.pause(id);
  }

  toRecord(): Record<string, QueuedTurn[]> { return Object.fromEntries(this.turns); }

  // After a reload an unacknowledged send needs a human decision before retrying.
  pausedIds(): string[] { return [...new Set([...this.paused, ...this.sending.keys()])]; }
}
