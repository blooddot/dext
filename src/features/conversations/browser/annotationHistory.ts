import type { ImageMark } from "./imageAnnotation.js";

interface AnnotationEdit {
  undo(): void;
  redo(): void;
}

const MAX_EDITS = 100;
const NOTE_EDIT_INTERVAL_MS = 500;

/** Undo and redo for one annotator tab, including notes that are rebuilt after a change. */
export class AnnotationHistory {
  private readonly past: AnnotationEdit[] = [];
  private readonly future: AnnotationEdit[] = [];
  private readonly notes = new WeakMap<HTMLTextAreaElement, ImageMark>();
  private activeNoteEdit: { mark: ImageMark; value: string; updatedAt: number } | undefined;

  bindShortcuts(page: HTMLElement, signal: AbortSignal, update: () => void, canEdit: () => boolean): void {
    document.addEventListener("keydown", (event) => {
      if (!page.isConnected || event.defaultPrevented || event.isComposing || event.altKey
        || event.ctrlKey === event.metaKey || event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      // VS Code forwards unhandled keys from the Webview window to the workbench.
      event.stopPropagation();
      if (!canEdit()) return;

      const [from, to] = event.shiftKey ? [this.future, this.past] : [this.past, this.future];
      const edit = from.pop();
      if (!edit) return;
      this.activeNoteEdit = undefined;
      const focused = document.activeElement;
      const mark = focused instanceof HTMLTextAreaElement ? this.notes.get(focused) : undefined;
      if (event.shiftKey) edit.redo();
      else edit.undo();
      to.push(edit);
      update();

      if (focused instanceof HTMLTextAreaElement && mark && !focused.isConnected) {
        const note = Array.from(page.querySelectorAll("textarea")).find((field) => this.notes.get(field) === mark);
        note?.focus({ preventScroll: true });
        note?.setSelectionRange(focused.selectionStart, focused.selectionEnd);
      }
    }, { signal });
  }

  bindNote(note: HTMLTextAreaElement, mark: ImageMark, save: () => void): void {
    this.notes.set(note, mark);
    note.addEventListener("blur", () => {
      if (this.activeNoteEdit?.mark === mark) this.activeNoteEdit = undefined;
    });
    note.addEventListener("input", (event) => {
      if (mark.note === note.value) return;
      const now = performance.now();
      const active = this.activeNoteEdit;
      if (active?.mark === mark && (now - active.updatedAt < NOTE_EDIT_INTERVAL_MS || (event instanceof InputEvent && event.isComposing))) {
        active.value = note.value;
        active.updatedAt = now;
        mark.note = active.value;
      } else {
        const before = mark.note;
        const next = { mark, value: note.value, updatedAt: now };
        this.apply({ undo: () => { mark.note = before; }, redo: () => { mark.note = next.value; } });
        this.activeNoteEdit = next;
      }
      save();
    });
  }

  apply(edit: AnnotationEdit): void {
    edit.redo();
    this.activeNoteEdit = undefined;
    this.future.length = 0;
    this.past.push(edit);
    if (this.past.length > MAX_EDITS) this.past.shift();
  }
}
