import { outputLanguageFromLocale, resolveOutputLanguage } from "../features/agents/domain/outputLanguage.js";

// VS Code records the OS preference separately from the chosen display language.
// Standalone Node (including the workspace generator) can use its default locale.
function systemLocale(): string {
  const raw = process.env.VSCODE_NLS_CONFIG;
  if (raw) {
    try {
      const config: unknown = JSON.parse(raw);
      if (config && typeof config === "object" && "osLocale" in config
        && typeof config.osLocale === "string" && config.osLocale.trim()) {
        return config.osLocale;
      }
    } catch {
      // A malformed host configuration should not prevent activation.
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

/** Native leaves replies unconstrained. The handbook always needs a concrete edition. */
export function resolveOutputLanguages(configured: unknown) {
  const locale = systemLocale();
  const agent = resolveOutputLanguage(configured, locale);
  const language = agent ?? outputLanguageFromLocale(locale);
  const handbook = language === "zh-CN" || language === "zh-TW" ? "zh" : "en";
  return { agent, handbook } as const;
}
