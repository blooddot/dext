import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { displayName, name, version } from "../package.json";
import { runCodexConversation, codexAppServerArguments } from "../src/features/agents/host/adapters/codex/codexConversationRunner.js";
import { CodexConversationConnection } from "../src/features/agents/host/adapters/codex/codexConversationConnection.js";
import type { AgentConversationRequest } from "../src/features/agents/contracts/agentRunner.js";
import type { AgentInputRequest, AgentStreamEvent, ExecutionMetadata } from "../src/shared/contracts/types.js";
import { AGENT_PROCESS_TIMEOUT_MS } from "./fixtures/agentProcess.js";

// Preserve the real transport while substituting a deterministic child process.
// eslint-disable-next-line @typescript-eslint/unbound-method
const start = CodexConversationConnection.prototype.start;
afterEach(() => vi.restoreAllMocks());

function configReply(reply: string): { config: Record<string, unknown>; additionalContext?: unknown; input: { type: string; text: string; text_elements: unknown[] }[] } {
  return JSON.parse(reply.slice("Received: ".length)) as ReturnType<typeof configReply>;
}

function setup(scenario = "blocking", overrides: Partial<AgentConversationRequest> = {}) {
  vi.spyOn(CodexConversationConnection.prototype, "start").mockImplementation(function (this: CodexConversationConnection, _command, _args, cwd, env) {
    return start.call(this, process.execPath, [resolve("test/fixtures/codexConversationServer.mjs")], cwd, env);
  });
  const supportsContext = vi.spyOn(CodexConversationConnection.prototype, "supportsAdditionalContext").mockResolvedValue(false);
  const events: AgentStreamEvent[] = [];
  const metadata: ExecutionMetadata = {
    agentSessionId: "dext-tab", requestAgentInput: vi.fn(async (input: AgentInputRequest) => Object.fromEntries(input.questions.map((q) => [q.id, { answers: ["No"] }])))
  };
  const request: Omit<AgentConversationRequest, "metadata"> & { metadata: ExecutionMetadata } = {
    profile: { provider: "codex", command: "codex", label: "Codex" } as AgentConversationRequest["profile"], mode: "agent", cwd: process.cwd(),
    input: "Fix drag and drop", allowWorkspaceWrite: true,
    metadata,
    onEvent: (event: AgentStreamEvent) => events.push(event), ...overrides
  };
  const onThread = vi.fn();
  const run = (options = {}) => runCodexConversation(request, {
    command: "codex", env: { ...process.env, DEXT_QUESTION_TEST: scenario },
    timeoutMs: AGENT_PROCESS_TIMEOUT_MS, idleTimeoutMs: 0, onThread, ...options
  });
  return { request, events, run, onThread, supportsContext };
}

