import { entryDelays, presetFrames } from "../src/platform/browser/ui/motionPresets.js";
import { expect, it, vi } from "vitest";
import { ui, UI_COMPONENTS } from "../src/shared/ui/api/uiComponents.js";
import { DEFAULT_FEEDBACK, MOTION, STATIC, SHORTCUTS, normalizeMotion, resolveMotion, type Component } from "../src/shared/ui/contracts/motionSpec.js";
import { motionSchema } from "../src/shared/ui/contracts/uiMotion.js";
import { motionAttributes } from "../src/shared/ui/rendering/uiMotion.js";
import { uiRenderArgumentsSchema } from "../src/shared/ui/contracts/uiView.js";
import { composeUiForm } from "../src/shared/ui/contracts/uiComposition.js";
import { patchUiFields } from "../src/shared/ui/rendering/liveFields.js";
import { playMotion } from "../src/platform/browser/ui/motionEngine.js";
import { patchComponent } from "../src/shared/ui/components/liveComponents.js";

it("accounts for every builder once, including structural and static nodes", () => {
  for (const name of Object.keys(DEFAULT_FEEDBACK)) expect(MOTION).toHaveProperty(name);
  expect([...Object.keys(MOTION), ...STATIC].sort()).toEqual(Object.keys(UI_COMPONENTS).sort());
});
const frames = [{ offset: 0, y: 8 }, { offset: 1, y: 0 }];
it.each(Object.entries(MOTION))("%s accepts all of its declared stages and rejects arbitrary properties", (name, stages) => {
  const schema = motionSchema(name as Component);
  expect(schema.safeParse({ script: "run" }).success).toBe(false);
  for (const [stage, effects] of Object.entries(stages)) {
    for (const effect of effects) {
      const options = { effect, ...(effect === "keyframes" && { frames }) };
      const motion = { [stage]: options };
      expect(schema.parse(motion)).toEqual(motion);
      expect(JSON.parse(String(motionAttributes(name, motion)["data-motion-config"]))).toEqual(resolveMotion(name, motion).config);
    }
  }
});
it.each(Object.entries(SHORTCUTS))("%s preserves the shortcut and normalizes its stage", (name, shortcuts) => {
  for (const [value, phase] of Object.entries(shortcuts)) {
    expect(motionSchema(name as Component).parse(value)).toBe(value);
    expect(normalizeMotion(name, value)).toEqual({ [phase]: { effect: value === "drag" ? "slideRight" : value } });
  }
});
it("builds independent snapshots, merges a matching effect and drops obsolete parameters", () => {
  const config = ui.motion("Card", { enter: { effect: "fadeUp", distance: 6 }, update: { effect: "highlight" } });
  const derived = config.with({ enter: { effect: "fadeUp", durationMs: 90 } });
  const snapshot = derived.build();
  expect(snapshot.enter).toEqual({ effect: "fadeUp", distance: 6, durationMs: 90 });
  snapshot.enter!.distance = 3;
  expect(derived.build().enter?.distance).toBe(6);
  expect(config.build().enter).toEqual({ effect: "fadeUp", distance: 6 });
  expect(derived.with({ enter: { effect: "scaleIn" } }).build()).toEqual({ enter: { effect: "scaleIn" }, update: { effect: "highlight" } });
  const spring = config.with({ enter: { effect: "fadeUp", ease: "spring", bounce: .6 } });
  const linear = spring.with({ enter: { effect: "fadeUp", ease: "linear" } });
  expect(motionSchema("Card").parse(linear.build())).toMatchObject({ enter: { ease: "linear", distance: 6 } });
  expect(spring.build().enter?.bounce).toBe(.6);
  expect(motionSchema("Card").safeParse(config).success).toBe(false);
});
it.each([
  [{ effect: "fade", durationMs: 2001 }, "durationMs"], [{ effect: "fade", repeat: 6 }, "repeat"],
  [{ effect: "fade", distance: 2 }, "distance"], [{ effect: "scaleIn", scale: 2 }, "scale"],
  [{ effect: "fadeUp", distance: -1 }, "distance"], [{ effect: "fade", bounce: .3 }, "bounce"],
  [{ effect: "keyframes", frames: [...frames].reverse() }, "frames"],
  [{ effect: "keyframes", frames: [{ offset: 0, x: 0 }, { offset: 1, x: 1 }] }, "frames"]
] as const)("reports the property path for %j", (enter, property) => {
  const result = uiRenderArgumentsSchema.safeParse({ nodes: [{ type: "Card", title: "Test", children: [], motion: { enter } }] });
  expect(result.error?.issues[0]?.path).toEqual(["nodes", 0, "motion", "enter", property]);
});
it("validates aggregate timeline duration including repeats and delays", () => {
  const last = { atMs: 2600, id: "first", enter: { effect: "fade", repeat: 1, durationMs: 200 } };
  expect(motionSchema("Stack").safeParse({ timeline: [last] }).success).toBe(true);
  expect(motionSchema("Stack").safeParse({ timeline: [{ ...last, atMs: 2601 }] }).error?.issues[0]?.path).toEqual(["timeline", 0, "atMs"]);
});
it("keeps motion on omitted patches, replaces it explicitly and rejects invalid replacements atomically", () => {
  const first = composeUiForm(ui.Form({ title: "Work", children: [
    ui.Text({ id: "task", text: "Run", motion: { active: { effect: "shimmer", durationMs: 500 } } })
  ] }));
  const next = patchComponent(first, "task", { text: "More" });
  expect(next.layout?.[0]).toMatchObject({ motion: { active: { durationMs: 500 } } });
  expect(() => patchComponent(next, "task", { motion: { active: { effect: "shimmer", durationMs: 100 } } })).toThrow();
  expect(patchComponent(next, "task", { motion: "none" }).layout?.[0]).toMatchObject({ motion: "none" });
  expect(first.layout?.[0]).toMatchObject({ text: "Run" });
});

