import { renderTerminalText } from "../../../shared/ui/components/content/terminalOutput.js";
import { domUiAdapter } from "./domUiAdapter.js";

/** Retain completed lines between paints of an append-only terminal transcript. */
export class TerminalOutputStream {
  private completeLength = 0;
  private lastCompleteNode: ChildNode | null = null;

  constructor(private readonly code: HTMLElement) {}

  reset(): void {
    this.completeLength = 0;
    this.lastCompleteNode = null;
  }

  render(text: string, stableEnd?: number): void {
    const tail = text.slice(this.completeLength);
    if (tail.includes("\x1b")) {
      // ANSI state can cross lines and escape sequences can span chunks.
      this.reset();
      this.code.replaceChildren(this.fragment(text));
      return;
    }
    // A bare CR can rewrite the unfinished line.
    while (this.code.lastChild && this.code.lastChild !== this.lastCompleteNode) this.code.lastChild.remove();
    const end = stableEnd === undefined ? tail.lastIndexOf("\n") + 1 : Math.max(0, stableEnd - this.completeLength);
    if (end) {
      this.code.append(this.fragment(tail.slice(0, end)));
      this.completeLength += end;
      this.lastCompleteNode = this.code.lastChild;
    }
    if (end < tail.length) this.code.append(this.fragment(tail.slice(end)));
  }

  private fragment(text: string): DocumentFragment {
    const document = this.code.ownerDocument;
    const fragment = document.createDocumentFragment();
    for (const part of renderTerminalText(domUiAdapter(document), text)) fragment.append(part);
    return fragment;
  }
}
