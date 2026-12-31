import { presetFrames } from "./motionPresets.js";
import type { PlaybackOptions } from "../../../shared/ui/contracts/motionSpec.js";
import { animeEase, configOf, watchMotion, cssDurationMs, duration, loadMotion, playMotion, stopInactiveMotion, stopMotion } from "./motionEngine.js";
import { controlSelector, syncControlStyle } from "./controlMotion.js";

const surface = ".interaction-form, [data-script-view], .interaction-dialog, [data-ui-gallery] > [data-ui=loading], [data-ui-motion]";
const currentStep = "dext-ui-steps:not([data-motion=none]) li[aria-current=step][data-status=in_progress] > .step-marker";

interface Preset {
  selector: string;
  id: string;
  token: string;
  frames: Keyframe[];
  loop?: boolean;
  ease?: string;
  pseudo?: string;
}

const presets: Preset[] = [
  { selector: "[data-ui-motion=spin], :is([data-ui=spinner], [data-ui=loading]):not([data-motion=none]) > :first-child, button[aria-busy=true]:not([data-motion=none]) > .codicon-loading",
    id: "dext-loading-spin", token: "spin", frames: [{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }], ease: "linear", loop: true },
  { selector: "[data-ui=skeleton]:not([data-motion=none]) > span", id: "dext-skeleton", token: "shimmer",
    frames: [{ backgroundPosition: "160% 0" }, { backgroundPosition: "-60% 0" }], ease: "linear", loop: true },
  { selector: "[data-motion=shimmer]", id: "dext-progress-shimmer", token: "shimmer", frames: [
    { backgroundPosition: "100% center" }, { backgroundPosition: "0% center", offset: .8 }, { backgroundPosition: "0% center" }
  ], ease: "linear", loop: true },
  { selector: "[data-ui=badge][data-motion=pulse][data-status=in_progress]", id: "dext-badge-pulse", token: "pulse", frames: [
    { transform: "scale(.65)", opacity: .45 }, { transform: "scale(1.1)", opacity: 1 }, { transform: "scale(.65)", opacity: .45 }
  ], ease: "ease-in-out", loop: true, pseudo: "::before" },
  { selector: "[data-ui=progress]:not([data-motion=none]) progress:indeterminate + .progress-track", id: "dext-progress-sweep", token: "pulse",
    frames: [{ transform: "translateX(-100%)" }, { transform: "translateX(400%)" }], ease: "linear", loop: true, pseudo: "::after" },
  { selector: currentStep, id: "dext-step-pulse", token: "pulse", frames: [
    { transform: "scale(1)", opacity: .65 }, { transform: "scale(1.38)", opacity: 0, offset: .75 }, { transform: "scale(1.38)", opacity: 0 }
  ], loop: true, pseudo: "::after" },
  { selector: "[data-ui=alert][data-ui-tone=success][data-motion=check] > :first-child", id: "dext-check", token: "enter",
    frames: [{ scale: .5, opacity: 0 }, { scale: 1.15, offset: .7 }, { scale: 1, opacity: 1 }] },
  { selector: "[data-ui=alert][data-ui-tone=error][data-motion=shake]", id: "dext-shake", token: "enter",
    frames: [0, -3, 3, -3, 3, 0].map(x => ({ translate: x + "px 0" })) },
  { selector: "[data-ui=alert][data-motion=pulse]", id: "dext-alert-pulse", token: "enter", frames: presetFrames({ effect: "pulse" }) },
  { selector: ".interaction-field-error:not(:empty), .interaction-error:not(:empty)", id: "dext-error-enter", token: "normal", frames: [{ opacity: .55 }, { opacity: 1 }] },
  { selector: "dext-ui-toast:not([popover], [hidden], [data-floating], [data-motion=none])", id: "dext-surface", token: "transition",
    frames: [{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "none" }] }
];
const candidates = [controlSelector, "[data-enter]", ".progress-track, [data-ui=spinner] > i, [data-ui=loading] > span, [data-ui=skeleton] > span, [data-ui=alert] > :first-child, button > .codicon-loading", ...presets.map(preset => preset.selector)].join(",");
const displayed = new Map<HTMLElement, Preset>();
const signatures = new WeakMap<HTMLElement, string>();
const entered = new WeakSet<HTMLElement>();

