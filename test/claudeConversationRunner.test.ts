import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { agentTokenUsage } from "../src/features/agents/host/adapters/cli/cliOutput.js";
import { schemaReporting } from "../src/features/agents/domain/planReporting.js";
import { claudeCliArguments, claudeAnswerMap, claudeAskUserQuestion, claudeControlArguments, claudePermissionMode, runClaudeConversation } from "../src/features/agents/host/adapters/claude/claudeConversationRunner.js";
import type { AgentConversationRequest } from "../src/features/agents/contracts/agentRunner.js";
import type { AgentInputRequest, AgentStreamEvent, ExecutionMetadata, UiFormResult } from "../src/shared/contracts/types.js";
import type { UiFormDefinition } from "../src/shared/ui/contracts/uiForm.js";
import { AGENT_PROCESS_TIMEOUT_MS } from "./fixtures/agentProcess.js";

const fixture = resolve("test/fixtures/claudeAgent.mjs");
// Include process startup in one deadline. The idle-timeout test sets its own limit.
const FIXTURE_TIMEOUTS = { timeoutMs: AGENT_PROCESS_TIMEOUT_MS, idleTimeoutMs: 0 };

function setup(overrides: Partial<AgentConversationRequest> = {}, answer: string[] = ["B"], pendingAnswer = false) {
  const events: AgentStreamEvent[] = [];
  const form = vi.fn<(definition: UiFormDefinition) => Promise<UiFormResult>>(async () => ({ kind: "ui", type: "form", status: "submitted", answers: {} }));
  const metadata: ExecutionMetadata = {
    agentSessionId: "dext-tab",
    requestAgentInput: vi.fn(async (input: AgentInputRequest) => pendingAnswer ? new Promise<never>(() => {})
      : Object.fromEntries(input.questions.map((question) => [question.id,
        { answers: question.options.length ? answer : ["typed"] }]))),
    ui: { form }
  };
  const request: Omit<AgentConversationRequest, "metadata"> & { metadata: ExecutionMetadata } = {
    profile: { provider: "claude", command: "claude", label: "Claude" } as AgentConversationRequest["profile"],
    mode: "agent", cwd: process.cwd(), input: "question", allowWorkspaceWrite: false,
    metadata, onEvent: (event: AgentStreamEvent) => events.push(event), ...overrides
  };
  const onSession = vi.fn();
  const run = (input: string) => runClaudeConversation({ ...request, input }, {
    command: process.execPath, args: [fixture], ...FIXTURE_TIMEOUTS, onSession
  });
  return { metadata, form, events, run, onSession, request };
}

