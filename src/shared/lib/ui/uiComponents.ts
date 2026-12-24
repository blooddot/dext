import type { UiBody, UiButton, UiSurface } from "../../contracts/uiComposition.js";
import type { UiNode } from "../../contracts/uiView.js";

type Component = UiBody | UiButton | Exclude<UiNode, { type: "Stack" | "Section" | "Inline" }>;
type Props<T extends Component["type"]> = Omit<Extract<Component, { type: T }>, "type">;

/** Pure constructors shared with the script kernel. No DOM, transport or runtime dependencies. */
function component<T extends Component["type"]>(type: T) {
  return <const P extends Props<T>>(props: P & Record<Exclude<keyof P, keyof Props<T>>, never>): P & { type: T } =>
    ({ ...props, type });
}

function surface<T extends UiSurface["type"]>(type: T) {
  return <const C extends UiBody[]>(props: Omit<UiSurface, "type" | "children"> & { children: C }) => ({ ...props, type });
}

export const ui = {
  Stack: component("Stack"), Inline: component("Inline"), Section: component("Section"),
  Empty: component("Empty"), Text: component("Text"), Markdown: component("Markdown"),
  Image: component("Image"), Video: component("Video"), Canvas: component("Canvas"), CodeEditor: component("CodeEditor"),
  Code: component("Code"), CodeBlock: component("CodeBlock"), Separator: () => ({ type: "Separator" } as const),
  Badge: component("Badge"), Spinner: component("Spinner"), Alert: component("Alert"),
  Trace: component("Trace"), TraceLine: component("TraceLine"), TraceIcon: component("TraceIcon"),
  TraceTitle: component("TraceTitle"), TraceDescription: component("TraceDescription"),
  Input: component("Input"), Textarea: component("Textarea"), Select: component("Select"),
  MultiSelect: component("MultiSelect"), RadioGroup: component("RadioGroup"), CheckboxGroup: component("CheckboxGroup"),
  Button: component("Button"), Dialog: surface("Dialog"), Form: surface("Form")
};