function drawCheck(icon: HTMLElement, spec: PlaybackOptions, ms: number): void {
  const engine = window.dextMotion;
  if (!engine || !ms) return;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", "M2 8l4 4 8-9");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  svg.append(path);
  icon.append(svg);
  const [drawable] = engine.createDrawable(path, 0, 0);
  if (!drawable) { svg.remove(); return; }
  const animation = engine.createTimeline({ autoplay: false, loop: spec.repeat ?? 0, onComplete: () => queueMicrotask(stop) });
  const unwatch = watchMotion(icon, "dext-draw", stop);
  function stop() { unwatch(); animation.cancel(); svg.remove(); }
  animation.add(drawable, { draw: "0 1", duration: ms, delay: spec.delayMs ?? 0,
    ease: animeEase(spec) }).play();
}

function interactive(event: Event, target: HTMLElement): void {
  const owner = target.closest<HTMLElement>("[data-motion-config]");
  if (!owner || owner.matches(":disabled,[inert]") || target.closest(":disabled,[inert]")) return;
  const config = configOf(owner);
  const phase = event.type === "pointerover" ? "hover" : event.type === "focusin" ? "focus" :
    event.type === "change" ? "update" : event.type === "click" ? "press" : undefined;
  if (!phase || (event instanceof MouseEvent && phase === "hover" && event.relatedTarget instanceof Node && owner.contains(event.relatedTarget))) return;
  if (phase === "update" && !(owner instanceof HTMLFieldSetElement)) return;
  const spec = config[phase];
  if (!spec || spec.effect === "ripple") return;
  const ms = duration(owner);
  if (ms) playMotion(owner, "dext-interact", presetFrames(spec), ms, { spec });
}


function sync(element: HTMLElement): void {
  const previous = displayed.get(element);
  const preset = presets.find(item => element.matches(item.selector));
  const live = !!window.dextMotion && !!duration(element) && element.isConnected;
  const next = live && preset && element.checkVisibility() ? preset : undefined;
  if (live && element.hasAttribute("data-enter") && element.checkVisibility() && !entered.has(element) &&
      element.matches("[data-motion-owner=Text],[data-motion-owner=Badge],[data-motion-owner=Alert],[data-card],[data-motion-owner=Box],[data-motion-owner=Section],[data-motion-owner=Form]")) {
    entered.add(element);
    const spec = configOf(element).enter;
    if (spec) playMotion(element, "dext-card-enter", presetFrames(spec), cssDurationMs(getComputedStyle(element).getPropertyValue("--dext-motion-enter")), { spec });
  }
  const owner = element.closest<HTMLElement>("[data-motion-config], [data-ui=spinner], [data-ui=loading], [data-ui=progress], [data-ui=alert], fieldset, button, dext-ui-steps, dext-ui-toast");
  const signature = owner?.dataset.motionConfig ?? "";
  if (previous !== next || signatures.get(element) !== signature) {
    signatures.set(element, signature);
    if (previous) {
      stopMotion(element, previous.id);
      if (previous.id === "dext-check") stopMotion(element, "dext-draw");
      displayed.delete(element);
    }
    if (next) {
      displayed.set(element, next);
      const config = configOf(owner);
      const spec = next.loop ? config.active : next.id === "dext-check" ? config.success :
        next.id === "dext-shake" || next.id === "dext-error-enter" ? config.error :
        next.id === "dext-alert-pulse" ? element.dataset.uiTone === "error" ? config.error : config.success :
        owner === element ? config.enter : undefined;
      const time = cssDurationMs(getComputedStyle(element).getPropertyValue("--dext-motion-" + next.token));
      if (next.id === "dext-check" && spec) drawCheck(element, spec, spec.durationMs ?? time);
      playMotion(element, next.id, spec && !next.loop && next.id !== "dext-check" ? presetFrames(spec) : next.frames, time, { ...next, spec });
    }
  }
  if (element.matches(controlSelector)) syncControlStyle(element, live);
}

