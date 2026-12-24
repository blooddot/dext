import { packCheckState, togglePack } from "./skillSelection.js";
import { MAX_SELECTED_SKILLS } from "../domain/agentSelection.js";
import { MAX_SELECTED_RULES } from "../../dextApi/contracts/rule.js";
import { renderMenuAction } from "../../../shared/ui/components/pageControls.js";
import { MenuItem } from "../../../shared/ui/components/navigation/navigationComponents.js";
import { renderFeedback } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { TraceIcon, TraceTitle } from "../../../shared/ui/components/content/traceComponents.js";
import type { ComponentAttributes } from "../../../shared/ui/rendering/renderAdapter.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";

export function composerMenuItem(
  attributes: ComponentAttributes, children: HTMLElement[], onClick: (event: MouseEvent) => void
): HTMLButtonElement {
  const button = MenuItem(domUiAdapter(document), { class: "composer-menu-option", ...attributes }, children) as HTMLButtonElement;
  button.addEventListener("click", onClick);
  return button;
}

export function composerMenuChoice(
  label: string, checked: boolean | "mixed", role: "menuitemradio" | "menuitemcheckbox",
  attributes: ComponentAttributes, onClick: (event: MouseEvent) => void,
  options: { leading?: string; checkFirst?: boolean; hint?: string } = {}
): HTMLButtonElement {
  const button = renderMenuAction(domUiAdapter(document), {
    label, action: String(attributes["data-value"] ?? label), checked,
    icon: options.leading, description: options.hint
  }, { role, class: "composer-menu-option", tabindex: "-1", ...attributes }, options.checkFirst) as HTMLButtonElement;
  button.addEventListener("click", onClick);
  return button;
}

export function composerMenuCategory(title: string, value: string, open: (event: MouseEvent) => void): HTMLButtonElement {
  const adapter = domUiAdapter(document);
  return composerMenuItem({ class: "composer-menu-option composer-menu-category" }, [
    TraceTitle(adapter, [title]), TraceTitle(adapter, [value], { class: "composer-menu-category-value" }), TraceIcon(adapter, "chevron-right")
  ], open);
}

export function composerMenuEmpty(text: string): HTMLElement {
  return renderFeedback(domUiAdapter(document), ui.Empty({ text }), { class: "composer-menu-empty" }, "div");
}

interface PackItem {
  id: string;
  title: string;
  hint: string;
  available?: boolean;
}

interface PackGroup {
  packId?: string;
  name: string;
  items: PackItem[];
}

const collapsedPacks = new Set<string>();

/** The disclosure and selection are separate menu items, including for a
 * pack with no available variant. Hidden children leave keyboard navigation. */
export function appendPackRows(
  menu: HTMLElement, kind: "skill" | "rule", groups: PackGroup[], selected: readonly string[],
  submit: (ids: string[]) => void
): void {
  const limit = kind === "skill" ? MAX_SELECTED_SKILLS : MAX_SELECTED_RULES;
  for (const group of groups) {
    const rows = group.items.map((item) => {
      const checked = selected.includes(item.id);
      return composerMenuChoice(item.title, checked, "menuitemcheckbox", {
        class: "composer-menu-option composer-skill-option", "data-level": group.packId ? "1" : "0",
        "data-value": `${kind}:${item.id}`, title: item.hint || item.title,
        disabled: !checked && (item.available === false || selected.length >= limit)
      }, () => submit(togglePack(selected, [item.id], !checked, limit)), { checkFirst: true, hint: item.hint });
    });
    if (group.packId) {
      const key = `${kind}:${group.packId}`;
      const ids = group.items.filter((item) => item.available !== false).map((item) => item.id);
      const check = packCheckState(ids, selected);
      const icon = TraceIcon(domUiAdapter(document), "chevron-down");
      const disclosure = composerMenuItem({
        class: "composer-menu-option composer-pack-disclosure", "data-value": `toggle:${group.packId}`
      }, [icon], () => {
        if (collapsedPacks.has(key)) collapsedPacks.delete(key);
        else collapsedPacks.add(key);
        updateDisclosure();
      });
      function updateDisclosure(): void {
        const collapsed = collapsedPacks.has(key);
        disclosure.setAttribute("aria-expanded", String(!collapsed));
        disclosure.title = `${collapsed ? "Expand" : "Collapse"} ${group.name}`;
        disclosure.setAttribute("aria-label", disclosure.title);
        icon.className = `codicon codicon-chevron-${collapsed ? "right" : "down"}`;
        for (const row of rows) row.hidden = collapsed;
      }
      updateDisclosure();
      const count = group.items.length;
      const exceedsLimit = check !== "checked" && new Set([...selected, ...ids]).size > limit;
      const checked = check === "mixed" ? "mixed" : check === "checked";
      menu.append(disclosure, composerMenuChoice(group.name, checked, "menuitemcheckbox", {
        class: "composer-menu-option composer-skill-option composer-skill-pack",
        "data-level": "0", "data-value": `pack:${group.packId}`, disabled: !ids.length || exceedsLimit,
        title: exceedsLimit ? `Select up to ${limit} ${kind}s per conversation`
          : `${check === "checked" ? "Clear" : "Select"} all available ${kind}s in ${group.name}`
      }, () => submit(togglePack(selected, ids, check !== "checked", limit)),
      { checkFirst: true, hint: `${count} ${kind}${count === 1 ? "" : "s"}` }));
    }
    menu.append(...rows);
  }
}
