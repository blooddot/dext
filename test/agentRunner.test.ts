import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentPayload, permissionForWrite, resultToolTurn } from "../src/features/agents/host/components/agentInput.js";
import { agentProcessEnvironment, CodexAgentRunner, codexConversationArguments, codexCliArguments, codexOutputSchema, codexSandbox, codexConversationText, extractCodexThreadId, parseCodexStreamLine } from "../src/features/agents/host/adapters/codex/codexAgentRunner.js";
import { ClaudeAgentRunner } from "../src/features/agents/host/adapters/claude/claudeAgentRunner.js";
import { runProcess } from "../src/features/agents/host/adapters/cli/cliAgentRunner.js";
import { claudeConversationArguments, claudeCliArguments, claudePermissionMode, ClaudeStreamState, parseClaudeStreamEvents, extractClaudeResult, parseClaudeStreamLine } from "../src/features/agents/host/adapters/claude/claudeConversationRunner.js";
import { agentTokenUsage } from "../src/features/agents/host/adapters/cli/cliOutput.js";
import { resolveCliCommand } from "../src/features/agents/host/components/cliCommand.js";
import type { AgentConversationRequest, AgentExecutionRequest, AgentStructuredRequest } from "../src/features/agents/contracts/agentRunner.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { AxAdapter } from "../src/features/agents/domain/axAdapter.js";
import { serializeResultForAgent } from "../src/shared/protocol/resultSerialization.js";
import { CodexConversationConnection } from "../src/features/agents/host/adapters/codex/codexConversationConnection.js";
import { imageInput } from "../src/features/agents/host/components/imageInput.js";
import type { AgentProfile } from "../src/features/agents/contracts/agent.js";
import type { AgentStreamEvent, RegisteredCallable } from "../src/shared/contracts/types.js";
import { AGENT_PROCESS_TIMEOUT_MS } from "./fixtures/agentProcess.js";

const temporaryDirectories: string[] = [];

function request(): AgentExecutionRequest {
  const method: RegisteredCallable = {
    ...BUILTIN_METHODS.find((candidate) => candidate.id === "ask")!,
    source: "builtin"
  };
  const profile: AgentProfile = {
    id: "codex",
    label: "Codex",
    provider: "codex",
    command: "codex",
    models: []
  };
  return {
    profile,
    cwd: "C:/workspace",
    method,
    contract: new AxAdapter().compile(method),
    resolved: {
      invocation: { kind: "invocation", method: "ask", arguments: [{ name: "input", value: "Hello" }], source: "chat" },
      method,
      arguments: { input: "Hello" },
      context: [],
      metadata: {}
    },
    metadata: {}
  };
}

