## Component guidelines

Use ordinary buttons for actions, tabs or pagination for navigation, switches for toggles and Disclosure for details. Supply an accessible name and `iconOnly: true` on icon-only actions.

### Choose components

**Required** Identify the outcome, exceptions and next step first. Use `ui.render` for read-only results. Keep decision-critical information in the initial view. **Recommended** Choose a pattern below. **Conditional** Adjust thresholds to actual row height, lookup frequency and space.

| Task | Recommended pattern | Search Compositions |
| --- | --- | --- |
| One result or empty collection | `Text` + `Code` or a scoped `Empty` | Simple result / Empty result |
| Run summary or fixes | `Section` for the outcome, `Inline` for counts, optional details and artifact location | Run summary / Repair report |
| Findings or partial success | `Section`, actionable `Alert` if needed, then `List` of `Disclosure` rows, exceptions first | Diagnostic review |
| Comparing tests or reviewing files | `Table` for comparable rows, `Tabs` for independent `FileTree` and `Diff` views | Verification results / Review changes |
| Ongoing work | `ui.open` updates `Steps` for stages or `Progress` for continuous values. Use `Trace` for events | Workflow progress |
| Settings, recovery or approval | `ui.form` for simple fields, `ui.show` with `Form` or `Dialog` for richer decisions | Field states / Recover a run / Confirm action |

For a single question use `ui.input`, `ui.select`, `ui.radio`, `ui.checkbox` or `ui.confirm`.

### Live updates

Choose feedback using the [motion guidelines](#motion-guidelines). Advance the current stage, emphasize changed metrics and move rows by stable keys. Keep errors and recovery actions visible. Update values by the same component `id` to preserve the panel.

Give each independently updated component a unique `id`. Update the count, task and stages separately. Send the full current `items` array on retry or rollback. Pair `footer: []` with an `onEvent` handler in `ui.open` to omit the submit bar.

Both `ui.open` and `ui.show` are silent by default. Set `notify: true` on a `ui.Form` or `ui.Dialog` when the user needs to respond immediately. Here the progress panel omits `notify` and stays silent when opened and updated. Only the separate `ui.confirm` sends a reminder.

```ts
import { ui } from "dext";

let closed = false;
const panel = await ui.open(ui.Form({
  title: "Preflight", collapsible: true, metaId: "count", summaryId: "summary",
  children: [
    ui.Text({ id: "count", text: "1 / 2" }),
    ui.Inline({ id: "summary", children: [ui.Text({ id: "task", text: "Waiting for scope confirmation" })] }),
    ui.Steps({ id: "stages", items: [
      { title: "Confirm scope", status: "waiting" }, { title: "Record decision", status: "pending" }
    ] })
  ], footer: []
}), { onEvent() {}, onClose() { closed = true; } });

try {
  const { confirmed } = await ui.confirm({ message: "Check the current changes?", onCancel: "return" });
  const result = confirmed ? "Scope confirmed" : "Check cancelled";
  if (!closed) {
    await panel.updateComponent("count", { text: "2 / 2" });
    await panel.updateComponent("task", { text: result });
    await panel.updateComponent("stages", { items: [
      { title: "Confirm scope", status: confirmed ? "completed" : "skipped" },
      { title: "Record decision", status: "completed" }
    ] });
  }
  await ui.render(ui.Text({ text: result }));
} finally {
  if (!closed) await panel.close();
  await panel.closed;
}
```

Use `view.getValues()` to read settings, `view.updateFields(...)` for visibility and disabled state, and `view.setValues(...)` to change values. For longer tasks, use `onClose` to stop updates to a dismissed panel. History shows the last valid content.

### Component index

Search these names in UI Kit. If the project has a generated `.dext/api/dext.d.ts`, consult it for exact parameters and result types.

| Category | Builders |
| --- | --- |
{{components}}
