import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { TraceIcon } from "../../../shared/ui/components/content/traceComponents.js";

export type PlanStatus = "new" | "active" | "running" | "completed" | "failed";

export interface PlanToolbarElements {
  toolbar: HTMLElement;
  target: HTMLButtonElement;
  choose: HTMLButtonElement;
  targetLabel: HTMLElement;
  status: HTMLElement;
  build: HTMLButtonElement;
  edit: HTMLButtonElement;
  detach: HTMLButtonElement;
}

export interface PlanToolbarView {
  document: Document;
  elements: PlanToolbarElements;
  /** A resource draft owns the composer, so the plan toolbar steps aside. */
  hasResource(): boolean;
  inputMode(): string;
  activePlanPath(): string | undefined;
  planStatus(): PlanStatus;
  executing(): boolean;
  stopping(): boolean;
  activeTurnId(): string | undefined;
  /** A preset that runs outside the sandbox blocks a writable build turn. */
  buildRestriction(): string | undefined;
  /** A build this conversation already sent is still being prepared. Reading
   * the plan is an awaited step, so Build must not look clickable while it
   * runs. */
  preparingBuild(): boolean;
  onResourceActive(): void;
}

/** Renders the Plan toolbar from the current execution state. A plan cannot be
 * switched while its current turn is being edited or built, so the chooser and
 * Build stay in sync with what the host would accept. */
export function renderPlanToolbar(view: PlanToolbarView): void {
  const { elements } = view;
  if (view.hasResource()) {
    elements.toolbar.hidden = true;
    view.onResourceActive();
    return;
  }
  const activePlanPath = view.activePlanPath();
  const discussing = view.inputMode() === "ask" && !!activePlanPath;
  const visible = view.inputMode() === "plan" || discussing;
  const planStatus = view.planStatus();
  elements.toolbar.hidden = !visible;
  if (!visible) return;
  elements.targetLabel.textContent = activePlanPath?.split("/").pop() ?? "New plan";
  elements.target.title = activePlanPath ? `Open ${activePlanPath}` : "Select a plan (or hold Shift and drop a file)";
  const labels: Record<PlanStatus, string> = {
    new: "New plan",
    active: "Active",
    running: "Running",
    completed: "Completed",
    failed: "Failed"
  };
  elements.status.textContent = discussing && planStatus === "active" ? "Read-only" : labels[planStatus];
  elements.status.title = "";
  elements.status.dataset.state = "";
  elements.status.hidden = !activePlanPath;
  elements.build.hidden = !activePlanPath || discussing;
  elements.edit.hidden = !discussing;
  elements.detach.hidden = !activePlanPath;
  // Keep the chooser in sync with Build so the host never receives a
  // plan-selection request that it must reject because an execution is active.
  const planLocked = view.executing() || planStatus === "running" || view.preparingBuild();
  elements.edit.disabled = planLocked;
  elements.detach.disabled = planLocked;
  elements.choose.disabled = planLocked;
  // Opening the already-selected document remains useful while it runs. For a
  // new plan, the target button is itself a chooser and must be locked too.
  elements.target.disabled = planLocked && !activePlanPath;
  const planBuildRunning = planStatus === "running" && view.executing();
  // A build this conversation already sent has no turn to stop yet, so Build
  // stays disabled until the host reports its own state. Reading that state on
  // every render keeps a tab switch from making Build clickable again.
  const preparingBuild = !planBuildRunning && view.preparingBuild();
  // Building runs a writable turn, so it applies the selected preset as-is; the
  // host rejects a preset that needs Full access when the tier is not selected.
  const buildRestriction = view.buildRestriction();
  elements.build.disabled = Boolean(buildRestriction) || (planBuildRunning
    ? view.stopping() || !view.activeTurnId()
    : preparingBuild || view.executing() || planStatus === "running" || !activePlanPath);
  elements.build.classList.toggle("executing", planBuildRunning);
  elements.build.classList.toggle("stopping", planBuildRunning && view.stopping());
  elements.build.classList.remove("conflict");
  const buildLabel = elements.build.querySelector("span");
  if (buildLabel) buildLabel.textContent = planBuildRunning ? "Stop" : "Build";
  elements.build.title = buildRestriction ?? (planBuildRunning
    ? view.stopping() ? "Stopping the active plan" : "Stop building the active plan"
    : "Build the active plan");
  elements.build.setAttribute("aria-label", elements.build.title);
  const buildIcon = elements.build.querySelector<HTMLElement>("i");
  if (buildIcon) buildIcon.className = `codicon codicon-${planBuildRunning ? "debug-stop" : "play"}`;
}

/** A plan result links back to its saved document for review or editing. */
export function planActions(
  document: Document,
  planPath: string,
  open: (reference: string) => void
): HTMLElement {
  const adapter = domUiAdapter(document);
  const label = `Plan: ${planPath.split("/").pop() ?? planPath}`;
  const button = renderUiButton(adapter, ui.Button({ action: "open", label, description: `Open ${planPath}` }), { class: "plan-action" }, [
    TraceIcon(adapter, "checklist"), adapter.element("span", {}, [label])
  ]);
  button.addEventListener("click", () => open(planPath));
  return adapter.element("div", { class: "plan-actions" }, [button]);
}
