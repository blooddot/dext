/**
 * Plan turns have two distinct deliverables: a short response for the chat
 * and the complete Markdown document to persist.  The delimiters are HTML
 * comments so they are innocuous if an agent happens to preview the response
 * as Markdown, while remaining unambiguous to extract.
 */
export const PLAN_DOCUMENT_START = "<!-- dext-plan:start -->";
export const PLAN_DOCUMENT_END = "<!-- dext-plan:end -->";
/**
 * Some providers occasionally return a valid plan document without the
 * conversational preamble requested by the format instruction. Keep that
 * response usable (and persist the plan) instead of failing the entire turn.
 */
export const PLAN_FALLBACK_CONVERSATION = "Plan generated successfully.";

export const PLAN_RESPONSE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["conversation", "document"],
  properties: {
    conversation: { type: "string", description: "Briefly describe findings, decisions and any revisions for chat." },
    document: { type: "string", description: "Complete Markdown plan with all required headings, task IDs and status markers." }
  }
};

export interface PlanResponse {
  /** The user-facing explanation displayed in the conversation. */
  conversation: string;
  /** The complete plan document written to the plan file. */
  document: string;
}

/** Removes the persisted document from a streamed Plan reply before it is
 * shown in Process. The complete text is still returned to savePlan(). */
export function stripPlanDocument(response: string, hideIncomplete = false): string {
  const start = response.indexOf(PLAN_DOCUMENT_START);
  if (start < 0) return response;
  const end = response.indexOf(PLAN_DOCUMENT_END, start + PLAN_DOCUMENT_START.length);
  // A streamed delta may contain only the opening marker. Leave it intact
  // until the completed assistant snapshot arrives, otherwise later deltas
  // could be rendered without the context needed to hide the document.
  if (end < 0) return hideIncomplete ? response.slice(0, start).trimEnd() : response;
  const before = response.slice(0, start).trim();
  const after = response.slice(end + PLAN_DOCUMENT_END.length).trim();
  return [before, after].filter(Boolean).join("\n\n");
}

/** A resumed provider can still return the preceding Plan turn's envelope.
 * Leave ordinary Markdown (including explicitly requested quotations) intact. */
export function discussionReply(response: string): string {
  const trimmed = response.trim();
  if (trimmed.startsWith("{")) {
    let value: unknown;
    try { value = JSON.parse(trimmed); } catch { return response; }
    if (value && typeof value === "object" && "conversation" in value && "document" in value
      && typeof value.conversation === "string" && value.conversation.trim() && typeof value.document === "string") {
      return value.conversation.trim();
    }
  }
  if (trimmed.endsWith(PLAN_DOCUMENT_END)) return stripPlanDocument(response) || response;
  return response;
}

/** Separates the model's chat response from its persisted plan document. */
export function splitPlanResponse(response: string): PlanResponse {
  if (response.trimStart().startsWith("{")) {
    let value: unknown;
    try { value = JSON.parse(response); } catch { /* Legacy chat may itself start with JSON. */ }
    if (value && typeof value === "object" && "document" in value && "conversation" in value) {
      if (typeof value.document !== "string" || !value.document.trim() || typeof value.conversation !== "string") {
        throw new Error("Invalid structured Plan response.");
      }
      return { document: value.document.trim(), conversation: value.conversation.trim() || PLAN_FALLBACK_CONVERSATION };
    }
  }
  const start = response.indexOf(PLAN_DOCUMENT_START);
  if (start < 0) throw new Error("Plan response is missing the required document start delimiter.");
  const documentStart = start + PLAN_DOCUMENT_START.length;
  const end = response.indexOf(PLAN_DOCUMENT_END, documentStart);
  if (end < 0) throw new Error("Plan response is missing the required document end delimiter.");

  const before = response.slice(0, start).trim();
  const after = response.slice(end + PLAN_DOCUMENT_END.length).trim();
  // The delimiters and document are the durable part of a Plan response. If
  // a model omits the requested conversational wrapper, synthesize a concise
  // reply so saving the document does not turn into a failed/interrupted run.
  const conversation = [before, after].filter(Boolean).join("\n\n") || PLAN_FALLBACK_CONVERSATION;
  const document = response.slice(documentStart, end).trim();
  if (!document) throw new Error("Plan response contains an empty document.");
  return { conversation, document };
}
