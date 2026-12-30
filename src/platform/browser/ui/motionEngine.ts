import type * as Anime from "animejs";

declare global {
  interface Window {
    dextPlayingMotion?: Map<HTMLElement, Map<string, () => void>>;
    dextMotionLoading?: Promise<void>;
    dextMotion?: Pick<typeof Anime, "createDraggable" | "createLayout" | "createTimeline" | "stagger" | "waapi">;
  }
}

// Resolve only against the trusted Webview entry. Neither URLs nor scripts
// come from the view definition. The bundle is shared by all live UI Kit effects.
const entry = typeof document === "undefined" ? null : document.currentScript as HTMLScriptElement | null;

export function loadMotion(): Promise<void> {
  if (window.dextMotion) return Promise.resolve();
  const source = entry?.src || document.querySelector<HTMLMetaElement>('meta[name="dext-ui-gallery"]')?.content;
  if (!source) return Promise.resolve();
  return window.dextMotionLoading ??= new Promise<void>(resolve => {
    const script = document.createElement("script");
    script.src = new URL("motion.js", source).href;
    script.nonce = entry?.nonce || document.querySelector<HTMLMetaElement>('meta[name="dext-script-nonce"]')?.content || "";
    script.onload = () => resolve();
    script.onerror = () => { script.remove(); resolve(); };
    document.head.append(script);
  }).finally(() => { delete window.dextMotionLoading; });
}

function activeEffects() { return window.dextPlayingMotion ??= new Map(); }

export function stopMotion(element: HTMLElement, id: string): void {
  activeEffects().get(element)?.get(id)?.();
}

interface Playback {
  ease?: string;
  pseudo?: string;
  loop?: boolean;
  done?: () => void;
}

/** CSS supplies resting styles. Never commit an intermediate frame over the next component state. */
export function playMotion(element: HTMLElement, id: string, frames: Keyframe[], ms: number,
  { ease = "ease-out", pseudo, loop, done }: Playback = {}): (() => void) | undefined {
  const engine = window.dextMotion;
  if (!ms || !engine || !element.isConnected) { stopMotion(element, id); done?.(); return; }
  let active = true;
  let release: () => void;
  const unwatch = watchMotion(element, id, stop);
  function stop() {
    if (!active) return;
    active = false;
    unwatch();
    release();
    done?.();
  }
  if (!pseudo && frames.every(frame => frame.offset === undefined)) {
    const properties = Object.fromEntries(Object.keys(frames[0]!).map(key => [key, frames.map(frame => frame[key])]));
    const playback = engine.waapi.animate(element, { ...properties, duration: ms, ease, loop: loop ?? false, persist: true });
    for (const animation of playback.animations) animation.id = id;
    // Anime commits WAAPI styles on cancellation. Detach the effects first so
    // a finished press, hover or progress animation cannot pin an old state inline.
    release = () => {
      for (const animation of playback.animations) if (animation.effect instanceof KeyframeEffect) animation.effect.target = null;
      playback.cancel();
    };
    if (!loop) void Promise.allSettled(playback.animations.map(animation => animation.finished)).then(stop);
  } else {
    // Anime's timeline can also drive keyframes on a pseudo-element and nonuniform offsets.
    const effect = new KeyframeEffect(element, frames, { duration: ms, easing: ease, fill: "both", pseudoElement: pseudo ?? null });
    const animation = new Animation(effect, document.timeline);
    animation.id = id;
    const timeline = engine.createTimeline({ autoplay: false, loop: loop ?? false, onComplete: () => queueMicrotask(stop) });
    release = () => { timeline.cancel(); animation.cancel(); };
    timeline.sync(animation).play();
  }
  return stop;
}

export function stopInactiveMotion(): void {
  for (const [element, effects] of activeEffects()) {
    effects.forEach((stop, id) => {
      if (!element.isConnected || !duration(element, id)) stop();
    });
  }
}

export function prepareMotion(element: HTMLElement): void {
  if (duration(element)) void loadMotion();
}

/** CSS may serialize a duration in seconds or milliseconds. Anime.js expects milliseconds. */
export function cssDurationMs(value: string): number {
  const time = value.trim().toLowerCase();
  if (!time.endsWith("s")) return 0;
  const milliseconds = time.endsWith("ms") ? Number(time.slice(0, -2)) : Number(time.slice(0, -1)) * 1000;
  return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : 0;
}

// Finished reports allow only finite entry and navigation effects. Stored turns have neither token.
const REPORT_EFFECTS = new Set(["dext-group", "dext-disclosure", "dext-tab", "dext-layout", "dext-page"]);

export function duration(element: HTMLElement, effect?: string): number {
  const style = getComputedStyle(element);
  const live = style.getPropertyValue("--dext-live-duration");
  return cssDurationMs(!live && effect && REPORT_EFFECTS.has(effect) ? style.getPropertyValue("--dext-report-duration") : live);
}

/** All bundles in one Webview share cancellation and replacement by owner and effect. */
export function watchMotion(element: HTMLElement, id: string, stop: () => void): () => void {
  stopMotion(element, id);
  const playing = activeEffects();
  const effects = playing.get(element) ?? new Map<string, () => void>();
  playing.set(element, effects);
  effects.set(id, stop);
  return () => {
    if (effects.get(id) !== stop) return;
    effects.delete(id);
    if (!effects.size) playing.delete(element);
  };
}
