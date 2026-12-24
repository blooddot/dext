import type { AgentTokenUsage, AgentToolKind, TurnTiming } from "../../../shared/contracts/types.js";
import { formatDuration } from "../../../shared/lib/duration.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/ui/components/content/disclosure.js";
import type { UiRenderAdapter } from "../../../shared/ui/rendering/renderAdapter.js";
import { formatCompactionChange } from "../../agents/domain/contextCompaction.js";
import { formatTurnTokenUsage, turnDurationMs, turnTimestamp, turnTokenTotal } from "./turnPresentation.js";

function shortDuration(ms: number): string {
  return ms < 1000 ? formatDuration(ms) : ms < 60000 ? Number((ms / 1000).toFixed(1)) + "s" : formatDuration(ms);
}

function valid(value?: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function contextPercent(usage?: AgentTokenUsage): string {
  const used = usage?.contextTokens, size = usage?.contextWindowTokens;
  return valid(used) && valid(size) && size > 0 ? Math.round(used / size * 100) + "%" : "";
}

const TOOL_LABELS: Record<AgentToolKind, string> = {
  command: "Commands", file: "File operations", mcp: "MCP calls", web: "Web requests", image: "Images", step: "Other tools"
};

function percentage(ms: number, duration: number): string {
  if (ms > 0 && ms / duration < 0.005) return "<1%";
  return Number((ms / duration * 100).toFixed(1)) + "%";
}

function timePanel<E>(adapter: UiRenderAdapter<E>, timing: TurnTiming, duration: number): E {
  const el = adapter.element;
  const line = (label: string, value: string) => el("div", { class: "metric-row" }, [
    el("span", { title: label }, [label]), el("strong", {}, [value])
  ]);
  const times = (values: Record<string, number | undefined>): E[] =>
    Object.entries(values).flatMap(([label, ms]) => valid(ms) ? [line(label, shortDuration(ms))] : []);
  const compactions = timing.compactions;
  const compactionMs = compactions?.timed ? compactions.ms : undefined;
  const agent = times({
    "Agent startup": timing.startupMs,
    "Agent execution": valid(timing.startupMs) || timing.agentCalls || valid(compactionMs)
      ? timing.agentMs - (timing.startupMs ?? 0) - (compactionMs ?? 0) : undefined
  });
  if (compactions && valid(compactionMs)) agent.push(line(`Context compaction (${compactions.timed})`, shortDuration(compactionMs)));
  if (valid(timing.agentCalls)) agent.push(line("Agent calls", String(timing.agentCalls)));
  if (valid(timing.rounds)) agent.push(line("Agent rounds", String(timing.rounds)));
  const milestones = times({ "First response": timing.firstResponseMs, "First text": timing.firstTextMs });
  if (milestones.length) {
    agent.push(el("div", { class: "metric-caption" }, ["Elapsed from turn start"]), ...milestones);
  }
  const tools: E[] = [];
  if (timing.tools) {
    const { groups, peak, slowest } = timing.tools;
    const calls = Object.values(groups).reduce((sum, group) => sum + group.calls, 0);
    tools.push(line("Total calls", String(calls)), line("Peak concurrency", String(peak)));
    tools.push(el("div", { class: "metric-caption" }, ["Cumulative time by tool type"]));
    for (const kind of Object.keys(TOOL_LABELS) as AgentToolKind[]) {
      const group = groups[kind];
      if (group) tools.push(line(TOOL_LABELS[kind] + " (" + group.calls + ")", shortDuration(group.ms)));
    }
    if (peak > 1) tools.push(el("div", { class: "metric-note" }, ["Parallel calls overlap. The bar counts that time once."]));
    if (slowest.length) {
      tools.push(el("div", { class: "metric-caption" }, ["Slowest completed calls"]));
      for (const call of slowest) tools.push(line(call.label, shortDuration(call.ms)));
    }
  }
  const waits = times({
    "User input": timing.waits?.input, "Permission approval": timing.waits?.approval,
    "Form input": timing.waits?.form, "Retry & recovery": timing.waits?.retry
  });
  const local = times({
    "Code initialization": timing.local?.initialization, "Script execution": timing.local?.script,
    "Context preparation": timing.local?.context, "Skill loading": timing.local?.skills,
    "Attachment processing": timing.local?.attachments, "Result processing": timing.local?.result,
    "Change detection": timing.local?.changes,
    "Other local work": timing.local?.other
  });
  const slices = [
    { kind: "agent", label: "Agent & network", ms: timing.agentMs, rows: agent },
    { kind: "tool", label: "Tool execution", ms: timing.toolMs, rows: tools },
    { kind: "waiting", label: "Waiting", ms: timing.waitingMs, rows: waits },
    { kind: "local", label: "Dext processing", ms: timing.localMs, rows: local }
  ].filter(slice => valid(slice.ms) && (slice.ms > 0 || slice.rows.length));
  const largest = slices.reduce((a, b) => a.ms >= b.ms ? a : b);
  const insight = largest.ms > duration / 2
    ? largest.label + " accounts for " + percentage(largest.ms, duration) + " of this turn."
    : "No single stage accounts for more than half of this turn.";
  const sections = slices.map(({ kind, label, ms, rows }) => {
    const value = shortDuration(ms) + " · " + percentage(ms, duration);
    const content = [el("span", {}, [label]), el("strong", {}, [value])];
    if (!rows.length) return el("div", { class: "metric-row metric-category " + kind }, content);
    const trigger = DisclosureTrigger(adapter, [
      ...content, el("i", { class: "codicon codicon-chevron-right", "aria-hidden": "true" }, [])
    ], { class: "metric-row" });
    return Disclosure(adapter, trigger, [el("div", { class: "metric-details" }, rows)],
      { class: "metric-category " + kind, "data-metric": kind });
  });
  return el("section", { class: "metric-panel" }, [
    el("h4", {}, ["Time breakdown", el("span", {}, [shortDuration(duration)])]),
    el("div", { class: "metric-insight" }, [insight]),
    el("div", { class: "metric-bar", "aria-hidden": "true" }, slices.map(slice =>
      el("span", { class: slice.kind, style: "flex-grow:" + slice.ms }, []))),
    ...sections,
    ...(valid(timing.finalAnswerMs) ? [el("div", { class: "metric-response" }, [
      line("Final answer stream", shortDuration(timing.finalAnswerMs))
    ])] : [])
  ]);
}

/** One accessible disclosure shared by the live transcript and History.
 * Unknown fields stay absent, including timing on older saved turns. */
export function turnMetrics<E>(adapter: UiRenderAdapter<E>, usage?: AgentTokenUsage, timing?: TurnTiming): E[] {
  const el = adapter.element;
  const icon = (name: string) => el("i", { class: "codicon codicon-" + name, "aria-hidden": "true" }, []);
  const summary: E[] = [], panels: E[] = [];
  const number = (value: number) => value.toLocaleString("en-US");
  const row = (label: string, value: string, kind = "") => el("div", { class: "metric-row " + kind }, [
    el("span", {}, [label]), el("strong", {}, [value])
  ]);
  const duration = turnDurationMs(timing);
  if (timing && duration > 0) {
    summary.push(el("span", {}, [icon("clock"), shortDuration(duration)]));
    panels.push(timePanel(adapter, timing, duration));
  }
  const completed = timing?.compactions?.completed;
  if (usage || completed?.length) {
    usage ??= {};
    const values: E[] = [];
    const total = turnTokenTotal(usage);
    const tokens = (label: string, value?: number, sub = false) => {
      if (valid(value)) values.push(row(label, number(value), sub ? "metric-sub" : ""));
    };
    if (valid(total)) summary.push(el("span", {}, [icon("dashboard"), formatTurnTokenUsage(usage)]));
    tokens("Total tokens", total);
    tokens("Input", usage.inputTokens);
    tokens("Cache read", usage.cachedInputTokens, true);
    tokens("Cache write", usage.cacheWriteTokens, true);
    tokens("Output", usage.outputTokens);
    tokens("Reasoning", usage.reasoningTokens, true);
    if (valid(usage.outputTokens) && duration > 0) {
      values.push(row("Avg. output over turn", "≈ " + Number((usage.outputTokens * 1000 / duration).toFixed(1)) + " tok/s"));
    }
    if (valid(usage.estimatedCostUsd)) values.push(row("Estimated cost", "$" + usage.estimatedCostUsd.toFixed(4)));
    if (valid(usage.contextTokens)) {
      const percent = contextPercent(usage);
      const window = percent && usage.contextWindowTokens ? " / " + number(usage.contextWindowTokens) : "";
      values.push(row("Context used", number(usage.contextTokens) + window));
      const ring = el("i", { class: "metric-ring", "aria-hidden": "true", style: "--used:" + (percent || "0%") }, []);
      summary.push(el("span", {}, [ring, (percent || number(usage.contextTokens)) + " context"]));
    }
    if (completed?.length) {
      values.push(row("Compactions", number(completed.length)));
      completed.forEach((result, index) => {
        const change = formatCompactionChange(result);
        if (change) values.push(row(`#${index + 1}`, change, "metric-sub"));
      });
    }
    if (values.length) panels.push(el("section", { class: "metric-panel" }, [
      el("h4", {}, ["Token usage", ...(timing?.model ? [el("span", {}, [timing.model])] : [])]), ...values
    ]));
  }
  if (panels.length && !summary.length) summary.push(el("span", {}, ["Token usage"]));
  if (valid(timing?.endedAt)) {
    const end = turnTimestamp(new Date(timing.endedAt));
    summary.push(el("span", { class: "turn-end-time", title: "Ended " + end.full }, [end.compact]));
  }
  // An instant turn can have a timestamp without any details to expand.
  if (!panels.length) return summary;
  const trigger = DisclosureTrigger(adapter, summary, { title: "Turn details" });
  return [Disclosure(adapter, trigger, [el("div", { class: "metric-panels" }, panels)], { class: "turn-metrics" })];
}
