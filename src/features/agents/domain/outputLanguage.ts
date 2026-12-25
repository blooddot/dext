import { OUTPUT_LANGUAGES, type OutputLanguage, type ResolvedOutputLanguage } from "../../../shared/contracts/conversationInstructions.js";
export { OUTPUT_LANGUAGES, type OutputLanguage, type ResolvedOutputLanguage };

const LANGUAGE_NAMES: Record<ResolvedOutputLanguage, string> = {
  "zh-CN": "Simplified Chinese (zh-CN)",
  "zh-TW": "Traditional Chinese (zh-TW)",
  en: "English (en)",
  ja: "Japanese (ja)",
  ko: "Korean (ko)"
};

/** Only an explicit auto setting follows the system language. */
export function normalizeOutputLanguage(value: unknown): OutputLanguage {
  if (typeof value !== "string") return "native";
  const normalized = value.trim().toLowerCase();
  return OUTPUT_LANGUAGES.find((language) => language.toLowerCase() === normalized) ?? "native";
}

/** Unsupported locales leave the response language to the agent. */
export function outputLanguageFromLocale(locale: string | undefined): ResolvedOutputLanguage | undefined {
  const normalized = locale?.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return undefined;
  if (normalized === "zh" || /^zh-(cn|sg|my|hans)(-|$)/.test(normalized)) return "zh-CN";
  if (/^zh-(tw|hk|mo|hant)(-|$)/.test(normalized)) return "zh-TW";
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  if (normalized === "ja" || normalized.startsWith("ja-")) return "ja";
  if (normalized === "ko" || normalized.startsWith("ko-")) return "ko";
  return undefined;
}

/** An unresolved preference leaves the response language to the backend. */
export function resolveOutputLanguage(
  configured: unknown,
  systemLocale: string | undefined
): ResolvedOutputLanguage | undefined {
  const language = normalizeOutputLanguage(configured);
  if (language === "native") return undefined;
  return language === "auto" ? outputLanguageFromLocale(systemLocale) : language;
}

/** Language applies only to user-facing text. Protocol rules belong to the caller. */
export function outputLanguageInstruction(language: ResolvedOutputLanguage | null | undefined): string | undefined {
  return language ? `Use ${LANGUAGE_NAMES[language]} for user-facing text unless the user requests another language or a translation.` : undefined;
}
