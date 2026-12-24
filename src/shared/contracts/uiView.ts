import { z } from "zod";
import serializationLimits from "./dextSerializationLimits.json";

export const UI_VIEW_MAX_DEPTH = 32;
export const UI_VIEW_MAX_NODES = serializationLimits.uiRenderMaxNodes;
export const UI_VIEW_MAX_BYTES = serializationLimits.uiRenderMaxBytes;
export const UI_VIEW_STATUSES = ["pending", "in_progress", "completed"] as const;
export const UI_VIEW_TONES = ["normal", "muted", "info", "warning", "error"] as const;
export const UI_VIEW_GAPS = ["sm", "md", "lg"] as const;
export const UI_VIEW_LAYOUT_DEFAULTS = { Stack: { gap: "md" }, Inline: { gap: "sm", wrap: true } } as const;
export const UI_VIEW_ICONS = [
  "check", "terminal", "diff", "file-media", "circle-small-filled", "chevron-right",
  "checklist", "debug-pause", "circle-large-outline", "info", "warning", "error"
] as const;

const status = z.enum(UI_VIEW_STATUSES).optional();
const tone = z.enum(UI_VIEW_TONES).optional();
const text = z.string();
const traceLeaves = [
  z.strictObject({ type: z.literal("TraceIcon"), icon: z.enum(UI_VIEW_ICONS) }),
  z.strictObject({ type: z.literal("TraceTitle"), text }),
  z.strictObject({ type: z.literal("TraceDescription"), text, tone })
] as const;
const mediaPath = (extension: RegExp) => z.string().trim().min(1).max(8192)
  .refine(path => !Array.from(path).some(char => char.charCodeAt(0) < 32) && !/^(?![a-z]:[\\/])[a-z][a-z0-9+.-]*:|^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path)
    && extension.test(path), "Expected a local workspace or Dext attachment path.");
const caption = z.string().regex(/\S/).max(2000);
const size = z.int().min(1).max(2048);
const coordinate = z.number().min(-8192).max(8192);
const shape = { x: coordinate, y: coordinate, color: z.string().regex(/^#[\da-f]{6}([\da-f]{2})?$/i) };
const drawing = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("rect"), ...shape, width: size, height: size }),
  z.strictObject({ type: z.literal("circle"), ...shape, radius: size }),
  z.strictObject({ type: z.literal("line"), ...shape, x2: coordinate, y2: coordinate, width: size.optional() }),
  z.strictObject({ type: z.literal("text"), ...shape, text: caption, fontSize: z.int().min(6).max(128).optional() })
]);
export const canvasSchema = z.strictObject({
  type: z.literal("Canvas"), label: caption, width: size, height: size, shapes: z.array(drawing).max(512)
});
const contentLeaves = [
  z.strictObject({ type: z.literal("Image"), src: mediaPath(/\.(png|jpe?g|gif|webp|bmp)$/i), alt: caption }),
  z.strictObject({ type: z.literal("Video"), src: mediaPath(/\.(mp4|webm|ogv)$/i), label: caption }),
  canvasSchema,
  z.strictObject({ type: z.literal("Text"), text, tone }),
  z.strictObject({ type: z.literal("Markdown"), source: text }),
  z.strictObject({ type: z.literal("Code"), text }),
  z.strictObject({ type: z.literal("CodeBlock"), code: text }),
  z.strictObject({ type: z.literal("Separator") }),
  z.strictObject({ type: z.literal("Badge"), text, status, tone }),
  z.strictObject({ type: z.literal("Spinner"), label: z.string().regex(/\S/, "A Spinner requires a visible name.") }),
  z.strictObject({ type: z.literal("Alert"), text, tone })
] as const;
const empty = z.strictObject({ type: z.literal("Empty"), text: text.regex(/\S/, "An Empty requires visible text.") });
const leaves = [...traceLeaves, ...contentLeaves] as const;

