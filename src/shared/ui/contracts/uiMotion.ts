import type { PlaybackOptions } from "./motionSpec.js";
import { z } from "zod";
import { EASES, ENTRY, GROUPS, MOTION, MOTION_LIMITS, SHORTCUTS, type Component, type Motion } from "./motionSpec.js";

const range = (key: keyof typeof MOTION_LIMITS, integer = false) => {
  const [min, max] = MOTION_LIMITS[key];
  return (integer ? z.int() : z.number()).min(min).max(max);
};
const frame = z.strictObject({
  offset: range("offset"), opacity: range("opacity").optional(), scale: range("scale").optional(),
  x: range("x").optional(), y: range("y").optional(), rotate: range("rotate").optional()
});
const frames = z.array(frame).min(MOTION_LIMITS.frames[0]).max(MOTION_LIMITS.frames[1]).refine(items => {
  const end = items.at(-1);
  return items[0]?.offset === 0 && end?.offset === 1 && Object.keys(end).length > 1 &&
    items.every((item, i) => (!i || item.offset > items[i - 1]!.offset) &&
      Object.keys(item).length === Object.keys(end).length && Object.keys(item).every(key => Object.hasOwn(end, key))) &&
    (end.opacity ?? 1) === 1 && (end.scale ?? 1) === 1 && !(end.x || end.y || end.rotate);
}, "Use matching frame properties, increasing offsets from 0 to 1 and a neutral final frame.");
const effects = new Map<string, z.ZodType>();
function effectSchema(names: readonly string[], stage: string) {
  const key = stage + ":" + names.join(",");
  const cached = effects.get(key);
  if (cached) return cached;
  const variants = names.map(name => {
    const drag = stage === "drag";
    const active = stage === "active";
    return z.strictObject({
      effect: z.literal(name), ease: z.enum(EASES).optional(), bounce: range("bounce").optional(),
      ...(drag ? { threshold: range("threshold").optional() } : {
        durationMs: (active ? z.union([z.literal(0), range("cycleMs", true)]) : range("durationMs", true)).optional(),
        delayMs: range("delayMs", true).optional(), repeat: range("repeat", true).optional(),
        ...(["lift","fadeUp","fadeDown","slideLeft","slideRight","shake"].includes(name) && { distance: range("distance").optional() }),
        ...(["press","bounce","scale","scaleIn","scaleOut"].includes(name) && { scale: range("scale").optional() }),
        ...(name === "keyframes" && { frames })
      })
    }).refine(v => v.bounce === undefined || v.ease === "spring", { path: ["bounce"], message: "Use bounce with spring." });
  });
  const schema = z.discriminatedUnion("effect", [variants[0]!, ...variants.slice(1)]);
  effects.set(key, schema);
  return schema;
}
const segment = z.strictObject({ id: z.string().min(1).max(128), atMs: range("atMs", true), enter: effectSchema(ENTRY,"enter") });
const timeline = z.array(segment).min(1).max(MOTION_LIMITS.timeline[1]).superRefine((items, context) => {
  for (const [index, item] of items.entries()) {
    const { durationMs = 240, delayMs = 0, repeat = 0 } = item.enter as PlaybackOptions;
    if (item.atMs + delayMs + durationMs * (repeat + 1) > MOTION_LIMITS.atMs[1]) {
      context.addIssue({ code: "custom", path: [index, "atMs"], message: "Timeline exceeds 3000 ms." });
    }
  }
});
const groupFields = {
  order: z.enum(["parallel","sequence","stagger","grid"]).optional(), from: z.enum(["first","last","center"]).optional(),
  staggerMs: range("staggerMs", true).optional(), timeline: timeline.optional()
};
export const motionReferences = new Map<z.core.$ZodType, string>();
const cache = new Map<string, z.ZodType>();
export function motionSchema<K extends Component>(type: K): z.ZodOptional<z.ZodType<Motion<K>>> {
  let schema = cache.get(type);
  if (!schema) {
    const group = GROUPS.some(name => name === type);
    const shapes: Record<string, z.ZodType> = group ? { ...groupFields } : {};
    if (type === "Card") shapes.shared = z.string().regex(/^[a-zA-Z][\w-]{0,63}$/).optional();
    for (const [stage, names] of Object.entries<readonly string[]>(MOTION[type])) {
      const effect = effectSchema(names, stage);
      const legacy = stage === "enter" && group ? ["fade", "fadeUp", "scaleIn"] :
        type === "Card" && stage === "enter" ? ["fadeUp"] : type === "Card" && stage === "update" ? ["highlight"] : [];
      shapes[stage] = (legacy.length ? z.union([z.enum(legacy), effect]) : effect).optional();
    }
    const spec = z.strictObject(shapes);
    const shortcuts = Object.keys(Object.entries(SHORTCUTS).find(([name]) => name === type)?.[1] ?? {});
    schema = z.unknown().superRefine((input, context) => {
      if (typeof input === "string" && ["auto", "none", ...shortcuts].includes(input)) return;
      if (!input || typeof input !== "object" || (Object.getPrototypeOf(input) !== null && Object.getPrototypeOf(input) !== Object.prototype)) {
        context.addIssue({ code: "custom", message: "Expected a motion configuration. Use .build() on UiMotion." });
        return;
      }
      const result = spec.safeParse(input, { jitless: true });
      if (!result.success) {
        for (const issue of result.error.issues) {
          const details = issue.code === "invalid_union" && issue.errors[1]?.length ? issue.errors[1] : [issue];
          for (const detail of details) context.addIssue({ code: "custom", message: detail.message,
            path: [...(detail === issue ? [] : issue.path), ...detail.path, ...(detail.code === "unrecognized_keys" ? detail.keys : [])] });
        }
      } else if (group && !result.data.enter && !result.data.timeline) {
        context.addIssue({ code: "custom", path: ["enter"], message: "Provide enter or timeline." });
      }
    });
    cache.set(type, schema);
    motionReferences.set(schema, "ui." + type + "MotionConfig");
  }
  return (schema as z.ZodType<Motion<K>>).optional();
}
