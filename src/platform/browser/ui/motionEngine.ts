import { motionAttributes } from "../../../shared/ui/rendering/uiMotion.js";
import type { ButtonFeedback, Config, MotionValue, PlaybackOptions } from "../../../shared/ui/contracts/motionSpec.js";
import type * as Anime from "animejs";

declare global {
  interface Window {
    dextPlayingMotion?: Map<HTMLElement, Map<string, () => void>>;
    dextMotionLoading?: Promise<void>;
    dextMotion?: Pick<typeof Anime, "createSpring" | "createDrawable" | "createDraggable" | "createLayout" | "createTimeline" | "stagger" | "waapi">;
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

// Treat each pseudo-element as an independent animation target.
const owners = new WeakMap<HTMLElement, Map<string, () => void>>();

interface Playback {
  spec?: PlaybackOptions | undefined;
  ease?: string;
  pseudo?: string;
  loop?: boolean;
  done?: () => void;
}

/** CSS supplies resting styles. Never commit an intermediate frame over the next component state. */
export function playMotion(element: HTMLElement, id: string, frames: Keyframe[], ms: number,
  { ease = "ease-out", pseudo, loop, done, spec }: Playback = {}): (() => void) | undefined {
  const engine = window.dextMotion;
  if (ms && spec) ms = spec.durationMs ?? ms;
  if (!ms || (!engine && id !== "dext-ripple") || !element.isConnected || element.closest("[data-motion=none]")) { stopMotion(element, id); done?.(); return; }
  const keys = new Set(frames.flatMap(frame => Object.keys(frame)
    .filter(key => !["offset", "easing", "composite"].includes(key)).map(key => (pseudo ?? "") + key)));
  const props = owners.get(element) ?? new Map<string, () => void>();
  for (const key of keys) props.get(key)?.();
  owners.set(element, props);
  for (const key of keys) props.set(key, stop);
  let active = true;
  let release: () => void;
  const unwatch = watchMotion(element, id, stop);
  function stop() {
    if (!active) return;
    active = false;
    unwatch();
    for (const key of keys) if (props.get(key) === stop) props.delete(key);
    release();
    done?.();
  }
  if (spec || !engine) {
    const effect = new KeyframeEffect(element, frames, {
      duration: ms, iterations: loop && spec?.repeat === undefined ? Infinity : (spec?.repeat ?? 0) + 1,
      delay: spec?.delayMs ?? 0, easing: spec ? motionEase(spec, ease) : ease, fill: "both", pseudoElement: pseudo ?? null
    });
    const animation = new Animation(effect, document.timeline);
    animation.id = id;
    release = () => { effect.target = null; animation.cancel(); };
    void animation.finished.then(stop, stop);
    animation.play();
  } else if (!pseudo && frames.every(frame => frame.offset === undefined)) {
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
  if (element.closest("[data-motion=none]")) return 0;
  const style = getComputedStyle(element);
  const live = style.getPropertyValue("--dext-live-duration");
  if (effect === "dext-ripple") {
    if (element.matches(":disabled, [aria-busy=true], [aria-disabled=true]") || element.closest("[inert], [hidden], .monaco-editor")) return 0;
    const shell = !element.closest(".interaction-form, [data-script-view], .output-turn, .interaction-dialog") &&
      element.closest(".resource-panel, .resource-definition, [data-ui-gallery], [data-feedback-surface]");
    return (shell || cssDurationMs(live)) ? cssDurationMs(style.getPropertyValue("--dext-ripple-duration")) : 0;
  }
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

export function syncMotion(element: HTMLElement, type: string, motion?: MotionValue, tone?: string, button?: ButtonFeedback): void {
  const attrs = motionAttributes(type, motion, tone, button);
  if (element.dataset.feedback !== (attrs["data-feedback"] || undefined) || element.dataset.motion !== (attrs["data-motion"] || undefined) || element.dataset.motionConfig !== (attrs["data-motion-config"] || undefined) || button?.disabled || button?.loading) {
    activeEffects().get(element)?.forEach(stop => stop());
  }
  for (const key of ["data-feedback", "data-motion", "data-motion-config", "data-motion-owner", "data-enter", "data-update", "data-shared"]) {
    const value = attrs[key];
    if (typeof value === "string") {
      if (element.getAttribute(key) !== value) element.setAttribute(key, value);
    } else element.removeAttribute(key);
  }
}

const configs = new WeakMap<HTMLElement, { source: string; value: Config }>();
export function configOf(element: HTMLElement | null | undefined): Config {
  const source = element?.dataset.motionConfig;
  if (!source || !element) return {};
  const cached = configs.get(element);
  if (cached?.source === source) return cached.value;
  const value = JSON.parse(source) as Config;
  configs.set(element, { source, value });
  return value;
}

export function motionEase(spec: PlaybackOptions, fallback = "ease-out"): string {
  switch (spec.ease) {
    case "linear": return "linear";
    case "easeIn": return "ease-in";
    case "easeOut": return "ease-out";
    case "easeInOut": return "ease-in-out";
    case "spring": {
      const engine = window.dextMotion;
      return engine ? engine.waapi.convertEase(engine.createSpring({ bounce: spec.bounce ?? .25 }).ease) : fallback;
    }
    default: return fallback;
  }
}

export function animeEase(spec?: PlaybackOptions) {
  return spec?.ease === "spring" && window.dextMotion ? window.dextMotion.createSpring({ bounce: spec.bounce ?? .25 }).ease :
    spec?.ease === "linear" ? "linear" : spec?.ease === "easeIn" ? "in(3)" : spec?.ease === "easeInOut" ? "inOut(3)" : "out(3)";
}
