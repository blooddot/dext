import { describe, expect, it } from "vitest";
import { formatTurnTime, formatTurnTokenUsage, presentTurn, resultCopyText, turnOutputCopyText, turnUsage, TURN_COPY_ACTION, TURN_COPY_INPUT_ACTION, TURN_EDIT_ACTION } from "../src/features/conversations/presentation/turnPresentation.js";
import type { DextResult } from "../src/shared/contracts/types.js";
import { TurnTitle } from "../src/features/conversations/browser/turnTitle.js";

describe("turn title presentation", () => {
  it.each([
    [0, "00:05:03"],
    [9, "09:05:03"],
    [12, "12:05:03"],
    [21, "21:05:03"]
  ] as const)("shows local hour %i with a two-digit 24-hour clock", (hour, expected) => {
    expect(formatTurnTime(new Date(2026, 11, 16, hour, 5, 3))).toBe(expected);
  });

  it("keeps the shared Process and Output presentation stable", () => {
    expect(presentTurn({ durationMs: 1_234 })).toEqual({
      process: { kind: "process", detail: "Worked 1s234ms" },
      output: { kind: "output" }
    });
  });

  it("uses a pencil for editing input and distinct icons for copying input and Markdown", () => {
    expect(TURN_EDIT_ACTION).toEqual({ icon: "edit", label: "Edit input in Dext" });
    // Copying the prompt uses the same icon as every other copy control; the
    // Markdown export is the one that gets a different glyph.
    expect(TURN_COPY_INPUT_ACTION).toEqual({ icon: "copy", label: "Copy input only" });
    expect(TURN_COPY_ACTION).toEqual({ icon: "markdown", label: "Copy turn as Markdown" });
  });

  it.each([
    [1000, "Worked"],
    [0, "Worked 1s234ms"]
  ] as const)("keeps the saved step duration only when the footer has no clock for %i ms", (agentMs, expected) => {
    const timing = { agentMs, toolMs: 0, waitingMs: 0, localMs: 0 };
    expect(presentTurn({ timing, durationMs: 1234 }).process.detail).toBe(expected);
  });

  it("keeps the last reported usage through completion without summing snapshots", () => {
    const process = [
      { phase: "status" as const, text: "", usage: { totalTokens: 900 } },
      { phase: "status" as const, text: "", usage: { inputTokens: 1_000, cachedInputTokens: 800, outputTokens: 234 } },
      { phase: "message" as const, text: "Done" }
    ];
    expect(formatTurnTokenUsage(turnUsage(process))).toBe("1.2k tokens");
    expect(presentTurn({ durationMs: 1_234 }).process.detail).toBe("Worked 1s234ms");
  });

  it("keeps billed usage when a later snapshot only carries context occupancy", () => {
    const process = [
      { phase: "status" as const, text: "", usage: { totalTokens: 900 } },
      { phase: "status" as const, text: "", usage: { contextTokens: 12_345, contextWindowTokens: 1_000_000 } }
    ];
    expect(turnUsage(process)).toEqual({ totalTokens: 900, contextTokens: 12_345, contextWindowTokens: 1_000_000 });
  });

  it.each([
    [{ totalTokens: 0 }, "0 tokens"],
    [{ totalTokens: 999 }, "999 tokens"],
    [{ totalTokens: 12_345, inputTokens: 1, outputTokens: 2 }, "12k tokens"],
    [{ totalTokens: 4_300_000 }, "4.3M tokens"],
    [{ contextTokens: 12_345, contextWindowTokens: 1_000_000 }, "12k/1M context"],
    [{ contextTokens: 4_500 }, "4.5k context"],
    [{ contextTokens: 900 }, "900 context"],
    [{ contextTokens: 12_345, totalTokens: 900 }, "900 tokens"],
    [{ contextTokens: -1 }, ""],
    [{ inputTokens: 1 }, ""],
    [{ cachedInputTokens: 800 }, ""],
    [{ totalTokens: -1 }, ""],
    [{ totalTokens: Infinity }, ""],
    [undefined, ""]
  ])("formats provider usage %j consistently", (usage, expected) => {
    expect(formatTurnTokenUsage(usage)).toBe(expected);
  });

  it("does not invent elapsed time when a stored duration is unavailable or invalid", () => {
    for (const durationMs of [undefined, 0, -1, NaN, Infinity]) {
      expect(presentTurn({ durationMs }).process.detail).toBeUndefined();
    }
  });

  it("copies only what Output shows", () => {
    const terminal = { kind: "terminal" as const, status: "succeeded" as const, command: "git rev-parse HEAD", cwd: "/w", exit_code: 0, stdout: "f0af18c\n", stderr: "", duration_ms: 1 };
    expect(resultCopyText(terminal)).toBe("");
    expect(resultCopyText({ reported: true } as unknown as DextResult)).toBe("");
    expect(resultCopyText({ kind: "ask", text: "检查通过。" })).toBe("检查通过。");
    expect(resultCopyText({ kind: "mcpRaw", server: "files", tool: "read", content: "x" })).toContain('"tool": "read"');
  });

  it("reassembles stdout chunks without inserting whitespace inside a JSON string", () => {
    const copied = turnOutputCopyText([
      { method: "stdout", state: "success", stream: { channel: "stdout", text: '{"value":"fir' } },
      { method: "stdout", state: "success", stream: { channel: "stdout", text: 'st"}\n' } }
    ]);

    expect(copied).toBe('{"value":"first"}\n');
  });

  it("copies visible step failures in order even when the workflow catches the error", () => {
    const copied = turnOutputCopyText([
      { method: "ask", state: "failed", error: "Timed out" },
      { method: "agent", state: "cancelled" },
      { method: "hidden", state: "failed", error: "Hidden", quiet: true },
      { method: "stdout", state: "success", stream: { channel: "stdout", text: "Recovered" } }
    ]);

    expect(copied).toBe("ask failed\nTimed out\n\nagent cancelled\n\nRecovered");
  });

  it("keeps the visible status of an apply result", () => {
    expect(resultCopyText({ kind: "apply", status: "conflict", summary: "File changed", files: [] }))
      .toBe("conflict: File changed");
  });

  it("includes a host-reported conflict after the agent's own answer", () => {
    const copied = turnOutputCopyText([{ method: "agent", state: "success", response: {
      invocation: { kind: "invocation", method: "agent", source: "code", arguments: [] },
      method: { id: "agent", title: "Agent", source: "builtin", kind: "command" },
      result: { kind: "agent", text: "Updated" }, durationMs: 1,
      patchApplication: { kind: "apply", status: "conflict", files: [], summary: "File changed" }
    } }]);

    expect(copied).toBe("Updated\n\nAuto-apply conflict: File changed");
  });

  it("copies the full JSON of a long MCP result even with fields resembling a UI answer", () => {
    const result = { kind: "mcp.files" as const, type: "input", value: "x".repeat(21000), tail: "end" };
    const copied = resultCopyText(result);
    expect(copied.length).toBe(JSON.stringify(result, null, 2).length);
    expect(JSON.parse(copied)).toEqual(result);
  });

  it("restores a stored name and preserves it when a Plan turn is hydrated", () => {
    const label = { textContent: "", hidden: false };
    const title = new TurnTitle(label, "Original input", "My title");
    expect(label.textContent).toBe("My title");
    title.setPlanPath(".dext/plans/implementation.md");
    expect(label.textContent).toBe("My title");
  });

  it("uses the prompt as the label for ordinary messages", () => {
    const label = { textContent: "", hidden: false };
    new TurnTitle(label, "first line", undefined, {});
    expect(label.hidden).toBe(true);
    // A Plan turn has no prompt element, so its Plan label always shows.
    const plan = { textContent: "", hidden: true };
    new TurnTitle(plan, "Plan: a.md");
    expect(plan.hidden).toBe(false);
  });
});
