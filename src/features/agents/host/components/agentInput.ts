import { isDextResult, serializeResultForAgent } from "../../../../shared/protocol/resultSerialization.js";
import { structuredApiInstructions } from "../../domain/structuredInstructions.js";
import type { AgentConversationRequest, AgentExecutionRequest } from "../../contracts/agentRunner.js";

export function displayValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(displayValue);
  if (isDextResult(value)) return serializeResultForAgent(value);
  if (typeof value === "object" && value !== null && "content" in value && "uri" in value) {
    const reference = value as { uri?: string; content?: string; range?: unknown; symbol?: string };
    return { uri: reference.uri, content: reference.content, range: reference.range, symbol: reference.symbol };
  }
  return value;
}

/** Stable invocation envelope for stateless CLI agent adapters. */
export function agentPayload(request: AgentExecutionRequest): string {
  const fields = new Map(request.method.input.map((field) => [field.name, field]));
  return JSON.stringify({
    api: request.method.id,
    description: request.method.description,
    ...(request.metadata.instruction ? { instruction: request.metadata.instruction } : {}),
    arguments: Object.fromEntries(Object.entries(request.resolved.arguments)
      .filter(([key]) => !fields.get(key)?.internal)
      .map(([key, value]) => [key, displayValue(value)])),
    // Inline inputs are readable @path tokens and are sent unchanged.
    context: ["ask", "agent"].includes(request.method.id)
      ? []
      : request.resolved.context.map(displayValue)
  });
}

export function bootstrappedConversationInput(context: string | undefined, input: string): string {
  const prior = context?.trim();
  return prior ? `${prior}\n\nNew user message:\n${input}` : input;
}

/** A result-tool call has its own conversation. It cannot resume, steer or
 * publish identifiers into the conversation that started the script. */
export function resultToolTurn(request: AgentExecutionRequest): AgentConversationRequest & {
  contract: AgentExecutionRequest["contract"];
  structuredInstruction?: string;
} {
  const metadata = { ...request.metadata };
  delete metadata.agentSessionId;
  delete metadata.conversationProviderSessionId;
  delete metadata.conversationForkFrom;
  delete metadata.conversationForkAt;
  delete metadata.conversationInstructionBaseline;
  delete metadata.onAgentWake;
  delete metadata.onAgentSessionId;
  delete metadata.onAgentTurnId;
  delete metadata.registerSteer;
  const write = request.allowWorkspaceWrite === true;
  const scope = write ? "Execute the requested task with the granted write scope." : "This is a read-only API call.";
  const patch = request.includePatch === false ? "Do not include a patch; report conclusions in text only."
    : write ? "Include an auditable patch when possible."
    : "For requested changes return a complete applicable patch without editing files.";
  return {
    ...request, metadata, mode: "ask", allowWorkspaceWrite: write,
    input: scope + " " + patch + "\nDext JSON payload:\n" + agentPayload(request),
    ...(request.structuredApi ? { structuredInstruction: structuredApiInstructions("result-tool") } : {})
  };
}
