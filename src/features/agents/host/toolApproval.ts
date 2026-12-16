import { UI_LIMITS, uiCallForm } from "../../../shared/contracts/uiForm.js";
import { randomUUID } from "node:crypto";
import type { AgentConversationRequest } from "./agentRunner.js";

/** Internal previews also use Ask and can have a UI. */
export function interactiveAsk(request: AgentConversationRequest): boolean {
  return request.mode === "ask" && request.allowWorkspaceWrite === false && request.workspaceTrusted === true
    && request.metadata.interactiveAsk === true && !!request.metadata.ui;
}

/** A saved selection cannot override a closed write gate. Only permission
 * callbacks use this policy. Questions and application forms stay interactive. */
export function toolApproval(request: AgentConversationRequest): "manual" | "automatic" | "deny" {
  if (interactiveAsk(request)) return "manual";
  if (!request.allowWorkspaceWrite || request.workspaceTrusted !== true || request.permission === "read-only") return "deny";
  if (request.permission === "full-access") return "automatic";
  return request.metadata.ui ? "manual" : "deny";
}

/** Labels come from Dext. Indent every line of provider data so Markdown
 * cannot turn a command or justification into a link, image or heading. */
function approvalDetail([label, value]: [string, unknown]): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const literal = text.split(/\r\n?|\n/).map(line => "    " + line).join("\n");
  return `**${label}**\n\n${literal}`;
}

/** Apply the active tier to one tool call. Manual review requires complete details. */
export async function approveToolCall(request: AgentConversationRequest, title: string, details: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
  const ui = request.metadata.ui;
  if (signal?.aborted || request.signal?.aborted) return false;
  const policy = toolApproval(request);
  if (policy === "automatic") return true;
  if (!ui || policy !== "manual") return false;
  const fields = Object.entries(details).filter(([, value]) => value != null && value !== "");
  const warning = request.allowWorkspaceWrite
    ? "This call may access files outside the workspace or use additional permissions."
    : "This call can exceed Ask's read-only access and may change files.";
  const message = warning + "\n\n" + fields.map(approvalDetail).join("\n\n");
  if (!fields.length || message.length > UI_LIMITS.text || /[\u202a-\u202e\u2066-\u2069]/u.test(message)) return false;
  const waitId = "approval:" + randomUUID();
  request.metadata.onTurnWait?.(waitId, "approval", true);
  try {
    const answer = await ui.form(uiCallForm("confirm", {
      presentation: "inline", label: title, message, confirm_label: "Allow once", cancel_label: "Deny"
    }), signal);
    return !signal?.aborted && !request.signal?.aborted && answer.status === "submitted";
  } catch {
    // Cancellation or losing the conversation surface never grants access.
    return false;
  } finally {
    request.metadata.onTurnWait?.(waitId, "approval", false);
  }
}
