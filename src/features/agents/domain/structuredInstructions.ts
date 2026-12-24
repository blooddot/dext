/** Fixed instructions for one isolated API call. */
export function structuredApiInstructions(format: "provider-schema" | "result-tool"): string {
  const instructions = "Read the labeled Dext JSON payload. Use its instruction, arguments and context for this call. For values tagged kind=dext-result, inspect their value field. Report concise progress without exposing hidden reasoning.";
  return format === "provider-schema"
    ? instructions + " The final agent message must contain only JSON matching the native structured-output schema."
    : instructions;
}

export function structuredApiInput(data: string, inlineInstructions?: string): string {
  return inlineInstructions ? `${inlineInstructions}\n\n${data}` : data;
}

/** Tool inputs and Claude's schema flag accept the object constraints without
 * the root meta-schema URI. Preserve nested properties and the host contract. */
export function resultToolParameters(outputJsonSchema: object): Record<string, unknown> {
  const parameters = { ...outputJsonSchema } as Record<string, unknown>;
  delete parameters["$schema"];
  return parameters;
}
