import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnClock } from "../src/features/conversations/domain/turnClock.js";

describe("TurnClock", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("keeps only the three slowest completed calls and counts repeated updates once", () => {
    const clock = new TurnClock(Date.now());
    clock.agent(true);
    for (const ms of [80, 30, 70, 90]) {
      const start = { phase: "tool" as const, id: String(ms), title: "Bash", text: "" };
      clock.observe(start);
      clock.observe(start);
      vi.advanceTimersByTime(ms);
      clock.observe({ ...start, done: true });
      clock.observe({ ...start, done: true });
    }
    clock.observe({ phase: "tool", id: "no-start", done: true, text: "unknown duration" });

    const timing = clock.snapshot();
    expect(timing.tools?.slowest.map(call => call.ms)).toEqual([90, 80, 70]);
    expect(timing.tools?.groups).toEqual({ command: { calls: 4, ms: 270 } });
    expect(timing.toolMs).toBe(270);
  });

  it("keeps live snapshots stable, excludes overlapping form and approval waits and resets ids between rounds", () => {
    const clock = new TurnClock(Date.now());
    const start = { phase: "tool" as const, id: "same", title: "Read", text: "" };
    clock.agent(true);
    clock.observe(start);
    vi.advanceTimersByTime(30);
    const live = clock.snapshot();
    clock.input("permission", true, "approval");
    clock.input("dialog", true, "form");
    vi.advanceTimersByTime(80);
    clock.input("dialog", false, "form");
    clock.input("permission", false, "approval");
    vi.advanceTimersByTime(10);
    clock.agent(false);
    clock.agent(true);
    clock.observe(start);
    vi.advanceTimersByTime(25);
    clock.observe({ ...start, done: true });
    clock.agent(false);

    expect(live.tools?.groups.file).toEqual({ calls: 1, ms: 30 });
    expect(live.tools?.slowest).toEqual([]);
    expect(clock.snapshot()).toMatchObject({
      rounds: 2, waitingMs: 80, waits: { approval: 80 }, toolMs: 65,
      tools: { peak: 1, groups: { file: { calls: 2, ms: 65 } }, slowest: [{ label: "Read", ms: 25 }] }
    });
  });

  it("omits unavailable stream durations and counts only observed response events", () => {
    const clock = new TurnClock(Date.now());
    clock.agent(true);
    clock.observe({ phase: "status", text: "starting" });
    clock.observe({ phase: "message", text: " " });
    vi.advanceTimersByTime(50);
    clock.observe({ phase: "message", id: "single", text: "done", finalAnswer: true, done: true });
    expect(clock.snapshot()).toMatchObject({ firstTextMs: 50, firstResponseMs: 50 });
    expect(clock.snapshot().finalAnswerMs).toBeUndefined();
    expect(clock.snapshot().tools).toBeUndefined();
  });
});
