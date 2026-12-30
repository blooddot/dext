import type { UiInteraction } from "../../../shared/contracts/types.js";
import { openUi, waitForSubmission } from "../../../shared/ui/api/interactionUi.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { UI_LIMITS } from "../../../shared/ui/contracts/uiForm.js";
import type { DextApi } from "../../../shared/lib/dextApi.js";
import type { ApiRefactorRange, ResourceScope, ResourceSession, ResourceTarget } from "../contracts/resourceSession.js";
import { refactorFindingInstruction, type RefactorStructure } from "../domain/apiRefactorQuality.js";

export type RefactorDefaults = NonNullable<Parameters<DextApi<unknown>["api"]["refactor"]>[0]>;
interface RefactorScope {
  path: string;
  scope: ResourceScope;
  range: ApiRefactorRange;
  shared: boolean;
  mode: NonNullable<ResourceSession["refactor"]>;
  cleanup: boolean;
}
interface ReviewedScope {
  target: ResourceTarget;
  structure: RefactorStructure;
}

const goals = ["Extract focused functions", "Simplify entry orchestration", "Consolidate duplicate implementations",
  "Remove demonstrably unused private code", "Improve internal names and types"];
const moduleGoals = ["Extract shared functions across files", "Move or rename modules by responsibility", "Simplify dependencies and remove cycles"];
const cleanupGoals = ["Merge fragmented modules", "Delete obsolete private modules"];

function actions(label: string) {
  return [ui.Button({ action: "cancel", label: "Cancel", variant: "ghost" }), ui.Button({ action: "submit", label, variant: "primary" })];
}

function scopeForm(defaults: RefactorScope, project: boolean) {
  const directory = typeof defaults.range === "object" ? defaults.range.directory : undefined;
  return ui.Form({ title: "Refactor API", children: [
    ui.Select({ name: "scope", label: "Resource location", options: [
      ...(project ? [{ value: "project", label: "Project" }] : []), { value: "global", label: "Global" }
    ], defaultValue: defaults.scope }),
    ui.Input({ name: "path", label: "Module path", placeholder: "team/review.ts", description: "Relative to api/",
      ...(defaults.path && { defaultValue: defaults.path }) }),
    ui.Select({ name: "range", label: "Files to refactor", options: [
      { value: "single", label: "Current file" }, { value: "dependencies", label: "Entry and dependencies" },
      { value: "namespace", label: "Namespace" }, { value: "directory", label: "Module directory" }
    ], defaultValue: typeof defaults.range === "string" ? defaults.range : "directory" }),
    ui.Input({ name: "directory", label: "Module directory", placeholder: "team/helpers", hidden: directory === undefined,
      required: directory !== undefined, ...(directory && { defaultValue: directory }) }),
    ui.Select({ name: "mode", label: "Changes allowed", options: [
      { value: "single", label: "Edit selected files" }, { value: "split", label: "Split into private modules" },
      { value: "modules", label: "Reorganize modules" }
    ], defaultValue: defaults.mode }),
    ui.Switch({ name: "shared", label: "Include shared modules", defaultValue: defaults.shared }),
    ui.Switch({ name: "cleanup", label: "Allow deleting obsolete private modules", hidden: defaults.mode !== "modules", defaultValue: defaults.cleanup })
  ], footer: actions("Review scope") });
}

function fileDetails(label: string, paths: string[]) {
  if (!paths.length) return [];
  return [ui.Disclosure({ title: label, meta: String(paths.length), children: [ui.CodeBlock({ code: paths.join("\n") })] })];
}

