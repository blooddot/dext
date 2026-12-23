import { renderInteractionSummary } from "../../../shared/lib/ui/content/interactionSummary.js";
import type { AgentInputAnswers, AgentInputState } from "../../../shared/contracts/types.js";
import type { UiField, UiFormChange, UiFormAnswers, UiFormDefinition, UiFormResult, UiInteractionState } from "../../../shared/contracts/uiForm.js";
import { agentInputForm, agentFormAnswers, answeredCardTitle, interactionCardClass, presentAnswerChoice, presentAnswerField, renderInteractionHistory, type AnswerChoice } from "../presentation/uiInteractionPresentation.js";
import { uiFieldAnswer } from "../../../shared/contracts/uiForm.js";
import { renderUiFields } from "../../../shared/lib/ui/uiViewPresentation.js";
import { Button } from "../../../shared/lib/ui/input/nativeControls.js";
import { domUiAdapter } from "../../../platform/browser/domUiAdapter.js";
import { InteractionForm } from "../../../platform/browser/ui/interactionForm.js";
import type { CreateReferenceField } from "../../../platform/browser/ui/interactionControls.js";
import { InteractionDialog, interactionFullscreen } from "../../../platform/browser/ui/interactionDialog.js";
import { interactionMarkdown } from "../../../platform/browser/ui/interactionMarkdown.js";

