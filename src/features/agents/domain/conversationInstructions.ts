import { conversationLanguageInstruction, conversationLanguageOverride, type ResolvedOutputLanguage } from "./outputLanguage.js";
import type { NativeConversationBaseline } from "../../../shared/contracts/conversationInstructions.js";

/** Marks a normal conversation. Omission of the snapshot lets the runtime
 * capture it at entry, while null records an explicitly unresolved setting. */
export interface ConversationTurnContext {
  outputSchema?: object;
  outputLanguage?: ResolvedOutputLanguage | null;
}

/** Only Dext-owned rules and resolved settings may be sent as native instructions. */
export interface ConversationInstructions {
  outputLanguage: ResolvedOutputLanguage | null;
}


const BASELINE_VERSION = 1;
const INLINE_SOURCE = "Dext instruction source for this turn: inline.";
const NATIVE_SOURCE_RULES = [
  "When the current turn declares an inline Dext instruction source, apply its current Dext rules in place of this block.",
  "Apply a current Dext conversation language override in place of any Dext language preference. Overrides only apply to the current turn."
].join(" ");

interface ConversationInstructionDelivery {
  input: string;
  nativeInstructions?: string;
  baseline?: NativeConversationBaseline;
}

/** Adapters supply native delivery only after resolving the actual execution
 * path. A reused baseline describes what that path will still deliver. */
export function conversationInstructionDelivery(
  input: string,
  instructions?: ConversationInstructions,
  native?: "install" | NativeConversationBaseline
): ConversationInstructionDelivery {
  if (!instructions) return { input };
  const language = instructions.outputLanguage;
  if (native === "install") {
    return {
      input,
      nativeInstructions: [NATIVE_SOURCE_RULES, conversationLanguageInstruction(language)].join("\n\n"),
      baseline: { version: BASELINE_VERSION, outputLanguage: language }
    };
  }
  if (native?.version === BASELINE_VERSION) {
    return {
      input: native.outputLanguage === language ? input : `${conversationLanguageOverride(language)}\n\n${input}`,
      baseline: { version: native.version, outputLanguage: native.outputLanguage }
    };
  }
  const override = language === null ? conversationLanguageOverride(null) : undefined;
  return { input: [INLINE_SOURCE, conversationLanguageInstruction(language), override, input].filter(Boolean).join("\n\n") };
}

export function inlineConversationInput(input: string, instructions?: ConversationInstructions): string {
  return conversationInstructionDelivery(input, instructions).input;
}
