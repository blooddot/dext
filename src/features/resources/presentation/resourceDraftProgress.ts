import type { ExecutionMetadata } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { RESOURCE_DIRECTORIES, RESOURCE_LABELS, type ResourceSession } from "../contracts/resourceSession.js";

export type DraftStart = "Read resource" | "Read API scope" | "Read resource guidance" | "Read Skill source";
export type DraftStage = DraftStart | "Generate draft" | "Check draft" | "Choose Skills" | "Check import";
const TASKS: Record<DraftStage, string> = {
  "Read resource": "Reading saved resource", "Read API scope": "Reading selected API files", "Read resource guidance": "Reading resource guidance",
  "Read Skill source": "Reading Skill source", "Generate draft": "Generating the draft", "Check draft": "Checking the draft",
  "Choose Skills": "Choose Skills to import", "Check import": "Checking files for import"
};
type Outcome = "completed" | "failed" | "skipped";

const STATUS_LABELS = { in_progress: "In progress", waiting: "Waiting for selection", completed: "Completed", failed: "Failed", skipped: "Stopped" };

export function renderResourceDraftProgress(render: ExecutionMetadata["renderDisplay"], resource: ResourceSession, start: DraftStart) {
  const importing = start === "Read Skill source";
  const kind = RESOURCE_LABELS[resource.type];
  const editing = start === "Read resource";
  const running = importing ? "Importing Skill" : resource.refactor ? "Refactoring API" : editing ? "Editing " + kind : "Creating " + kind;
  const operation = importing ? "Skill import" : resource.refactor ? "API refactor" : kind + (editing ? " edit" : " creation");
  const ready = importing ? "Import ready for review" : resource.refactor ? "Refactor draft ready" : kind + " draft ready";
  const location = (resource.scope === "project" ? "Project" : "Global") + (resource.target ? " · " + RESOURCE_DIRECTORIES[resource.type] + "/" + resource.target.path : "");
  const stages = importing ? [start, "Check import"] : [start, "Generate draft", "Check draft"];
  let index = 0;
  let task = TASKS[start];

  function panel(status: keyof typeof STATUS_LABELS, error?: string) {
    let title = running;
    if (status === "completed") title = ready;
    if (status === "failed" || status === "skipped") title = operation + (status === "failed" ? " failed" : " stopped");
    const remaining = status === "failed" || status === "skipped" ? "skipped" : "pending";
    return ui.Card({ title, children: [
      ui.Inline({ gap: "md", children: [ui.Text({ text: task }), ui.Badge({ text: STATUS_LABELS[status], status })] }),
      ...(error ? [ui.Alert({ tone: "error", text: error.slice(0, 4000) })] : []),
      ui.Steps({ motion: { update: { effect: "advance", durationMs: 240 }, success: { effect: "highlight", durationMs: 260 } }, items: stages.map((label, i) => ({ title: label, status: i < index ? "completed" : i === index ? status : remaining })) }),
      ui.Text({ text: location, tone: "muted" })
    ] });
  }

  let update = render?.(panel("in_progress"));
  return {
    advance: (stage: DraftStage, attempt: number) => {
      index = stage === "Choose Skills" ? 0 : stages.indexOf(stage);
      task = attempt ? `${stage === "Generate draft" ? "Repair draft" : "Check repair"} · ${attempt}` : TASKS[stage];
      update?.(panel(stage === "Choose Skills" ? "waiting" : "in_progress"));
    },
    finish(status: Outcome, error?: string) {
      update?.(panel(status, error));
      update = undefined;
    }
  };
}
