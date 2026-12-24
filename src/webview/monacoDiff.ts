import { domUiAdapter } from "../platform/browser/ui/domUiAdapter.js";
import { parseUnifiedDiff, type DiffBlock } from "../shared/lib/unifiedDiff.js";
import { ui } from "../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../shared/ui/components/pageControls.js";
import { DiffEditor } from "./monacoEnvironment.js";

interface Hunk {
  path: string;
  block: DiffBlock;
  editor?: ReturnType<typeof DiffEditor>;
}

class MonacoDiff extends HTMLElement {
  private readonly hunks = new Map<Element, Hunk>();
  private readonly visible = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const hunk = this.hunks.get(target);
      if (!hunk || !(target instanceof HTMLElement)) continue;
      if (isIntersecting) this.mount(target, hunk);
      else this.release(hunk);
    }
  }, { rootMargin: "160px" });

  private mount(target: HTMLElement, hunk: Hunk) {
    return hunk.editor ??= DiffEditor(target, hunk.path, hunk.block, this.dataset.mode === "side-by-side");
  }

  private release(hunk: Hunk): void {
    hunk.editor?.dispose();
    delete hunk.editor;
  }

  disconnectedCallback(): void {
    this.visible.disconnect();
    for (const hunk of this.hunks.values()) this.release(hunk);
  }

  connectedCallback(): void {
    if (!this.hunks.size) this.render();
    for (const target of this.hunks.keys()) this.visible.observe(target);
  }

  private render(): void {
    const label = this.querySelector("strong");
    const source = this.querySelector("pre");
    if (!label || !source) return;
    label.title = label.textContent;
    const files = parseUnifiedDiff(source.textContent, label.textContent);
    if (!files.length) return;

    const adapter = domUiAdapter(this.ownerDocument);
    const { element } = adapter;
    const button = (icon: string, label: string) =>
      renderUiButton(adapter, ui.Button({ action: icon, icon, label, iconOnly: true }));
    const changes: { target: HTMLElement; hunk: Hunk; change: DiffBlock["changes"][number] }[] = [];
    let added = 0, removed = 0;
    const content = element("div", { class: "diff-files" }, []);
    for (const { path, blocks } of files) {
      if (files.length > 1 || path !== label.textContent) content.append(element("div", { class: "diff-path" }, [path]));
      let end: number | undefined;
      for (const block of blocks) {
        const start = block.originalStart + (block.original.length ? 0 : 1);
        if (end !== undefined && start > end) {
          const gap = start - end;
          content.append(element("div", { class: "diff-gap" }, [gap + (gap === 1 ? " line omitted" : " lines omitted")]));
        }
        end = start + block.original.length;
        const target = element("div", { class: "diff-hunk" }, []);
        target.style.height = Math.min(420, 12 + 20 * Math.max(block.original.length, block.modified.length)) + "px";
        const hunk = { path, block };
        this.hunks.set(target, hunk);
        for (const change of block.changes) {
          changes.push({ target, hunk, change });
          added += change.added;
          removed += change.removed;
        }
        content.append(target);
        if (block.noNewline) {
          const side = block.noNewline === "both" ? "" : " (" + block.noNewline + ")";
          content.append(element("div", { class: "diff-gap" }, ["No newline at end of file" + side]));
        }
      }
    }
    const bar = element("div", { class: "diff-header" }, [label,
      element("span", { class: "diff-added" }, ["+" + added]),
      element("span", { class: "diff-removed" }, ["−" + removed])
    ]);
    if (changes.length) {
      let current = 0;
      const count = element("span", { "aria-live": "polite" }, ["1/" + changes.length]);
      const navigate = (step: number) => {
        changes[current]!.hunk.editor?.clearHighlight();
        current = (current + step + changes.length) % changes.length;
        const { target, hunk, change } = changes[current]!;
        this.mount(target, hunk).reveal(change);
        target.scrollIntoView({ block: "nearest" });
        count.textContent = (current + 1) + "/" + changes.length;
      };
      const previous = button("arrow-up", "Previous change");
      const next = button("arrow-down", "Next change");
      previous.onclick = () => navigate(-1);
      next.onclick = () => navigate(1);
      bar.append(previous, count, next);
    }
    const toggle = button("split-horizontal", "Side by side");
    toggle.ariaPressed = String(this.dataset.mode === "side-by-side");
    toggle.onclick = () => {
      const split = this.dataset.mode !== "side-by-side";
      this.dataset.mode = split ? "side-by-side" : "inline";
      toggle.ariaPressed = String(split);
      for (const hunk of this.hunks.values()) hunk.editor?.setSplit(split);
    };
    bar.append(toggle);
    this.replaceChildren(bar, content);
  }
}

customElements.define("dext-ui-diff", MonacoDiff);
