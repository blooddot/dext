import type { AgentStreamEvent, AgentTodoItem, PlanAcceptanceItem } from "../../../shared/contracts/types.js";
import { agentTodoEvent } from "../../agents/domain/agentTodoTracking.js";
import { identifyPlanAcceptance } from "./planAcceptance.js";

const MARKER = "<!-- dext-todo:";

/** Read the document's task section, excluding examples and other checklists.
 * Checked boxes are explicit document state; prose is never treated as progress.
 * A `###` phase heading is not a task: it labels the steps after it, which the
 * panel collapses into one row so a long plan still reads as phases. */
export function planTodoItems(document: string): AgentTodoItem[] {
  const items: AgentTodoItem[] = [];
  let sectionLevel = 0;
  let fence: string | undefined;
  let phase: string | undefined;
  for (const line of document.split(/\r?\n/)) {
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      if (sectionLevel && heading[1]!.length <= sectionLevel) break;
      if (/^(tasks|todo(?:s)?|任务(?:列表)?|待办(?:事项|列表)?)$/i.test(heading[2]!)) sectionLevel = heading[1]!.length;
      else if (sectionLevel) phase = heading[2]!;
      continue;
    }
    if (!sectionLevel) continue;
    const task = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(\S.*)$/.exec(line);
    if (!task) continue;
    items.push({ id: `plan-${items.length + 1}`, text: task[2]!, status: task[1]?.toLowerCase() === "x" ? "completed" : "pending",
      ...(phase === undefined ? {} : { group: phase }) });
  }
  return items;
}

/** Read the document's `## Acceptance` section: the checks only the user can
 * perform. It is scanned separately from `## Tasks`, so an acceptance item can
 * never become a development task and never takes a `plan-*` ID. */
export function planAcceptanceItems(document: string): PlanAcceptanceItem[] {
  const entries: { text: string; checked: boolean }[] = [];
  let sectionLevel = 0;
  let fence: string | undefined;
  for (const line of document.split(/\r?\n/)) {
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      if (sectionLevel && heading[1]!.length <= sectionLevel) break;
      if (/^(acceptance|user acceptance|验收|用户验收)$/i.test(heading[2]!)) sectionLevel = heading[1]!.length;
      continue;
    }
    if (!sectionLevel) continue;
    const item = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(\S.*)$/.exec(line);
    if (!item) continue;
    entries.push({ text: item[2]!, checked: item[1]!.toLowerCase() === "x" });
  }
  return identifyPlanAcceptance(entries);
}

export type PlanReportChannel = "tool" | "schema" | "comment";

export const PLAN_REPORT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["text", "updates", "blocked", "verification"],
  properties: {
    text: { type: "string", description: "Chat reply summarizing implementation, checks and remaining user acceptance." },
    updates: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "status"],
      properties: { id: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } } } },
    blocked: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "reason"],
      properties: { id: { type: "string" }, reason: { type: "string" } } } },
    verification: { type: "string", enum: ["pending", "passed"] }
  }
};

export function planTodoInstruction(items: readonly AgentTodoItem[], channel: PlanReportChannel = "comment"): string {
  if (!items.length) return "Use your native plan or task-tracking tool, if available, to publish tasks and update their status as you work.";
  const [current, next] = items.filter(item => item.status !== "completed");
  const updates = current ? [{ id: current.id, status: "completed" }] : [];
  if (next) updates.push({ id: next.id, status: "in_progress" });
  const delivery = channel === "tool" ? "Call dext_update_todos for each progress update." : [
    "Send each progress update as a standalone HTML comment in an intermediate assistant message before the next tool call. Use the actual task IDs and statuses (pending, in_progress, completed). Example:",
    `<!-- dext-todo: ${JSON.stringify({ updates })} -->`,
    channel === "schema"
      ? "Keep these comments out of the final JSON. Return all final statuses in updates, plus blocked and verification. Prefix any native task titles with their exact ID, e.g. [plan-1]."
      : 'Use blocked:[{id,reason}] and verification:"passed" in the same JSON comment format.'
  ].join("\n");
  return [
    "Report a task as in_progress when starting it. As soon as each task is verified, report it as completed together with the next task you start. Never wait for the final answer to report progress.",
    delivery,
    "Verify existing work before marking completed. Continue independent tasks, recording only external blockers. Report verification passed only after the requested final audit. Reopen incomplete tasks.",
    "Do not edit the plan or report user-owned ## Acceptance checks. Summarize implementation, checks and remaining user acceptance.",
    JSON.stringify(items.map(({ id, text, status }) => ({ id, text, status })))
  ].join("\n");
}

/** Read explicit progress reports even when the provider hides the rest of a structured reply. */
export function* planTodoReports(text: string): Generator<{ index: number; raw: string; report: unknown }> {
  for (const match of text.matchAll(/<!-- dext-todo:([\s\S]*?)-->/g)) {
    const raw = match[1]!;
    let report: unknown;
    try { report = JSON.parse(raw); } catch { continue; }
    yield { index: match.index, raw, report };
  }
}

/** Hide only our explicit progress protocol, including a marker split across
 * stream chunks. Other prose, HTML comments, and tool output remain untouched. */
