import type { ExecutionMetadata, PatchChange } from "../../../shared/contracts/types.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { showUi } from "../../../shared/ui/api/interactionUi.js";

export function actionForm(title: string, children: Parameters<typeof ui.Form>[0]["children"], action: string, danger = false, cancel = "Cancel") {
  return ui.Form({ title, children, footer: [
    ui.Button({ label: cancel, action: "cancel", variant: "ghost" }),
    ui.Button({ label: action, action: "submit", variant: danger ? "danger" : "primary" })
  ] });
}

export function exportPreview(label: string, markdown: string) {
  const limit = 4000;
  return { ...actionForm("Export Markdown", [
    ui.Text({ text: label, tone: "muted" }),
    ...(markdown.length > limit ? [ui.Alert({ tone: "info", text: "Preview shortened. The saved file includes the full selection." })] : []),
    ui.Markdown({ source: markdown.slice(0, limit) })
  ], "Save as…", false, "Close preview"), id: "history-export-preview" };
}

export async function submit(metadata: ExecutionMetadata, form: ReturnType<typeof actionForm> & { id?: string }) {
  if (!metadata.ui) throw new Error("Open this action in a Code conversation.");
  const reply = await showUi(metadata.ui, form, metadata.signal);
  metadata.signal?.throwIfAborted();
  return reply.status === "submitted" && reply.action === "submit" ? reply.values : undefined;
}

export async function chooseMany<T>(metadata: ExecutionMetadata, title: string, items: T[],
  describe: (item: T) => { label: string; description: string }, action: string) {
  const selected: T[] = [];
  for (let offset = 0; offset < items.length; offset += 20) {
    const page = items.slice(offset, offset + 20);
    const options = page.map((item, i) => {
      const { label, description } = describe(item);
      return { value: String(i), label: label.slice(0, 1900), description: description.slice(0, 1900) };
    });
    const more = offset + page.length < items.length;
    const label = items.length === page.length ? "Include in this run" : `Items · ${offset + 1}–${offset + page.length} of ${items.length}`;
    const values = await submit(metadata, actionForm(title, [
      ui.CheckboxGroup({ name: "items", label,
        options, required: false, defaultValue: options.map(option => option.value) })
    ], more ? "Next" : action));
    if (!values) return;
    const picks = values.items;
    if (Array.isArray(picks)) selected.push(...page.filter((_, i) => picks.includes(String(i))));
  }
  return selected;
}

export async function chooseOne(metadata: ExecutionMetadata, title: string, label: string, items: { value: string; label: string }[]) {
  if (!items.length) throw new Error("No matching items available.");
  for (let offset = 0; offset < items.length; offset += 50) {
    const options = items.slice(offset, offset + 50);
    if (offset + 50 < items.length) options.push({ value: "__next_page__", label: "Next page" });
    const values = await submit(metadata, actionForm(title, [ui.Select({ name: "item", label, options })], "Continue"));
    if (!values) return;
    if (typeof values.item === "string" && values.item !== "__next_page__") return values.item;
  }
}

export function patchForm(changes: PatchChange[], displayPath: (uri: string) => string) {
  return actionForm("Review changes", changes.map(change => {
    const before = change.before === "" ? [] : change.before.split("\n");
    const after = change.after === "" ? [] : change.after.split("\n");
    const start = (change.range?.start.line ?? 0) + 1;
    const patch = ["@@ -" + start + "," + before.length + " +" + start + "," + after.length + " @@",
      ...before.map(line => "-" + line), ...after.map(line => "+" + line)].join("\n");
    const path = displayPath(change.uri);
    const diff = ui.Diff({ label: path, mode: "inline", patch });
    if (changes.length === 1) return diff;
    return ui.Disclosure({ title: path, meta: "L" + start, children: [diff] });
  }), "Apply", false, "Discard");
}
