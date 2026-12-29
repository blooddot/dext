/** Count only time the user can read the message. */
export class ToastTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private start = 0;

  constructor(private remaining: number, private readonly dismiss: () => void) {}

  pause(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.remaining = Math.max(0, this.remaining - (performance.now() - this.start));
  }

  resume(): void {
    if (this.timer !== undefined) return;
    this.start = performance.now();
    this.timer = setTimeout(this.dismiss, this.remaining);
  }
}

const MAX_VISIBLE = 3;

export function registerToasts(): void {
  // Independent queues keep each modal's notifications in its own focus scope.
  const queues = new WeakMap<Element, Set<Toast>>();
  function layout(queue: Set<Toast>): void {
    let top = 12;
    let count = 0;
    for (const toast of queue) {
      if (!toast.isConnected || count >= MAX_VISIBLE) break;
      toast.style.top = top + "px";
      if (!toast.matches(":popover-open")) toast.showPopover();
      toast.syncTimer();
      top += toast.offsetHeight + 8;
      count++;
    }
  }

  class Toast extends HTMLElement {
    private events?: AbortController;
    private timer?: ToastTimer;
    private queue?: Set<Toast>;
    private observer?: ResizeObserver;

    connectedCallback(): void {
      if (this.hidden) return;
      const close = this.querySelector("button");
      if (close) close.onclick = () => this.dismiss();
      const form = this.closest(".interaction-form[data-ui-active]");
      const output = this.closest(".output-turn:has(> summary > .turn-running:not([hidden])) [data-script-view]:not([data-ui-body])");
      if (!form && !output) return;
      const floating = this.hasAttribute("data-floating");
      const duration = Number(this.dataset.duration ?? (floating ? 5000 : 0));
      if (!floating && !duration) return;
      this.events = new AbortController();
      const { signal } = this.events;
      const dialog = this.closest("dialog");
      form?.addEventListener("ui-stop", () => this.dismiss(), { signal });
      if (duration) {
        this.timer = new ToastTimer(duration, () => this.dismiss());
        for (const type of ["pointerenter", "pointerleave", "focusin", "focusout"]) {
          this.addEventListener(type, () => this.syncTimer(), { signal });
        }
        for (const type of ["blur", "focus"]) window.addEventListener(type, () => this.syncTimer(), { signal });
        document.addEventListener("visibilitychange", () => this.syncTimer(), { signal });
      }
      if (floating) this.popover = "manual";
      const refresh = () => {
        if (signal.aborted) return;
        if (dialog && !dialog.open) {
          this.dequeue();
          this.timer?.pause();
          return;
        }
        if (!floating) return this.syncTimer();
        const scope = dialog ?? document.body;
        const queue = queues.get(scope) ?? new Set<Toast>();
        queues.set(scope, queue);
        this.queue = queue;
        queue.add(this);
        layout(queue);
      };
      dialog?.addEventListener("toggle", refresh, { signal });
      this.observer = new ResizeObserver(refresh);
      this.observer.observe(this);
      refresh();
    }

    syncTimer(): void {
      if (!this.timer) return;
      if (document.hidden || !document.hasFocus() || this.matches(":hover, :focus-within") || !this.checkVisibility()) {
        this.timer.pause();
      } else this.timer.resume();
    }

    private dequeue(): void {
      if (this.matches(":popover-open")) this.hidePopover();
      if (this.queue?.delete(this)) layout(this.queue);
      delete this.queue;
    }

    private dismiss(): void {
      this.hidden = true;
      this.disconnectedCallback();
    }

    disconnectedCallback(): void {
      this.events?.abort();
      this.observer?.disconnect();
      this.timer?.pause();
      delete this.timer;
      this.dequeue();
    }
  }
  customElements.define("dext-ui-toast", Toast);
}