it.each([
  ["parallel", "first", [0, 0, 0]],
  ["sequence", "last", [360, 180, 0]],
  ["stagger", "center", [55, 0, 55]],
  ["grid", "first", [0, 55, 78]]
] as const)("calculates bounded %s delays from %s", (order, from, expected) => {
  const points = [{ left: 0, top: 0 }, { left: 8, top: 0 }, { left: 8, top: 6 }];
  expect(entryDelays(points, order, from, 250, 55)).toEqual(expected);
});
it("retains all validated keyframe offsets and ends at rest", () => {
  expect(presetFrames({ effect: "keyframes", frames })).toEqual([
    { offset: 0, translate: "0px 8px" }, { offset: 1, translate: "0px 0px" }
  ]);
});
it("validates stable child ids before converting controls into slots", () => {
  const timeline = [{ atMs: 0, id: "member", enter: { effect: "fade" as const } }];
  const form = ui.Form({ title: "Team", children: [ui.Stack({ motion: { timeline }, children: [
    ui.Input({ id: "member", name: "name", label: "Name" })
  ] })] });
  expect(composeUiForm(form).layout?.[0]).toMatchObject({ children: [{ id: "member", name: "name" }] });
  timeline[0]!.id = "name";
  expect(() => composeUiForm(form)).toThrow(/direct child/);
});

it("replaces field motion and validates the merged field, navigation and disclosure schemas", () => {
  const form = composeUiForm(ui.Form({ title: "Select", children: [
    ui.Input({ name: "name", label: "User" }),
    ui.Disclosure({ id: "details", title: "Details", children: [] }),
    ui.Pagination({ id: "pages", label: "Pages", children: [ui.Text({ text: "One" })] })
  ] }));
  const motion = { focus: { effect: "ring" } };
  const updated = patchUiFields({ form }, { name: { motion } }, 1);
  expect(updated.form.fields[0]?.motion).toEqual(motion);
  expect(() => patchUiFields(updated, { name: { motion: { drag: {} } } }, 2)).toThrow(/drag/);
  expect(patchComponent(form, "pages", { motion: "none" }).layout?.[2]).toMatchObject({ motion: "none" });
  const expand = { effect: "height" };
  expect(patchComponent(form, "details", { motion: { expand }, open: true }).layout?.[1]).toMatchObject({ motion: { expand }, open: true });
  expect(() => patchComponent(form, "pages", { value: 1, motion: { expand } })).toThrow(/expand/);
});

it("releases interrupted playback once and keeps a separate pseudo-element until its deadline", async () => {
  vi.useFakeTimers();
  const view = { dextMotion: {}, dextPlayingMotion: new Map<HTMLElement, Map<string, () => void>>() };
  vi.stubGlobal("window", view);
  vi.stubGlobal("document", { timeline: {} });
  vi.stubGlobal("KeyframeEffect", class {
    constructor(public target: unknown, _: unknown, public options: KeyframeEffectOptions) {}
  });
  vi.stubGlobal("Animation", class {
    private resolve!: () => void;
    readonly finished = new Promise<void>(resolve => { this.resolve = resolve; });
    constructor(private effect: { options: KeyframeEffectOptions }) {}
    play() {
      const { duration, delay, iterations } = this.effect.options;
      setTimeout(this.resolve, Number(duration) * iterations! + delay!);
    }
    cancel() { this.resolve(); }
  });
  try {
    const element = { isConnected: true, closest: () => null } as unknown as HTMLElement;
    const done = vi.fn();
    const spec = { effect: "fade", durationMs: 150, delayMs: 20, repeat: 1 } as const;
    const frames = presetFrames(spec);
    playMotion(element, "entry", frames, 100, { spec, done });
    playMotion(element, "glow", frames, 100, { spec, pseudo: "::after", done });
    playMotion(element, "update", frames, 100, { spec, done });
    expect(done).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(319);
    expect(view.dextPlayingMotion.get(element)?.size).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(3);
    expect(view.dextPlayingMotion.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([
  [undefined, {}, "ripple"], ["auto", { variant: "danger" }, "ripple"],
  ["none", {}, undefined], [undefined, { iconOnly: true }, undefined],
  [undefined, { variant: "ghost" }, undefined], [undefined, { purpose: "selection" }, undefined],
  ["ripple", { iconOnly: true }, "ripple"], [undefined, { loading: true }, undefined],
  [{ focus: { effect: "ring" } }, {}, "ripple"], [{ press: { effect: "bounce" } }, {}, "bounce"]
] as const)("resolves button motion %j and semantics %j", (value, semantics, effect) => {
  expect(resolveMotion("Button", value, semantics).config.press?.effect).toBe(effect);
  const source = ui.Button({ action: "save", label: "Save" });
  expect(motionAttributes(source.type)["data-motion"]).toBe("ripple");
  expect(source).not.toHaveProperty("motion");
});
