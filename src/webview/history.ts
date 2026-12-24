import "../platform/browser/webviewValidation.js";
import "./historyFork.js";
import type { HistorySearchHit } from "../features/conversations/contracts/history.js";
import { domUiAdapter } from "../platform/browser/domUiAdapter.js";
import { Button } from "../shared/lib/ui/input/nativeControls.js";

/** Snippets include user and agent text. Only the matched range gets markup. */
function historyMatches(hits: readonly HistorySearchHit[], needle: string, select: (turnId: string) => void): HTMLElement {
  const adapter = domUiAdapter(document);
  const results = adapter.element("div", { class: "history-hits" }, []);
  const more = Button(adapter, {}, ["Show more matches"]);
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
      const button = Button(adapter, { class: "history-hit", title: text }, [
        adapter.element("strong", {}, ["Turn " + hit.number]), adapter.element("span", {}, parts)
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

Object.assign(window, { dextHistoryMatches: historyMatches });
