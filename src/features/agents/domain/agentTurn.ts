import type { AgentConversationRequest, AgentExecutionRequest, AgentRunner } from "../contracts/agentRunner.js";
import { agentCapabilities } from "./agentCapabilities.js";
import { ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";

/** Keep explicitly supplied inputs, but never let an isolated turn own a chat session. */
export function isolatedMetadata(metadata: AgentExecutionRequest["metadata"]) {
  const context = { ...metadata };
  delete context.agentSessionId;
  delete context.conversationProviderSessionId;
  delete context.conversationForkFrom;
  delete context.conversationForkAt;
  delete context.conversationInstructionBaseline;
  delete context.rebuildConversation;
  delete context.onAgentWake;
  delete context.onAgentSessionId;
  delete context.onAgentTurnId;
  delete context.registerSteer;
  return context;
}

export type AgentTurnRequest = AgentConversationRequest | AgentExecutionRequest;

/** Only a conversation may inherit native history or register a live session.
 * A provided fork starts from the bounded transcript, never the parent handle. */
export function runAgentTurn(runner: AgentRunner, request: AgentTurnRequest): Promise<unknown> {
  const { profile, metadata } = request;
  if (metadata.signal?.aborted) throw new ExecutionCancelledError();
  const capabilities = agentCapabilities(profile.provider);
  const context = "method" in request ? isolatedMetadata(metadata) : { ...metadata };
  if (capabilities.steering === "unsupported") delete context.registerSteer;
  if (capabilities.questions === "unsupported") delete context.requestAgentInput;
  if ("method" in request) {
    delete context.conversationContext;
    metadata.onTurnPhase?.("startup");
    return runner.run({ ...request, metadata: context, resolved: { ...request.resolved, metadata: context } });
  }
  if (!runner.runConversation) throw new Error("Agent '" + profile.label + "' does not support normal conversation mode.");
  if (context.agentSessionId) context.agentSessionId += "\u0000conversation";
  if (context.conversationForkFrom && capabilities.fork !== "native") {
    if (capabilities.fork === "unsupported") throw new Error(profile.label + " does not support conversation forks.");
    context.rebuildConversation = true;
    delete context.conversationInstructionBaseline;
    delete context.conversationProviderSessionId;
    delete context.conversationForkFrom;
    delete context.conversationForkAt;
  }
  metadata.onTurnPhase?.("startup");
  return runner.runConversation({ ...request, metadata: context });
}
