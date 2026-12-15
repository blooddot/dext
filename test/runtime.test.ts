import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxAdapter } from "../src/features/agents/domain/axAdapter.js";
import { CONVERSATION_SKILL_MANIFEST_HEADER, conversationInstructionDelivery, inlineConversationInput } from "../src/features/agents/domain/conversationInstructions.js";
import { DefaultAgentRunner } from "../src/features/agents/host/agentRouter.js";
import { PiAgentRunner } from "../src/features/agents/host/piAgentRunner.js";
import { DeepSeekHarnessRunner } from "../src/features/agents/host/deepseekHarnessRunner.js";
import type { ResolvedOutputLanguage } from "../src/shared/contracts/conversationInstructions.js";
import { BUILTIN_METHODS } from "../src/features/workflow/domain/builtins.js";
import { ContextResolver } from "../src/features/workflow/host/contextResolver.js";
import type { ContextHost } from "../src/shared/contracts/context.js";
import { ExecutionCancelledError } from "../src/shared/protocol/executionErrors.js";
import { parseMcpManifest } from "../src/features/mcp/domain/mcpManifest.js";
import { MethodRegistry } from "../src/features/workflow/domain/registry.js";
import { parseAgentResult } from "../src/shared/protocol/resultBoundary.js";
import { DextRuntime, type RuntimeResultRepairRequest, type DeterministicHandler } from "../src/features/workflow/host/runtime.js";
import { dextResultSchema, mcpRawResultSchema } from "../src/shared/contracts/schemas.js";
import { UI_VIEW_MAX_BYTES, UI_VIEW_MAX_DEPTH, UI_VIEW_MAX_NODES, UI_VIEW_NODE_TYPES } from "../src/shared/contracts/uiView.js";
import { prepareHistoryTrace } from "../src/features/conversations/domain/agentTraceReplay.js";
import { renderHistoryRecord } from "../src/features/conversations/presentation/historyRender.js";
import { agentPayload, CliAgentRunner, type AgentConversationRequest, type AgentExecutionRequest, type AgentStructuredRequest } from "../src/features/agents/host/agentRunner.js";
import type { UiFormDefinition } from "../src/shared/contracts/uiForm.js";
import type {
  AgentResult,
  AgentStreamEvent,
  InvocationArgument,
  InvocationAst,
  InvocationValue,
  McpProcessEvent,
  PatchResult,
  TerminalResult
} from "../src/shared/contracts/types.js";
import { conversation, createConversationHarness, defaultSelection } from "./conversationHarness.js";

const EMPTY_SKILL_MANIFEST = `${CONVERSATION_SKILL_MANIFEST_HEADER}\n[]`;

const host: ContextHost = {
  selection: async () => ({ uri: "file:///x.ts", content: "const x = 1;", version: 1 }),
  activeFile: async () => ({ uri: "file:///x.ts", content: "const x = 1;", version: 1 }),
  file: async (path) => ({ uri: `file:///${path}`, content: "export const y = 2;", version: 1 }),
  symbol: async () => undefined,
  dir: async (path) => ({ kind: "dirRef", uri: `file:///${path}`, path })
};

function setup(handlers: Record<string, DeterministicHandler> = {}) {
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  const runtime = new DextRuntime(registry, new ContextResolver(host), undefined, {
    ...handlers,
    terminalRun: async ({ arguments: args }) => ({
      kind: "terminal",
      status: "succeeded",
      command: typeof args.command === "string" ? args.command : "",
      cwd: ".",
      exit_code: 0,
      stdout: "",
      stderr: "",
      duration_ms: 0
    })
  });
  return { registry, runtime };
}

/** One InvocationAst argument, the only shape the runtime accepts. */
function arg(name: string, value: InvocationValue): InvocationArgument {
  return { name, value };
}

/** A code-sourced invocation, which is what the runtime executes directly now
 * that the language layer no longer compiles programs for it. */
function invoke(method: string, args: InvocationArgument[] = []): InvocationAst {
  return { kind: "invocation", method, arguments: args, source: "code" };
}

function agentCall(apply: boolean | undefined, input = "work"): InvocationAst {
  return invoke("agent", apply === undefined
    ? [arg("input", input)]
    : [arg("input", input), arg("apply", apply)]);
}

function selectFakeAgent(runtime: DextRuntime): void {
  runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
  runtime.setAgentSelection({ profileId: "codex" });
}

/** The public arguments each ui.* method requires. */
function uiArguments(action: string): InvocationArgument[] {
  if (["select", "radio", "checkbox"].includes(action)) return [arg("label", "Pick"), arg("options", ["a", "b"])];
  if (action === "input") return [arg("label", "Text")];
  if (action === "form") return [arg("title", "Form"), arg("fields", [])];
  return [arg("message", "Continue?")];
}

/** A trusted runtime whose registry carries one MCP manifest's methods. */
function mcpSetup(manifest: unknown): { registry: MethodRegistry; runtime: DextRuntime } {
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  const loaded = parseMcpManifest(JSON.stringify(manifest), "team.jsonc");
  expect(loaded.diagnostics).toEqual([]);
  registry.registerMany(loaded.methods, "project");
  const runtime = new DextRuntime(registry, new ContextResolver(host));
  runtime.setWorkspaceTrusted(true);
  return { registry, runtime };
}

