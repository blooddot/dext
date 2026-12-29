import { describe, expect, it, vi } from "vitest";
import type { AgentSelection } from "../src/features/agents/contracts/agent.js";
import { conversationRequestSchemas } from "../src/features/conversations/contracts/protocol.js";
import { webviewRequestSchema } from "../src/platform/webviewProtocol.js";

describe("conversation protocol", () => {
  it.each([0, 7, -1, 0.5, "1"])("validates live interaction revision %s", revision => {
    const result = webviewRequestSchema.safeParse({
      type: "uiResponse", sessionId: "s", turnId: "t", requestId: "r", revision,
      response: { kind: "ui", type: "form", status: "cancelled", answers: {} }
    });
    expect(result.success).toBe(revision === 0 || revision === 7);
  });

  it("accepts a named draft change and rejects unexpected submission properties", () => {
    const change = { kind: "ui", type: "form", status: "changed", name: "target", answers: {} };
    const request = { type: "uiResponse", sessionId: "s", turnId: "t", requestId: "r", revision: 0 };
    expect(webviewRequestSchema.safeParse({ ...request, response: change }).success).toBe(true);
    expect(webviewRequestSchema.safeParse({ ...request, response: { ...change, action: "submit" } }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ ...request, response: { ...change, name: "" } }).success).toBe(false);
  });

  it("composes its messages into the host's one request union", () => {
    const types = conversationRequestSchemas.map((schema) => schema.shape.type.value);
    expect(types).toContain("executeInput");
    expect(types).not.toContain("resolvePatch");
    expect(types).toContain("selectConversation");
    expect(types).toContain("reopenClosedConversation");
    expect(types).toContain("agentSelection");
    expect(types).not.toContain("conversationSkillLoading");
    expect(types).toContain("correctPlan");
    expect(types).toContain("composerDraft");
    expect(types).toContain("togglePlanAcceptance");
    // The removed Code continue request is no longer part of the union; retry is.
    expect(types).not.toContain("continueTurn");
    expect(types).toContain("retryTurn");
    expect(types).toContain("steer");
    expect(types).not.toContain("renameTurn");
    expect(types).toContain("inputNotificationAction");
    expect(types).toContain("setProcessFilter");
    expect(types).toContain("compactFork");
    expect(types).toContain("detachPlan");
    expect(types).toHaveLength(36);
    for (const type of types) expect(webviewRequestSchema.options.some((option) => option.shape.type.value === type)).toBe(true);
  });

  it("accepts the conversation, execution, and plan messages", () => {
    const selection: AgentSelection = {
      mode: "agent", permission: "workspace-write", profileId: "codex", model: "m", reasoningEffort: "", speed: "", serviceTier: ""
    };
    const accepted = [
      { type: "compactFork", sessionId: "session", forkMode: "clean" },
      { type: "compactFork", sessionId: "session", turnId: "turn", forkMode: "choose" },
      { type: "compactFork", sessionId: "session", turnId: "turn", forkMode: "selective", selectedIds: ["a", "turn"] },
      { type: "setProcessFilter", textOnly: true },
      { type: "resolveMarkdownImage", source: "C:/workspace/screenshot.png" },
      { type: "loadStoredTurn", sessionId: "conversation", turnId: "turn" },
      { type: "executeInput", mode: "agent", source: "hello" },
      { type: "executeInput", mode: "agent", source: "queued", sessionId: "session" },
      { type: "steer", sessionId: "session", turnId: "turn", source: "also check TypeScript" },
      { type: "stopExecution", turnId: "turn" },
      { type: "buildPlan", planPath: ".dext/plans/a.plan.md" },
      { type: "detachPlan", sessionId: "session", planPath: ".dext/plans/a.plan.md" },
      { type: "correctPlan", planPath: ".dext/plans/a.plan.md" },
      { type: "togglePlanAcceptance", planPath: ".dext/plans/a.plan.md", itemId: "accept-0123abcd", checked: true },
      { type: "selectConversation", sessionId: "session" },
      { type: "reopenClosedConversation" },
      { type: "openHistory" },
      { type: "renameConversation", sessionId: "session" },
      { type: "findConversation", sessionId: "session", query: "answer" },
      { type: "moveConversation", sessionId: "a", beforeSessionId: null },
      { type: "pinConversation", sessionId: "a", pinned: true },
      { type: "agentSelection", selection },
      { type: "agentSelection", selection: { ...selection, skills: ["demo", "demo-review"] } },
      { type: "agentSelection", selection: { ...selection, rules: ["project:team/style.md"] } },
      { type: "harnessPresetAction", action: "refresh" },
      { type: "openTurnDiff", sessionId: "session", turnId: "turn", path: "src/a.ts" },
      { type: "addTurnChangeToInput", sessionId: "session", turnId: "turn", path: "src/a.ts" },
      { type: "composerDraft", sessionId: "session", source: "half a thought", attachments: [{ relativePath: ".dext-global/attachments/a.png", name: "a.png" }] }
    ];
    for (const request of accepted) expect(webviewRequestSchema.safeParse(request).success, JSON.stringify(request)).toBe(true);
    expect(webviewRequestSchema.safeParse({ type: "agentSelection", selection: { ...selection, skills: Array.from({ length: 65 }, (_, index) => `skill-${index}`) } }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "agentSelection", selection: { ...selection, skills: [1] } }).success).toBe(false);
  });

  it.each([
    { type: "renameConversation", sessionId: "" },
    { type: "findConversation", sessionId: "session", query: " " },
    { type: "findConversation", sessionId: "session", query: "x".repeat(1025) }
  ])("rejects invalid tab requests %o", request => {
    expect(webviewRequestSchema.safeParse(request).success).toBe(false);
  });

  it("keeps the older message behavior intact", () => {
    // Retired shapes stay retired.
    expect(webviewRequestSchema.safeParse({ type: "executeChat", message: "hello" }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "executeInput", source: "hello" }).success).toBe(false);
    // Ownership and bounds are unchanged.
    expect(webviewRequestSchema.safeParse({ type: "setProcessFilter", textOnly: "false" }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "togglePlanAcceptance", planPath: "a.plan.md", itemId: "accept-1" }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "togglePlanAcceptance", planPath: "", itemId: "accept-1", checked: true }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "togglePlanAcceptance", planPath: "a.plan.md", itemId: "x".repeat(129), checked: true }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "renameTurn", turnId: "turn" }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "selectConversation", sessionId: "" }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({ type: "resolvePatch", turnId: "turn", uris: [""], accept: true }).success).toBe(false);
    expect(webviewRequestSchema.safeParse({
      type: "agentSelection",
      selection: { ...selectionFields(), permission: "read-only" }
    }).success).toBe(false);
    // Host messages outside the conversation feature still parse.
    expect(webviewRequestSchema.safeParse({ type: "ready" }).success).toBe(true);
    expect(webviewRequestSchema.safeParse({ type: "searchFiles", requestId: 1, query: "" }).success).toBe(true);
  });
});

function selectionFields() {
  return { mode: "agent", permission: "workspace-write", profileId: "codex", model: "m", reasoningEffort: "", speed: "", serviceTier: "" };
}

// This test file imports no VS Code module: the conversation contract must stay
// usable from the browser bundle.
vi.mock("vscode", () => ({}));
