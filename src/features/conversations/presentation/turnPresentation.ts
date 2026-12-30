import { formatDuration } from "../../../shared/lib/duration.js";
import type { InputExecutionResponse, AgentResult, AgentStreamEvent, AgentTokenUsage, ApplyResult, DextResult, TurnTiming, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import { uiResultText } from "./uiInteractionPresentation.js";
import { uiViewText } from "../../../shared/ui/rendering/uiViewPresentation.js";

/** Shared labels and icons for the live conversation and History toolbars. */
export const TURN_EDIT_ACTION = { icon: "edit", label: "Edit input in Dext" } as const;
export const TURN_RETRY_ACTION = { icon: "debug-restart", label: "Retry this turn" } as const;
export const TURN_FORK_ACTION = { icon: "repo-forked", label: "Fork from this turn" } as const;
export const TURN_COPY_ACTION = { icon: "markdown", label: "Copy turn as Markdown" } as const;
export const TURN_COPY_INPUT_ACTION = { icon: "copy", label: "Copy input only" } as const;
export const TURN_ADD_TO_INPUT_ACTION = { icon: "comment-add", label: "Add this turn to Input as an @ reference" } as const;
export const TURN_DELETE_ACTION = { icon: "trash", label: "Delete turn from Dext" } as const;
export const TURN_DELETE_CONFIRMATION = "Delete this turn from Dext?";
export const DELETE_CONFIRMATION_DETAIL = "Only Dext's saved records are removed. CLI sessions and messages are kept, and continuing may still use that context. File changes are not undone.";
export const TURN_RETRY_CONFIRMATION = "Retry this turn? Any write actions may run again.";

export type TurnMode = "agent" | "ask" | "plan" | "code";

/** Local HH:mm:ss without a day period or time zone. */
export function formatTurnTime(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

/** Local date and time for a turn timestamp and its full hover label. */
export function turnTimestamp(date: Date): { time: string; compact: string; full: string } {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const time = formatTurnTime(date);
  return {
    time,
    compact: `${month}/${day} ${time}`,
    full: `${date.getFullYear()}-${month}-${day} ${time}`
  };
}

export function turnModeLabel(mode?: TurnMode): string {
  return mode ? { agent: "Agent", ask: "Ask", plan: "Plan", code: "Code" }[mode] : "Unknown";
}

/** A display-ready mode chip shared by the static History and live Conversation renderers. */
export interface TurnModePresentation {
  value: TurnMode | "unknown";
  label: string;
  title: string;
}

export function presentTurnMode(mode?: TurnMode): TurnModePresentation {
  return {
    value: mode ?? "unknown",
    label: turnModeLabel(mode),
    title: mode ? `Submitted in ${turnModeLabel(mode)} mode` : "Mode was not recorded for this turn"
  };
}

/** The state-free part of a turn both renderers share: one `Worked` line and the
 * answer below it. Neither has a decorative heading of its own. */
export interface TurnRenderModel {
  process: { kind: "process"; detail?: string };
  output: { kind: "output" };
}

/** Compact counts for the turn footer. */
function compactTokenCount(value: number): string {
  const scaled = value >= 1_000_000 ? { size: value / 1_000_000, suffix: "M" }
    : value >= 1_000 ? { size: value / 1_000, suffix: "k" }
      : { size: value, suffix: "" };
  const digits = scaled.suffix && scaled.size < 10 ? 1 : 0;
  return `${scaled.size.toFixed(digits).replace(/\.0$/, "")}${scaled.suffix}`;
}

export function turnTokenTotal(usage?: AgentTokenUsage): number | undefined {
  return usage?.totalTokens
    ?? (usage?.inputTokens !== undefined && usage.outputTokens !== undefined
      ? usage.inputTokens + usage.outputTokens : undefined);
}

export function formatTurnTokenUsage(usage?: AgentTokenUsage): string {
  const total = turnTokenTotal(usage);
  if (total !== undefined && Number.isFinite(total) && total >= 0) return `${compactTokenCount(total)} tokens`;
  // ACP (DeepSeek Harness) reports context occupancy instead of billed usage.
  // Keep that distinction in the label rather than passing it off as a charge.
  const context = usage?.contextTokens;
  if (context === undefined || !Number.isFinite(context) || context < 0) return "";
  const window = usage?.contextWindowTokens;
  return window !== undefined && Number.isFinite(window) && window > 0
    ? `${compactTokenCount(context)}/${compactTokenCount(window)} context`
    : `${compactTokenCount(context)} context`;
}

/** The host's actual edit outcome accompanies the agent's own report. */
export function patchApplicationText(result: AgentResult, application?: ApplyResult): string {
  if (!application) return result.patch ? "Legacy patch ignored; no files were written when loading this conversation." : "";
  return application.status === "applied"
    ? `Automatically applied changes to ${application.files.length} file${application.files.length === 1 ? "" : "s"}.`
    : `Auto-apply ${application.status}: ${application.summary}`;
}

/** The text a result's copy control should place on the clipboard. It follows the
 * same rules as `renderTurnResult`: a result Output does not show is not copied. */
export function resultCopyText(result: DextResult, application?: ApplyResult): string {
  if (result.kind === "historySummarize") return result.text;
  if (result.kind === "historyExport") return result.path ?? ("Export · " + result.status);
  if (result.kind === "apiEdit" || result.kind === "ask" || result.kind === "plan" || result.kind === "skill" || result.kind === "template") return result.text;
  if (result.kind === "agent") return [result.text, patchApplicationText(result, application)].filter(Boolean).join("\n\n");
  if (result.kind === "apply") return `${result.status}: ${result.summary}`;
  // terminal 的返回值是给 API 读的，不进 Output，也就不进复制文本。
  if (result.kind === "terminal") return "";
  if (result.kind === "view") return uiViewText(result);
  if (result.kind === "ui") return uiResultText(result);
  const declared = typeof (result as { kind?: unknown }).kind === "string";
  return declared ? JSON.stringify(result, null, 2) : "";
}

/** Older saved workflows contain executions without a step list. */
export function turnSteps(response: InputExecutionResponse): WorkflowStepResponse[] {
  return response.steps ?? response.executions.map(item => ({ method: item.method.id, state: "success", response: item }));
}

/** Keep console streams and API results in the same order as visible Output. */
export function turnOutputCopyText(steps: readonly WorkflowStepResponse[], error?: string): string {
  const parts: string[] = [];
  let previousStream: WorkflowStepResponse["stream"];
  for (const step of steps) {
    if (step.quiet) continue;
    if (step.stream) {
      // The kernel can split a single write anywhere, including inside JSON.
      if (previousStream?.channel === step.stream.channel) parts[parts.length - 1] += step.stream.text;
      else parts.push(step.stream.text);
    } else if (step.response) {
      parts.push(resultCopyText(step.response.result, step.response.patchApplication));
    } else {
      const summary = [step.method, step.state, step.assignment].filter(Boolean).join(" ");
      parts.push([summary, step.error].filter(Boolean).join("\n"));
    }
    previousStream = step.stream;
  }
  if (error) parts.push(error);
  return parts.filter(Boolean).join("\n\n");
}

/** Usage events are snapshots. A snapshot that reports billed counts replaces
 * the previous billed report; a context-only ACP update merges in so it cannot
 * erase a billed count that arrived earlier in the same turn. */
export function updateTurnTokenUsage(previous: AgentTokenUsage | undefined, next: AgentTokenUsage): AgentTokenUsage {
  const billed = next.totalTokens !== undefined || next.inputTokens !== undefined
    || next.outputTokens !== undefined || next.cachedInputTokens !== undefined;
  return billed ? next : { ...previous, ...next };
}

export function turnUsage(events: readonly AgentStreamEvent[]): AgentTokenUsage | undefined {
  let usage: AgentTokenUsage | undefined;
  for (const event of events) {
    if (event.usage) usage = updateTurnTokenUsage(usage, event.usage);
  }
  return usage;
}

/** Only a measured duration appears in the footer. */
export function turnDurationMs(timing?: TurnTiming): number {
  if (!timing) return 0;
  const ms = timing.agentMs + timing.toolMs + timing.waitingMs + timing.localMs;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export function presentTurn(options: {
  durationMs?: number | undefined;
  timing?: TurnTiming | undefined;
}): TurnRenderModel {
  const duration = options.durationMs;
  // Older records only have per-step durations, with no clock in the footer.
  const detail = turnDurationMs(options.timing) ? "Worked"
    : duration !== undefined && Number.isFinite(duration) && duration > 0
    ? `Worked ${formatDuration(duration)}` : "";
  return {
    process: { kind: "process", ...(detail ? { detail } : {}) },
    output: { kind: "output" }
  };
}

