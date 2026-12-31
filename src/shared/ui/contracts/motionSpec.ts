/** Shared by local builders, the schema, reference generator and handbook. No browser or schema imports. */
export const MOTION_LIMITS = {
  durationMs: [0, 2000], delayMs: [0, 1000], repeat: [0, 5], bounce: [0, .8],
  distance: [0, 64], scale: [.5, 1.5], staggerMs: [0, 200], threshold: [.1, .9],
  cycleMs: [200, 10000], frames: [2, 8], timeline: [1, 16], atMs: [0, 3000],
  opacity: [0, 1], x: [-64, 64], y: [-64, 64], rotate: [-180, 180], offset: [0, 1]
} as const;
export const EASES = ["linear", "easeIn", "easeOut", "easeInOut", "spring"] as const;
export const ENTRY = ["fade", "fadeUp", "fadeDown", "slideLeft", "slideRight", "scaleIn", "reveal", "keyframes"] as const;
const group = { enter: ENTRY } as const;
const card = { ...group, hover: ["lift", "scale", "highlight"], update: ["highlight", "crossfade"] } as const;
const popup = { ...group, exit: ["fade", "scaleOut", "slideLeft", "slideRight"] } as const;
const focus = { focus: ["highlight", "ring"], error: ["shake", "highlight"] } as const;
const choice = { ...focus, press: ["press", "bounce"], update: ["highlight", "crossfade"] } as const;
const fold = { expand: ["height", "fade", "scaleIn"], collapse: ["height", "fade", "scaleOut"] } as const;
const rows = { layout: ["move"], ...popup } as const;
const menu = { ...focus, ...group } as const;
const spin = { active: ["spin"] } as const;
const text = { ...group, update: ["crossfade", "highlight"] } as const;
const progress = { update: ["advance"], success: ["pulse", "highlight"] } as const;
export const MOTION = {
  Grid: group, Stack: group, Inline: group, Flex: group, Box: card, Section: card, Card: card,
  Text: { ...text, active: ["shimmer"] }, Badge: { ...text, active: ["pulse"] },
  Alert: { ...group, success: ["check", "pulse"], error: ["shake", "pulse"] },
  Image: group, KeyValue: { update: ["roll", "count", "highlight", "crossfade"] },
  Button: { hover: card.hover, press: ["press", "ripple", "bounce"], focus: focus.focus, active: ["spin"] },
  Switch: choice, CheckboxGroup: choice, RadioGroup: choice, Input: focus, Textarea: focus, NumberInput: focus,
  PasswordInput: focus, SearchInput: focus, Slider: focus, Select: menu, MultiSelect: menu, Menu: menu,
  Spinner: spin, Loading: spin, Skeleton: { active: ["sweep"] },
  Progress: { ...progress, active: ["sweep"] }, Steps: { ...progress, error: ["shake", "highlight"], active: ["pulse"] },
  List: rows, Table: rows, Disclosure: fold, Tree: fold, FileTree: fold,
  Tabs: { update: ENTRY, layout: ["shared"] }, Pagination: { update: ENTRY },
  Toast: popup, Dialog: popup, Form: group, Drawer: { ...popup, drag: ["slideRight", "slideLeft"] },
  Popover: popup, Tooltip: group
} as const;
export const GROUPS = ["Stack", "Grid", "Inline", "Flex"] as const;
export const STATIC = ["ScrollArea", "Diff", "TerminalOutput", "FlexItem", "Toolbar", "Tab", "Empty", "Markdown",
  "Video", "Canvas", "Editor", "Code", "CodeBlock", "Separator", "Trace", "TraceLine", "TraceIcon", "TraceTitle", "TraceDescription"] as const;
export const SHORTCUTS = {
  Badge: { pulse: "active" }, Text: { shimmer: "active" }, KeyValue: { roll: "update" },
  Button: { ripple: "press" }, Tabs: { shared: "layout" }, Drawer: { drag: "drag" },
  Alert: { check: "success", shake: "error" }
} as const;
export type Component = keyof typeof MOTION;
/** Components absent from this map require explicit motion. */
export const DEFAULT_FEEDBACK = {
  Button: "action", Switch: "control", CheckboxGroup: "control", RadioGroup: "control",
  Input: "field", NumberInput: "field", PasswordInput: "field", Slider: "field", Textarea: "field", SearchInput: "field",
  Select: "field", MultiSelect: "field", Menu: "field", Image: "fade", Badge: "crossfade",
  List: "keyed", Table: "keyed", Disclosure: "height", Tree: "height", FileTree: "height",
  Dialog: "surface", Drawer: "surface", Popover: "surface", Toast: "surface", Tooltip: "fade",
  Spinner: "spin", Loading: "spin", Skeleton: "sweep", Progress: "advance / sweep", Steps: "advance / pulse",
  Pagination: "fade", Tabs: "fade"
} satisfies Partial<Record<Component, string>>;