describe("Codex interactive conversations over stdio", () => {
  it("forwards Plan commentary with a schema while keeping the final answer out of the trace", async () => {
    const { run, events } = setup("plan-progress", { mode: "plan" });

    const result = await run({ outputSchema: { type: "object" } });

    expect(events.filter(event => event.phase === "message")).toEqual([
      expect.objectContaining({ id: "step", done: true, text: expect.stringContaining("<!-- dext-todo:") })
    ]);
    expect(result).toBe("Received: private final answer");
  });

  it("routes a new instruction to the active thread and exact turn", async () => {
    const { request, run } = setup("steer");
    let sent: Promise<void> | undefined;
    request.metadata.registerSteer = send => { sent = send("Keep the tests"); };
    const reply = await run();
    await sent;
    expect(JSON.parse(reply.slice("Received: ".length))).toEqual({
      threadId: "thread-1", expectedTurnId: "turn-1", input: [{ type: "text", text: "Keep the tests", text_elements: [] }]
    });
  });

  it.each([true, false])("only forks a historical cut when lastTurnId is supported (%s)", async (supported) => {
    const { request, run } = setup("config");
    vi.spyOn(CodexConversationConnection.prototype, "supportsField").mockResolvedValue(supported);
    const record = vi.fn();
    Object.assign(request.metadata, { conversationForkAt: "old", conversationContext: "visible history", onAgentTurnId: record });
    const result = configReply(await run({ forkFromId: "source" }));
    expect(result.config).toMatchObject(supported ? { method: "thread/fork", threadId: "source", lastTurnId: "old", excludeTurns: true }
      : { method: "thread/start" });
    expect(result.input[0]!.text.includes("visible history")).toBe(!supported);
    expect(record).toHaveBeenCalledWith("codex", "thread-1", "turn-1");
  });

  it.each([["config", true], ["config", false], ["steer", true], ["steer", false]] as const)(
    "sends a native image via %s only for a visual model (%s)", async (scenario, supportsImages) => {
    const dir = await mkdtemp(resolve(tmpdir(), "dext-test-image-"));
    try {
      const path = resolve(dir, "image.png");
      await writeFile(path, Buffer.from("89504e470d0a1a0a", "hex"));
      const { request, run } = setup(scenario, { workspaceTrusted: true, model: "selected" });
      request.profile.modelOptions = [{ id: "selected", label: "Selected", supportsImages, reasoningEfforts: [], serviceTiers: [], speedTiers: [] }];
      let sent: Promise<void> | undefined;
      if (scenario === "steer") request.metadata.registerSteer = send => { sent = send("Inspect", [path]); };
      else request.metadata.imagePaths = [path];
      const result = configReply(await run());
      await sent;
      if (supportsImages) expect(result.input[1]).toEqual({ type: "localImage", path });
      else expect(result.input).toHaveLength(1);
      expect(result.input[0]!.text.includes(path)).toBe(!supportsImages);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.each([
    ["command", "full-access", "accept"],
    ["fileChange", "full-access", "accept"],
    ["stale", "full-access", "decline"],
    ["command", "workspace-write", "decline"],
    ["fileChange", "workspace-write", "decline"]
  ] as const)("answers %s for %s with %s and prompts only for Workspace write", async (kind, permission, decision) => {
    const form = vi.fn(async () => ({ kind: "ui" as const, type: "form" as const, status: "cancelled" as const, answers: {} }));
    const { run } = setup(`approval-${kind}`, { permission, workspaceTrusted: true, metadata: { ui: { form } } });
    const reply = await run();
    const manual = permission === "workspace-write";
    expect(JSON.parse(reply.slice("Received: ".length))).toEqual({
      sandbox: manual ? "workspace-write" : "danger-full-access", policy: manual ? "on-request" : "never",
      reviewer: manual ? "user" : undefined, result: { decision }
    });
    expect(form).toHaveBeenCalledTimes(manual ? 1 : 0);
    if (manual) expect(form).toHaveBeenCalledWith(expect.objectContaining({
      presentation: "inline", description: expect.stringContaining(kind === "fileChange" ? "../shared/config.ts" : "git status")
    }), expect.any(AbortSignal));
  });
  it.each([
    ["command", true, "submitted", "accept", true],
    ["command", true, "cancelled", "decline", true],
    ["command", false, "submitted", "decline", false],
    ["stale", true, "submitted", "decline", false],
    ["fileChange", true, "submitted", "decline", false],
    ["session", true, "submitted", "decline", false],
    ["permissions", true, "submitted", undefined, false]
  ] as const)("Ask approval %s with trust %s and response %s returns %s", async (kind, trusted, status, decision, show) => {
    const form = vi.fn(async () => ({ kind: "ui" as const, type: "form" as const, status, answers: {} }));
    const { run } = setup(`approval-${kind}`, { mode: "ask", allowWorkspaceWrite: false, workspaceTrusted: trusted,
      metadata: { interactiveAsk: true, ui: { form } } });
    const reply = await run();
    expect(JSON.parse(reply.slice("Received: ".length))).toEqual({
      sandbox: "read-only", policy: trusted ? "on-request" : "never", reviewer: trusted ? "user" : undefined,
      result: decision ? { decision } : { permissions: {}, scope: "turn" }
    });
    expect(form).toHaveBeenCalledTimes(show ? 1 : 0);
    if (show) expect(form).toHaveBeenCalledWith(expect.objectContaining({
      presentation: "inline", description: expect.stringContaining("git status"), submit_label: "Allow once", cancel_label: "Deny"
    }), expect.any(AbortSignal));
  });
  it("closes a withdrawn command card without returning a late approval", async () => {
    let pending: AbortSignal | undefined;
    const { run } = setup("approval-withdraw", { mode: "ask", allowWorkspaceWrite: false, workspaceTrusted: true,
      metadata: { interactiveAsk: true, ui: { form: (_form, signal) => {
        pending = signal;
        return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("Closed"))));
      } } } });
    expect(await run()).toBe("Received: withdrawn");
    expect(pending?.aborted).toBe(true);
  });
  it("stops before dispatch when Codex selects automatic review for interactive Ask", async () => {
    const { run } = setup("auto-review", { mode: "ask", allowWorkspaceWrite: false, workspaceTrusted: true,
      metadata: { interactiveAsk: true, ui: { form: vi.fn() } } });
    await expect(run()).rejects.toThrow("Codex did not apply the requested read-only sandbox and manual review for Ask.");
  });
  it("returns a choice to the native request and completes the same turn", async () => {
    const { run, events, onThread } = setup();
    expect(await run()).toBe("Received: No");
    expect(onThread).toHaveBeenCalledWith("thread-1");
    expect(events.filter((e) => e.userInput).map((e) => e.userInput!.status)).toEqual(["waiting", "answered"]);
  });
  it.each(["blocking", "async"])("expands attachments for %s replies and keeps the original answer in history", async scenario => {
    const { run, request, events } = setup(scenario);
    const source = "@.dext-global/attachments/0123456789abcdef01234567.png";
    request.metadata.requestAgentInput = async input => ({ [input.questions[0]!.id]: { answers: [source] } });
    request.metadata.resolveAnswerReferences = text => text + "\n- /storage/image.png";

    const reply = await run();

    expect(reply).toContain(source + "\n- /storage/image.png");
    const answered = events.find(event => event.userInput?.status === "answered")?.userInput;
    expect(answered?.answers?.[answered.questions[0]!.id]?.answers).toEqual([source]);
  });
  it.each([["secret", "private"], ["blocking", "No"]])("does not resolve references in %s passwords or option labels", async (scenario, answer) => {
    const { run, request } = setup(scenario);
    request.metadata.requestAgentInput = async () => ({ q1: { answers: [answer] } });
    request.metadata.resolveAnswerReferences = vi.fn(() => "unexpected");

    expect(await run()).toBe("Received: " + answer);
    expect(request.metadata.resolveAnswerReferences).not.toHaveBeenCalled();
  });
  it("steers asynchronous answers without duplicating the plain Process question", async () => {
    const { run, events, request } = setup("async");
    expect(await run()).toContain("Does it highlight?\nNo");
    expect(request.metadata.requestAgentInput).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.text === "Question in plain text")).toBe(false);
    expect(events.find((e) => e.userInput)?.userInput?.blocking).toBe(false);
  });
  it("closes outstanding asynchronous cards when the turn completes", async () => {
    const { run, events, request } = setup("expires");
    let signal: AbortSignal | undefined;
    request.metadata.requestAgentInput = (_input, current) => new Promise((resolve) => {
      signal = current; current.addEventListener("abort", () => resolve(null));
    });
    expect(await run()).toBe("Received: expired");
    expect(signal?.aborted).toBe(true);
    expect(events.filter((e) => e.userInput).map((e) => e.userInput!.status)).toEqual(["waiting", "dismissed"]);
  });
  it("cancels blocking questions without reporting completion", async () => {
    const controller = new AbortController();
    const { run, events, request } = setup("blocking", { signal: controller.signal });
    request.metadata.requestAgentInput = (_input, signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve(null)); setTimeout(() => controller.abort(), 30);
    });
    await expect(run()).rejects.toThrow(/cancel/i);
    expect(events.at(-1)?.userInput?.status).toBe("dismissed");
  });
  it("does not idle-timeout while the user is answering a blocking question", async () => {
    const { run, request } = setup();
    request.metadata.requestAgentInput = () => new Promise((resolve) => setTimeout(() => resolve({ q1: { answers: ["Custom answer"] } }), 650));
    expect(await run({ idleTimeoutMs: 500 })).toBe("Received: Custom answer");
  });
  it("honors provider-side resolution", async () => {
    const { run, events, request } = setup("resolved");
    request.metadata.requestAgentInput = (_input, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(null)));
    expect(await run()).toBe("Received: resolved");
    expect(events.filter((e) => e.userInput).map((e) => e.userInput!.status)).toEqual(["waiting", "dismissed"]);
  });
  it("reports failed answer delivery and expires the card", async () => {
    const { run, events } = setup("steer-fails");
    await expect(run()).rejects.toThrow("no longer accepts answers");
    expect(events.at(-1)?.userInput?.status).toBe("dismissed");
  });
  it("skips without choosing an option for the user", async () => {
    const { run, request } = setup(); request.metadata.requestAgentInput = async () => null;
    expect(await run()).toBe("Received: skipped");
  });
  it("does not put secret answers into persisted input events", async () => {
    const { run, events } = setup("secret"); await run();
    expect(events.find((e) => e.userInput?.status === "answered")?.userInput?.answers).toEqual({});
  });
  it("registers selected roots before resume and passes only explicit Skills with the result schema", async () => {
    const selectedPath = (id: string) => resolve(id, "SKILL.md").replace(/^[A-Z]:/, drive => drive.toLowerCase());
    const skills = ["first", "second"].map((id, index) => ({
      id, name: id, path: selectedPath(id), revision: "1", explicit: index === 1
    }));
    const { run } = setup("skills", { input: "Review", skills });
    const outputSchema = { type: "object" };
    const response = await run({ resumeId: "source", outputSchema });
    expect(JSON.parse(response.slice("Received: ".length))).toEqual({
      extraRoots: skills.map(skill => dirname(skill.path)), outputSchema,
      input: [{ type: "text", text: "Review", text_elements: [] }, {
        type: "skill", name: "native-1", path: resolve("second", "SKILL.md").replace(/^[a-z]:/, drive => drive.toUpperCase())
      }]
    });
  });
  it("sends the registered physical Skill path when the workspace uses a directory link", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "dext-codex-linked-"));
    try {
      const root = resolve(directory, "actual");
      const alias = resolve(directory, "alias");
      await mkdir(root);
      await writeFile(resolve(root, "SKILL.md"), "# Demo");
      await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
      const skill = { id: "demo", name: "demo", path: resolve(alias, "SKILL.md"), explicit: true, revision: "1" };
      const { run } = setup("linked-skill", { skills: [skill] });

      const reply = await run();

      expect(configReply(reply).input).toContainEqual({ type: "skill", name: "native-0", path: await realpath(skill.path) });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform !== "win32")("starts a Codex batch launcher with spaces and reads its fork schema", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "dext codex launcher "));
    const command = resolve(directory, "codex local.cmd");
    const connection = new CodexConversationConnection(() => {}, () => {});
    try {
      await writeFile(command, `@echo off\r\n"${process.execPath}" "${resolve("test/fixtures/codexConversationServer.mjs")}" %*\r\n`);
      await connection.start(command, ["app-server"], directory);
      expect(await connection.supportsField("lastTurnId", command, directory, undefined, AbortSignal.timeout(10000))).toBe(true);
    } finally {
      connection.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10 });
    }
  });
  it("fails before dispatch if Codex disables a selected Skill", async () => {
    const { run, onThread } = setup("disabled-skill", { skills: [
      { id: "review", name: "review", path: resolve("review", "SKILL.md"), revision: "1", explicit: true }
    ] });
    await expect(run()).rejects.toThrow("Codex did not register Skill 'review'");
    expect(onThread).not.toHaveBeenCalled();
  });
  it("preserves model, permission gate, native resume/fork and context", async () => {
    const input = "Review the current change.";
    const { run } = setup("config", { input, mode: "ask", allowWorkspaceWrite: false, permission: "full-access", model: "configured-model", reasoningEffort: "high" });
    const threadId = "01a15ec5-32fe-70d1-bc3a-9d2f481f51ed";
    const reply = configReply(await run({ resumeId: threadId, serviceTier: "priority" }));
    expect(reply).toMatchObject({
      config: { method: "thread/resume", threadId, cwd: process.cwd(), sandbox: "read-only", model: "configured-model", approvalPolicy: "never", serviceTier: "priority" },
      input: [{ type: "text", text: input }]
    });
  });
  it.each(["native-config", "old-native-config"])("installs native instructions independent of CLI version for %s", async (scenario) => {
    const { run, onThread } = setup(scenario, {
      conversationInstructions: { outputLanguage: "zh-CN" }, model: "configured-model", reasoningEffort: "high",
      cliArguments: ["-c", "include_permissions_instructions=true"]
    });
    const reply = configReply(await run());
    expect(reply.config).toMatchObject({
      method: "thread/start", developerInstructions: expect.stringContaining("Simplified Chinese (zh-CN)"),
      model: "configured-model", config: { model_reasoning_effort: "high" }
    });
    expect(reply.input).toEqual([{ type: "text", text: "Fix drag and drop", text_elements: [] }]);
    expect(onThread).toHaveBeenCalledWith("thread-1", { version: 2, outputLanguage: "zh-CN" });
  });
  it.each(["user-native-config", "missing-native-config", "unreadable-native-config", "reject-native-config"])(
    "keeps user configuration and falls back before dispatch for %s",
    async (scenario) => {
      const { run, onThread } = setup(scenario, { conversationInstructions: { outputLanguage: "en" } });
      const reply = configReply(await run());
      expect(reply.config).not.toHaveProperty("developerInstructions");
      expect(reply.input[0]?.text).toMatch(/^Use English .*\n\nFix drag and drop$/);
      expect(reply.input[0]?.text.match(/English \(en\)/g)).toHaveLength(1);
      expect(onThread).toHaveBeenCalledWith("thread-1");
    }
  );
  it.each([
    ["thread/resume", { resumeId: "source" }, "zh-CN", "Fix drag and drop"],
    ["thread/resume", { resumeId: "source" }, null, "Fix drag and drop"],
    ["thread/fork", { forkFromId: "source" }, "en", "Use English (en)"]
  ] as const)("reuses the inherited baseline on a fresh App Server connection to %s", async (method, path, outputLanguage, expectedInput) => {
    const { run, request, onThread } = setup("native-config", { conversationInstructions: { outputLanguage } });
    request.metadata.conversationInstructionBaseline = { sessionId: "source", outputLanguage: "zh-CN", version: 2 };
    const reply = configReply(await run(path));
    expect(reply.config).toMatchObject({ method, threadId: "source" });
    expect(reply.config).not.toHaveProperty("developerInstructions");
    expect(reply.input[0]?.text).toContain(expectedInput);
    expect(reply.input[0]?.text).not.toMatch(/Dext instruction source|Simplified Chinese/);
    expect(onThread).toHaveBeenCalledWith("thread-1", { version: 2, outputLanguage: "zh-CN" });
  });
  it.each([{ resumeId: "old" }, { forkFromId: "old" }])("does not assume a native baseline on a legacy path %j", async (path) => {
    const { run, onThread } = setup("native-config", { conversationInstructions: { outputLanguage: null } });
    const reply = configReply(await run(path));
    expect(reply.config).not.toHaveProperty("developerInstructions");
    expect(reply.input[0]?.text).toBe("Fix drag and drop");
    expect(onThread).toHaveBeenCalledWith("thread-1");
  });
  it.each([
    ["user-native-config", {}, "zh-CN", "Simplified Chinese"],
    ["native-config", { resumeId: "legacy" }, "en", "English"],
    ["native-config", { forkFromId: "known" }, null, null]
  ] as const)("uses application context without rewriting the message for %s %j", async (scenario, path, outputLanguage, expected) => {
    const { run, request, supportsContext, onThread } = setup(scenario, { conversationInstructions: { outputLanguage } });
    request.metadata.conversationInstructionBaseline = { sessionId: "known", outputLanguage: "zh-CN", version: 2 };
    supportsContext.mockResolvedValue(true);
    const reply = configReply(await run(path));
    expect(reply.config).not.toHaveProperty("developerInstructions");
    expect(reply.input[0]?.text).toBe("Fix drag and drop");
    expect(reply.additionalContext).toEqual(expected === null ? {} : { dext_language: { kind: "application", value: expect.stringContaining(expected) } });
    expect(onThread).toHaveBeenCalledWith("thread-1", { version: 2, outputLanguage });
  });
  it("replaces rule context across resume and fork without changing the user message or language", async () => {
    const { run, request, supportsContext, onThread } = setup("native-config", {
      ruleText: "First guide", conversationInstructions: { outputLanguage: "en" }
    });
    supportsContext.mockResolvedValue(true);
    const first = configReply(await run());
    expect(first.input[0]?.text).toBe("Fix drag and drop");
    expect(first.config).not.toHaveProperty("developerInstructions");
    expect(first.additionalContext).toMatchObject({ dext_rules: { kind: "application", value: "First guide" } });
    expect(onThread).toHaveBeenCalledWith("thread-1", { version: 2, outputLanguage: "en", hasRules: true });
    request.metadata.conversationInstructionBaseline = { sessionId: "source", version: 2, outputLanguage: "en", hasRules: true };
    request.ruleText = "Revised";
    const updated = configReply(await run({ resumeId: "source" }));
    expect(updated.additionalContext).toMatchObject({ dext_language: { value: expect.stringContaining("English") } });
    expect(updated.additionalContext).toMatchObject({ dext_rules: { value: "Revised" } });
    delete request.ruleText;
    const cleared = configReply(await run({ forkFromId: "source" }));
    expect(cleared.additionalContext).toEqual({ dext_language: { kind: "application", value: expect.stringContaining("English") } });
    request.conversationInstructions = { outputLanguage: null };
    expect(configReply(await run({ resumeId: "source" })).additionalContext).toEqual({});
  });

  it("does not send rules as user text when application context is unsupported", async () => {
    const { run, onThread } = setup("native-config", { ruleText: "Private guide" });
    await expect(run()).rejects.toThrow("Conversation rules require Codex turn/start additionalContext support");
    expect(onThread).not.toHaveBeenCalled();
  });

  it("skips both configuration and capability probes when there is no language preference", async () => {
    const rpc = vi.spyOn(CodexConversationConnection.prototype, "request");
    const { run, supportsContext } = setup("native-config", { conversationInstructions: { outputLanguage: null } });
    const reply = configReply(await run());
    expect(rpc.mock.calls.map(([method]) => method)).toEqual(["initialize", "thread/start", "turn/start"]);
    expect(supportsContext).not.toHaveBeenCalled();
    expect(reply.config).not.toHaveProperty("developerInstructions");
    expect(reply.additionalContext).toBeUndefined();
    expect(reply.input[0]?.text).toBe("Fix drag and drop");
  });
  it("does not replay a rejected turn or record its pending language change", async () => {
    const rpc = vi.spyOn(CodexConversationConnection.prototype, "request");
    const { run, supportsContext, onThread } = setup("reject-context", { conversationInstructions: { outputLanguage: "en" } });
    supportsContext.mockResolvedValue(true);
    await expect(run({ resumeId: "legacy" })).rejects.toThrow("Turn rejected");
    expect(rpc.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
    expect(onThread).not.toHaveBeenCalled();
  });
  it("surfaces process failure instead of leaving an empty Output", async () => {
    await expect(setup("exit").run()).rejects.toThrow(/exited/);
  });
  it("reports a frame that arrives after the turn completed instead of dropping it silently", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(await setup("late-turn").run()).toBe("Received: late");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("did not record it"));
    } finally { warn.mockRestore(); }
  });
  it.each(["error-notification", "failed-turn", "rpc-error"])("preserves provider diagnostics from %s over the real transport", async (scenario) => {
    const error = await setup(scenario).run().then(() => { throw new Error("Expected Codex to fail"); }, (error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/^Selected model is at capacity\. Please try a different model\.\n\nCodex error details:\n/);
    const details = JSON.parse(message.split("Codex error details:\n")[1]!) as Record<string, unknown>;
    const providerError = scenario === "rpc-error" ? details.data : details;
    expect(providerError).toMatchObject({
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } },
      additionalDetails: "request_id=req-fixture; retry after 30s"
    });
    if (scenario === "rpc-error") expect(details.code).toBe(-32000);
  });
  it("allows retryable errors to recover without failing the conversation", async () => {
    expect(await setup("retry-error").run()).toBe("Received: retry succeeded");
  });
  it("names this extension and its own manifest version in the handshake", async () => {
    const handshake = vi.spyOn(CodexConversationConnection.prototype, "request");
    await setup().run();
    const initialize = handshake.mock.calls.find(([method]) => method === "initialize")?.[1] as { clientInfo?: unknown } | undefined;
    // The client version is the manifest's, so a release cannot leave a stale literal
    // behind in the App Server handshake.
    expect(initialize?.clientInfo).toEqual({ name, title: displayName, version });
  });
  it("allows config flags but rejects flags that would break the stdio connection", () => {
    expect(codexAppServerArguments(["-c", 'foo="bar"', "--enable", "feature"])).toEqual(["app-server", "-c", 'foo="bar"', "--enable", "feature"]);
    expect(() => codexAppServerArguments(["--listen", "ws://localhost:9000"])).toThrow("do not support");
    const server = { name: "dext_structure", command: "C:\\Program Files\\Dext\\Code.exe", args: ["C:\\Dext\\structureMcp.js", "--cache", "C:\\cache.json"], env: { ELECTRON_RUN_AS_NODE: "1" } };
    expect(codexAppServerArguments([], [server])).toEqual([
      "app-server",
      "--config", 'mcp_servers.dext_structure.command="C:\\\\Program Files\\\\Dext\\\\Code.exe"',
      "--config", 'mcp_servers.dext_structure.args=["C:\\\\Dext\\\\structureMcp.js","--cache","C:\\\\cache.json"]',
      "--config", 'mcp_servers.dext_structure.env.ELECTRON_RUN_AS_NODE="1"'
    ]);
  });
});
