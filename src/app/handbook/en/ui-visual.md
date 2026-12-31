## Visual guidelines

Check the icon, label and focus ring during repeated clicks and keyboard activation. Verify selection, errors and disabled states under reduced motion and high contrast.

### Layout and forms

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

#### Conditional display and common mistakes

| Avoid | Prefer |
| --- | --- |
| A one-step tracker | Place the task name and a status `Badge` in an `Inline`. Use `Steps` for a sequence of stages |
| Raw Markdown in `Text` | Use `Markdown` for summaries with paragraphs, lists and code. Use `Text` for short labels and plain text |
| Search and paging on four rows | Show 1–10 rows directly. Above 10, add search for lookup and filters for repeated category review. Page long lists in groups of 10–20. Show navigation only for multiple pages. Use the total for remote data |
| One tab or folding two sentences | Show one section directly. Use tabs for 2–4 independent views. Keep short content visible and summarize long records in 1–2 sentences. Expand critical failures initially |
| A bullet, arrow, icon and status together | Put `Disclosure` directly in an unordered list. Use the issue as title and location or state as `meta`. Show the other dimension first inside. Keep numbering where order matters |
| One paragraph for reasoning, fixes and test names | Lead with the effect of the fix. Use grouped pairs for a few stages and tables for comparable records. Let readers open analysis and test names separately. Limit line length and wrap complete names in `Code` |
| Nested cards or scroll regions | Use the inset guide and row divider on the existing background. Allow one additional disclosure for full evidence. Let the page scroll. Reserve `ScrollArea` for an independent long log when controls must stay visible |
| Hiding every zero or treating missing tests as passed | Keep decisive zeros. Move secondary zeros such as cache hits into details. Label missing evidence as unverified. Explain empty scope and next step, omitting repeated counts and empty regions |

### Status and actions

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

**Motion**  Keep one moving focal point per region. Describe progress and outcomes in text. Keep evidence and editors steady. Avoid repeated entrances and continuous shaking.

### Checklist

**Required** Render sanitized samples, inspect screenshots and repeat after corrections. Avoid triggering business writes for preview. State what was verified and what remains untested.

- [ ] Close immediately after repeated updates and move focus. Loops stop and the result remains complete in reduced motion and History.
- [ ] The initial view identifies outcome, blocker and next step. Each state has a single emphasis.
- [ ] Match labels to values and issues to locations at a glance. The first expansion explains the effect without reading long evidence. Columns support comparison and stack in reading order.
- [ ] At 320px, a medium sidebar and about 1000px, inspect closed and open states. Long paths, headings and actions stay accessible without shrinking type, clipping or page-wide horizontal scrolling.
- [ ] Check empty, single-row, multi-page, failed, skipped, unverified and partial results. A single page has no pager and filters can be cleared.
- [ ] Inspect alignment, readability and keyboard focus in dark, light and high-contrast themes. Errors sit beside fields.
- [ ] As applicable, check cancel, dismissal, destructive actions, updates while collapsed and retries. Compare final content across Preview, Output and History.
- [ ] With reduced motion enabled, confirm status and results remain clear. Check focus, messages and final values after rapid updates, dismissal and session changes.

### Design references

- **Host requirements** Follow [VS Code Webviews](https://code.visualstudio.com/api/ux-guidelines/webviews) for theming, contrast, keyboard operation and accessible names. Use Dext theme tokens.
- **Design guidance** Use the [Fluent 2](https://fluent2.microsoft.design/layout) four-pixel base to distinguish spacing within and between groups. Keep descriptions near titles as in [Primer lists](https://primer.style/product/components/action-list/). Use descriptive headings as in [Carbon accordions](https://carbondesignsystem.com/components/accordion/usage/).
- **Product examples** Pair findings with locations as in [GitHub code scanning](https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/assessing-code-scanning-alerts-for-your-repository). Show outcomes before logs as in [Actions](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) and [VS Code Testing](https://code.visualstudio.com/docs/debugtest/testing).
- **Dext conventions** Font and control sizes come from UI Kit. Adjust suggested row counts, column widths and disclosure depth to rendered content. This guide works offline.