describe("Dext runtime", () => {
  describe("ui.render", () => {
    const call = (nodes: unknown) => invoke("ui.render", [arg("nodes", nodes as InvocationValue)]);
    const leaf = { type: "Text", text: "Visible" };
    const nested = (depth: number, content: unknown = leaf): unknown => depth === 1
      ? content : { type: depth % 2 === 0 ? "TraceLine" : "Trace", children: [nested(depth - 1, content)] };

    it("registers a strict recursive signature and records display nodes in supplied order", async () => {
      const { registry, runtime } = setup();
      const contract = new AxAdapter().compile(registry.get("ui.render")!);
      expect(contract.inputJsonSchema).toHaveProperty("$defs");
      expect(contract.outputJsonSchema).toHaveProperty("$defs");
      const nodes = [
        { type: "Markdown", source: "**first**" },
        { type: "Trace", ordered: true, children: [{ type: "TraceLine", status: "completed", children: [
          { type: "TraceTitle", text: "Checks" }, { type: "TraceDescription", text: "Passed" },
          { type: "Trace", children: [{ type: "TraceLine", children: [leaf] }] }
        ] }] },
        { type: "TraceLine", children: [] },
        { type: "TraceIcon", icon: "check" },
        { type: "TraceTitle", text: "Title" },
        { type: "TraceDescription", text: "Description", tone: "muted" },
        leaf, { type: "Code", text: "file.ts" }, { type: "CodeBlock", code: "const x = 1" },
        { type: "Separator" }, { type: "Badge", text: "Queued", status: "pending" },
        { type: "Spinner", label: "Waiting" }, { type: "Alert", text: "Notice", tone: "info" },
        { type: "Stack", children: [
          { type: "Section", title: "Checks", description: "Daily report", children: [
            { type: "Inline", gap: "lg", wrap: false, children: [leaf, { type: "Badge", text: "OK", status: "completed", tone: "info" }] },
            { type: "Trace", children: [{ type: "TraceLine", children: [leaf] }] },
            { type: "Empty", text: "No failures" }
          ] }
        ] },
        { type: "Section", title: "Summary", children: [] },
        { type: "Inline", children: [] },
        { type: "Empty", text: "No pending checks" }
      ];
      expect(nodes.map((node) => node.type).sort()).toEqual([...UI_VIEW_NODE_TYPES].sort());
      await expect(runtime.execute(call(nodes))).resolves.toMatchObject({ result: { kind: "view", nodes } });
      expect(dextResultSchema.parse({ kind: "view", nodes })).toEqual({ kind: "view", nodes });
      await expect(runtime.execute(call([]))).resolves.toMatchObject({ result: { kind: "view", nodes: [] } });
      await expect(runtime.execute(call([nested(UI_VIEW_MAX_DEPTH)]))).resolves.toHaveProperty("result.kind", "view");
    });

    it("rejects null, non-JSON values and omitted nodes", async () => {
      const { runtime } = setup();
      await expect(runtime.execute(invoke("ui.render"))).rejects.toThrow("nodes");
      await expect(runtime.execute(call(null))).rejects.toThrow("nodes");
      await expect(runtime.execute(call([null]))).rejects.toThrow("nodes[0]");
      await expect(runtime.execute(call([{ type: "Text", text: null }]))).rejects.toThrow("nodes[0].text");
      await expect(runtime.execute(call([{ type: "Text", text: new Date() }]))).rejects.toThrow("nodes[0].text");
      await expect(runtime.execute(call([{ type: "Text", text: undefined }]))).rejects.toThrow("nodes[0].text");
      await expect(runtime.execute(call([Object.assign(Object.create({}), leaf)]))).rejects.toThrow("nodes[0]");
      await expect(runtime.execute(call([{ type: "Spinner", label: " " }]))).rejects.toThrow("nodes[0].label");
      await expect(runtime.execute(call([{ type: "TraceIcon", icon: "custom" }]))).rejects.toThrow("nodes[0].icon");
    });

    it("rejects deep invalid children and every raw host field with its node path", async () => {
      const { runtime } = setup();
      await expect(runtime.execute(call([{ type: "Trace", children: [leaf] }]))).rejects.toThrow("nodes[0].children[0].type");
      await expect(runtime.execute(call([{ type: "TraceLine", children: [{ type: "TraceLine", children: [] }] }]))).rejects.toThrow("nodes[0].children[0].type");
      for (const key of ["tag", "html", "class", "className", "style", "onClick", "handlerId", "id", "aria-label", "data-code", "__proto__"]) {
        const invalidLeaf = { ...leaf, [key]: "forbidden" };
        await expect(runtime.execute(call([leaf, nested(3, invalidLeaf)]))).rejects.toThrow(`nodes[1].children[0].children[0]: Unrecognized key: "${key}"`);
      }
      for (const type of ["Unknown", "TraceCollapsible", "Form", "Dialog", "Button", "Select", "Input", "Checkbox", "Table", "Tooltip"]) {
        await expect(runtime.execute(call([leaf, nested(3, { type })]))).rejects.toThrow("nodes[1].children[0].children[0].type");
      }
    });

    it("bounds node count, depth and UTF-8 size before producing a result", async () => {
      const { runtime } = setup();
      await expect(runtime.execute(call(Array.from({ length: UI_VIEW_MAX_NODES + 1 }, () => leaf))))
        .rejects.toThrow(`nodes: UI tree exceeds ${UI_VIEW_MAX_NODES} nodes`);
      await expect(runtime.execute(call([nested(UI_VIEW_MAX_DEPTH + 1)]))).rejects.toThrow(`UI tree exceeds ${UI_VIEW_MAX_DEPTH} levels`);
      await expect(runtime.execute(call([{ ...leaf, text: "中".repeat(Math.ceil(UI_VIEW_MAX_BYTES / 3)) }])))
        .rejects.toThrow(`nodes: UI tree exceeds ${UI_VIEW_MAX_BYTES} UTF-8 bytes`);
      expect(dextResultSchema.safeParse({ kind: "view", nodes: [{ ...leaf, html: "<b>x</b>" }] }).success).toBe(false);
    });

    it("validates layout depth, section names, and child and field discriminators", async () => {
      const { runtime } = setup();
      const layout = (depth: number): unknown => depth === 1 ? leaf : { type: "Stack", children: [layout(depth - 1)] };
      await expect(runtime.execute(call([layout(UI_VIEW_MAX_DEPTH)]))).resolves.toHaveProperty("result.kind", "view");
      await expect(runtime.execute(call([layout(UI_VIEW_MAX_DEPTH + 1)])))
        .rejects.toThrow(`nodes[0]${".children[0]".repeat(UI_VIEW_MAX_DEPTH)}: UI tree exceeds ${UI_VIEW_MAX_DEPTH} levels`);
      const invalidNodes = [
        [{ type: "Stack", gap: "xl", children: [] }, "nodes[0].gap"],
        [{ type: "Inline", wrap: "false", children: [] }, "nodes[0].wrap"],
        [{ type: "Section", title: "  ", children: [] }, "nodes[0].title: A Section requires a visible title."],
        [{ type: "Section", title: "Results", children: [{ type: "TraceLine", children: [] }] }, "nodes[0].children[0].type"],
        [{ type: "Section", title: "Results", children: [{ type: "TraceTitle", text: "Loose title" }] }, "nodes[0].children[0].type"],
        [{ type: "TraceLine", children: [{ type: "Stack", children: [] }] }, "nodes[0].children[0].type"],
        [{ type: "Empty", text: " " }, "nodes[0].text: An Empty requires visible text."],
        [{ type: "Badge", text: "Pending", tone: "pending" }, "nodes[0].tone"]
      ] as const;
      for (const [node, path] of invalidNodes) {
        await expect(runtime.execute(call([node]))).rejects.toThrow(path);
      }
    });
  });
  it("builds strict contracts for public builtins", () => {
    const { registry } = setup();
    const ask = new AxAdapter().compile(registry.get("ask")!);
    expect(ask.inputSchema.safeParse({ input: "hello" }).success).toBe(true);
    expect(ask.inputSchema.safeParse({ input: "hello", echo: true }).success).toBe(true);
    expect(ask.inputSchema.safeParse({ message: "hello" }).success).toBe(false);
    // Only the model-backed calls take `echo`; a terminal call has no Output card to begin with.
    expect(new AxAdapter().compile(registry.get("terminal")!).inputSchema.safeParse({ command: "ls", echo: true }).success).toBe(false);
    const agent = new AxAdapter().compile(registry.get("agent")!);
    expect(agent.outputSchema.safeParse({ kind: "agent", text: "done" }).success).toBe(true);
    expect(agent.outputSchema.safeParse({ kind: "agent", text: "done", extra: true }).success).toBe(false);
    expect(registry.get("chat")).toBeUndefined();
    expect(registry.get("code.edit")).toBeUndefined();
  });

  it("compiles strict contracts for terminal, ui.form and apply", () => {
    const { registry } = setup();
    const terminal = new AxAdapter().compile(registry.get("terminal")!);
    expect(terminal.inputSchema.safeParse({ command: "echo hi" }).success).toBe(true);
    expect(terminal.inputSchema.safeParse({ command: "echo hi", extra: true }).success).toBe(false);
    expect(terminal.outputJsonSchema).toMatchObject({
      properties: { status: { enum: ["succeeded", "failed", "timed_out"] } }
    });

    const form = new AxAdapter().compile(registry.get("ui.form")!);
    expect(form.inputSchema.safeParse({ title: "Review", fields: [] }).success).toBe(true);
    expect(form.inputSchema.safeParse({ fields: [] }).success).toBe(false);
    expect(form.outputSchema.safeParse({ kind: "ui", type: "form", status: "cancelled", answers: {} }).success).toBe(true);
    expect(form.outputSchema.safeParse({ kind: "ui", type: "confirm", confirmed: true }).success).toBe(false);

    const apply = new AxAdapter().compile(registry.get("apply")!);
    expect(apply.inputSchema.safeParse({ result: { kind: "ask", text: "x" } }).success).toBe(true);
    expect(apply.inputSchema.safeParse({}).success).toBe(false);
  });

  it("rejects unknown methods, duplicate arguments and wrong argument types", async () => {
    const { runtime } = setup();
    await expect(runtime.execute(invoke("nope"))).rejects.toThrow("Unknown method 'nope'.");
    await expect(runtime.execute(invoke("ask", [arg("input", "a"), arg("input", "b")])))
      .rejects.toThrow("Argument 'input' is provided more than once.");
    await expect(runtime.execute(invoke("ask", [arg("input", 123)]))).rejects.toThrow(/input/);
  });

  it("passes terminal environment variables through the generic terminal API", async () => {
    const registry = new MethodRegistry();
    registry.registerMany(BUILTIN_METHODS, "builtin");
    let received: Record<string, unknown> | undefined;
    const runtime = new DextRuntime(registry, new ContextResolver(host), undefined, {
      terminalRun: async ({ arguments: args }) => {
        received = args as Record<string, unknown>;
        return { kind: "terminal", status: "succeeded", command: typeof args.command === "string" ? args.command : "", cwd: ".", exit_code: 0, stdout: "", stderr: "", duration_ms: 0 };
      }
    });
    await runtime.execute(invoke("terminal", [
      arg("command", "tool run"),
      arg("env", { TASK_TITLE: "Login fails" })
    ]));
    expect(received).toMatchObject({ command: "tool run", env: { TASK_TITLE: "Login fails" } });
  });

  it("returns the terminal handler's complete result unchanged", async () => {
    const registry = new MethodRegistry();
    registry.registerMany(BUILTIN_METHODS, "builtin");
    const terminalResult: TerminalResult = {
      kind: "terminal",
      status: "failed",
      command: "exit 7",
      cwd: ".",
      exit_code: 7,
      stdout: "",
      stderr: "failed",
      duration_ms: 3
    };
    const runtime = new DextRuntime(registry, new ContextResolver(host), undefined, {
      terminalRun: () => terminalResult
    });
    const response = await runtime.execute(invoke("terminal", [arg("command", "exit 7")]));
    expect(response.result).toEqual(terminalResult);
  });

  it.each(["select", "radio", "checkbox", "input", "confirm", "alert", "form"])(
    "runs ui.%s through metadata.ui and returns its typed result",
    async (action) => {
      const { runtime } = setup();
      const forms: UiFormDefinition[] = [];
      const response = await runtime.execute(invoke(`ui.${action}`, uiArguments(action)), [], {
        ui: {
          form: async (form) => {
            forms.push(form);
            return { kind: "ui", type: "form", status: "cancelled", answers: {} };
          }
        }
      });
      expect(forms).toHaveLength(1);
      expect(response.method.id).toBe(`ui.${action}`);
      expect(response.result).toMatchObject({ kind: "ui", type: action });
    }
  );

  it("requires an interactive host for ui handlers", async () => {
    const { runtime } = setup();
    await expect(runtime.execute(invoke("ui.confirm", [arg("message", "Continue?")])))
      .rejects.toThrow("requires an interactive Dext host");
  });

  it("returns a submitted form with the pressed action and its validated answers", async () => {
    const { runtime } = setup();
    const response = await runtime.execute(
      invoke("ui.form", [
        arg("title", "Review"),
        arg("fields", [{ id: "run", type: "radio", label: "Run?", options: ["yes", "no"] }]),
        arg("actions", [{ id: "approve", label: "Approve" }, { id: "revise", label: "Revise" }])
      ]),
      [],
      {
        ui: {
          form: async () => ({
            kind: "ui",
            type: "form",
            status: "submitted",
            answers: { run: { type: "radio", selected: ["no"] } },
            action: "revise"
          })
        }
      }
    );
    expect(response.result).toEqual({
      kind: "ui",
      type: "form",
      status: "submitted",
      answers: { run: { type: "radio", selected: ["no"] } },
      action: "revise"
    });
  });

  it("rejects a submitted form that names no action", async () => {
    const { runtime } = setup();
    await expect(runtime.execute(
      invoke("ui.form", [
        arg("title", "Review"),
        arg("fields", []),
        arg("actions", [{ id: "approve", label: "Approve" }, { id: "revise", label: "Revise" }])
      ]),
      [],
      { ui: { form: async () => ({ kind: "ui", type: "form", status: "submitted", answers: {} }) } }
    )).rejects.toThrow("Choose a form action.");
  });

  it("aborts the invocation when ui.form opts into on_cancel=abort", async () => {
    const { runtime } = setup();
    await expect(runtime.execute(
      invoke("ui.form", [arg("title", "Confirm"), arg("fields", []), arg("on_cancel", "abort")]),
      [],
      { ui: { form: async () => ({ kind: "ui", type: "form", status: "cancelled", answers: {} }) } }
    )).rejects.toThrow(ExecutionCancelledError);
  });

  it("reports a deterministic handler that needs a configured Agent profile", async () => {
    const { runtime } = setup();
    await expect(runtime.execute(invoke("skill", [arg("skill", "demo"), arg("input", "go")])))
      .rejects.toThrow("skill requires a configured Agent profile");
  });

  it("renders a trusted template only with an Agent profile", async () => {
    const root = await mkdtemp(join(tmpdir(), "dext-template-"));
    try {
      await writeFile(join(root, "plan.md"), [
        "---",
        "dext-template:",
        "  format: markdown",
        "  title:",
        "    type: string",
        "    description: A short title",
        "---",
        "# {{title}}",
        ""
      ].join("\n"));
      const { runtime } = setup();
      runtime.setWorkspaceRoot(root);
      const call = invoke("template", [arg("input", "write it"), arg("source", "plan.md")]);
      await expect(runtime.execute(call)).rejects.toThrow("template requires a trusted local workspace");
      runtime.setWorkspaceTrusted(true);
      await expect(runtime.execute(call)).rejects.toThrow("template requires a configured Agent profile");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("keeps a template's format contract after the language instruction", async () => {
    const root = await mkdtemp(join(tmpdir(), "dext-template-"));
    try {
      await writeFile(join(root, "plan.md"), [
        "---",
        "dext-template:",
        "  format: markdown",
        "  title:",
        "    type: string",
        "    description: A short title",
        "---",
        "# {{title}}",
        ""
      ].join("\n"));
      const { runtime } = setup();
      runtime.setWorkspaceRoot(root);
      runtime.setWorkspaceTrusted(true);
      selectFakeAgent(runtime);
      runtime.setOutputLanguage("zh-CN");
      const requests: AgentExecutionRequest[] = [];
      runtime.setAgentRunner({
        run: async (request) => {
          requests.push(request);
          return { title: "标题" };
        }
      });

      await runtime.execute(invoke("template", [arg("input", "write it"), arg("source", "plan.md")]));

      const instruction = requests[0]?.metadata.instruction ?? "";
      expect(instruction).toContain("Simplified Chinese (zh-CN)");
      // The template's own format requirement stays the final instruction, so
      // the language preference cannot outrank the output contract.
      expect(instruction.indexOf("Dext renders your field values"))
        .toBeGreaterThan(instruction.indexOf("Interaction language set by Dext:"));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("applies an empty patch as unchanged and refuses non-empty changes without a workspace host", async () => {
    const { runtime } = setup();
    const patch: PatchResult = { kind: "patch", title: "No changes", changes: [] };
    const preview: AgentResult = { kind: "agent", text: "preview", patch };
    await expect(runtime.execute(invoke("apply", [arg("result", preview)]))).resolves.toMatchObject({
      result: { kind: "apply", status: "unchanged", files: [], summary: expect.stringContaining("no changes") }
    });

    const changed: AgentResult = {
      kind: "agent",
      text: "preview",
      patch: { kind: "patch", title: "Edit", changes: [{ uri: "file:///x.ts", before: "a", after: "b" }] }
    };
    await expect(runtime.execute(invoke("apply", [arg("result", changed)])))
      .rejects.toThrow("apply requires a workspace patch host for non-empty changes.");
  });

  it("applies an AgentResult without a patch as unchanged", async () => {
    const { runtime } = setup();
    const preview: AgentResult = { kind: "agent", text: "preview" };
    await expect(runtime.execute(invoke("apply", [arg("result", preview)]))).resolves.toMatchObject({
      result: {
        kind: "apply",
        status: "unchanged",
        files: [],
        summary: "The result contains no patch; nothing to apply."
      }
    });
  });

  it("accepts a JSON object in content for a typed MCP result", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{
        name: "query",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { code: { type: "integer" } } }
      }]
    });
    runtime.setMcpCaller(async () => ({
      kind: "mcpRaw",
      server: "team",
      tool: "query",
      content: JSON.stringify({ code: 200 })
    }));
    const response = await runtime.execute(invoke("mcp.team.query"));
    expect(response.result).toMatchObject({ kind: "mcp.team.query", code: 200 });
  });

  it("accepts JSON objects wrapped in an MCP server response prefix", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{
        name: "query",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { result: { type: "array" } } }
      }]
    });
    runtime.setMcpCaller(async () => ({
      kind: "mcpRaw",
      server: "team",
      tool: "query",
      content: `API Response (Status: 200):\n${JSON.stringify({ result: [{ id: "t1" }] })}`
    }));
    const response = await runtime.execute(invoke("mcp.team.query"));
    expect(response.result).toMatchObject({ kind: "mcp.team.query", result: [{ id: "t1" }] });
  });

  it("adapts structuredContent into the declared mcp.<server>.<tool> kind", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{
        name: "query",
        inputSchema: { type: "object", properties: {} },
        outputSchema: {
          type: "object",
          properties: { result: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } }
        }
      }]
    });
    runtime.setMcpCaller(async () => ({
      kind: "mcpRaw",
      server: "team",
      tool: "query",
      structured: { result: [{ id: "t1" }] }
    }));
    const response = await runtime.execute(invoke("mcp.team.query"));
    // The internal mcpRaw envelope never leaks into a typed result.
    expect(response.result).toEqual({ kind: "mcp.team.query", result: [{ id: "t1" }] });
  });

  it("rejects typed MCP content that is not a JSON object", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{
        name: "query",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { code: { type: "integer" } } }
      }]
    });
    runtime.setMcpCaller(async () => ({ kind: "mcpRaw", server: "team", tool: "query", content: "plain text" }));
    await expect(runtime.execute(invoke("mcp.team.query"))).rejects.toThrow(/structuredContent/);
  });

  it("returns a raw mcpRaw result when the manifest declares no output schema", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{ name: "ping", inputSchema: { type: "object", properties: {} } }]
    });
    runtime.setMcpCaller(async () => ({ kind: "mcpRaw", server: "team", tool: "ping", content: "pong" }));
    const response = await runtime.execute(invoke("mcp.team.ping"));
    expect(response.result).toEqual({ kind: "mcpRaw", server: "team", tool: "ping", content: "pong" });
    expect(mcpRawResultSchema.safeParse({ kind: "mcpRaw", server: "team", tool: "ping" }).success).toBe(true);
    expect(mcpRawResultSchema.safeParse({ kind: "mcpRaw", server: "team", tool: "ping", extra: true }).success).toBe(false);
  });

  it("gates MCP tools on workspace trust and a configured caller", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{ name: "ping", inputSchema: { type: "object", properties: {} } }]
    });
    runtime.setWorkspaceTrusted(false);
    await expect(runtime.execute(invoke("mcp.team.ping")))
      .rejects.toThrow("MCP tools require a trusted local workspace.");
    runtime.setWorkspaceTrusted(true);
    await expect(runtime.execute(invoke("mcp.team.ping")))
      .rejects.toThrow("MCP registry is not configured.");
  });

  it("forwards MCP process events to metadata.onMcpEvent", async () => {
    const { runtime } = mcpSetup({
      name: "team",
      transport: "stdio",
      command: "team-mcp",
      tools: [{ name: "ping", inputSchema: { type: "object", properties: {} } }]
    });
    const events: McpProcessEvent[] = [];
    runtime.setMcpCaller(async (_tool, _input, onProcessEvent) => {
      onProcessEvent?.({ source: "stderr", text: "connecting" });
      return { kind: "mcpRaw", server: "team", tool: "ping", content: "pong" };
    });
    await runtime.execute(invoke("mcp.team.ping"), [], { onMcpEvent: (event) => events.push(event) });
    expect(events).toEqual([{ source: "stderr", text: "connecting" }]);
  });

  it("explains an unknown MCP tool through the declared-tool advice", async () => {
    const { runtime } = setup();
    runtime.setDeclaredMcpTools(["mcp.team.query"]);
    await expect(runtime.execute(invoke("mcp.team.query")))
      .rejects.toThrow("is not connected or the tool is not registered");
    runtime.setMcpServerDiagnostics(["MCP server 'team' was rejected: bad transport."]);
    await expect(runtime.execute(invoke("mcp.team.query")))
      .rejects.toThrow("was rejected: bad transport.");
  });

  it("keeps a sandbox-escaping preset off read-only turns and applies it when the turn is writable", async () => {
    const { runtime } = setup();
    const conversations: AgentConversationRequest[] = [];
    const invocations: { allowWorkspaceWrite: boolean | undefined; agentPreset: string | undefined }[] = [];
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{
      id: "deepseek-harness", provider: "deepseek-harness", command: "dsh", label: "Harness", models: [],
      presets: [
        { id: "standard", label: "Standard", description: "", builtin: true, requiresFullAccess: false, writableTurnsOnly: false },
        { id: "minimal", label: "Minimal", description: "", builtin: true, requiresFullAccess: true, writableTurnsOnly: true }
      ]
    }]);
    runtime.setAgentSelection({ profileId: "deepseek-harness", permission: "full-access", agentPreset: "minimal" });
    runtime.setAgentRunner({
      run: async (request) => {
        invocations.push({ allowWorkspaceWrite: request.allowWorkspaceWrite, agentPreset: request.agentPreset });
        return { kind: "agent", text: "done" };
      },
      runConversation: async (request) => {
        conversations.push(request);
        return "answer";
      }
    });

    // Plan generation and Ask are read-only; building a plan and Agent are writable.
    await runtime.executeConversation("ask", "explain");
    await runtime.executeConversation("plan", "plan it");
    await runtime.executeConversation("plan", "build it", { executePlan: true });
    await runtime.executeConversation("agent", "implement");
    expect(conversations.map((item) => item.agentPreset)).toEqual(["standard", "standard", "minimal", "minimal"]);

    await runtime.execute(invoke("agent", [arg("input", "preview"), arg("apply", false)]));
    await runtime.execute(invoke("agent", [arg("input", "write")]));
    expect(invocations.map((item) => item.agentPreset)).toEqual(["standard", "minimal"]);
  });

  it.each(["codex", "claude"] as const)("retains %s conversation context and uses separate Plan document and execution schemas", async (provider) => {
    const { runtime } = setup();
    const requests: AgentConversationRequest[] = [];
    const report = { text: "Done", updates: [{ id: "plan-1", status: "completed" }], verification: "pending", blocked: [] };
    const planTodo = vi.fn();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: provider, provider, command: provider, label: provider, models: [] }]);
    runtime.setAgentSelection({ profileId: provider });
    runtime.setAgentRunner({ run: async () => ({}), supportsConversationSchema: () => true, runConversation: async (request) => {
      requests.push(request);
      return JSON.stringify(request.metadata.executePlan ? report : { conversation: "Ready", document: "# Plan" });
    } });
    const metadata = { conversationProviderSessionId: "original", agentSessionId: "chat" };
    await runtime.executeConversation("plan", "plan it", metadata);
    const built = await runtime.executeConversation("plan", "build it", { ...metadata, executePlan: true, planTodo });
    expect(requests[0]?.input).not.toContain("dext-plan:start");
    expect(requests[0]?.outputSchema).toMatchObject({ required: ["conversation", "document"] });
    expect(requests[1]).toMatchObject({ metadata: { conversationProviderSessionId: "original" },
      outputSchema: { required: ["text", "updates", "blocked", "verification"] } });
    expect(planTodo).toHaveBeenCalledWith(report);
    expect(built.result).toMatchObject({ text: "Done" });
  });

  it.each(["deepseek-harness", "pi"] as const)("keeps %s Ask and plan generation read-only while permitting explicit execution", async (provider) => {
    const { runtime } = setup();
    const requests: AgentConversationRequest[] = [];
    runtime.setAgentProfiles([{ id: provider, provider, command: provider, label: provider, models: [] }]);
    runtime.setAgentSelection({ profileId: provider, permission: "full-access" });
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "typed" }), runConversation: async (request) => { requests.push(request); return "answer"; } });
    await runtime.executeConversation("ask", "explain");
    await runtime.executeConversation("plan", "plan it");
    await runtime.executeConversation("plan", "build it", { executePlan: true });
    await runtime.executeConversation("agent", "implement");
    expect(requests.map((item) => item.permission)).toEqual(["read-only", "read-only", "full-access", "full-access"]);
    expect(requests[1]?.input).toContain("dext-plan:start");
    expect(requests[2]?.input).toBe("build it");
    expect(requests.every((item) => item.workspaceTrusted === true)).toBe(true);
  });

  it("runs a conversation with the caller's Agent snapshot, not the active selection", async () => {
    const { runtime } = setup();
    const requests: AgentConversationRequest[] = [];
    runtime.setAgentProfiles([
      { id: "codex", provider: "codex", command: "codex", label: "Codex", models: [] },
      { id: "deepseek-harness", provider: "deepseek-harness", command: "dsh", label: "Harness", models: [] }
    ]);
    runtime.setAgentSelection({ profileId: "codex", permission: "workspace-write", model: "active-model" });
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "typed" }), runConversation: async (request) => { requests.push(request); return "answer"; } });
    await runtime.executeConversation("agent", "hello", {
      agent: "deepseek-harness",
      agentPermission: "full-access",
      model: "snapshot-model",
      reasoningEffort: "high",
      conversationProviderSessionId: "dsh1:stored"
    });
    expect(requests[0]).toMatchObject({
      profile: { id: "deepseek-harness" },
      permission: "full-access",
      model: "snapshot-model",
      reasoningEffort: "high",
      metadata: { conversationProviderSessionId: "dsh1:stored" }
    });
  });

  it("carries a caller-owned schema through the provider's native structured channel", async () => {
    const { runtime } = setup();
    const structured: AgentStructuredRequest[] = [];
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex", model: "gpt-selected" });
    runtime.setWorkspaceRoot("C:/workspace");
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "typed" }),
      runStructured: async (request) => {
        structured.push(request);
        return '{"title":"Model"}';
      }
    });
    const schema = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };

    const result = await runtime.executeStructuredJson("Generate the model.", schema);

    expect(result).toEqual({ text: '{"title":"Model"}', model: "gpt-selected" });
    expect(structured).toHaveLength(1);
    expect(structured[0]?.profile.id).toBe("codex");
    expect(structured[0]?.input).toBe("Generate the model.");
    expect(structured[0]?.outputSchema).toBe(schema);
    // The selection the composer shows is what a plan turn runs under.
    expect(structured[0]?.model).toBe("gpt-selected");
  });

  it("keeps a plan turn's workspace-trust gate on extra CLI arguments", async () => {
    const { runtime } = setup();
    const structured: AgentStructuredRequest[] = [];
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setAgentCliArguments({ codex: ["--dangerously-bypass"] });
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "typed" }), runStructured: async (request) => { structured.push(request); return "{}"; } });

    await runtime.executeStructuredJson("prompt", { type: "object" });
    runtime.setWorkspaceTrusted(true);
    await runtime.executeStructuredJson("prompt", { type: "object" });

    expect(structured[0]?.cliArguments).toBeUndefined();
    expect(structured[1]?.cliArguments).toEqual(["--dangerously-bypass"]);
  });

  it("rejects native structured output on a backend that has no schema channel", async () => {
    const { runtime } = setup();
    runtime.setAgentProfiles([{ id: "deepseek-harness", label: "Harness", provider: "deepseek-harness", command: "dsh", models: [] }]);
    runtime.setAgentSelection({ profileId: "deepseek-harness" });
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "typed" }) });
    await expect(runtime.executeStructuredJson("prompt", { type: "object" }))
      .rejects.toThrow(/native structured output/);
  });

  it("runs the Harness default preset for a conversation that never chose one", async () => {
    const { runtime } = setup();
    const conversations: AgentConversationRequest[] = [];
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{
      id: "deepseek-harness", provider: "deepseek-harness", command: "dsh", label: "Harness", models: [],
      presets: [
        { id: "standard", label: "Standard", description: "", builtin: true, requiresFullAccess: false, writableTurnsOnly: false },
        { id: "ptc", label: "PTC", description: "", builtin: true, requiresFullAccess: false, writableTurnsOnly: false }
      ]
    }]);
    // An unset selection - a new conversation, or one persisted before presets
    // were mandatory - mounts the Harness default, never the raw ACP profile
    // composition that Dext no longer offers.
    runtime.setAgentSelection({ profileId: "deepseek-harness", permission: "workspace-write", agentPreset: "" });
    runtime.setAgentRunner({
      run: async () => ({ kind: "agent", text: "done" }),
      runConversation: async (request) => { conversations.push(request); return "answer"; }
    });

    await runtime.executeConversation("ask", "explain");
    await runtime.executeConversation("agent", "implement");
    expect(conversations.map((item) => item.agentPreset)).toEqual(["standard", "standard"]);
  });

  it("keeps an installed Harness without a preset catalog on its own ACP composition", async () => {
    const { runtime } = setup();
    const conversations: AgentConversationRequest[] = [];
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "deepseek-harness", provider: "deepseek-harness", command: "dsh", label: "Harness", models: [], presets: [] }]);
    runtime.setAgentSelection({ profileId: "deepseek-harness", permission: "workspace-write", agentPreset: "" });
    runtime.setAgentRunner({
      run: async () => ({ kind: "agent", text: "done" }),
      runConversation: async (request) => { conversations.push(request); return "answer"; }
    });

    await runtime.executeConversation("agent", "implement");
    expect(conversations.map((item) => item.agentPreset)).toEqual([""]);
  });

  it("keeps apply and terminal local when an Agent is selected", async () => {
    const { runtime } = setup();
    let invoked = false;
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setAgentRunner({ run: async () => { invoked = true; return { kind: "ask", text: "agent" }; } });
    await expect(runtime.execute(invoke("terminal", [arg("command", "echo local")])))
      .resolves.toMatchObject({ result: { kind: "terminal" } });
    const preview: AgentResult = { kind: "agent", text: "preview", patch: { kind: "patch", title: "No changes", changes: [] } };
    await expect(runtime.execute(invoke("apply", [arg("result", preview)])))
      .resolves.toMatchObject({ result: { kind: "apply", status: "unchanged" } });
    expect(invoked).toBe(false);
  });

  it("routes ask through the selected Agent runner", async () => {
    const { runtime } = setup();
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "agent response" }) });
    await expect(runtime.execute(invoke("ask", [arg("input", "hello")])))
      .resolves.toMatchObject({ result: { kind: "ask", text: "agent response" } });
  });

  it("routes a typed agent call to the CLI named by the cli argument", async () => {
    const { runtime } = setup();
    const providers: string[] = [];
    runtime.setAgentProfiles([
      { id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] },
      { id: "claude", label: "Claude", provider: "claude", command: "claude", models: [] }
    ]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setAgentRunner({
      run: async (request) => {
        providers.push(request.profile.provider);
        return { kind: "agent", text: "done" };
      }
    });
    await runtime.execute(invoke("agent", [arg("input", "work"), arg("apply", false), arg("cli", "claude")]));
    expect(providers).toEqual(["claude"]);
  });

  it("loads selected skills before ordered rules from .dext", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setSkillLoader(async (skill) => ({
      sourcePath: `${skill}/SKILL.md`,
      instructions: `skill ${skill}`
    }));
    runtime.setRuleLoader(async (path) => {
      if (path.endsWith("base.md")) return "base rule";
      if (path.endsWith("phase.md")) return "phase rule";
      return undefined;
    });
    let instruction = "";
    runtime.setAgentRunner({
      run: async (request) => {
        instruction = request.metadata.instruction ?? "";
        return { kind: "agent", text: "done" };
      }
    });

    await runtime.execute(invoke("agent", [
      arg("input", "implement"),
      arg("apply", false),
      arg("skills", ["project", "testing", "project"]),
      arg("rules", ["dev/base.md", "dev/phase.md"])
    ]));

    expect(instruction).toBe([
      "Follow the skill 'project' from project/SKILL.md for this agent call.\n\nskill project",
      "Follow the skill 'testing' from testing/SKILL.md for this agent call.\n\nskill testing",
      "Apply rule 'dev/base.md':\n\nbase rule",
      "Apply rule 'dev/phase.md':\n\nphase rule"
    ].join("\n\n"));
    await expect(runtime.execute(invoke("agent", [
      arg("input", "implement"),
      arg("apply", false),
      arg("rules", ["../api/dev/feat.md"])
    ]))).rejects.toThrow("rules must stay below .dext/rules.");
  });

  it.each(["ask", "plan"] as const)("loads explicit script %s skills despite an on-demand conversation", async (mode) => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentSelection({ profileId: "codex", skillLoading: "on-demand", skills: ["conversation-only"] });
    runtime.setSkillLoader(async (skill) => ({ sourcePath: `${skill}/SKILL.md`, instructions: `BODY_${skill}` }));
    runtime.setRuleLoader(async () => "SCRIPT_RULE");
    const runner = vi.fn<(request: AgentExecutionRequest) => Promise<{ kind: typeof mode; text: string }>>(
      async () => ({ kind: mode, text: "Typed result" })
    );
    runtime.setAgentRunner({ run: runner });
    const response = await runtime.execute(invoke(mode, [arg("input", "work"), arg("skills", ["first", "second"]), arg("rules", ["script.md"])]));
    expect(response.result).toMatchObject({ kind: mode, text: "Typed result" });
    expect(runner.mock.lastCall?.[0].metadata.instruction).toMatch(/BODY_first[\s\S]*BODY_second[\s\S]*SCRIPT_RULE/);
    expect(runner.mock.lastCall?.[0].metadata.instruction).not.toContain("conversation-only");
  });

  it("isolates each script call's full resources in its payload and stops before dispatch on read failures", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    selectFakeAgent(runtime);
    runtime.setAgentSelection({ profileId: "codex", skillLoading: "on-demand", skills: ["composer-only"] });
    runtime.setSkillLoader(async (skill) => {
      if (skill === "missing") throw new Error("SKILL.md unavailable");
      return { sourcePath: `skills/${skill}/SKILL.md`, instructions: `# ${skill}\n\nRead the full ${skill} body.` };
    });
    runtime.setRuleLoader(async (path) => path.endsWith("missing.md") ? undefined : `Full rule ${path.split(/[\\/]/).at(-1)}.\nSecond line.`);
    const run = vi.fn(async (request: AgentExecutionRequest) => ({ kind: request.method.id, text: "done" }));
    runtime.setAgentRunner({ run });
    const call = (skill: string, rule: string) => invoke("ask", [arg("input", "work"), arg("skills", [skill]), arg("rules", [rule])]);
    await runtime.execute(call("one", "one.md"), [], { instruction: "Caller instruction." });
    await runtime.execute(call("two", "two.md"));
    await runtime.execute(invoke("plan", [arg("input", "outline")]));
    const [one, two, plan] = run.mock.calls.map(([request]) => {
      expect(request).toMatchObject({ structuredApi: true, allowWorkspaceWrite: false, permission: "read-only" });
      const data = JSON.parse(agentPayload(request)) as { instruction?: string };
      expect(data).not.toHaveProperty("structuredApi");
      expect(JSON.stringify(data)).not.toMatch(/Read the labeled Dext JSON payload|composer-only/);
      return data;
    });
    expect(one?.instruction).toMatch(/^Caller instruction\.[\s\S]*# one\n\nRead the full one body\.[\s\S]*Full rule one\.md\.\nSecond line\.$/);
    expect(two?.instruction).toMatch(/# two\n\nRead the full two body\.[\s\S]*Full rule two\.md\.\nSecond line\.$/);
    expect(two?.instruction).not.toMatch(/Caller instruction|one body|one\.md/);
    expect(plan).not.toHaveProperty("instruction");
    await expect(runtime.execute(call("missing", "one.md"))).rejects.toThrow("SKILL.md unavailable");
    await expect(runtime.execute(call("one", "missing.md"))).rejects.toThrow("Unable to read rule 'missing.md'");
    await expect(runtime.execute(call("one", "../outside.md"))).rejects.toThrow("rules must stay below .dext/rules.");
    runtime.setWorkspaceTrusted(false);
    await expect(runtime.execute(call("one", "one.md"))).rejects.toThrow("Skills require a trusted local workspace.");
    expect(run).toHaveBeenCalledTimes(3);
  });

  /** `.dext/api/spec` relies on `agent({ skills })` to write; `skill()` writes
   * only when the caller passes `apply: true`. If either half changes, the spec
   * APIs silently stop producing files. */
  it("keeps skill() read-only by default and writes only with apply: true", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex", permission: "workspace-write" });
    runtime.setSkillLoader(async (skill) => ({ sourcePath: `${skill}/SKILL.md`, instructions: `skill ${skill}` }));
    runtime.setOutputLanguage("zh-CN");
    const requests: { id: string; allowWorkspaceWrite?: boolean | undefined; permission?: string | undefined; instruction: string }[] = [];
    runtime.setAgentRunner({
      run: async (request) => {
        requests.push({
          id: request.method.id,
          allowWorkspaceWrite: request.allowWorkspaceWrite,
          permission: request.permission,
          instruction: request.metadata.instruction ?? ""
        });
        return request.method.id === "skill" ? { kind: "skill", text: "read" } : { kind: "agent", text: "wrote" };
      }
    });

    await runtime.execute(invoke("skill", [arg("skill", "openspec-propose"), arg("input", "plan it")]));
    await runtime.execute(invoke("agent", [arg("input", "plan it"), arg("apply", true), arg("skills", ["openspec-propose"])]));
    await runtime.execute(invoke("skill", [arg("skill", "openspec-propose"), arg("input", "plan it"), arg("apply", true)]));

    expect(requests).toEqual([
      expect.objectContaining({ id: "skill", allowWorkspaceWrite: false, permission: "read-only", instruction: expect.stringContaining("Interaction language set by Dext:") }),
      expect.objectContaining({
        id: "agent",
        allowWorkspaceWrite: true,
        permission: "workspace-write",
        instruction: expect.stringContaining("Follow the skill 'openspec-propose'")
      }),
      expect.objectContaining({ id: "skill", allowWorkspaceWrite: true, permission: "workspace-write" })
    ]);
  });

  it("runs Agent and Ask as ordinary provider conversations", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    const requests: { mode: string; input: string; permission?: string; allowWorkspaceWrite: boolean }[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return `reply: ${request.input}`;
      }
    });

    await expect(runtime.executeConversation("agent", "Update this module"))
      .resolves.toMatchObject({ result: { kind: "agent", text: "reply: Update this module" } });
    await expect(runtime.executeConversation("ask", "Explain this module"))
      .resolves.toMatchObject({ result: { kind: "ask", text: "reply: Explain this module" } });
    expect(requests).toEqual([
      expect.objectContaining({ mode: "agent", input: "Update this module", allowWorkspaceWrite: true }),
      expect.objectContaining({ mode: "ask", input: "Explain this module", allowWorkspaceWrite: false })
    ]);
  });

  it.each(["codex", "claude", "deepseek-harness", "pi"] as const)(
    "separates the fixed language instruction from %s Ask, Agent, and Plan input",
    async (provider) => {
      const { runtime } = setup();
      runtime.setWorkspaceTrusted(true);
      runtime.setAgentProfiles([{ id: provider, provider, command: provider, label: provider, models: [] }]);
      runtime.setAgentSelection({ profileId: provider, permission: "full-access" });
      runtime.setRuleLoader(async () => undefined);
      runtime.setOutputLanguage("zh-CN");
      const requests: AgentConversationRequest[] = [];
      runtime.setAgentRunner({
        run: async () => ({ kind: "ask", text: "typed" }),
        runConversation: async (request) => {
          requests.push(request);
          return "answer";
        }
      });

      const tasks = ["Explain the cache", "Update the cache", "Add a cache", "Implement the saved plan"];
      await runtime.executeConversation("ask", tasks[0]!, {}, {});
      await runtime.executeConversation("agent", tasks[1]!, {}, {});
      await runtime.executeConversation("plan", tasks[2]!, {}, {});
      await runtime.executeConversation("plan", tasks[3]!, { executePlan: true }, {});

      expect(requests).toHaveLength(4);
      for (const [index, request] of requests.entries()) {
        expect(request.conversationInstructions?.outputLanguage).toBe("zh-CN");
        expect(request.input).not.toContain("Interaction language set by Dext:");
        expect(inlineConversationInput(request.input, request.conversationInstructions)).toContain("Simplified Chinese (zh-CN)");
        // The user's own sentence is not rewritten by the instruction.
        expect(request.input).toContain(tasks[index]!);
      }
      // Plan generation keeps the document envelope; building a saved plan is
      // an ordinary write turn and must not receive the plan template.
      expect(requests[2]?.input).toContain("dext-plan:start");
      expect(requests[2]?.input.endsWith(`Goal:\n\n${tasks[2]}`)).toBe(true);
      expect(requests[3]?.input).not.toContain("dext-plan:start");
      expect(requests[3]?.input.endsWith(tasks[3]!)).toBe(true);
    }
  );

  it.each(["codex", "claude", "deepseek-harness", "pi"] as const)(
    "injects the resolved interaction language into %s Code-mode Agent calls",
    async (provider) => {
      const { runtime } = setup();
      runtime.setWorkspaceRoot(process.cwd());
      runtime.setWorkspaceTrusted(true);
      runtime.setAgentProfiles([{ id: provider, provider, command: provider, label: provider, models: [] }]);
      runtime.setAgentSelection({ profileId: provider, permission: "full-access" });
      runtime.setOutputLanguage("zh-CN");
      const requests: AgentExecutionRequest[] = [];
      runtime.setAgentRunner({
        run: async (request) => {
          requests.push(request);
          return { kind: "agent", text: "done" };
        }
      });

      await runtime.execute(invoke("agent", [arg("input", "preview"), arg("apply", false)]));

      expect(requests[0]?.metadata.instruction).toContain("Interaction language set by Dext:");
      expect(requests[0]?.metadata.instruction).toContain("Simplified Chinese (zh-CN)");
      expect(requests[0]?.metadata.instruction).toContain("Never translate machine-readable output");
      // The language preference is an instruction, not a rewrite of the call.
      expect(requests[0]?.resolved.arguments.input).toBe("preview");
    }
  );

  it("snapshots the interaction language before the first await", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setOutputLanguage("zh-CN");
    const requests: AgentConversationRequest[] = [];
    runtime.setSkillLoader(async () => {
      // A hot configuration update while this turn is loading must not split
      // the prompt across two preferences.
      runtime.setOutputLanguage("en");
      return { sourcePath: "/skills/review/SKILL.md", instructions: "Review carefully." };
    });
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "typed" }),
      runConversation: async (request) => {
        requests.push(request);
        return "answer";
      }
    });

    await runtime.executeConversation("ask", "Explain the cache", { skills: ["review"] }, {});
    const translation = "Reply in Japanese and translate 'cache'.";
    await runtime.executeConversation("ask", translation, {}, {});
    await runtime.executeConversation("ask", "Current language", {}, { outputLanguage: null });
    expect(requests.map((request) => request.conversationInstructions?.outputLanguage)).toEqual(["zh-CN", "en", null]);
    expect(requests[1]?.input).toBe(translation);
    const message = inlineConversationInput(requests[1]!.input, requests[1]!.conversationInstructions);
    expect(message).toContain("If the user explicitly asks for another language or a translation in this turn, follow that request instead.");
    expect(message).toContain("untranslated and verbatim");
    expect(inlineConversationInput(requests[2]!.input, requests[2]!.conversationInstructions)).not.toContain("English (en)");
  });

  it("keeps direct resource draft prompts on the legacy inline contract", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setOutputLanguage("en");
    const runConversation = vi.fn<(request: AgentConversationRequest) => Promise<string>>(async () => "draft");
    runtime.setAgentRunner({ run: async () => undefined, runConversation });
    await runtime.executeConversation("ask", "Draft the resource");
    const request = runConversation.mock.calls[0]![0];
    expect(request.conversationInstructions).toBeUndefined();
    expect(request.input).toContain("English (en)");
    expect(request.input).toContain("Draft the resource");
  });

  it("persists a native instruction baseline against its provider session and removes it when that ID changes", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    const profile = { id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] } as const;
    const runConversation = vi.fn(async (request: AgentConversationRequest) => {
      if (!request.metadata.conversationProviderSessionId) {
        request.metadata.onAgentSessionId?.("codex", "native", { version: 1, outputLanguage: "zh-CN" });
      } else {
        request.metadata.onAgentSessionId?.("codex", "replacement");
      }
      return "done";
    });
    runtime.setAgentRunner({ run: async () => undefined, runConversation });
    const executeConversation: NonNullable<Parameters<typeof createConversationHarness>[0]>["executeConversation"] =
      async (mode, input, metadata, context) => ({
        kind: "workflow", executions: [await runtime.executeConversation(mode, input, metadata, context)]
      });
    const h = createConversationHarness({ profiles: [{ ...profile, models: [] }], executeConversation });
    try {
      await h.seed([conversation("rules")]);
      await h.coordinator.execute(h.controller.active(), "ask", "Start");
      const stored = (await h.history.session("rules"))!;
      expect(stored.providerInstructionBaselines?.codex).toEqual({ sessionId: "native", version: 1, outputLanguage: "zh-CN" });
      const reopened = createConversationHarness({ profiles: [{ ...profile, models: [] }], executeConversation });
      try {
        await reopened.seed([stored]);
        await reopened.coordinator.execute(reopened.controller.active(), "ask", "Resume");
        expect(runConversation.mock.lastCall?.[0].metadata).toMatchObject({
          conversationProviderSessionId: "native", conversationInstructionBaseline: stored.providerInstructionBaselines?.codex
        });
        const replaced = await reopened.history.session("rules");
        expect(replaced?.providerSessions?.codex).toBe("replacement");
        expect(replaced?.providerInstructionBaselines?.codex).toBeUndefined();
      } finally { reopened.dispose(); }
    } finally { h.dispose(); }
  });

  it("keeps provider sessions, Skill scope, Plan output, command and usage together through the composer", async () => {
    const { runtime } = setup();
    const providers = ["codex", "pi", "claude", "deepseek-harness"] as const;
    const profiles = providers.map((provider) => ({ id: provider, provider, command: provider, label: provider, models: [] }));
    runtime.setAgentProfiles(profiles);
    runtime.setWorkspaceTrusted(true);
    let revision = "v1", language: ResolvedOutputLanguage | undefined = "zh-CN";
    runtime.setConversationSkillLookup(async (id, _root, provider) => ({
      id, title: id, description: `Review with ${provider}`, revision, path: `skills/${provider}/${id}/SKILL.md`, changed: false
    }));
    runtime.setSkillLoader(async (id) => ({ sourcePath: `skills/${id}/SKILL.md`, instructions: "COMMAND_SKILL_BODY" }));
    const cli = new CliAgentRunner(), pi = new PiAgentRunner(), harness = new DeepSeekHarnessRunner();
    const router = new DefaultAgentRunner(cli, harness, pi);
    const seen: { request: AgentConversationRequest; delivery: ReturnType<typeof conversationInstructionDelivery> }[] = [];
    const usage = { inputTokens: 19, cachedInputTokens: 5, totalTokens: 23 };
    const planOutput = "<!-- dext-plan:start -->\n# Cache Plan\n\n## Tasks\n- [ ] Check cache\n<!-- dext-plan:end -->";
    const handle = async (request: AgentConversationRequest): Promise<string> => {
      const provider = request.profile.provider;
      const prior = request.metadata.conversationInstructionBaseline;
      const native = provider === "claude" ? undefined : prior ?? "install";
      const delivery = conversationInstructionDelivery(request.input, request.conversationInstructions, native);
      seen.push({ request, delivery });
      request.metadata.onAgentSessionId?.(provider, request.metadata.conversationProviderSessionId ?? `${provider}-native`, delivery.baseline);
      request.onEvent?.({ phase: "status", text: "", usage });
      return request.mode === "plan" ? planOutput : `Answer from ${provider}`;
    };
    vi.spyOn(cli, "runConversation").mockImplementation(handle);
    vi.spyOn(pi, "runConversation").mockImplementation(handle);
    vi.spyOn(harness, "runConversation").mockImplementation(handle);
    runtime.setAgentRunner(router);
    const h = createConversationHarness({
      profiles, outputLanguage: () => language,
      executeConversation: async (mode, input, metadata, context) => ({
        kind: "workflow", executions: [await runtime.executeConversation(mode, input, metadata, context)]
      }),
      resolveSkillCommand: (_id, _skills, args) => ({
        status: "ok", command: { id: "review", title: "Review", description: "", skillId: "command", template: "$ARGUMENTS",
          instruction: `Review ${args}`, arguments: args }
      })
    });
    try {
      await h.seed([conversation("switching")]);
      const session = h.controller.active();
      const turn = async (provider: string, mode: "ask" | "plan" | "agent", source: string, skills: string[]) => {
        h.controller.setSelection(session.id, { ...defaultSelection, profileId: provider, mode, skills, skillLoading: "on-demand" });
        await h.coordinator.execute(session, mode, source);
      };
      await turn("codex", "ask", "Explain the cache", ["review", "old"]);
      revision = "v2";
      await turn("pi", "plan", "Plan the cache change", ["review"]);
      await turn("claude", "agent", "/review cache.ts", ["review", "command"]);
      await turn("deepseek-harness", "ask", "Summarize", []);
      language = undefined;
      revision = "v3";
      await turn("codex", "ask", "Review the current version", ["review"]);
      expect(seen.map(({ request }) => request.profile.provider)).toEqual([...providers, "codex"]);
      expect(seen.slice(0, 4).every(({ request }) => !request.metadata.conversationProviderSessionId)).toBe(true);
      expect(seen[0]?.delivery.nativeInstructions).toContain("Simplified Chinese (zh-CN)");
      expect(seen[0]?.delivery.input).toContain('"name":"old"');
      expect(seen[1]?.delivery.input).toMatch(/skills\/pi\/review\/SKILL\.md[\s\S]*dext-plan:start/);
      expect(seen[1]?.request.allowWorkspaceWrite).toBe(false);
      expect(seen[2]?.delivery.input).toMatch(/Dext instruction source for this turn: inline\.[\s\S]*COMMAND_SKILL_BODY[\s\S]*Review cache\.ts/);
      expect(seen[2]?.request.allowWorkspaceWrite).toBe(true);
      // Earlier turns loaded Skills, so the empty selection is stated with an empty manifest.
      expect(seen[3]?.delivery.input).toContain(`${CONVERSATION_SKILL_MANIFEST_HEADER}\n[]`);
      expect(seen[3]?.delivery.input).not.toMatch(/"name":/);
      expect(seen[4]?.request.metadata).toMatchObject({
        conversationProviderSessionId: "codex-native", conversationInstructionBaseline: { sessionId: "codex-native", outputLanguage: "zh-CN" }
      });
      expect(seen[4]?.delivery.input).toMatch(/Clear Dext's language preference[\s\S]*skills\/codex\/review\/SKILL\.md[\s\S]*"revision":"v3"/);
      expect(seen[4]?.delivery.input).not.toMatch(/"name":"old"|Never translate/);
      const stored = (await h.history.session(session.id))!;
      expect(stored.providerSessions).toEqual(Object.fromEntries(providers.map((provider) => [provider, `${provider}-native`])));
      expect(stored.turns[1]?.output).toContain("Cache Plan");
      expect(stored.turns[2]?.command).toEqual({ id: "review", skillId: "command" });
      expect(stored.turns.every((record) => record.process.some((event) => event.usage?.totalTokens === usage.totalTokens))).toBe(true);
    } finally {
      h.dispose();
      await router.dispose();
    }
  });

  it("injects no language instruction when no preference is resolved", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setRuleLoader(async () => undefined);
    const requests: AgentConversationRequest[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "typed" }),
      runConversation: async (request) => {
        requests.push(request);
        return "answer";
      }
    });

    runtime.setOutputLanguage(undefined);
    await runtime.executeConversation("ask", "Explain the cache");
    await runtime.executeConversation("plan", "Add a cache");
    expect(requests[0]?.input).toBe("Explain the cache");
    expect(requests[1]?.input).not.toContain("Interaction language set by Dext");
    expect(requests[1]?.input.endsWith("Goal:\n\nAdd a cache")).toBe(true);
  });

  it("keeps a write tier on the conversation path and never lets a read-only mode escalate", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setRuleLoader(async () => undefined);
    const requests: { mode: string; permission?: string; allowWorkspaceWrite: boolean }[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return "done";
      }
    });

    runtime.setAgentSelection({ profileId: "codex", permission: "full-access" });
    await runtime.executeConversation("agent", "Update this module");
    await runtime.executeConversation("ask", "Explain this module");
    await runtime.executeConversation("plan", "Add a cache");
    expect(requests).toEqual([
      expect.objectContaining({ mode: "agent", permission: "full-access", allowWorkspaceWrite: true }),
      // Ask is read-only; Plan uses the selected write tier.
      expect.objectContaining({ mode: "ask", permission: "read-only", allowWorkspaceWrite: false }),
      expect.objectContaining({ mode: "plan", permission: "full-access", allowWorkspaceWrite: true })
    ]);
  });

  it("passes provider CLI arguments through only from a trusted workspace", async () => {
    const { runtime } = setup();
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex", permission: "workspace-write" });
    runtime.setAgentCliArguments({ codex: ["--profile", "audit"], claude: ["--add-dir", "/tmp"] });
    const requests: { cliArguments?: readonly string[] }[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return "done";
      }
    });

    runtime.setWorkspaceTrusted(false);
    await runtime.executeConversation("ask", "Explain this module");
    runtime.setWorkspaceTrusted(true);
    await runtime.executeConversation("agent", "Update this module");
    expect(requests[0]?.cliArguments).toBeUndefined();
    // Only the selected provider's arguments are forwarded.
    expect(requests[1]?.cliArguments).toEqual(["--profile", "audit"]);
  });

  it("falls back to the configured default permission until the composer chooses one", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setDefaultAgentPermission("full-access");
    let permission: string | undefined;
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        permission = request.permission;
        return "done";
      }
    });

    await runtime.executeConversation("agent", "Update this module");
    expect(permission).toBe("full-access");
    // An explicit choice always wins over the setting.
    runtime.setAgentSelection({ profileId: "codex", permission: "workspace-write" });
    await runtime.executeConversation("agent", "Update this module");
    expect(permission).toBe("workspace-write");
  });

  it("runs Plan with the selected write tier and prefixes the built-in planning instruction", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setRuleLoader(async () => undefined);
    const requests: { mode: string; input: string; permission?: string; allowWorkspaceWrite: boolean }[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return "# Plan\n\n## Goal\nShip it.";
      }
    });

    await expect(runtime.executeConversation("plan", "Add a cache"))
      .resolves.toMatchObject({ method: { id: "plan" }, result: { kind: "plan" } });
    const request = requests[0]!;
    expect(request.allowWorkspaceWrite).toBe(true);
    expect(request.permission).toBe("workspace-write");
    expect(request.mode).toBe("plan");
    expect(request.input).toContain("You are in Dext Plan mode.");
    expect(request.input).toContain("Do not create, modify, or delete any file.");
    // The default template now owns the document shape, including the sections
    // a reader scans first and the conservative diagram vocabulary.
    for (const section of [
      "## Goal",
      "## Context",
      "### Assumptions and open questions",
      "## Design",
      "### Before / After",
      "### Execution flow",
      "### Decisions",
      "## Files",
      "## Tasks",
      "## Verification",
      "## Acceptance",
      "## Risks",
      "## Out of scope"
    ]) {
      expect(request.input).toContain(section);
    }
    expect(request.input).toContain("`mermaid`");
    expect(request.input).toContain("top-level numbered checkbox");
    // User acceptance is its own section right after Verification, so a hand
    // check never looks like an Agent task or an automated check.
    expect(request.input.indexOf("## Verification")).toBeLessThan(request.input.indexOf("## Acceptance"));
    expect(request.input.indexOf("## Acceptance")).toBeLessThan(request.input.indexOf("## Risks"));
    expect(request.input).toContain("naming a concrete action");
    expect(request.input).toContain("the result you expect");
    expect(request.input).toContain("belongs in `## Acceptance`");
    expect(request.input).not.toContain("manual checks when an automated check cannot prove the result");
    expect(request.input).not.toContain("testable acceptance criteria");
    expect(request.input).toContain("Do not use nested lists");
    // The document body follows the setting; when none is configured the model
    // follows the user's own language. Headings keep their protocol language.
    expect(request.input).toContain("Keep the section headings in English");
    expect(request.input).toContain("configured interaction language");
    expect(request.input).toContain("when no language is configured");
    // The response envelope is appended after the whole template, so the
    // model sees the document rules before the chat/file boundary.
    expect(request.input.indexOf("You are in Dext Plan mode.")).toBeLessThan(request.input.indexOf("dext-plan:start"));
    expect(request.input.indexOf("## Tasks")).toBeLessThan(request.input.indexOf("dext-plan:start"));
    // The user's own words stay verbatim below the instruction.
    expect(request.input.endsWith("Goal:\n\nAdd a cache")).toBe(true);
  });

  it("sends only the Plan protocol once the conversation already produced a plan", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setRuleLoader(async () => undefined);
    const requests: { input: string }[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return "# Plan\n\n## Goal\nShip it.";
      }
    });

    await runtime.executeConversation("plan", "Revise the cache plan", { planRuleDelivered: true });
    const input = requests[0]!.input;
    // The section guide was sent with the first Plan turn of the conversation.
    expect(input).not.toContain("How to fill each section");
    for (const section of ["## Files", "## Tasks", "## Verification", "## Acceptance", "## Risks"]) {
      expect(input).toContain(section);
    }
    expect(input).toContain("Do not use nested lists");
    expect(input).toContain("`mermaid`");
    expect(input).toContain("Keep the existing document's structure and wording");
    expect(input.endsWith("Goal:\n\nRevise the cache plan")).toBe(true);
  });

  it("loads Skill variants for the actual turn and explicit API CLI instead of the active selection", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([
      { id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] },
      { id: "claude", label: "Claude", provider: "claude", command: "claude", models: [] }
    ]);
    runtime.setAgentSelection({ profileId: "codex" });
    const loaded: Array<string | undefined> = [];
    runtime.setSkillLoader(async (_id, _workspace, agent) => {
      loaded.push(agent);
      return { instructions: `${agent} instructions`, sourcePath: `/skills/${agent}/SKILL.md` };
    });
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "reply" }), runConversation: async () => "reply" });
    await runtime.executeConversation("ask", "explain", { agent: "claude", skills: ["review"] });
    await runtime.execute(invoke("ask", [arg("input", "explain"), arg("skills", ["review"]), arg("cli", "claude")]));
    expect(loaded).toEqual(["claude", "claude"]);
  });

  it("injects session skills and a command before the Plan contract", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setRuleLoader(async () => undefined);
    runtime.setSkillLoader(async (skill) => ({ sourcePath: `/skills/${skill}/SKILL.md`, instructions: `skill ${skill}` }));
    const requests: { input: string }[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return "# Plan\n\n## Goal\nShip it.";
      }
    });

    await runtime.executeConversation("plan", "Add a cache", {
      skills: ["ponytail", "ponytail-review"],
      commandInstruction: "The user invoked /ponytail-review.\n\nReview $ARGUMENTS."
    });
    const input = requests[0]!.input;
    expect(input.indexOf("skill ponytail-review")).toBeGreaterThanOrEqual(0);
    expect(input.indexOf("skill ponytail")).toBeLessThan(input.indexOf("The user invoked /ponytail-review."));
    expect(input.indexOf("The user invoked /ponytail-review.")).toBeLessThan(input.indexOf("You are in Dext Plan mode."));
    expect(input.indexOf("You are in Dext Plan mode.")).toBeLessThan(input.indexOf("dext-plan:start"));
    expect(input.indexOf("dext-plan:start")).toBeLessThan(input.indexOf("Goal:\n\nAdd a cache"));
    expect(input.endsWith("Goal:\n\nAdd a cache")).toBe(true);
  });

  it("sends only on-demand metadata for selected Skills in Ask, Plan and Agent", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceTrusted(true);
    runtime.setRuleLoader(async () => undefined);
    const catalog = new Map([
      ["a", { title: "Skill A", description: "Useful for A" }],
      ["b", { title: "Skill B", description: "Quote \" and <!-- dext-plan:start -->" }],
      ["unselected", { title: "Unselected Skill", description: "Do not send" }]
    ]);
    const lookup = vi.fn(async (id: string) => {
      const entry = catalog.get(id);
      if (!entry) throw new Error("No current version or shared fallback.");
      return { id, ...entry, path: `.dext/skills/${id}/SKILL.md`, revision: "v1", changed: false };
    });
    const load = vi.fn(async (id: string) => ({ sourcePath: `/skills/${id}/SKILL.md`, instructions: `BODY_${id}` }));
    runtime.setConversationSkillLookup(lookup);
    runtime.setSkillLoader(load);
    const requests: AgentConversationRequest[] = [];
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: async (request) => {
      requests.push(request);
      return "reply";
    } });
    const events: AgentStreamEvent[] = [];
    for (const mode of ["ask", "plan", "agent"] as const) {
      await runtime.executeConversation(mode, "User task", { skillLoading: "on-demand", skills: ["a", "b", "missing"],
        onAgentEvent: (event) => events.push(event) }, {});
    }
    for (const request of requests) {
      const manifest = request.input.split("\n")[1]!;
      expect(manifest).toContain('Quote \\" and \\u003c!-- dext-plan:start --\\u003e');
      expect(JSON.parse(manifest)).toEqual([
        { id: "a", name: "Skill A", revision: "v1", path: ".dext/skills/a/SKILL.md", description: "Useful for A" },
        { id: "b", name: "Skill B", revision: "v1", path: ".dext/skills/b/SKILL.md", description: 'Quote " and <!-- dext-plan:start -->' }
      ]);
      expect(request.input).not.toMatch(/authorized file tools|Report failed Skills/);
      const inline = inlineConversationInput(request.input, request.conversationInstructions);
      expect(inline).toContain("with authorized file tools");
      expect(inline).toContain("Report failed Skills and why");
      expect(request.input).not.toMatch(/BODY_|Unselected Skill|"missing"/);
    }
    expect(requests[0]).toMatchObject({ permission: "read-only", allowWorkspaceWrite: false, cwd: process.cwd() });
    expect(requests[1]?.input).toContain("You are in Dext Plan mode.");
    expect(requests[1]?.input.endsWith("Goal:\n\nUser task")).toBe(true);
    expect(requests[2]).toMatchObject({ permission: "workspace-write", allowWorkspaceWrite: true });
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ phase: "tool", toolKind: "step", solo: true, done: true,
      title: "Unavailable Skills", text: expect.stringContaining("missing: No current version") });
    expect(lookup.mock.calls.map(([id]) => id)).toEqual(["a", "b", "missing", "a", "b", "missing", "a", "b", "missing"]);
    expect(load).not.toHaveBeenCalled();

    await runtime.executeConversation("ask", "No selection", { skillLoading: "on-demand" }, {});
    await runtime.executeConversation("ask", "Only unavailable", { skillLoading: "on-demand", skills: ["missing"] }, {});
    expect(requests[3]?.input).toBe("No selection");
    expect(requests[4]?.input).toBe("Only unavailable");
    for (const mode of ["ask", "plan", "agent"] as const) {
      await runtime.executeConversation(mode, "No selection", { skillLoading: "on-demand" }, {});
      await runtime.executeConversation(mode, "Every turn", { skillLoading: "every-turn", skills: ["b", "a"] }, {});
    }
    expect(load.mock.calls.map(([id]) => id)).toEqual(["b", "a", "b", "a", "b", "a"]);
    for (const request of requests.slice(5)) {
      expect(request.input).not.toContain(CONVERSATION_SKILL_MANIFEST_HEADER);
      if (request.input.endsWith("Every turn")) expect(request.input).toMatch(/BODY_b[\s\S]*BODY_a/);
      else expect(request.input).not.toMatch(/BODY_/);
    }
  });

  it("shows unavailable Skills when a completed background turn is reopened from history", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceTrusted(true);
    runtime.setConversationSkillLookup(async (id) => { throw new Error(`No registered file for ${id}.`); });
    runtime.setAgentRunner({ run: async () => ({ kind: "agent", text: "unused" }), runConversation: async () => "reply" });
    const h = createConversationHarness({ executeConversation: async (mode, input, metadata, context) => ({
      kind: "workflow", executions: [await runtime.executeConversation(mode, input, metadata, context)]
    }) });
    try {
      await h.seed([conversation("background"), conversation("visible")]);
      h.controller.setSelection("background", { ...defaultSelection, skillLoading: "on-demand", skills: ["review", "deploy"] });
      await h.coordinator.execute(h.controller.session("background")!, "agent", "Continue");
      expect(h.messages.some((message) => message.type === "agentEvent" && message.sessionId === "background")).toBe(false);

      const stored = (await h.history.session("background"))!;
      const reopened = createConversationHarness();
      try {
        await reopened.seed([conversation("visible")]);
        await reopened.controller.open(stored);
        await vi.waitFor(() => {
          const output = reopened.messages.find((message) => message.type === "outputSession" && message.session.id === "background");
          expect(output?.type).toBe("outputSession");
          if (output?.type !== "outputSession") return;
          const turn = output.session.turns[0]!;
          expect(turn.process).toHaveLength(1);
          expect(prepareHistoryTrace(turn.process)[0]).toMatchObject({ phase: "tool", title: "Unavailable Skills" });
          const html = renderHistoryRecord(turn, stored.id);
          expect(html).toContain("review: No registered file for review.");
          expect(html).toContain("deploy: No registered file for deploy.");
        });
      } finally {
        reopened.dispose();
      }
    } finally {
      h.dispose();
    }
  });

  it("resolves the current provider and revision even when resuming a native conversation", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([
      { id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] },
      { id: "claude", label: "Claude", provider: "claude", command: "claude", models: [] }
    ]);
    runtime.setAgentSelection({ profileId: "codex" });
    let revision = "v1";
    const lookup = vi.fn(async (id: string, _root: string, agent: string) => ({
      id, title: `${agent} title`, description: `${revision} description`,
      path: `variants/${agent}/SKILL.md`, revision, changed: revision === "v2"
    }));
    runtime.setConversationSkillLookup(lookup);
    const requests: AgentConversationRequest[] = [];
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: async (request) => {
      requests.push(request);
      return "reply";
    } });
    const selection = { skillLoading: "on-demand" as const, skills: ["review", "deploy"], agentSessionId: "conversation" };
    await runtime.executeConversation("ask", "First", selection, {});
    await runtime.executeConversation("ask", "Resumed", { ...selection, skills: ["review"], conversationProviderSessionId: "native" }, {});
    revision = "v2";
    await runtime.executeConversation("ask", "Updated", { ...selection, skills: ["review"], agent: "claude" }, {});
    expect(lookup.mock.calls.map(([id, , agent]) => [id, agent])).toEqual([
      ["review", "codex"], ["deploy", "codex"], ["review", "codex"], ["review", "claude"]
    ]);
    expect(requests[0]?.input).toContain('"id":"deploy"');
    expect(requests[1]?.input).toContain('"revision":"v1"');
    expect(requests[1]?.input).not.toContain('"id":"deploy"');
    expect(requests[2]?.input).toContain('"path":"variants/claude/SKILL.md"');
    expect(requests[2]?.input).toContain('"revision":"v2"');
    expect(requests[2]?.input).not.toContain('"changed"');
    for (const request of requests.slice(1)) {
      expect(request.input).not.toContain("authorized file tools");
      const message = inlineConversationInput(request.input, request.conversationInstructions);
      expect(message).toContain("Read listed paths with authorized file tools");
      expect(message).toContain("if a path or revision cannot be confirmed after compaction, read the file");
    }

    const resumed = { ...selection, conversationProviderSessionId: "native", skills: [] };
    await runtime.executeConversation("ask", "Deselected", resumed, {});
    await runtime.executeConversation("ask", "Switched mode", { ...resumed, skillLoading: "every-turn" }, {});
    for (const request of requests.slice(3)) {
      expect(request.metadata.conversationProviderSessionId).toBe("native");
      expect(request.input).not.toContain(CONVERSATION_SKILL_MANIFEST_HEADER);
    }
    expect(requests[3]?.input).toBe("Deselected");
    expect(requests[4]?.input).toBe("Switched mode");
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  it.each(["on-demand", "every-turn"] as const)(
    "withdraws earlier %s Skills with an empty manifest only on the turn that follows one",
    async (skillLoading) => {
      const { runtime } = setup();
      runtime.setWorkspaceTrusted(true);
      runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
      runtime.setAgentSelection({ profileId: "codex" });
      runtime.setConversationSkillLookup(async (id) => ({
        id, title: id, description: "Review changes", path: `.dext/skills/${id}/SKILL.md`, revision: "v1", changed: false
      }));
      runtime.setSkillLoader(async (id) => ({ sourcePath: `/skills/${id}/SKILL.md`, instructions: `BODY_${id}` }));
      const requests: AgentConversationRequest[] = [];
      runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: async (request) => {
        requests.push(request);
        return "reply";
      } });
      const turn = { skillLoading, agentSessionId: "conversation", conversationProviderSessionId: "native" } as const;

      await runtime.executeConversation("ask", "Apply the review", { ...turn, skills: ["review"] }, {});
      await runtime.executeConversation("ask", "Summarize", { ...turn, conversationPriorSkills: true }, {});
      await runtime.executeConversation("ask", "Never selected", turn, {});

      expect(requests[0]?.input).toContain(skillLoading === "on-demand" ? CONVERSATION_SKILL_MANIFEST_HEADER : "BODY_review");
      expect(requests[0]?.input).not.toContain(EMPTY_SKILL_MANIFEST);
      expect(requests[1]?.input).toBe(`${EMPTY_SKILL_MANIFEST}\n\nSummarize`);
      // A conversation that never loaded a Skill has nothing to withdraw.
      expect(requests[2]?.input).toBe("Never selected");
    }
  );

  it("keeps the configured host tools and requests native file reading for on-demand Skills", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceTrusted(true);
    const hostTools = [{ name: "existing_host", command: process.execPath, args: ["host.js"], env: {} }];
    runtime.setHostMcpServers(hostTools);
    runtime.setConversationSkillLookup(async (id) => ({
      id, title: "Review", description: "Review changes", path: ".dext/skills/review/SKILL.md", revision: "v1", changed: false
    }));
    const runner = vi.fn<(request: AgentConversationRequest) => Promise<string>>(async () => "reply");
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: runner });
    await runtime.executeConversation("ask", "Review", { skillLoading: "on-demand", skills: ["review"] }, {});
    expect(runner.mock.lastCall?.[0]).toMatchObject({
      input: expect.stringContaining(".dext/skills/review/SKILL.md"), mcpServers: hostTools, permission: "read-only"
    });
  });

  it("loads only a command's Skill in full for each on-demand request", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceTrusted(true);
    const load = vi.fn(async (id: string) => {
      if (id === "gone") throw new Error("Command Skill file is missing.");
      return { sourcePath: `/skills/${id}/SKILL.md`, instructions: `BODY_${id}` };
    });
    const lookup = vi.fn(async (id: string) => ({
      id, title: id, description: `${id} description`, path: `${id}/SKILL.md`, revision: "v1", changed: false
    }));
    runtime.setSkillLoader(load);
    runtime.setConversationSkillLookup(lookup);
    const runner = vi.fn<(request: AgentConversationRequest) => Promise<string>>(async () => "reply");
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: runner });
    const choice = { skillLoading: "on-demand" as const, skills: ["other", "command-owner"], agentSessionId: "conversation" };
    const command = { ...choice, commandInstruction: "EXPANDED_COMMAND", commandSkillId: "command-owner" };
    await runtime.executeConversation("plan", "Do work", { ...command, executePlan: true }, {});
    await runtime.executeConversation("plan", "Verify work", { ...command, executePlan: true }, {});
    for (const [request] of runner.mock.calls) {
      expect(request.input.match(/BODY_command-owner/g)).toHaveLength(1);
      expect(request.input).toMatch(/BODY_command-owner[\s\S]*"name":"other"[\s\S]*EXPANDED_COMMAND/);
      expect(request.input).not.toMatch(/BODY_other|"name":"command-owner"|"id"/);
    }
    expect(load.mock.calls.map(([id]) => id)).toEqual(["command-owner", "command-owner"]);
    expect(lookup.mock.calls.map(([id]) => id)).toEqual(["other", "other"]);

    await runtime.executeConversation("ask", "Next user message", choice, {});
    expect(runner.mock.lastCall?.[0].input).toContain('"name":"command-owner"');
    expect(runner.mock.lastCall?.[0].input).not.toMatch(/BODY_|EXPANDED_COMMAND/);
    expect(load).toHaveBeenCalledTimes(2);
    await expect(runtime.executeConversation("ask", "Run", { ...command, skills: ["other"] })).rejects.toThrow("Select the command's Skill");
    await expect(runtime.executeConversation("ask", "Run", { ...command, commandSkillId: "gone", skills: ["gone"] }))
      .rejects.toThrow("Command Skill file is missing");
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it("requires a trusted workspace for skills and commands and fails an unknown skill", async () => {
    const { runtime } = setup();
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setSkillLoader(async (skill) => ({ sourcePath: `/skills/${skill}/SKILL.md`, instructions: `skill ${skill}` }));
    runtime.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: async () => "reply" });

    await expect(runtime.executeConversation("ask", "explain", { skills: ["ponytail"] }))
      .rejects.toThrow("Skills require a trusted local workspace.");
    const lookup = vi.fn();
    runtime.setConversationSkillLookup(lookup);
    await expect(runtime.executeConversation("ask", "explain", { skillLoading: "on-demand", skills: ["ponytail"] }))
      .rejects.toThrow("Skills require a trusted local workspace.");
    expect(lookup).not.toHaveBeenCalled();
    runtime.setWorkspaceTrusted(true);
    await expect(runtime.executeConversation("ask", "explain", { commandInstruction: "run" }))
      .resolves.toMatchObject({ result: { text: "reply" } });

    const failing = setup().runtime;
    failing.setWorkspaceTrusted(true);
    failing.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    failing.setAgentSelection({ profileId: "codex" });
    failing.setSkillLoader(async () => { throw new Error("Unknown skill 'gone'."); });
    failing.setAgentRunner({ run: async () => ({ kind: "ask", text: "unused" }), runConversation: async () => "reply" });
    await expect(failing.executeConversation("ask", "explain", { skills: ["gone"] }))
      .rejects.toThrow("Unknown skill 'gone'.");
  });

  it("keeps a streamed Plan document out of Process while returning the full reply", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setRuleLoader(async () => undefined);
    const reply = "Brief.\n<!-- dext-plan:start -->\n# Plan\n<!-- dext-plan:end -->\nTail.";
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        // Every provider emits the same AgentStreamEvent contract: text
        // deltas, optionally followed by an authoritative snapshot.
        const onEvent = request.onEvent;
        if (!onEvent) throw new Error("Expected the runtime to install an event sink.");
        onEvent({ id: "m1", phase: "message", text: "Brief.\n" });
        onEvent({ id: "m1", phase: "message", text: "<!-- dext-plan:start -->" });
        onEvent({ id: "m1", phase: "message", text: "\n# Plan\n" });
        onEvent({ id: "m1", phase: "message", text: "<!-- dext-plan:end -->" });
        onEvent({ id: "m1", phase: "message", text: reply, replace: true, done: true });
        return reply;
      }
    });
    const events: AgentStreamEvent[] = [];
    const response = await runtime.executeConversation("plan", "Add a cache", {
      onAgentEvent: (event) => events.push(event)
    });

    // The response still carries the complete document from the reply text.
    expect(response.result).toMatchObject({ kind: "plan", text: reply });
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => !(event.text ?? "").includes("dext-plan"))).toBe(true);
    expect(prepareHistoryTrace(events).map((event) => event.text)).toEqual(["Brief.\n\nTail."]);
  });

  it("executes a saved Plan in Plan mode with its selected write tier", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex", permission: "full-access" });
    runtime.setOutputLanguage("zh-TW");
    let request: { mode: string; input: string; permission?: string; allowWorkspaceWrite: boolean } | undefined;
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (value) => {
        request = value;
        return "Implemented.";
      }
    });

    await runtime.executeConversation("plan", "Implement the saved plan", { executePlan: true });
    expect(request).toMatchObject({
      mode: "plan",
      permission: "full-access",
      allowWorkspaceWrite: true
    });
    expect(request?.input).toContain("Traditional Chinese (zh-TW)");
    // Building a plan gets the language preference but not the plan-document
    // template or its chat/file delimiter.
    expect(request?.input).not.toContain("dext-plan:start");
    expect(request?.input.endsWith("Implement the saved plan")).toBe(true);
  });

  it("applies language changes to later Plan revisions without rewriting the request", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setRuleLoader(async () => undefined);
    runtime.setOutputLanguage("zh-CN");
    const requests: AgentConversationRequest[] = [];
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        requests.push(request);
        return "# Plan";
      }
    });

    await runtime.executeConversation("plan", "Add a cache", { planPath: "cache.plan.md" });
    runtime.setOutputLanguage("en");
    const revision = "Revise the plan: use Redis and keep the public API unchanged.";
    await runtime.executeConversation("plan", revision, { planPath: "cache.plan.md" });

    expect(requests[0]?.input).toContain("Simplified Chinese (zh-CN)");
    expect(requests[0]?.input).not.toContain("English (en)");
    // The next turn picks up the new value, and the revision request is passed
    // through verbatim below the instruction.
    expect(requests[1]?.input).toContain("English (en)");
    expect(requests[1]?.input).not.toContain("Simplified Chinese (zh-CN)");
    expect(requests[1]?.input).toContain("when revising an existing plan");
    expect(requests[1]?.input.endsWith(`Goal:\n\n${revision}`)).toBe(true);
  });

  it("lets .dext/rules/plan.md replace the built-in Plan instruction", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceRoot("/workspace");
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setOutputLanguage("ja");
    const requestedPaths: string[] = [];
    runtime.setRuleLoader(async (path) => {
      requestedPaths.push(path.replaceAll("\\", "/"));
      return "Project planning instruction.\n";
    });
    let sent = "";
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        sent = request.input;
        return "# Plan";
      }
    });

    await runtime.executeConversation("plan", "Add a cache");
    expect(requestedPaths).toEqual(["/workspace/.dext/rules/plan.md"]);
    expect(sent).toContain("Project planning instruction.");
    expect(sent).not.toContain("You are in Dext Plan mode.");
    // A custom rule keeps its own structure; the language preference and the
    // chat/file boundary are still appended by Dext.
    expect(sent).toContain("Japanese (ja)");
    expect(sent).toContain("dext-plan:start");
    expect(sent.endsWith("Goal:\n\nAdd a cache")).toBe(true);
    // A later Plan turn keeps the project's own instruction instead of the
    // built-in follow-up reduced rules.
    await runtime.executeConversation("plan", "Revise the cache", { planRuleDelivered: true });
    expect(requestedPaths).toHaveLength(2);
    expect(sent).toContain("Project planning instruction.");
    expect(sent).not.toContain("You are in Dext Plan mode.");
    expect(sent.endsWith("Goal:\n\nRevise the cache")).toBe(true);
  });

  it("keeps the built-in Plan instruction when the workspace is untrusted", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceTrusted(false);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    let loaderCalls = 0;
    runtime.setRuleLoader(async () => {
      loaderCalls += 1;
      return "untrusted instruction";
    });
    let sent = "";
    runtime.setAgentRunner({
      run: async () => ({ kind: "ask", text: "unused" }),
      runConversation: async (request) => {
        sent = request.input;
        return "# Plan";
      }
    });

    await expect(runtime.executeConversation("plan", "Add a cache")).rejects.toThrow("Plan mode requires a trusted local workspace");
    expect(loaderCalls).toBe(0);
    expect(sent).toBe("");
  });

  it("keeps agent previews read-only and gates workspace writes on trust", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: ["gpt-test"] }]);
    runtime.setAgentSelection({ profileId: "codex", model: "gpt-test" });
    const requests: { allowWorkspaceWrite: boolean | undefined; permission: string | undefined; cwd: string }[] = [];
    runtime.setAgentRunner({
      run: async (request) => {
        requests.push({ allowWorkspaceWrite: request.allowWorkspaceWrite, permission: request.permission, cwd: request.cwd });
        return { kind: "agent", text: "done" };
      }
    });

    await expect(runtime.execute(agentCall(false, "preview"))).resolves.toMatchObject({ result: { kind: "agent", text: "done" } });
    expect(requests).toEqual([{ allowWorkspaceWrite: false, permission: "read-only", cwd: process.cwd() }]);

    await expect(runtime.execute(agentCall(undefined, "write"))).rejects.toThrow("trusted local workspace");
    expect(requests).toHaveLength(1);

    runtime.setWorkspaceTrusted(true);
    await runtime.execute(agentCall(undefined, "write"));
    expect(requests[1]).toEqual({ allowWorkspaceWrite: true, permission: "workspace-write", cwd: process.cwd() });

    runtime.setAgentSelection({ profileId: "codex", permission: "full-access" });
    await runtime.execute(agentCall(false, "full access preview"));
    expect(requests[2]).toEqual({ allowWorkspaceWrite: false, permission: "read-only", cwd: process.cwd() });

    await runtime.execute(agentCall(undefined, "full access write"), [], { agentPermission: "full-access" });
    expect(requests[3]).toEqual({ allowWorkspaceWrite: true, permission: "full-access", cwd: process.cwd() });
  });

  it("passes the cancellation signal to the selected Agent runner", async () => {
    const { runtime } = setup();
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    let received: AbortSignal | undefined;
    runtime.setAgentRunner({
      run: async (request) => {
        received = request.signal;
        return { kind: "agent", text: "done" };
      }
    });
    const controller = new AbortController();

    await runtime.execute(agentCall(undefined), [], { signal: controller.signal });

    expect(received).toBe(controller.signal);
  });

  it("keeps @ tokens readable in an ask input without resolving file content", async () => {
    const resolved: string[] = [];
    const orderedHost: ContextHost = {
      selection: async () => {
        resolved.push("selection");
        return { uri: "file:///selection.ts", content: "selection", version: 1 };
      },
      activeFile: async () => undefined,
      file: async (path) => {
        resolved.push(`file:${path}`);
        return { uri: `file:///${path}`, content: path, version: 1 };
      },
      symbol: async () => undefined,
      dir: async () => undefined
    };
    const registry = new MethodRegistry();
    registry.registerMany(BUILTIN_METHODS, "builtin");
    const runtime = new DextRuntime(registry, new ContextResolver(orderedHost));

    const response = await runtime.execute(invoke("ask", [arg("input", "A @first.ts B @selection C")]));

    expect(resolved).toEqual([]);
    expect(response.result).toEqual({ kind: "ask", text: "A @first.ts B @selection C" });
  });

  it("forwards the selected model and rejects invalid Agent output", async () => {
    const { runtime } = setup();
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: ["gpt-test"] }]);
    runtime.setAgentSelection({ profileId: "codex", model: "gpt-test" });
    const models: (string | undefined)[] = [];
    runtime.setAgentRunner({
      run: async (request) => {
        models.push(request.model);
        return request.method.id === "ask"
          ? { kind: "ask", text: "valid" }
          : { kind: "agent", text: "invalid", extra: true };
      }
    });

    await expect(runtime.execute(invoke("ask", [arg("input", "hello")])))
      .resolves.toMatchObject({ result: { kind: "ask", text: "valid" } });
    await expect(runtime.execute(agentCall(false, "preview"))).rejects.toThrow();
    expect(models).toEqual(["gpt-test", "gpt-test"]);
  });

  it("rejects an execution whose signal is already aborted", async () => {
    const { runtime } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(runtime.execute(invoke("ask", [arg("input", "hello")]), [], { signal: controller.signal }))
      .rejects.toThrow(ExecutionCancelledError);
  });

  it("rejects an aborted conversation before contacting the provider", async () => {
    const { runtime } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(runtime.executeConversation("ask", "explain", { signal: controller.signal }))
      .rejects.toThrow(ExecutionCancelledError);
  });

  it("cancels a ui interaction whose signal aborts while the host is answering", async () => {
    const { runtime } = setup();
    const controller = new AbortController();
    await expect(runtime.execute(
      invoke("ui.confirm", [arg("message", "Continue?")]),
      [],
      {
        signal: controller.signal,
        ui: {
          form: async () => {
            controller.abort();
            return { kind: "ui", type: "form", status: "cancelled", answers: {} };
          }
        }
      }
    )).rejects.toThrow(ExecutionCancelledError);
  });
});

