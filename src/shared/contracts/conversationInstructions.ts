export const OUTPUT_LANGUAGES = ["native", "auto", "zh-CN", "zh-TW", "en", "ja", "ko"] as const;

export type OutputLanguage = (typeof OUTPUT_LANGUAGES)[number];
export type ResolvedOutputLanguage = Exclude<OutputLanguage, "native" | "auto">;

export interface NativeConversationBaseline {
  version: number;
  /** Codex retains the last additionalContext map until the client replaces it. */
  hasRules?: true;
  outputLanguage: ResolvedOutputLanguage | null;
}

export interface ProviderInstructionBaseline extends NativeConversationBaseline {
  sessionId: string;
}
