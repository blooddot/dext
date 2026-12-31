import { presetFrames } from "./motionPresets.js";
import type { RowKey } from "../../../shared/ui/rendering/dataRows.js";

import { configOf, animeEase, watchMotion, duration, playMotion, stopMotion } from "./motionEngine.js";

function timing(element: HTMLElement) {
  return window.dextMotion && element.checkVisibility() ? duration(element) : 0;
}

/** The actual text is always the final value. Only the decorative counter changes. */
export function countValue(value: HTMLElement, before: number, after: number): void {
  const spec = configOf(value.parentElement).update;
  const engine = window.dextMotion;
  if (!spec || !engine || !timing(value) || spec.durationMs === 0 || before === after) return;
  const counter = { n: before };
  const decimals = Math.min(6, Math.max(...[before, after].map(n => String(n).split(".")[1]?.length ?? 0)));
  const timeline = engine.createTimeline({ autoplay: false, loop: spec.repeat ?? 0,
    onUpdate: () => { value.dataset.count = counter.n.toFixed(decimals); }, onComplete: () => queueMicrotask(stop) });
  const release = watchMotion(value, "dext-count", stop);
  function stop() { release(); timeline.cancel(); delete value.dataset.count; }
  value.dataset.count = String(before);
  timeline.add(counter, { n: after, duration: spec.durationMs ?? duration(value), delay: spec.delayMs ?? 0, ease: animeEase(spec) }).play();
}

/** Keep only the final value in the document text, including during interrupted updates. */
export function rollValue(value: HTMLElement, before: number, after: number): void {
  const ms = timing(value);
  if (!ms || before === after) return;
  const spec = configOf(value.parentElement).update;
  const next = document.createElement("span");
  next.textContent = String(after);
  value.dataset.roll = String(before);
  value.replaceChildren(next);
  const offset = after > before ? 100 : -100;
  playMotion(value, "dext-roll-out", [{ translate: "none", opacity: 1 }, { translate: "0 " + -offset + "%", opacity: 0 }],
    ms, { spec, pseudo: "::before" });
  playMotion(next, "dext-roll-in", [{ translate: "0 " + offset + "%", opacity: 0 }, { translate: "none", opacity: 1 }],
    ms, { spec, done: () => {
      if (next.parentElement !== value) return;
      delete value.dataset.roll;
      value.textContent = String(after);
    } });
}

type Rows = ReadonlyMap<RowKey, { element: HTMLElement }>;

/** Capture stable keys before reconciliation. Batch geometry reads before animating the new order. */
export function measureRows(root: HTMLElement, rows: Rows, count: number) {
  // Avoid per-row measurements for bulk replacements and the initial render.
  if (Math.max(rows.size, count) > 80) return;
  const ms = timing(root);
  if (!ms) return;
  const previous = new Map<RowKey, { element: HTMLElement; rect: DOMRect }>();
  for (const [key, { element }] of rows) previous.set(key, { element, rect: element.getBoundingClientRect() });
  for (const { element } of previous.values()) {
    stopMotion(element, "dext-row");
  }
  return () => {
    const origin = root.getBoundingClientRect();
    const config = configOf(root);
    const next = Array.from(rows, ([key, { element }]) => ({ key, element, rect: element.getBoundingClientRect() }));
    for (const { key, element, rect } of next) {
      const from = previous.get(key)?.rect;
      const dy = from ? from.top - rect.top : 6;
      const dx = from ? from.left - rect.left : 0;
      const spec = from ? config.layout : config.enter;
      if (dx || dy) playMotion(element, "dext-row", !from && spec ? presetFrames(spec) : [{ translate: dx + "px " + dy + "px", opacity: from ? 1 : 0 },
        { translate: "none", opacity: 1 }], ms, { spec });
    }
    for (const [key, { element, rect }] of previous) {
      if (rows.has(key)) continue;
      element.inert = true;
      element.setAttribute("aria-hidden", "true");
      element.dataset.rowExit = "";
      element.style.top = rect.top - origin.top + "px";
      element.style.left = rect.left - origin.left + "px";
      element.style.width = rect.width + "px";
      root.append(element);
      playMotion(element, "dext-row-exit", config.exit ? presetFrames(config.exit, true) : [{ translate: "none", opacity: 1 }, { translate: "0 -6px", opacity: 0 }],
        ms, { spec: config.exit, done: () => element.remove() });
    }
  };
}