describe("Dext result repair", () => {
  it("parses a fenced Agent result with surrounding narration", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({
      run: async () => ["Here is the result:", "```json", JSON.stringify({ kind: "agent", text: "done" }), "```", "That is all."].join("\n\n")
    });

    await expect(runtime.execute(agentCall(false))).resolves.toMatchObject({
      result: { kind: "agent", text: "done" }
    });
  });

  it("repairs an invalid Agent result once with the full invocation context", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({
      run: async () => ({ kind: "agent", text: "needs repair", extra: true })
    });
    const requests: RuntimeResultRepairRequest[] = [];
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async (request) => {
        requests.push(request);
        return { result: { kind: "agent", text: "repaired" } };
      }
    });

    await expect(runtime.execute(agentCall(false))).resolves.toMatchObject({
      result: { kind: "agent", text: "repaired" }
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      kind: "agent",
      allowWorkspaceWrite: false,
      includePatch: true,
      profile: { id: "codex" }
    });
    expect(requests[0]!.diagnostics).not.toBe("");
    expect(requests[0]!.diagnostics).toMatch(/extra/i);
    expect(requests[0]!.raw).toContain("needs repair");
  });

  it("repairs a result whose kind does not match the invoked method", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    // A tolerant parser may hand back an envelope for another method; that is repairable, so it must
    // reach the predictor instead of failing immediately.
    runtime.setAgentRunner({
      run: async () => JSON.stringify({ kind: "ask", text: "answered the wrong method" })
    });
    const requests: RuntimeResultRepairRequest[] = [];
    runtime.setResultRepair({
      parse: () => ({ kind: "ask", text: "answered the wrong method" }),
      repair: async (request) => {
        requests.push(request);
        return { result: { kind: "agent", text: "converted" } };
      }
    });

    await expect(runtime.execute(agentCall(false))).resolves.toMatchObject({
      result: { kind: "agent", text: "converted" }
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.diagnostics).toMatch(/does not match/i);
  });

  it("does not repair a write-enabled Agent turn", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentRunner({
      run: async () => ({ kind: "agent", text: "wrote files", extra: true })
    });
    let repaired = false;
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => { repaired = true; return { result: { kind: "agent", text: "repaired" } }; }
    });

    await expect(runtime.execute(agentCall(undefined))).rejects.toThrow();
    expect(repaired).toBe(false);
  });

  it("reports diagnostics and the raw snippet when repair is not configured", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({
      run: async () => ({ kind: "agent", text: "unparseable", extra: true })
    });

    await expect(runtime.execute(agentCall(false))).rejects.toThrow(/Raw output \(first 200 characters\):[\s\S]*unparseable/);
    await expect(runtime.execute(agentCall(false))).rejects.toThrow(/extra/i);
  });

  it("passes the cancellation signal through to the repair predictor", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({
      run: async () => ({ kind: "agent", text: "bad", extra: true })
    });
    let received: AbortSignal | undefined;
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async (request) => {
        received = request.signal;
        return { diagnostics: "repair failed" };
      }
    });
    const controller = new AbortController();

    await expect(runtime.execute(agentCall(false), [], { signal: controller.signal }))
      .rejects.toThrow(/Repair failed: repair failed/);
    expect(received).toBe(controller.signal);
  });

  it("does not repair raw output above the 20k character budget", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    // A schema-invalid object, not plain text: plain `agent` text now wraps as a
    // valid result before repair is ever considered.
    runtime.setAgentRunner({ run: async () => JSON.stringify({ kind: "agent", text: "x".repeat(20_001), extra: true }) });
    let repaired = false;
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => { repaired = true; return { result: { kind: "agent", text: "repaired" } }; }
    });

    await expect(runtime.execute(agentCall(false))).rejects.toThrow(/extra/i);
    expect(repaired).toBe(false);
  });

  it("diagnoses harness-style invalid final text instead of rethrowing provider errors", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({ run: async () => "invalid" });
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => ({ diagnostics: "not available" })
    });

    // The `agent` kind is the one that wraps plain text; every other kind keeps
    // the old diagnose-and-repair path.
    await expect(runtime.execute(invoke("ask", [arg("input", "hi")])))
      .rejects.toThrow(/No 'ask' JSON object could be extracted[\s\S]*Repair failed: not available/);
  });

  it("treats explicitly null optional fields as absent instead of repairing", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    // Dext's Codex schema marks the optional result fields required-but-nullable, so the model
    // answers `"patch": null` to mean "there is no patch". That must validate, not fail.
    runtime.setAgentRunner({
      run: async () => JSON.stringify({ kind: "agent", text: "分析完成", summary: null, patch: null, files: null })
    });
    let repaired = false;
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => { repaired = true; return { result: { kind: "agent", text: "repaired" } }; }
    });

    await expect(runtime.execute(agentCall(false))).resolves.toMatchObject({
      result: { kind: "agent", text: "分析完成" }
    });
    expect(repaired).toBe(false);
  });

  it("drops nested nulls before automatically applying a Codex patch result", async () => {
    let received: unknown;
    const { runtime } = setup({ applyPatch: ({ arguments: args }) => {
      received = args.result;
      return { kind: "apply", status: "applied", files: [], summary: "Applied" };
    } });
    selectFakeAgent(runtime);
    runtime.setAgentRunner({
      run: async () => JSON.stringify({
        kind: "agent",
        text: "patched",
        patch: {
          kind: "patch",
          title: "edit",
          changes: [{ uri: "file:///x.ts", before: "a", after: "b", range: null, documentVersion: null, contentHash: null }]
        },
        files: null
      })
    });

    const response = await runtime.execute(agentCall(false));
    expect(received).toMatchObject({
      kind: "agent",
      patch: { kind: "patch", title: "edit", changes: [{ uri: "file:///x.ts", before: "a", after: "b" }] }
    });
    expect(response.result).not.toHaveProperty("patch");
    expect(response.patchApplication?.status).toBe("applied");
    expect(JSON.stringify(response.result)).not.toContain("null");
  });

  it("wraps a plain-Markdown agent result as its text instead of discarding the turn", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    const markdown = [
      "[DEV_PLAN_TASKLIST] T1,T2,T4",
      "",
      "| ID | Task | Status |",
      "| --- | --- | --- |",
      "| T1 | Load rules | pending |"
    ].join("\n");
    runtime.setAgentRunner({ run: async () => markdown });
    const events: AgentStreamEvent[] = [];

    const response = await runtime.execute(agentCall(false), [], { onAgentEvent: (event) => events.push(event) });

    expect(response.result).toEqual({ kind: "agent", text: markdown });
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping"))).toBe(true);
  });

  it("leaves a valid agent JSON envelope on the normal path", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({ run: async () => JSON.stringify({ kind: "agent", text: "typed" }) });
    const events: AgentStreamEvent[] = [];

    const response = await runtime.execute(agentCall(false), [], { onAgentEvent: (event) => events.push(event) });

    expect(response.result).toEqual({ kind: "agent", text: "typed" });
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping"))).toBe(false);
  });

  it("does not wrap a plain-text result for a non-agent kind", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({ run: async () => "plain text without any envelope" });

    await expect(runtime.execute(invoke("ask", [arg("input", "hi")])))
      .rejects.toThrow(/No 'ask' JSON object could be extracted/);
  });

  it("does not wrap a plain-text result on a write-enabled Agent turn", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    runtime.setAgentRunner({ run: async () => "edited files\n\n| a | b |" });
    const events: AgentStreamEvent[] = [];

    await expect(runtime.execute(agentCall(undefined), [], { onAgentEvent: (event) => events.push(event) }))
      .rejects.toThrow(/No 'agent' JSON object could be extracted/);
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping"))).toBe(false);
  });

  it("wraps a write-enabled plain-text result when the call asked for no patch", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setWorkspaceRoot(process.cwd());
    runtime.setWorkspaceTrusted(true);
    const report = "3 commits created\n\n| hash | message |";
    runtime.setAgentRunner({ run: async () => report });
    const events: AgentStreamEvent[] = [];

    const response = await runtime.execute(
      invoke("agent", [arg("input", "work"), arg("apply", true), arg("patch", false)]),
      [],
      { onAgentEvent: (event) => events.push(event) }
    );

    expect(response.result).toEqual({ kind: "agent", text: report });
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping"))).toBe(true);
  });

  it("wraps a narrated business JSON body as the whole message instead of failing", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    // The shape Pi actually returns in the logs: one Chinese sentence plus a
    // business JSON object that is not a Dext result envelope.
    const raw = [
      "我已完成这次改写。",
      "",
      "```json",
      JSON.stringify({ name: "rewrite-section", targetPath: "docs/guide.md", nodes: ["intro", "usage"] }, null, 2),
      "```"
    ].join("\n");
    runtime.setAgentRunner({ run: async () => raw });
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => ({ diagnostics: "Result repair is not available for 'Pi'." })
    });
    const events: AgentStreamEvent[] = [];

    const response = await runtime.execute(agentCall(false), [], { onAgentEvent: (event) => events.push(event) });

    expect(response.result).toEqual({ kind: "agent", text: raw });
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping")
      && event.title.includes("does not match the result envelope"))).toBe(true);
  });

  it("still fails on a meaningless JSON object and keeps both diagnostics", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    runtime.setAgentRunner({ run: async () => "{}" });
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => ({ diagnostics: "Result repair is not available for 'Pi'." })
    });
    const events: AgentStreamEvent[] = [];

    await expect(runtime.execute(agentCall(false), [], { onAgentEvent: (event) => events.push(event) }))
      .rejects.toThrow(/text/i);
    await expect(runtime.execute(agentCall(false)))
      .rejects.toThrow(/Raw output \(first 200 characters\):[\s\S]*\{\}/);
    // Nothing but a JSON body is not an answer written as prose, so the text
    // fallback must not rescue it.
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping"))).toBe(false);
  });

  it("prefers a repaired envelope over the plain-text fallback", async () => {
    const { runtime } = setup();
    selectFakeAgent(runtime);
    const raw = [
      "已完成。",
      "```json",
      JSON.stringify({ name: "rewrite-section", nodes: ["intro"] }),
      "```"
    ].join("\n");
    runtime.setAgentRunner({ run: async () => raw });
    runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async () => ({ result: { kind: "agent", text: "repaired" } })
    });
    const events: AgentStreamEvent[] = [];

    const response = await runtime.execute(agentCall(false), [], { onAgentEvent: (event) => events.push(event) });

    expect(response.result).toEqual({ kind: "agent", text: "repaired" });
    expect(response.result).not.toMatchObject({ text: raw });
    expect(events.some((event) => event.title?.includes("fell back to plain-text wrapping"))).toBe(false);
  });
});
