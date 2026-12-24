import type { AgentTodoItem } from "../../../shared/contracts/types.js";
import type { PlanReportChannel } from "../contracts/agentRunner.js";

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
    "Do not edit the plan or report user-owned acceptance checks in any document language. Summarize implementation, checks and remaining user acceptance.",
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
