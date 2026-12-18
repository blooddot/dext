import { afterEach, expect, it, vi } from "vitest";
import { AnnotationHistory } from "../src/features/conversations/browser/annotationHistory.js";
import type { ImageMark } from "../src/features/conversations/browser/imageAnnotation.js";

function noteEditor() {
  vi.useFakeTimers();
  const saved: string[] = [];
  const mark: ImageMark = { kind: "point", point: { x: 1, y: 2 }, note: "" };
  const history = new AnnotationHistory(() => saved.push(mark.note));
  const note = Object.assign(new EventTarget(), { value: "" });
  history.bindNote(note as HTMLTextAreaElement, mark);
  function input(value: string, isComposing = false): void {
    note.value = value;
    note.dispatchEvent(Object.assign(new Event("input"), { isComposing }));
  }
  return { history, mark, note, saved, input };
}

afterEach(() => {
  vi.useRealTimers();
});

it("updates the mark immediately and saves the latest text one second after the first change", () => {
  const { input, mark, saved } = noteEditor();
  input("c");
  vi.advanceTimersByTime(200);
  input("cd");
  expect(mark.note).toBe("cd");

  vi.advanceTimersByTime(799);
  expect(saved).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(saved).toEqual(["cd"]);
});

it("does not save while idle or when a repeated input has the same value", () => {
  const { input, note, saved } = noteEditor();
  vi.advanceTimersByTime(10000);
  expect(saved).toEqual([]);

  input("置灰");
  vi.advanceTimersByTime(1000);
  input("置灰");
  vi.advanceTimersByTime(10000);
  note.dispatchEvent(new Event("blur"));

  expect(saved).toEqual(["置灰"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels the pending save when the note returns to its saved value", () => {
  const { input, saved, history } = noteEditor();
  input("原文");
  vi.advanceTimersByTime(1000);
  input("原文修改");
  vi.advanceTimersByTime(600);
  input("原文");
  history.flushNote();
  vi.advanceTimersByTime(1000);

  expect(saved).toEqual(["原文"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("saves the latest note every second during continuous typing", () => {
  const { input, saved } = noteEditor();
  for (let index = 1; index <= 300; index++) {
    input(String(index));
    vi.advanceTimersByTime(200);
  }
  vi.advanceTimersByTime(1000);

  expect(saved).toEqual(Array.from({ length: 60 }, (_, index) => String((index + 1) * 5)));
});

it("saves the committed IME text once even when the last input precedes compositionend", () => {
  const { input, note, saved } = noteEditor();
  input("hui", true);
  vi.advanceTimersByTime(1500);
  expect(saved).toEqual([]);
  input("灰", true);
  note.dispatchEvent(new Event("compositionend"));
  vi.advanceTimersByTime(1000);

  expect(saved).toEqual(["灰"]);
});

it.each(["blur", "saveNow"] as const)("saves immediately on %s and cancels the delayed write", (action) => {
  const { history, input, note, saved } = noteEditor();
  input("置灰");
  if (action === "blur") note.dispatchEvent(new Event("blur"));
  else history.saveNow();
  expect(saved).toEqual(["置灰"]);

  vi.advanceTimersByTime(1000);
  expect(saved).toEqual(["置灰"]);
});
