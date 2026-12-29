import type { AgentConversationRequest } from "../../../contracts/agentRunner.js";
import { providerAnswers } from "../../components/imageInput.js";
import type { AgentInputAnswers, AgentInputQuestion } from "../../../../../shared/contracts/types.js";
import type { AgentTimeout } from "../../../domain/agentTimeout.js";
import { piText, type PiUiRequest } from "../../../contracts/pi.js";
import { interactionUi } from "../../../../../shared/ui/api/interactionUi.js";

export async function piQuestion(request: AgentConversationRequest, id: string, questions: AgentInputQuestion[], signal: AbortSignal, timeout: AgentTimeout): Promise<unknown> {
  const respond = request.metadata.requestAgentInput, emit = request.onEvent;
  if (!respond || !emit || signal.aborted) return { status: "unavailable" };
  const input = { id, questions, blocking: true };
  const publish = (status: "waiting" | "answered" | "dismissed", answers?: AgentInputAnswers): void => {
    const visible = answers ? Object.fromEntries(questions.filter((question) => !question.isSecret && answers[question.id]).map((question) => [question.id, answers[question.id]!])) : undefined;
    emit({ phase: "input", text: "", userInput: { ...input, status, ...(visible ? { answers: visible } : {}) } });
  };
  timeout.toolStarted(`question:${id}`);
  try {
    const reply = respond(input, signal); publish("waiting");
    const answers = await reply;
    if (signal.aborted || !answers) { publish("dismissed"); return { status: "cancelled" }; }
    publish("answered", answers);
    return { status: "answered", answers: providerAnswers(request.metadata, questions, answers) };
  } catch { publish("dismissed"); return { status: "cancelled" }; }
  finally { timeout.toolFinished(`question:${id}`); }
}

export async function piUi(request: AgentConversationRequest, frame: PiUiRequest, signal: AbortSignal, timeout: AgentTimeout): Promise<object | undefined> {
  const cancelled = { type: "extension_ui_response", id: frame.id, cancelled: true };
  if (!["select", "confirm", "input", "editor"].includes(frame.method)) {
    if (["notify", "setStatus", "setWidget"].includes(frame.method)) request.onEvent?.({ phase: "status", text: "", title: piText(frame.message, piText(frame.statusText, "Pi notification")) });
    return undefined;
  }
  if (!request.metadata.ui || signal.aborted) return cancelled;
  const controller = new AbortController();
  const abort = (): void => controller.abort(); signal.addEventListener("abort", abort, { once: true });
  const timer = typeof frame.timeout === "number" && frame.timeout > 0 ? setTimeout(abort, Math.min(frame.timeout, 2147483647)) : undefined;
  timeout.toolStarted(`ui:${frame.id}`);
  try {
    const title = piText(frame.title, "Pi");
    const host = request.metadata.ui;
    const ui = interactionUi({
      form: (form, signal) => {
        // Pi represents an empty edit as a submitted string.
        if (form.fields[0]?.type === "input") form.fields[0].preserveEmpty = true;
        return host.form(form, signal);
      }
    }, controller.signal);
    const input = { name: "answer", label: title, required: false, placeholder: piText(frame.placeholder) };
    let view;
    if (frame.method === "confirm") {
      view = ui.Dialog({ title: "Confirm", description: `${title}\n${piText(frame.message)}`, children: [], footer: [
        ui.Button({ label: "No", action: "cancel" }), ui.Button({ label: "Yes", action: "submit", variant: "primary" })
      ] });
    } else if (frame.method === "select") {
      if (!Array.isArray(frame.options) || !frame.options.every(option => typeof option === "string")) return cancelled;
      view = ui.Dialog({ title, children: [ui.Select({ name: "answer", label: title, options: frame.options, placeholder: "Select…" })] });
    } else {
      const field = frame.method === "editor" ? ui.Textarea({ ...input, defaultValue: piText(frame.prefill) }) : ui.Input(input);
      view = ui.Dialog({ title, children: [field] });
    }
    const result = await ui.show({ ...view, notify: true });
    if (controller.signal.aborted || signal.aborted || result.status !== "submitted") return cancelled;
    if (frame.method === "confirm") return { type: "extension_ui_response", id: frame.id, confirmed: true };
    return { type: "extension_ui_response", id: frame.id, value: result.values.answer };
  } catch { return cancelled; }
  finally { if (timer) clearTimeout(timer); signal.removeEventListener("abort", abort); timeout.toolFinished(`ui:${frame.id}`); }
}