function conversationRequest(input: string, agentSessionId: string): AgentConversationRequest {
  return {
    profile: {
      id: "codex",
      label: "Codex",
      provider: "codex",
      command: process.execPath,
      models: []
    },
    mode: "ask",
    cwd: process.cwd(),
    input,
    metadata: { agentSessionId },
    allowWorkspaceWrite: false,
    permission: "read-only"
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

it("isolates result-tool sessions and live controls while keeping explicitly supplied context", () => {
  const metadata = {
    agentSessionId: "parent", conversationProviderSessionId: "native", conversationContext: "explicit context",
    conversationForkFrom: "source", conversationForkAt: "boundary", onAgentSessionId: vi.fn(),
    onAgentTurnId: vi.fn(), registerSteer: vi.fn(), onAgentWake: vi.fn(), onTurnPhase: vi.fn()
  };
  const turn = resultToolTurn({ ...request(), metadata, structuredApi: true });
  expect(turn.metadata).toEqual({ onTurnPhase: metadata.onTurnPhase, conversationContext: "explicit context" });
  expect(turn.input).toContain("Hello");
  expect(turn.input).not.toContain("patch");
  expect(metadata.agentSessionId).toBe("parent");
});

describe("native image input", () => {
  it.each([
    { workspaceTrusted: false, header: "GIF89a", reason: "untrusted workspace" },
    { workspaceTrusted: true, header: "invalid", reason: "invalid header" }
  ])("keeps only the attachment path for an $reason", async ({ workspaceTrusted, header }) => {
    const directory = await mkdtemp(join(tmpdir(), "dext-image-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "image.gif");
    await writeFile(path, header);
    const request = { ...conversationRequest("Describe", "chat"), workspaceTrusted, metadata: { imagePaths: [path] } };

    const media = await imageInput(request, true);

    expect(media).toEqual({ images: [], paths: [], text: `Describe\n\nDext attachment files (read-only):\n- ${path}` });
  });

  it.each([
    { count: 9, size: 6 },
    { count: 1, size: 4 * 1024 * 1024 + 1 }
  ])("sends all $count distinct images of $size bytes through both native channels", async ({ count, size }) => {
    const directory = await mkdtemp(join(tmpdir(), "dext-image-"));
    temporaryDirectories.push(directory);
    const files = Array.from({ length: count }, (_, i) => join(directory, `${i}.gif`));
    const bytes = Buffer.alloc(size);
    bytes.write("GIF89a");
    await Promise.all(files.map(path => writeFile(path, bytes)));
    const aliases = process.platform === "win32" ? files.map(path => path.toUpperCase()) : files;
    const request = { ...conversationRequest("Describe", "chat"), workspaceTrusted: true, metadata: { imagePaths: [...files, ...aliases] } };

    const local = await imageInput(request, true, true);
    const inline = await imageInput(request, true);

    expect(local).toEqual({ text: "Describe", paths: files.map(path => ({ type: "localImage", path })), images: [] });
    const image = { type: "image", mimeType: "image/gif", data: bytes.toString("base64") };
    expect(inline).toEqual({ text: "Describe", paths: [], images: files.map(() => image) });
  });

  it("sends an attachment whose directory is reached through a symlink", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dext-image-real-"));
    const aliasParent = await mkdtemp(join(tmpdir(), "dext-image-link-"));
    temporaryDirectories.push(directory, aliasParent);
    const alias = join(aliasParent, "attachments");
    await symlink(directory, alias, process.platform === "win32" ? "junction" : "dir");
    const path = join(alias, "0.gif");
    await writeFile(path, Buffer.from("GIF89a"));
    const request = { ...conversationRequest("Describe", "chat"), workspaceTrusted: true, metadata: { imagePaths: [path] } };

    const local = await imageInput(request, true, true);
    const inline = await imageInput(request, true);

    expect(local).toEqual({ text: "Describe", paths: [{ type: "localImage", path }], images: [] });
    expect(inline).toEqual({
      text: "Describe",
      paths: [],
      images: [{ type: "image", mimeType: "image/gif", data: Buffer.from("GIF89a").toString("base64") }]
    });
  });
});

describe("CLI context compaction", () => {
  it("matches Claude status and boundary across a status reset and ignores subagent boundaries", () => {
    const state = new ClaudeStreamState();
    const parse = (fields: object) => parseClaudeStreamEvents(JSON.stringify({ type: "system", ...fields }), state);
    const start = parse({ subtype: "status", status: "compacting" })[0]!;
    expect(parse({ subtype: "compact_boundary", parent_tool_use_id: "child" })).toEqual([]);
    expect(parse({ subtype: "status", status: null })[0]?.text).toBe("Context compaction stopped");
    const done = parse({ subtype: "compact_boundary", compact_metadata: { pre_tokens: 120000, post_tokens: 22000 } });
    expect(start).toMatchObject({ phase: "compaction", done: false });
    expect(done[0]).toMatchObject({ id: start.id, text: "Context compacted · 120,000 → 22,000 tokens", done: true });
    expect(parse({ subtype: "status", status: null })).toEqual([]);
    expect(parse({ subtype: "compact_boundary", uuid: "next", compact_metadata: { pre_tokens: 900 } })[0])
      .toMatchObject({ id: "next", text: "Context compacted" });
  });

  it.each(["item.started", "item.completed"])("handles a Codex JSONL compaction %s without leaking the summary", (type) => {
    const event = parseCodexStreamLine(JSON.stringify({ type, item: { type: "context_compaction", id: "c", text: "secret" } }));
    expect(event).toMatchObject({ phase: "compaction", id: "c", done: type === "item.completed" });
    expect(event?.text).not.toContain("secret");
  });
});

describe("CLI command resolution", () => {
  it("lets a confirmed ChatGPT login take precedence over inherited API keys", () => {
    expect(agentProcessEnvironment("codex", true, {
      OPENAI_API_KEY: "stale-openai-key",
      CODEX_API_KEY: "stale-codex-key",
      KEEP_ME: "value"
    })).toEqual({ KEEP_ME: "value" });
    expect(agentProcessEnvironment("codex", false, { OPENAI_API_KEY: "api-key" })).toBeUndefined();
    expect(agentProcessEnvironment("claude", true, { OPENAI_API_KEY: "api-key" })).toBeUndefined();
  });

  it("wraps prior API results in a stable Agent CLI envelope", () => {
    expect(serializeResultForAgent({ kind: "ask", text: "hello" } as const)).toEqual({
      kind: "dext-result",
      version: 1,
      result_kind: "ask",
      value: { kind: "ask", text: "hello" }
    });
  });

  it("keeps Codex progress messages in the visible agent trace", () => {
    expect(parseCodexStreamLine(JSON.stringify({
      type: "item.completed",
      item: { id: "item_0", type: "agent_message", text: "I will inspect the target first." }
    }))).toMatchObject({ id: "item_0", phase: "message", text: "I will inspect the target first.", done: true });
  });

  it("does not show Codex request items as Process messages", () => {
    for (const type of ["user_message", "developer_message"]) {
      expect(parseCodexStreamLine(JSON.stringify({
        type: "item.completed",
        item: { id: `request-${type}`, type, content: "the complete Plan prompt and document" }
      }))).toBeUndefined();
      expect(parseCodexStreamLine(JSON.stringify({
        type,
        text: "the complete Plan prompt and document"
      }))).toBeUndefined();
      expect(parseCodexStreamLine(JSON.stringify({
        type: `item.${type}`,
        text: "the complete Plan prompt and document"
      }))).toBeUndefined();
    }
  });

  it("passes Codex message text through for the Process boundary to guard", () => {
    const text = "已更新计划。\n<!-- dext-plan:start -->\n# 完整计划\n<!-- dext-plan:end -->";
    expect(parseCodexStreamLine(JSON.stringify({
      type: "item.completed",
      item: { id: "plan-result", type: "agent_message", text }
    }))).toMatchObject({ phase: "message", text, done: true });
  });

  it("captures provider-reported token usage from completed Codex and Claude turns", () => {
    expect(parseCodexStreamLine(JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 1_000, cached_input_tokens: 250, output_tokens: 300 }
    }))).toMatchObject({
      phase: "status",
      done: true,
      usage: { inputTokens: 1_000, cachedInputTokens: 250, outputTokens: 300 }
    });
    expect(parseClaudeStreamLine(JSON.stringify({
      type: "result",
      usage: { input_tokens: 500, output_tokens: 120, total_tokens: 620 }
    }))).toMatchObject({
      phase: "status",
      done: true,
      usage: { inputTokens: 500, outputTokens: 120, totalTokens: 620 }
    });
    expect(agentTokenUsage({ input_tokens: -1, output_tokens: "120" })).toBeUndefined();
  });

  it("keeps reasoning summaries but omits the final structured result from the trace", () => {
    expect(parseCodexStreamLine(JSON.stringify({
      type: "item.completed",
      item: { id: "item_1", type: "reasoning", text: "The implementation needs one focused change." }
    }))).toMatchObject({ id: "item_1", phase: "reasoning", text: "The implementation needs one focused change." });
    expect(parseCodexStreamLine(JSON.stringify({
      type: "item.completed",
      item: { id: "item_2", type: "agent_message", text: '{"kind":"agent","text":"Done"}' }
    }))).toBeUndefined();
  });

  it("parses Claude text, tool, and structured result stream events", () => {
    expect(parseClaudeStreamLine(JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Inspecting the target" } }
    }))).toMatchObject({ id: "claude-stream-0", phase: "message", text: "Inspecting the target" });
    expect(parseClaudeStreamLine(JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "tool_1", name: "Bash", input: { command: "git status" } }] }
    }))).toMatchObject({ id: "tool_1", phase: "tool", title: "Bash", text: "git status" });
    expect(parseClaudeStreamLine(JSON.stringify({
      type: "result",
      subtype: "success",
      structured_output: { kind: "agent", text: "Done" }
    }))).toBeUndefined();
    expect(extractClaudeResult([
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Done" }] } }),
      JSON.stringify({ type: "result", subtype: "success", structured_output: { kind: "agent", text: "Done" } })
    ].join("\n"))).toEqual({ kind: "agent", text: "Done" });
  });

  it("keeps interleaved Claude messages separate and replaces their streamed text", () => {
    const messageIds = new Map<string, string>();
    const parse = (event: unknown) => parseClaudeStreamLine(JSON.stringify(event), messageIds);
    const stream = (event: unknown, parent_tool_use_id?: string) => parse({ type: "stream_event", event, parent_tool_use_id });
    stream({ type: "message_start", message: { id: "parent" } });
    stream({ type: "message_start", message: { id: "child" } }, "tool-agent");
    expect(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Parent" } }))
      .toMatchObject({ id: "parent", text: "Parent" });
    expect(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Child" } }, "tool-agent"))
      .toMatchObject({ id: "child", text: "Child" });
    expect(stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " text" } }))
      .toMatchObject({ id: "parent", text: " text" });
    stream({ type: "message_stop" });
    expect(parse({ type: "assistant", message: { id: "parent", content: [{ type: "text", text: "Parent text" }] } }))
      .toMatchObject({ id: "parent", text: "Parent text", replace: true, done: true });
    stream({ type: "message_start", message: { id: "next" } });
    expect(stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Parent text" } }))
      .toMatchObject({ id: "next", text: "Parent text" });
    expect(parse({ type: "assistant", message: { id: "snapshot-only", content: [{ type: "text", text: "No deltas" }] } }))
      .toMatchObject({ id: "snapshot-only", text: "No deltas", done: true });
  });

  it.each(["api", "conversation"])("deduplicates Claude progress through the %s runner across stdout chunks", async (kind) => {
    const events: AgentStreamEvent[] = [];
    const transcript = [...["first", "second"].flatMap((id) => [
      { type: "stream_event", event: { type: "message_start", message: { id } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Inspecting " } } },
      { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "files" } } },
      { type: "stream_event", event: { type: "message_stop" } },
      { type: "assistant", message: { id, content: [{ type: "text", text: "Inspecting files." }] } }
    ]), { type: "result", result: "Done", ...(kind === "api" ? { structured_output: { kind: "ask", text: "Done" } } : {}) }];
    const stdout = transcript.map((event) => JSON.stringify(event)).join("\n");
    const runner = new ClaudeAgentRunner(1_000, async (_command, _args, _input, _cwd, _signal, onStdout) => {
      for (let offset = 0; offset < stdout.length; offset += 37) onStdout?.(stdout.slice(offset, offset + 37));
      return { stdout, stderr: "", code: 0 };
    });
    const profile: AgentProfile = { id: "claude", label: "Claude", provider: "claude", command: process.execPath, models: [] };
    const onEvent = (event: AgentStreamEvent) => events.push(event);
    if (kind === "api") {
      await expect(runner.run({ ...request(), profile, cwd: process.cwd(), onEvent })).resolves.toEqual({ kind: "ask", text: "Done" });
    } else {
      await expect(runner.runConversation({ ...conversationRequest("hello", "claude-dedup"), profile, onEvent }))
        .resolves.toBe("Done");
    }
    // These are the append/replace semantics used by Process and history replay.
    const messages = new Map<string, string>();
    for (const event of events.filter((event) => event.phase === "message")) {
      expect(event.id).toBeDefined();
      messages.set(event.id!, event.replace ? event.text : (messages.get(event.id!) ?? "") + event.text);
    }
    expect([...messages]).toEqual([["first", "Inspecting files."], ["second", "Inspecting files."]]);
    expect(events.filter((event) => event.done)).toHaveLength(2);
  });

  it("uses Claude Code's non-interactive structured streaming flags", () => {
    const args = claudeCliArguments(
      { model: "sonnet", reasoningEffort: "high", permission: "read-only" },
      { type: "object" }
    );
    expect(args).toEqual(expect.arrayContaining([
      "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--json-schema", JSON.stringify({ type: "object" }), "--no-session-persistence",
      "--permission-mode", "plan", "--model", "sonnet", "--effort", "high"
    ]));
  });

  it.each([["fast", "priority"], ["standard", "default"]])("maps %s speed ahead of a stale Advanced tier for APIs and conversations", async (speed, tier) => {
    const invocations: string[][] = [];
    const runner = new CodexAgentRunner(1_000, async (_command, args, _input, _cwd, _signal, onStdout) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      invocations.push([...args]);
      const text = args.includes("--output-schema") ? JSON.stringify({ kind: "ask", text: "done" }) : "done";
      const stdout = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } });
      onStdout?.(`${stdout}\n`);
      return { stdout, stderr: "", code: 0 };
    });
    const apiRequest = request();
    apiRequest.cliArguments = ["--color", "never"];
    apiRequest.profile.command = process.execPath;
    apiRequest.cwd = process.cwd();
    const staleTier = speed === "fast" ? "default" : "priority";
    await runner.run({ ...apiRequest, model: "gpt-test", reasoningEffort: "high", speed, serviceTier: staleTier });
    await runner.runConversation({ ...conversationRequest("test", "speed-test"), speed, serviceTier: staleTier });
    expect(invocations).toHaveLength(2);
    for (const args of invocations) {
      expect(args).toContain(`service_tier="${tier}"`);
      expect(args).not.toContain(`service_tier="${staleTier}"`);
    }
    expect(invocations[0]).toEqual(expect.arrayContaining(["--model", "gpt-test", 'model_reasoning_effort="high"']));
  });

  it("keeps Agent instructions consistent with the effective sandbox and patch option", async () => {
    const invocations: { args: readonly string[]; input: string }[] = [];
    const runner = new CodexAgentRunner(1_000, async (_command, args, input) => {
      if (args[0] !== "login") invocations.push({ args, input });
      return {
        stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "done" } }),
        stderr: "",
        code: 0
      };
    });
    const method: RegisteredCallable = {
      ...BUILTIN_METHODS.find((candidate) => candidate.id === "agent")!,
      source: "builtin"
    };
    const base: AgentExecutionRequest = {
      ...request(), cliArguments: ["--color", "never"],
      profile: { id: "codex", label: "Codex", provider: "codex", command: process.execPath, models: [] },
      cwd: process.cwd(),
      method,
      contract: new AxAdapter().compile(method),
      resolved: {
        ...request().resolved,
        invocation: { kind: "invocation", method: "agent", arguments: [{ name: "input", value: "hello" }], source: "code" },
        method,
        arguments: { input: "hello" }
      }
    };

    await runner.run({ ...base, allowWorkspaceWrite: true });
    await runner.run({ ...base, structuredApi: true, allowWorkspaceWrite: true, permission: "full-access", includePatch: false });
    await runner.run({ ...base, allowWorkspaceWrite: false, permission: "full-access" });
    await runner.run({ ...base, allowWorkspaceWrite: false, includePatch: false });

    expect(invocations.map(({ args }) => args[args.indexOf("--sandbox") + 1]))
      .toEqual(["workspace-write", "danger-full-access", "read-only", "read-only"]);
    const inputs = invocations.map(({ input }) => input);
    expect(inputs[0]).toContain("only inside the current trusted workspace");
    expect(inputs[0]).toContain("including an auditable patch whenever changes can be represented");
    expect(inputs[1]).not.toContain("only inside the current trusted workspace");
    expect(inputs[1]).not.toContain("change files outside this workspace");
    expect(inputs[1]).toContain("without a patch; report conclusions in text only");
    expect(inputs[1]).not.toContain("auditable patch");
    expect(inputs[2]).toContain("preview-only: do not modify workspace files");
    expect(inputs[2]).toContain("include a complete applicable patch with exact before and after content");
    expect(inputs[3]).toContain("without a patch; report conclusions in text only");
    expect(inputs[3]).not.toContain("complete applicable patch");
  });

  it("uses normal provider prompts without an output schema for conversations", () => {
    expect(codexConversationArguments({ permission: "workspace-write" }, "priority"))
      .toEqual(expect.arrayContaining(["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check"]));
    expect(codexConversationArguments({ permission: "read-only" }))
      .toEqual(expect.arrayContaining(["--sandbox", "read-only"]));
    expect(codexConversationArguments({ permission: "read-only" })).not.toContain("--output-schema");
    expect(codexConversationArguments({ permission: "read-only" })).not.toContain("--skip-git-repo-check");
    expect(claudeConversationArguments({ permission: "read-only" }))
      .toEqual(expect.arrayContaining(["--permission-mode", "plan"]));
    expect(claudeConversationArguments({ permission: "workspace-write" })).not.toContain("--json-schema");
  });

  it("injects host-owned tool servers without a user MCP manifest", () => {
    const server = { name: "dext_structure", command: "C:\\Program Files\\Dext\\Code.exe", args: ["C:\\Dext\\structureMcp.js", "--cache", "C:\\cache.json"], env: { ELECTRON_RUN_AS_NODE: "1" } };
    const claude = claudeConversationArguments({ permission: "read-only", mcpServers: [server] });
    const config = JSON.parse(claude[claude.indexOf("--mcp-config") + 1]!) as { mcpServers: Record<string, unknown> };
    expect(config.mcpServers.dext_structure).toMatchObject({ type: "stdio", command: server.command, args: server.args, env: server.env });
    const codex = codexConversationArguments({ permission: "read-only" }, undefined, [], { persist: true, mcpServers: [server] });
    expect(codex).toEqual(expect.arrayContaining([
      "--config", expect.stringContaining("mcp_servers.dext_structure.command="),
      "--config", expect.stringContaining("mcp_servers.dext_structure.args="),
      "--config", 'mcp_servers.dext_structure.env.ELECTRON_RUN_AS_NODE="1"'
    ]));
    expect(codex.join(" ")).not.toContain("--mcp-config");
  });

  it("uses native fork arguments for Codex and Claude sessions", () => {
    expect(codexConversationArguments({ permission: "read-only" }, undefined, [], {
      persist: true,
      forkFromId: "codex-source"
    }).slice(-3)).toEqual(["fork", "codex-source", "-"]);
    expect(claudeConversationArguments({
      permission: "read-only",
      resumeId: "claude-source",
      forkSession: true
    })).toEqual(expect.arrayContaining(["--resume", "claude-source", "--fork-session"]));
    expect(claudeConversationArguments({ permission: "read-only" })).not.toContain("--no-session-persistence");
  });

  it("persists the first Codex conversation turn and resumes its exact thread", () => {
    const initial = codexConversationArguments(
      { model: "gpt-5", permission: "read-only" },
      undefined,
      [],
      { persist: true }
    );
    expect(initial).not.toContain("--ephemeral");
    expect(initial).not.toContain("resume");

    const resumed = codexConversationArguments(
      { model: "gpt-5", permission: "read-only" },
      undefined,
      [],
      { persist: true, resumeId: "019c1234-5678-7000-8000-000000000000" }
    );
    expect(resumed.slice(-3)).toEqual([
      "resume", "019c1234-5678-7000-8000-000000000000", "-"
    ]);
    expect(resumed).not.toContain("--ephemeral");
  });

  it("extracts the resumable Codex thread ID without rendering it as progress", () => {
    const started = JSON.stringify({
      type: "thread.started",
      thread_id: "019c1234-5678-7000-8000-000000000000"
    });
    expect(extractCodexThreadId(`${started}\n${JSON.stringify({ type: "turn.started" })}`))
      .toBe("019c1234-5678-7000-8000-000000000000");
    expect(parseCodexStreamLine(started)).toBeUndefined();
  });

  it("resumes the Codex thread bound to the same Dext conversation only", async () => {
    const invocations: string[][] = [];
    let nextThread = 1;
    const runner = new CodexAgentRunner(1_000, async (_command, args, _input, _cwd, _signal, onStdout) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      invocations.push([...args]);
      const resumedAt = args.indexOf("resume");
      const threadId = resumedAt === -1 ? `thread-${nextThread++}` : args[resumedAt + 1]!;
      const stdout = [
        JSON.stringify({ type: "thread.started", thread_id: threadId }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: `reply from ${threadId}` } })
      ].join("\n");
      onStdout?.(`${stdout}\n`);
      return { stdout, stderr: "", code: 0 };
    });

    await expect(runner.runConversation(conversationRequest("first", "chat-a")))
      .resolves.toBe("reply from thread-1");
    await expect(runner.runConversation(conversationRequest("second", "chat-a")))
      .resolves.toBe("reply from thread-1");
    await expect(runner.runConversation(conversationRequest("other", "chat-b")))
      .resolves.toBe("reply from thread-2");

    expect(invocations[0]).not.toContain("resume");
    expect(invocations[0]).not.toContain("--ephemeral");
    expect(invocations[1]?.slice(-3)).toEqual(["resume", "thread-1", "-"]);
    expect(invocations[2]).not.toContain("resume");
  });

  it("bootstraps a new Codex thread with copied conversation context", async () => {
    const inputs: string[] = [];
    const runner = new CodexAgentRunner(1_000, async (_command, args, input, _cwd, _signal, onStdout) => {
      if (args[0] !== "login") inputs.push(input);
      const threadId = args.includes("resume") ? "thread-existing" : "thread-new";
      const stdout = [
        JSON.stringify({ type: "thread.started", thread_id: threadId }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } })
      ].join("\n");
      onStdout?.(`${stdout}\n`);
      return { stdout, stderr: "", code: 0 };
    });
    const first = conversationRequest("continue", "fork-session");
    first.metadata = { ...first.metadata, conversationContext: "User: prior\nAssistant: answer" };
    await runner.runConversation(first);
    expect(inputs[0]).toContain("User: prior");
    expect(inputs[0]).toContain("New user message:\ncontinue");

    const second = conversationRequest("next", "fork-session");
    second.metadata = { ...second.metadata, conversationContext: "User: prior\nAssistant: answer" };
    await runner.runConversation(second);
    expect(inputs[1]).toBe("next");
  });

  it.each(["cancelled", "transport failed"])("does not dispatch a submitted conversation again after it is %s", async (failure) => {
    const inputs: string[] = [];
    const controller = new AbortController();
    const runner = new CodexAgentRunner(1_000, async (_command, args, input) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      inputs.push(input);
      if (failure === "cancelled") controller.abort();
      throw new Error(failure);
    });
    const request = conversationRequest("Write once", "single-turn");
    request.conversationInstructions = { outputLanguage: "en" };
    request.signal = controller.signal;
    await expect(runner.runConversation(request)).rejects.toThrow(failure);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatch(/^Use English .*\n\nWrite once$/);
    expect(inputs[0]).toContain("Write once");
  });

  it("routes a standard structured API through an ephemeral App Server turn even without Skills", async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const start = CodexConversationConnection.prototype.start;
    const launch = vi.spyOn(CodexConversationConnection.prototype, "start").mockImplementation(function (this: CodexConversationConnection, _command, _args, cwd) {
      return start.call(this, process.execPath, [join("test", "fixtures", "codexConversationServer.mjs")], cwd, { ...process.env, DEXT_QUESTION_TEST: "skills" });
    });
    try {
      const runner = new CodexAgentRunner(AGENT_PROCESS_TIMEOUT_MS, async () => ({ stdout: "", stderr: "", code: 1 }));
      const base = request();
      const common = { profile: { ...base.profile, command: process.execPath }, cwd: process.cwd() };
      const outputSchema = base.contract.outputJsonSchema;
      for (const result of [await runner.run({ ...base, ...common }), await runner.runStructured({ ...common, input: "Task", outputSchema })]) {
        expect(JSON.parse(String(result).slice("Received: ".length))).toMatchObject({ ephemeral: true, outputSchema: codexOutputSchema(outputSchema) });
      }
    } finally { launch.mockRestore(); }
  });

  it("uses an ephemeral App Server turn for a typed Codex Skill call and keeps its result out of the trace", async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const start = CodexConversationConnection.prototype.start;
    const launch = vi.spyOn(CodexConversationConnection.prototype, "start").mockImplementation(function (this: CodexConversationConnection, _command, _args, cwd) {
      return start.call(this, process.execPath, [join("test", "fixtures", "codexConversationServer.mjs")], cwd, { ...process.env, DEXT_QUESTION_TEST: "skills" });
    });
    try {
      const runner = new CodexAgentRunner(AGENT_PROCESS_TIMEOUT_MS, async () => ({ stdout: "", stderr: "", code: 1 }));
      const base = request();
      const events: AgentStreamEvent[] = [];
      const phases: string[] = [];
      const path = join(process.cwd(), "review", "SKILL.md");
      const answer = await runner.run({
        ...base, profile: { ...base.profile, command: process.execPath }, cwd: process.cwd(), structuredApi: true,
        skills: [{ id: "review", name: "review", path, revision: "1", explicit: true }],
        metadata: { agentSessionId: "must-not-resume", onTurnPhase: phase => phases.push(phase) }, onEvent: (event) => events.push(event)
      });
      expect(phases).toContain("agent");
      expect(JSON.parse(String(answer).slice("Received: ".length))).toMatchObject({
        ephemeral: true, outputSchema: codexOutputSchema(base.contract.outputJsonSchema),
        input: [{ type: "text", text: expect.stringContaining("Hello") }, { type: "skill", path, name: "native-0" }]
      });
      expect(events.some((event) => event.phase === "message")).toBe(false);
    } finally { launch.mockRestore(); }
  });

  it("exposes one isolated Claude plugin per call and removes it on completion", async () => {
    const source = await mkdtemp(join(tmpdir(), "dext-claude-package-"));
    temporaryDirectories.push(source);
    const path = join(source, "SKILL.md");
    await writeFile(path, "---\nname: review\ndescription: Review changes\n---\nBODY");
    await writeFile(join(source, "notes.md"), "SUPPORT");
    const plugins: string[] = [];
    const messages: string[] = [];
    const runner = new ClaudeAgentRunner(5_000, async (_command, args, input) => {
      const plugin = args[args.indexOf("--plugin-dir") + 1]!;
      plugins.push(plugin);
      messages.push(input);
      expect(await readFile(join(plugin, "skills", "review", "notes.md"), "utf8")).toBe("SUPPORT");
      expect(await readFile(join(plugin, "skills", "review", "SKILL.md"), "utf8")).toContain("BODY");
      return { stdout: JSON.stringify({ type: "result", result: "ok" }), stderr: "", code: 0 };
    });
    const request = conversationRequest("Task", "claude");
    request.profile = { ...request.profile, provider: "claude", id: "claude" };
    for (const explicit of [false, true]) {
      await runner.runConversation({ ...request, skills: [{ id: "review", name: "review", path, revision: "1", explicit }] });
    }
    expect(messages).toEqual(["Task", "/dext:review Task"]);
    expect(new Set(plugins).size).toBe(2);
    for (const plugin of plugins) await expect(readFile(join(plugin, "skills", "review", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("adds history tools and guidance when resuming a compacted Claude conversation", async () => {
    const request = conversationRequest("next phase", "claude-history");
    request.profile = { ...request.profile, id: "claude", label: "Claude", provider: "claude" };
    const runner = new ClaudeAgentRunner(1_000, async (_command, args, input) => {
      expect(args).toEqual(expect.arrayContaining(["--resume", "native", "mcp__dext_history"]));
      expect(await readFile(args[args.indexOf("--append-system-prompt-file") + 1]!, "utf8")).toContain("search_history");
      expect(input).toBe("next phase");
      return { stdout: JSON.stringify({ type: "result", result: "ok" }), stderr: "", code: 0 };
    });
    await runner.runConversation({ ...request, ruleText: "Use search_history", metadata: {
      ...request.metadata, conversationProviderSessionId: "native", conversationContext: "prior context"
    }, mcpServers: [{ name: "dext_history", command: process.execPath, args: ["host.js"], env: {} }] });
  });

  it("bootstraps Claude conversations from Dext context", async () => {
    const inputs: string[] = [];
    const request = conversationRequest("continue", "claude-session");
    request.profile = { ...request.profile, id: "claude", label: "Claude", provider: "claude" };
    request.metadata = { ...request.metadata, conversationContext: "User: prior\nAssistant: answer" };
    const runner = new ClaudeAgentRunner(1_000, async (_command, _args, input) => {
      inputs.push(input);
      const stdout = JSON.stringify({ type: "result", result: "ok" });
      return { stdout, stderr: "", code: 0 };
    });
    await runner.runConversation(request);
    expect(inputs[0]).toContain("User: prior");
    expect(inputs[0]).toContain("New user message:\ncontinue");
  });

  it("gives Claude a private native prompt file on selection and removes it before the next turn", async () => {
    const calls: string[] = [];
    const files: string[] = [];
    const runner = new ClaudeAgentRunner(1_000, async (_command, args, input, _cwd, _signal, onStdout) => {
      const index = args.indexOf("--append-system-prompt-file");
      if (index >= 0) {
        expect(args).not.toContain("--append-system-prompt");
        files.push(args[index + 1]!);
        calls.push(await readFile(args[index + 1]!, "utf8"));
      }
      calls.push(input);
      const stdout = JSON.stringify({ type: "result", result: "ok", session_id: "session" });
      onStdout?.(`${stdout}\n`);
      return { stdout, stderr: "", code: 0 };
    });
    const request = conversationRequest("Task", "claude-rules");
    request.profile = { ...request.profile, id: "claude", provider: "claude", label: "Claude" };
    request.cliArguments = ["--append-system-prompt", "User appendix"];
    await runner.runConversation({ ...request, ruleText: "Line one\nLine two", conversationInstructions: { outputLanguage: "en" } });
    await expect(readFile(files[0]!)).rejects.toMatchObject({ code: "ENOENT" });
    await runner.runConversation(request);
    expect(calls).toEqual([expect.stringContaining("User appendix\n\nLine one\nLine two\n\nUse English"), "Task", "Task"]);
    await expect(runner.runConversation({ ...request, ruleText: "Rule", cliArguments: ["--append-system-prompt-file", "existing"] }))
      .rejects.toThrow("Claude cannot combine conversation rules");
  });

  it("rebuilds a supported Claude print-mode prompt for new, resumed and forked sessions", async () => {
    const calls: { args: string[]; input: string }[] = [];
    const report = vi.fn();
    const runner = new ClaudeAgentRunner(1_000, async (_command, args, input, _cwd, _signal, onStdout) => {
      if (args[0] === "--help") return { stdout: "  --append-system-prompt <prompt>  Append a prompt\n", stderr: "", code: 0 };
      calls.push({ args: [...args], input });
      const id = args.includes("--fork-session") ? "forked" : "native";
      const stdout = JSON.stringify({ type: "result", result: "ok", session_id: id });
      onStdout?.(`${stdout}\n`);
      return { stdout, stderr: "", code: 0 };
    });
    const request = conversationRequest("Task", "claude-print");
    request.profile = { ...request.profile, id: "claude", provider: "claude", label: "Claude" };
    request.cliArguments = ["--append-system-prompt=User Appendix", "--add-dir", process.cwd()];
    await runner.runConversation({ ...request, conversationInstructions: { outputLanguage: "zh-CN" }, metadata: { ...request.metadata, onAgentSessionId: report } });
    const baseline = { version: 2, outputLanguage: "zh-CN", sessionId: "native" } as const;
    await runner.runConversation({
      ...request, conversationInstructions: { outputLanguage: "en" },
      metadata: { ...request.metadata, conversationProviderSessionId: "native", conversationInstructionBaseline: baseline, onAgentSessionId: report }
    });
    await runner.runConversation({
      ...request, conversationInstructions: { outputLanguage: null },
      metadata: { agentSessionId: "claude-fork", conversationForkFrom: "native", conversationInstructionBaseline: baseline, onAgentSessionId: report }
    });
    expect(calls.map((call) => call.input)).toEqual(["Task", "Task", "Task"]);
    const append = calls.map(({ args }) => args[args.indexOf("--append-system-prompt") + 1]);
    expect(append.slice(0, 2).every((text) => text?.startsWith("User Appendix\n\n"))).toBe(true);
    expect(append[0]).toContain("Simplified Chinese (zh-CN)");
    expect(append[1]).toContain("English (en)");
    expect(calls[2]?.args).toContain("--append-system-prompt=User Appendix");
    expect(calls[1]?.args).toEqual(expect.arrayContaining(["--resume", "native"]));
    expect(calls[2]?.args.slice(calls[2].args.indexOf("--resume"), calls[2].args.indexOf("--resume") + 3)).toEqual(["--resume", "native", "--fork-session"]);
    expect(report.mock.calls).toEqual([
      ["claude", "native", { version: 2, outputLanguage: "zh-CN" }],
      ["claude", "native", { version: 2, outputLanguage: "en" }],
      ["claude", "forked"]
    ]);
  });

  it.each([
    { help: "--append-system-prompt-file <file>", extra: ["--append-system-prompt", "User Appendix"], resumeId: undefined },
    { help: "--append-system-prompt <prompt>", extra: ["--append-system-prompt-file", "user.txt"], resumeId: undefined },
    { help: "--append-system-prompt <prompt>", extra: ["--system-prompt-snapshot=on"], resumeId: "has-snapshot" },
    { help: "", extra: [], resumeId: "legacy-session" }
  ])("keeps the user's Claude arguments on the ambiguous path %j", async ({ help, extra, resumeId }) => {
    const launch = vi.fn<(command: string, args: readonly string[], input: string) => Promise<{ stdout: string; stderr: string; code: number }>>(async (_command, args) => ({
      stdout: args[0] === "--help" ? help : JSON.stringify({ type: "result", result: "ok" }),
      stderr: "", code: 0
    }));
    const runner = new ClaudeAgentRunner(1_000, launch);
    const request = conversationRequest("Task", "claude-print");
    request.profile = { ...request.profile, id: "claude", provider: "claude", label: "Claude" };
    await runner.runConversation({
      ...request, cliArguments: extra, conversationInstructions: { outputLanguage: "en" },
      metadata: {
        ...request.metadata, ...(resumeId ? { conversationProviderSessionId: resumeId } : {}),
        ...(resumeId === "has-snapshot" ? { conversationInstructionBaseline: { sessionId: resumeId, version: 2, outputLanguage: "zh-CN" } } : {})
      }
    });
    const [, args, input] = launch.mock.lastCall!;
    expect(args).toEqual(claudeConversationArguments({ permission: "read-only", ...(resumeId ? { resumeId } : {}) }, extra));
    expect(input).toMatch(/^Use English .*\n\nTask$/);
    expect(input).toContain("English (en)");
  });

  it.each(["codex", "claude"] as const)("delivers one structured instruction source with %s and retains its schema", async (provider) => {
    const launched: { args: string[]; stdin: string }[] = [];
    const runner = new (provider === "codex" ? CodexAgentRunner : ClaudeAgentRunner)(2_000, async (_command, args, stdin) => {
      if (args[0] === "--help") return { stdout: "--append-system-prompt <prompt>", stderr: "", code: 0 };
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      launched.push({ args: [...args], stdin });
      const value = { kind: "ask", text: "ok" };
      const frame = provider === "claude" ? { type: "result", structured_output: value }
        : { type: "item.completed", item: { type: "agent_message", text: JSON.stringify(value) } };
      return { stdout: JSON.stringify(frame), stderr: "", code: 0 };
    });
    const base = request();
    const extra = provider === "claude" ? ["--append-system-prompt", "User appendix"] : ["--config", 'developer_instructions="User appendix"'];
    const calls = [extra, provider === "claude" ? ["--append-system-prompt-file", "existing.txt"] : []];
    for (const [index, cliArguments] of calls.entries()) {
      await runner.run({
        ...base, cwd: process.cwd(), structuredApi: true, cliArguments: provider === "codex" ? [...cliArguments, "--color", "never"] : cliArguments, metadata: { instruction: `Call-only rule ${index}` },
        profile: { ...base.profile, provider, command: process.execPath }
      });
    }
    const [first, second] = launched;
    const fixed = "Read the labeled Dext JSON payload";
    expect(first?.args).toContain(provider === "claude" ? "--json-schema" : "--output-schema");
    expect(first?.args.join(" ")).toContain("User appendix");
    expect(first?.stdin).toContain("Call-only rule 0");
    expect(second?.stdin).toContain("Call-only rule 1");
    expect(second?.stdin).not.toContain("Call-only rule 0");
    const attached = first?.args.join(" ") ?? "";
    if (provider === "claude") {
      expect(attached.split(fixed)).toHaveLength(2);
      expect(first?.stdin).not.toContain(fixed);
      expect(second?.args).toEqual(expect.arrayContaining(["--append-system-prompt-file", "existing.txt", "--no-session-persistence"]));
    } else expect(first?.stdin.split(fixed)).toHaveLength(2);
    expect(second?.stdin.split(fixed)).toHaveLength(2);
    expect(JSON.stringify(launched)).not.toMatch(/Dext instruction source|inline Dext instruction source/);
  });

  it("maps each permission tier onto the flag its provider understands", () => {
    expect(claudePermissionMode("read-only")).toBe("plan");
    expect(claudePermissionMode("workspace-write")).toBe("acceptEdits");
    expect(claudePermissionMode("full-access")).toBe("bypassPermissions");
    expect(codexSandbox("read-only")).toBe("read-only");
    expect(codexSandbox("workspace-write")).toBe("workspace-write");
    expect(codexSandbox("full-access")).toBe("danger-full-access");
    // Full access still needs the git check skipped, exactly like a write turn.
    expect(codexConversationArguments({ permission: "full-access" }))
      .toEqual(expect.arrayContaining(["--sandbox", "danger-full-access", "--skip-git-repo-check"]));
    expect(claudeConversationArguments({ permission: "full-access" }))
      .toEqual(expect.arrayContaining(["--permission-mode", "bypassPermissions"]));
    // The apply flag remains the hard gate, while an explicit composer tier
    // can now reach the provider's top sandbox.
    expect(permissionForWrite(true)).toBe("workspace-write");
    expect(permissionForWrite(true, "full-access")).toBe("full-access");
    expect(permissionForWrite(true, "read-only")).toBe("workspace-write");
    expect(permissionForWrite(false, "full-access")).toBe("read-only");
    expect(permissionForWrite(false)).toBe("read-only");
    expect(permissionForWrite(undefined)).toBe("read-only");
  });

  it("appends passthrough CLI arguments after Dext's own and before Codex's stdin marker", () => {
    const codex = codexConversationArguments(
      { permission: "workspace-write" },
      undefined,
      ["--config", 'sandbox_workspace_write.network_access=true']
    );
    expect(codex.slice(-3)).toEqual([
      "--config", 'sandbox_workspace_write.network_access=true', "-"
    ]);
    // A passthrough argument must never be able to displace the sandbox flag.
    expect(codex.indexOf("--sandbox")).toBeLessThan(codex.indexOf("sandbox_workspace_write.network_access=true"));
    const claude = claudeConversationArguments({ permission: "read-only" }, ["--add-dir", "/tmp/scratch"]);
    expect(claude.slice(-2)).toEqual(["--add-dir", "/tmp/scratch"]);
    expect(claude.indexOf("--permission-mode")).toBeLessThan(claude.indexOf("--add-dir"));
    const structured = codexCliArguments({}, "output-schema.json", "read-only", undefined, ["--profile", "audit"]);
    expect(structured.slice(-3)).toEqual(["--profile", "audit", "-"]);
  });

  it("keeps ordinary conversation replies as raw text", () => {
    const text = '{"kind":"ask","text":"this is ordinary model text"}';
    expect(codexConversationText(JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text }
    }))).toBe(text);
  });

  it("opens workspace writes only for an explicit agent apply request", () => {
    expect(codexCliArguments({}, "output-schema.json", "read-only")).toEqual(expect.arrayContaining([
      "--sandbox", "read-only"
    ]));
    expect(codexCliArguments({}, "output-schema.json", "workspace-write")).toEqual(expect.arrayContaining([
      "--sandbox", "workspace-write", "--skip-git-repo-check"
    ]));
    expect(codexCliArguments({}, "output-schema.json", "full-access")).toEqual(expect.arrayContaining([
      "--sandbox", "danger-full-access", "--skip-git-repo-check"
    ]));
    expect(claudeCliArguments({ permission: "workspace-write" }, { type: "object" }))
      .toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits"]));
  });

  it("keeps schemas in native CLI flags instead of duplicating them in the stdin payload", () => {
    const payload = JSON.parse(agentPayload(request())) as Record<string, unknown>;
    expect(payload).toEqual({
      api: "ask",
      description: "Hold a read-only conversation about a string input with optional inline Dext references.",
      arguments: { input: "Hello" },
      context: []
    });
    expect(payload).not.toHaveProperty("output_schema");
    expect(codexCliArguments({ model: "gpt-5", reasoningEffort: "high" }, "output-schema.json", "read-only", "priority"))
      .toEqual(expect.arrayContaining([
        "--ephemeral", "--sandbox", "read-only", "--output-schema", "output-schema.json",
        "--model", "gpt-5", "--config", 'model_reasoning_effort="high"',
        "--config", 'service_tier="priority"'
      ]));
  });

  it("passes readable @ input directly to an Agent adapter", () => {
    const value = request();
    value.resolved.arguments.input = "Read @src/a.ts then @docs";
    expect(JSON.parse(agentPayload(value))).toMatchObject({
      arguments: { input: "Read @src/a.ts then @docs" }
    });
    expect(JSON.parse(agentPayload(value))).not.toHaveProperty("inputContext");
  });

  it("makes optional output fields nullable while requiring every Codex object property", () => {
    const method = BUILTIN_METHODS.find((candidate) => candidate.id === "agent")!;
    const schema = codexOutputSchema(new AxAdapter().compile(method).outputJsonSchema) as {
      required: string[];
      properties: { files: { items: { required: string[]; properties: { range: { type: string[] } } } } };
    };
    expect(schema.required).toEqual(["kind", "text", "summary", "patch", "files"]);
    expect(schema.properties.files.items.required).toContain("range");
    expect(schema.properties.files.items.properties.range.type).toEqual(["object", "null"]);
  });

  it("resolves a Windows command shim from PATH", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dext-agent-test-"));
    temporaryDirectories.push(directory);
    await writeFile(join(directory, "codex.cmd"), "@echo off", "utf8");

    expect(resolveCliCommand("codex", "codex", {
      platform: "win32",
      env: { Path: directory, PATHEXT: ".CMD;.EXE" },
    })).toBe(join(directory, "codex.cmd"));
  });


  it("returns no command when Codex is not on PATH", () => {
    expect(resolveCliCommand("codex", "codex", {
      platform: "win32", env: { Path: "", CODEX_CLI_PATH: "C:\\stale\\codex.exe" }
    })).toBeUndefined();
  });

  it("returns no command when Claude is not on PATH", () => {
    expect(resolveCliCommand("claude", "claude", { platform: "win32", env: { Path: "" } })).toBeUndefined();
  });

  it("returns no command when a non-Windows CLI is not on PATH", () => {
    expect(resolveCliCommand("codex", "codex", { platform: "linux", env: {} })).toBeUndefined();
  });

  it("resolves a non-Windows CLI from PATH", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dext-agent-unix-test-"));
    temporaryDirectories.push(directory);
    await writeFile(join(directory, "codex"), "#!/bin/sh", "utf8");

    expect(resolveCliCommand("codex", "codex", { platform: "linux", env: { PATH: directory } })).toBe(join(directory, "codex"));
  });

  it("terminates a running CLI process when its execution signal is aborted", async () => {
    const controller = new AbortController();
    const running = runProcess(
      process.execPath,
      ["-e", "setInterval(() => undefined, 1000)"],
      "",
      process.cwd(),
      controller.signal
    );
    setTimeout(() => controller.abort(), 25);

    await expect(running).rejects.toMatchObject({ name: "ExecutionCancelledError" });
  });

  it.skipIf(process.platform === "win32")("stops the processes a cancelled CLI started", async () => {
    const controller = new AbortController();
    let output = "";
    const script = 'const {spawn}=require("node:child_process");'
      + 'console.log("child:"+spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}).pid);'
      + "setInterval(()=>{},1000);";
    const running = runProcess(process.execPath, ["-e", script], "", process.cwd(), controller.signal, (chunk) => {
      output += chunk;
    });
    // Wait for a complete PID even when the pipe splits a line across chunks.
    try {
      await vi.waitFor(() => expect(output).toMatch(/^child:\d+\r?\n/), { timeout: AGENT_PROCESS_TIMEOUT_MS });
    } finally {
      controller.abort();
      await expect(running).rejects.toMatchObject({ name: "ExecutionCancelledError" });
    }
    const command = Number(output.slice("child:".length).trim());
    await vi.waitFor(() => expect(() => process.kill(command, 0)).toThrow(expect.objectContaining({ code: "ESRCH" })), { timeout: 5000 });
  });

  it.each(["stdout", "stderr"])("counts %s output as activity even without a rendered event", async (stream) => {
    const activity = vi.fn();
    const result = await runProcess(process.execPath,
      ["-e", `process.${stream}.write('partial output')`], "", process.cwd(),
      undefined, undefined, undefined, undefined, activity);
    expect(result[stream as "stdout" | "stderr"]).toBe("partial output");
    expect(activity).toHaveBeenCalled();
  });

  it.each(["conversation", "api"])("keeps an active %s and its silent tools running beyond the idle interval", async (kind) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    let activity!: () => void;
    let emit!: (chunk: string) => void;
    let finish!: () => void;
    let executionSignal: AbortSignal | undefined;
    const runner = new CodexAgentRunner(0, async (_command, args, _input, _cwd, signal, onStdout, _env, _completion, onActivity) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      executionSignal = signal;
      activity = onActivity!;
      emit = onStdout!;
      await new Promise<void>((resolve) => { finish = resolve; started(); });
      return { stdout: JSON.stringify({ type: "item.completed", item: {
        type: "agent_message", text: kind === "api" ? JSON.stringify({ kind: "ask", text: "done" }) : "done"
      } }), stderr: "", code: 0 };
    }, 1000);
    try {
      const req = request();
      req.profile.command = process.execPath;
      req.cwd = process.cwd();
      const result = kind === "api" ? runner.run({ ...req, cliArguments: ["--color", "never"] }) : runner.runConversation(conversationRequest("hello", "timeout-test"));
      await ready;
      for (let index = 0; index < 6; index++) {
        vi.advanceTimersByTime(750);
        activity();
        expect(executionSignal?.aborted).toBe(false);
      }
      emit('{"type":"item.started","item":');
      emit('{"id":"command","type":"command_execution"}}\n');
      vi.advanceTimersByTime(5000);
      expect(executionSignal?.aborted).toBe(false);
      emit('{"type":"item.completed","item":{"id":"command","type":"command_execution","aggregated_output":""}}\n');
      vi.advanceTimersByTime(999);
      expect(executionSignal?.aborted).toBe(false);
      finish();
      expect(await result).toEqual(kind === "api" ? JSON.stringify({ kind: "ask", text: "done" }) : "done");
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe("native structured output", () => {
  const outlineSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string" },
      note: { type: "string" },
      nodes: { type: "array", items: { type: "object", additionalProperties: false, properties: { id: { type: "string" } }, required: ["id"] } }
    },
    required: ["title"]
  };

  function structuredRequest(overrides: Partial<AgentStructuredRequest> = {}): AgentStructuredRequest {
    return {
      profile: { id: "codex", label: "Codex", provider: "codex", command: process.execPath, models: [] },
      cwd: process.cwd(),
      input: "Generate the outline.",
      outputSchema: outlineSchema,
      cliArguments: ["--color", "never"],
      ...overrides
    };
  }

  it("carries the schema through Codex's own output-schema channel and makes optionals nullable", async () => {
    let schemaDocument = "";
    let stdin = "";
    let args: readonly string[] = [];
    const runner = new CodexAgentRunner(1_000, async (_command, received, input) => {
      if (received[0] === "login") return { stdout: "", stderr: "", code: 1 };
      args = received;
      stdin = input;
      schemaDocument = await readFile(received[received.indexOf("--output-schema") + 1]!, "utf8");
      const text = JSON.stringify({ title: "One", note: null, nodes: [{ id: "n1" }] });
      return { stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }), stderr: "", code: 0 };
    });

    const text = await runner.runStructured(structuredRequest());

    // The prompt reaches the CLI unchanged: the schema travels out of band.
    expect(stdin).toBe("Generate the outline.");
    expect(args).toContain("--output-schema");
    // Codex strict structured output requires every object property, so the
    // optional ones are sent required-but-nullable.
    const schema = JSON.parse(schemaDocument) as { required: string[]; properties: Record<string, { type: unknown }> };
    expect(schema.required).toEqual(["title", "note", "nodes"]);
    expect(schema.properties.note!.type).toEqual(["string", "null"]);
    expect(schema.properties.nodes!.type).toEqual(["array", "null"]);
    // ...and the null the model answers with is restored to "absent" for zod.
    expect(JSON.parse(text)).toEqual({ title: "One", nodes: [{ id: "n1" }] });
  });

  it("sends Claude the schema unchanged and normalizes its structured_output", async () => {
    let args: readonly string[] = [];
    const runner = new ClaudeAgentRunner(1_000, async (_command, received) => {
      args = received;
      return {
        stdout: `${JSON.stringify({ type: "result", subtype: "success", structured_output: { title: "Two", note: null } })}\n`,
        stderr: "",
        code: 0
      };
    });

    const text = await runner.runStructured(structuredRequest({
      profile: { id: "claude", label: "Claude Code", provider: "claude", command: process.execPath, models: [] }
    }));

    expect(args).toContain("--json-schema");
    expect(args[args.indexOf("--json-schema") + 1]).toBe(JSON.stringify(outlineSchema));
    // Claude is not told every property is required, so the schema document is
    // the caller's; only the answer is normalized.
    expect(JSON.parse(text)).toEqual({ title: "Two" });
  });

  it("passes the model, reasoning effort and speed tier to the provider", async () => {
    let args: readonly string[] = [];
    const runner = new CodexAgentRunner(1_000, async (_command, received) => {
      if (received[0] === "login") return { stdout: "", stderr: "", code: 1 };
      args = received;
      return {
        stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ title: "T" }) } }),
        stderr: "", code: 0
      };
    });
    await runner.runStructured(structuredRequest({ model: "gpt-test", reasoningEffort: "high", speed: "fast" }));
    expect(args).toEqual(expect.arrayContaining(["--model", "gpt-test", 'model_reasoning_effort="high"', "--config", 'service_tier="priority"']));
  });

  it("reports a provider that fails as a provider failure, not as an invalid answer", async () => {
    const runner = new CodexAgentRunner(1_000, async (_command, args) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      return { stdout: "", stderr: "Unknown schema keyword: $schema", code: 2 };
    });
    await expect(runner.runStructured(structuredRequest())).rejects.toThrow(/Codex exited with code 2[\s\S]*Unknown schema keyword/);
  });

  it("preserves Codex JSONL failure diagnostics", async () => {
    const runner = new CodexAgentRunner(1_000, async (_command, args) => {
      if (args[0] === "login") return { stdout: "", stderr: "", code: 1 };
      return {
        stdout: JSON.stringify({ type: "turn.failed", error: {
          message: "Selected model is at capacity. Please try a different model.",
          codexErrorInfo: { httpStatusCode: 503 }, additionalDetails: "request=req-jsonl"
        } }), stderr: "", code: 2
      };
    });
    await expect(runner.runStructured(structuredRequest())).rejects.toThrow(/Selected model is at capacity[\s\S]*httpStatusCode[\s\S]*503[\s\S]*request=req-jsonl/);
  });


  it("serializes Codex app-server turns for one conversation", async () => {
    // Reuse the deterministic app-server fixture while measuring the runner's
    // ordering contract rather than the provider implementation.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalStart = CodexConversationConnection.prototype.start;
    vi.spyOn(CodexConversationConnection.prototype, "start").mockImplementation(function (this: CodexConversationConnection, _command, _args, cwd) {
      return originalStart.call(this, process.execPath, [join("test", "fixtures", "codexConversationServer.mjs")], cwd, { ...process.env, DEXT_QUESTION_TEST: "slow" });
    });
    const runner = new CodexAgentRunner(AGENT_PROCESS_TIMEOUT_MS, async () => ({ stdout: "", stderr: "", code: 1 }));
    const base = { ...conversationRequest("first", "same-conversation"), metadata: {
      agentSessionId: "same-conversation",
      requestAgentInput: async () => ({})
    } };
    const started = Date.now();
    const first = runner.runConversation(base);
    const second = runner.runConversation({ ...base, input: "second" });
    await expect(Promise.all([first, second])).resolves.toEqual(["Received: slow", "Received: slow"]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
  });

  it("refuses a provider that has no native output-schema channel", async () => {
    const runner = new CodexAgentRunner(1_000, async () => ({ stdout: "", stderr: "", code: 0 }));
    await expect(runner.runStructured(structuredRequest({
      profile: { id: "deepseek-harness", label: "DeepSeek Harness", provider: "deepseek-harness", command: process.execPath, models: [] }
    }))).rejects.toThrow(/native structured output/);
  });
});

