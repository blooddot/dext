import { cssDurationMs, duration, loadMotion, playMotion, stopInactiveMotion, stopMotion } from "./motionEngine.js";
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
  { selector: "[data-ui=skeleton]:not([data-motion=none]) > span", id: "dext-skeleton", token: "pulse",
    frames: [{ backgroundPosition: "160% 0" }, { backgroundPosition: "-60% 0" }], ease: "linear", loop: true },
  { selector: "[data-motion=shimmer]", id: "dext-progress-shimmer", token: "shimmer", frames: [
    { backgroundPosition: "100% center" }, { backgroundPosition: "0% center", offset: .8 }, { backgroundPosition: "0% center" }
  ], ease: "linear", loop: true },
  { selector: "[data-motion=pulse][data-status=in_progress]", id: "dext-badge-pulse", token: "pulse", frames: [
    { boxShadow: "0 0 0 0 transparent" }, { boxShadow: "0 0 0 3px color-mix(in srgb, currentColor 16%, transparent)" }, { boxShadow: "0 0 0 0 transparent" }
  ], ease: "ease-in-out", loop: true },
  { selector: "[data-ui=progress]:not([data-motion=none]) progress:indeterminate + .progress-track", id: "dext-progress-sweep", token: "pulse",
    frames: [{ transform: "translateX(-100%)" }, { transform: "translateX(400%)" }], ease: "linear", loop: true, pseudo: "::after" },
  { selector: currentStep, id: "dext-step-pulse", token: "pulse", frames: [
    { transform: "scale(1)", opacity: .65 }, { transform: "scale(1.38)", opacity: 0, offset: .75 }, { transform: "scale(1.38)", opacity: 0 }
  ], loop: true, pseudo: "::after" },
  { selector: "[data-ui=alert][data-ui-tone=success][data-motion=check] > :first-child", id: "dext-check", token: "enter",
    frames: [{ scale: .5, opacity: 0 }, { scale: 1.15, offset: .7 }, { scale: 1, opacity: 1 }] },
  { selector: "[data-ui=alert][data-ui-tone=error][data-motion=shake]", id: "dext-shake", token: "enter",
    frames: [0, -3, 3, -3, 3, 0].map(x => ({ translate: x + "px 0" })) },
  { selector: "[data-card][data-enter=fadeUp]", id: "dext-card-enter", token: "enter", frames: [{ opacity: 0, translate: "0 4px" }, { opacity: 1, translate: "none" }] },
  { selector: ".interaction-field-error:not(:empty), .interaction-error:not(:empty)", id: "dext-error-enter", token: "normal", frames: [{ opacity: .55 }, { opacity: 1 }] },
  { selector: "dext-ui-toast:not([popover], [hidden], [data-floating], [data-motion=none])", id: "dext-surface", token: "transition",
    frames: [{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "none" }] }
];
const candidates = [controlSelector, ".progress-track, [data-ui=spinner] > i, [data-ui=loading] > span, [data-ui=skeleton] > span, [data-ui=alert] > :first-child, button > .codicon-loading", ...presets.map(preset => preset.selector)].join(",");
const displayed = new Map<HTMLElement, Preset>();

function sync(element: HTMLElement): void {
  const previous = displayed.get(element);
  const preset = presets.find(item => element.matches(item.selector));
  const live = !!window.dextMotion && !!duration(element) && element.isConnected;
  const next = live && preset && element.checkVisibility() ? preset : undefined;
  if (previous !== next) {
    if (previous) { stopMotion(element, previous.id); displayed.delete(element); }
    if (next) {
      displayed.set(element, next);
      playMotion(element, next.id, next.frames, cssDurationMs(getComputedStyle(element).getPropertyValue("--dext-motion-" + next.token)), next);
    }
  }
  if (element.matches(controlSelector)) syncControlStyle(element, live);
}

function surfaceChange(element: HTMLElement, open: boolean): void {
  const ms = duration(element);
  if (!ms || element.matches("[data-motion=none], dext-ui-overlay[data-motion=none] > *")) return;
  const style = getComputedStyle(element);
  const ease = style.getPropertyValue(open ? "--dext-motion-ease-out" : "--dext-motion-ease-in").trim();
  const time = open ? ms : cssDurationMs(style.getPropertyValue("--dext-motion-normal"));
  if (element.matches("dialog[data-dialog-motion]")) {
    const radius = style.getPropertyValue("--dext-ui-radius-dialog").trim();
    const frames = [{ opacity: 0, clipPath: "inset(4% 2% round " + radius + ")" },
      { opacity: 1, clipPath: "inset(-24px round " + radius + ")" }];
    playMotion(element, "dext-dialog-enter", open ? frames : frames.reverse(), time, { ease });
    playMotion(element, "dext-backdrop", open ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], time, { ease, pseudo: "::backdrop" });
  } else if (element.matches("dext-ui-toast, dext-ui-overlay > [popover]")) {
    const offset = element.matches("[data-drawer] > *") ? "100% 0" : element.matches("dext-ui-toast") ? (element.popover ? "0 -8px" : "0 8px") : "0 4px";
    const frames = [{ opacity: 0, translate: offset }, { opacity: 1, translate: "none" }];
    playMotion(element, "dext-surface", open ? frames : frames.reverse(), time, { ease });
  } else if (open && element.matches(".interaction-select-popup, [role=tooltip]")) {
    playMotion(element, "dext-popup", [{ opacity: .55 }, { opacity: 1 }], cssDurationMs(style.getPropertyValue("--dext-motion-normal")));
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
    playMotion(body, "dext-disclosure", [
      { height: (interrupted ?? (fold.open ? 0 : height)) + "px", opacity: fold.open ? 0 : 1 },
      { height: (fold.open ? height : 0) + "px", opacity: fold.open ? 1 : 0 }
    ], ms, { done: () => { fold.removeAttribute("data-folding"); body.inert = false; } });
  }, true);
  for (const type of ["pointerover", "pointerout", "pointerdown", "pointerup", "pointercancel", "focusin", "focusout", "input", "change", "keydown", "keyup"]) {
    document.addEventListener(type, event => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest(surface)) return;
      const origin = event.target;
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
    attributeFilter: ["class", "data-ui-live", "data-collapsed", "data-status", "data-motion", "data-vertical", "aria-current",
      "data-enter", "open", "hidden", "aria-expanded", "aria-selected", "aria-checked", "aria-busy", "disabled", "checked", "value"] });
  refresh();
}
