import { ui } from "../../../shared/ui/api/uiComponents.js";
import { RESOURCE_DIRECTORIES, RESOURCE_LABELS, RESOURCE_PAGE_LABELS, type ResourceKind, type ResourceScope } from "../contracts/resourceSession.js";

type Target = { type: ResourceKind; scope: ResourceScope; path: string };

function location({ type, scope, path }: Target) {
  return ui.Inline({ children: [
    ui.Text({ text: RESOURCE_PAGE_LABELS[scope] }), ui.Code({ text: RESOURCE_DIRECTORIES[type] + "/" + path })
  ] });
}

function cancel() {
  return ui.Button({ action: "cancel", variant: "ghost", label: "Cancel" });
}

export function editResourceForm(target: Target, input: string) {
  return ui.Form({ title: "Edit " + RESOURCE_LABELS[target.type], children: [
    location(target),
    ui.Textarea({ name: "input", label: "Changes", placeholder: "Describe the changes to review", ...(input.trim() && { defaultValue: input }) })
  ], footer: [cancel(), ui.Button({ action: "submit", label: "Generate draft", variant: "primary" })] });
}

export function deleteResourceForm(label: string, scope: ResourceScope, targets: string[], skills: string[], index?: string) {
  return ui.Form({ title: "Delete " + label + "?", children: [
    ui.Text({ text: RESOURCE_PAGE_LABELS[scope] + " · Move to Trash" }),
    ...(skills.length ? [ui.Alert({ tone: "warning", text: "This removes the entire pack, including " + skills.join(", ") + "." })] : []),
    ui.CodeBlock({ code: targets.join("\n") }),
    ...(index ? [ui.Text({ text: "Remove the public export and keep private modules." }), ui.Code({ text: index })] : [])
  ], footer: [cancel(), ui.Button({ action: "submit", label: "Move to Trash", variant: "danger" })] });
}

export function sharedFormatForm(scope: ResourceScope, writable: string[], shared: string[], affected: string[]) {
  return ui.Form({ title: "Format shared modules", children: [
    ui.Text({ text: RESOURCE_PAGE_LABELS[scope] + " · Changes stay in the editor for review." }),
    ui.CodeBlock({ code: shared.join("\n") }),
    ...(affected.length ? [ui.Disclosure({ title: "Affected APIs", meta: String(affected.length), children: [
      ui.CodeBlock({ code: affected.join("\n") })
    ] })] : [ui.Text({ text: "No static public callers found." })])
  ], footer: [cancel(), ...(writable.length ? [ui.Button({ action: "skip", label: "Skip shared", variant: "secondary" })] : []),
    ui.Button({ action: "submit", label: "Include shared", variant: "primary" })] });
}
