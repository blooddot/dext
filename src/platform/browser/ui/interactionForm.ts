import { REVIEW_FILTER_THRESHOLD, UI_LIMITS, uiFieldAnswer, validateUiAnswers, type UiFieldAnswer, type UiFormAnswers, type UiFormDefinition, type UiFormResult } from "../../../shared/contracts/uiForm.js";
import { selectionGroupField } from "./selectionGroupField.js";
import { selectField } from "./selectField.js";
import { interactionMarkdown } from "./interactionMarkdown.js";
import { interactionField, interactionTextInput, type FieldControl, type CreateReferenceField } from "./interactionControls.js";
import { renderInteractionSummary } from "../../../shared/lib/ui/content/interactionSummary.js";
import { renderUiFields } from "../../../shared/lib/ui/uiViewPresentation.js";
import { Alert } from "../../../shared/lib/ui/feedback/feedbackComponents.js";
import { Button } from "../../../shared/lib/ui/input/nativeControls.js";
import { Form } from "../../../shared/lib/ui/input/formComponents.js";
import { domUiAdapter } from "../domUiAdapter.js";

let fieldErrorId = 0;

function fieldIssue(answer: UiFieldAnswer, required: boolean): { message: string; missing: boolean } | undefined {
  const text = answer.type === "input" ? answer.value : "custom" in answer ? answer.custom : undefined;
  if (text && text.length > UI_LIMITS.text) {
    return { message: `Use at most ${UI_LIMITS.text} characters (${text.length} entered).`, missing: false };
  }
  if (!required || text?.trim() || (answer.type !== "input" && answer.selected.length)) return;
  return { message: answer.type === "input" ? "Enter a value." : "Select an option.", missing: true };
}