function surfaceChange(element: HTMLElement, open: boolean): void {
  const ms = duration(element);
  if (!ms || element.matches("[data-motion=none], dext-ui-overlay[data-motion=none] > *")) return;
  const owner = element.matches("dialog, dext-ui-toast") ? element :
    element.closest<HTMLElement>("dext-ui-overlay, dext-ui-tooltip, fieldset, [data-motion-owner=Menu]");
  const config = configOf(owner);
  const spec = open ? config.enter : config.exit;
  if (config.exit) {
    const { durationMs = cssDurationMs(getComputedStyle(element).getPropertyValue("--dext-motion-normal")), delayMs = 0, repeat = 0 } = config.exit;
    element.style.setProperty("--dext-surface-exit", (durationMs ? delayMs + durationMs * (1 + repeat) : 0) + "ms");
  } else element.style.removeProperty("--dext-surface-exit");
  const style = getComputedStyle(element);
  const ease = style.getPropertyValue(open ? "--dext-motion-ease-out" : "--dext-motion-ease-in").trim();
  const large = element.matches("dialog, [data-drawer] > [popover]");
  const time = open ? (large ? cssDurationMs(style.getPropertyValue("--dext-motion-surface")) : ms)
    : cssDurationMs(style.getPropertyValue("--dext-motion-selection"));
  if (element.matches("dialog[data-dialog-motion]")) {
    const radius = style.getPropertyValue("--dext-ui-radius-dialog").trim();
    const frames = [{ opacity: 0, clipPath: "inset(4% 2% round " + radius + ")" },
      { opacity: 1, clipPath: "inset(-24px round " + radius + ")" }];
    playMotion(element, "dext-dialog-enter", spec ? presetFrames(spec, !open) : open ? frames : frames.reverse(), time, { ease, spec });
    playMotion(element, "dext-backdrop", open ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], time, { ease, spec, pseudo: "::backdrop" });
  } else if (element.matches("dext-ui-toast, dext-ui-overlay > [popover]")) {
    const offset = element.matches("[data-drawer] > *") ? "100% 0" : element.matches("dext-ui-toast") ? (element.popover ? "0 -8px" : "0 8px") : "0 4px";
    const frames = [{ opacity: 0, translate: offset }, { opacity: 1, translate: "none" }];
    playMotion(element, "dext-surface", spec ? presetFrames(spec, !open) : open ? frames : frames.reverse(), time, { ease, spec });
  } else if (open && element.matches(".interaction-select-popup, [role=tooltip]")) {
    playMotion(element, "dext-popup", spec ? presetFrames(spec) : [{ opacity: .55 }, { opacity: 1 }], cssDurationMs(style.getPropertyValue("--dext-motion-normal")), { spec });
  }
}

