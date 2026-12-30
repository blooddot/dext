import { cssDurationMs, duration, loadMotion, playMotion, stopMotion, watchMotion } from "./motionEngine.js";
import { registerStyleMotion } from "./styleMotion.js";
export { rollValue, measureRows } from "./dataMotion.js";
export { prepareMotion } from "./motionEngine.js";

export function registerMotion(): void {
  registerStyleMotion();
  customElements.define("dext-ui-motion", class extends HTMLElement {
    private frame = 0;
    private stop?: () => void;
    private played = false;

    connectedCallback(): void {
      if (this.played) return;
      this.frame = requestAnimationFrame(() => { void this.play(); });
    }

    disconnectedCallback(): void {
      cancelAnimationFrame(this.frame);
      this.stop?.();
    }

    private async play(): Promise<void> {
      this.played = true;
      const ms = duration(this, "dext-group");
      if (!ms || !this.checkVisibility() || this.matches(":focus-within") || this.children.length > 80) return;
      const targets = [...this.children].filter((item): item is HTMLElement => item instanceof HTMLElement &&
        item.checkVisibility() && !item.matches("[popover], [data-motion=none], [data-card][data-enter]"));
      if (!targets.length) return;
      // Never leave content hidden if the optional bundle fails or is slow.
      for (const target of targets) target.dataset.entering = "";
      if (!window.dextMotion) {
        const timeout = window.setTimeout(() => this.stop?.(), ms);
        this.stop = () => {
          clearTimeout(timeout);
          for (const target of targets) delete target.dataset.entering;
          delete this.stop;
        };
        await loadMotion();
        clearTimeout(timeout);
        if (!this.stop || !window.dextMotion || !duration(this, "dext-group") || this.matches(":focus-within")) {
          this.stop?.();
          return;
        }
      }
      const { createTimeline, stagger } = window.dextMotion;
      const { order, from, enter } = this.dataset;
      // Keep long sequences brief. The first item appears without a delay.
      const step = order === "parallel" ? 0 : order === "sequence" ? ms : 45;
      const spacing = Math.min(step, 360 / Math.max(1, targets.length - 1));
      const origin = from === "last" || from === "center" ? from : "first";
      const timeline = createTimeline({ autoplay: false, onComplete: () => queueMicrotask(stop) });
      const stop = () => {
        if (this.stop !== stop) return;
        delete this.stop;
        unwatch();
        this.removeEventListener("focusin", stop);
        timeline.revert();
        for (const target of targets) delete target.dataset.entering;
      };
      this.stop = stop;
      const unwatch = watchMotion(this, "dext-group", stop);
      this.addEventListener("focusin", stop);
      timeline.add(targets, {
        opacity: [0, 1],
        ...(enter === "fadeUp" && { y: [8, 0] }),
        ...(enter === "scaleIn" && { scale: [0.96, 1] }),
        duration: ms, ease: "out(3)"
      }, stagger(spacing, { from: origin }));
      timeline.play();
    }
  });
}

/** Only the labelled grip starts a drag. Native close and Escape remain available. */
export function dragDrawer(panel: HTMLElement, grip: HTMLElement): (() => void) | undefined {
  if (!duration(panel)) return;
  let active = true;
  let draggable: { revert(): void } | undefined;
  const stop = () => {
    if (!active) return;
    active = false;
    unwatch();
    draggable?.revert();
  };
  const unwatch = watchMotion(panel, "dext-drag", stop);
  void loadMotion().then(() => {
    if (!active || !window.dextMotion || !panel.matches(":popover-open")) return;
    draggable = window.dextMotion.createDraggable(panel, {
      trigger: grip, y: false, x: { snap: [0] }, container: () => [0, panel.offsetWidth, 0, 0],
      containerFriction: 1, velocityMultiplier: 0, releaseEase: "out(3)",
      onRelease: drag => {
        if (drag.x > panel.offsetWidth / 3 && panel.matches(":popover-open")) panel.hidePopover();
      }
    });
  });
  return stop;
}

