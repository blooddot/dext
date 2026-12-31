# Composition examples

[UI Guide](./ui-guide.md)

[Simple result](#simple-result) · [Empty result](#empty-result) · [Run summary](#run-summary) · [Diagnostic review](#diagnostic-review) · [Verification results](#verification-results) · [Recover a run](#recover-a-run) · [Repair report](#repair-report) · [Field states](#field-states) · [Workflow progress](#workflow-progress) · [Review changes](#review-changes) · [Confirm action](#confirm-action)

Find these examples by name in **UI Kit → Compositions**. They demonstrate interfaces without publishing, editing files or committing changes.

## Simple result

```ts
{{Simple result}}
```

## Empty result

```ts
{{Empty result}}
```

## Run summary

```ts
{{Run summary}}
```

## Diagnostic review

```ts
{{Diagnostic review}}
```

## Verification results

```ts
{{Verification results}}
```

## Recover a run

```ts
{{Recover a run}}
```

## Repair report

Scan titles and locations, then expand the first finding to compare three runs. Open the explanation for the cause or the test cases to reproduce it. The investigation and analysis each stand alone. This example starts each column at 336px with a 24px gap and stacks them when space runs out.

```ts
{{Repair report}}
```

## Field states

Enter a one- or two-character project name to see validation feedback. Disabled fields are excluded from validation and submission. Use a read-only `Editor` to keep text selectable and include its value in the submission. Compare enabled and disabled controls under Inputs, and review feedback colors in Alert, Toast and Badge.

```ts
{{Field states}}
```

## Workflow progress

The form owns the title, help and collapse behavior. Point `metaId` at a direct `Text` child and `summaryId` at a direct `Inline` child containing only `Text` or `Badge`. Both stay visible when collapsed. For a sequence alone, use `ui.render(ui.Steps({ items }))`. The default orientation adapts to available width, stage count and label lengths.

```ts
{{Workflow progress}}
```

This example waits for dismissal. In a workflow, update the task from actual stage results and read settings at stage boundaries. Implement pause behavior in your script.

## Review changes

Show the decision and check summary first. Let users expand the evidence. Keep feedback outside the tabs so it stays available while reviewing files and changes. Identify passed, failed and unverified checks before requesting approval.

```ts
{{Review changes}}
```

Capture the result with `const answer = await ui.show(...)`. Check `answer.status === "submitted"` before branching on `answer.action`. Read feedback from `answer.values.notes`.

## Confirm action

Use specific verbs. Explain what changes and how to keep the current state. Only proceed with discarding changes after an explicit `discard` submission.

```ts
{{Confirm action}}
```

## Motion examples

Search **UI Kit → Motion** for these examples. Edit the parameters and replay.

### Default button feedback

```ts
{{Button feedback}}
```

### Progress advance

```ts
{{Progress advance}}
```

### Spring card

```ts
{{Spring card}}
```

### Grid wave

```ts
{{Grid wave}}
```

### Timed stages

```ts
{{Timed stages}}
```

### Custom frames

```ts
{{Custom frames}}
```

### Count up

```ts
{{Count up}}
```

### Draw check

```ts
{{Draw check}}
```

### Text reveal

```ts
{{Text reveal}}
```

### Reuse and live updates

Run this in Code. Confirm to update the count and stop shimmer.

```ts
import { ui } from "dext";

const base = ui.motion("Card", { enter: { effect: "fadeUp", distance: 8 } });
const detail = base.with({ enter: { effect: "scaleIn", ease: "spring" } });
const view = await ui.render(ui.Stack({ children: [
  ui.Card({ title: "Build", motion: base.build(), children: [
    ui.Text({ id: "task", text: "Checking", motion: "shimmer" })
  ] }),
  ui.Card({ title: "Tests", motion: detail.build(), children: [
    ui.KeyValue({ id: "count", label: "Passed", value: 0, motion: { update: { effect: "count" } } })
  ] })
] }));
for (const value of [8, 16]) {
  const result = await ui.confirm({ message: "Show next result?", onCancel: "return" });
  if (!result.confirmed) break;
  await view.updateComponent("count", { value });
}
await view.updateComponent("task", { text: "Stopped", motion: "none" });
```

### Static comparison

```ts
import { ui } from "dext";

await ui.show(ui.Dialog({ title: "Review", motion: "none", children: [
  ui.Card({ title: "Result", motion: { enter: "fadeUp" }, children: [ui.Text({ text: "Ready" })] })
] }));
```
