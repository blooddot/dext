import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { Toolbar } from "../../../shared/ui/components/layout/layoutComponents.js";
import { renderTextControl, renderUiButton } from "../../../shared/ui/components/pageControls.js";

interface ConversationFindOptions {
  panel: HTMLElement;
  search(sessionId: string, query: string): void;
  reveal(turnId: string): HTMLElement | undefined;
}

/** Search by exchange. Only the selected hit needs its full answer mounted. */
export function createConversationFind(options: ConversationFindOptions) {
  const adapter = domUiAdapter(document);
  const input = renderTextControl(adapter, ui.SearchInput({
    name: "query", label: "Find in conversation", placeholder: "Find in conversation", required: false
  }), { class: "history-search", maxlength: "1024" }) as HTMLInputElement;
  const status = adapter.element("span", { role: "status", "aria-live": "polite" }, []);
  const button = (action: string, icon: string, label: string) =>
    renderUiButton(adapter, ui.Button({ action, icon, label, iconOnly: true }), { class: "icon-button" }) as HTMLButtonElement;
  const previous = button("previous", "arrow-up", "Previous matching turn (Shift+Enter)");
  const next = button("next", "arrow-down", "Next matching turn (Enter)");
  const dismiss = button("close", "close", "Close (Escape)");
  const bar = Toolbar(adapter, "Find in conversation", { class: "conversation-find", hidden: true },
    [input, status, previous, next, dismiss]);
  options.panel.prepend(bar);

  let sessionId: string | undefined;
  let origin: HTMLElement | undefined;
  let timer: number | undefined;
  let hits: string[] = [];
  let index = 0;

  function reset(): void {
    window.clearTimeout(timer);
    CSS.highlights.delete("history-hit");
    hits = [];
    index = 0;
    status.textContent = "";
    previous.disabled = next.disabled = true;
  }

  function close(restoreFocus = false): void {
    reset();
    bar.hidden = true;
    sessionId = undefined;
    if (restoreFocus) origin?.focus({ preventScroll: true });
    origin = undefined;
  }

  function search(): void {
    reset();
    const query = input.value.trim();
    if (!query) return;
    status.textContent = "…";
    timer = window.setTimeout(() => {
      if (sessionId) options.search(sessionId, query);
    }, 120);
  }

  function open(id: string): void {
    if (bar.hidden) {
      origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      sessionId = id;
      bar.hidden = false;
      search();
    }
    input.focus();
    input.select();
  }

  function highlight(id: string, row: HTMLElement): void {
    if (hits[index] !== id || !row.isConnected) return;
    const query = input.value.trim().toLocaleLowerCase();
    if (!query) return;
    const ranges = new Highlight();
    for (const area of row.querySelectorAll(".output-turn-title, .turn-output-body")) {
      const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = node.textContent ?? "";
        const lower = text.toLocaleLowerCase();
        for (let offset = lower.indexOf(query); offset >= 0 && offset + query.length <= text.length;
          offset = lower.indexOf(query, offset + query.length)) {
          if (!node.parentElement?.getClientRects().length) break;
          const range = new Range();
          range.setStart(node, offset);
          range.setEnd(node, offset + query.length);
          ranges.add(range);
        }
      }
    }
    CSS.highlights.set("history-hit", ranges);
    const first = ranges.values().next().value;
    if (first instanceof Range) {
      const viewport = row.closest<HTMLElement>("#result-body");
      if (viewport) viewport.scrollTop += first.getBoundingClientRect().top - viewport.getBoundingClientRect().top - viewport.clientHeight / 3;
    }
  }

  function move(direction: number): void {
    if (!hits.length) return;
    index = (index + direction + hits.length) % hits.length;
    status.textContent = `${index + 1}/${hits.length}`;
    const id = hits[index]!;
    const row = options.reveal(id);
    if (row) highlight(id, row);
  }

  function accept(id: string, query: string, turnIds: string[]): void {
    if (id !== sessionId || query !== input.value.trim()) return;
    hits = turnIds;
    previous.disabled = next.disabled = hits.length < 2;
    if (hits.length) move(0);
    else status.textContent = "0/0";
  }

  input.addEventListener("input", search);
  bar.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape") close(true);
    else if (event.key === "Enter" && event.target === input) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  previous.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  dismiss.addEventListener("click", () => close(true));
  return { open, close, accept, highlight };
}
