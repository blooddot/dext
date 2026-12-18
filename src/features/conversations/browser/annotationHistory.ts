import type { ImageMark } from "./imageAnnotation.js";

interface AnnotationEdit {
  undo(): void;
  redo(): void;
}

const MAX_EDITS = 100;
const NOTE_EDIT_INTERVAL_MS = 500;
const NOTE_SAVE_INTERVAL_MS = 1000;

/** Undo and redo for one annotator tab, including notes that are rebuilt after a change. */
export class AnnotationHistory {
  private readonly past: AnnotationEdit[] = [];
  private readonly future: AnnotationEdit[] = [];
  private readonly notes = new WeakMap<HTMLTextAreaElement, ImageMark>();
  private activeNoteEdit: { mark: ImageMark; value: string; updatedAt: number } | undefined;
  private readonly pendingNotes = new Map<ImageMark, string>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly persist: () => void) {}

  bindPage(page: HTMLElement, signal: AbortSignal, update: () => void, canEdit: () => boolean): void {
    signal.addEventListener("abort", () => this.flushNote(), { once: true });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.flushNote();
    }, { signal });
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

  bindNote(note: HTMLTextAreaElement, mark: ImageMark): void {
    this.notes.set(note, mark);
    note.addEventListener("blur", () => {
      if (this.activeNoteEdit?.mark === mark) this.activeNoteEdit = undefined;
      this.flushNote();
    });
    const editNote = (event: Event): void => {
      // Chromium can deliver the final input before compositionend.
      if ("isComposing" in event && event.isComposing) return;
      const value = note.value;
      if (mark.note === value) return;
      if (!this.pendingNotes.has(mark)) this.pendingNotes.set(mark, mark.note);
      const now = performance.now();
      const active = this.activeNoteEdit;
      if (active?.mark === mark && now - active.updatedAt < NOTE_EDIT_INTERVAL_MS) {
        active.value = value;
        active.updatedAt = now;
        mark.note = active.value;
      } else {
        const before = mark.note;
        const next = { mark, value, updatedAt: now };
        this.apply({ undo: () => { mark.note = before; }, redo: () => { mark.note = next.value; } });
        this.activeNoteEdit = next;
      }
      if (this.pendingNotes.get(mark) === value) this.pendingNotes.delete(mark);
      if (this.pendingNotes.size) {
        this.saveTimer ??= setTimeout(() => this.saveNow(), NOTE_SAVE_INTERVAL_MS);
      } else {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
      }
    };
    note.addEventListener("input", editNote);
    note.addEventListener("compositionend", editNote);
  }

  flushNote(): void {
    if (this.saveTimer !== undefined) this.saveNow();
  }

  /** A mark change or undo already includes the latest note in its snapshot. */
  saveNow(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.pendingNotes.clear();
    this.persist();
  }

  apply(edit: AnnotationEdit): void {
    edit.redo();
    this.activeNoteEdit = undefined;
    this.future.length = 0;
    this.past.push(edit);
    if (this.past.length > MAX_EDITS) this.past.shift();
  }
}