export type Stage = "enter" | "exit" | "hover" | "press" | "focus" | "update" | "active" | "success" | "error" | "expand" | "collapse" | "layout" | "drag";
export type Effect = typeof MOTION[Component] extends infer C ? C extends object ? C[keyof C] extends readonly (infer E extends string)[] ? E : never : never : never;
export interface Frame { offset: number; opacity?: number; x?: number; y?: number; rotate?: number; scale?: number }
export interface PlaybackOptions {
  effect: Effect; durationMs?: number; delayMs?: number; repeat?: number; ease?: typeof EASES[number]; bounce?: number;
  distance?: number; scale?: number; frames?: Frame[]; threshold?: number;
}
export interface Segment { id: string; atMs: number; enter: PlaybackOptions }
export interface Arrangement {
  order?: "parallel" | "sequence" | "stagger" | "grid";
  from?: "first" | "last" | "center";
  staggerMs?: number;
  timeline?: Segment[];
}
export type Config = Partial<Record<Stage, PlaybackOptions>> & Arrangement & { shared?: string };
export type MotionValue = string | (Omit<Config, "enter" | "update"> & {
  enter?: Config["enter"] | "fade" | "fadeUp" | "scaleIn"; update?: Config["update"] | "highlight";
});
export type Options<K extends Component> = {
  [P in keyof typeof MOTION[K]]?: typeof MOTION[K][P] extends readonly (infer E extends Effect)[]
    ? PlaybackOptions & { effect: E } : never
} & (K extends typeof GROUPS[number] ? Arrangement : K extends "Card" ? { shared?: string } : object);
export type Motion<K extends Component> = Options<K> | "none" | "auto"
  | (K extends keyof typeof SHORTCUTS ? keyof typeof SHORTCUTS[K] & string : never)
  | (K extends "Card" ? { enter?: "fadeUp"; update?: "highlight"; shared?: string } :
    K extends typeof GROUPS[number] ? Arrangement & { enter: "fade" | "fadeUp" | "scaleIn" } : never);

export function normalizeMotion(type: string, value: MotionValue | undefined): Config {
  if (typeof value === "string") {
    const stage = Object.entries(SHORTCUTS).find(([key]) => key === type)?.[1];
    const name = stage && Object.entries(stage).find(([key]) => key === value)?.[1];
    return name ? { [name]: { effect: value === "drag" ? "slideRight" : value } } : {};
  }
  if (!value) return {};
  const { enter, update, ...other } = value;
  return { ...other, ...(enter && { enter: typeof enter === "string" ? { effect: enter } : enter }),
    ...(update && { update: typeof update === "string" ? { effect: update } : update }) };
}

/** A control's purpose is supplied by its renderer, never by workflow text. */
export type ButtonPurpose = "action" | "compact" | "selection" | "navigation" | "disclosure";
export interface ButtonFeedback {
  purpose?: ButtonPurpose;
  iconOnly?: boolean | undefined;
  variant?: string | undefined;
  disabled?: boolean | undefined;
  loading?: boolean | undefined;
}

const feedbackProfiles: Readonly<Record<string, string>> = DEFAULT_FEEDBACK;
const presets: Readonly<Record<string, Config>> = {
  spin: { active: { effect: "spin" } },
  sweep: { active: { effect: "sweep" } },
  height: { expand: { effect: "height" }, collapse: { effect: "height" } },
  keyed: { layout: { effect: "move" } },
  crossfade: { update: { effect: "crossfade" } },
  "advance / pulse": { update: { effect: "advance" }, active: { effect: "pulse" } },
  "advance / sweep": { update: { effect: "advance" }, active: { effect: "sweep" } }
};

export function resolveMotion(type: string, value?: MotionValue, button: ButtonFeedback = {}) {
  const feedback = feedbackProfiles[type] ?? "static";
  const defaults: Config | undefined = feedback === "fade" ? (type === "Tabs" || type === "Pagination" ? { update: { effect: "fade" } } : { enter: { effect: "fade" } }) : presets[feedback];
  const config: Config = value === "none" ? {} : { ...(defaults && structuredClone(defaults)), ...normalizeMotion(type, value) };
  const purpose = button.purpose ?? (button.iconOnly || button.variant === "ghost" ? "compact" : "action");
  if (feedback === "action" && purpose === "action" && value !== "none" && !config.press) {
    config.press = { effect: "ripple" };
  }
  if (button.disabled || button.loading) delete config.press;
  return { config, feedback: type === "Button" ? purpose : feedback };
}
