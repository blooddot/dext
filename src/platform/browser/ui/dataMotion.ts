import type { RowKey } from "../../../shared/ui/rendering/dataRows.js";

function timing(element: HTMLElement) {
  const style = getComputedStyle(element);
  const duration = parseFloat(style.getPropertyValue("--dext-live-duration"));
  if (duration && element.checkVisibility()) return { duration, easing: style.getPropertyValue("--dext-motion-ease-out") };
}

/** Keep only the final value in the document text, including during interrupted updates. */
export function rollValue(value: HTMLElement, before: number, after: number): void {
  const options = timing(value);
  if (!options || before === after) return;
  const next = document.createElement("span");
  next.textContent = String(after);
  value.dataset.roll = String(before);
  value.replaceChildren(next);
  const offset = after > before ? 100 : -100;
  const exit = value.animate([{}, { translate: "0 " + -offset + "%", opacity: 0 }],
    { ...options, pseudoElement: "::before", fill: "forwards", id: "dext-roll-out" });
  const enter = next.animate([{ translate: "0 " + offset + "%", opacity: 0 }, {}], { ...options, id: "dext-roll-in" });
  void Promise.allSettled([exit.finished, enter.finished]).then(() => {
    exit.cancel();
    if (next.parentElement !== value) return;
    delete value.dataset.roll;
    value.textContent = String(after);
  });
}

type Rows = ReadonlyMap<RowKey, { element: HTMLElement }>;

/** Capture stable keys before reconciliation. Batch geometry reads before animating the new order. */
export function measureRows(root: HTMLElement, rows: Rows, count: number) {
  // Avoid per-row measurements for bulk replacements and the initial render.
  if (Math.max(rows.size, count) > 80) return;
  const options = timing(root);
  if (!options) return;
  const previous = new Map<RowKey, { element: HTMLElement; rect: DOMRect }>();
  for (const [key, { element }] of rows) previous.set(key, { element, rect: element.getBoundingClientRect() });
  for (const { element } of previous.values()) {
    for (const animation of element.getAnimations()) if (animation.id === "dext-row") animation.cancel();
  }
  return () => {
    const origin = root.getBoundingClientRect();
    const next = Array.from(rows, ([key, { element }]) => ({ key, element, rect: element.getBoundingClientRect() }));
    for (const { key, element, rect } of next) {
      const from = previous.get(key)?.rect;
      const dy = from ? from.top - rect.top : 6;
      const dx = from ? from.left - rect.left : 0;
      if (dx || dy) element.animate([{ translate: dx + "px " + dy + "px", opacity: from ? 1 : 0 }, {}],
        { ...options, id: "dext-row" });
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
      const exit = element.animate([{}, { translate: "0 -6px", opacity: 0 }], { ...options, id: "dext-row-exit" });
      const remove = () => element.remove();
      void exit.finished.then(remove, remove);
    }
  };
}
