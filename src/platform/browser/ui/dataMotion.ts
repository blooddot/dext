import type { RowKey } from "../../../shared/ui/rendering/dataRows.js";

import { duration, playMotion, stopMotion } from "./motionEngine.js";

function timing(element: HTMLElement) {
  return window.dextMotion && element.checkVisibility() ? duration(element) : 0;
}

/** Keep only the final value in the document text, including during interrupted updates. */
export function rollValue(value: HTMLElement, before: number, after: number): void {
  const ms = timing(value);
  if (!ms || before === after) return;
  const next = document.createElement("span");
  next.textContent = String(after);
  value.dataset.roll = String(before);
  value.replaceChildren(next);
  const offset = after > before ? 100 : -100;
  playMotion(value, "dext-roll-out", [{ translate: "none", opacity: 1 }, { translate: "0 " + -offset + "%", opacity: 0 }],
    ms, { pseudo: "::before" });
  playMotion(next, "dext-roll-in", [{ translate: "0 " + offset + "%", opacity: 0 }, { translate: "none", opacity: 1 }],
    ms, { done: () => {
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
    const next = Array.from(rows, ([key, { element }]) => ({ key, element, rect: element.getBoundingClientRect() }));
    for (const { key, element, rect } of next) {
      const from = previous.get(key)?.rect;
      const dy = from ? from.top - rect.top : 6;
      const dx = from ? from.left - rect.left : 0;
      if (dx || dy) playMotion(element, "dext-row", [{ translate: dx + "px " + dy + "px", opacity: from ? 1 : 0 },
        { translate: "none", opacity: 1 }], ms);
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
      playMotion(element, "dext-row-exit", [{ translate: "none", opacity: 1 }, { translate: "0 -6px", opacity: 0 }],
        ms, { done: () => element.remove() });
    }
  };
}
