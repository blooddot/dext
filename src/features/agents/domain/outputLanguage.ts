import { OUTPUT_LANGUAGES, type OutputLanguage, type ResolvedOutputLanguage } from "../../../shared/contracts/conversationInstructions.js";
export { OUTPUT_LANGUAGES, type OutputLanguage, type ResolvedOutputLanguage };

const LANGUAGE_NAMES: Record<ResolvedOutputLanguage, string> = {
  "zh-CN": "Simplified Chinese (zh-CN)",
  "zh-TW": "Traditional Chinese (zh-TW)",
  en: "English (en)",
  ja: "Japanese (ja)",
  ko: "Korean (ko)"
};

/** Only an explicit auto setting follows the display language. */
export function normalizeOutputLanguage(value: unknown): OutputLanguage {
  if (typeof value !== "string") return "native";
  const normalized = value.trim().toLowerCase();
  return OUTPUT_LANGUAGES.find((language) => language.toLowerCase() === normalized) ?? "native";
}

/**
 * Maps a VS Code display locale (`vscode.env.language`) to one of the
 * supported languages. Locales Dext does not ship a prompt for return
 * `undefined` so the model keeps deciding from the user's own message instead
 * of being forced into English.
 */
export function outputLanguageFromVscodeLocale(locale: string | undefined): ResolvedOutputLanguage | undefined {
  const normalized = locale?.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return undefined;
  if (normalized === "zh" || /^zh-(cn|sg|hans)(-|$)/.test(normalized)) return "zh-CN";
  if (/^zh-(tw|hk|mo|hant)(-|$)/.test(normalized)) return "zh-TW";
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  if (normalized === "ja" || normalized.startsWith("ja-")) return "ja";
  if (normalized === "ko" || normalized.startsWith("ko-")) return "ko";
  return undefined;
}

/** An unresolved preference leaves the response language to the backend. */
export function resolveOutputLanguage(
  configured: unknown,
  vscodeLocale: string | undefined
): ResolvedOutputLanguage | undefined {
  const language = normalizeOutputLanguage(configured);
  if (language === "native") return undefined;
  return language === "auto" ? outputLanguageFromVscodeLocale(vscodeLocale) : language;
}

/** Language applies only to user-facing text. Protocol rules belong to the caller. */
export function outputLanguageInstruction(language: ResolvedOutputLanguage | null | undefined): string | undefined {
  return language ? `Use ${LANGUAGE_NAMES[language]} for user-facing text unless the user requests another language or a translation.` : undefined;
}
