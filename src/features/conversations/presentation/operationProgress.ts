import type { ExecutionMetadata } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";

const labels = {
  waiting: "Waiting", in_progress: "In progress", completed: "Completed",
  failed: "Failed", skipped: "Stopped", blocked: "Needs attention"
};
type Stage = keyof typeof labels;

/** Update one read-only display. A sequence needs a stepper only when it has multiple stages. */
export async function withProgress<T extends { status: string }>(
  metadata: Pick<ExecutionMetadata, "signal" | "renderDisplay">, title: string, stages: string[],
  run: (advance: (stage: number, waiting?: boolean) => void) => Promise<T>
): Promise<T> {
  const { signal } = metadata;
  signal?.throwIfAborted();
  let index = 0;
  function panel(status: Stage, text = labels[status]) {
    if (stages.length <= 1) {
      return ui.Inline({ gap: "md", children: [
        ui.Text({ text: title }),
        ui.Badge({ text, status, motion: "pulse" })
      ] });
    }
    return ui.Card({ title, children: [
      ui.Inline({ gap: "md", children: [ui.Text({ text: stages[index]! }), ui.Badge({ text, status })] }),
      ui.Steps({ motion: { update: { effect: "advance", durationMs: 240 }, success: { effect: "highlight", durationMs: 260 } }, items: stages.map((label, i) => ({ title: label,
        status: i < index ? "completed" : i === index ? status : status === "in_progress" || status === "waiting" ? "pending" : "skipped" })) })
    ] });
  }
  let update = metadata.renderDisplay?.(panel("in_progress"));
  function finish(status: Stage, text?: string) {
    const publish = update;
    update = undefined;
    publish?.(panel(status, text));
  }
  const stop = () => finish("skipped");
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = await run((stage, waiting) => {
      signal?.throwIfAborted();
      index = stage;
      update?.(panel(waiting ? "waiting" : "in_progress"));
    });
    switch (result.status) {
      case "cancelled": finish("skipped", "Cancelled"); break;
      case "partial": finish("blocked", "Partially completed"); break;
      case "unavailable": finish("blocked", "Unavailable"); break;
      case "unverified": finish("blocked", "Unverified"); break;
      case "conflict": finish("blocked", "Conflict"); break;
      case "timeout": finish("failed", "Timed out"); break;
      case "failed": finish("failed"); break;
      case "unchanged": finish("completed", "No changes"); break;
      default: finish("completed");
    }
    return result;
  } catch (error) {
    finish("failed");
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