export interface InteractionDraftStore {
  get(key: string): UiFormAnswers | undefined;
  set(key: string, draft: UiFormAnswers): void;
}
interface Card {
  id: string; status: string; form: UiFormDefinition; answers?: UiFormAnswers; action?: string | undefined;
  element: HTMLElement; control?: InteractionForm; dialog?: InteractionDialog;
  live?: UiInteractionState;
  send: (result: UiFormResult) => void;
}
/** API requests and native Agent questions share controls, with separate answer adapters. */
export class AgentInputView {
  readonly element = document.createElement("section");
  private running = false;
  private readonly cards = new Map<string, Card>();
  private history?: ReturnType<typeof renderInteractionHistory<HTMLElement>>;
  private readonly drafts = new Map<string, UiFormAnswers>();
  constructor(private readonly respond: (requestId: string, answers: AgentInputAnswers | null) => void,
    private readonly respondUi: (state: UiInteractionState, result: UiFormResult | UiFormChange) => void = () => {},
    private readonly scope = "", private readonly store?: InteractionDraftStore, private readonly createReferenceField?: CreateReferenceField) {
    this.element.className = "agent-inputs"; this.element.hidden = true;
    this.element.setAttribute("aria-label", "Questions and interactions");
  }
  /** Returns whether this state newly put an answerable card on screen. The
   * caller uses that to bring a request the reader has never seen into view;
   * a repeated state is not new, so a reader who deliberately scrolled away is
   * not dragged back on every replayed event. */
  update(state: AgentInputState): boolean {
    const form = agentInputForm(state);
    const answers: UiFormAnswers = {};
    for (const question of state.questions) {
      if (question.isSecret) continue;
      const values = state.answers?.[question.id]?.answers;
      if (!values?.length) continue;
      if (!question.options.length) { answers[question.id] = { type: "input", value: values[0]! }; continue; }
      // An Agent answer is a flat list of labels, so a value that names an option
      // is a picked option and anything else is the reply the reader typed. The
      // split is what lets the settled card mark the right row.
      const labels = question.options.map((option) => option.label);
      const typed = values.filter((value) => !labels.includes(value));
      answers[question.id] = { type: question.multiSelect ? "checkbox" : "radio",
        selected: values.filter((value) => labels.includes(value)), ...(typed.length ? { custom: typed.join(", ") } : {}) };
    }
    return this.put({ id: `agent:${state.id}`, status: state.status === "answered" ? "submitted" : state.status === "dismissed" ? "cancelled" : "waiting", form, answers,
      element: document.createElement("section"), send: (result) => this.respond(state.id, agentFormAnswers(result)) });
  }
  updateUi(state: UiInteractionState): boolean {
    const id = `ui:${state.requestId}`;
    const previous = this.cards.get(id);
    if (previous?.live?.revision !== undefined &&
      (previous.status !== "waiting" || state.revision === undefined || state.revision <= previous.live.revision)) return false;
    if (previous?.live && state.status === "waiting") {
      previous.live = state;
      previous.form = state.form;
      previous.send = result => this.respondUi(state, result);
      previous.control?.syncFields(state.form, state.fieldUpdates);
      previous.control?.setStatus(state.feedback ?? "");
      previous.control?.syncActions(state.form.actions, state.busy, state.fieldErrors);
      return false;
    }
    if (state.revision !== undefined && state.status !== "waiting") {
      const key = `${this.scope}:${id}`;
      this.drafts.delete(key);
      this.store?.set(key, {});
    }
    return this.put({ id, ...(state.revision === undefined ? {} : { live: state }), status: state.status, form: state.form, action: state.action, ...(state.answers ? { answers: state.answers } : {}),
      element: document.createElement("section"), send: (result) => this.respondUi(state, result) });
  }
  private put(card: Card): boolean {
    const previous = this.cards.get(card.id);
    // Replayed or delayed waiting events cannot revive a terminal request.
    if (previous && previous.status !== "waiting") return false;
    if (previous?.status === card.status) { previous.dialog?.open(); return false; }
    previous?.dialog?.close(); previous?.control?.disable();
    previous?.element.remove();
    this.cards.set(card.id, card); this.element.hidden = false; this.render(card);
    return card.status === "waiting";
  }
  setRunning(running: boolean): void {
    if (this.running === running) { if (running) this.resume(); return; }
    this.running = running;
    for (const card of this.cards.values()) if (card.status === "waiting") this.render(card);
  }
  suspend(): void { for (const card of this.cards.values()) { card.control?.suspend(); card.dialog?.close(); } }
  focusRequest(kind: "agent" | "ui", requestId: string): boolean {
    const card = this.cards.get(`${kind}:${requestId}`);
    if (!this.running || card?.status !== "waiting" || !card.control) return false;
    card.element.scrollIntoView({ block: "center" });
    card.dialog?.open();
    const target = card.control.firstFieldControl ?? card.dialog?.element ?? card.control.element.querySelector<HTMLButtonElement>("button:enabled");
    target?.focus({ preventScroll: true });
    return true;
  }
  resume(): void { if (this.running) for (const card of this.cards.values()) card.dialog?.open(); }
  private render(card: Card): void {
    card.dialog?.close(); card.control?.disable();
    delete card.dialog; delete card.control;
    card.element.replaceChildren(); card.element.className = interactionCardClass(card.form);
    const adapter = domUiAdapter(card.element.ownerDocument);
    const key = `${this.scope}:${card.id}`;
    if (this.running && card.status === "waiting") {
      this.element.append(card.element);
      if (this.history) this.updateHistoryCount();
      const save = (draft: UiFormAnswers): void => { this.drafts.set(key, draft); this.store?.set(key, draft); };
      const draft = this.drafts.get(key) ?? this.store?.get(key) ?? {};
      const form = new InteractionForm(card.form, (result) => {
        card.send(result);
        if (card.live) return; // Only the host settles an in-flight action or cancellation.
        const answers = { ...result.answers };
        for (const field of card.form.fields) if (field.secret) delete answers[field.id];
        this.put({ ...card, status: result.status, answers, action: result.action, element: document.createElement("section") });
      }, draft, save, this.createReferenceField);
      if (card.live) {
        form.onAction = result => {
          // Lock immediately, even before the host acknowledges this revision.
          form.syncActions(card.form.actions, true);
          card.send(result);
        };
        if (card.live.watchChanges) form.onChange = change => {
          form.syncActions(card.form.actions, true);
          this.respondUi(card.live!, change);
        };
        form.syncFields(card.form, card.live.fieldUpdates, draft);
        form.setStatus(card.live.feedback ?? "");
        form.syncActions(card.form.actions, card.live.busy, card.live.fieldErrors);
      }
      card.control = form;
      if (card.form.presentation === "dialog") {
        const dialog = new InteractionDialog(form); card.dialog = dialog;
        const reopen = Button(adapter, {}, [card.form.title]);
        reopen.addEventListener("click", () => dialog.open());
        card.element.append(reopen, dialog.element); queueMicrotask(() => dialog.open());
      } else {
        const close = Button(adapter, { class: "interaction-close", "aria-label": "Close interaction" }, ["×"]);
        close.addEventListener("click", () => form.cancel());
        const fullscreen = interactionFullscreen(card.element);
        card.element.append(fullscreen, close, form.element);
        card.element.onkeydown = (event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          // Escape leaves fullscreen first so a maximized form is not cancelled by habit.
          if (card.element.classList.contains("interaction-fullscreen")) { fullscreen.click(); return; }
          form.cancel();
        };
      }
      return;
    }
    card.element.onkeydown = null;
    const action = card.form.actions.find((action) => action.id === card.action);
    const title = answeredCardTitle(card.form.title, card.status === "submitted", action?.label);
    const fields = renderUiFields(adapter, card.form, card.form.fields.map(field => field.hidden ? adapter.element("span", { hidden: true }, []) : this.field(card, field)));
    if (card.form.description) fields.unshift(interactionMarkdown(card.form.description));
    card.element.append(renderInteractionSummary(adapter, title, fields));
    // Keep the same disclosures open as more replies arrive. Parallel requests
    // can finish out of order, so insert each reply in its original position.
    this.history ??= renderInteractionHistory(adapter, []);
    const { body } = this.history;
    const cards = [...this.cards.values()];
    const next = cards.slice(cards.indexOf(card) + 1).find(item => item.element.parentElement === body);
    body.insertBefore(card.element, next?.element ?? null);
    this.updateHistoryCount();
    if (card.status !== "waiting") { this.drafts.delete(key); this.store?.set(key, {}); }
  }
  private updateHistoryCount(): void {
    if (!this.history) return;
    const { disclosure, body, count } = this.history;
    count.textContent = String(body.childElementCount);
    if (!body.childElementCount) disclosure.remove();
    else if (!disclosure.parentElement) this.element.prepend(disclosure);
  }
  /** A settled card keeps every choice the question offered and marks the picked
   * ones, so the answer still reads against its alternatives once the form is
   * gone. Fields without options keep their answer as plain text. */
  private field(card: Card, field: UiField): HTMLElement {
    const fieldBody = document.createElement("div"); fieldBody.className = "agent-input-field";
    const presented = presentAnswerField(field, uiFieldAnswer(card.answers, field.id));
    const label = document.createElement("strong"); label.textContent = presented.label; fieldBody.append(label);
    if (!presented.choices.length) {
      const value = document.createElement("p"); value.className = "agent-input-answer"; value.textContent = presented.answer;
      fieldBody.append(value);
      return fieldBody;
    }
    const list = document.createElement("ul"); list.className = "agent-input-choices";
    for (const choice of presented.choices) list.append(this.choice(choice));
    fieldBody.append(list);
    return fieldBody;
  }
  private choice(choice: AnswerChoice): HTMLElement {
    const presented = presentAnswerChoice(choice);
    const item = document.createElement("li");
    item.className = `agent-input-choice${choice.selected ? " selected" : ""}${choice.custom ? " custom" : ""}`;
    const mark = document.createElement("i");
    mark.className = `codicon codicon-${presented.icon}`; mark.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    if (presented.source) {
      const source = document.createElement("small"); source.className = "agent-input-choice-source"; source.textContent = presented.source;
      text.append(source);
    }
    text.append(presented.label);
    if (presented.description) {
      const description = document.createElement("small"); description.textContent = presented.description;
      text.append(description);
    }
    item.append(mark, text);
    return item;
  }
}
