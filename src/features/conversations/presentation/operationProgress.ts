import type { ExecutionMetadata } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";

type Stage = "waiting" | "in_progress" | "completed" | "failed" | "skipped";
const labels = { waiting: "Waiting", in_progress: "In progress", completed: "Completed", failed: "Failed", skipped: "Stopped" };

/** Update one read-only card. The operation owns stage changes and its final receipt. */
export async function withProgress<T extends { status: string }>(
  metadata: Pick<ExecutionMetadata, "signal" | "renderDisplay">, title: string, stages: string[],
  run: (advance: (stage: number, waiting?: boolean) => void) => Promise<T>
): Promise<T> {
  const { signal } = metadata;
  signal?.throwIfAborted();
  let index = 0;
  function panel(status: Stage) {
    return ui.Card({ title, children: [
      ui.Inline({ children: [ui.Text({ text: stages[index]! }), ui.Badge({ text: labels[status], status })] }),
      ui.Steps({ items: stages.map((label, i) => ({ title: label,
        status: i < index ? "completed" : i === index ? status : status === "in_progress" || status === "waiting" ? "pending" : "skipped" })) })
    ] });
  }
  let update = metadata.renderDisplay?.(panel("in_progress"));
  function finish(status: Stage) {
    const publish = update;
    update = undefined;
    publish?.(panel(status));
  }
  const stop = () => finish("skipped");
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = await run((stage, waiting) => {
      signal?.throwIfAborted();
      index = stage;
      update?.(panel(waiting ? "waiting" : "in_progress"));
    });
    finish(result.status === "cancelled" ? "skipped" :
      ["partial", "unavailable", "failed", "unverified", "conflict", "timeout"].includes(result.status) ? "failed" : "completed");
    return result;
  } catch (error) {
    finish("failed");
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
