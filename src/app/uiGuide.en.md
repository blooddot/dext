# Dext UI Guide

For Dext {{version}}. Open **Dext: View Resources → UI Kit** to search components and examples. Toggle **320 px** to check a sidebar layout. Run each TypeScript block separately in **Code**. See the [Handbook](./HANDBOOK.md) for custom API conventions.

Dext refreshes this guide automatically. Keep team conventions in project rules. Synchronization replaces manual edits.

[Choose components](#choose-components) · [Layout and forms](#layout-and-forms) · [Status and actions](#status-and-actions) · [Checklist](#checklist) · [Motion](#motion) · [Compositions](#compositions) · [Live updates](#live-updates) · [Component index](#component-index)

## Choose components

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

### Design references

- **Host requirements** Follow [VS Code Webviews](https://code.visualstudio.com/api/ux-guidelines/webviews) for theming, contrast, keyboard operation and accessible names. Use Dext theme tokens.
- **Design guidance** Use the [Fluent 2](https://fluent2.microsoft.design/layout) four-pixel base to distinguish spacing within and between groups. Keep descriptions near titles as in [Primer lists](https://primer.style/product/components/action-list/). Use descriptive headings as in [Carbon accordions](https://carbondesignsystem.com/components/accordion/usage/).
- **Product examples** Pair findings with locations as in [GitHub code scanning](https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/assessing-code-scanning-alerts-for-your-repository). Show outcomes before logs as in [Actions](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) and [VS Code Testing](https://code.visualstudio.com/docs/debugtest/testing).
- **Dext conventions** Font and control sizes come from UI Kit. Adjust suggested row counts, column widths and disclosure depth to rendered content. This guide works offline.

## Layout and forms

**Recommended hierarchy** Check the theme in **UI Kit → Design Tokens**. Sizes map to `--dext-font-*`. Use the VS Code interface font, weight 600 for headings and 400 for prose. Choose components to express hierarchy.

| Content | Treatment |
| --- | --- |
| Page title and conclusion | A single root `Section` uses task 19px. State the outcome. Standalone `Card` and form titles use title 16px. Avoid repeating the page name |
| Sections and prose | Section headings use section 14px semibold. Body text uses body 14px regular at 1.7 line height. Align both to the start |
| Supporting information | Descriptions use control 13px and `Disclosure.meta` uses caption 12px. Mute IDs and times. Use monospace `Code` for full paths and line numbers |
| Numbers and status | Group short counts in `Inline` with `KeyValue` so labels stay close to values. Reserve `variant: "metric"` for comparing magnitudes, with 24px semibold tabular digits below the label. Use status 12px for short states |

**Recommended spacing** Let the host set page margins. Cards have 16px padding. Component `gap` and `Box.padding` sm/md/lg map to 4/8/12px (space-xs/sm/md). Use 4 for label and value, 8 after headings and within groups, 12 between blocks. Use `Flex({ direction: "column", gap: 16, children })` between larger regions. Add a `Separator` only where spacing leaves a boundary unclear. Limit reports to one card layer with `Section` or borderless `Box` inside.

- Use wrapping `Inline` for short labels and actions. Use `Flex` + `FlexItem` with `wrap: true` for flexible rows. Center controls and top-align multi-line content. Reserve `Stack` for sequential reading.
- Use `Grid` for equal peers. Put independent groups of similar length side by side only when both are readable. Wrap in reading order. Avoid splitting a sentence and a table into equal columns. Wrap long paths and let code blocks scroll horizontally. Fields are 32px tall, compact navigation 26px and icon buttons 24px.
- Use `compact: true` on a settings `Toolbar` and `trailing: true` for the last item. Give fields visible labels and unique `name` values. Set `required: false` for optional feedback. Use `Textarea` for multiple lines and `view.setErrors` beside invalid fields.

### Conditional display and common mistakes

| Avoid | Prefer |
| --- | --- |
| Search and paging on four rows | Show 1–10 rows directly. Above 10, add search for lookup and filters for repeated category review. Page long lists in groups of 10–20. Show navigation only for multiple pages. Use the total for remote data |
| One tab or folding two sentences | Show one section directly. Use tabs for 2–4 independent views. Keep short content visible and summarize long records in 1–2 sentences. Expand critical failures initially |
| A bullet, arrow, icon and status together | Put `Disclosure` directly in an unordered list. Use the issue as title and location or state as `meta`. Show the other dimension first inside. Keep numbering where order matters |
| One paragraph for reasoning, fixes and test names | Lead with the effect of the fix. Use grouped pairs for a few stages and tables for comparable records. Let readers open analysis and test names separately. Limit line length and wrap complete names in `Code` |
| Nested cards or scroll regions | Use the inset guide and row divider on the existing background. Allow one additional disclosure for full evidence. Let the page scroll. Reserve `ScrollArea` for an independent long log when controls must stay visible |
| Hiding every zero or treating missing tests as passed | Keep decisive zeros. Move secondary zeros such as cache hits into details. Label missing evidence as unverified. Explain empty scope and next step, omitting repeated counts and empty regions |

## Status and actions

| Meaning | `status` | Default treatment |
| --- | --- | --- |
| Running | `in_progress` | Blue, emphasize the current stage |
| Success | `completed` | Green, describe the result |
| Not started or skipped | `pending`, `skipped` | Neutral gray, explain skipped work |
| Paused, awaiting confirmation or blocked | `paused`, `waiting`, `blocked` | Explain how to proceed |
| Failure | `failed` | Red, offer a recovery path |

**Required** Give each state a readable label and one emphasis. Use plain text for routine successes, skip reasons and paths. Use one `Badge` for the current task or an exception. Use an `Alert` for actionable errors with impact and recovery. Keep its built-in icon and normal foreground text. Avoid tinting a whole row or repeating icons in titles. Use semantic colors in light and dark themes, and rely on text, borders and focus in high contrast. Omit `status` when unknown. Omit `Progress.value` when the total is unknown.

Preview all five variants and their disabled states in **UI Kit → Inputs → Button**. Use at most one `primary` per action area. Choose a filled `secondary` for a supporting action, a neutral `outline` for alternatives and `ghost` for low-priority actions. Use the tinted, bordered `danger` for stopping or discarding work and explain the consequences. Let the component handle sizing, focus and theme colors. Allow wrapping on narrow screens.

Set `variant` for appearance and preserve `action` and `intent`. Pair `action: "cancel"` with `ghost` for ordinary cancellation or `danger` to stop a workflow. Give destructive submissions their own action. Check `status` and `action` before acting, or `confirmed` for simple confirmations. Closing or cancelling never implies approval.

## Checklist

**Required** Render sanitized samples, inspect screenshots and repeat after corrections. Avoid triggering business writes for preview. State what was verified and what remains untested.

- [ ] The initial view identifies outcome, blocker and next step. Each state has a single emphasis.
- [ ] Match labels to values and issues to locations at a glance. The first expansion explains the effect without reading long evidence. Columns support comparison and stack in reading order.
- [ ] At 320px, a medium sidebar and about 1000px, inspect closed and open states. Long paths, headings and actions stay accessible without shrinking type, clipping or page-wide horizontal scrolling.
- [ ] Check empty, single-row, multi-page, failed, skipped, unverified and partial results. A single page has no pager and filters can be cleared.
- [ ] Inspect alignment, readability and keyboard focus in dark, light and high-contrast themes. Errors sit beside fields.
- [ ] As applicable, check cancel, dismissal, destructive actions, updates while collapsed and retries. Compare final content across Preview, Output and History.
- [ ] With reduced motion enabled, confirm status and results remain clear. Check focus, messages and final values after rapid updates, dismissal and session changes.

## Motion

Search the **UI Kit** for the example or component name below. Use **Replay** to restart the preview and **Update component** where available to simulate a patch. See **Design Tokens → Motion** for durations and easing.

| Use case | Component and trigger | UI Kit example |
| --- | --- | --- |
| Modal dialog | A `Dialog` reveals from the center. Closing restores focus immediately while the dialog and backdrop fade out. | **Dialog entry** |
| Anchored panel or side panel | A `Popover` fades near its trigger and a `Drawer` slides in and out from the right. | **Popover reveal**, **Drawer slide** |
| Brief feedback | A `Toast` rises into the content area and stays until dismissed by default. Use `placement: "floating"` for temporary feedback. | **Toast message**, **Toast queue** |
| Numeric updates | Set `motion: "roll"` on a `KeyValue`. When both values are numbers, increases roll up and decreases roll down. | **Number roll** |
| Row changes and sorting | Enable `motion: "auto"` on a `List` or `Table` with records in `dataSource` and a stable, unique `rowKey`. Updates are immediate if either page exceeds 80 rows. | **List changes**, **Table sort** |
| Expand and collapse | A `Disclosure` switches immediately by default. Use `motion: "auto"` to ease its height. | **Expand details** |
| Trees | Expanding or collapsing a branch in `Tree` or `FileTree` animates its height. | **Tree**, **FileTree** |
| Dropdowns and hints | `Select`, `MultiSelect`, choice-style `Menu` and `Tooltip` fade in on open. Selection, dismissal and keyboard focus take effect immediately. | **Select**, **MultiSelect**, **Tooltip** |
| Form validation | A field or form error fades in when it first appears. The message, invalid state and focus update immediately. | **Input** |
| Pagination | `Pagination` fades in the new page. On-demand pages start the transition when their content arrives. | **Pagination** |
| Waiting | Use `Spinner` inline, `Loading` for an area or `Progress` without a value for an unknown total. Pick one loop per region. | **Spin**, **Sweep** |
| Progress and stages | `Progress` eases forward with a stable maximum and snaps on rollback. The current in-progress step has a pulsing ring. Its connecting line fills to the right or down as the sequence advances. Update all `Steps` items together and keep titles and order stable. | **Fade up & highlight**, **Step transition** |
| Current task | A short `Text` label can use `motion: "shimmer"`. A `Badge` with `motion: "pulse"` only pulses while its status is `"in_progress"`. | **Shimmer**, **Pulse** |
| Card | Set `enter: "fadeUp"` and `update: "highlight"` independently on `Card.motion`. Patching a child by id highlights the closest opted-in card. | **Fade up & highlight** |

**Toast lifetime**  The Webview shows up to three floating messages at the top right. Each dialog has its own queue. The default five seconds start on display and pause on hover, keyboard focus, window blur and hidden pages. Set `durationMs` to an integer from 0 to 60000. Zero requires manual dismissal. Closing the form clears its messages. History keeps the inline text. Use a persistent `Alert` for errors that need action.

**Disabling motion**  `Dialog`, `Popover`, `Drawer`, `Toast`, `Spinner`, `Loading`, `Progress`, `Steps`, `Button`, `Tabs` and `Skeleton` default to `motion: "auto"`. On a `Form` or `Dialog`, `motion: "none"` also disables child presets. Toast timers still run. Omit a `Card` preset to disable that effect.

**Updates and history**  Assign stable component IDs and send new values with `updateComponent`. Initial values and rows have no previous state to animate from. Include a readable status and stop looping indicators on pause, failure or completion. History, collapsed forms and reduced motion stay static. Scripts supply component presets and data. Arbitrary CSS, keyframes and timelines are unsupported.

```ts
import { ui } from "dext";

const view = await ui.render(ui.Card({
  title: "Review", motion: { enter: "fadeUp", update: "highlight" },
  children: [ui.Progress({ id: "review", label: "Batches", value: 3, max: 10 })]
}));
const result = await ui.confirm({ message: "Show the next progress sample?", onCancel: "return" });
if (result.confirmed) await view.updateComponent("review", { value: 8 });
```

### Choreography and interaction

| Use case | Configuration | UI Kit example |
| --- | --- | --- |
| Group entry | Set `motion.enter` on `Stack` or `Grid` to `fade`, `fadeUp` or `scaleIn`. Choose `stagger` (default), `sequence` or `parallel` for `order`. Start `from` the `first`, `last` or `center` item. | **Stagger in**, **Timeline**, **Parallel entry** |
| Button feedback | `Button` has hover, focus and press feedback. Set `motion: "ripple"` to radiate from the click position or the center on keyboard activation. | **Ripple button** |
| Action result | Pair `tone: "success"` with `motion: "check"`, or `tone: "error"` with `motion: "shake"` on an `Alert`. Keep the result and recovery instructions readable after the effect. | **Success check**, **Error shake** |
| Placeholder | A `Skeleton` sweeps by default. Replace it with real content when loading finishes. | **Skeleton sweep** |
| Tabs | A new panel fades in by default. For `Tabs` with `motion: "shared"`, give corresponding cards the same `motion.shared` key. Use each key once per panel. | **Tab switch**, **Shared card** |
| Drawer | With `motion: "drag"`, drag the heading right past one third of the drawer width to dismiss. Shorter drags snap back. Close and Escape remain available. | **Drag drawer** |

This example reveals three cards in sequence. Submit the data once. Only direct children animate on entry. Stagger starts items 45 ms apart. Sequence normally starts one item per animation duration. Starts span at most 360 ms, so longer sequences overlap. Groups with more than 80 direct children appear immediately. Moving keyboard focus into the group reveals its final state.

```ts
import { ui } from "dext";

await ui.render(ui.Stack({
  motion: { enter: "fadeUp", order: "sequence", from: "first" },
  children: ["Source checks", "Unit tests", "Build checks"].map(title =>
    ui.Card({ title, children: [ui.Text({ text: "Passed" })] }))
}));
```

### Standards and implementation references

- The Webview uses Anime.js [timelines](https://animejs.com/documentation/timeline/), [stagger](https://animejs.com/documentation/utilities/stagger/), [dragging](https://animejs.com/documentation/draggable/) and [layout transitions](https://animejs.com/documentation/layout/). Code supplies component properties.
- Ordering and rhythm follow [Fluent 2 Motion](https://fluent2.microsoft.design/motion). See [WCAG 2.3.3](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html) for reduced motion, [WCAG 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) for alternatives to dragging and [WAI-ARIA Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/) for keyboard behavior.
- Design references include [Fluent 2 Toast](https://fluent2.microsoft.design/components/web/react/core/toast/usage) for stacking, [Radix Toast](https://www.radix-ui.com/primitives/docs/components/toast) for pausing, [AutoAnimate](https://auto-animate.formkit.com/) for lists and [NumberFlow](https://number-flow.barvian.me/vanilla) for numeric changes. Dext defines the durations, queue limits, row limits and drag threshold.

## Compositions

Find these examples by name in **UI Kit → Compositions**. They demonstrate interfaces without publishing, editing files or committing changes.

### Simple result

```ts
{{Simple result}}
```

### Empty result

```ts
{{Empty result}}
```

### Run summary

```ts
{{Run summary}}
```

### Diagnostic review

```ts
{{Diagnostic review}}
```

### Verification results

```ts
{{Verification results}}
```

### Recover a run

```ts
{{Recover a run}}
```

### Repair report

Scan titles and locations, then expand the first finding to compare three runs. Open the explanation for the cause or the test cases to reproduce it. The investigation and analysis each stand alone. This example starts each column at 336px with a 24px gap and stacks them when space runs out.

```ts
{{Repair report}}
```

### Field states

Enter a one- or two-character project name to see validation feedback. Disabled fields are excluded from validation and submission. Use a read-only `Editor` to keep text selectable and include its value in the submission. Compare enabled and disabled controls under Inputs, and review feedback colors in Alert, Toast and Badge.

```ts
{{Field states}}
```

### Workflow progress

The form owns the title, help and collapse behavior. Point `metaId` at a direct `Text` child and `summaryId` at a direct `Inline` child containing only `Text` or `Badge`. Both stay visible when collapsed. For a sequence alone, use `ui.render(ui.Steps({ items }))`. The default orientation adapts to available width, stage count and label lengths.

```ts
{{Workflow progress}}
```

This example waits for dismissal. In a workflow, update the task from actual stage results and read settings at stage boundaries. Implement pause behavior in your script.

### Review changes

Show the decision and check summary first. Let users expand the evidence. Keep feedback outside the tabs so it stays available while reviewing files and changes. Identify passed, failed and unverified checks before requesting approval.

```ts
{{Review changes}}
```

Capture the result with `const answer = await ui.show(...)`. Check `answer.status === "submitted"` before branching on `answer.action`. Read feedback from `answer.values.notes`.

### Confirm action

Use specific verbs. Explain what changes and how to keep the current state. Only proceed with discarding changes after an explicit `discard` submission.

```ts
{{Confirm action}}
```

## Live updates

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

## Component index

Search these names in UI Kit. If the project has a generated `.dext/api/dext.d.ts`, consult it for exact parameters and result types.

| Category | Builders |
| --- | --- |
{{components}}
