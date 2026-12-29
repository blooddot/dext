import type { AgentInputAnswers, AgentInputState } from "../../../shared/contracts/types.js";
import type { UiQueryResponse, UiComponentResponse, UiFormChange, UiFormAnswers, UiFormResult, UiInteractionState } from "../../../shared/ui/contracts/uiForm.js";
import {
  agentFormAnswers, agentInputCard, interactionCardClass, renderInteractionAnswer, renderInteractionHistory, type InteractionCard
} from "../presentation/uiInteractionPresentation.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { captureBrowsing } from "../../../platform/browser/ui/dataComponents.js";
import { InteractionForm } from "../../../platform/browser/ui/interactionForm.js";
import type { CreateReferenceField } from "../../../platform/browser/ui/interactionControls.js";
import { InteractionDialog, mountInteractionControls } from "../../../platform/browser/ui/interactionDialog.js";
import { interactionMarkdown } from "../../../platform/browser/ui/interactionMarkdown.js";

export interface InteractionDraftStore {
  collapsed?: Set<string>;
  get(key: string): UiFormAnswers | undefined;
  set(key: string, draft: UiFormAnswers): void;
}
interface Card extends InteractionCard {
  id: string;
  element: HTMLElement; control?: InteractionForm; dialog?: InteractionDialog;
  live?: UiInteractionState;
  send: (result: UiFormResult) => void;
}
/** API requests and native Agent questions share controls, with separate answer adapters. */
export class AgentInputView {
  private readonly adapter = domUiAdapter(document);
  readonly element = this.adapter.element("section", {
    class: "agent-inputs", hidden: true, "aria-label": "Questions and interactions"
  }, []);
  private running = false;
  private readonly cards = new Map<string, Card>();
  private history?: ReturnType<typeof renderInteractionHistory<HTMLElement>>;
  private readonly drafts = new Map<string, UiFormAnswers>();
  constructor(private readonly respond: (requestId: string, answers: AgentInputAnswers | null) => void,
    private readonly respondUi: (state: UiInteractionState, result: UiFormResult | UiFormChange | UiComponentResponse | UiQueryResponse) => void = () => {},
    private readonly scope = "", private readonly store?: InteractionDraftStore, private readonly createReferenceField?: CreateReferenceField) {}
  /** Returns whether this state newly put an answerable card on screen. The
   * caller uses that to bring a request the reader has never seen into view;
   * a repeated state is not new, so a reader who deliberately scrolled away is
   * not dragged back on every replayed event. */
  update(state: AgentInputState): boolean {
    return this.put({ id: `agent:${state.id}`, ...agentInputCard(state),
      element: this.adapter.element("section", {}, []), send: (result) => this.respond(state.id, agentFormAnswers(result)) });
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
      previous.control?.syncLive(state);
      return false;
    }
    if (state.revision !== undefined && state.status !== "waiting") {
      const key = `${this.scope}:${id}`;
      this.drafts.delete(key);
      this.store?.set(key, {});
    }
    return this.put({ id, ...(state.revision === undefined ? {} : { live: state }), status: state.status, form: state.form, action: state.action, ...(state.answers ? { answers: state.answers } : {}),
      element: this.adapter.element("section", {}, []), send: (result) => this.respondUi(state, result) });
  }
  private put(card: Card): boolean {
    const previous = this.cards.get(card.id);
    // Replayed or delayed waiting events cannot revive a terminal request.
    if (previous && previous.status !== "waiting") return false;
    if (previous?.status === card.status) { previous.dialog?.open(); return false; }
    const restore = previous && captureBrowsing(previous.element);
    previous?.dialog?.dispose(); previous?.control?.disable();
    previous?.element.remove();
    this.cards.set(card.id, card); this.element.hidden = false; this.render(card, restore);
    return card.status === "waiting";
  }
  setRunning(running: boolean): void {
    if (this.running === running) { if (running) this.resume(); return; }
    this.running = running;
    for (const card of this.cards.values()) if (card.status === "waiting") this.render(card);
  }
  get hasControls(): boolean {
    for (const card of this.cards.values()) if (card.control) return true;
    return false;
  }

  /** Discard only this rendering. A running request and its public draft survive in the host and sidebar. */
  dispose(): void {
    for (const card of this.cards.values()) {
      card.dialog?.close();
      card.control?.disable();
      card.element.onkeydown = null;
    }
    this.cards.clear();
    this.drafts.clear();
    delete this.history;
    this.element.replaceChildren();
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
  private render(card: Card, restore = captureBrowsing(card.element)): void {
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
        this.put({ ...card, status: result.status, answers, action: result.action, element: this.adapter.element("section", {}, []) });
      }, draft, save, this.createReferenceField);
      if (card.live) {
        form.onQuery = response => this.respondUi(card.live!, response);
        form.onAction = result => {
          // Lock immediately, even before the host acknowledges this revision.
          form.syncActions(card.form.actions, true);
          card.send(result);
        };
        if (card.live.watchChanges) form.onChange = change => {
          form.syncActions(card.form.actions, "change");
          this.respondUi(card.live!, change);
        };
        if (card.live.watchEvents) form.onEvent = event => {
          form.syncActions(card.form.actions, true);
          this.respondUi(card.live!, event);
        };
        form.syncLive(card.live, draft);
      }
      const toggle = form.element.querySelector<HTMLButtonElement>(".interaction-toggle");
      const collapsed = this.store?.collapsed;
      if (toggle && collapsed) {
        if (collapsed.has(key)) toggle.click();
        toggle.addEventListener("click", () => {
          if (form.element.hasAttribute("data-collapsed")) collapsed.add(key);
          else collapsed.delete(key);
        });
      }
      card.control = form;
      if (card.form.presentation === "dialog") {
        const dialog = new InteractionDialog(form); card.dialog = dialog;
        const reopen = renderUiButton(adapter, ui.Button({ action: "open", label: card.form.title }));
        reopen.addEventListener("click", () => dialog.open());
        card.element.append(reopen, dialog.element); queueMicrotask(() => dialog.open());
      } else {
        const { fullscreen } = mountInteractionControls(card.element, form);
        card.element.onkeydown = (event) => {
          if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || card.element.querySelector(":popover-open:not(dext-ui-toast)")) return;
          event.preventDefault();
          // Escape leaves fullscreen first so a maximized form is not cancelled by habit.
          if (card.element.classList.contains("interaction-fullscreen")) { fullscreen.click(); return; }
          form.cancel();
        };
      }
      return;
    }
    card.element.onkeydown = null;
    const answer = renderInteractionAnswer(adapter, card, interactionMarkdown);
    restore(answer);
    card.element.append(answer);
    // Keep the same disclosures open as more replies arrive. Parallel requests
    // can finish out of order, so insert each reply in its original position.
    this.history ??= renderInteractionHistory(adapter, []);
    const { body } = this.history;
    const cards = [...this.cards.values()];
    const next = cards.slice(cards.indexOf(card) + 1).find(item => item.element.parentElement === body);
    body.insertBefore(card.element, next?.element ?? null);
    this.updateHistoryCount();
    if (card.status !== "waiting") { this.store?.collapsed?.delete(key); this.drafts.delete(key); this.store?.set(key, {}); }
  }
  private updateHistoryCount(): void {
    if (!this.history) return;
    const { disclosure, body, count } = this.history;
    count.textContent = String(body.childElementCount);
    if (!body.childElementCount) disclosure.remove();
    else if (!disclosure.parentElement) this.element.prepend(disclosure);
  }
}
