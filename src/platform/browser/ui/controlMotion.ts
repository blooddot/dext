import { configOf, cssDurationMs, playMotion } from "./motionEngine.js";

export const controlSelector = [
  "button, input, textarea, select, summary, .disclosure-chevron, .output-copy, .output-copyable, .output-text-copyable",
  ".interaction-toggle i, .interaction-reference-field, .interaction-code-editor, .code-editor, .interaction-help",
  "[data-file], [data-menu-action], tr[tabindex], .step-marker, dext-ui-steps li, [data-ui-motion=transition]"
].join(",");
const snapshots = new WeakMap<HTMLElement, Map<string, string>>();
const declarations = new Map<string, { property: string; ms: number; ease: string }[]>();

/** Read the same transition tokens used by the surrounding shell; CSS resolves all theme and state selectors. */
function properties(shorthand: string) {
  let result = declarations.get(shorthand);
  if (result) return result;
  const style = document.createElement("span").style;
  style.transition = shorthand;
  const times = style.transitionDuration.split(",").map(cssDurationMs);
  const curves = style.transitionTimingFunction.split(/,(?![^()]*\))/);
  result = style.transitionProperty.split(",").map((value, i) => ({ property: value.trim(), ms: times[i]!, ease: curves[i]!.trim() }));
  declarations.set(shorthand, result);
  return result;
}

export function syncControlStyle(element: HTMLElement, live: boolean): void {
  if (!live) { snapshots.delete(element); return; }
  const previous = snapshots.get(element) ?? new Map<string, string>();
  snapshots.set(element, previous);
  const pseudos = [""];
  if (element.matches("summary, input[role=switch], dext-ui-steps li")) pseudos.push("::before");
  if (element.matches("dext-ui-steps li")) pseudos.push("::after");
  for (const pseudo of pseudos) {
    const style = getComputedStyle(element, pseudo || null);
    const shorthand = style.getPropertyValue("--dext-tween").trim();
    if (!shorthand || shorthand === "none") continue;
    for (const { property, ms, ease } of properties(shorthand)) {
      const id = "dext-control-" + pseudo + property;
      const active = element.getAnimations({ subtree: !!pseudo }).find(animation =>
        animation.id === id && animation.effect instanceof KeyframeEffect && animation.effect.target === element);
      const effect = active?.effect;
      // Sample the CSS destination even when a previous hover or press is mid-flight.
      const current = style.getPropertyValue(property);
      if (effect instanceof KeyframeEffect) effect.target = null;
      const next = style.getPropertyValue(property);
      if (effect instanceof KeyframeEffect) effect.target = element;
      const before = previous.get(id);
      previous.set(id, next);
      if (!before || before === next || !ms) continue;
      if (property === "background-size" && next !== "100% 100%") continue;
      const key = property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
      const spec = property === "background-size" ? configOf(element.closest<HTMLElement>("dext-ui-steps")).update : undefined;
      playMotion(element, id, [{ [key]: active ? current : before }, { [key]: next }], ms, { spec, ease, pseudo });
    }
  }
}