// Layout.revert restores inline transitions on the next frame. Until then a new
// layout would record those temporary styles as the new baseline.
const restoring = new WeakSet<HTMLElement>();

/** Pair cards only inside the outgoing and incoming panels, never across requests. */
export function switchPanel(root: HTMLElement, before: HTMLElement | undefined, after: HTMLElement, select: () => void) {
  const ms = duration(root, "dext-tab");
  if (!ms || !before || before === after || root.dataset.motion === "none") {
    select();
    return;
  }
  if (root.dataset.motion === "shared" && window.dextMotion && !restoring.has(root)) {
    const cards = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>("[data-shared]")]
      .filter(card => card.closest("dext-ui-tabs") === root);
    const outgoing = cards(before);
    const incoming = cards(after);
    const pairs: HTMLElement[] = [];
    for (const card of outgoing) {
      const matches = (other: HTMLElement) => other.dataset.shared === card.dataset.shared;
      const targets = incoming.filter(matches);
      if (targets.length !== 1 || outgoing.filter(matches).length !== 1) continue;
      card.dataset.layoutId = targets[0]!.dataset.layoutId = "card-" + card.dataset.shared;
      pairs.push(card, targets[0]!);
    }
    if (pairs.length) {
      const layout = window.dextMotion.createLayout(root, { children: pairs, duration: ms, ease: "out(3)" });
      const stop = () => {
        if (!active) return;
        active = false;
        unwatch();
        restoring.add(root);
        layout.revert();
        requestAnimationFrame(() => restoring.delete(root));
      };
      let active = true;
      const unwatch = watchMotion(root, "dext-layout", stop);
      layout.update(select, { onComplete: () => queueMicrotask(stop) });
      return stop;
    }
  }
  select();
  // Enter from the tab strip so the moving panel never extends the scrollable bottom.
  return playMotion(after, "dext-tab", [{ opacity: 0, translate: "0 -4px" }, { opacity: 1, translate: "none" }], ms);
}

export function fadePage(page: HTMLElement): (() => void) | undefined {
  return playMotion(page, "dext-page", [{ opacity: .55 }, { opacity: 1 }], duration(page, "dext-page"));
}

/** A pseudo-element keeps the button's label, icon and focus ring intact. */
export function ripple(event: MouseEvent): void {
  const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>('button[data-motion="ripple"]:enabled');
  if (!button || !duration(button)) return;
  const rect = button.getBoundingClientRect();
  const x = event.detail ? event.clientX - rect.left : rect.width / 2;
  const y = event.detail ? event.clientY - rect.top : rect.height / 2;
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  playMotion(button, "dext-ripple", [{ clipPath: `circle(0 at ${x}px ${y}px)`, opacity: .3 },
    { clipPath: `circle(${radius}px at ${x}px ${y}px)`, opacity: 0 }], duration(button) * 1.5, { pseudo: "::after" });
}

export function highlightUpdate(card: HTMLElement): void {
  if (!card.checkVisibility()) return;
  stopMotion(card, "dext-card-highlight");
  const style = getComputedStyle(card);
  const duration = cssDurationMs(style.getPropertyValue("--card-highlight"));
  if (!duration) return;
  playMotion(card, "dext-card-highlight", [{ backgroundColor: style.getPropertyValue("--dext-ui-selection") },
    { backgroundColor: style.backgroundColor }], duration);
}

export function advanceProgress(track: HTMLElement, from: number, to: number, animate: boolean): void {
  const id = "dext-progress-advance";
  if (!animate) { stopMotion(track, id); return; }
  const start = track.getAnimations({ subtree: true }).some(effect => effect.id === id)
    ? getComputedStyle(track, "::after").transform : `scaleX(${from})`;
  playMotion(track, id, [{ transform: start }, { transform: `scaleX(${to})` }], duration(track), { pseudo: "::after" });
}