async function reviewGoals(host: UiInteraction, scope: RefactorScope, review: ReviewedScope, input: string, signal?: AbortSignal) {
  const { target, structure } = review;
  const imports = new Set(target.selection?.modules?.importsOnly);
  const files = [target.path, ...(target.files ?? []).map(file => file.path.slice(4))].filter(path => !imports.has(path));
  const findings = structure.findings.filter(finding => !imports.has(finding.path.slice(4)));
  const options = [...goals, ...(scope.mode === "modules" ? moduleGoals : []), ...(scope.cleanup ? cleanupGoals : [])];
  const instructions: string[] = [];
  // Page the options as well as their descriptions to stay within the form wire limits.
  const pageSize = 40;
  for (let offset = 0; ; offset += pageSize) {
    const page = findings.slice(offset, offset + pageSize);
    const more = offset + page.length < findings.length;
    const form = ui.Form({ title: "Review refactor", children: [
      ui.Code({ text: (scope.scope === "project" ? "Project" : "Global") + " · api/" + target.path }),
      ...(scope.cleanup ? [ui.Alert({ tone: "warning", text: "This scope allows deleting obsolete private modules. Review any deletions in the diff before applying." })] : []),
      ...fileDetails("Files to refactor", files),
      ...fileDetails("Read-only shared modules", target.selection?.readOnly ?? []),
      ...fileDetails("Imports only", [...imports]),
      ...(scope.shared ? fileDetails("Affected API entries", target.selection?.entries ?? []) : []),
      ...(page.length ? [ui.CheckboxGroup({ name: "findings", label: findings.length > pageSize
        ? `Structure findings · ${offset + 1}–${offset + page.length} of ${findings.length}` : "Structure findings",
        required: false, options: page.map(({ path, issue }, index) => ({ value: String(index),
          label: (issue.function + " · " + issue.message).slice(0, UI_LIMITS.label),
          description: `${path}:L${issue.line} · ${issue.severity}. ${issue.suggestion}` })),
        defaultValue: page.map((_, index) => String(index)) })]
        : [ui.Text({ text: structure.main?.structure ? "No Structure findings in the selected files." : "No Structure findings available for this scope.", tone: "muted" })]),
      ...(!more ? [ui.Disclosure({ title: "Refactoring goals", open: !findings.length && !input, children: [
        ui.CheckboxGroup({ name: "goals", label: "Goals", required: false, options, defaultValue: !findings.length && !input ? goals : [] })
      ] }), ui.Textarea({ name: "input", label: "Additional instructions", required: false, ...(input.trim() && { defaultValue: input }) })] : [])
    ], footer: actions(more ? "Next findings" : "Generate draft") });
    const reply = await waitForSubmission(openUi(host, form, {
      onAction({ values }, view) {
        if (!more && !instructions.length && !(Array.isArray(values.findings) && values.findings.length) && !(Array.isArray(values.goals) && values.goals.length) && !String(values.input ?? "").trim()) {
          view.setErrors({ input: "Select a finding or goal, or enter instructions." });
          return;
        }
        return "submit";
      }
    }, signal));
    if (reply.status === "cancelled") return;
    const { values } = reply;
    if (Array.isArray(values.findings)) for (const index of values.findings) instructions.push("- " + refactorFindingInstruction(page[Number(index)]!));
    if (!more) {
      if (Array.isArray(values.goals)) instructions.push(...values.goals.map(goal => "- " + goal));
      if (typeof values.input === "string" && values.input.trim()) instructions.push(values.input.trim());
      return instructions.join("\n");
    }
  }
}

export async function requestApiRefactor(host: UiInteraction, options: RefactorDefaults, project: boolean, current: ResourceSession | undefined,
  inspect: (scope: RefactorScope) => Promise<ReviewedScope>, signal?: AbortSignal) {
  if (options.directory !== undefined && options.range && options.range !== "single") throw new Error("Choose either directory or range.");
  if (options.cleanup && options.mode !== "modules") throw new Error("Cleanup requires modules mode.");
  let scope: RefactorScope = { path: options.path ?? "", scope: project ? options.scope ?? "project" : "global",
    range: options.directory === undefined ? options.range ?? "single" : { directory: options.directory },
    shared: options.shared ?? false, mode: options.mode ?? "single", cleanup: options.cleanup ?? false };
  let review: ReviewedScope | undefined;
  if (current) {
    const selection = current.target?.selection;
    const range = selection?.range ?? "single";
    if (current.type !== "api" || !current.refactor || !current.target || (options.path && current.target.path !== options.path)
      || (options.scope && current.scope !== options.scope) || (options.mode && current.refactor !== options.mode)
      || (options.shared !== undefined && options.shared !== (selection?.shared ?? false))
      || (options.cleanup !== undefined && options.cleanup !== (selection?.modules?.cleanup ?? false))
      || (options.range && options.range !== range) || (options.directory !== undefined && (typeof range !== "object" || range.directory !== options.directory))) {
      throw new Error("Open a new Code conversation to refactor a different target or scope.");
    }
    scope = { path: current.target.path, scope: current.scope, mode: current.refactor, range: selection?.range ?? "single",
      shared: selection?.shared ?? false, cleanup: selection?.modules?.cleanup ?? false };
    review = await inspect(scope);
  } else {
    const reply = await waitForSubmission(openUi(host, scopeForm(scope, project), {
      onChange(event, view) {
        if (event.name === "range") view.updateField("directory", { hidden: event.value !== "directory", required: event.value === "directory" });
        if (event.name === "mode") view.updateField("cleanup", { hidden: event.value !== "modules" });
      },
      async onAction({ values }, view) {
        const { range, mode } = values;
        if ((range !== "single" && range !== "dependencies" && range !== "namespace" && range !== "directory")
          || (mode !== "single" && mode !== "split" && mode !== "modules") || (values.scope !== "project" && values.scope !== "global")) throw new Error("Invalid refactoring scope.");
        scope = { path: String(values.path).trim(), scope: values.scope, range: range === "directory" ? { directory: String(values.directory).trim() } : range,
          mode, shared: values.shared === true, cleanup: mode === "modules" && values.cleanup === true };
        try {
          review = await inspect(scope);
        } catch (error) {
          signal?.throwIfAborted();
          const message = error instanceof Error ? error.message : String(error);
          view.setErrors({ [message.includes("shared") ? "shared" : message.includes("directory") && range === "directory" ? "directory" : "path"]: message });
          return;
        }
        return "submit";
      }
    }, signal));
    if (reply.status === "cancelled") return;
  }
  if (!review) throw new Error("The selected refactor scope is unavailable.");
  const input = await reviewGoals(host, scope, review, options.input ?? "", signal);
  if (input === undefined) return;
  const resource: ResourceSession = { ...current, type: "api", scope: scope.scope, refactor: scope.mode, target: review.target };
  if (current?.target !== review.target) delete resource.created;
  return { resource, structure: review.structure, input };
}
