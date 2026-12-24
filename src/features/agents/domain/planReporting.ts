import { z } from "zod";
import type { AgentStreamEvent, AgentTodoItem } from "../../../shared/contracts/types.js";
import type { PlanReporting } from "../contracts/agentRunner.js";

const progress = z.object({
  updates: z.array(z.strictObject({ id: z.string(), status: z.enum(["pending", "in_progress", "completed"]) })),
  blocked: z.array(z.strictObject({ id: z.string(), reason: z.string() })),
  verification: z.enum(["pending", "passed"])
});

/** Intermediate reports may supply only the fields that changed. */
export const planProgressSchema = progress.partial();
const finalReport = z.strictObject({
  text: z.string().describe("Chat reply summarizing implementation, checks and remaining user acceptance."),
  ...progress.shape
});

export const commentReporting: PlanReporting = { instruction: items => planTodoInstruction(items, "comment") };
export const toolReporting: PlanReporting = { instruction: items => planTodoInstruction(items, "tool") };
export const schemaReporting: PlanReporting = {
  instruction: items => planTodoInstruction(items, "schema"),
  final: {
    schema: z.toJSONSchema(finalReport),
    read(text, report) {
      let value: unknown;
      try { value = JSON.parse(text); }
      catch (cause) { throw new Error("The Agent returned an invalid Plan report.", { cause }); }
      const parsed = finalReport.safeParse(value);
      if (!parsed.success) throw new Error("The Agent returned an invalid Plan report.", { cause: parsed.error });
      report(parsed.data);
      return parsed.data.text;
    }
  }
};

function planTodoInstruction(items: readonly AgentTodoItem[], channel: "comment" | "tool" | "schema"): string {
  if (!items.length) return "Use your native plan or task-tracking tool, if available, to publish tasks and update their status as you work.";
  const [current, next] = items.filter(item => item.status !== "completed");
  const updates = current ? [{ id: current.id, status: "completed" }] : [];
  if (next) updates.push({ id: next.id, status: "in_progress" });
  const delivery = channel === "tool" ? "Call dext_update_todos for each progress update." : [
    "Send each progress update as a standalone HTML comment in an intermediate assistant message before the next tool call. Use the actual task IDs and statuses (pending, in_progress, completed). Example:",
    `<!-- dext-todo: ${JSON.stringify({ updates })} -->`,
    channel === "schema"
      ? "Keep these comments out of the final JSON. Return all final statuses in updates, plus blocked and verification. Prefix any native task titles with their exact ID, e.g. [plan-1]."
      : 'If no further tool call is needed, put the standalone completion comment on its own line before the reply. Use blocked:[{id,reason}] and verification:"passed" in the same JSON comment format.'
  ].join("\n");
  return [
    "Current host task state (takes precedence over the document's unchecked boxes):",
    "Report a task as in_progress when starting it. As soon as each task is verified, report it as completed together with the next task you start. Never wait for the final answer to report progress.",
    delivery,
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

const MARKER = "<!-- dext-todo:";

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

/** Keep stream fragments and replacement deduplication local to one round. */
export class PlanReportStream {
  private readonly messages = new Map<string, { visible: string; hold: string; processed: Set<string>; length: number }>();

  consume(event: AgentStreamEvent, reportProgress: (report: unknown) => void): AgentStreamEvent | undefined {
    const id = event.id ?? "plan-progress";
    const state = this.messages.get(id) ?? { visible: "", hold: "", processed: new Set<string>(), length: 0 };
    // Only the unstripped tail of the previous chunk is rescanned, so the cost per
    // chunk follows the chunk rather than the whole message.
    const base = event.replace ? { visible: "", hold: "", length: 0 } : state;
    const buffer = base.hold + event.text;
    const hold = event.done ? "" : pendingMarker(buffer);
    const fresh = buffer.slice(0, buffer.length - hold.length);
    for (const { index, raw, report } of planTodoReports(fresh)) {
      const key = `${base.length + index}:${raw}`;
      if (state.processed.has(key)) continue;
      state.processed.add(key);
      reportProgress(report);
    }
    const visible = base.visible + stripPlanTodoProgress(fresh);
    this.messages.set(id, { visible, hold, processed: state.processed, length: base.length + fresh.length });
    return visible !== state.visible ? { ...event, id, text: visible, replace: true } : undefined;
  }
}
