import type { Component as MotionComponent, Options } from "../contracts/motionSpec.js";
import type { TabPanel, UiActionMenu, UiBody, UiButton, UiControl, UiSurface } from "../contracts/uiComposition.js";
import type { UiDataList, UiFieldReference, UiItemTemplate, UiNode } from "../contracts/uiView.js";

type Component = UiBody | UiButton | TabPanel<UiControl> | Exclude<UiNode, { type: UiBody["type"] }>;
type ComponentName = Component["type"] | UiSurface["type"];

/** The kernel loads this module without Zod. The schema union checks every key in both directions. */
export const UI_COMPONENTS = {
  Grid: "Grid of 1–12 columns, or auto-fit with minColumnWidth in pixels (default 180). Choose one. Use motion.enter and motion.order to animate child entry.",
  Box: "Group children with themed padding, optional border and vertical spacing.",
  Card: "A bordered section with optional description, entry and child update motion.",
  ScrollArea: "A named scrolling region. maxHeight is 32–4096 pixels (default 240). In fullscreen forms, outer report regions adapt to the available height.",
  NumberInput: "A numeric field with optional bounds and step.",
  SearchInput: "A search field with a clear action.",
  PasswordInput: "A secret field omitted from drafts, change events and history.",
  List: "Browse children or dataSource records. Use motion: \"auto\" with rowKey for insertions, removals and sorting. Use itemTemplate and ui.field(name) for keyed records. In ui.open, pagination.total triggers queryChange for on-demand browsing.",
  Tree: "A collapsible branch. Nest Tree children to create a hierarchy.",
  KeyValue: "One labelled value. Use motion: \"roll\" to roll numeric updates. Use variant: \"metric\" in a responsive Grid for a few headline numbers. The default keeps the label and value on one row when possible.",
  Pagination: "Page through children locally (pageSize 1–500, default 10). For on-demand pages in ui.open, set total, id and value, supply only the current display children and update value and children together in onEvent.",
  Toast: "Dismissible status message. Inline by default. Use placement: \"floating\" for a queue in live views. durationMs defaults to 5000 floating or 0 inline. Zero keeps it until dismissed.",
  Loading: "Centered loading state for a content area. Replace it with the result or an error when ready.",
  Popover: "Open contextual content from a labelled button. Set motion to none to skip the fade.",
  Drawer: "Open a side panel from a labelled button. Set motion to drag to drag its heading right to dismiss. Set motion to none to skip the slide.",
  Skeleton: "Loading placeholder with 1–12 lines (default 3). Set motion to none to stop the sweep.",
  Diff: "Read-only unified patch of up to 4096 lines. Use inline (default) for a single view or side-by-side for Before and After columns.",
  FileTree: "Display up to 500 relative paths as folders and files. Does not read files.",
  TerminalOutput: "Read-only terminal transcript. Does not run commands.",
  Flex: "Flexbox container. Defaults to row, stretch, start, no wrap and md spacing.",
  FlexItem: "Size one group of children inside Flex. Basis is auto, pixels or an integer percentage.",
  Toolbar: "A wrapping row. Use compact for inline fields and trailing to align the last child to the end.",
  Tabs: "A group of 1–32 tabs. Set motion to shared to connect cards with matching motion.shared keys. Use value for controlled selection, defaultValue for local selection, or a zero-based selected index.",
  Tab: "One titled panel inside Tabs.",
  Disclosure: "A collapsible group. Collapsed by default. Use motion: \"auto\" to animate the height.",
  Table: "Labelled table (32 columns, 500 rows, 4096 cells). Use motion: \"auto\" and rowKey for row transitions. Use rows or keyed dataSource for local browsing. In ui.open, pagination.total enables on-demand queries and cross-page selection by rowKey. Use queryChange to load pages and selectionChange for selected keys.",
  Steps: "Responsive sequence of 1–128 stages. Update items to change progress. See Workflow progress for a complete panel.",
  Progress: "Progress from zero to max (default 100). Omit value for indeterminate progress. Set motion to none for a static indicator.",
  Tooltip: "A text label with additional help on focus or hover.",
  Menu: "A single-choice field or a grouped action menu with items and onEvent. Items can show an icon, description and checked state (true, false or mixed).",
  Switch: "A boolean toggle.",
  Slider: "A numeric range control.",
  Stack: "A vertical sequence. Use motion.enter and motion.order to animate child entry.",
  Inline: "A horizontal sequence that wraps by default.",
  Section: "A titled section. The first section heading is h3 and nested sections increment to h6.",
  Empty: "An explicitly empty state.",
  Text: "Plain text. Use motion: \"shimmer\" during ongoing work.",
  Markdown: "Read-only Markdown with inert links, images and raw HTML.",
  Image: "Display a local PNG, JPEG, GIF, WebP or BMP from the workspace or Dext attachments.",
  Video: "Play a local MP4, WebM or OGV with native controls. Codec support depends on the Webview.",
  Canvas: "Draw up to 512 shapes in order. Dimensions are 1–2048 pixels. Colors are #RRGGBB or #RRGGBBAA.",
  Editor: "Editable text or code for ui.show and ui.open. Text wraps by default. Code shows line numbers and uses language for highlighting. Returns a string.",
  Code: "Inline code with literal text.",
  CodeBlock: "Preformatted code with literal text. Script output keeps its copy control disabled.",
  Separator: "A thematic break with no additional fields.",
  Badge: "A visible label. Pulse motion applies only to in_progress.",
  Spinner: "A read-only busy indicator.",
  Alert: "Feedback message. Use check on success or shake on error for one-shot motion.",
  Trace: "A list of process rows.",
  TraceLine: "A process row. A standalone root row is supported for compatibility.",
  TraceIcon: "A decorative icon for a process row.",
  TraceTitle: "The title of a process row.",
  TraceDescription: "A description for a process row.",
  Input: "A single-line text field.",
  Textarea: "A multiline text field.",
  Select: "Choose one option from a dropdown.",
  MultiSelect: "Choose multiple options from a dropdown.",
  RadioGroup: "Choose one radio option.",
  CheckboxGroup: "Choose multiple options.",
  Button: "A body action or footer submit button. Text actions use a light ripple. Ghost and icon-only buttons use state colors. Set motion to ripple to request it explicitly. With iconOnly, the label remains its accessible name. Use action cancel to dismiss. The danger variant changes appearance only.",
  Dialog: "A modal form for ui.show or ui.open. Set motion to none to disable entry, exit and content motion. Optional collapsible title, help, metaId (Text) and summaryId (Inline with Text or Badge).",
  Form: "An inline form for ui.show or ui.open. Set motion to none to disable content motion. Use metaId for title metadata (Text) and summaryId for an Inline of Text or Badge that remains visible when collapsed."
} satisfies Record<ComponentName, string>;

