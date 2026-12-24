import type { AgentSettings, AgentSettingsOption } from "../platform/webviewProtocol.js";
import { dialogUi as ui } from "../platform/browser/ui/dialogUi.js";

/** Keep unsaved edits per profile. The host owns profile identity, storage and discovery. */
export async function editAgentSettings(profiles: readonly AgentSettingsOption[]): Promise<AgentSettings | undefined> {
  const drafts = new Map(profiles.map(profile => [profile.id, { ...profile }]));
  let current = drafts.values().next().value;
  if (!current) return;
  const view = ui.open(ui.Dialog({
    title: "Configure Agent",
    children: [
      ui.Select({ name: "profile", label: "Agent profile", defaultValue: current.id,
        options: profiles.map(({ id, label }) => ({ value: id, label })) }),
      ui.Input({ name: "command", label: "CLI command", required: false, defaultValue: current.command }),
      ui.Input({ name: "models", label: "Supported models", required: false, hidden: current.models === undefined,
        description: "Separate model names with commas. Leave empty for the CLI default.", defaultValue: current.models ?? "" })
    ],
    footer: [
      ui.Button({ action: "cancel", label: "Cancel" }),
      ui.Button({ action: "save", label: "Save", variant: "primary" })
    ]
  }), {
    onChange(event, controls) {
      const value = typeof event.value === "string" ? event.value : "";
      if (event.name === "profile") {
        const profile = drafts.get(value);
        if (!profile) return;
        current = profile;
        controls.updateFields({
          command: { value: profile.command },
          models: { hidden: profile.models === undefined, value: profile.models ?? "" }
        });
      } else if (current && (event.name === "command" || event.name === "models")) {
        current[event.name] = value;
      }
    },
    onAction({ values }, controls) {
      if (typeof values.models === "string" && values.models.trim() && !values.models.split(",").some(model => model.trim())) {
        controls.setErrors({ models: "Enter model names or clear the field to use the CLI default." });
        return;
      }
      return "submit";
    }
  });
  const result = await view.closed;
  if (result?.status !== "submitted" || result.values.profile !== current.id) return;
  return { id: current.id, command: String(result.values.command ?? ""),
    ...(current.models !== undefined && { models: String(result.values.models ?? "") }) };
}
