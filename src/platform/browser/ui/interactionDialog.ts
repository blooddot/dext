import { syncMotion } from "./motionEngine.js";
import type { InteractionForm } from "./interactionForm.js";
import { Button, IconButton } from "../../../shared/ui/components/input/nativeControls.js";
import { TraceIcon } from "../../../shared/ui/components/content/traceComponents.js";
import { Dialog } from "../../../shared/ui/components/overlay/dialog.js";
import { domUiAdapter } from "./domUiAdapter.js";

/** Keep these controls together outside the scrolling form in both surfaces. */
export function mountInteractionControls(target: HTMLElement, form: InteractionForm) {
  const adapter = domUiAdapter(target.ownerDocument);
  const fullscreen = Button(adapter, { class: "interaction-close interaction-fullscreen-toggle", "data-feedback": "compact" });
  const render = (full: boolean): void => {
    const label = full ? "Restore interaction size" : "Fullscreen interaction";
    fullscreen.replaceChildren(TraceIcon(adapter, full ? "chrome-restore" : "chrome-maximize"));
    fullscreen.setAttribute("aria-label", label);
    fullscreen.title = label;
  };
  fullscreen.addEventListener("click", () => render(target.classList.toggle("interaction-fullscreen")));
  render(false);
  const close = IconButton(adapter, "close", "Close interaction", { class: "interaction-close" });
  close.addEventListener("click", () => form.cancel());
  target.append(adapter.element("div", { class: "interaction-window-actions" }, [
    ...(form.help ? [form.help] : []), fullscreen, close
  ]), form.element);
  return { fullscreen, close };
}

/** Each request owns its dialog and callback; local confirmations cannot overwrite it. */
export class InteractionDialog {
  readonly element: HTMLDialogElement;
  private readonly closeButton: HTMLElement;
  private previousFocus: HTMLElement | undefined;
  constructor(private readonly form: InteractionForm) {
    const adapter = domUiAdapter(form.element.ownerDocument);
    this.element = Dialog(adapter, { label: form.definition.title }, [], { class: "interaction-dialog" }) as HTMLDialogElement;
    const { fullscreen, close } = mountInteractionControls(this.element, form);
    this.closeButton = close;
    // Escape leaves fullscreen first so a maximized form is not cancelled by habit.
    const dismiss = () => {
      if (this.element.classList.contains("interaction-fullscreen")) { fullscreen.click(); return; }
      form.cancel();
    };
    // On consecutive modal dialogs Chromium may dispatch a non-cancelable
    // cancel event. Managed requests must be able to stop work and stay open.
    this.element.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
          this.element.querySelector(":popover-open:not(dext-ui-toast)")) return;
      event.preventDefault();
      if (!event.repeat) dismiss();
    });
    this.element.addEventListener("cancel", event => {
      event.preventDefault();
      dismiss();
    });
  }
  setCloseLabel(label: string): void {
    this.closeButton.setAttribute("aria-label", label);
    this.closeButton.title = label;
  }
  open(): void {
    if (this.element.open || !this.element.isConnected) return;
    const active = this.element.ownerDocument.activeElement;
    this.previousFocus = active instanceof HTMLElement ? active : undefined;
    syncMotion(this.element, "Dialog", this.form.definition.motion);
    this.element.toggleAttribute("data-dialog-motion", this.form.definition.motion !== "none");
    this.element.showModal();
    // Notices and confirmations start on the dialog, away from window and submit buttons.
    (this.form.firstFieldControl ?? this.element).focus({ preventScroll: true });
  }
  /** Keep only the closing surface mounted while the host replaces its card. */
  dispose(): void {
    const element = this.element;
    const body: HTMLElement & { moveBefore?(child: Node, before: Node | null): void } = element.ownerDocument.body;
    if (element.open && element.isConnected && element.parentElement !== body && element.hasAttribute("data-dialog-motion")) {
      body.moveBefore?.(element, null);
    }
    this.close();
    element.inert = true;
    const exit = element.getAnimations();
    if (!exit.length) element.remove();
    else void Promise.allSettled(exit.map(animation => animation.finished)).then(() => element.remove());
  }
  close(): void {
    if (!this.element.open) return;
    this.element.close();
    if (this.previousFocus?.isConnected) this.previousFocus.focus();
  }
}