export type UiGap = typeof UI_VIEW_GAPS[number];
export type UiTraceLine = {
  type: "TraceLine";
  status?: typeof UI_VIEW_STATUSES[number] | undefined;
  tone?: typeof UI_VIEW_TONES[number] | undefined;
  children: UiTraceLineChild[];
};
export type UiTrace = { type: "Trace"; ordered?: boolean | undefined; children: UiTraceLine[] };
export type UiTraceLineChild = UiTrace | z.infer<typeof leaves[number]>;
export type UiStack = { type: "Stack"; gap?: UiGap | undefined; children: UiLayoutChild[] };
export type UiInline = { type: "Inline"; gap?: UiGap | undefined; wrap?: boolean | undefined; children: UiLayoutChild[] };
export type UiSection = { type: "Section"; title: string; description?: string | undefined; children: UiLayoutChild[] };
export type UiEmpty = z.infer<typeof empty>;
export type UiLayoutChild = UiStack | UiInline | UiSection | UiTrace | UiEmpty | z.infer<typeof contentLeaves[number]>;
export type UiNode = UiLayoutChild | UiTraceLine | z.infer<typeof traceLeaves[number]>;

const traceChildren: z.ZodType<UiTraceLine[]> = z.lazy(() => z.array(traceLine));
const lineChildren: z.ZodType<UiTraceLineChild[]> = z.lazy(() => z.array(lineChild));
const layoutChildren: z.ZodType<UiLayoutChild[]> = z.lazy(() => z.array(layoutChild));
const trace = z.strictObject({ type: z.literal("Trace"), ordered: z.boolean().optional(), children: traceChildren });
const traceLine = z.strictObject({ type: z.literal("TraceLine"), status, tone, children: lineChildren });
const gap = z.enum(UI_VIEW_GAPS).optional();
const stack = z.strictObject({ type: z.literal("Stack"), gap, children: layoutChildren });
const inline = z.strictObject({ type: z.literal("Inline"), gap, wrap: z.boolean().optional(), children: layoutChildren });
const section = z.strictObject({
  type: z.literal("Section"),
  title: text.regex(/\S/, "A Section requires a visible title."),
  description: text.optional(),
  children: layoutChildren
});
const lineChild = z.discriminatedUnion("type", [trace, ...leaves]);
export const uiLayouts = { stack, inline, section };
export const uiContent = [empty, trace, ...contentLeaves] as const;
const layoutChild = z.discriminatedUnion("type", [stack, inline, section, ...uiContent]);
const node = z.discriminatedUnion("type", [trace, traceLine, ...leaves, stack, inline, section, empty]);

export const UI_VIEW_NODE_TYPES = node.options.map((option) => option.shape.type.value);
export const UI_VIEW_LINE_CHILD_TYPES = lineChild.options.map((option) => option.shape.type.value);
export const UI_VIEW_LAYOUT_CHILD_TYPES = layoutChild.options.map((option) => option.shape.type.value);
const nodeFields = new Map<string, Set<string>>(node.options.map((option) => [
  option.shape.type.value, new Set(Object.keys(option.shape))
]));