type Props<K extends ComponentName> = Omit<K extends UiSurface["type"] ? UiSurface :
  K extends "Menu" ? Extract<UiControl, { type: K }> : Extract<Component, { type: K }>, "type">;
type ActionMenuBuilder = (props: Omit<UiActionMenu, "type">) => UiActionMenu;
type Builder<K extends ComponentName> = K extends "Separator" ? (props?: Props<K>) => { type: K; id?: string | undefined }
  : <const P extends Props<K>>(props: P & Record<Exclude<keyof P, keyof Props<K>>, never>) => P & { type: K };

/** Keep construction local. The rendering or interaction boundary validates the whole tree. */
type TemplateBuilder<K> = (props: Omit<Extract<UiItemTemplate, { type: K }>, "type">) => Extract<UiItemTemplate, { type: K }>;
type ComponentBuilder<K extends ComponentName> = K extends "Menu" ? Builder<K> & ActionMenuBuilder :
  K extends "List" ? ((props: Omit<UiDataList, "type">) => UiDataList) &
    ((props: Omit<Extract<UiBody, { type: "List"; children: unknown }>, "type">) => Extract<UiBody, { type: "List"; children: unknown }>) :
  K extends UiItemTemplate["type"] ? Builder<K> & TemplateBuilder<K> : Builder<K>;
const components = Object.fromEntries(Object.keys(UI_COMPONENTS).map(type => [
  type, (props: object) => ({ ...props, type })
])) as { [K in ComponentName]: ComponentBuilder<K> };


/** Local immutable definition. Only the plain result of build() crosses the UI boundary. */
class UiMotion<K extends MotionComponent> {
  readonly #config: Options<K>;
  constructor(config: Options<K>) { this.#config = structuredClone(config); }

  with(patch: Partial<Options<K>>): UiMotion<K> {
    const next = this.build();
    for (const key of Object.keys(patch) as (keyof Options<K>)[]) {
      const before = next[key];
      const value = patch[key];
      if (value === undefined) continue;
      if (before && typeof before === "object" && "effect" in before &&
          value && typeof value === "object" && "effect" in value && value.effect === before.effect) {
        const stage = { ...before, ...value };
        if ("ease" in value && value.ease !== "spring" && "bounce" in stage) delete stage.bounce;
        Object.assign(next, { [key]: stage });
      } else Object.assign(next, { [key]: value });
    }
    return new UiMotion<K>(next);
  }

  build(): Options<K> { return structuredClone(this.#config); }
}

function motion<K extends MotionComponent>(_type: K, config: Options<NoInfer<K>>): UiMotion<K> {
  return new UiMotion<K>(config);
}

export const ui = {
  motion,
  ...components,
  field: (name: string): UiFieldReference => ({ $field: name })
};
