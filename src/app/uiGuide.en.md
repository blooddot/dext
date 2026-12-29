# Dext UI Guide

For Dext {{version}}. Open **Dext: View Resources → UI Kit** to search components and examples. Toggle **320 px** to check a sidebar layout. Run each TypeScript block separately in **Code**. See the [Handbook](./HANDBOOK.md) for custom API conventions.

Dext refreshes this guide automatically. Keep team conventions in project rules. Synchronization replaces manual edits.

[Choose components](#choose-components) · [Layout and forms](#layout-and-forms) · [Status and actions](#status-and-actions) · [Compositions](#compositions) · [Live updates](#live-updates) · [Checklist](#checklist) · [Component index](#component-index)

## Choose components

Start with the question the user needs to answer. Lead with the current task or review outcome. Keep evidence, logs and infrequent settings available on demand.

| Need | Suggested components |
| --- | --- |
| One question | `ui.input` for text, `ui.select` or `ui.radio` for one choice, `ui.checkbox` for multiple choices, `ui.confirm` for confirmation |
| Requirements | `ui.form` for simple fields. Use `ui.show` with `ui.Form` or `ui.Dialog` for sections, context and multiple actions |
| Ongoing work | `ui.open` handles events and updates. Use `Steps` for stages, `Progress` for numeric progress and `Trace` for logs |
| Plan, acceptance or code review | Separate findings, files and changes with `Tabs`. Put evidence in `Disclosure` and bound long reports with `ScrollArea` |
| Read-only results | Combine `ui.render` with `Text`, `Markdown`, `KeyValue`, `List` or `Table`. Use `FileTree` and `Diff` for files and patches |

## Layout and forms

Open **UI Kit → Design Tokens** to see colors, type, spacing, corners and control sizes in the active theme. Select it again to return to your draft. Standard single-line fields are 32px tall, compact navigation is 26px and window controls are 24px. Use component properties for layout and meaning. Dext handles theme and interaction states.

- Name the decision in the title and describe its impact in the body. Group related content with `Section` and spacing. Reserve `Card` for independent content. Use `Box` for layout.
- Use `Inline` for short text, status and actions. Set `align: "center"` on `Flex` to align items of different heights. Put flexible content in `FlexItem`. Allow wrapping and avoid fixed page widths.
- Use `compact: true` on a settings `Toolbar`. Set `trailing: true` to push the last item to the end. Keep labels visible and allow settings to wrap.
- Give fields unique `name` values. Set `required: false` for optional feedback. Use `Textarea` for multiple lines and `view.setErrors` for guidance near invalid fields.
- Let the theme supply typography, spacing and status colors. Avoid nested cards, bold paragraphs, text drawings of steps and a separate badge for every stage.

## Status and actions

| Meaning | `status` | Default treatment |
| --- | --- | --- |
| Running | `in_progress` | Blue, emphasize the current stage |
| Success | `completed` | Green, describe the result |
| Not started or skipped | `pending`, `skipped` | Neutral gray, explain skipped work |
| Paused, awaiting confirmation or blocked | `paused`, `waiting`, `blocked` | Explain how to proceed |
| Failure | `failed` | Red, offer a recovery path |

Include readable status text. Omit `status` when unknown. Omit `Progress.value` when the total is unknown.

Preview all five variants and their disabled states in **UI Kit → Inputs → Button**. Use at most one `primary` per action area. Choose a filled `secondary` for a supporting action, a neutral `outline` for alternatives and `ghost` for low-priority actions. Use the tinted, bordered `danger` for stopping or discarding work and explain the consequences. Let the component handle sizing, focus and theme colors. Allow wrapping on narrow screens.

Set `variant` for appearance and preserve `action` and `intent`. Pair `action: "cancel"` with `ghost` for ordinary cancellation or `danger` to stop a workflow. Give destructive submissions their own action. Check `status` and `action` before acting, or `confirmed` for simple confirmations. Closing or cancelling never implies approval.

## Compositions

Find these examples by name in **UI Kit → Compositions**. They demonstrate interfaces without publishing, editing files or committing changes.

### Field states

Enter a one- or two-character project name to see validation feedback. Disabled fields are excluded from validation and submission. Use a read-only `Editor` to keep text selectable and include its value in the submission. Compare enabled and disabled controls under Inputs, and review feedback colors in Alert, Toast and Badge.

```ts
{{fields}}
```

### Workflow progress

The form owns the title, help and collapse behavior. Point `metaId` at a direct `Text` child and `summaryId` at a direct `Inline` child containing only `Text` or `Badge`. Both stay visible when collapsed. For a sequence alone, use `ui.render(ui.Steps({ items }))`. The default orientation adapts to available width, stage count and label lengths.

```ts
{{progress}}
```

This example waits for dismissal. In a workflow, update the task from actual stage results and read settings at stage boundaries. Implement pause behavior in your script.

### Review changes

Show the decision and check summary first. Let users expand the evidence. Keep feedback outside the tabs so it stays available while reviewing files and changes. Identify passed, failed and unverified checks before requesting approval.

```ts
{{review}}
```

Capture the result with `const answer = await ui.show(...)`. Check `answer.status === "submitted"` before branching on `answer.action`. Read feedback from `answer.values.notes`.

### Confirm action

Use specific verbs. Explain what changes and how to keep the current state. Only proceed with discarding changes after an explicit `discard` submission.

```ts
{{confirm}}
```

## Live updates

Give each independently updated component a unique `id`. Update the count, task and stages separately. Send the full current `items` array on retry or rollback. Pair `footer: []` with an `onEvent` handler in `ui.open` to omit the submit bar. This example records one decision and updates the panel even when collapsed.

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

## Checklist

- [ ] The title and first line make the task, conclusion or pending decision clear.
- [ ] Check long titles, paths, URLs, code scrolling and action wrapping at 320 px and full width.
- [ ] Verify status and keyboard focus in dark, light and high-contrast themes. Keep errors near the relevant fields.
- [ ] Check cancellation, dismissal, submission and destructive actions separately.
- [ ] Check updates while collapsed, reopening, switching conversations, retries and final history.

## Component index

Search these names in UI Kit. If the project has a generated `.dext/api/dext.d.ts`, consult it for exact parameters and result types.

| Category | Builders |
| --- | --- |
{{components}}
