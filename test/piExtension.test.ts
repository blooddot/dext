import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PiBridge } from "../src/features/agents/host/piBridge.js";
interface Tool { name: string; parameters: unknown; constrainedSampling?: unknown; execute(id: string, args: unknown, signal?: AbortSignal): Promise<{ content: { text: string }[]; isError: boolean; terminate?: boolean }> }
interface SettleEvent { outcome: string; context: { canContinue: boolean } }
interface Boundary { continue?: boolean; entries?: { type: string; display: boolean }[] }
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100));
const bridges: PiBridge[] = [], shutdowns: (() => void)[] = [];
const previous = { endpoint: process.env.DEXT_PI_BRIDGE, token: process.env.DEXT_PI_BRIDGE_TOKEN };
afterEach(() => {
  shutdowns.splice(0).forEach((close) => close()); bridges.splice(0).forEach((bridge) => bridge.dispose());
  if (previous.endpoint === undefined) delete process.env.DEXT_PI_BRIDGE; else process.env.DEXT_PI_BRIDGE = previous.endpoint;
  if (previous.token === undefined) delete process.env.DEXT_PI_BRIDGE_TOKEN; else process.env.DEXT_PI_BRIDGE_TOKEN = previous.token;
});
describe("shipped Pi extension", () => {
  it("forwards dext_shell through the host and rejects malformed commands before execution", async () => {
    const handle = vi.fn(async () => ({ status: "ok" }));
    const bridge = new PiBridge({ permission: "read-only", tools: ["dext_shell"], mcpServers: [] }, handle);
    bridges.push(bridge);
    process.env.DEXT_PI_BRIDGE = bridge.endpoint;
    process.env.DEXT_PI_BRIDGE_TOKEN = bridge.token;
    const tools = new Map<string, Tool>();
    const module = await import(pathToFileURL(resolve("media/pi-extension.mjs")).href) as { default(api: object): Promise<void> };
    await module.default({ registerTool: (tool: Tool) => tools.set(tool.name, tool),
      on: (event: string, listener: () => void) => { if (event === "session_shutdown") shutdowns.push(listener); } });
    await bridge.ready();
    const tool = tools.get("dext_shell")!;
    expect(await tool.execute("call", { command: "git status" })).toMatchObject({ isError: false });
    expect(await tool.execute("invalid", { command: "git\0status" })).toMatchObject({ isError: true });
    expect(handle).toHaveBeenCalledOnce();
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({ kind: "shell", command: "git status" }));
  });
  it("checks the host before an idle Pi wake or compaction and aborts when the worktree moved", async () => {
    let valid = true;
    const check = vi.fn(() => Promise.resolve({ status: valid ? "accepted" : "rejected" }));
    const bridge = new PiBridge({ permission: "full-access", tools: [], mcpServers: [], validateWorktree: true }, check);
    bridges.push(bridge);
    process.env.DEXT_PI_BRIDGE = bridge.endpoint;
    process.env.DEXT_PI_BRIDGE_TOKEN = bridge.token;
    const abort = vi.fn();
    type Listener = (event: { toolName?: string }, context: { abort: () => void }) => unknown;
    const listeners = new Map<string, Listener[]>();
    const module = await import(pathToFileURL(resolve("media/pi-extension.mjs")).href) as { default(api: object): Promise<void> };
    await module.default({
      registerTool: () => {},
      on: (event: string, listener: Listener) => listeners.set(event, [...(listeners.get(event) ?? []), listener]),
      getActiveTools: () => [], setActiveTools: () => {}, registerMcpServer: () => {}
    });
    shutdowns.push(() => { listeners.get("session_shutdown")?.[0]?.({}, { abort }); });
    await bridge.ready();
    bridge.clearTurn(); await tick();
    await listeners.get("before_agent_start")?.[0]?.({}, { abort });
    expect(abort).not.toHaveBeenCalled();
    valid = false;
    await listeners.get("before_agent_start")?.[0]?.({}, { abort });
    expect(await listeners.get("session_before_compact")?.[0]?.({}, { abort })).toEqual({ cancel: true });
    expect(await listeners.get("tool_call")?.[0]?.({ toolName: "write" }, { abort })).toMatchObject({ block: true });
    expect(abort).toHaveBeenCalledTimes(3);
    expect(check).toHaveBeenCalledTimes(4);
  });
  it("registers the real schema, carries structured arguments and guards hidden tools", async () => {
    const schema = { type: "object", properties: { value: { type: "string" } }, required: ["value"] };
    const requests: unknown[] = [];
    const bridge = new PiBridge({ permission: "read-only", tools: ["read", "dext_submit_result", "dext_fetch"], mcpServers: [], resultSchema: schema }, async (request) => {
      requests.push(request);
      if (request.kind === "plan_todo") return { status: "accepted" };
      return request.kind === "fetch"
        ? { status: "ok", url: request.url, contentType: "text/plain", text: "body", truncated: false }
        : { status: request.kind === "submit_result" && (request.args as { value?: string }).value === "ok" ? "accepted" : "rejected", diagnostics: "value is required" };
    });
    bridges.push(bridge); process.env.DEXT_PI_BRIDGE = bridge.endpoint; process.env.DEXT_PI_BRIDGE_TOKEN = bridge.token;
    const tools = new Map<string, Tool>(); let guard: ((event: { toolName: string }) => unknown) | undefined;
    const module = await import(pathToFileURL(resolve("media/pi-extension.mjs")).href) as { default(api: object): Promise<void> };
    await module.default({ registerTool: (tool: Tool) => tools.set(tool.name, tool),
      on: (event: string, listener: (event: { toolName: string }) => unknown) => { if (event === "tool_call") guard = listener; else if (event === "session_shutdown") shutdowns.push(() => { listener({ toolName: "" }); }); },
      getActiveTools: () => [...tools.keys()], setActiveTools: () => {}, registerMcpServer: () => { throw new Error("Read-only MCP must stay disabled"); } });
    await bridge.ready();
    expect(tools.get("dext_submit_result")?.parameters).toEqual(schema);
    expect(guard?.({ toolName: "bash" })).toMatchObject({ block: true });
    expect(guard?.({ toolName: "read" })).toBeUndefined();
    expect(await tools.get("dext_submit_result")!.execute("one", { value: "ok" })).toMatchObject({ isError: false, terminate: true });
    const rejected = await tools.get("dext_submit_result")!.execute("two", {});
    expect(rejected).toMatchObject({ isError: true });
    expect(rejected.terminate).toBeUndefined();
    expect([...tools.keys()]).toContain("dext_fetch");
    expect(tools.get("dext_fetch")?.parameters).toEqual({ type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false });
    expect(guard?.({ toolName: "dext_fetch" })).toBeUndefined();
    expect(await tools.get("dext_fetch")!.execute("three", { url: "https://example.com/readme.txt" })).toMatchObject({ isError: false });
    expect(requests.at(-1)).toMatchObject({ kind: "fetch", url: "https://example.com/readme.txt" });
    expect(await tools.get("dext_update_todos")!.execute("five", { updates: [{ id: "plan-1", status: "completed" }] })).toMatchObject({ isError: false });
    expect(requests.at(-1)).toMatchObject({ kind: "plan_todo", report: { updates: [{ id: "plan-1", status: "completed" }] } });
    expect(guard?.({ toolName: "mcp__arbitrary_write" })).toMatchObject({ block: true });
    expect(tools.get("dext_submit_result")?.constrainedSampling).toEqual({ type: "json_schema", strict: "prefer" });
    expect((tools.get("dext_submit_result")?.constrainedSampling as { strict: string }).strict).not.toBe("require");
    bridge.clearTurn(); await tick();
    const unavailable = await tools.get("dext_submit_result")!.execute("six", { value: "ok" });
    expect(unavailable).toMatchObject({ isError: true });
    expect(unavailable.terminate).toBeUndefined();
  });
  it("forwards the argument shape Pi's schema coercion produces unchanged", async () => {
    // Pi validates and coerces tool arguments before a tool runs: an optional
    // property submitted as null is dropped, and a single value for an array
    // parameter arrives already wrapped. Dext must forward that shape as is.
    const schema = { type: "object", properties: { value: { type: "string" }, note: { type: ["string", "null"] } }, required: ["value"], additionalProperties: false };
    const requests: { kind: string; args?: unknown; questions?: unknown }[] = [];
    const bridge = new PiBridge({ permission: "read-only", tools: ["read", "dext_submit_result", "dext_request_user_input"], mcpServers: [], resultSchema: schema },
      async (request) => { requests.push(request as { kind: string }); return { status: "accepted" }; });
    bridges.push(bridge); process.env.DEXT_PI_BRIDGE = bridge.endpoint; process.env.DEXT_PI_BRIDGE_TOKEN = bridge.token;
    const tools = new Map<string, Tool>();
    const module = await import(pathToFileURL(resolve("media/pi-extension.mjs")).href) as { default(api: object): Promise<void> };
    await module.default({ registerTool: (tool: Tool) => tools.set(tool.name, tool), on: (event: string, listener: (payload: unknown) => unknown) => {
      if (event === "session_shutdown") shutdowns.push(() => { listener({}); });
    }, getActiveTools: () => [...tools.keys()], setActiveTools: () => {}, registerMcpServer: () => {} });
    await bridge.ready();
    expect(tools.get("dext_submit_result")?.parameters).toEqual(schema);
    expect(tools.get("dext_request_user_input")?.parameters).toMatchObject({ properties: { questions: { type: "array" } } });
    expect(await tools.get("dext_submit_result")!.execute("one", { value: "ok" })).toMatchObject({ isError: false, terminate: true });
    const submitted = requests.at(-1) as { kind: string; args?: Record<string, unknown> };
    expect(submitted.kind).toBe("submit_result");
    expect(submitted.args).toEqual({ value: "ok" });
    expect(submitted.args && "note" in submitted.args).toBe(false);
    const question = { id: "q1", question: "Choose" };
    expect(await tools.get("dext_request_user_input")!.execute("two", { questions: [question] })).toMatchObject({ isError: false });
    const asked = requests.at(-1) as { kind: string; questions?: unknown };
    expect(asked.kind).toBe("question");
    expect(asked.questions).toMatchObject([{ id: "q1", question: "Choose" }]);
    expect(Array.isArray(asked.questions) && (asked.questions as unknown[]).length).toBe(1);
  });
  it("nudges one result submission before a typed turn settles without one", async () => {
    const schema = { type: "object", properties: { value: { type: "string" } }, required: ["value"] };
    const bridge = new PiBridge({ permission: "read-only", tools: ["read", "dext_submit_result"], mcpServers: [], resultSchema: schema }, async () => ({ status: "accepted" }));
    bridges.push(bridge); process.env.DEXT_PI_BRIDGE = bridge.endpoint; process.env.DEXT_PI_BRIDGE_TOKEN = bridge.token;
    let toolVisible = true;
    let start: ((event: { systemPrompt: string }) => { systemPrompt: string }) | undefined;
    const tools = new Map<string, Tool>(); let settle: ((event: SettleEvent) => Boundary | undefined) | undefined;
    const module = await import(pathToFileURL(resolve("media/pi-extension.mjs")).href) as { default(api: object): Promise<void> };
    await module.default({ registerTool: (tool: Tool) => tools.set(tool.name, tool),
      on: (event: string, listener: (payload: unknown) => unknown) => {
        if (event === "before_agent_start") start = listener as typeof start;
        if (event === "agent_before_settle") settle = listener as (event: SettleEvent) => Boundary | undefined;
        else if (event === "session_shutdown") shutdowns.push(() => { listener({}); });
      },
      getActiveTools: () => toolVisible ? [...tools.keys()] : [], setActiveTools: () => {}, registerMcpServer: () => {} });
    await bridge.ready();
    const ready = { outcome: "completed", context: { canContinue: true } };
    expect(start!({ systemPrompt: "User rules" }).systemPrompt).toBe("User rules\n\nSubmit the result through dext_submit_result.");
    toolVisible = false;
    expect(start!({ systemPrompt: "User rules" }).systemPrompt).toBe("User rules\n\nReturn only the JSON result matching this schema:\n" + JSON.stringify(schema));
    expect(settle!(ready)).toBeUndefined();
    toolVisible = true;
    expect(settle!(ready)).toMatchObject({ continue: true, entries: [{ type: "custom_message", display: false }] });
    expect(settle!(ready)).toBeUndefined();
    bridge.beginTurn(); await tick();
    expect(settle!({ outcome: "completed", context: { canContinue: false } })).toBeUndefined();
    expect(settle!({ outcome: "error", context: { canContinue: true } })).toBeUndefined();
    expect(settle!(ready)).toMatchObject({ continue: true });
    bridge.beginTurn(); await tick();
    expect(await tools.get("dext_submit_result")!.execute("one", { value: "ok" })).toMatchObject({ isError: false });
    expect(settle!(ready)).toBeUndefined();
  });
  it("keeps the host's own MCP server in a read-only turn and nothing else", async () => {
    const bridge = new PiBridge({ permission: "read-only", tools: ["read"], plugins: true, mcpServers: [{ name: "dext_frames", command: "node", args: ["frames.mjs"], env: {} }] }, async () => ({ status: "accepted" }));
    bridges.push(bridge); process.env.DEXT_PI_BRIDGE = bridge.endpoint; process.env.DEXT_PI_BRIDGE_TOKEN = bridge.token;
    const registered: { name: string; config: { exposure?: string } }[] = [];
    let guard: ((event: { toolName: string }) => unknown) | undefined;
    const module = await import(pathToFileURL(resolve("media/pi-extension.mjs")).href) as { default(api: object): Promise<void> };
    await module.default({ registerTool: () => {}, getActiveTools: () => [], setActiveTools: () => {},
      on: (event: string, listener: (payload: { toolName: string }) => unknown) => { if (event === "tool_call") guard = listener as typeof guard; else if (event === "session_shutdown") shutdowns.push(() => { listener({ toolName: "" }); }); },
      registerMcpServer: (name: string, config: { exposure?: string }) => registered.push({ name, config }) });
    await bridge.ready();
    expect(registered).toEqual([{ name: "dext_dext_frames", config: expect.objectContaining({ exposure: "direct" }) }]);
    expect(guard?.({ toolName: "mcp__dext_dext_frames__dext_video_frames" })).toBeUndefined();
    expect(guard?.({ toolName: "mcp__filesystem__write_file" })).toMatchObject({ block: true });
  });
});
