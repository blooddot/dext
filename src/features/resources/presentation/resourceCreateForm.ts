import type { UiInteraction } from "../../../shared/contracts/types.js";
import { openUi, waitForSubmission } from "../../../shared/ui/api/interactionUi.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import type { ResourceKind, ResourceScope } from "../contracts/resourceSession.js";
import { looksLikeGithubUrl, parseGithubUrl } from "../domain/skillSource.js";

export interface ResourceCreateDefaults {
  type: Exclude<ResourceKind, "mcp">;
  scope: ResourceScope;
  input?: string;
}

function resourceCreateForm(defaults: ResourceCreateDefaults, projectAvailable: boolean) {
  const importing = defaults.type === "skill" && looksLikeGithubUrl(defaults.input ?? "");
  return ui.Form({
    title: "Create resource",
    children: [
      ui.Select({ name: "type", label: "Resource type", defaultValue: importing ? "import" : defaults.type, options: [
        { value: "api", label: "API" }, { value: "rule", label: "Rule" }, { value: "skill", label: "Skill" },
        { value: "import", label: "Skill from GitHub" }
      ] }),
      ui.Select({ name: "scope", label: "Save to", defaultValue: projectAvailable ? defaults.scope : "global",
        options: [...(projectAvailable ? [{ value: "project", label: "Project" }] : []), { value: "global", label: "Global" }] }),
      ui.Textarea({ name: "input", label: "Description", placeholder: "Name and intended behavior",
        hidden: importing, required: !importing, ...(!importing && defaults.input?.trim() && { defaultValue: defaults.input }) }),
      ui.Input({ name: "url", label: "GitHub URL", placeholder: "Paste a GitHub link", hidden: !importing, required: importing,
        ...(importing && { defaultValue: defaults.input }) })
    ],
    footer: [ui.Button({ action: "cancel", label: "Cancel", variant: "ghost" }),
      ui.Button({ action: "submit", label: importing ? "Review import" : "Create", variant: "primary" })]
  });
}

export async function requestResourceCreation(host: UiInteraction, defaults: ResourceCreateDefaults, projectAvailable: boolean, signal?: AbortSignal) {
  const result = await waitForSubmission(openUi(host, resourceCreateForm(defaults, projectAvailable), {
    onChange(event, view) {
      if (event.name !== "type") return;
      const importing = event.value === "import";
      view.updateFields({ input: { hidden: importing, required: !importing }, url: { hidden: !importing, required: importing } });
      view.update("submit", { label: importing ? "Review import" : "Create" });
    },
    onAction({ values }, view) {
      if (values.type === "import") {
        const parsed = parseGithubUrl(String(values.url ?? "").trim());
        if ("error" in parsed) {
          view.setErrors({ url: parsed.error });
          return;
        }
      } else if (values.type === "skill" && looksLikeGithubUrl(String(values.input ?? "").trim())) {
        view.setErrors({ input: "Choose Skill from GitHub to import this URL." });
        return;
      }
      return "submit";
    }
  }, signal));
  if (result.status === "cancelled") return undefined;
  const { type, scope, input, url } = result.values;
  if ((type !== "api" && type !== "rule" && type !== "skill" && type !== "import") || (scope !== "project" && scope !== "global")) {
    throw new Error("Invalid resource type or destination.");
  }
  const request = type === "import" ? url : input;
  if (typeof request !== "string" || !request.trim()) throw new Error("Enter a description or GitHub URL.");
  return { type: type === "import" ? "skill" as const : type, scope, input: request, importing: type === "import" } as const;
}
