import { describe, expect, it } from "vitest";
import {
  OUTPUT_LANGUAGES,
  normalizeOutputLanguage,
  outputLanguageFromLocale,
  outputLanguageInstruction,
  resolveOutputLanguage,
  type ResolvedOutputLanguage
} from "../src/features/agents/domain/outputLanguage.js";

describe("output language contract", () => {
  it("exposes the setting values in display order", () => {
    expect(OUTPUT_LANGUAGES).toEqual(["native", "auto", "zh-CN", "zh-TW", "en", "ja", "ko"]);
  });

  it.each(OUTPUT_LANGUAGES)("normalizes the configured value %s", (value) => {
    expect(normalizeOutputLanguage(value)).toBe(value);
    expect(normalizeOutputLanguage(` ${value.toLowerCase()} `)).toBe(value);
  });

  it("falls back to native for missing and unsupported configured values", () => {
    for (const value of [undefined, null, "", "  ", "fr", "english", 3, {}, []]) {
      expect(normalizeOutputLanguage(value)).toBe("native");
    }
  });

  it("maps Simplified Chinese system locales", () => {
    for (const locale of ["zh-cn", "zh-CN", "zh", "zh-hans", "zh-Hans-CN", "zh-sg", "zh-MY", "zh_CN"]) {
      expect(outputLanguageFromLocale(locale)).toBe("zh-CN");
    }
  });

  it("maps Traditional Chinese system locales without confusing them with Simplified", () => {
    for (const locale of ["zh-tw", "zh-TW", "zh-hk", "zh-mo", "zh-hant", "zh-Hant-TW", "zh_TW"]) {
      expect(outputLanguageFromLocale(locale)).toBe("zh-TW");
    }
    expect(outputLanguageFromLocale("zh-xx")).toBeUndefined();
  });

  it("maps English, Japanese, and Korean regional locales", () => {
    expect(outputLanguageFromLocale("en")).toBe("en");
    expect(outputLanguageFromLocale("en-US")).toBe("en");
    expect(outputLanguageFromLocale("en-GB")).toBe("en");
    expect(outputLanguageFromLocale("ja")).toBe("ja");
    expect(outputLanguageFromLocale("ja-JP")).toBe("ja");
    expect(outputLanguageFromLocale("ko")).toBe("ko");
    expect(outputLanguageFromLocale("ko-KR")).toBe("ko");
  });

  it("leaves unsupported, empty, and missing system languages unresolved", () => {
    for (const locale of ["fr", "fr-FR", "de-DE", "es", "", "  ", undefined]) {
      expect(outputLanguageFromLocale(locale)).toBeUndefined();
    }
  });

  it("prefers an explicit configured language over the system language", () => {
    expect(resolveOutputLanguage("en", "zh-cn")).toBe("en");
    expect(resolveOutputLanguage("zh-TW", "en-US")).toBe("zh-TW");
    expect(resolveOutputLanguage("ja", "ko-KR")).toBe("ja");
  });

  it("resolves auto from the system locale", () => {
    expect(resolveOutputLanguage("auto", "zh-cn")).toBe("zh-CN");
    expect(resolveOutputLanguage("auto", "en-US")).toBe("en");
    expect(resolveOutputLanguage("auto", "fr")).toBeUndefined();
  });

  it.each(["native", undefined, "fr", 42])("leaves the language to the agent for %j even with a supported locale", (value) => {
    expect(resolveOutputLanguage(value, "zh-cn")).toBeUndefined();
  });

  it.each<ResolvedOutputLanguage>(["zh-CN", "zh-TW", "en", "ja", "ko"])(
    "builds an instruction for %s",
    (language) => {
      const instruction = outputLanguageInstruction(language);
      expect(instruction).toContain(language);
      expect(instruction).toMatch(/^Use .* for user-facing text unless the user requests another language or a translation\.$/);
      expect(instruction).not.toMatch(/Dext|Plan|JSON|schema|commands|paths|\n/);
    }
  );

  it("injects nothing when no language is resolved", () => {
    expect(outputLanguageInstruction(undefined)).toBeUndefined();
  });
});
