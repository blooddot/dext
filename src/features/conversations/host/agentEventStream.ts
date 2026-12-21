import { randomBytes } from "node:crypto";
import type { AgentStreamEvent } from "../../../shared/contracts/types.js";
import type { ConversationWebviewResponse, LiveAgentEvent } from "../contracts/protocol.js";
import { DEFAULT_HISTORY_LIMITS } from "../contracts/history.js";
import { agentEventKey, appendAgentEvent } from "../domain/agentEventLog.js";
import { truncateMiddle } from "../domain/truncation.js";

export interface AgentEventStreamOptions {
  /** The conversation the Webview currently shows. Background conversations
   * keep their events in the execution snapshot instead of the IPC queue. */
  activeSessionId: () => string;
  disposed: () => boolean;
  post: (event: ConversationWebviewResponse) => void;
  /** Called for every event, including background conversations, so the
   * interaction controller can raise a notification. */
  observe?: (sessionId: string, event: AgentStreamEvent) => void;
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (handle: ReturnType<typeof setTimeout>) => void;
  flushDelayMs?: number;
  maxTextLength?: () => number;
}

/** Rows the Webview replaces in place by provider id. */
function streamRow(event: AgentStreamEvent): boolean {
  return event.phase === "tool" || event.phase === "message" || event.phase === "reasoning";
}

/** Live streams a batch may still remember. Older ones fall back to one full
 * send per frame, which is what they would have done anyway. */
const MAX_REMEMBERED_STREAMS = 64;

interface StreamFrame {
  sessionId: string;
  event: AgentStreamEvent;
  sourceLength: number;
  limit: number;
}

function frameDelta(frame: StreamFrame, previous: StreamFrame | undefined): LiveAgentEvent {
  const { event, limit } = frame;
  if (!previous || !event.replace || event.done) return event;
  const before = previous.event.text;
  if (event.text.startsWith(before)) return { ...event, text: event.text.slice(before.length), replace: false };
  const added = frame.sourceLength - previous.sourceLength;
  if (event.text.length === limit && added > 0 && added < limit) {
    const tail = event.text.slice(-added);
    // A provider may rewrite a snapshot or the configured limit may change.
    // Only send an append if the receiver will reproduce the exact preview.
    if (truncateMiddle(before + tail, limit) === event.text) {
      return { ...event, text: tail, replace: false, previewLimit: limit };
    }
  }
  return event;
}

/** Compacts the coordinator's per-turn log and batches its IPC updates. */
export class AgentEventStream {
  private pending = new Map<string, StreamFrame>();
  /** Text already sent for a live stream, so a growing log travels as deltas
   * instead of resending the whole text on every frame. */
  private sent = new Map<string, StreamFrame>();
  private readonly logPositions = new WeakMap<AgentStreamEvent[], Map<string, number>>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: AgentEventStreamOptions) {}

  /** A cancelled or disconnected CLI may never send its terminal event. */
  finishCompactions(sessionId: string, events: AgentStreamEvent[]): void {
    for (const event of events) {
      if (event.phase === "compaction" && event.id && !event.done) {
        this.append(sessionId, events, { ...event, text: "Context compaction interrupted", done: true, replace: true });
      }
    }
  }

  /** Merges a chunk into the turn's logical event log and publishes it. */
  append(sessionId: string, events: AgentStreamEvent[], event: AgentStreamEvent): AgentStreamEvent {
    let positions = this.logPositions.get(events);
    if (!positions) {
      positions = new Map();
      events.forEach((entry, index) => { const key = agentEventKey(entry); if (key !== undefined) positions!.set(key, index); });
      this.logPositions.set(events, positions);
    }
    const configured = this.options.maxTextLength?.() ?? DEFAULT_HISTORY_LIMITS.maxOutputLength;
    const limit = Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_HISTORY_LIMITS.maxOutputLength;
    const rowKey = agentEventKey(event);
    const continuing = rowKey !== undefined && positions.has(rowKey);
    const update = appendAgentEvent(events, positions, event, limit);
    if (this.options.disposed()) return update;
    this.options.observe?.(sessionId, update);
    const key = `${sessionId}:${rowKey ?? randomBytes(8).toString("hex")}`;
    if (this.options.activeSessionId() !== sessionId) {
      this.sent.delete(key);
      this.pending.delete(key);
      return update;
    }
    if (!continuing) this.sent.delete(key);
    const prior = continuing && !event.replace ? this.pending.get(key) ?? this.sent.get(key) : undefined;
    const sourceLength = (prior?.sourceLength ?? 0) + event.text.length;
    this.pending.set(key, { sessionId, event: update, sourceLength, limit });
    if (this.timer === undefined) this.timer = this.schedule(() => this.flush(), this.options.flushDelayMs ?? 16);
    return update;
  }

  /** Sends everything buffered. The coordinator calls this before a turn is
   * reported finished so no chunk arrives after the final state. */
  flush(): void {
    if (this.timer !== undefined) this.cancel(this.timer);
    this.timer = undefined;
    const pending = this.pending;
    this.pending = new Map();
    for (const [key, frame] of pending) {
      const row = streamRow(frame.event) && frame.event.id;
      const event = row ? frameDelta(frame, this.sent.get(key)) : frame.event;
      if (row) this.remember(key, frame);
      this.options.post({ type: "agentEvent", sessionId: frame.sessionId, event });
    }
  }

  /** A restored view receives the canonical rows, including any unflushed
   * changes. Start its next frame from a fresh baseline. */
  resetSession(sessionId: string): void {
    for (const [key, frame] of this.pending) if (frame.sessionId === sessionId) this.pending.delete(key);
    for (const [key, frame] of this.sent) if (frame.sessionId === sessionId) this.sent.delete(key);
  }

  dispose(): void {
    if (this.timer !== undefined) this.cancel(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.sent.clear();
  }

  private remember(key: string, frame: StreamFrame): void {
    this.sent.delete(key);
    if (frame.event.done) return;
    this.sent.set(key, frame);
    while (this.sent.size > MAX_REMEMBERED_STREAMS) {
      const oldest = this.sent.keys().next().value;
      if (oldest === undefined) break;
      this.sent.delete(oldest);
    }
  }

  private schedule(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    return this.options.schedule ? this.options.schedule(callback, delayMs) : setTimeout(callback, delayMs);
  }

  private cancel(handle: ReturnType<typeof setTimeout>): void {
    if (this.options.cancelSchedule) this.options.cancelSchedule(handle);
    else clearTimeout(handle);
  }
}