describe("Claude control-protocol arguments", () => {
  it.each(["isolated", "control"])("sends Claude %s the Plan constraints without the draft 2020-12 URI", mode => {
    const schema = schemaReporting.final!.schema;
    const expected = { ...schema } as Record<string, unknown>;
    delete expected.$schema;

    const args = mode === "isolated"
      ? claudeCliArguments({ permission: "read-only" }, schema)
      : claudeControlArguments({ permission: "read-only", outputSchema: schema });

    expect(args.filter(arg => arg === "--json-schema")).toHaveLength(1);
    expect(JSON.parse(args[args.indexOf("--json-schema") + 1]!)).toEqual(expected);
    expect(schema).toHaveProperty("$schema", "https://json-schema.org/draft/2020-12/schema");
  });

  it("waits for the instruction replay and returns Claude's redirected answer", async () => {
    const { metadata, run, events } = setup();
    let sent: Promise<void> | undefined;
    metadata.registerSteer = send => { sent = send("Check both files"); };
    expect(await run("wait-for-steer")).toBe("Check both files");
    await expect(sent).resolves.toBeUndefined();
    expect(events.at(-1)?.usage).toMatchObject({ inputTokens: 17, outputTokens: 5, contextTokens: 10, contextWindowTokens: 100 });
  });

  it("rejects unconfirmed steering when Claude terminates with an error", async () => {
    const { metadata, run } = setup();
    let rejection: Promise<void> | undefined;
    metadata.registerSteer = send => { rejection = expect(send("reject-steer")).rejects.toThrow("without confirming"); };
    try {
      await expect(run("wait-for-steer")).rejects.toThrow("Rejected");
    } finally {
      await rejection;
    }
  });

  it("reports only the main Claude assistant's progress before the next tool while hiding schema drafts", async () => {
    const reports: unknown[] = [];
    const { run, events } = setup({ mode: "plan", outputSchema: { type: "object" },
      planTodo: report => reports.push({ report, beforeRead: !events.some(event => event.title === "Read") }) });

    const result = await run("plan-progress");

    expect(reports).toEqual([{ report: { updates: [{ id: "plan-1", status: "completed" }] }, beforeRead: true }]);
    expect(events.some(event => event.title === "Read")).toBe(true);
    expect(events.some(event => event.phase === "message")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("dext-todo");
    expect(JSON.parse(result)).toEqual({ text: "Done", updates: [], blocked: [], verification: "pending" });
  });

  it("preserves a long schema result separately from diagnostics and records the assistant fork boundary", async () => {
    const { request, run, events } = setup({ outputSchema: { type: "object" } });
    const record = vi.fn();
    request.metadata.onAgentTurnId = record;
    const text = await run("structured");
    expect(JSON.parse(text)).toEqual({ conversation: "Summary", document: "X".repeat(20000) });
    expect(events.some((event) => event.phase === "message")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("hidden draft");
    expect(record).toHaveBeenCalledWith("claude", expect.any(String), "assistant-boundary");
    expect(claudeControlArguments({ permission: "read-only", resumeId: "original", forkSession: true, forkAt: "assistant-boundary" }))
      .toEqual(expect.arrayContaining(["--fork-session", "--resume-session-at", "assistant-boundary"]));
  });

  it("opens the reverse channel and routes every prompt to the host", () => {
    expect(claudeControlArguments({ permission: "read-only" })).toEqual([
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", "plan"
    ]);
    expect(claudeControlArguments({ permission: "full-access", model: "sonnet", reasoningEffort: "high", resumeId: "abc", forkSession: true },
      ["--add-dir", "C:/x"])).toEqual([
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--permission-prompt-tool", "stdio",
      "--resume", "abc", "--fork-session", "--permission-mode", "bypassPermissions",
      "--model", "sonnet", "--effort", "high", "--add-dir", "C:/x"
    ]);
    expect((["read-only", "workspace-write", "full-access"] as const).map((permission) => claudePermissionMode(permission)))
      .toEqual(["plan", "acceptEdits", "bypassPermissions"]);
  });

  it("gives Claude's questions stable ids while keeping the text its answers are keyed by", () => {
    const asked = claudeAskUserQuestion({ questions: [
      { question: "Which target?", header: "Target", multiSelect: true, options: [{ label: "A", description: "First" }, { label: "B", description: "" }] },
      { question: "Notes?", header: "", multiSelect: false, options: [] }
    ] });
    expect(asked?.questions).toEqual([
      { id: "question-1", header: "Target", question: "Which target?", multiSelect: true,
        options: [{ label: "A", description: "First" }, { label: "B", description: "" }] },
      { id: "question-2", header: "", question: "Notes?", options: [] }
    ]);
    expect(claudeAnswerMap(asked!.questions, asked!.texts, { "question-1": { answers: ["A", "B"] }, "question-2": { answers: ["later"] } }))
      .toEqual({ "Which target?": "A, B", "Notes?": "later" });
    expect(claudeAnswerMap(asked!.questions, asked!.texts, null)).toBeUndefined();
    expect(claudeAskUserQuestion({ questions: [] })).toBeUndefined();
    expect(claudeAskUserQuestion({ questions: [{ question: "   ", options: [] }] })).toBeUndefined();
  });
});

describe("Provider token usage", () => {
  it("counts Claude's cache tokens as input and leaves Codex's subset alone", () => {
    // Claude: input_tokens excludes cache, so the total must include both.
    expect(agentTokenUsage({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 800, cache_creation_input_tokens: 20 }))
      .toEqual({ inputTokens: 830, cachedInputTokens: 800, cacheWriteTokens: 20, outputTokens: 5 });
    // Codex: input_tokens already contains the cached subset.
    expect(agentTokenUsage({ input_tokens: 830, cached_input_tokens: 800, output_tokens: 5, total_tokens: 835 }))
      .toEqual({ inputTokens: 830, cachedInputTokens: 800, outputTokens: 5, totalTokens: 835 });
    expect(agentTokenUsage({})).toBeUndefined();
    expect(agentTokenUsage(undefined)).toBeUndefined();
  });
});

describe("Claude interactive conversations", () => {
  it("forwards Ask text and uses the selected workspace", async () => {
    const cwd = resolve("test");
    const input = "Review the current change.";
    const { request } = setup({ input, mode: "ask", cwd, permission: "read-only" });
    const args = claudeControlArguments({ permission: "read-only", resumeId: "source", forkSession: true },
      ["--append-system-prompt", "User appendix\n\nDext native baseline"]);
    const reply = await runClaudeConversation(request, {
      command: process.execPath, args: [fixture, ...args], ...FIXTURE_TIMEOUTS, onSession: vi.fn()
    });
    expect(JSON.parse(reply)).toMatchObject({ input, cwd, args });
    expect(input).not.toContain("Dext native baseline");
  });

  it("reports the turn's billed usage from the result frame", async () => {
    const { events, run } = setup();
    await run("plain");
    expect(events.filter((event) => event.usage).map((event) => event.usage)).toEqual([
      { inputTokens: 830, cachedInputTokens: 800, cacheWriteTokens: 20, outputTokens: 5 }
    ]);
  });
  it("answers AskUserQuestion through Dext's card", async () => {
    const { metadata, run, onSession } = setup();
    expect(await run("question")).toBe(`answers=${JSON.stringify({ "Which one?": "B" })}`);
    expect((metadata.requestAgentInput as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({
      blocking: true, questions: [{ id: "question-1", header: "Confirm", question: "Which one?",
        options: [{ label: "A", description: "The first choice" }, { label: "B", description: "" }] }]
    });
    expect(onSession).toHaveBeenCalledOnce();
  });

  it("joins multi-select answers and keeps free text", async () => {
    const { run } = setup({}, ["A", "B"]);
    expect(await run("question-multi")).toBe(`answers=${JSON.stringify({ "Which targets?": "A, B", "Anything else?": "typed" })}`);
  });

  it("shows the Ask shell request inline and refuses a direct write without another approval", async () => {
    const { form, request, run } = setup({ mode: "ask", workspaceTrusted: true });
    request.metadata = { ...request.metadata, interactiveAsk: true };
    expect(await run("shell")).toBe("decision=allow");
    expect(await run("permission")).toBe("decision=deny");
    expect(form).toHaveBeenCalledOnce();
    expect(form.mock.calls[0]![0]).toMatchObject({ presentation: "inline", description: expect.stringContaining("git status") });
  });

  it("allows tools under Full access while waiting for user questions and plan decisions", async () => {
    const { form, run, metadata } = setup({ allowWorkspaceWrite: true, permission: "full-access", workspaceTrusted: true });
    expect(await run("shell")).toBe("decision=allow");
    expect(await run("permission")).toBe("decision=allow");
    expect(form).not.toHaveBeenCalled();
    expect(await run("question")).toContain('"Which one?":"B"');
    expect(await run("elicitation")).toContain('"action":"accept"');
    expect(metadata.requestAgentInput).toHaveBeenCalledTimes(2);
    form.mockResolvedValueOnce({ kind: "ui", type: "form", status: "cancelled", answers: {} });
    expect(await run("planDecision")).toBe("decision=deny");
    expect(form).toHaveBeenCalledOnce();
  });
  it("shows a Workspace write permission card and denies the call when dismissed", async () => {
    const writable = { allowWorkspaceWrite: true, permission: "workspace-write" as const, workspaceTrusted: true };
    const { form, run } = setup(writable);
    expect(await run("permission")).toBe("decision=allow");
    expect(form).toHaveBeenCalledOnce();
    expect(form.mock.calls[0]![0]).toMatchObject({ presentation: "inline", description: expect.stringContaining("C:/ws/out.txt") });

    const denied = setup(writable);
    denied.request.metadata = { ...denied.request.metadata, ui: { form: vi.fn(async (): Promise<UiFormResult> =>
      ({ kind: "ui", type: "form", status: "cancelled", answers: {} })) } };
    expect(await denied.run("permission")).toBe("decision=deny");
  });

  it("routes MCP elicitation to the same question card", async () => {
    // The card reports the label the user read, so the answer maps back to the
    // value that label stands for.
    const { run } = setup({}, ["Workspace"]);
    expect(await run("elicitation")).toBe(`elicitation=${JSON.stringify({ action: "accept", content: { scope: "workspace", notes: "typed" } })}`);
  });

  it("closes the card when the CLI cancels its own request", async () => {
    const { metadata, run } = setup({}, ["B"], true);
    expect(await run("cancelled")).toBe("cancelled");
    const signal = (metadata.requestAgentInput as ReturnType<typeof vi.fn>).mock.calls[0]![1] as AbortSignal;
    expect(signal.aborted).toBe(true);
  });

  it("fails a crashed turn without retrying", async () => {
    const { run } = setup();
    await expect(run("crash")).rejects.toThrow(/exited with code 7/i);
  });

  it("reports an error result instead of returning it as the answer", async () => {
    const { run } = setup();
    await expect(run("error-result")).rejects.toThrow(/turn limit/i);
  });

  it("cancels a running turn and times out a transport that never answers", async () => {
    const controller = new AbortController();
    const { run } = setup({ signal: controller.signal });
    const pending = run("hang");
    setTimeout(() => controller.abort(), 80);
    await expect(pending).rejects.toThrow(/cancel/i);

    const { run: idle } = setup({ input: "hang" });
    await expect(runClaudeConversation({ profile: { provider: "claude", command: "claude", label: "Claude" } as AgentConversationRequest["profile"],
      mode: "agent", cwd: process.cwd(), input: "hang", allowWorkspaceWrite: false, metadata: {} },
    { command: process.execPath, args: [fixture], timeoutMs: 0, idleTimeoutMs: 300, onSession: () => {} })).rejects.toThrow(/without process activity/i);
    void idle;
  });
});
