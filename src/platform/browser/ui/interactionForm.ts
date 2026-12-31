import { InteractionComponents, syncButton, syncButtonContent } from "./interactionComponents.js";
import { registerDataViews } from "./dataComponents.js";
import { syncMotion } from "./motionEngine.js";
import { registerUiNavigation, revealUiField } from "./navigation.js";
import { uiRuleIssue, scalarValue, type UiQueryResponse, REVIEW_FILTER_THRESHOLD, UI_LIMITS, uiFieldAnswer, validateUiAnswers, type UiField, type UiFieldAnswer, type UiFieldUpdate, type UiFormChange, type UiComponentResponse, type UiFormAnswers, type UiFormDefinition, type UiFormResult, type UiInteractionState } from "../../../shared/ui/contracts/uiForm.js";
import { filterSelectionRows, selectionGroupField } from "./selectionGroupField.js";
import { selectField } from "./selectField.js";
import { interactionMarkdown } from "./interactionMarkdown.js";
import { scalarControl, createEditor, interactionField, interactionTextInput, type FieldControl, type CreateReferenceField } from "./interactionControls.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderInteractionSummary } from "../../../shared/ui/components/content/interactionSummary.js";
import { renderUiFields } from "../../../shared/ui/rendering/uiViewPresentation.js";
import { Tooltip } from "../../../shared/ui/components/content/contentComponents.js";
import { TraceIcon } from "../../../shared/ui/components/content/traceComponents.js";
import { legacyStepHeader } from "../../../shared/ui/components/feedback/steps.js";
import { Alert } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { Button } from "../../../shared/ui/components/input/nativeControls.js";
import { Form } from "../../../shared/ui/components/input/formComponents.js";
import { domUiAdapter } from "./domUiAdapter.js";

let fieldErrorId = 0;

function fieldIssue(answer: UiFieldAnswer, field: UiField): { message: string; missing: boolean } | undefined {
  const text = answer.type === "input" ? answer.value : "custom" in answer ? answer.custom : undefined;
  if (text && text.length > UI_LIMITS.text) {
    return { message: `Use at most ${UI_LIMITS.text} characters (${text.length} entered).`, missing: false };
  }
  const rule = uiRuleIssue(field, answer);
  if (rule) return { message: rule, missing: !text?.trim() && (answer.type === "input" || !answer.selected.length) };
  if (text && field.type === "input" && field.scalar) {
    try { scalarValue(field.scalar, text); }
    catch (error) { return { message: error instanceof Error ? error.message : "Invalid number.", missing: false }; }
  }
  if (!field.required || text?.trim() || (answer.type !== "input" && answer.selected.length)) return;
  return { message: answer.type === "input" ? "Enter a value." : "Select an option.", missing: true };
}

