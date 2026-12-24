import type { UiRenderAdapter } from "../../../shared/lib/ui/renderAdapter.js";
import { Badge } from "../../../shared/lib/ui/feedback/feedbackComponents.js";
import { Textarea } from "../../../shared/lib/ui/input/formComponents.js";
import { Button } from "../../../shared/lib/ui/input/nativeControls.js";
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
  return Badge(adapter, String(index + 1), { class: "image-annotator-index" });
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
  const remove = Button(adapter, { class: "image-annotator-remove", "aria-label": `Remove annotation ${index + 1}` }, ["×"]);
  const note = Textarea(adapter, {
    class: "ui-dialog-input", rows: "1", placeholder: timecode ? "What happens here?" : "What changes here?",
    "aria-label": `${timecode ? timecode + " annotation" : "Annotation"} ${index + 1} note`
  }, mark.note) as HTMLTextAreaElement;
  const row = adapter.element("div", { class: "image-annotator-row" }, [numberBadge(adapter, index), label, remove, note]);
  return { row, note, remove };
}
