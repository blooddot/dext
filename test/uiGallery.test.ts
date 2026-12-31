import { describe, expect, it } from "vitest";
import { categories, compositions, galleryExample, isGalleryName, parseGalleryCode } from "../src/features/resources/presentation/uiGallery.js";
import { UI_COMPONENTS } from "../src/shared/ui/api/uiComponents.js";

const simpleProgress = 'import { ui } from "dext";\n\nawait ui.render(ui.Progress({ label: "Build progress", value: 64, max: 100 }));';

describe("UI Kit workflow examples", () => {
  const names = Object.values(categories).flat().filter(isGalleryName);

  it("lists each public builder exactly once and rejects inherited names", () => {
    expect([...names].sort()).toEqual(Object.keys(UI_COMPONENTS).sort());
    expect(isGalleryName("toString")).toBe(false);
    expect(isGalleryName(null)).toBe(false);
  });

  it.each(names)("builds a validated preview and reusable source for %s", name => {
    const original = galleryExample(name);
    const { code, snippet, mode } = parseGalleryCode(original);

    expect(code).toBe(original);
    expect(snippet).toContain("ui." + name + "(");
    expect(snippet).toContain("ui." + mode + "(");
    expect(code).toBe('import { ui } from "dext";\n\n' + snippet);
  });

  it.each(categories.Motion)("round-trips the %s motion preset as an editable surface", name => {
    const source = galleryExample(name);
    const { code, mode, definition } = parseGalleryCode(source);
    expect(code).toBe(source);
    expect(mode).toBe(name === "Dialog entry" ? "show" : name === "Progress advance" ? "render" : "open");
    expect(definition.layout).toHaveLength(1);
  });

  it("renders all four alert tones with their own feedback in one example", () => {
    const { mode, definition } = parseGalleryCode(galleryExample("Alert"));
    expect(mode).toBe("render");
    expect(definition.layout?.[0]).toMatchObject({ type: "Stack", children: [
      { type: "Alert", tone: "info" }, { type: "Alert", tone: "success", motion: "check" },
      { type: "Alert", tone: "warning" }, { type: "Alert", tone: "error", motion: "shake" }
    ] });
  });

  it("uses edited progress values for both playback and the copied script", () => {
    const code = galleryExample("Progress advance").replace("800", "1250").replace("64", "78");
    const result = parseGalleryCode(code);

    expect(result.transition?.initial.layout?.[0]).toMatchObject({ value: 0 });
    expect(result.definition.layout?.[0]).toMatchObject({ value: 78, motion: { update: { durationMs: 1250 } } });
    expect(result.snippet).toContain('await view.updateComponent("build", { value: 78 });');
    expect(galleryExample("Progress")).toBe(galleryExample("Progress advance"));
  });

  it.each(categories.Compositions)("previews %s as a composition without registering a builder", name => {
    const { code, mode } = parseGalleryCode(galleryExample(name));

    expect(isGalleryName(name)).toBe(false);
    expect(code).toContain("ui." + compositions[name].surface.type + "(");
    const interactive = ["Dialog", "Form"].includes(compositions[name].surface.type);
    expect(mode).toBe(name === "Workflow progress" ? "open" : interactive ? "show" : "render");
  });

  it.each(["Input", "SearchInput", "Textarea", "NumberInput", "PasswordInput", "Select", "MultiSelect",
    "RadioGroup", "CheckboxGroup", "Switch", "Slider"] as const)("previews %s with a separate disabled field", name => {
    const { definition } = parseGalleryCode(galleryExample(name));
    const [enabled, disabled] = definition.fields;

    expect(definition.fields).toHaveLength(2);
    expect(enabled?.disabled).toBeFalsy();
    expect(disabled).toMatchObject({ id: enabled!.id + "Disabled", type: enabled!.type, disabled: true });
    expect(disabled?.required).toBeFalsy();
  });

  it.each(["Alert", "Toast"] as const)("renders four semantic tones for %s", name => {
    const { definition, mode } = parseGalleryCode(galleryExample(name));

    expect(mode).toBe("render");
    expect(definition.layout).toMatchObject([{ type: "Stack", children:
      ["info", "success", "warning", "error"].map(tone => ({ type: name, tone })) }]);
  });

  it.each([false, true])("keeps repair evidence accessible in a read-only report (zh=%s)", zh => {
    const source = galleryExample("Repair report", zh);
    const { mode, definition } = parseGalleryCode(source);

    expect(mode).toBe("render");
    expect(definition.layout).toMatchObject([{ type: "Section", children: [
      { type: "Inline", children: [4, 5, 0].map(value => ({ type: "KeyValue", value })) },
      { type: "Tabs", children: [
        { children: [{ type: "List", children: expect.arrayContaining([expect.objectContaining({ meta: "src/next/cli.py:199" })]) }] },
        { children: [{ type: "Inline", children: [1, 0, 4].map(value => ({ type: "KeyValue", variant: "metric", value })) }] },
        { children: [{ type: "FileTree", paths: expect.arrayContaining(["src/next/cli.py"]) }] }
      ] },
      { type: "Inline" }
    ] }]);
    expect(source).not.toMatch(/searchable|pagination|ScrollArea/);
    expect(source.match(/test_export_keeps_explicit_limit/g)).toHaveLength(3);
    expect(source).toContain(zh ? "分析依据" : "Why it failed");
  });

  it("shows the sequence alone and composes its controls separately", () => {
    const steps = parseGalleryCode(galleryExample("Steps"));
    const panel = parseGalleryCode(galleryExample("Workflow progress"));

    expect(steps.mode).toBe("render");
    expect(steps.definition.layout).toEqual([{ type: "Steps", items: expect.any(Array) }]);
    expect(panel.definition).toMatchObject({ metaId: "count", summaryId: "task", collapsible: true });
    expect(panel.definition.layout?.map(node => node.type)).toEqual(["Text", "Inline", "Steps", "Toolbar"]);
  });

  it("accepts edits to nested builders, preserves formatting and leaves the original intact", () => {
    const original = galleryExample("Grid");
    const edited = original.replace("columns: 2", "columns: 3").replace('"Windows"', "'Example'");

    const result = parseGalleryCode(edited);

    expect(result.code).toBe(edited);
    expect(result.definition.layout?.[0]).toMatchObject({ type: "Grid", columns: 3 });
    expect(result.definition.layout?.[0]).toHaveProperty("children.0.title", "Example");
    expect(galleryExample("Grid")).toBe(original);
  });

  it("allows optional properties to be removed and treats quoted code as literal data", () => {
    const text = '");\nthrow new Error("oops"); // <img>';
    const edited = simpleProgress.replace("value: 64, ", "").replace('"Build progress"', JSON.stringify(text));

    const { definition } = parseGalleryCode(edited);

    expect(definition.layout?.[0]).toMatchObject({ type: "Progress", label: text });
    expect(definition.layout?.[0]).not.toHaveProperty("value");
  });

  it.each([
    [null, "Expected a script"],
    [galleryExample("Progress advance").replace("64", "alert(1)"), "Only ui component calls"],
    [galleryExample("Progress advance").replace("64", "101"), "Progress exceeds max"],
    [galleryExample("Progress advance").replace("view.updateComponent", "other.updateComponent"), "wrapper"],
    [galleryExample("Progress advance").replace("64", "64, value: 10"), "Invalid or duplicate"],
    [galleryExample("Progress advance") + "\nalert(1)", "Expected one awaited"],
    [galleryExample("Custom frames").replace('"offset": 0', '"offset": alert(1)'), "Only ui component calls"],
    [galleryExample("Custom frames").replace('"offset": 0', '"offset": 2'), "offset"],
    ["x".repeat(40001), "40,000 characters"],
    ["import { ui } from 'other';", "Keep import"],
    [simpleProgress + "\nalert(1)", "Expected one awaited"],
    [galleryExample("Button").replace("event.type", "alert()"), "onEvent handler"],
    [simpleProgress.replace("64", "window.alert(1)"), "Only ui component calls"],
    [simpleProgress.replace("64", "a + b"), "Use literal values"],
    [simpleProgress.replace("64", "-1"), "value"],
    [simpleProgress.replace("64", "[]").replace("value:", "__proto__:"), "Invalid or duplicate"],
    [simpleProgress.replace("value: 64", "value: 64, value: 70"), "Invalid or duplicate"],
    [simpleProgress.replace("64", "[".repeat(25) + "]".repeat(25)), "nested too deeply"],
    [galleryExample("PasswordInput").replace('name: "token"', 'name: "token", defaultValue: "secret"'), "defaultValue"]
  ] as const)("rejects invalid or executable code %#", (code, reason) => {
    expect(() => parseGalleryCode(code)).toThrow(reason);
  });
});
