import { composeUiForm, uiShowResult, type UiShowResult, type UiSurface } from "../../contracts/uiComposition.js";
import type { UiLiveHandle, UiLiveHandlers } from "../../contracts/uiLive.js";
import type { UiInteraction } from "../../contracts/types.js";
import { validateUiFormResult, type UiFormDefinition, type UiOption } from "../../contracts/uiForm.js";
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

export function openUi(host: UiInteraction, view: unknown, handlers: UiLiveHandlers, signal?: AbortSignal): UiLiveHandle {
  if (!host.open) throw new Error("This host does not support live views.");
  if (signal?.aborted) throw new ExecutionCancelledError();
  return host.open(composeUiForm(view, !!handlers.onEvent), handlers, signal);
}

/** Bind to one request, never to global session state. */
export function interactionUi(host: UiInteraction, signal?: AbortSignal) {
  return {
    ...ui,
    show: (view: UiSurface) => showUi(host, view, signal),
    open: (view: UiSurface, handlers: UiLiveHandlers = {}) => openUi(host, view, handlers, signal)
  };
}

/** Keep long host descriptions and skipped paths outside the script payload
 * budget. Only checkbox values enter the form contract and return to the host. */
export function selectionReviewUi(host: UiInteraction, options: ReadonlyMap<string, UiOption>, skipped: string[], signal?: AbortSignal) {
  function populate(form: UiFormDefinition): UiFormDefinition {
    for (const field of form.fields) {
      if (field.type !== "checkbox") throw new Error("Selection reviews require checkbox groups.");
      field.options = field.options.map(({ value }) => {
        const option = options.get(value);
        if (!option || option.value !== value) throw new Error("Unknown review option.");
        return option;
      });
    }
    form.selectionReview = { skipped };
    return form;
  }
  const review: UiInteraction = { form: (form, abort) => host.form(populate(form), abort) };
  const open = host.open?.bind(host);
  if (open) review.open = (form, handlers, abort) => open(populate(form), handlers, abort);
  return interactionUi(review, signal);
}
