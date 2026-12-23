import { composeUiForm, uiShowResult, type UiShowResult, type UiSurface } from "../../contracts/uiComposition.js";
import type { UiInteraction } from "../../contracts/types.js";
import { validateUiFormResult } from "../../contracts/uiForm.js";
import { ExecutionCancelledError } from "../../protocol/executionErrors.js";
import { ui } from "./uiComponents.js";

/** Both kernel requests and built-in surfaces use this cancellable host boundary. */
export async function showUi(host: UiInteraction, view: unknown, signal?: AbortSignal): Promise<UiShowResult> {
  if (signal?.aborted) throw new ExecutionCancelledError();
  const form = composeUiForm(view);
  const result = await host.form(form, signal);
  if (signal?.aborted) throw new ExecutionCancelledError();
  return uiShowResult(form, validateUiFormResult(form, result));
}

/** Bind to one request, never to global session state. */
export function interactionUi(host: UiInteraction, signal?: AbortSignal) {
  return { ...ui, show: (view: UiSurface) => showUi(host, view, signal) };
}
