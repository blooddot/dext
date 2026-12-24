import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DeepSeekHarnessRunner, acpMcpServers } from "../src/features/agents/host/adapters/deepseek/deepseekHarnessRunner.js";
import { DeepSeekHarnessTransport, HarnessConnection } from "../src/features/agents/host/adapters/deepseek/deepseekHarnessTransport.js";
import type { AgentInputRequest, AgentStreamEvent } from "../src/shared/contracts/types.js";
import { decodeHarnessSession, encodeHarnessSession } from "../src/features/agents/host/adapters/deepseek/deepseekHarnessPolicy.js";
import type { AgentConversationRequest, AgentExecutionRequest } from "../src/features/agents/contracts/agentRunner.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { AxAdapter } from "../src/features/agents/domain/axAdapter.js";
import * as presets from "../src/features/agents/host/adapters/deepseek/harnessPresets.js";
import type { NativeConversationBaseline } from "../src/shared/contracts/conversationInstructions.js";
import { AGENT_PROCESS_TIMEOUT_MS } from "./fixtures/agentProcess.js";

const runners: DeepSeekHarnessRunner[] = [];
const fixture = resolve("test/fixtures/acpAgent.mjs");
function runner(timeout = AGENT_PROCESS_TIMEOUT_MS) {
  const value = new DeepSeekHarnessRunner(timeout,
    (_command, _args, cwd, client) => new DeepSeekHarnessTransport(process.execPath, [fixture], cwd, client), async () => undefined);
  runners.push(value); return value;
}
function request(input = "hello", key = "conversation"): AgentConversationRequest {
  return { profile: { id: "deepseek-harness", provider: "deepseek-harness", label: "Harness", command: process.execPath, models: [] }, cwd: process.cwd(), input, mode: "ask", allowWorkspaceWrite: false, metadata: { agentSessionId: key } };
}
function executionRequest(input: string): AgentExecutionRequest {
  const method = { ...BUILTIN_METHODS.find((item) => item.id === "ask")!, source: "builtin" as const };
  return { profile: request().profile, cwd: process.cwd(), method, metadata: {}, contract: new AxAdapter().compile(method), resolved: {
    method, arguments: { input }, context: [], metadata: {}, invocation: { kind: "invocation", method: "ask", source: "code", arguments: [] }
  } };
}
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(runners.splice(0).map((value) => value.dispose()));
  vi.restoreAllMocks();
});

