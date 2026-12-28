import type { UiRenderAdapter } from "../../../shared/ui/rendering/renderAdapter.js";
import { renderFeedback } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderTextControl, renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { imageBoxToDisplay, type DisplayRect, type ImageMark } from "./imageAnnotation.js";

const POINT_SIZE = 18;
const BADGE_HEIGHT = 22;

export function place(element: HTMLElement, left: number, top: number, width: number, height: number): void {
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  element.style.width = `${Math.max(width, 0)}px`;
  element.style.height = `${Math.max(height, 0)}px`;
}

function numberBadge(adapter: UiRenderAdapter<HTMLElement>, index: number): HTMLElement {
  return renderFeedback(adapter, ui.Badge({ text: String(index + 1) }), { class: "image-annotator-index" });
}

/** Images and paused frames use the same pixel coordinates and numbered overlay. */
export function annotationMarks(
  adapter: UiRenderAdapter<HTMLElement>, marks: readonly ImageMark[],
  display: DisplayRect | undefined, natural: { width: number; height: number }
): HTMLElement[] {
  return marks.map((mark, index) => {
    const node = adapter.element("div", {
      class: `image-annotator-mark image-annotator-${mark.kind}`, "data-index": String(index)
    }, [numberBadge(adapter, index)]);
    if (!display) return node;
    if (mark.kind === "region") {
      const rect = imageBoxToDisplay(display, natural, mark.box);
      place(node, rect.left, rect.top, rect.width, rect.height);
      node.classList.toggle("image-annotator-badge-inside", rect.top < BADGE_HEIGHT);
    } else {
      const rect = imageBoxToDisplay(display, natural, { ...mark.point, width: 0, height: 0 });
      place(node, rect.left - POINT_SIZE / 2, rect.top - POINT_SIZE / 2, POINT_SIZE, POINT_SIZE);
    }
    return node;
  });
}

export function annotationRow(
  adapter: UiRenderAdapter<HTMLElement>, mark: ImageMark, index: number, timecode?: string
) {
  const position = mark.kind === "region"
    ? `${mark.box.width}×${mark.box.height} at ${mark.box.x},${mark.box.y}`
    : `point ${mark.point.x},${mark.point.y}`;
  const label = adapter.element("span", { class: "image-annotator-row-label" }, [position]);
  const remove = renderUiButton(adapter, ui.Button({ action: "remove", label: `Remove annotation ${index + 1}`, iconOnly: true, icon: "close" }),
    { class: "image-annotator-remove" }, ["×"]);
  const note = renderTextControl(adapter, ui.Textarea({
    name: "note", label: `${timecode ? timecode + " annotation" : "Annotation"} ${index + 1} note`, defaultValue: mark.note,
    placeholder: timecode ? "What happens here?" : "What changes here?"
  }), { class: "ui-dialog-input", rows: "1" }) as HTMLTextAreaElement;
  bindNoteComposition(note);
  const row = adapter.element("div", { class: "image-annotator-row" }, [numberBadge(adapter, index), label, remove, note]);
  return { row, note, remove };
}

function bindNoteComposition(note: HTMLTextAreaElement): void {
  // The first IME key can precede compositionstart and the release of the
  // candidate key can follow compositionend. Keep both out of VS Code's window
  // handlers without preventing the native textarea or IME from handling them.
  let imeCode: string | undefined;
  note.addEventListener("keydown", (event) => {
    if (!event.isComposing && event.key !== "Process" && event.keyCode !== 229) return;
    imeCode = event.code;
    event.stopPropagation();
  });
  note.addEventListener("keyup", (event) => {
    if (event.isComposing || event.code === imeCode) event.stopPropagation();
    if (event.code === imeCode) imeCode = undefined;
  });

  // Wrapped pinyin can occupy more lines than the committed text. Keep the
  // space already painted without measuring layout on every input event.
  let observer: ResizeObserver | undefined;
  note.addEventListener("compositionstart", () => {
    if (observer) return;
    observer = new ResizeObserver(([entry]) => {
      const height = entry?.borderBoxSize[0]?.blockSize;
      if (height) note.style.minHeight = `${height}px`;
    });
    observer.observe(note);
  });
  function releaseHeight(): void {
    observer?.disconnect();
    observer = undefined;
    note.style.minHeight = "";
  }
  note.addEventListener("beforeinput", (event) => {
    if (!event.isComposing && event.inputType.startsWith("delete")) releaseHeight();
  });
  note.addEventListener("blur", () => {
    imeCode = undefined;
    releaseHeight();
  });
}