export function stripPlanTodoProgress(text: string, streaming = false): string {
  let clean = text.replace(/<!-- dext-todo:[\s\S]*?-->/g, "");
  const incomplete = clean.indexOf(MARKER);
  if (incomplete >= 0) clean = clean.slice(0, incomplete);
  if (streaming) {
    for (let length = Math.min(clean.length, MARKER.length - 1); length > 0; length--) {
      if (clean.endsWith(MARKER.slice(0, length))) return clean.slice(0, -length);
    }
  }
  return clean;
}

/** The raw tail that may still grow into a progress comment: an unterminated
 * marker, or the fragment of one at the very end. */
function pendingMarker(text: string): string {
  let consumed = 0;
  for (const match of text.matchAll(/<!-- dext-todo:[\s\S]*?-->/g)) consumed = match.index + match[0].length;
  const rest = text.slice(consumed);
  const open = rest.indexOf(MARKER);
  if (open >= 0) return rest.slice(open);
  for (let length = Math.min(rest.length, MARKER.length - 1); length > 0; length--) {
    if (rest.endsWith(MARKER.slice(0, length))) return rest.slice(-length);
  }
  return "";
}

/** Scoped to one execution. The document supplies the initial list; only
 * explicit, validated status reports can change it. */
export class PlanTodoProgress {
  private readonly messages = new Map<string, { visible: string; hold: string; processed: Set<string>; length: number }>();
  private readonly items: AgentTodoItem[];
  private readonly blocked = new Map<string, string>();
  private verifying = false;
  verified = false;

  constructor(items: readonly AgentTodoItem[]) { this.items = items.map((item) => ({ ...item })); }

  initial(): AgentStreamEvent { return agentTodoEvent(this.items); }
  snapshot(): AgentTodoItem[] { return this.items.map((item) => ({ ...item })); }
  blockers(): { id: string; reason: string }[] {
    return this.items.filter((item) => item.status !== "completed" && this.blocked.has(item.id))
      .map((item) => ({ id: item.id, reason: this.blocked.get(item.id)! }));
  }
  beginRound(verifying: boolean): void { this.messages.clear(); this.verifying = verifying; this.verified = false; }

  report(value: unknown): AgentStreamEvent[] {
    return this.applyReport(value) ? [this.initial()] : [];
  }

  private applyReport(parsed: unknown): boolean {
    let changed = false;
    if (typeof parsed !== "object" || parsed === null) return false;
    if ("updates" in parsed && !Array.isArray(parsed.updates)) return false;
    const rawUpdates = "updates" in parsed ? parsed.updates as unknown[] : [];
    const updates: Array<{ item: AgentTodoItem; status: AgentTodoItem["status"] }> = [];
    for (const value of rawUpdates) {
      if (typeof value !== "object" || value === null || !("id" in value) || !("status" in value)) break;
      const item = this.items.find((candidate) => candidate.id === value.id);
      if (!item || !["pending", "in_progress", "completed"].includes(typeof value.status === "string" ? value.status : "")) break;
      updates.push({ item, status: value.status as AgentTodoItem["status"] });
    }
    if (updates.length !== rawUpdates.length) return false;
    if (this.verifying && "verification" in parsed && parsed.verification === "passed") this.verified = true;
    if ("blocked" in parsed && Array.isArray(parsed.blocked)) {
      for (const value of parsed.blocked as unknown[]) {
        if (!value || typeof value !== "object" || !("id" in value) || !("reason" in value)) continue;
        if (typeof value.id !== "string" || typeof value.reason !== "string" || !this.items.some((item) => item.id === value.id)) continue;
        if (value.reason.trim()) this.blocked.set(value.id, value.reason.trim().slice(0, 2000));
        else this.blocked.delete(value.id);
      }
    }
    for (const update of updates) {
      if (update.item.status !== update.status) changed = true;
      update.item.status = update.status;
      if (update.status === "completed") this.blocked.delete(update.item.id);
    }
    return changed;
  }

  consume(event: AgentStreamEvent): AgentStreamEvent[] {
    if (event.phase === "todo") {
      // Never infer identity from ordering or a fuzzy title match.
      const updates = (event.todos ?? []).flatMap((item) => {
        const id = /^\[(plan-\d+)\](?:\s|$)/.exec(item.text)?.[1];
        return id ? [{ id, status: item.status }] : [];
      });
      return updates.length ? this.report({ updates }) : [];
    }
    if (event.phase !== "message") return [event];
    const id = event.id ?? "plan-progress";
    const state = this.messages.get(id) ?? { visible: "", hold: "", processed: new Set<string>(), length: 0 };
    // Only the unstripped tail of the previous chunk is rescanned, so the cost per
    // chunk follows the chunk rather than the whole message.
    const base = event.replace ? { visible: "", hold: "", length: 0 } : state;
    const buffer = base.hold + event.text;
    const hold = event.done ? "" : pendingMarker(buffer);
    const fresh = buffer.slice(0, buffer.length - hold.length);
    let changed = false;
    for (const { index, raw, report } of planTodoReports(fresh)) {
      const key = `${base.length + index}:${raw}`;
      if (state.processed.has(key)) continue;
      state.processed.add(key);
      if (this.applyReport(report)) changed = true;
    }
    const visible = base.visible + stripPlanTodoProgress(fresh);
    const output: AgentStreamEvent[] = changed ? [this.initial()] : [];
    if (visible !== state.visible) output.push({ ...event, id, text: visible, replace: true });
    this.messages.set(id, { visible, hold, processed: state.processed, length: base.length + fresh.length });
    return output;
  }
}
