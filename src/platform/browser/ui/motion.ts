import { entryDelays, presetFrames } from "./motionPresets.js";
import { animeEase, configOf, motionEase, cssDurationMs, duration, loadMotion, playMotion, stopMotion, watchMotion } from "./motionEngine.js";
import { registerStyleMotion } from "./styleMotion.js";
export { rollValue, measureRows } from "./dataMotion.js";
export { prepareMotion } from "./motionEngine.js";

export function registerMotion(): void {
  if (customElements.get("dext-ui-motion")) return;
  registerStyleMotion();
  registerRipple();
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
      const config = configOf(this);
      const ids = JSON.parse(this.dataset.motionIds ?? "[]") as (string | null)[];
      const children = [...this.children];
      const targets = children.filter((item, index): item is HTMLElement => item instanceof HTMLElement &&
        item.checkVisibility() && !item.matches("[popover], [data-motion=none], [data-enter]:not(dext-ui-motion)") &&
        (!config.timeline || config.timeline.some(segment => segment.id === ids[index])));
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
      const { order = "stagger", from = "first" } = this.dataset;
      const delays = entryDelays(targets.map((el, i) => order === "grid" ? el.getBoundingClientRect() : { left: i, top: 0 }),
        order, from, config.enter?.durationMs ?? ms, config.staggerMs);
      const animations: Animation[] = [];
      const timeline = window.dextMotion.createTimeline({ autoplay: false, onComplete: () => queueMicrotask(stop) });
      const stop = () => {
        if (this.stop !== stop) return;
        delete this.stop;
        unwatch();
        this.removeEventListener("focusin", stop);
        timeline.cancel();
        for (const item of animations) item.cancel();
        for (const target of targets) delete target.dataset.entering;
      };
      this.stop = stop;
      const unwatch = watchMotion(this, "dext-group", stop);
      this.addEventListener("focusin", stop);
      targets.forEach((target, i) => {
        const segment = config.timeline?.find(item => item.id === ids[children.indexOf(target)]);
        const spec = segment?.enter ?? config.enter;
        if (!spec || spec.durationMs === 0) { delete target.dataset.entering; return; }
        if (spec.frames && spec.frames[0]?.opacity === undefined) delete target.dataset.entering;
        const time = spec.durationMs ?? (segment ? 240 : ms);
        const start = (segment?.atMs ?? delays[i]!) + (spec.delayMs ?? 0);
        const animation = new Animation(new KeyframeEffect(target, presetFrames(spec), {
          duration: time, iterations: (spec.repeat ?? 0) + 1, fill: "both", easing: motionEase(spec)
        }), document.timeline);
        animation.id = "dext-group";
        animations.push(animation);
        animation.currentTime = 0;
        timeline.add(animation, { currentTime: [0, time * ((spec.repeat ?? 0) + 1)], duration: time * ((spec.repeat ?? 0) + 1), ease: "linear" }, start);
      });
      if (!animations.length) { stop(); return; }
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
    if (!active || !window.dextMotion || !panel.matches(":popover-open")) { stop(); return; }
    const spec = configOf(panel.parentElement).drag;
    const left = spec?.effect === "slideLeft";
    draggable = window.dextMotion.createDraggable(panel, {
      trigger: grip, y: false, x: { snap: [0] }, container: () => left ? [0, 0, 0, -panel.offsetWidth] : [0, panel.offsetWidth, 0, 0],
      containerFriction: 1, velocityMultiplier: 0, releaseEase: animeEase(spec),
      onRelease: drag => {
        if ((left ? -drag.x : drag.x) > panel.offsetWidth * (spec?.threshold ?? 1 / 3) && panel.matches(":popover-open")) panel.hidePopover();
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
  const config = configOf(root);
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
    if (pairs.length && config.layout?.durationMs !== 0) {
      const layout = window.dextMotion.createLayout(root, { children: pairs, delay: config.layout?.delayMs ?? 0, loop: config.layout?.repeat ?? 0, duration: config.layout?.durationMs ?? ms, ease: animeEase(config.layout) });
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
  if (config.update) return playMotion(after, "dext-tab", presetFrames(config.update), ms, { spec: config.update });
  return playMotion(after, "dext-tab", [{ opacity: 0, translate: "0 -4px" }, { opacity: 1, translate: "none" }], ms);
}

export function fadePage(page: HTMLElement): (() => void) | undefined {
  const spec = configOf(page.parentElement).update;
  if (spec) return playMotion(page, "dext-page", presetFrames(spec), duration(page, "dext-page"), { spec });
  return playMotion(page, "dext-page", [{ opacity: .55 }, { opacity: 1 }], duration(page, "dext-page"));
}

/** A pseudo-element keeps the button's label, icon and focus ring intact. */
function registerRipple(): void {
  let origin: { target: WeakRef<HTMLButtonElement>; x: number; y: number } | undefined;
  const clear = () => { origin = undefined; };
  document.addEventListener("pointerdown", event => {
    clear();
    const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>('button[data-feedback][data-motion="ripple"]:enabled');
    if (!event.isPrimary || event.button !== 0 || !button) return;
    const rect = button.getBoundingClientRect();
    origin = { target: new WeakRef(button), x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, true);
  document.addEventListener("pointercancel", clear, true);
  document.addEventListener("dragstart", clear, true);
  document.addEventListener("click", event => {
    const down = origin;
    clear();
    ripple(event, down);
  }, true);
}

function ripple(event: MouseEvent, origin?: { target: WeakRef<HTMLButtonElement>; x: number; y: number }): void {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLButtonElement>('button[data-feedback][data-motion="ripple"]:enabled');
  if (!button) return;
  const ms = duration(button, "dext-ripple");
  if (!ms) { stopMotion(button, "dext-ripple"); return; }
  const style = getComputedStyle(button);
  const rect = button.getBoundingClientRect();
  const point = origin?.target.deref() === button && event.detail ? origin : undefined;
  const x = point?.x ?? (event.detail ? event.clientX - rect.left : rect.width / 2);
  const y = point?.y ?? (event.detail ? event.clientY - rect.top : rect.height / 2);
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  playMotion(button, "dext-ripple", [{ clipPath: `circle(0 at ${x}px ${y}px)`, opacity: Number(style.getPropertyValue("--dext-ripple-opacity")) },
    { clipPath: `circle(${radius}px at ${x}px ${y}px)`, opacity: 0 }], ms, { spec: configOf(button).press ?? { effect: "ripple" }, ease: style.getPropertyValue("--dext-motion-ease-out").trim(), pseudo: "::after" });
}

export function highlightUpdate(card: HTMLElement): void {
  if (!card.checkVisibility()) return;
  stopMotion(card, "dext-card-highlight");
  const style = getComputedStyle(card);
  const spec = configOf(card).update;
  const ms = duration(card) && (cssDurationMs(style.getPropertyValue("--card-highlight")) || duration(card));
  if (!ms) return;
  if (spec?.effect === "crossfade") {
    playMotion(card, "dext-card-highlight", presetFrames(spec), ms, { spec });
    return;
  }
  playMotion(card, "dext-card-highlight", [{ backgroundColor: style.getPropertyValue("--dext-ui-selection") },
    { backgroundColor: style.backgroundColor }], ms, { spec });
}

export function advanceProgress(track: HTMLElement, from: number, to: number, animate: boolean): void {
  const id = "dext-progress-advance";
  if (!animate) { stopMotion(track, id); return; }
  const start = track.getAnimations({ subtree: true }).some(effect => effect.id === id)
    ? getComputedStyle(track, "::after").transform : `scaleX(${from})`;
  playMotion(track, id, [{ transform: start }, { transform: `scaleX(${to})` }], duration(track), { spec: configOf(track.parentElement).update, pseudo: "::after" });
}