/** Reconcile inserted HTML and DOM-rendered controls through the same presets, including live output patches. */
export function registerStyleMotion(): void {
  const preference = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
  const scan = (root: Element): void => {
    if (!root.isConnected || root.closest(".monaco-editor")) return;
    if (!root.closest(surface)) {
      for (const child of root.querySelectorAll(surface)) if (!child.parentElement?.closest(surface)) scan(child);
      return;
    }
    if (!window.dextMotion) {
      if (root instanceof HTMLElement && duration(root, "dext-disclosure") && (!root.hasAttribute("data-ui-motion") || root.checkVisibility())) void loadMotion();
      return;
    }
    if (root instanceof HTMLElement && (displayed.has(root) || root.matches(candidates))) sync(root);
    for (const element of root.querySelectorAll<HTMLElement>(candidates)) if (element.closest(surface)) sync(element);
  };
  const refresh = () => {
    if (window.dextMotion) document.documentElement.toggleAttribute("data-ui-motion-ready", true);
    stopInactiveMotion();
    for (const root of document.querySelectorAll(surface)) if (!root.parentElement?.closest(surface)) scan(root);
  };
  document.addEventListener("ui-stop", stopInactiveMotion, true);
  preference.addEventListener("change", refresh);
  document.addEventListener("dext-motion-ready", refresh);
  document.addEventListener("beforetoggle", event => {
    if (event instanceof ToggleEvent && event.target instanceof HTMLElement) surfaceChange(event.target, event.newState === "open");
  }, true);
  document.addEventListener("toggle", event => {
    const fold = event.target;
    if (fold instanceof HTMLElement && fold.hasAttribute("popover")) scan(fold);
    if (!(fold instanceof HTMLDetailsElement) || !fold.matches("[data-ui=disclosure][data-motion=auto]")) return;
    const ms = duration(fold, "dext-disclosure");
    if (!ms) return;
    const body = fold.querySelector<HTMLElement>(":scope > .disclosure-body, :scope > [data-ui=branches]");
    if (!body || !window.dextMotion) return;
    const interrupted = fold.hasAttribute("data-folding") ? body.getBoundingClientRect().height : undefined;
    stopMotion(body, "dext-disclosure");
    fold.setAttribute("data-folding", "");
    body.inert = !fold.open;
    const height = body.getBoundingClientRect().height;
    const spec = fold.open ? configOf(fold).expand : configOf(fold).collapse;
    playMotion(body, "dext-disclosure", spec && spec.effect !== "height" ? presetFrames(spec, !fold.open) : [
      { height: (interrupted ?? (fold.open ? 0 : height)) + "px", opacity: fold.open ? 0 : 1 },
      { height: (fold.open ? height : 0) + "px", opacity: fold.open ? 1 : 0 }
    ], ms, { spec, done: () => { fold.removeAttribute("data-folding"); body.inert = false; } });
  }, true);
  document.addEventListener("load", event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.closest("dext-ui-media[data-kind=Image]")) return;
    const spec = configOf(image.closest<HTMLElement>("dext-ui-media")).enter;
    if (spec) playMotion(image, "dext-image", presetFrames(spec), duration(image), { spec });
  }, true);
  for (const type of ["click", "pointerover", "pointerout", "pointerdown", "pointerup", "pointercancel", "focusin", "focusout", "input", "change", "keydown", "keyup"]) {
    document.addEventListener(type, event => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest(surface)) return;
      const origin = event.target;
      interactive(event, origin);
      queueMicrotask(() => {
        for (let control = origin.closest<HTMLElement>(controlSelector); control && control.closest(surface);
          control = control.parentElement?.closest<HTMLElement>(controlSelector) ?? null) {
          sync(control);
          if (control.matches("summary, .interaction-toggle, .output-copyable, .output-text-copyable")) {
            for (const child of control.querySelectorAll<HTMLElement>(":scope > :is(.disclosure-chevron,.output-copy,i)")) sync(child);
          }
        }
      });
    }, true);
  }
  const observer = new MutationObserver(records => {
    const roots = new Set<Element>();
    let removed = false;
    for (const record of records) {
      const el = record.target;
      if (!(el instanceof HTMLElement) || el.closest(".monaco-editor")) continue;
      if (record.type === "childList") {
        if (!removed && [...record.removedNodes].some(node => node instanceof HTMLElement)) removed = true;
        if (el.matches(".interaction-error,.interaction-field-error")) roots.add(el);
        for (const node of record.addedNodes) if (node instanceof HTMLElement) roots.add(node);
      } else if (el === document.body || el.matches(".turn-running")) {
        roots.add(el.closest(".output-turn") ?? el);
        removed = true;
      } else {
        if (el.matches("dext-ui-toast[hidden]:not([popover])") && record.attributeName === "hidden") {
          displayed.delete(el);
          surfaceChange(el, false);
        }
        if (["data-motion", "data-motion-config", "disabled", "aria-busy", "hidden", "inert"].includes(record.attributeName ?? "")) removed = true;
        roots.add(el.closest("[data-ui=progress]") ?? el);
        if (el.matches(".interaction-form")) removed = true;
      }
    }
    if (removed) {
      for (const element of displayed.keys()) if (!element.isConnected) displayed.delete(element);
      stopInactiveMotion();
    }
    for (const root of roots) {
      let parent = root.parentElement;
      while (parent && !roots.has(parent)) parent = parent.parentElement;
      if (!parent) scan(root);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["class", "data-ui-live", "data-collapsed", "data-status", "data-motion", "data-motion-config", "data-vertical", "aria-current",
      "data-enter", "open", "hidden", "aria-expanded", "aria-selected", "aria-checked", "aria-busy", "inert", "disabled", "checked", "value"] });
  refresh();
}
