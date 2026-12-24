import type { HistoryLookup } from "../../conversations/domain/historyRecall.js";
import { outputLanguageInstruction, type ResolvedOutputLanguage } from "./outputLanguage.js";
import type { NativeConversationBaseline } from "../../../shared/contracts/conversationInstructions.js";

/** Marks a normal conversation. Omission of the snapshot lets the runtime
 * capture it at entry, while null records an explicitly unresolved setting. */
export interface ConversationTurnContext {
  historyLookup?: HistoryLookup;
  /** Session-owned, read-only reference for Ask. Never a revision target. */
  discussionPlan?: string;
  /** On revision, the saved document can differ from the chat language. */
  planLanguage?: ResolvedOutputLanguage;
  outputSchema?: object;
  outputLanguage?: ResolvedOutputLanguage | null;
}

/** Only Dext-owned rules and resolved settings may be sent as native instructions. */
export interface ConversationInstructions {
  outputLanguage: ResolvedOutputLanguage | null;
}

const BASELINE_VERSION = 2;

export function conversationBaseline({ outputLanguage }: ConversationInstructions): NativeConversationBaseline {
  return { version: BASELINE_VERSION, outputLanguage };
}

interface ConversationInstructionDelivery {
  input: string;
  nativeInstructions?: string;
  /** null withdraws an existing preference without sending replacement text. */
  turnInstruction?: string | null;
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
  const { outputLanguage } = instructions;
  const preference = outputLanguageInstruction(outputLanguage);
  if (native === "install") {
    return preference ? {
      input,
      nativeInstructions: preference,
      baseline: conversationBaseline(instructions)
    } : { input };
  }
  if (native?.version === BASELINE_VERSION) {
    const baseline = { version: native.version, outputLanguage: native.outputLanguage };
    if (native.outputLanguage === outputLanguage) return { input, baseline };
    if (!preference) return { input, turnInstruction: null, baseline };
    return { input: `${preference}\n\n${input}`, turnInstruction: preference, baseline };
  }
  return preference ? { input: `${preference}\n\n${input}`, turnInstruction: preference } : { input };
}

export function inlineConversationInput(input: string, instructions?: ConversationInstructions): string {
  return conversationInstructionDelivery(input, instructions).input;
}
