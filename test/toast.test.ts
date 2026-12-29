import { afterEach, expect, it, vi } from "vitest";
import { ToastTimer } from "../src/platform/browser/ui/toast.js";

afterEach(() => { vi.useRealTimers(); });

it("preserves unread time through repeated pauses and resumes", () => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  const timer = new ToastTimer(5000, dismiss);
  timer.resume();
  vi.advanceTimersByTime(1300);
  timer.pause();
  vi.advanceTimersByTime(9000);
  timer.pause();
  timer.resume();
  vi.advanceTimersByTime(2000);
  timer.resume();
  vi.advanceTimersByTime(1699);
  expect(dismiss).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(dismiss).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