export class InteractionForm {
  readonly element: HTMLFormElement;
  readonly help?: HTMLElement;
  /** Managed dialogs can handle an action and keep the current controls alive. */
  onAction?: (result: UiFormResult) => void;
  onCancel?: () => void;
  onChange?: (change: UiFormChange) => void;
  onQuery?: (response: UiQueryResponse) => void;
  private queryId = 0;
  private readonly touched = new Set<string>();
  private readonly invalid = new Set<string>();
  onEvent?: (event: UiComponentResponse) => void;
  private readonly changes = new Map<string, { name: string } | { event: UiComponentResponse; version: number }>();
  private componentUpdates: UiInteractionState["componentUpdates"];
  private resetRevision = 0;
  private componentVersion(id: string): number {
    const updates = this.componentUpdates;
    return updates && Object.hasOwn(updates, id) ? updates[id]!.revision : this.resetRevision;
  }
  private readonly components = new InteractionComponents(event => {
    if (!this.onEvent || this.inactive) return false;
    this.changes.set(JSON.stringify([event.id, event.event]), { event, version: this.componentVersion(event.id) });
    this.flushChanges();
    return true;
  }, () => this.cancel());
  private readonly legacyHeader?: { count: HTMLElement; fallback: HTMLElement; revision: number };
  private cancelButton?: HTMLButtonElement;
  private readonly updates = new Map<string, UiFieldUpdate>();
  private readonly mount: (field: UiField, answer?: UiFieldAnswer) => HTMLFieldSetElement;
  private readonly actionButtons = new Map<string, HTMLButtonElement>();
  private readonly feedback: HTMLElement;
  private errors = new Map<string, string>();
  private errorRevision: number | undefined;
  private editsDuringAction: Set<string> | undefined;
  private pendingSubmit?: () => void;
  private composing?: HTMLFieldSetElement;
  private readonly lockedActions = new Set<string>();
  private sent = false;
  private inactive = false;
  private refresh = (): void => {};
  private readonly controls = new Map<string, FieldControl>();
  constructor(readonly definition: UiFormDefinition, private readonly respond: (result: UiFormResult) => void,
    draft: UiFormAnswers = {}, private readonly saveDraft: (draft: UiFormAnswers) => void = () => {},
    createReferenceField?: CreateReferenceField) {
    // A live form owns its current definition. Earlier host snapshots stay immutable.
    definition = { ...definition };
    this.definition = definition;
    const adapter = domUiAdapter(document);
    const { element } = adapter;
    const title = element("h3", {}, [definition.title]);
    const head = element("div", { class: "interaction-head" }, [
      title, ...(definition.description ? [interactionMarkdown(definition.description)] : [])
    ]);
    this.element = Form(adapter, definition.title, [head], { class: "interaction-form", novalidate: true, "data-ui-active": true, "data-ui-live": definition.motion !== "none" }) as HTMLFormElement;
    if (definition.presentation !== "dialog") syncMotion(this.element, "Form", definition.motion);
    if (definition.collapsible) {
      const toggle = Button(adapter, { class: "interaction-toggle", "data-feedback": "disclosure", "aria-expanded": "true" }, [
        element("i", { class: "codicon codicon-chevron-right", "aria-hidden": "true" }, []), definition.title
      ]);
      title.replaceChildren(toggle);
      toggle.addEventListener("click", () => {
        const collapsed = this.element.toggleAttribute("data-collapsed");
        toggle.setAttribute("aria-expanded", String(!collapsed));
      });
    }
    const legacy = legacyStepHeader(adapter, definition);
    if (legacy) {
      const count = element("span", { class: "interaction-meta", role: "status" }, [legacy.count]);
      const fallback = element("div", { class: "interaction-fallback", "data-script-view": true }, legacy.summary);
      this.legacyHeader = { count, fallback, revision: 0 };
      title.append(count);
      head.append(fallback);
    }
    if (definition.help) {
      this.help = Tooltip(adapter, TraceIcon(adapter, "info"), definition.help);
      this.help.className = "interaction-help";
      this.help.setAttribute("aria-label", "Help");
      title.append(this.help);
    }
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
    const touched = this.touched;
    const actionButtons = this.actionButtons;
    const reason = (cause: unknown): string => cause instanceof Error ? cause.message : "Check your answers.";
    const showFieldErrors = (answers: UiFormAnswers): boolean => {
      this.invalid.clear();
      for (const field of definition.fields) {
        const active = !field.hidden && !field.disabled;
        const input = this.controls.get(field.id)!.element;
        const issue = active && input instanceof HTMLInputElement && input.validity.badInput
          ? { message: "Enter a number.", missing: false }
          : active ? fieldIssue(answers[field.id]!, field) : undefined;
        const reported = active ? this.errors.get(field.id) : undefined;
        if (issue || reported) this.invalid.add(field.id);
        const message = issue && (!issue.missing || attempted || touched.has(field.id)) ? issue.message : reported ?? "";
        const feedback = fieldErrors.get(field.id)!;
        if (feedback.textContent === message) continue;
        feedback.textContent = message;
        const target = input.querySelector("[aria-haspopup], textarea, input[type=password], input[role=switch], input[type=range]") ?? input;
        if (message) {
          target.setAttribute("aria-invalid", "true");
          target.setAttribute("aria-errormessage", feedback.id);
        } else {
          target.removeAttribute("aria-invalid");
          target.removeAttribute("aria-errormessage");
        }
      }
      return this.invalid.size > 0;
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
        this.errors.delete(fieldId);
        this.editsDuringAction?.add(fieldId);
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
        for (const button of actionButtons.values()) button.toggleAttribute("disabled", true);
        return;
      }
      let normalized: UiFormAnswers;
      try { normalized = validateUiAnswers(definition, answers); }
      catch (cause) {
        for (const button of actionButtons.values()) button.toggleAttribute("disabled", true);
        error.textContent = reason(cause);
        return;
      }
      for (const action of definition.actions) {
        const button = actionButtons.get(action.id)!;
        const locked = !!this.pendingSubmit || this.lockedActions.has(action.id);
        button.toggleAttribute("disabled", locked || action.requires.some(id =>
          !Object.hasOwn(normalized, id) && definition.fields.some(field => field.id === id && !field.hidden && !field.disabled)));
        if (attempted === action.id && button.disabled && !locked) {
          // Submission owns the detailed field error for an action-specific requirement.
          try { validateUiAnswers(definition, answers, action.id); }
          catch (cause) { error.textContent = reason(cause); }
        }
      }
    };
    const submit = (action: string): void => {
      if (this.sent || this.inactive || this.pendingSubmit || this.lockedActions.has(action)) return;
      attempted = action;
      const current = this.read();
      if (showFieldErrors(current)) return;
      try {
        const result: UiFormResult = { kind: "ui", type: "form", status: "submitted", action, answers: validateUiAnswers(definition, current, action) };
        if (this.editsDuringAction || this.composing) {
          // Keep only the intent. Re-read and validate against the final host snapshot.
          this.pendingSubmit = () => submit(action);
          this.components.setBusy(true);
          refresh();
        } else if (this.onAction) this.onAction(result);
        else this.send(result);
      }
      catch (cause) { error.textContent = reason(cause); }
    };
    this.mount = (field, answer) => {
      // A boolean switch always has an answer, including when it is off.
      const toggle = field.type === "input" && field.scalar?.type === "Switch";
      const fieldset = interactionField(field.label, field.required && !toggle, field.description);
      fieldset.hidden = !!field.hidden;
      fieldset.disabled = !!field.disabled;
      fieldset.inert = !!field.disabled;
      // Native inputs and Monaco can emit several edits before the IME commits.
      fieldset.addEventListener("compositionstart", () => { this.composing = fieldset; }, true);
      fieldset.addEventListener("compositionend", () => {
        if (this.composing !== fieldset) return;
        delete this.composing;
        this.flushChanges();
      });
      const changed = (): void => {
        if (this.inactive || this.controls.get(field.id) !== control) return;
        refresh(field.id);
        if (this.onChange && !field.secret) {
          this.changes.set("field:" + field.id, { name: field.id });
          this.flushChanges();
        }
      };
      let control: FieldControl;
      if (field.type !== "input" && answer && answer.type !== "input") {
        const valid = new Set(field.options.map(item => item.value));
        answer = { ...answer, selected: answer.selected.filter(item => valid.has(item)) };
      }
      if (field.type === "input" && field.scalar && field.scalar.type !== "NumberInput") {
        control = scalarControl(field.label, field.scalar, answer?.type === "input" ? answer.value : field.default!, changed);
      } else if (field.type === "input" && field.editor && !field.secret && createEditor) {
        const node = ui.Editor({ name: field.id, label: field.label, placeholder: field.placeholder, ...field.editor });
        control = createEditor(node, answer?.type === "input" ? answer.value : field.default ?? "", changed);
      } else if (field.type === "input") {
        const initial = answer?.type === "input" ? answer.value : field.default ?? "";
        // A secret never leaves the native control, so it cannot be projected.
        const reference = field.secret || field.search || field.scalar || field.editor ? undefined : createReferenceField?.({
          value: initial, ...(field.placeholder ? { placeholder: field.placeholder } : {}),
          ariaLabel: field.label, required: field.required, multiline: Boolean(field.multiline), onChange: changed
        });
        if (reference) {
          control = { element: reference.element, read: () => ({ type: "input", value: reference.value() }), clearSecret: () => {},
            disable: () => reference.disable() };
        } else {
          const multiline = Boolean(field.multiline && !field.secret);
          const numeric = field.scalar?.type === "NumberInput" ? field.scalar : undefined;
          const input = interactionTextInput(field.label, field.secret ? "" : initial, field.placeholder ?? "", {
            ...(numeric ? { min: numeric.min?.toString() ?? false, max: numeric.max?.toString() ?? false, step: numeric.step?.toString() ?? "any" } : {}),
            readonly: field.editor?.readOnly ?? false, type: !multiline && (field.secret ? "password" : numeric ? "number" : field.search ? "search" : "text"), "aria-required": String(field.required)
          }, multiline);
          input.addEventListener("input", changed);
          control = { element: input, read: () => ({ type: "input", value: input.value }), clearSecret: () => { if (field.secret) input.value = ""; } };
        }
      } else control = field.type === "select" ? selectField(field, answer, changed) : selectionGroupField(field, answer, changed, createReferenceField);
      const feedback = Alert(adapter, "", { class: "interaction-field-error", id: `interaction-error-${++fieldErrorId}` });
      fieldErrors.set(field.id, feedback);
      this.controls.set(field.id, control);
      if (field.motion) syncMotion(fieldset, field.componentType ?? "Field", field.motion);
      fieldset.append(control.element, feedback);
      return fieldset;
    };
    const fieldsets = definition.fields.map(field => this.mount(field, uiFieldAnswer(draft, field.id)));
    registerUiNavigation();
    registerDataViews();
    list.append(...renderUiFields(adapter, definition, fieldsets, (node, element) => this.components.bind(node, element)));
    if (definition.metaId) {
      const meta = this.components.elementFor(definition.metaId);
      title.insertBefore(element("span", { class: "interaction-meta", role: "status" }, [meta]), this.help ?? null);
    }
    if (review) {
      if (total > REVIEW_FILTER_THRESHOLD) {
        const search = interactionTextInput("Filter options", "", "Filter by name, description or path", { type: "search" });
        const empty = element("p", { role: "status", hidden: true }, ["No matching options"]);
        const rows = [...list.querySelectorAll<HTMLElement>(".interaction-option")];
        search.addEventListener("input", () => {
          filterSelectionRows(rows, search.value);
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
      const cancel = Button(adapter, { class: "interaction-button interaction-cancel", "data-variant": definition.cancelButton?.variant ?? "ghost" }, [definition.cancel_label]);
      if (cancel instanceof HTMLButtonElement) {
        this.cancelButton = cancel;
        if (definition.cancelButton) syncButton(cancel, { ...definition.cancelButton, variant: definition.cancelButton.variant ?? "ghost" });
        else syncMotion(cancel, "Button", undefined, undefined, { variant: "ghost" });
      }
      cancel.addEventListener("click", () => this.cancel()); actions.append(cancel);
    }
    // Primary last so it reads as the rightmost choice, and the only submit button
    // so Enter always resolves to it rather than to whichever button comes first.
    let primary: string | undefined;
    for (const action of [...definition.actions].sort((left, right) => Number(left.primary) - Number(right.primary))) {
      const promoted = action.primary && primary === undefined;
      if (promoted) primary = action.id;
      const primaryStyle = action.variant ? action.variant === "primary" : promoted;
      const button = this.components.submits.get(action.id) ?? Button(adapter, {
        type: promoted ? "submit" : "button", class: `interaction-button${primaryStyle ? " interaction-primary" : ""}`,
        "data-variant": action.variant ?? false,
        title: action.description || false
      }, [action.label]) as HTMLButtonElement;
      syncButtonContent(button, action);
      if (action.disabled || action.loading) this.lockedActions.add(action.id);
      if (promoted) button.type = "submit";
      if (!promoted) button.addEventListener("click", () => submit(action.id));
      actionButtons.set(action.id, button);
      if (!action.inline) actions.append(button);
    }
    this.feedback = element("div", { class: "interaction-feedback", role: "status" }, []);
    head.after(this.feedback);
    this.element.append(error);
    if (actions.childElementCount) this.element.append(actions);
    this.element.addEventListener("submit", (event) => {
      event.preventDefault();
      const action = primary ?? definition.actions[0]?.id;
      if (action !== undefined) submit(action);
    });
    this.refresh = refresh;
    refresh();
  }
  /** Keep edits and component events in arrival order, coalescing each key.
   * Re-read the draft after each callback, including any option changes it made. */
  private flushChanges(): void {
    if (this.editsDuringAction || this.inactive || this.composing) return;
    for (const [key, change] of this.changes) {
      this.changes.delete(key);
      if ("event" in change) {
        const { event, version } = change;
        // Keep search edits across page updates, but never reuse stale rows or menu items.
        if (version !== this.componentVersion(event.id) &&
          (event.event !== "queryChange" || version < this.resetRevision)) continue;
        this.onEvent?.(event);
      } else {
        const { name } = change;
        const field = this.definition.fields.find(item => item.id === name);
        if (!field || field.hidden || field.disabled) continue;
        let answers: UiFormAnswers;
        try { answers = validateUiAnswers(this.definition, this.publicDraft(this.read()), undefined, true); }
        catch { continue; } // The regular validation path already shows the error.
        this.onChange?.({ kind: "ui", type: "form", status: "changed", name, answers });
      }
      if (this.editsDuringAction) return;
    }
    if (this.pendingSubmit) {
      const submit = this.pendingSubmit;
      delete this.pendingSubmit;
      submit();
      // A rejected intent has no host reply to release the local lock.
      if (!this.editsDuringAction && !this.inactive) {
        this.components.setBusy(false);
        this.refresh();
      }
    }
  }

  syncLive(state: Omit<UiInteractionState, "sessionId" | "turnId" | "requestId">, restored?: UiFormAnswers): void {
    if (this.inactive) return;
    this.syncFields(state.form, state.fieldUpdates, restored);
    this.setStatus(state.feedback ?? "");
    if (this.cancelButton && state.form.cancelButton) syncButton(this.cancelButton, state.form.cancelButton);
    this.componentUpdates = state.componentUpdates;
    this.resetRevision = state.resetRevision ?? 0;
    this.components.sync(state);
    if (this.legacyHeader && state.layoutRevision && state.layoutRevision > this.legacyHeader.revision) {
      this.legacyHeader.revision = state.layoutRevision;
      const legacy = legacyStepHeader(domUiAdapter(document), state.form);
      if (legacy) {
        const { count, fallback } = this.legacyHeader;
        if (count.textContent !== legacy.count) count.textContent = legacy.count;
        fallback.replaceChildren(...legacy.summary);
      }
    }
    this.syncActions(state.form.actions, state.busy, state.fieldErrors);
    const query = state.query;
    if (query && query.id > this.queryId && this.onQuery) {
      this.queryId = query.id;
      // Let an initially restored card join the document before requesting focus.
      queueMicrotask(() => {
        if (this.inactive) return;
        const response: UiQueryResponse = { kind: "ui", type: "form", status: "query", id: query.id };
        if (query.op === "values") response.answers = this.publicDraft(this.read());
        else if (query.op === "focus") response.valid = this.focusField(query.name!);
        else {
          for (const field of this.definition.fields) if (!query.name || field.id === query.name) this.touched.add(field.id);
          this.refresh();
          response.valid = query.name ? !this.invalid.has(query.name) : !this.invalid.size;
        }
        this.onQuery?.(response);
      });
    }
  }

  private focusField(name: string): boolean {
    const field = this.field(name);
    const control = this.controls.get(name)!;
    revealUiField(field);
    const target = control.element;
    if (control.focus) control.focus();
    else if (target.matches("input,textarea,button")) target.focus();
    else target.querySelector<HTMLElement>("textarea, input:enabled, button:enabled, [contenteditable=true]")?.focus();
    return field.contains(document.activeElement);
  }

  syncFields(form: UiFormDefinition, updates: UiInteractionState["fieldUpdates"], restored?: UiFormAnswers): void {
    if (!updates || this.inactive) return;
    const before = this.definition.fields;
    this.definition.fields = form.fields;
    for (const [index, field] of form.fields.entries()) {
      if (!Object.hasOwn(updates, field.id)) continue;
      const update = updates[field.id]!;
      const previous = this.updates.get(field.id);
      if (previous && previous.revision >= update.revision) continue;
      this.updates.set(field.id, update);
      const control = this.controls.get(field.id)!;
      const old = this.field(field.id);
      const focused = old.contains(document.activeElement);
      const explicit = update.value && update.value.revision !== previous?.value?.revision
        && !this.editsDuringAction?.has(field.id) && !uiFieldAnswer(restored, field.id);
      const answer = explicit ? update.value!.answer : control.read();
      if (explicit) this.changes.delete("field:" + field.id);
      if (update.reset && explicit) this.touched.delete(field.id);
      this.errors.delete(field.id);
      const prior = before[index]!;
      // A visibility or availability change needs no editor reconstruction.
      const sameOptions = field.type === "input" || (prior.type !== "input" && JSON.stringify(prior.options) === JSON.stringify(field.options));
      const nativeText = control.element instanceof HTMLInputElement || control.element instanceof HTMLTextAreaElement ? control.element : undefined;
      if (prior.required === field.required && sameOptions && (!explicit || nativeText || control.setText)) {
        if (explicit && answer.type === "input") control.setText?.(answer.value);
        if (answer.type === "input" && nativeText && nativeText.value !== answer.value) nativeText.value = answer.value;
        if (field.hidden || field.disabled) control.clearSecret();
        if (field.motion || prior.motion) syncMotion(old, field.componentType ?? "Field", field.motion);
        old.hidden = !!field.hidden;
        old.disabled = old.inert = !!field.disabled;
        continue;
      }
      control.clearSecret();
      control.disable?.();
      if (this.composing === old) delete this.composing;
      const replacement = this.mount(field, answer);
      old.replaceWith(replacement);
      if (focused && !field.hidden && !field.disabled) {
        replacement.querySelector<HTMLElement>("input,textarea,button")?.focus({ preventScroll: true });
      }
    }
  }

  component(id: string): HTMLElement { return this.components.elementFor(id); }

  field(name: string): HTMLFieldSetElement {
    const field = this.controls.get(name)?.element.closest("fieldset");
    if (!field) throw new Error(`Unknown form field: ${name}`);
    return field;
  }
  setStatus(text: string): void {
    if (this.feedback.textContent !== text) this.feedback.textContent = text;
  }
  setErrors(messages: Record<string, string>): void {
    // Late validation only applies to fields that still contain the submitted draft.
    this.errors = new Map(Object.entries(messages).filter(([name]) => !this.editsDuringAction?.has(name)));
    this.refresh();
    if (this.errors.size) {
      const first = this.element.querySelector<HTMLElement>(".interaction-field-error:not(:empty)");
      if (first) {
        revealUiField(first);
        first.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }
  syncActions(actions: UiFormDefinition["actions"], busy: UiInteractionState["busy"] = false, errors?: UiInteractionState["fieldErrors"]): void {
    if (this.inactive) return;
    this.components.setBusy(busy === true || !!this.pendingSubmit);
    this.definition.actions = actions;
    this.lockedActions.clear();
    for (const action of actions) {
      const button = this.actionButtons.get(action.id)!;
      syncButtonContent(button, action);
      if (busy === true || action.disabled || action.loading) this.lockedActions.add(action.id);
    }
    if (errors && errors.revision !== this.errorRevision) {
      this.errorRevision = errors.revision;
      this.setErrors(errors.messages);
    } else this.refresh();
    if (busy) this.editsDuringAction ??= new Set();
    else {
      this.editsDuringAction = undefined;
      this.flushChanges();
    }
  }
  get firstFieldControl(): HTMLElement | null {
    if (this.element.hasAttribute("data-collapsed")) return this.element.querySelector(".interaction-toggle");
    return this.element.querySelector<HTMLElement>(":is(input, textarea, select, button[aria-haspopup]):enabled:not([hidden] *)");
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
    if (this.inactive) return;
    this.inactive = true;
    this.element.removeAttribute("data-ui-live");
    this.element.removeAttribute("data-ui-active");
    this.element.dispatchEvent(new Event("ui-stop"));
    this.components.dispose();
    delete this.pendingSubmit;
    delete this.composing;
    this.changes.clear();
    for (const control of this.controls.values()) control.disable?.();
    for (const input of this.element.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,button,textarea")) input.disabled = true;
    this.suspend();
  }
  suspend(): void {
    for (const video of this.element.querySelectorAll("dext-ui-media video")) {
      if (video instanceof HTMLVideoElement) video.pause();
    }
    for (const control of this.controls.values()) control.clearSecret();
    this.refresh();
  }
}
