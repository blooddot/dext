import { isolatedMetadata } from "../../domain/agentTurn.js";
import type { AgentPermission } from "../../contracts/agent.js";
import { isDextResult, serializeResultForAgent } from "../../../../shared/protocol/resultSerialization.js";
import { structuredApiInstructions } from "../../domain/structuredInstructions.js";
import type { AgentConversationRequest, AgentExecutionRequest } from "../../contracts/agentRunner.js";

/** Resolve the provider tier for a typed Agent call. The apply flag is the
 * hard write gate; a full-access tier is honored only when that gate is open. */
export function permissionForWrite(
  allowWorkspaceWrite: boolean | undefined,
  requestedPermission?: AgentPermission
): AgentPermission {
  if (allowWorkspaceWrite !== true) return "read-only";
  return requestedPermission === "full-access" ? "full-access" : "workspace-write";
}

/** Native schemas and Dext result tools must ask for the same work. */
export function apiTaskInstruction(request: AgentExecutionRequest, permission: AgentPermission): string {
  const write = permission !== "read-only";
  const scope = permission === "workspace-write"
    ? "You may modify files only inside the current trusted workspace. Do not install packages."
    : "Do not install packages.";
  if (request.method.id === "agent") {
    const instruction = write ? scope
      : "This is preview-only: do not modify workspace files, install packages, or run state-changing commands.";
    const patch = request.includePatch === false ? " without a patch; report conclusions in text only."
      : write ? ", including an auditable patch whenever changes can be represented."
      : ". When the task requests a change, include a complete applicable patch with exact before and after content.";
    return instruction + " Return an AgentResult" + patch;
  }
  if (request.method.id === "template") {
    return "Do not modify workspace files, install packages, or run state-changing commands. Answer with the template's fields and nothing else: every field's value carries only that field's content, so never repeat the template's headings or section structure, which Dext renders from the template itself. A field declared as a line list takes one item per line and no list markers. Fields with fixed allowed values must use one of them verbatim.";
  }
  const instruction = write ? "Execute the requested API. " + scope
    : "Execute the requested API without modifying workspace files, installing packages, or running state-changing commands.";
  return request.includePatch === false ? instruction + " Do not include a patch." : instruction;
}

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
  const metadata = isolatedMetadata(request.metadata);
  const permission = permissionForWrite(request.allowWorkspaceWrite, request.permission);
  return {
    ...request, metadata, mode: "ask", allowWorkspaceWrite: permission !== "read-only", permission,
    input: apiTaskInstruction(request, permission) + "\nDext JSON payload:\n" + agentPayload(request),
    ...(request.structuredApi ? { structuredInstruction: structuredApiInstructions("result-tool") } : {})
  };
}
