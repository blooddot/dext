import { describe, expect, it } from "vitest";
import { categories, galleryExample, isGalleryName, parseGalleryCode } from "../src/features/resources/presentation/uiGallery.js";
import { UI_COMPONENTS } from "../src/shared/ui/api/uiComponents.js";

describe("UI Kit workflow examples", () => {
  const names = Object.values(categories).flat();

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
    const edited = galleryExample("Progress").replace("value: 64, ", "").replace('"Build progress"', JSON.stringify(text));

    const { definition } = parseGalleryCode(edited);

    expect(definition.layout?.[0]).toMatchObject({ type: "Progress", label: text });
    expect(definition.layout?.[0]).not.toHaveProperty("value");
  });

  it.each([
    [null, "Expected a script"],
    ["x".repeat(40001), "40,000 characters"],
    ["import { ui } from 'other';", "Keep import"],
    [galleryExample("Progress") + "\nalert(1)", "Expected one awaited"],
    [galleryExample("Button").replace("event.type", "alert()"), "onEvent handler"],
    [galleryExample("Progress").replace("64", "window.alert(1)"), "Only ui component calls"],
    [galleryExample("Progress").replace("64", "a + b"), "Use literal values"],
    [galleryExample("Progress").replace("64", "-1"), "value"],
    [galleryExample("Progress").replace("64", "[]").replace("value:", "__proto__:"), "Invalid or duplicate"],
    [galleryExample("Progress").replace("value: 64", "value: 64, value: 70"), "Invalid or duplicate"],
    [galleryExample("Progress").replace("64", "[".repeat(25) + "]".repeat(25)), "nested too deeply"],
    [galleryExample("PasswordInput").replace('name: "token"', 'name: "token", defaultValue: "secret"'), "defaultValue"]
  ] as const)("rejects invalid or executable code %#", (code, reason) => {
    expect(() => parseGalleryCode(code)).toThrow(reason);
  });
});
