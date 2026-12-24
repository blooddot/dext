import type { DextResult, ExecutionMetadata, ResolvedInvocation, RuntimeResponse } from "../../../shared/contracts/types.js";
import type { ConversationTurnContext } from "../../agents/domain/conversationInstructions.js";

/** A deterministic built-in handler the runtime dispatches outside a provider. */
export type DeterministicHandler = (
  invocation: ResolvedInvocation
) => DextResult | Promise<DextResult>;

/** The provider-facing capability a caller may depend on without the runtime. */
export interface WorkflowRuntime {
  executeConversation(
    mode: "agent" | "ask" | "plan",
    input: string,
    metadata?: Readonly<ExecutionMetadata>,
    context?: Readonly<ConversationTurnContext>
  ): Promise<RuntimeResponse>;

  executeStructuredJson(
    input: string,
    outputSchema: object,
    metadata?: Readonly<ExecutionMetadata>,
    fallback?: "ask"
  ): Promise<{ text: string; model?: string }>;
}
