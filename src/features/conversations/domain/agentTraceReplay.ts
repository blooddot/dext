import { guardPlanDocumentEvents } from "./planDocumentStream.js";
import type { AgentStreamEvent } from "../../../shared/contracts/types.js";
import type { SpillLines } from "../contracts/history.js";

export interface HistoryTraceEvent extends AgentStreamEvent {
  spillLine?: number;
}

/** Traces persisted before the runtime guard may still carry a Plan document.
 * Replaying them through the live guard keeps every historical renderer honest
 * without duplicating the document rule per provider. */
function visibleTrace(events: readonly AgentStreamEvent[], spillLines?: SpillLines): HistoryTraceEvent[] {
  const visible: HistoryTraceEvent[] = [];
  const guard = guardPlanDocumentEvents((event) => visible.push(event));
  for (const [index, event] of events.entries()) {
    const spillLine = spillLines?.[index];
    const row: HistoryTraceEvent = spillLine === undefined ? event : { ...event, spillLine };
    guard(row);
  }
  return visible;
}

/** Prepare a persisted trace for either historical renderer. Stable provider
 * ids are the boundary for deltas; anonymous events remain separate rows. */
export function prepareHistoryTrace(events: readonly AgentStreamEvent[], spillLines?: SpillLines): HistoryTraceEvent[] {
  const rows: HistoryTraceEvent[] = [];
  const positions = new Map<string, number>();
  for (const event of visibleTrace(events, spillLines)) {
    const stream = event.phase === "tool" || event.phase === "compaction" ? event.phase
      : event.phase === "message" || event.phase === "reasoning" ? "prose" : undefined;
    const key = stream && event.id ? `${stream}:${event.id}` : undefined;
    const position = key === undefined ? undefined : positions.get(key);
    if (position === undefined) {
      if (key !== undefined) positions.set(key, rows.length);
      rows.push({ ...event });
      continue;
    }
    const previous = rows[position]!;
    rows[position] = { ...previous, ...event, text: event.replace ? event.text : previous.text + event.text, replace: true };
  }
  return rows;
}