type NodeIssue = { path: (string | number)[]; message: string };

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/** Bound the walk before Zod recurses and before serializing a malformed value. */
function inspectNodes(nodes: unknown): NodeIssue | undefined {
  let count = 0;
  let characters = 0;
  const issue = (path: NodeIssue["path"], message: string): NodeIssue => ({ path, message });
  const tooLarge = (path: NodeIssue["path"]): NodeIssue => issue(path, `UI tree exceeds ${UI_VIEW_MAX_BYTES} UTF-8 bytes.`);
  const visit = (items: unknown, depth: number, path: NodeIssue["path"]): NodeIssue | undefined => {
    if (!Array.isArray(items) || Object.getPrototypeOf(items) !== Array.prototype) return issue(path, "Expected an array of UI nodes.");
    if (count + items.length > UI_VIEW_MAX_NODES) return issue(path, `UI tree exceeds ${UI_VIEW_MAX_NODES} nodes.`);
    if (Reflect.ownKeys(items).length !== items.length + 1) return issue(path, "Expected a dense JSON array.");
    for (let index = 0; index < items.length; index++) {
      const nodePath = [...path, index];
      const item = Object.getOwnPropertyDescriptor(items, index)?.value as unknown;
      if (depth > UI_VIEW_MAX_DEPTH) return issue(nodePath, `UI tree exceeds ${UI_VIEW_MAX_DEPTH} levels.`);
      if (++count > UI_VIEW_MAX_NODES) return issue(nodePath, `UI tree exceeds ${UI_VIEW_MAX_NODES} nodes.`);
      if (!plainRecord(item)) return issue(nodePath, "Expected a plain JSON UI node.");
      const type: unknown = Object.getOwnPropertyDescriptor(item, "type")?.value;
      const allowed = typeof type === "string" ? nodeFields.get(type) : undefined;
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== "string") return issue(nodePath, "UI nodes accept only JSON keys.");
        if (allowed && !allowed.has(key)) return issue(nodePath, `Unrecognized key: ${JSON.stringify(key)}`);
        const fieldPath = [...nodePath, key];
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
        if (!descriptor.enumerable || !("value" in descriptor)) return issue(fieldPath, "Expected a JSON value.");
        const value: unknown = descriptor.value;
        characters += key.length + (typeof value === "string" ? value.length : 0);
        if (characters > UI_VIEW_MAX_BYTES) return tooLarge(fieldPath);
        if (key === "children") {
          const nested = visit(value, depth + 1, fieldPath);
          if (nested) return nested;
        } else if (type === "Canvas" && key === "shapes") {
          if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
            || value.length > 512 || Reflect.ownKeys(value).length !== value.length + 1) return issue(fieldPath, "Invalid canvas shapes.");
          for (let i = 0; i < value.length; i++) {
            const item: unknown = Object.getOwnPropertyDescriptor(value, i)?.value;
            if (!plainRecord(item)) return issue(fieldPath, "Invalid canvas shape.");
            for (const name of Reflect.ownKeys(item)) {
              const property = Object.getOwnPropertyDescriptor(item, name)!;
              if (typeof name !== "string" || !property.enumerable || !("value" in property)
                || !["string", "number"].includes(typeof property.value)) return issue(fieldPath, "Invalid canvas property.");
              characters += name.length + (typeof property.value === "string" ? property.value.length : 0);
              if (characters > UI_VIEW_MAX_BYTES) return tooLarge(fieldPath);
            }
          }
        } else if (typeof value !== "string" && typeof value !== "boolean" && !(type === "Canvas" && typeof value === "number")) {
          return issue(fieldPath, "Expected a string or boolean UI field.");
        }
      }
    }
    return undefined;
  };
  const invalid = visit(nodes, 1, []);
  if (invalid) return invalid;
  return new TextEncoder().encode(JSON.stringify(nodes)).length > UI_VIEW_MAX_BYTES ? tooLarge([]) : undefined;
}

const nodesSchema = z.unknown().superRefine((input, context) => {
  const issue = inspectNodes(input);
  if (issue) context.addIssue({ code: "custom", ...issue });
}).pipe(z.array(node).max(UI_VIEW_MAX_NODES));

export const uiRenderArgumentsSchema = z.unknown().superRefine((input, context) => {
  if (!plainRecord(input)) {
    context.addIssue({ code: "custom", message: "Expected a plain JSON options object." });
    return;
  }
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
    if (key !== "nodes" || !descriptor.enumerable || !("value" in descriptor)) {
      context.addIssue({ code: "custom", message: `Invalid ui.render option: ${String(key)}` });
    }
  }
}).pipe(z.strictObject({ nodes: nodesSchema }));
export const uiViewResultSchema = z.strictObject({ kind: z.literal("view"), nodes: nodesSchema });
export type UiViewResult = z.infer<typeof uiViewResultSchema>;