describe("Harness runner", () => {
  it("resumes the existing Harness conversation with history tools when recall becomes active", async () => {
    vi.spyOn(presets, "harnessNativePersona").mockReturnValue(fixture);
    vi.spyOn(presets, "harnessInstallation").mockReturnValue({ command: process.execPath, prefixArgs: [], entry: fixture, acpModule: fixture });
    const resume = vi.spyOn(HarnessConnection.prototype, "resumeSession");
    const active = runner();
    let saved = "";
    await active.runConversation({ ...request(), metadata: { agentSessionId: "chat", onAgentSessionId: (_, id) => { saved = id; } } });
    const mcpServers = [{ name: "dext_history", command: process.execPath, args: ["host.js"], env: {} }];
    const result = await active.runConversation({
      ...request("continue"), mcpServers, ruleText: "Use search_history",
      metadata: { agentSessionId: "chat", conversationProviderSessionId: saved, conversationContext: "do not replay" }
    });
    expect(result).toBe("continue");
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ sessionId: decodeHarnessSession(saved).id, mcpServers: acpMcpServers(mcpServers) }));
  });

  it("updates the native language on change and recovers the binding after a refused resume or a fork", async () => {
    vi.spyOn(presets, "harnessNativePersona").mockReturnValue(fixture);
    vi.spyOn(presets, "harnessInstallation").mockReturnValue({ command: process.execPath, prefixArgs: [], entry: fixture, acpModule: fixture });
    const append = vi.spyOn(DeepSeekHarnessTransport.prototype, "appendPersona");
    const nativeRunner = () => {
      const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) =>
        new DeepSeekHarnessTransport(process.execPath, [fixture], cwd, client), async () => undefined);
      runners.push(value);
      return value;
    };
    const first = nativeRunner(), save = vi.fn();
    const initial = { ...request("first"), conversationInstructions: { outputLanguage: "zh-CN" } as const, metadata: { agentSessionId: "chat", onAgentSessionId: save } };
    expect(await first.runConversation(initial)).toBe("first");
    const [, id, baseline] = save.mock.lastCall! as [string, string, NativeConversationBaseline];
    expect(baseline).toEqual({ outputLanguage: "zh-CN", version: 2 });
    expect(await first.runConversation({ ...initial, input: "second", conversationInstructions: { outputLanguage: "en" } })).toBe("second");
    expect(await first.runConversation({ ...initial, input: "third", conversationInstructions: { outputLanguage: "en" } })).toBe("third");
    expect(append).toHaveBeenCalledTimes(2);
    await first.dispose();
    const restarted = nativeRunner();
    const restored = { agentSessionId: "chat", conversationProviderSessionId: id, conversationInstructionBaseline: { ...baseline, sessionId: id }, onAgentSessionId: save };
    expect(await restarted.runConversation({ ...initial, input: "continued", metadata: restored })).toBe("continued");
    expect(save.mock.lastCall?.[1]).toBe(id);
    const refused = encodeHarnessSession("missing", decodeHarnessSession(id).binding);
    const branchRequest = { ...initial, input: "after refusal or fork", conversationInstructions: { outputLanguage: "en" } as const };
    const recovered = await restarted.runConversation({ ...branchRequest, metadata: { agentSessionId: "refused", conversationProviderSessionId: refused, conversationContext: "old history", onAgentSessionId: save } });
    expect(recovered).toContain("old history");
    expect(recovered).not.toContain("English (en)");
    expect(save.mock.lastCall?.[1]).not.toBe(refused);
    const forked = await restarted.runConversation({ ...branchRequest, metadata: { agentSessionId: "fork", conversationForkFrom: id, conversationContext: "fork history", onAgentSessionId: save } });
    expect(forked).toContain("fork history");
    expect(save.mock.lastCall?.[1]).not.toBe(id);
    expect(append.mock.calls.map(([, text]) => text.match(/(?:Simplified Chinese|English)/)?.[0])).toEqual(["Simplified Chinese", "English", "Simplified Chinese", "English", "English"]);
  });

  it("replaces and withdraws Harness rules on a live session without echoing them into chat", async () => {
    vi.spyOn(presets, "harnessNativePersona").mockReturnValue(fixture);
    vi.spyOn(presets, "harnessInstallation").mockReturnValue({ command: process.execPath, prefixArgs: [], entry: fixture, acpModule: fixture });
    const append = vi.spyOn(DeepSeekHarnessTransport.prototype, "appendPersona");
    const runner = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) =>
      new DeepSeekHarnessTransport(process.execPath, [fixture], cwd, client), async () => undefined);
    runners.push(runner);
    const turn = { ...request("Task"), metadata: { agentSessionId: "rules" }, conversationInstructions: { outputLanguage: null } };
    for (const ruleText of ["First", "First", "Revised", ""]) {
      expect(await runner.runConversation(ruleText ? { ...turn, ruleText } : turn)).toBe("Task");
    }
    expect(append.mock.calls.map(([, text]) => text)).toEqual(["First", "Revised", ""]);
    append.mockResolvedValueOnce(false);
    await expect(runner.runConversation({ ...turn, ruleText: "Unavailable" })).rejects.toThrow("could not apply conversation rules");
  });

  it("uses the inline source when the ACP composition cannot confirm the suffix", async () => {
    vi.spyOn(presets, "harnessNativePersona").mockReturnValue(fixture);
    vi.spyOn(presets, "harnessInstallation").mockReturnValue({ command: process.execPath, prefixArgs: [], entry: fixture, acpModule: fixture });
    const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) =>
      new DeepSeekHarnessTransport(process.execPath, [fixture, "--persona-unavailable"], cwd, client), async () => undefined);
    runners.push(value);
    const text = await value.runConversation({ ...request(), conversationInstructions: { outputLanguage: "en" } });
    expect(text).toMatch(/^Use English .*\n\n/);
    expect(text.match(/English \(en\)/g)).toHaveLength(1);
  });
  it.each([true, false])("keeps the Harness result tool and picks one structured source when the suffix ack is %s", async (available) => {
    vi.spyOn(presets, "harnessNativePersona").mockReturnValue(fixture);
    vi.spyOn(presets, "harnessInstallation").mockReturnValue({ command: process.execPath, prefixArgs: [], entry: fixture, acpModule: fixture });
    const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) =>
      new DeepSeekHarnessTransport(process.execPath, [fixture, ...(available ? [] : ["--persona-unavailable"])], cwd, client), async () => undefined);
    runners.push(value);
    const send = vi.spyOn(HarnessConnection.prototype, "prompt");
    const native = vi.spyOn(DeepSeekHarnessTransport.prototype, "appendPersona");
    const execution = { ...executionRequest("submit-repair"), structuredApi: true as const };
    await expect(value.run(execution)).resolves.toContain("typed answer");
    expect(send).toHaveBeenCalledOnce();
    expect(native.mock.calls[0]?.[1]).toContain("Read the labeled Dext JSON payload");
    const text = send.mock.calls[0]?.[0].prompt[0];
    expect(text).toMatchObject({ type: "text", text: expect.stringContaining("Submit the result through dext_submit_result.") });
    expect(text?.type === "text" && text.text).not.toContain(JSON.stringify(execution.contract.outputJsonSchema));
    expect(JSON.stringify(text).includes("Read the labeled Dext JSON payload")).toBe(!available);
    send.mockRejectedValueOnce(new Error("transport failed after prompt"));
    await expect(value.run(execution)).rejects.toThrow("transport failed after prompt");
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("mounts only selected Harness packages and resumes without the mount when cleared", async () => {
    const source = await mkdtemp(join(tmpdir(), "dext-acp-skill-"));
    const path = join(source, "SKILL.md");
    const patches: string[] = [];
    const instance = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, args, cwd, client) => {
      patches.push(readFileSync(args.at(-1)!, "utf8"));
      return new DeepSeekHarnessTransport(process.execPath, [fixture], cwd, client);
    }, async () => undefined);
    runners.push(instance);
    const resume = vi.spyOn(HarnessConnection.prototype, "resumeSession");
    try {
      await writeFile(path, "---\nname: review\ndescription: Review changes\n---\nBODY");
      const file = { id: "review", name: "review", path, revision: "1", explicit: true };
      expect(await instance.runConversation({ ...request("Task"), skills: [file] })).toBe("/review Task");
      const patch = JSON.parse(patches[0]!) as Array<{ id: string; config: { customSkillDirs: string[] } }>;
      const root = patch.find((entry) => entry.id === "skill-filesystem")!.config.customSkillDirs[0]!;
      expect(readFileSync(join(root, "review", "SKILL.md"), "utf8")).toContain("BODY");
      expect(await instance.runConversation(request("Continue"))).toBe("Continue");
      expect(resume).toHaveBeenCalledOnce();
      expect(patches[1]).not.toContain("customSkillDirs");
      expect(() => readFileSync(join(root, "review", "SKILL.md"))).toThrow(/ENOENT/);
    } finally { await rm(source, { recursive: true, force: true }); }
  });

  it("uses ACP text for Ask and keeps the host tool declaration", async () => {
    const create = vi.spyOn(HarnessConnection.prototype, "newSession");
    const send = vi.spyOn(HarnessConnection.prototype, "prompt");
    const input = "Review the current change.";
    const mcpServers = [{ name: "existing-host", command: process.execPath, args: ["host.js"], env: {} }];
    try {
      await expect(runner().runConversation({ ...request(input), permission: "read-only", mcpServers })).resolves.toBe(input);
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd: process.cwd(), mcpServers: acpMcpServers(mcpServers) }));
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ prompt: [{ type: "text", text: input }] }));
    } finally {
      create.mockRestore();
      send.mockRestore();
    }
  });

  it("maps host-owned tool servers to the ACP stdio shape", () => {
    expect(acpMcpServers([{ name: "dext_structure", command: "C:\\Code.exe", args: ["server.js"], env: { ELECTRON_RUN_AS_NODE: "1" } }])).toEqual([
      { type: "stdio", name: "dext_structure", command: "C:\\Code.exe", args: ["server.js"], env: [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }] }
    ]);
    expect(acpMcpServers(undefined)).toEqual([]);
  });
  it("loads Harness settings once, unless an explicit refresh requests a new snapshot", async () => {
    const loader = vi.fn(async () => undefined);
    const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) => new DeepSeekHarnessTransport(process.execPath, [fixture], cwd, client), loader);
    runners.push(value);
    await Promise.all([value.preloadSettings(), value.preloadSettings()]);
    expect(loader).toHaveBeenCalledOnce();
    await value.refreshSettings();
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it("disposes model discovery while its handshake is pending", async () => {
    const initialize = vi.spyOn(DeepSeekHarnessTransport.prototype, "initialize");
    const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS,
      (_command, _args, cwd, client) => new DeepSeekHarnessTransport(process.execPath, [fixture, "--no-handshake"], cwd, client), async () => undefined);
    runners.push(value);
    const discovery = expect(value.discoverModels(request().profile, process.cwd())).rejects.toThrow();
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce(), { timeout: 5000 });
    await value.dispose();
    await discovery;
  });
  it("closes the old connection and creates a new provider session after ending a conversation", async () => {
    const transports: DeepSeekHarnessTransport[] = [];
    const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) => {
      const transport = new DeepSeekHarnessTransport(process.execPath, [fixture], cwd, client);
      transports.push(transport);
      return transport;
    }, async () => undefined);
    runners.push(value);
    const onAgentSessionId = vi.fn<(provider: string, sessionId: string) => void>();
    const initial = { ...request("first"), metadata: { agentSessionId: "conversation", onAgentSessionId } };
    expect(await value.runConversation(initial)).toBe("first");
    expect(onAgentSessionId).toHaveBeenCalledExactlyOnceWith("deepseek-harness", expect.any(String));
    const originalSession = onAgentSessionId.mock.calls[0]![1];

    value.endSession("conversation");
    await transports[0]!.connection.closed;
    expect(transports[0]!.alive).toBe(false);

    expect(await value.runConversation({ ...initial, input: "second" })).toBe("second");
    expect(onAgentSessionId).toHaveBeenCalledTimes(2);
    expect(onAgentSessionId.mock.lastCall![1]).not.toBe(originalSession);
  });
  it("streams ACP plan snapshots without marking unfinished work completed at the end of a turn", async () => {
    const events: AgentStreamEvent[] = [];
    await runner().runConversation({ ...request("todo"), onEvent: (event) => events.push(event) });
    expect(events.filter((event) => event.phase === "todo").map((event) => event.todos?.map((item) => item.status)))
      .toEqual([["in_progress", "pending"], ["completed", "in_progress"]]);
  });
  it("keeps the final message separate from progress and merges tool lifecycle", async () => {
    const r = runner(), req = request(), onEvent = vi.fn<(event: AgentStreamEvent) => void>();
    expect(await r.runConversation({ ...req, onEvent })).toBe("hello");
    expect(onEvent.mock.calls.map(([event]) => event).filter((event) => event.phase === "tool")).toMatchObject([{ done: false }, { done: true, replace: true, text: "done" }]);
  });
  it("reports the file an edit tool wrote, from its diff content", async () => {
    const events: AgentStreamEvent[] = [];
    await runner().runConversation({ ...request("edit"), onEvent: (event) => events.push(event) });
    expect(events.filter((event) => event.phase === "tool").flatMap((event) => event.files ?? [])).toEqual(["/w/src/a.ts"]);
  });
  it("handles ACP compaction notifications without exposing summary chunks", async () => {
    const events: AgentStreamEvent[] = [];
    await runner().runConversation({ ...request("compact"), onEvent: event => events.push(event) });
    const rows = events.filter(event => event.phase === "compaction");
    expect(rows.filter(event => !event.done)).toHaveLength(1);
    expect(rows[0]).toMatchObject({ done: false, text: "Compacting context…" });
    expect(rows.at(-2)).toMatchObject({ id: rows[0]?.id, done: true, text: "Context compacted · 91.0% → 13.0%" });
    expect(rows.at(-1)?.text).toBe("Context compaction failed");
    expect(JSON.stringify(events)).not.toContain("private");
  });
  it("reports Harness context occupancy without presenting it as billed usage", async () => {
    const events: AgentStreamEvent[] = [];
    await runner().runConversation({ ...request("usage"), onEvent: (event) => events.push(event) });
    const usage = events.flatMap((event) => event.usage ? [event.usage] : []);
    expect(usage).toContainEqual({ contextTokens: 12345, contextWindowTokens: 1000000 });
    expect(usage.every((item) => item.totalTokens === undefined)).toBe(true);
  });
  it("serializes one conversation and isolates concurrent conversations", async () => {
    const r = runner();
    expect(await Promise.all([r.runConversation(request("slow")), r.runConversation(request("second")), r.runConversation(request("other", "other"))])).toEqual(["slow", "second", "other"]);
  });
  it("resumes across runners and creates a new binding when permission changes", async () => {
    const r = runner(), save = vi.fn();
    await r.runConversation({ ...request(), metadata: { agentSessionId: "one", onAgentSessionId: save } });
    const original = save.mock.calls[0]![1] as string;
    await r.dispose();
    const next = runner();
    await next.runConversation({ ...request(), metadata: { agentSessionId: "one", conversationProviderSessionId: original, onAgentSessionId: save } });
    expect(save.mock.calls[1]![1]).toBe(original);
    await next.runConversation({ ...request(), allowWorkspaceWrite: true, permission: "workspace-write", metadata: { agentSessionId: "one", conversationProviderSessionId: original, conversationContext: "previous", onAgentSessionId: save } });
    expect(decodeHarnessSession(save.mock.calls[2]![1] as string).id).not.toBe(decodeHarnessSession(original).id);
  });
  it("forks into a fresh session using Dext context", async () => {
    const text = await runner().runConversation({ ...request("new task"), metadata: { agentSessionId: "fork", conversationForkFrom: "source", conversationContext: "earlier task" } });
    expect(text).toContain("earlier task"); expect(text).toContain("new task");
  });
  it("continues in a new session when the Harness refuses to restore the stored one", async () => {
    const first = runner(), save = vi.fn();
    await first.runConversation({ ...request("first"), metadata: { agentSessionId: "restore", onAgentSessionId: save } });
    const stored = decodeHarnessSession(save.mock.calls[0]![1] as string);
    await first.dispose();
    const events: AgentStreamEvent[] = [];
    const text = await runner().runConversation({ ...request("second"), onEvent: (event) => events.push(event), metadata: {
      agentSessionId: "restore", conversationContext: "earlier task", onAgentSessionId: save,
      conversationProviderSessionId: encodeHarnessSession("missing", stored.binding)
    } });
    // The refused id is replaced and the turn still carries Dext's own context forward.
    expect(text).toContain("second"); expect(text).toContain("earlier task");
    expect(decodeHarnessSession(save.mock.calls[1]![1] as string).id).not.toBe("missing");
    expect(events.map((event) => event.text).join("\n")).toContain("could not restore Harness session missing");
  });
  it("discovers models and reasoning without submitting prompts", async () => {
    const { options, defaults } = await runner().discoverModels(request().profile, process.cwd());
    expect(defaults).toMatchObject({ model: "model-a" });
    expect(options.map((item) => item.id)).toEqual(["model-a", "model-b"]);
    expect(options.map((item) => item.group)).toEqual(["DeepSeek", "openai"]);
      expect(options.every((item) => item.reasoningEfforts.join() === "low,high")).toBe(true);
      expect(options.filter((item) => item.isDefault).map((item) => item.id)).toEqual(["model-a"]);
      expect(options.every((item) => item.defaultReasoningEffort)).toBe(true);
  });
  it("rejects unsupported model settings", async () => {
    await expect(runner().runConversation({ ...request(), model: "missing" })).rejects.toThrow("unavailable");
    await expect(runner().runConversation({ ...request(), reasoningEffort: "invalid" })).rejects.toThrow("reasoning");
  });
  it.each([["shell-permission", "submitted", "allow"], ["shell-permission", "cancelled", "reject"], ["permission", "submitted", "reject"]] as const)(
    "Ask %s with %s returns %s only for a known command and scope", async (input, status, decision) => {
      const form = vi.fn(async () => ({ kind: "ui" as const, type: "form" as const, status, answers: {} }));
      const text = await runner().runConversation({ ...request(input), workspaceTrusted: true, metadata: { interactiveAsk: true, ui: { form } } });
      expect(text).toContain(`"optionId":"${decision}"`);
      if (input === "permission") expect(form).not.toHaveBeenCalled();
      else expect(form).toHaveBeenCalledWith(expect.objectContaining({
        presentation: "inline", description: expect.stringMatching(/git status[\s\S]*danger-full-access/)
      }), expect.any(AbortSignal));
    });
  it("rejects escalation in a restricted scope without prompting", async () => {
    expect(await runner().runConversation(request("permission"))).toContain('"optionId":"reject"');
  });
  it.each([["full-access", "allow", 0], ["workspace-write", "reject", 1]] as const)(
    "answers an ACP permission for %s with %s after %i forms", async (permission, decision, count) => {
      const form = vi.fn(async () => ({ kind: "ui" as const, type: "form" as const, status: "cancelled" as const, answers: {} }));
      const text = await runner().runConversation({ ...request("shell-permission"), mode: "agent", workspaceTrusted: true,
        allowWorkspaceWrite: true, permission, metadata: { ui: { form } } });
      expect(text).toContain(`"optionId":"${decision}"`);
      expect(form).toHaveBeenCalledTimes(count);
    });
  it("renders an ACP elicitation in Dext's own card and answers it in the schema's values", async () => {
    const asked: AgentInputRequest[] = [];
    const requestAgentInput = vi.fn(async (input: AgentInputRequest) => {
      asked.push(input);
      return Object.fromEntries(input.questions.map((question) => [question.id, { answers: [question.options.at(-1)?.label ?? "typed"] }]));
    });
    const req = request("elicitation");
    const text = await runner().runConversation({ ...req, mode: "agent", workspaceTrusted: true, allowWorkspaceWrite: true,
      permission: "full-access", onEvent: () => {}, metadata: { ...req.metadata, requestAgentInput } });
    expect(JSON.parse(text)).toEqual({ action: "accept", content: { scope: "user", notes: "typed" } });
    expect(asked[0]?.questions.map((question) => question.id)).toEqual(["scope", "notes"]);
    expect(asked[0]?.questions[0]?.options.map((option) => option.label)).toEqual(["Workspace", "User"]);
    expect(asked[0]?.questions[0]?.detail).toBe("Where to apply it");
  });
  it("declines an elicitation schema Dext cannot render instead of half-rendering it", async () => {
    const requestAgentInput = vi.fn();
    const req = request("elicitation-unsupported");
    const text = await runner().runConversation({ ...req, metadata: { ...req.metadata, requestAgentInput } });
    expect(JSON.parse(text)).toEqual({ action: "decline" });
    expect(requestAgentInput).not.toHaveBeenCalled();
  });
  it("answers the Harness user-questions bridge from the same Dext card", async () => {
    const requestAgentInput = vi.fn(async () => ({ q: { answers: ["B"] } }));
    const req = request("bridge-question");
    const text = await runner().runConversation({ ...req, onEvent: () => {}, metadata: { ...req.metadata, requestAgentInput } });
    expect(JSON.parse(text)).toEqual({ id: "fixture-call-1", status: "answered", answer: { answers: [{ id: "q", selected: ["B"] }] } });
    expect(requestAgentInput).toHaveBeenCalledOnce();
  });
  it("publishes the Dext card a Harness question needs, then closes it with the answer", async () => {
    const events: AgentStreamEvent[] = [];
    const requestAgentInput = vi.fn(async () => ({ q: { answers: ["B"] } }));
    const req = request("bridge-question");
    await runner().runConversation({ ...req, onEvent: (event) => events.push(event), metadata: { ...req.metadata, requestAgentInput } });
    const inputs = events.filter((event) => event.userInput).map((event) => event.userInput!);
    expect(inputs.map((input) => input.status)).toEqual(["waiting", "answered"]);
    expect(inputs[0]?.blocking).toBe(true);
    expect(inputs[0]?.questions.map((question) => question.question)).toEqual(["Which one?"]);
    expect(inputs[1]?.answers).toEqual({ q: { answers: ["B"] } });
  });
  it("closes the Dext card when the user gives no answer", async () => {
    const events: AgentStreamEvent[] = [];
    const requestAgentInput = vi.fn(async () => null);
    const req = request("bridge-question");
    const text = await runner().runConversation({ ...req, onEvent: (event) => events.push(event), metadata: { ...req.metadata, requestAgentInput } });
    expect(JSON.parse(text)).toMatchObject({ status: "cancelled" });
    expect(events.filter((event) => event.userInput).map((event) => event.userInput!.status)).toEqual(["waiting", "dismissed"]);
  });
  it("publishes the card for an ACP elicitation too", async () => {
    const events: AgentStreamEvent[] = [];
    const requestAgentInput = vi.fn(async (input: AgentInputRequest) =>
      Object.fromEntries(input.questions.map((question) => [question.id, { answers: [question.options.at(-1)?.label ?? "typed"] }])));
    const req = request("elicitation");
    await runner().runConversation({ ...req, onEvent: (event) => events.push(event), metadata: { ...req.metadata, requestAgentInput } });
    expect(events.filter((event) => event.userInput).map((event) => event.userInput!.status)).toEqual(["waiting", "answered"]);
  });
  it("leaves a Harness question to the shipped fail-closed path when no card owns it", async () => {
    const text = await runner().runConversation(request("bridge-question"));
    expect(JSON.parse(text)).toMatchObject({ id: "fixture-call-1", status: "unavailable" });
  });
  it("refuses a question no Dext card can render instead of parking the turn", async () => {
    // An answer callback with no event sink is exactly the shape that parks a
    // turn forever: nothing renders the question, so nobody can ever answer it.
    const requestAgentInput = vi.fn(async () => ({ q: { answers: ["B"] } }));
    const req = request("bridge-question");
    const text = await runner().runConversation({ ...req, metadata: { ...req.metadata, requestAgentInput } });
    expect(JSON.parse(text)).toMatchObject({ id: "fixture-call-1", status: "unavailable" });
    expect(requestAgentInput).not.toHaveBeenCalled();
  });
  it("cancels a running turn and rejects a timed-out turn", async () => {
    const r = runner(), controller = new AbortController();
    await r.runConversation(request());
    const prompt = vi.spyOn(HarnessConnection.prototype, "prompt");
    const cancelled = expect(r.runConversation({ ...request("hang"), signal: controller.signal })).rejects.toThrow(/cancel/i);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
      prompt: [{ type: "text", text: "hang" }]
    })), { timeout: 5000 });
    controller.abort();
    await cancelled;
    await expect(runner(150).runConversation(request("hang"))).rejects.toThrow(/timed out/i);
  });
  it("fails a crashed turn without retrying", async () => {
    await expect(runner().runConversation(request("crash"))).rejects.toThrow(/exited|closed/i);
  });
  it("waits for silent ACP tools, then resumes idle detection after completion", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const r = runner(0);
    r.setIdleTimeoutMs(500);
    const onEvent = (event: AgentStreamEvent) => {
      if (event.phase === "tool" && !event.done) vi.advanceTimersByTime(1000);
    };
    await expect(r.runConversation({ ...request("tool-silent"), onEvent })).resolves.toBe("tool-silent");

    await expect(r.runConversation({
      ...request("tool-silent-hang"),
      onEvent: (event) => {
        onEvent(event);
        if (event.phase === "tool" && event.done) vi.advanceTimersByTime(500);
      }
    })).rejects.toThrow("without process activity");
  });
  it.each(["stream", "stderr-stream"])("renews the idle timeout for %s activity", async (input) => {
    const r = runner(0);
    await r.runConversation(request());
    r.setIdleTimeoutMs(500);
    await expect(r.runConversation(request(input))).resolves.toBe(input);
  });
  it("passes the final text through and does not rerun invalid structured output", async () => {
    expect(await runner().run(executionRequest("hello"))).toBe(JSON.stringify({ kind: "ask", text: "typed answer" }));
    // Invalid output is no longer retried or thrown here; the runtime boundary
    // diagnoses it and may repair it through the predictor channel.
    expect(await runner().run(executionRequest("bad-json"))).toBe("invalid");
  });
  it("passes wrapped results through for the shared boundary", async () => {
    const raw = "分析完成（未修改任何文件）。\n\n```json\n" + JSON.stringify({ kind: "ask", text: "typed answer" }) + "\n```";
    expect(await runner().run(executionRequest("wrapped-json"))).toBe(raw);
  });
  it.each([true, false])("includes the schema in the prompt only when the registered tool is hidden (visible=%s)", async (visible) => {
    const value = new DeepSeekHarnessRunner(AGENT_PROCESS_TIMEOUT_MS, (_command, _args, cwd, client) =>
      new DeepSeekHarnessTransport(process.execPath, [fixture, ...(visible ? [] : ["--tool-hidden"])], cwd, client), async () => undefined);
    runners.push(value);
    const request = executionRequest("echo-prompt");
    const schema = JSON.stringify(request.contract.outputJsonSchema);

    const prompt = String(await value.run(request));

    expect(prompt.split(schema)).toHaveLength(visible ? 1 : 2);
    expect(prompt.includes("Submit the result through dext_submit_result.")).toBe(visible);
    expect(prompt.includes("Return only the JSON result")).toBe(!visible);
  });
  it("passes a Markdown final message through for the runtime to wrap", async () => {
    const markdown = String(await runner().run(executionRequest("plain-markdown")));
    expect(markdown.startsWith("[DEV_PLAN_TASKLIST] T1,T2,T4")).toBe(true);
    expect(markdown).toContain("| T1 | Load rules | pending |");
  });
  it("publishes the call's output contract as the result tool's argument schema", async () => {
    const published = JSON.parse(String(await runner().run(executionRequest("received-tool")))) as {
      name: string; description: string; parameters: Record<string, unknown>;
    };
    expect(published.name).toBe("dext_submit_result");
    expect(published.parameters).toMatchObject({ type: "object", properties: { kind: { const: "ask" }, text: { type: "string" } } });
    expect(published.parameters).not.toHaveProperty("$schema");
  });
  it("takes the validated submission over the prose the model writes afterwards", async () => {
    const text = await runner().run(executionRequest("submit-result"));
    expect(text).toBe(JSON.stringify({ kind: "ask", text: "submitted answer" }));
  });
  it("accepts a submission whose optional fields arrive as explicit nulls", async () => {
    const method = { ...BUILTIN_METHODS.find((item) => item.id === "agent")!, source: "builtin" as const };
    const request = { ...executionRequest("submit-null"), method, contract: new AxAdapter().compile(method) };
    expect(await runner().run(request)).toBe(JSON.stringify({ kind: "agent", text: "kept" }));
  });
  it("returns a rejected submission's diagnostics to the model and keeps the repaired value", async () => {
    const events: AgentStreamEvent[] = [];
    const text = await runner().run({ ...executionRequest("submit-repair"), onEvent: (event) => events.push(event) });
    expect(text).toBe(JSON.stringify({ kind: "ask", text: "typed answer" }));
    const verdict = events.map((event) => event.text).find((value) => value.includes("\"status\":\"rejected\""));
    expect(verdict).toContain("kind");
    expect(verdict).toContain("text");
  });
  it("withdraws the result tool with the turn that registered it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dext-tool-log-"));
    const log = join(directory, "tool.jsonl");
    vi.stubEnv("DEXT_TEST_HARNESS_TOOL_LOG", log);
    let frames: { published: boolean }[];
    try {
      await runner().run(executionRequest("submit-result"));
      frames = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { published: boolean });
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
    expect(frames).toEqual([{ published: true }, { published: false }]);
  });
  it("offers no result tool to a conversation turn, which carries no contract", async () => {
    expect(await runner().runConversation(request("received-tool"))).toBe("null");
  });
});
