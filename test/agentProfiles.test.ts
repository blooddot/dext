import { afterEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { AgentProfileStore } from "../src/features/agents/host/agentProfiles.js";
import { codexDiscovery, claudeDiscovery } from "../src/features/agents/host/adapters/cli/cliDiscovery.js";

describe("Agent profile defaults", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the effective Codex config and pages through visible models without persisting them", async () => {
    const request = vi.fn().mockResolvedValueOnce({ config: { model: "selected", model_reasoning_effort: "high", service_tier: "priority" } })
      .mockResolvedValueOnce({ data: [{ id: "hidden", hidden: true }], nextCursor: "next" })
      .mockResolvedValueOnce({ data: [{ model: "selected", supportedReasoningEfforts: [{ reasoningEffort: "high" }],
        additionalSpeedTiers: ["fast"], serviceTiers: [{ id: "priority" }], inputModalities: ["image"] }] });
    const store = new AgentProfileStore();
    const discovery = await codexDiscovery({ request }, "root");
    store.setDiscovery("codex", discovery);
    expect(request).toHaveBeenNthCalledWith(3, "model/list", { limit: 100, cursor: "next" });
    expect(store.list(["codex"])[0]).toMatchObject({ models: ["selected"], defaults: { model: "selected", reasoningEffort: "high", speed: "fast" },
      modelOptions: [{ supportsImages: true, reasoningEfforts: ["high"], speedTiers: ["standard", "fast"], serviceTiers: ["default", "priority"] }] });
  });

  it("rejects a repeated model cursor", async () => {
    const request = vi.fn().mockResolvedValue({ data: [], nextCursor: "loop" });
    await expect(codexDiscovery({ request }, "root")).rejects.toThrow("Repeated Codex model cursor.");
  });

  it("uses Claude control responses for model aliases, efforts and configured defaults", () => {
    vi.stubEnv("ANTHROPIC_MODEL", undefined);
    vi.stubEnv("CLAUDE_CODE_EFFORT_LEVEL", undefined);
    const response = (request_id: string, value: unknown) => JSON.stringify({ type: "control_response", response: {
      subtype: "success", request_id, response: value } });
    const result = claudeDiscovery([response("initialize", { models: [{ value: "default" }, { value: "opus", supportedEffortLevels: ["high"] },
      { value: "haiku" }] }), response("get_settings", { effective: { env: { ANTHROPIC_MODEL: "claude-opus-5" }, effortLevel: "high" } })].join("\n"));
    expect(result).toMatchObject({ defaults: { model: "opus", reasoningEffort: "high" },
      options: [{ id: "opus", reasoningEfforts: ["high"] }, { id: "haiku", reasoningEfforts: [] }] });
  });

  it("exposes Claude Code models and supported effort levels", () => {
    const claude = new AgentProfileStore().list().find((profile) => profile.id === "claude");
    expect(claude).toMatchObject({ label: "Claude CLI", provider: "claude", command: "claude" });
    expect(claude?.modelOptions?.map((model) => model.id)).toEqual(["opus", "sonnet"]);
    expect(claude?.modelOptions?.[0]?.reasoningEfforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("exposes every built-in backend, with Pi limited to full access", () => {
    expect(new AgentProfileStore().list().map((profile) => profile.id)).toEqual(["codex", "claude", "deepseek-harness", "pi"]);
    expect(new AgentProfileStore().list().find((profile) => profile.id === "pi")?.writablePermissions).toEqual(["full-access"]);
  });

  it("can expose only the profiles selected by the user", () => {
    const profiles = new AgentProfileStore().list(["codex", "claude"]);
    expect(profiles.map((profile) => profile.id)).toEqual(["codex", "claude"]);
  });

  it("keeps conversation skills in memory but never in the global selection", () => {
    const updates = new Map<string, unknown>();
    const state = {
      get: (key: string, fallback: unknown) => key === "dext.agentSelection"
        ? { profileId: "codex", model: "gpt", skills: ["stale"], rules: ["project:stale.md"] }
        : fallback,
      update: async (key: string, value: unknown) => { updates.set(key, structuredClone(value)); }
    } as unknown as vscode.Memento;
    const store = new AgentProfileStore(state);
    // A pre-existing globally persisted skills value is dropped on read.
    expect(store.currentSelection().skills).toBeUndefined();
    expect(store.currentSelection().rules).toBeUndefined();
    store.setSelection({ profileId: "codex", rules: ["project:rule.md"], skills: ["ponytail", "ponytail-review"] });
    expect(store.currentSelection().rules).toEqual(["project:rule.md"]);
    expect(updates.get("dext.agentSelection")).not.toHaveProperty("rules");
    expect(store.currentSelection().skills).toEqual(["ponytail", "ponytail-review"]);
    expect((updates.get("dext.agentSelection") as { skills?: string[] }).skills).toBeUndefined();
  });

  it("ignores unsupported saved profiles and resets their model selection", () => {
    const state = { get: (key: string) => key === "dext.agentProfiles" ? [{ id: "obsolete", provider: "obsolete", models: [] }] : { profileId: "obsolete", model: "old-model" }, update: async () => undefined } as unknown as vscode.Memento;
    const store = new AgentProfileStore(state);
    expect(store.list().some((profile) => profile.id === "obsolete")).toBe(false);
    expect(store.currentSelection()).toMatchObject({ profileId: "codex", model: "" });
  });
});
