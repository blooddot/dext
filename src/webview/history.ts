import "../platform/browser/webviewValidation.js";
import "./historyFork.js";
import "./diagrams.js";
import { bindOutputSelection } from "../features/conversations/browser/outputSelection.js";
import { loadUiKit } from "../platform/browser/ui/loadUiKit.js";
import type { HistorySearchHit } from "../features/conversations/contracts/history.js";
import { domUiAdapter } from "../platform/browser/ui/domUiAdapter.js";
import { ui } from "../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../shared/ui/components/pageControls.js";

bindOutputSelection(document);

/** Snippets include user and agent text. Only the matched range gets markup. */
function historyMatches(hits: readonly HistorySearchHit[], needle: string, select: (turnId: string) => void): HTMLElement {
  const adapter = domUiAdapter(document);
  const results = adapter.element("div", { class: "history-hits" }, []);
  const more = renderUiButton(adapter, ui.Button({ action: "more", label: "Show more matches" }));
  let count = 0;
  function append(): void {
    more.remove();
    for (const hit of hits.slice(count, count + 5)) {
      const text = hit.snippet;
      const index = text.toLocaleLowerCase().indexOf(needle);
      const end = index + needle.length;
      const parts = index < 0 ? [text] : [
        text.slice(0, index), adapter.element("mark", {}, [text.slice(index, end)]), text.slice(end)
      ];
      const match = ui.Button({ action: "reveal", label: "Turn " + hit.number, description: text });
      const button = renderUiButton(adapter, match, { class: "history-hit" }, [
        adapter.element("strong", {}, [match.label]), adapter.element("span", {}, parts)
      ]);
      button.addEventListener("click", () => select(hit.turnId));
      results.append(button);
      count++;
    }
    if (count < hits.length) results.append(more);
  }
  more.addEventListener("click", append);
  append();
  return results;
}

// Reuse the UI Kit's Monaco bundle only for transcripts that actually contain a diff.
function loadDiffEditors(root: HTMLElement): void {
  if (root.querySelector("dext-ui-diff") && !customElements.get("dext-ui-diff")) {
    void loadUiKit().catch(error => console.warn("Showing the original patch", error));
  }
}

Object.assign(window, { dextHistoryMatches: historyMatches, dextLoadDiffEditors: loadDiffEditors });
