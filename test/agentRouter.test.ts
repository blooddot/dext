import { describe, expect, it, vi } from "vitest";
import { DefaultAgentRunner } from "../src/features/agents/host/agentRouter.js";
import type { AgentConversationRequest } from "../src/features/agents/contracts/agentRunner.js";
import { DeepSeekHarnessRunner } from "../src/features/agents/host/adapters/deepseek/deepseekHarnessRunner.js";
import { PiAgentRunner } from "../src/features/agents/host/adapters/pi/piAgentRunner.js";
import { conversationInstructionDelivery } from "../src/features/agents/domain/conversationInstructions.js";
describe("Agent routing", () => {
  it.each(["pi", "deepseek-harness"] as const)("repairs %s results in an isolated read-only turn and forwards measured usage", async provider => {
    const router = new DefaultAgentRunner();
    const adapter = router.adapter(provider);
    const signal = new AbortController().signal;
    const turn = vi.spyOn(adapter, "runConversation").mockImplementation(async request => {
      request.onEvent?.({ phase: "status", text: "", usage: { totalTokens: 23 } });
      return "corrected";
    });
    try {
      const result = await router.repair({
        profile: { provider, id: provider, command: provider, label: provider, models: [] },
        cwd: process.cwd(), prompt: "Repair", signal, cliArguments: ["--profile", "test"]
      });
      expect(result).toEqual({ text: "corrected", usage: { totalTokens: 23 } });
      expect(turn).toHaveBeenCalledWith(expect.objectContaining({
        mode: "ask", allowWorkspaceWrite: false, permission: "read-only", input: "Repair", signal, cliArguments: ["--profile", "test"]
      }));
      expect(turn.mock.calls[0]?.[0].metadata).not.toHaveProperty("agentSessionId");
      expect(() => router.runStructured({
        profile: { provider, id: provider, command: provider, label: provider, models: [] },
        cwd: process.cwd(), input: "Strict", outputSchema: {}
      })).toThrow("does not support the provider's native structured output");
      expect(turn).toHaveBeenCalledOnce();
    } finally {
      turn.mockRestore();
      await router.dispose();
    }
  });

  it("updates CLI timeouts once per transport and forwards idle limits to every adapter", async () => {
    const router = new DefaultAgentRunner();
    const adapters = [router.adapter("codex"), router.adapter("claude"), router.adapter("pi"), router.adapter("deepseek-harness")];
    const timeouts = adapters.map(adapter => vi.spyOn(adapter, "setTimeoutMs"));
    const idle = adapters.map(adapter => vi.spyOn(adapter, "setIdleTimeoutMs"));
    try {
      router.setTimeouts({ agentIdleTimeoutMs: 9800 });
      expect(timeouts.every(update => !update.mock.calls.length)).toBe(true);
      router.setTimeouts({ agentTimeoutMs: 42000 });
      for (const update of timeouts) expect(update.mock.calls).toEqual([[42000]]);
      for (const update of idle) expect(update.mock.calls).toEqual([[9800]]);
    } finally {
      for (const update of [...timeouts, ...idle]) update.mockRestore();
      await router.dispose();
    }
  });

  it("routes each supported backend explicitly and rejects unknown providers", async () => {
    const harness = new DeepSeekHarnessRunner(), pi = new PiAgentRunner();
    const router = new DefaultAgentRunner(harness, pi);
    const cli = router.adapter("codex");
    const claudeRun = vi.spyOn(router.adapter("claude"), "runConversation").mockResolvedValue("cli");
    const cliRun = vi.spyOn(cli, "runConversation").mockResolvedValue("cli");
    const harnessRun = vi.spyOn(harness, "runConversation").mockResolvedValue("harness");
    const piRun = vi.spyOn(pi, "runConversation").mockResolvedValue("pi");
    for (const provider of ["codex", "claude", "deepseek-harness", "pi"] as const) {
      const request: AgentConversationRequest = { profile: { id: provider, provider, label: provider, command: provider, models: [] }, input: "hello", mode: "ask", cwd: process.cwd(), allowWorkspaceWrite: false, metadata: {} };
      expect(await router.runConversation(request)).toBe(provider === "deepseek-harness" ? "harness" : provider === "pi" ? "pi" : "cli");
    }
    expect(cliRun).toHaveBeenCalledOnce(); expect(claudeRun).toHaveBeenCalledOnce(); expect(harnessRun).toHaveBeenCalledOnce();
    expect(piRun).toHaveBeenCalledOnce();
    expect(() => router.runConversation({ profile: { provider: "unknown" } } as unknown as AgentConversationRequest)).toThrow("Unsupported");
    const close = vi.spyOn(harness, "endSession"), dispose = vi.spyOn(harness, "dispose");
    const piClose = vi.spyOn(pi, "endSession"), piDispose = vi.spyOn(pi, "dispose");
    router.endSession("one"); await router.dispose();
    expect(close).toHaveBeenCalledWith("one"); expect(dispose).toHaveBeenCalledOnce();
    expect(piClose).toHaveBeenCalledWith("one"); expect(piDispose).toHaveBeenCalledOnce();
  });

  it("leaves native delivery to the actual path, with a single source and turn-local language overrides", async () => {
    const router = new DefaultAgentRunner();
    const cli = router.adapter("codex");
    const deliveries: ReturnType<typeof conversationInstructionDelivery>[] = [];
    const run = vi.spyOn(cli, "runConversation").mockImplementation(async (request) => {
      const baseline = request.metadata.conversationInstructionBaseline;
      const resumeId = request.metadata.conversationProviderSessionId;
      const native = resumeId ? (baseline?.sessionId === resumeId ? baseline : undefined) : "install";
      deliveries.push(conversationInstructionDelivery(request.input, request.conversationInstructions, native));
      return "ok";
    });
    const input = "Review the current change.";
    const request: AgentConversationRequest = {
      profile: { id: "codex", provider: "codex", label: "Codex", command: "codex", models: [] },
      mode: "ask", cwd: process.cwd(), allowWorkspaceWrite: false, input,
      conversationInstructions: { outputLanguage: "zh-CN" }, metadata: {}
    };
    await router.runConversation(request);
    const initial = deliveries[0]!;
    expect(initial.input).toBe(input);
    expect(initial.nativeInstructions).toContain("Simplified Chinese (zh-CN)");
    expect(initial.nativeInstructions).not.toContain("Review");
    expect(initial.baseline).toMatchObject({ version: expect.any(Number), outputLanguage: "zh-CN" });
    const metadata = {
      conversationProviderSessionId: "thread",
      conversationInstructionBaseline: { ...initial.baseline!, sessionId: "thread" }
    };
    await router.runConversation({ ...request, metadata });
    await router.runConversation({ ...request, metadata, conversationInstructions: { outputLanguage: "en" } });
    await router.runConversation({ ...request, metadata, conversationInstructions: { outputLanguage: null } });
    await router.runConversation({ ...request, metadata: { conversationProviderSessionId: "legacy" } });
    expect(deliveries[1]?.input).toBe(input);
    expect(deliveries[2]?.input).toBe(`Use English (en) for user-facing text unless the user requests another language or a translation.\n\n${input}`);
    expect(deliveries[3]).toMatchObject({ input, turnInstruction: null });
    expect(deliveries.slice(1).every((delivery) => !delivery.nativeInstructions)).toBe(true);
    expect(deliveries[4]?.input).toBe(`${initial.nativeInstructions}\n\n${input}`);
    expect(deliveries[4]?.input).toContain("Simplified Chinese (zh-CN)");
    expect(run).toHaveBeenCalledTimes(5);
  });
});
