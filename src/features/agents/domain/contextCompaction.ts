import type { AgentCompactionResult, AgentStreamEvent, AgentTokenUsage } from "../../../shared/contracts/types.js";

const LABELS = {
  in_progress: "Compacting context…",
  completed: "Context compacted",
  failed: "Context compaction failed",
  cancelled: "Context compaction cancelled",
  stopped: "Context compaction stopped"
};

interface Counts {
  before?: unknown;
  after?: unknown;
  window?: unknown;
  estimated?: boolean;
}

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function formatCompactionChange({ before, after, window, estimated }: AgentCompactionResult): string {
  if (!valid(before) || !valid(after)) return "";
  const estimate = estimated ? "≈" : "";
  if (valid(window) && window > 0) {
    return `${(100 * before / window).toFixed(1)}% → ${estimate}${(100 * after / window).toFixed(1)}%`;
  }
  return `${before.toLocaleString("en-US")} → ${estimate}${after.toLocaleString("en-US")} tokens`;
}

/** Only display paired measurements. Never forward provider summaries to the trace. */
export function compactionEvent(id: string, status: keyof typeof LABELS, counts: Counts = {}): AgentStreamEvent {
  const event: AgentStreamEvent = { phase: "compaction", id, text: LABELS[status], replace: true, done: status !== "in_progress" };
  if (status !== "completed") return event;
  const { before, after, window } = counts;
  event.compactionResult = valid(before) && valid(after) ? {
    before, after, ...(valid(window) && window > 0 ? { window } : {}), ...(counts.estimated ? { estimated: true } : {})
  } : {};
  const change = formatCompactionChange(event.compactionResult);
  if (change) event.text += " · " + change;
  return event;
}

/** Codex and ACP send occupancy separately, on either side of the completion
 * notification. Limit the comparison to one call and the same context window. */
export class CompactionUsage {
  private latest: AgentTokenUsage | undefined;
  private pending: { id: string; before: AgentTokenUsage | undefined; completed: boolean } | undefined;

  observe(usage: AgentTokenUsage): AgentStreamEvent | undefined {
    this.latest = usage;
    const pending = this.pending;
    return pending?.completed ? this.finish(pending.id) : undefined;
  }

  start(id: string): AgentStreamEvent | undefined {
    // ACP can send many summary chunks for the same compaction.
    if (this.pending?.id === id) return undefined;
    this.pending = { id, before: this.latest, completed: false };
    return compactionEvent(id, "in_progress");
  }

  finish(id: string, status: "completed" | "failed" | "cancelled" = "completed"): AgentStreamEvent {
    const pending = this.pending;
    if (pending?.id !== id) return compactionEvent(id, status);
    const { contextTokens: before, contextWindowTokens: window } = pending.before ?? {};
    const after = this.latest?.contextTokens;
    if (status === "completed" && !pending.completed && before !== undefined && after === before) {
      pending.completed = true;
      return compactionEvent(id, status);
    }
    this.pending = undefined;
    return window && window === this.latest?.contextWindowTokens && before !== undefined && after !== undefined && after < before
      ? compactionEvent(id, status, { before, after, window }) : compactionEvent(id, status);
  }
}
