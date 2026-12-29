import { dragDrawer, fadePage, prepareMotion, registerMotion, switchPanel } from "./motion.js";
import { registerToasts } from "./toast.js";

let nextTabGroup = 0;

/** Both History HTML and live DOM contain the same markup. Assign unique ARIA
 * references when a group joins this document, including restored fragments. */
export function registerUiNavigation(): void {
  if (customElements.get("dext-ui-tabs")) return;
  customElements.define("dext-ui-steps", class extends HTMLElement {
    private frame = 0;
    private readonly observer = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(this.frame);
      if (!entry?.contentRect.width) return;
      // A Range measures the actual font, including mixed CJK/Latin and wrapped lines.
      const labels = this.querySelectorAll(".step-label");
      const range = this.ownerDocument.createRange();
      let widest = 0;
      for (const label of labels) {
        range.selectNodeContents(label);
        const width = Array.from(range.getClientRects()).reduce((sum, rect) => sum + rect.width, 0);
        widest = Math.max(widest, width);
      }
      // Permit balanced two-line labels before switching the entire sequence.
      const needed = Math.max(72, Math.min(176, Math.ceil(widest * 0.85) + 8)) * labels.length;
      const vertical = entry.contentRect.width < needed;
      // Changing direction changes the height of this same observed box.
      if (vertical !== this.hasAttribute("data-vertical")) {
        this.frame = requestAnimationFrame(() => this.toggleAttribute("data-vertical", vertical));
      }
    });
    connectedCallback(): void {
      if (this.dataset.orientation === "auto") this.observer.observe(this);
    }
    disconnectedCallback(): void { cancelAnimationFrame(this.frame); this.observer.disconnect(); }
  });
  registerToasts();
  registerMotion();
  customElements.define("dext-ui-pages", class extends HTMLElement {
    private events?: AbortController;
    private stopFade: (() => void) | undefined;
    connectedCallback(): void {
      const nav = this.querySelector<HTMLElement>(":scope > nav");
      if (!nav) return;
      const pages = [...this.querySelectorAll<HTMLElement>(":scope > [data-ui-page]")];
      const [previous, next] = nav.querySelectorAll("button");
      const status = nav.querySelector("span");
      const remote = this.dataset.pageCount !== undefined;
      let count = remote ? Number(this.dataset.pageCount) : pages.length;
      if (!status || !previous || !next || (!remote && count < 2)) return;
      let current = remote ? Number(this.dataset.pageCurrent) - 1 : Math.max(0, pages.findIndex(page => !page.hidden));
      const show = (index: number): void => {
        if (remote) {
          count = Number(this.dataset.pageCount);
          nav.hidden = count <= 1;
        }
        if (index < 0 || index >= Math.max(1, count) || (!remote && index === current)) return;
        if (remote) this.dataset.pageCurrent = String(index + 1);
        else {
          pages[current]!.hidden = true;
          pages[index]!.hidden = false;
        }
        if (index !== current) {
          this.stopFade?.();
          this.stopFade = fadePage(pages[remote ? 0 : index]!);
        }
        current = index;
        status.textContent = `${current + 1} / ${count}`;
        const focused = document.activeElement;
        previous.disabled = current === 0;
        next.disabled = current >= count - 1;
        if (focused === previous && previous.disabled) next.focus();
        if (focused === next && next.disabled) previous.focus();
      };
      const request = (index: number): void => {
        if (this.dispatchEvent(new CustomEvent("ui-select", { detail: index, cancelable: true })) && !remote) show(index);
      };
      previous.onclick = () => request(current - 1);
      next.onclick = () => request(current + 1);
      this.events = new AbortController();
      const { signal } = this.events;
      this.addEventListener("ui-set", event => {
        if (event instanceof CustomEvent && typeof event.detail === "number") show(event.detail);
      }, { signal });
      pages.forEach((page, index) => page.addEventListener("ui-reveal", () => show(index), { signal }));
    }
    disconnectedCallback(): void { this.events?.abort(); this.stopFade?.(); }
  });
  customElements.define("dext-ui-overlay", class extends HTMLElement {
    private stopDrag: (() => void) | undefined;
    disconnectedCallback(): void { this.stopDrag?.(); this.stopDrag = undefined; }
    connectedCallback(): void {
      const trigger = this.querySelector<HTMLButtonElement>(":scope > button");
      const panel = this.querySelector<HTMLElement>(":scope > [popover]");
      const close = panel?.querySelector("header > button");
      if (!trigger || !panel || !(close instanceof HTMLButtonElement)) return;
      trigger.popoverTargetElement = panel;
      close.popoverTargetElement = panel;
      close.popoverTargetAction = "hide";
      close.autofocus = true;
      const grip = panel.querySelector<HTMLElement>(":scope > header > [data-drag-handle]");
      panel.ontoggle = () => {
        const open = panel.matches(":popover-open");
        trigger.setAttribute("aria-expanded", String(open));
        this.stopDrag?.();
        this.stopDrag = open && grip ? dragDrawer(panel, grip) : undefined;
      };
    }
  });
  customElements.define("dext-ui-tabs", class extends HTMLElement {
    private stopMotion: (() => void) | undefined;
    disconnectedCallback(): void { this.stopMotion?.(); this.stopMotion = undefined; }
    connectedCallback(): void {
      if (this.dataset.bound) return;
      const list = this.querySelector<HTMLElement>(":scope > [role=tablist]");
      if (!list) return;
      this.dataset.bound = "true";
      if (this.dataset.motion === "shared") prepareMotion(this);
      const id = "ui-tabs-" + ++nextTabGroup;
      const tabs = [...list.querySelectorAll<HTMLButtonElement>(":scope > [role=tab]")];
      const panels = [...this.querySelectorAll<HTMLElement>(":scope > [role=tabpanel]")];
      const select = (selected: number): void => {
        const panel = panels[selected];
        if (!panel || !panel.hidden) return;
        this.stopMotion?.();
        this.stopMotion = switchPanel(this, panels.find(item => !item.hidden), panel, () => {
          tabs.forEach((tab, i) => {
            tab.tabIndex = i === selected ? 0 : -1;
            tab.setAttribute("aria-selected", String(i === selected));
            panels[i]!.hidden = i !== selected;
          });
        });
      };
      const request = (index: number): void => {
        if (tabs[index]?.getAttribute("aria-selected") === "true") return;
        if (this.dispatchEvent(new CustomEvent("ui-select", { detail: index, cancelable: true }))) select(index);
      };
      this.addEventListener("ui-set", event => {
        if (event instanceof CustomEvent && typeof event.detail === "number") select(event.detail);
      });
      tabs.forEach((tab, i) => {
        const panel = panels[i]!;
        tab.id = id + "-tab-" + i;
        panel.id = id + "-panel-" + i;
        tab.setAttribute("aria-controls", panel.id);
        panel.setAttribute("aria-labelledby", tab.id);
        tab.addEventListener("click", () => request(i));
        tab.addEventListener("keydown", event => {
          if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
          const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
            event.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length :
            event.key === "ArrowRight" ? (i + 1) % tabs.length : -1;
          if (target < 0) return;
          event.preventDefault();
          event.stopPropagation();
          request(target);
          tabs[target]!.focus();
        });
      });
    }
  });
  customElements.define("dext-ui-tooltip", class extends HTMLElement {
    connectedCallback(): void {
      const tip = this.querySelector<HTMLElement>("[role=tooltip]");
      if (!tip) return;
      const hide = (): void => {
        if (tip.matches(":popover-open")) tip.hidePopover();
      };
      const show = (): void => {
        if (!this.isConnected || tip.matches(":popover-open")) return;
        tip.showPopover();
        const rect = this.getBoundingClientRect();
        tip.style.left = Math.max(8, Math.min(rect.left, innerWidth - tip.offsetWidth - 8)) + "px";
        const top = rect.bottom + tip.offsetHeight + 8 <= innerHeight ? rect.bottom : rect.top - tip.offsetHeight;
        tip.style.top = Math.max(8, top) + "px";
      };
      this.onfocus = this.onmouseenter = show;
      this.onmouseleave = () => { if (!this.matches(":focus-visible")) hide(); };
      this.onblur = hide;
      this.onkeydown = event => {
        if (event.key !== "Escape" || !tip.matches(":popover-open")) return;
        hide();
        event.preventDefault();
        event.stopPropagation();
      };
    }
  });
}

export function revealUiField(field: HTMLElement): void {
  field.closest("form")?.querySelector<HTMLButtonElement>(".interaction-toggle[aria-expanded=false]")?.click();
  const ancestors: HTMLElement[] = [];
  for (let parent = field.parentElement; parent; parent = parent.parentElement) ancestors.push(parent);
  for (const parent of ancestors.reverse()) {
    if (parent.hidden && parent.hasAttribute("data-ui-page")) {
      parent.dispatchEvent(new Event("ui-reveal"));
    }
    if (parent.parentElement?.localName === "dext-ui-overlay" && !parent.matches(":popover-open") && parent.isConnected) {
      parent.parentElement.querySelector("button")?.click();
    }
    if (parent instanceof HTMLDetailsElement) parent.open = true;
    if (parent.hidden && parent.parentElement?.localName === "dext-ui-tabs") {
      const panels = parent.parentElement.querySelectorAll(":scope > [role=tabpanel]");
      const index = [...panels].indexOf(parent);
      if (index >= 0) parent.parentElement.dispatchEvent(new CustomEvent("ui-set", { detail: index }));
    }
  }
}
