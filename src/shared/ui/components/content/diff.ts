import type { UiNode } from "../../contracts/uiView.js";
import type { UiRenderAdapter } from "../../rendering/renderAdapter.js";

type LineKind = "meta" | "context" | "remove" | "add" | "note";

function patchLines(patch: string): { text: string; kind: LineKind }[] {
  const lines = patch.split("\n");
  let remaining = 0;
  let fileHeaderEnd = -1;
  return lines.map((text, index) => {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text);
    if (hunk) remaining = Number(hunk[1] ?? 1) + Number(hunk[2] ?? 1);
    // Inside a hunk, "--- " and "+++ " may be removed and added source text.
    if (!remaining && text.startsWith("--- ") && lines[index + 1]?.startsWith("+++ ")) fileHeaderEnd = index + 1;
    let kind: LineKind = "meta";
    if (index > fileHeaderEnd) {
      if (text.startsWith("-")) kind = "remove";
      else if (text.startsWith("+")) kind = "add";
      else if (text.startsWith(" ") || !text) kind = "context";
      else if (text.startsWith("\\ ")) kind = "note";
    }
    if (remaining && kind !== "meta" && kind !== "note") remaining = Math.max(0, remaining - (kind === "context" ? 2 : 1));
    return { text, kind };
  });
}

function splitPatch<E>({ element }: UiRenderAdapter<E>, label: string, lines: ReturnType<typeof patchLines>): E {
  const rows: E[] = [];
  const removed: string[] = [];
  const added: string[] = [];
  function cell(kind: LineKind, text: string | undefined): E {
    return element("td", { "data-diff-line": text === undefined ? "empty" : kind }, [text ?? ""]);
  }
  function flushChanges(): void {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push(element("tr", {}, [cell("remove", removed[i]), cell("add", added[i])]));
    }
    removed.length = added.length = 0;
  }
  for (const [index, { kind, text }] of lines.entries()) {
    if (kind === "remove") {
      if (added.length) flushChanges();
      removed.push(text);
    } else if (kind === "add") {
      added.push(text);
    } else if (kind === "note" && (added.length || removed.length)) {
      const side = added.length ? added : removed;
      side[side.length - 1] += "\n" + text;
    } else {
      flushChanges();
      if (kind === "context") {
        if (text || index < lines.length - 1) rows.push(element("tr", {}, [cell(kind, text), cell(kind, text)]));
      } else {
        rows.push(element("tr", {}, [element("td", { colspan: "2", "data-diff-line": "meta" }, [text])]));
      }
    }
  }
  flushChanges();
  return element("div", { "data-diff-split": true, tabindex: "0", role: "region", "aria-label": label }, [
    element("table", { "aria-label": label }, [
      element("thead", {}, [element("tr", {}, ["Before", "After"].map(title => element("th", { scope: "col" }, [title])))]),
      element("tbody", {}, rows)
    ])
  ]);
}

export function Diff<E>(adapter: UiRenderAdapter<E>, { label, patch, mode }: Extract<UiNode, { type: "Diff" }>): E {
  const { element } = adapter;
  const lines = patchLines(patch);
  const view = mode === "side-by-side" ? splitPatch(adapter, label, lines) : element("pre", { tabindex: "0" }, [
    element("span", { "data-diff": true }, lines.flatMap(({ text, kind }, index) => {
      const row = element("span", { "data-diff-line": kind }, [text]);
      return index ? ["\n", row] : [row];
    }))
  ]);
  return element("figure", { "data-ui": "transcript" }, [element("figcaption", {}, [label]), view]);
}
