import type * as Anime from "animejs";

declare global {
  interface Window {
    dextMotion?: Pick<typeof Anime, "createDraggable" | "createLayout" | "createTimeline" | "stagger">;
  }
}

// Resolve only against the trusted Webview entry. Neither URLs nor scripts
// come from the view definition. History and native effects need no library.
const entry = typeof document === "undefined" ? null : document.currentScript as HTMLScriptElement | null;
let loading: Promise<void> | undefined;

function loadMotion(): Promise<void> {
  if (!entry?.src || window.dextMotion) return Promise.resolve();
  return loading ??= new Promise<void>(resolve => {
    const script = document.createElement("script");
    script.src = new URL("motion.js", entry.src).href;
    script.nonce = entry.nonce ?? "";
    script.onload = script.onerror = () => resolve();
    document.head.append(script);
  }).finally(() => { loading = undefined; });
}

export function prepareMotion(element: HTMLElement): void {
  if (duration(element)) void loadMotion();
}

// CSS owns the gate for live views, collapsed forms, reduced motion and forced colors.
function duration(element: HTMLElement): number {
  return parseFloat(getComputedStyle(element).getPropertyValue("--dext-live-duration")) || 0;
}

/** Stop library effects as soon as the owning view becomes static. */
function watchMotion(element: HTMLElement, stop: () => void): () => void {
  const changes = new AbortController();
  const { signal } = changes;
  const check = () => { if (!duration(element)) stop(); };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  const form = element.closest(".interaction-form");
  const running = element.closest(".output-turn")?.querySelector(":scope > summary .turn-running");
  if (form) observer.observe(form, { attributes: true, attributeFilter: ["data-collapsed", "data-ui-live"] });
  if (running) observer.observe(running, { attributes: true, attributeFilter: ["hidden"] });
  form?.addEventListener("ui-stop", stop, { signal });
  matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)").addEventListener("change", check, { signal });
  return () => { changes.abort(); observer.disconnect(); };
}

export function registerMotion(): void {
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
      const ms = duration(this);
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
        if (!this.stop || !window.dextMotion || !duration(this) || this.matches(":focus-within")) {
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
      const unwatch = watchMotion(this, stop);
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
  const unwatch = watchMotion(panel, stop);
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
  const ms = duration(root);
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
      const unwatch = watchMotion(root, stop);
      layout.update(select, { onComplete: () => queueMicrotask(stop) });
      return stop;
    }
  }
  select();
  // Enter from the tab strip so the moving panel never extends the scrollable bottom.
  const fade = after.animate([{ opacity: 0, translate: "0 -4px" }, {}], { id: "dext-tab", duration: ms, easing: "ease-out" });
  return watchAnimation(after, fade);
}

/** Fade the new content after a page change. Leave navigation and focus at full opacity. */
export function fadePage(page: HTMLElement): (() => void) | undefined {
  const ms = duration(page);
  if (!ms) return;
  return watchAnimation(page, page.animate([{ opacity: .55 }, { opacity: 1 }], {
    id: "dext-page", duration: ms, easing: "ease-out"
  }));
}

function watchAnimation(element: HTMLElement, animation: Animation) {
  const stop = () => animation.cancel();
  const unwatch = watchMotion(element, stop);
  void animation.finished.then(unwatch, unwatch);
  return stop;
}

/** A pseudo-element keeps the button's label, icon and focus ring intact. */
export function ripple(event: MouseEvent): void {
  const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>('button[data-motion="ripple"]:enabled');
  if (!button || !duration(button)) return;
  const rect = button.getBoundingClientRect();
  const x = event.detail ? event.clientX - rect.left : rect.width / 2;
  const y = event.detail ? event.clientY - rect.top : rect.height / 2;
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  for (const animation of button.getAnimations()) if (animation.id === "dext-ripple") animation.cancel();
  watchAnimation(button, button.animate([{ clipPath: `circle(0 at ${x}px ${y}px)`, opacity: 0.3 },
    { clipPath: `circle(${radius}px at ${x}px ${y}px)`, opacity: 0 }],
  { id: "dext-ripple", pseudoElement: "::after", duration: duration(button) * 1.5, easing: "ease-out" }));
}