export class InteractionForm {
  readonly element: HTMLFormElement;
  /** Managed dialogs can handle an action and keep the current controls alive. */
  onAction?: (result: UiFormResult) => void;
  onCancel?: () => void;
  private readonly actionButtons = new Map<string, HTMLButtonElement>();
  private readonly feedback: HTMLElement;
  private readonly lockedActions = new Set<string>();
  private sent = false;
  private inactive = false;
  private refresh = (): void => {};
  private readonly controls = new Map<string, FieldControl>();
  constructor(readonly definition: UiFormDefinition, private readonly respond: (result: UiFormResult) => void,
    draft: UiFormAnswers = {}, private readonly saveDraft: (draft: UiFormAnswers) => void = () => {},
    createReferenceField?: CreateReferenceField) {
    const adapter = domUiAdapter(document);
    const { element } = adapter;
    const title = element("h3", {}, [definition.title]);
    const head = element("div", { class: "interaction-head" }, [
      title, ...(definition.description ? [interactionMarkdown(definition.description)] : [])
    ]);
    this.element = Form(adapter, definition.title, [head], { class: "interaction-form", novalidate: true }) as HTMLFormElement;
    const review = definition.selectionReview;
    const list = review ? element("div", { class: "interaction-review" }, []) : this.element;
    const count = review ? element("span", { class: "interaction-review-count", role: "status" }, []) : undefined;
    const total = review ? definition.fields.reduce((sum, field) => sum + (field.type === "input" ? 0 : field.options.length), 0) : 0;
    if (count) title.append(count);
    const error = Alert(adapter, "", { class: "interaction-error" });
    // Keep untouched required fields quiet. Invalid text needs feedback even
    // when it disables every submit button.
    let attempted: string | undefined;
    const fieldErrors = new Map<string, HTMLElement>();
    const touched = new Set<string>();
    const actionButtons = this.actionButtons;
    const reason = (cause: unknown): string => cause instanceof Error ? cause.message : "Check your answers.";
    const showFieldErrors = (answers: UiFormAnswers): boolean => {
      let invalid = false;
      for (const field of definition.fields) {
        const issue = fieldIssue(answers[field.id]!, field.required);
        if (issue) invalid = true;
        const message = issue && (!issue.missing || attempted || touched.has(field.id)) ? issue.message : "";
        const feedback = fieldErrors.get(field.id)!;
        if (feedback.textContent === message) continue;
        feedback.textContent = message;
        const control = this.controls.get(field.id)!.element;
        const target = control.querySelector("[aria-haspopup=listbox], textarea, input[type=password]") ?? control;
        if (message) {
          target.setAttribute("aria-invalid", "true");
          target.setAttribute("aria-errormessage", feedback.id);
        } else {
          target.removeAttribute("aria-invalid");
          target.removeAttribute("aria-errormessage");
        }
      }
      return invalid;
    };
    let answers: UiFormAnswers = {};
    const refresh = (fieldId?: string): void => {
      if (this.sent || this.inactive) {
        answers = {};
        return;
      }
      if (fieldId === undefined) answers = this.read();
      else {
        touched.add(fieldId);
        const control = this.controls.get(fieldId);
        if (!control) return;
        answers[fieldId] = control.read();
      }
      this.saveDraft(this.publicDraft(answers));
      if (count) {
        const selected = Object.values(answers).reduce((sum, answer) => sum + (answer.type === "checkbox" ? answer.selected.length : 0), 0);
        count.textContent = `${selected}/${total} selected`;
      }
      error.textContent = "";
      if (showFieldErrors(answers)) {
        for (const button of actionButtons.values()) button.disabled = true;
        return;
      }
      let normalized: UiFormAnswers;
      try { normalized = validateUiAnswers(definition, answers); }
      catch (cause) {
        for (const button of actionButtons.values()) button.disabled = true;
        error.textContent = reason(cause);
        return;
      }
      for (const action of definition.actions) {
        const button = actionButtons.get(action.id)!;
        button.disabled = this.lockedActions.has(action.id) || action.requires.some(id => !Object.hasOwn(normalized, id));
        if (attempted === action.id && button.disabled && !this.lockedActions.has(action.id)) {
          // Submission owns the detailed field error for an action-specific requirement.
          try { validateUiAnswers(definition, answers, action.id); }
          catch (cause) { error.textContent = reason(cause); }
        }
      }
    };
    const submit = (action: string): void => {
      if (this.sent || this.inactive || this.lockedActions.has(action)) return;
      attempted = action;
      const current = this.read();
      if (showFieldErrors(current)) return;
      try {
        const result: UiFormResult = { kind: "ui", type: "form", status: "submitted", action, answers: validateUiAnswers(definition, current, action) };
        if (this.onAction) this.onAction(result);
        else this.send(result);
      }
      catch (cause) { error.textContent = reason(cause); }
    };
    const fieldsets: HTMLElement[] = [];
    for (const field of definition.fields) {
      const fieldset = interactionField(field.label, field.required, field.description);
      const changed = (): void => refresh(field.id);
      let control: FieldControl;
      const answer = uiFieldAnswer(draft, field.id);
      if (field.type === "input") {
        const initial = answer?.type === "input" ? answer.value : field.default ?? "";
        // A secret never leaves the native control, so it cannot be projected.
        const reference = field.secret ? undefined : createReferenceField?.({
          value: initial, ...(field.placeholder ? { placeholder: field.placeholder } : {}),
          ariaLabel: field.label, required: field.required, multiline: Boolean(field.multiline), onChange: changed
        });
        if (reference) {
          control = { element: reference.element, read: () => ({ type: "input", value: reference.value() }), clearSecret: () => {},
            disable: () => reference.disable() };
        } else {
          const multiline = Boolean(field.multiline && !field.secret);
          const input = interactionTextInput(field.label, initial, field.placeholder ?? "", {
            type: !multiline && (field.secret ? "password" : "text"), "aria-required": String(field.required)
          }, multiline);
          input.addEventListener("input", changed);
          control = { element: input, read: () => ({ type: "input", value: input.value }), clearSecret: () => { if (field.secret) input.value = ""; } };
        }
      } else control = field.type === "select" ? selectField(field, answer, changed) : selectionGroupField(field, answer, changed, createReferenceField);
      const feedback = Alert(adapter, "", { class: "interaction-field-error", id: `interaction-error-${++fieldErrorId}` });
      fieldErrors.set(field.id, feedback);
      this.controls.set(field.id, control); fieldset.append(control.element, feedback); fieldsets.push(fieldset);
    }
    list.append(...renderUiFields(adapter, definition, fieldsets));
    if (review) {
      if (total > REVIEW_FILTER_THRESHOLD) {
        const search = interactionTextInput("Filter options", "", "Filter by name, description or path", { type: "search" });
        const empty = element("p", { role: "status", hidden: true }, ["No matching options"]);
        const rows = [...list.querySelectorAll<HTMLElement>(".interaction-option")];
        search.addEventListener("input", () => {
          const query = search.value.trim().toLowerCase();
          for (const row of rows) row.hidden = !row.textContent.toLowerCase().includes(query);
          for (const group of list.querySelectorAll("fieldset")) group.hidden = !group.querySelector(".interaction-option:not([hidden])");
          empty.hidden = rows.some((row) => !row.hidden);
          list.scrollTop = 0;
        });
        search.onkeydown = (event) => { if (event.key === "Enter") event.preventDefault(); };
        this.element.append(search, empty);
      }
      this.element.append(list);
      if (review.skipped.length) {
        this.element.append(renderInteractionSummary(adapter, `Skipped candidates (${review.skipped.length})`,
          review.skipped.map((line) => element("p", { class: "agent-input-answer" }, [line]))));
      }
    }
    const actions = element("div", { class: "interaction-actions" }, []);
    if (definition.show_cancel) {
      const cancel = Button(adapter, { class: "interaction-button interaction-cancel" }, [definition.cancel_label]);
      cancel.addEventListener("click", () => this.cancel()); actions.append(cancel);
    }
    // Primary last so it reads as the rightmost choice, and the only submit button
    // so Enter always resolves to it rather than to whichever button comes first.
    let primary: string | undefined;
    for (const action of [...definition.actions].sort((left, right) => Number(left.primary) - Number(right.primary))) {
      const promoted = action.primary && primary === undefined;
      if (promoted) primary = action.id;
      const primaryStyle = action.variant ? action.variant === "primary" : promoted;
      const button = Button(adapter, {
        type: promoted ? "submit" : "button", class: `interaction-button${primaryStyle ? " interaction-primary" : ""}`,
        "data-variant": action.variant ?? false,
        title: action.description || false
      }, [action.label]) as HTMLButtonElement;
      if (!promoted) button.addEventListener("click", () => submit(action.id));
      actionButtons.set(action.id, button);
      actions.append(button);
    }
    this.feedback = element("div", { class: "interaction-feedback", role: "status" }, []);
    head.after(this.feedback);
    this.element.append(error, actions);
    this.element.addEventListener("submit", (event) => {
      event.preventDefault();
      submit(primary ?? definition.actions[0]!.id);
    });
    this.refresh = refresh;
    refresh();
  }
  field(name: string): HTMLFieldSetElement {
    const field = this.controls.get(name)?.element.closest("fieldset");
    if (!field) throw new Error(`Unknown form field: ${name}`);
    return field;
  }
  setStatus(text: string): void {
    if (this.feedback.textContent !== text) this.feedback.textContent = text;
  }
  syncActions(actions: UiFormDefinition["actions"], busy = false): void {
    if (this.inactive) return;
    this.lockedActions.clear();
    for (const action of actions) {
      const button = this.actionButtons.get(action.id)!;
      if (button.textContent !== action.label) button.textContent = action.label;
      if (busy || action.disabled) this.lockedActions.add(action.id);
    }
    this.refresh();
  }
  get firstFieldControl(): HTMLElement | null {
    return this.element.querySelector<HTMLElement>(":is(input, textarea, select, button[aria-haspopup=listbox]):enabled");
  }
  private read(): UiFormAnswers { return Object.fromEntries([...this.controls].map(([id, control]) => [id, control.read()])); }
  private publicDraft(answers: UiFormAnswers): UiFormAnswers {
    const result = { ...answers }; for (const field of this.definition.fields) if (field.secret) delete result[field.id]; return result;
  }
  cancel(): void {
    if (this.inactive) return;
    if (this.onCancel) this.onCancel();
    else this.send({ kind: "ui", type: "form", status: "cancelled", answers: {} });
  }
  private send(result: UiFormResult): void {
    if (this.sent || this.inactive) return; this.sent = true; this.saveDraft({});
    this.disable(); this.respond(result);
  }
  disable(): void {
    this.inactive = true;
    for (const control of this.controls.values()) control.disable?.();
    for (const input of this.element.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,button,textarea")) input.disabled = true;
    this.suspend();
  }
  suspend(): void {
    for (const control of this.controls.values()) control.clearSecret();
    this.refresh();
  }
}
