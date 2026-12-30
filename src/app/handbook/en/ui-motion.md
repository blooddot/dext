## Motion guidelines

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

- The UI Kit plays component effects through the locally bundled Anime.js engine. It supports [timelines](https://animejs.com/documentation/timeline/), [stagger](https://animejs.com/documentation/utilities/stagger/), [dragging](https://animejs.com/documentation/draggable/) and [layout transitions](https://animejs.com/documentation/layout/). Code supplies component properties.
- Ordering and rhythm follow [Fluent 2 Motion](https://fluent2.microsoft.design/motion). See [WCAG 2.3.3](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html) for reduced motion, [WCAG 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) for alternatives to dragging and [WAI-ARIA Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/) for keyboard behavior.
- Design references include [Fluent 2 Toast](https://fluent2.microsoft.design/components/web/react/core/toast/usage) for stacking, [Radix Toast](https://www.radix-ui.com/primitives/docs/components/toast) for pausing, [AutoAnimate](https://auto-animate.formkit.com/) for lists and [NumberFlow](https://number-flow.barvian.me/vanilla) for numeric changes. Dext defines the durations, queue limits, row limits and drag threshold.
