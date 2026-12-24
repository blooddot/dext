import { planProgressSchema, PlanReportStream } from "../../agents/domain/planReporting.js";
import type { AgentStreamEvent, AgentTodoItem, PlanAcceptanceItem } from "../../../shared/contracts/types.js";
import { agentTodoEvent } from "../../agents/domain/agentTodoTracking.js";
import { identifyPlanAcceptance } from "./planAcceptance.js";
import { planSection } from "./planSections.js";

/** Read the document's task section, excluding examples and other checklists.
 * Checked boxes are explicit document state; prose is never treated as progress.
 * A `###` phase heading is not a task: it labels the steps after it, which the
 * panel collapses into one row so a long plan still reads as phases. */
export function planTodoItems(document: string): AgentTodoItem[] {
  const items: AgentTodoItem[] = [];
  let phase: string | undefined;
  for (const { line, title } of planSection(document, "tasks")) {
    if (title) {
      phase = title;
      continue;
    }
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
  for (const { line } of planSection(document, "acceptance")) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(\S.*)$/.exec(line);
    if (!item) continue;
    entries.push({ text: item[2]!, checked: item[1]!.toLowerCase() === "x" });
  }
  return identifyPlanAcceptance(entries);
}

/** Scoped to one execution. The document supplies the initial list; only
 * explicit, validated status reports can change it. */
export class PlanTodoProgress {
  private stream = new PlanReportStream();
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
  beginRound(verifying: boolean): void { this.stream = new PlanReportStream(); this.verifying = verifying; this.verified = false; }

  report(value: unknown): AgentStreamEvent[] {
    return this.applyReport(value) ? [this.initial()] : [];
  }

  private applyReport(value: unknown): boolean {
    const parsed = planProgressSchema.safeParse(value);
    if (!parsed.success) return false;
    const { updates = [], blocked = [], verification } = parsed.data;
    const byId = new Map(this.items.map(item => [item.id, item]));
    if (updates.some(update => !byId.has(update.id)) || blocked.some(block => !byId.has(block.id))) return false;
    if (this.verifying && verification === "passed") this.verified = true;
    for (const { id, reason } of blocked) {
      if (reason.trim()) this.blocked.set(id, reason.trim().slice(0, 2000));
      else this.blocked.delete(id);
    }
    let changed = false;
    for (const { id, status } of updates) {
      const item = byId.get(id)!;
      if (item.status !== status) changed = true;
      item.status = status;
      if (status === "completed") this.blocked.delete(id);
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
    let changed = false;
    const message = this.stream.consume(event, report => { if (this.applyReport(report)) changed = true; });
    const output = changed ? [this.initial()] : [];
    if (message) output.push(message);
    return output;
  }
}
