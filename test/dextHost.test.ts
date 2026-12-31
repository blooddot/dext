import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { ContextResolver } from "../src/features/dextApi/host/contextResolver.js";
import type { ContextHost } from "../src/shared/contracts/context.js";
import { ExecutionCancelledError } from "../src/shared/protocol/executionErrors.js";
import { MethodRegistry } from "../src/features/dextApi/domain/registry.js";
import { DextRuntime } from "../src/features/dextApi/host/runtime.js";
import type { ExecutionMetadata, InvocationAst, RuntimeResponse } from "../src/shared/contracts/types.js";
import { DextKernelHost } from "../src/runner/dextHost.js";
import { workflowCases } from "./dextWorkflowCases.js";
import { conversation, createConversationHarness } from "./conversationHarness.js";
import { renderHistoryRecord } from "../src/features/conversations/presentation/historyRender.js";
import { UI_VIEW_MAX_BYTES, UI_VIEW_MAX_NODES } from "../src/shared/ui/contracts/uiView.js";

const runnerDirectory = resolve("src", "runner");
workflowCases(runnerDirectory);
const languageFixture = resolve("test", "fixtures", "language.ts");

const contextHost: ContextHost = {
  selection: async () => ({ uri: "file:///x.ts", content: "const x = 1;", version: 1 }),
  activeFile: async () => ({ uri: "file:///x.ts", content: "const x = 1;", version: 1 }),
  file: async (path) => ({ uri: `file:///${path}`, content: "export const y = 2;", version: 1 }),
  symbol: async () => undefined,
  dir: async (path) => ({ kind: "dirRef", uri: `file:///${path}`, path })
};

const roots: string[] = [];
const hosts: DextKernelHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) host.dispose();
  // The kernel's working directory is the workspace, so Windows keeps the
  // directory locked until the process is really gone.
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

// Resolve the OS temp directory's symbolic links (macOS `/var` → `/private/var`)
// so a kernel's physical `process.cwd()` and the scoped workspace paths agree.
async function workspace(prefix = "dext-kernel-"): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

async function fixture(root: string, name: string, source: string): Promise<string> {
  const file = join(root, name);
  await writeFile(file, source, "utf8");
  return file;
}

function askResponse(invocation: InvocationAst): RuntimeResponse {
  const input = invocation.arguments.find((argument) => argument.name === "input")?.value;
  return {
    invocation,
    method: { id: invocation.method, title: invocation.method, kind: "command", source: "builtin" },
    result: { kind: "ask", text: typeof input === "string" ? input : "" },
    durationMs: 0
  };
}

function host(root: string, execute: (invocation: InvocationAst, metadata: Readonly<ExecutionMetadata>) => Promise<RuntimeResponse>, maxConcurrency?: number): DextKernelHost {
  const instance = new DextKernelHost({
    workspaceRoot: root,
    nodeExecPath: process.execPath,
    runnerDirectory,
    execute,
    ...(maxConcurrency === undefined ? {} : { maxConcurrency })
  });
  hosts.push(instance);
  return instance;
}

/** The real extension-host runtime: built-in methods only, no Agent profile. */
function builtinRuntime(root: string): DextRuntime {
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  const runtime = new DextRuntime(registry, new ContextResolver(contextHost));
  runtime.setWorkspaceRoot(root);
  return runtime;
}

describe("Dext kernel host", () => {
  it("records both parallel agent calls and the kernel script boundaries in a Code turn", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
    runtime.setAgentSelection({ profileId: "codex" });
    runtime.setAgentRunner({ run: async request => {
      request.metadata.onTurnPhase?.("agent");
      return { kind: "ask", text: "ok" };
    } });
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const phases: string[] = [];
    const h = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, {
        execution: { ...execution, onTurnPhase: phase => {
          phases.push(phase);
          execution.onTurnPhase?.(phase);
        } }
      })
    });
    try {
      await h.seed([conversation("parallel")]);
      await h.coordinator.execute(h.controller.active(), "code", [
        'import { ask } from "dext";',
        'await Promise.all([ask({ input: "a" }), ask({ input: "b" })]);'
      ].join("\n"));
      const record = (await h.history.session("parallel"))!.turns[0]!;
      expect(record.error).toBeUndefined();
      expect(record.timing?.agentCalls).toBe(2);
      expect(phases).toEqual(["script", "result"]);
    } finally {
      h.dispose();
    }
  });

  it("records an ask step plus stdout and stderr stream steps", { timeout: 30000 }, async () => {
    const root = await workspace();
    const calls: string[] = [];
    const kernel = host(root, async (invocation) => {
      calls.push(invocation.method);
      return askResponse(invocation);
    });
    const response = await kernel.run(languageFixture);
    expect(calls).toEqual(["ask"]);
    expect(response.steps?.map((step) => step.method)).toEqual(["ask", "stdout", "stderr"]);
    const [ask, stdout, stderr] = response.steps!;
    expect(ask?.response?.result).toEqual({ kind: "ask", text: "x" });
    expect(stdout?.stream).toEqual({ channel: "stdout", text: "x\n" });
    expect(stderr?.stream).toEqual({ channel: "stderr", text: "boom\n" });
    // Stream steps are process output, not API results.
    expect(stdout?.response).toBeUndefined();
    expect(stderr?.response).toBeUndefined();
    expect(response.executions).toEqual([ask?.response]);
  });

  it("shows only the call that asked for echo", { timeout: 30000 }, async () => {
    const root = await workspace();
    const kernel = host(root, async (invocation) => askResponse(invocation));
    const response = await kernel.runSource([
      'import { ask } from "dext";',
      'const shown = await ask({ input: "x", echo: true });',
      'const hidden = await ask({ input: "y" });',
      'console.log(shown.text + hidden.text);',
      ""
    ].join("\n"));
    const asks = response.steps?.filter((step) => step.method === "ask") ?? [];
    expect(asks.map((step) => step.quiet === true)).toEqual([false, true]);
    // Quiet only hides the step: the caller still gets the same result.
    expect(asks[0]?.response?.result).toEqual({ kind: "ask", text: "x" });
    expect(response.steps?.some((step) => step.stream?.text === "xy\n")).toBe(true);
  });

  it("renders a logged object as JSON instead of util.inspect's [Object]", { timeout: 30000 }, async () => {
    // `console.log(obj)` is how a payload reaches Output, so the object has to arrive
    // whole: `util.inspect` stops at depth 2, which is what a nested payload used to hit.
    const root = await workspace();
    const kernel = host(root, async (invocation) => askResponse(invocation));
    const response = await kernel.runSource(
      [
        'const payload = { a: 1, nested: { deep: { deeper: { deepest: true } } }, zh: "中文" };',
        "console.log(payload);",
        'console.log("label", payload);',
        'console.log("plain", 42, true);',
        ""
      ].join("\n")
    );
    const stdout = response.steps?.filter((step) => step.stream?.channel === "stdout").map((step) => step.stream!.text).join("") ?? "";
    expect(stdout).not.toContain("[Object]");
    expect(stdout).toContain('"deepest": true');
    // A string argument is untouched: the label stays first and the space join still holds.
    expect(stdout).toContain("label {");
    expect(stdout).toContain("plain 42 true");
    // The object text is JSON, so it can be parsed back out of the stream.
    const json = stdout.slice(stdout.indexOf("{"), stdout.indexOf("\n}\n") + 3);
    expect(JSON.parse(json)).toMatchObject({ nested: { deep: { deeper: { deepest: true } } }, zh: "中文" });
  });

  it("runs each call through the injected runtime contract", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const response = await kernel.run(languageFixture);
    expect(response.steps?.[0]?.response?.method).toMatchObject({ id: "ask", source: "builtin" });
    expect(response.steps?.[0]?.response?.result.kind).toBe("ask");
  });

  it("carries a saved plan path across the kernel boundary", { timeout: 30000 }, async () => {
    const root = await workspace();
    const plans = join(root, ".dext", "plans");
    const planPath = join(plans, "20260821-090503-add-a-cache.plan.md");
    await mkdir(plans, { recursive: true });
    await writeFile(planPath, "# Plan\n", "utf8");
    const kernel = host(root, async (invocation) => ({
      ...askResponse(invocation),
      result: { kind: "plan", text: "# Plan", planPath }
    }));
    const response = await kernel.runSource([
      'import { plan } from "dext";',
      'const saved = await plan({ input: "add a cache" });',
      'console.log(saved.planPath);',
      ""
    ].join("\n"));

    // The path is an ordinary JSON string, so it is identical on both sides.
    expect(response.steps?.[0]?.response?.result).toMatchObject({ kind: "plan", planPath });
    expect(response.executions[0]?.result).toMatchObject({ planPath });
    expect(response.steps?.at(-1)?.stream?.text).toBe(`${planPath}\n`);
  });

  it("drives an interactive ui call from the host while the kernel waits", { timeout: 30000 }, async () => {
    const root = await workspace();
    const file = await fixture(root, "question.ts", [
      "import { ui } from \"dext\";",
      "const answer = await ui.form({ title: \"Review\", fields: [] });",
      "console.log(answer.status);",
      ""
    ].join("\n"));
    const runtime = builtinRuntime(root);
    const asked: string[] = [];
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const response = await kernel.run(file, {
      execution: {
        ui: {
          form: async (form) => {
            asked.push(form.title);
            return { kind: "ui", type: "form", status: "submitted", action: "submit", answers: {} };
          }
        }
      }
    });
    expect(asked).toEqual(["Review"]);
    expect(response.steps?.[0]?.response?.result).toMatchObject({ kind: "ui", type: "form", status: "submitted" });
    expect(response.steps?.at(-1)?.stream?.text).toBe("submitted\n");
  });

  it.each(["submitted", "cancelled"] as const)("runs a composed task dialog through the host when %s", { timeout: 30000 }, async status => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const source = await readFile("docs/examples/ui-task-dialog.ts", "utf8");
    const response = await kernel.runSource(source, { execution: { ui: {
      form: async form => {
        expect(form.presentation).toBe("dialog");
        expect(form.fields.map(field => field.id)).toEqual(["taskName", "scope", "checks"]);
        expect(form.layout?.map(item => item.type)).toEqual(["Section", "Alert", "Field"]);
        if (status === "cancelled") return { kind: "ui", type: "form", status, answers: {} };
        return { kind: "ui", type: "form", status, action: "submit", answers: {
          taskName: { type: "input", value: "Example" }, scope: { type: "select", selected: ["project"] },
          checks: { type: "checkbox", selected: ["单元测试"] }
        } };
      }
    } } });
    expect(response.executions.map(item => item.invocation.method)).toEqual(status === "submitted" ? ["ui.show", "ui.render"] : ["ui.show"]);
    expect(response.executions[0]?.result).toEqual({ kind: "ui", type: "show", status,
      action: status === "submitted" ? "submit" : "cancel",
      values: status === "submitted" ? { taskName: "Example", scope: "project", checks: ["单元测试"] } : {} });
    if (status === "submitted") expect(JSON.stringify(response.executions[1]?.result)).toContain("Example · project · 单元测试");
  });

  it("sends media descriptions through the kernel and returns only the edited source", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const source = await readFile("docs/examples/ui-media-dialog.ts", "utf8");
    const response = await kernel.runSource(source, { execution: { ui: {
      form: async form => {
        expect(form.layout?.map(node => node.type)).toEqual(["Image", "Video", "Canvas", "Field"]);
        expect(form.fields).toMatchObject([{ id: "config", editor: { mode: "code", language: "javascript" } }]);
        return { kind: "ui", type: "form", status: "submitted", action: "confirm",
          answers: { config: { type: "input", value: "const start = 6;" } } };
      }
    } } });
    expect(response.executions.map(item => item.result)).toEqual([
      { kind: "ui", type: "show", status: "submitted", action: "confirm", values: { config: "const start = 6;" } },
      { kind: "view", nodes: [{ type: "CodeBlock", code: "const start = 6;" }] }
    ]);
  });

  it("transfers built motion as plain data and rejects the local definition", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const result = await kernel.runSource([
      'import { ui } from "dext";',
      'const m = ui.motion("Card", { enter: { effect: "fadeUp" } });',
      'await ui.render(ui.Card({ title: "Run", motion: m.build(), children: [] }));',
      'try { await ui.render(ui.Card({ title: "Run", motion: m, children: [] })); } catch (e) { console.log(e.message); }'
    ].join("\n"));
    expect(result.executions[0]?.result).toMatchObject({ nodes: [{ motion: { enter: { effect: "fadeUp" } } }] });
    expect(result.steps?.[1]?.stream?.text).toContain(".build()");
  });

  it("renders through the real host without an interaction handler and refuses JSON coercion", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const calls: string[] = [];
    const kernel = host(root, (invocation, metadata) => {
      calls.push(invocation.method);
      return runtime.execute(invocation, [], metadata);
    });
    const result = await kernel.runSource([
      'import { ui } from "dext";',
      'const returned = await ui.render({ nodes: [{ type: "Text", text: "view" }] });',
      'try { await ui.render({ nodes: [{ type: "Text", text: new Date() }] }); } catch (error) { console.log(error.message); }',
      'if (!returned.id || "close" in returned) throw new Error("expected display controls");'
    ].join("\n"));
    expect(calls).toEqual(["ui.render"]);
    expect(result.executions[0]?.result).toEqual({ kind: "view", nodes: [{ type: "Text", text: "view" }] });
    expect(result.steps?.[0]?.quiet).toBeUndefined();
    expect(result.steps?.[1]?.stream?.text).toContain("plain JSON at nodes[0].text");
  });

  it("omits undefined object properties before validating display and form components", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const response = await kernel.runSource(`
      import { ui } from "dext";
      const selectable = false;
      const files = { type: "FileTree", id: selectable ? "files1" : undefined, label: "改动文件", selectable, paths: ["a.ts"] };
      await ui.render(ui.Stack({ children: [files] }));
      await ui.show(ui.Form({ title: "Review", description: undefined, children: [files] }));
      try { await ui.render({ type: "Text", text: undefined }); } catch (error) { console.log(error.message); }
    `, { execution: { ui: { form: async () => ({ kind: "ui", type: "form", status: "cancelled", answers: {} }) } } });

    const files = { type: "FileTree", label: "改动文件", selectable: false, paths: ["a.ts"] };
    expect(response.executions[0]?.result).toStrictEqual({ kind: "view", nodes: [{ type: "Stack", children: [files] }] });
    expect(response.executions[1]?.invocation.arguments.map(arg => arg.name)).not.toContain("description");
    expect(response.executions[1]?.invocation.arguments.find(arg => arg.name === "children")?.value).toStrictEqual([files]);
    expect(response.steps?.at(-1)?.stream?.text).toContain("nodes[0].text");
    expect(response.steps?.at(-1)?.stream?.text).not.toContain("use null instead");
  });

  it("rejects invalid UI values before dispatch without evaluating accessors", { timeout: 30000 }, async () => {
    const root = await workspace();
    const execute = vi.fn(async (call: InvocationAst) => askResponse(call));
    const kernel = host(root, execute);
    const response = await kernel.runSource(`
      import { ui } from "dext";
      const cycle = { type: "Stack" };
      cycle.children = [cycle];
      for (const node of [
        { type: "Stack", children: [undefined] }, cycle,
        { type: "Text", text: () => "" }, { type: "Progress", value: Infinity },
        { type: "Text", get id() { throw new Error("getter ran"); } },
        Object.defineProperty({ type: "Text" }, "id", { value: undefined }),
        { type: "Text", [Symbol()]: undefined }
      ]) {
        try { await ui.render(node); } catch (error) { console.log(error.message); }
      }
    `);

    expect(execute).not.toHaveBeenCalled();
    const errors = response.steps?.map(step => step.stream?.text).join("");
    expect(errors).toContain("undefined at nodes[0].children[0]");
    expect(errors).toContain("circular reference at nodes[0].children[0]");
    expect(errors).toContain("function at nodes[0].text");
    expect(errors).toContain("Infinity at nodes[0].value");
    expect(errors?.match(/requires plain JSON at nodes\[0\]\.id/g)).toHaveLength(2);
    expect(errors).toContain("requires plain JSON at nodes[0].\n");
  });

  it("updates independent output views in place and records only the final snapshots", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const updates: number[] = [];
    const response = await kernel.runSource(`
      import { ui } from "dext";
      const a = await ui.render(ui.Text({id:"name", text:"Draft A"}));
      const b = await ui.render({nodes:[ui.Text({id:"name", text:"Draft B"})]});
      await Promise.all([
        a.updateContent(ui.Stack({gap:undefined, children:[ui.Text({id:"summary", text:"Draft C", tone:"info"})]})),
        b.updateComponent("name", {text:"Final B", tone:undefined})
      ]);
      await a.updateComponent("summary", {text:"Final A", tone:undefined});
      try { await a.updateContent(ui.Input({name:"bad",label:"Bad"})); } catch { console.log("invalid tree"); }
      try { await b.updateComponent("name", {text:123}); } catch { console.log("invalid patch"); }
      globalThis.oldDisplay = a;
    `, { execution: { onDisplay: (_step, index) => updates.push(index) } });
    expect(updates).toEqual([0, 1, 0, 1, 0]);
    expect(response.steps?.map(step => step.method)).toEqual(["ui.render", "ui.render", "stdout", "stdout"]);
    expect(response.executions.map(item => item.result)).toEqual([
      { kind: "view", nodes: [{ type: "Stack", children: [{ type: "Text", id: "summary", text: "Final A", tone: "info" }] }] },
      { kind: "view", nodes: [{ type: "Text", id: "name", text: "Final B" }] }
    ]);
    expect(JSON.stringify(response)).not.toContain("Draft");
    await expect(kernel.runSource('await globalThis.oldDisplay.updateContent({nodes:[]});')).rejects.toThrow("UI view is closed.");
  });

  it("persists only the final ui.open answer in Code history even without an output step", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const h = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, { execution, signal: execution.signal! })
    });
    const session = conversation("live-review");
    try {
      await h.seed([session]);
      const running = h.coordinator.execute(h.controller.active(), "code", [
        'import { ui } from "dext";',
        'let previewed = false;',
        'await (await ui.open(ui.Form({ title: "Review", children: [ui.Input({ name: "note", label: "Note" })] }), {',
        '  async onAction(event, view) {',
        '    if (previewed) return "submit";',
        '    previewed = true;',
        '    await view.setStatus(event.values.note);',
        '  }',
        '})).closed;'
      ].join("\n"));
      for (const note of ["private draft", "final note"]) {
        const state = await vi.waitFor(() => {
          const latest = h.messages.flatMap(message =>
            message.type === "agentEvent" && message.event.uiInteraction ? [message.event.uiInteraction] : []).at(-1);
          if (!latest || latest.busy || (note === "final note" && latest.feedback !== "private draft")) throw new Error("Waiting for the active form");
          return latest;
        }, { timeout: 8000 });
        expect(h.interactions.respondUi(session.id, state.turnId, state.requestId, {
          kind: "ui", type: "form", status: "submitted", action: "submit", answers: { note: { type: "input", value: note } }
        }, state.revision)).toBe(true);
      }
      await running;
      const record = (await h.history.session(session.id))!.turns[0]!;
      expect(record.error).toBeUndefined();
      expect(JSON.stringify(record)).not.toContain("private draft");
      const html = renderHistoryRecord(record, session.id);
      expect(html).toContain("Submitted");
      expect(html).toContain("final note");
      expect(html).not.toContain("<form");
    } finally {
      h.dispose();
    }
  });

  it.each(["available", "submit", "cancel", "stop"] as const)("runs and persists the inspection report for %s", { timeout: 30000 }, async (state) => {
    const root = await workspace();
    const path = "package.json";
    if (state === "available") {
      await writeFile(join(root, path), "{}");
    }
    const example = await readFile("docs/examples/ui-inspection-report.ts", "utf8");
    const apiDirectory = join(root, ".dext", "api");
    if (state === "submit") {
      await mkdir(apiDirectory, { recursive: true });
      await writeFile(join(apiDirectory, "inspection-report.ts"), example);
    }
    const input = state === "submit" ? [
      'import { ui } from "dext";',
      'import { inspectConfig } from "dext/api/inspection-report";',
      'console.log(JSON.stringify(await inspectConfig()));',
      'await ui.render({ nodes: [{ type: "Text", text: "检查结束" }] });',
      'throw new Error("Test retry");'
    ].join("\n") : example + "\nconsole.log(JSON.stringify((await inspectConfig()) ?? null));";
    const runtime = builtinRuntime(root);
    const calls: string[] = [];
    const kernel = host(root, (invocation, metadata) => {
      calls.push(invocation.method);
      return runtime.execute(invocation, [], metadata);
    });
    const h = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, {
        execution, signal: execution.signal!, apiRoots: [apiDirectory]
      })
    });
    try {
      const session = conversation(`inspection-${state}`);
      await h.seed([session]);
      const running = h.coordinator.execute(h.controller.active(), "code", input);
      if (state !== "available") {
        const request = await vi.waitFor(() => {
          const interaction = h.messages.find((message) =>
            message.type === "agentEvent" && message.event.uiInteraction?.status === "waiting");
          if (interaction?.type !== "agentEvent" || !interaction.event.uiInteraction) throw new Error("Waiting for the form");
          return interaction.event.uiInteraction;
        }, { timeout: 8000 });
        const { sessionId, turnId, requestId } = request;
        expect(calls).toEqual(["ui.render", "ui.form"]);
        expect(request.form).toMatchObject({ title: "确认修复计划", presentation: "inline", actions: [{ id: "confirm" }] });
        const submitted = {
          kind: "ui", type: "form", status: "submitted", action: "confirm",
          answers: { scope: { type: "select", selected: ["配置文件"] } }
        };
        const cancelled = { kind: "ui", type: "form", status: "cancelled", answers: {} };
        const respond = (reply: unknown) => h.interactions.respondUi(sessionId, turnId, requestId, reply);
        if (state === "submit") {
          expect(respond({ ...submitted, answers: { scope: { type: "select", selected: ["unexpected"] } } })).toBe(false);
          expect(respond(submitted)).toBe(true);
          expect(respond(submitted)).toBe(false);
        } else if (state === "cancel") {
          expect(respond(cancelled)).toBe(true);
          expect(respond(cancelled)).toBe(false);
        } else {
          expect(h.coordinator.abort(session.id)).toBe(true);
        }
      }
      await running;
      const record = (await h.history.session(session.id))!.turns[0]!;
      const steps = record.response!.steps!;
      const expectedSteps = {
        available: ["ui.render", "stdout"],
        submit: ["ui.render", "stdout", "ui.render"],
        cancel: ["ui.render", "ui.form", "stdout"],
        stop: ["ui.render"]
      }[state];
      expect(steps.map((step) => step.method)).toEqual(expectedSteps);
      expect(steps[0]?.response?.result).toMatchObject({ kind: "view", nodes: [{
        type: "Stack", children: [
          { type: "Section", title: "摘要" }, { type: "Section", title: "详情" }, { type: "Section", title: "说明" }
        ]
      }] });
      const html = renderHistoryRecord(record, session.id);
      if (state === "available") {
        expect(html).toContain('<p data-ui="empty">没有待修复的项目</p>');
        expect(steps.at(-1)?.stream?.text).toBe("null\n");
      } else {
        expect(html).toContain(`<pre><code>ENOENT: ${path}</code></pre>`);
      }
      expect(html).not.toContain("<form");
      if (state === "submit") {
        const output = JSON.stringify({ path, scope: "配置文件" });
        expect(html).toContain("Submitted (确认)");
        expect(steps[1]?.stream?.text).toContain(output + "\n");
        expect(record.error).toContain("Test retry");
        expect(calls).toEqual(["ui.render", "ui.form", "ui.render"]);
      } else if (state === "cancel") {
        expect(steps[1]?.response?.result).toMatchObject({ kind: "ui", type: "form", status: "cancelled", answers: {} });
        expect(steps[2]?.stream?.text).toContain('"status":"cancelled","answers":{}');
        expect(record.error).toBeUndefined();
      } else if (state === "stop") {
        expect(record.error).toBe("Execution was cancelled.");
      }
    } finally {
      h.dispose();
    }
  });

  it("round-trips a 32-level UI tree and reports the UI limit at 33 levels", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const result = await kernel.runSource([
      'import { ui, type UiNode } from "dext";',
      'let node: UiNode = { type: "Text", text: "leaf" };',
      'const wrap = (child: UiNode): UiNode => child.type === "TraceLine"',
      '  ? { type: "Trace", children: [child] } : { type: "TraceLine", children: [child] };',
      'for (let i = 1; i < 32; i++) node = wrap(node);',
      'await ui.render({ nodes: [node] });',
      'try { await ui.render({ nodes: [wrap(node)] }); }',
      'catch (error) { console.log(error.message); }'
    ].join("\n"));
    expect(result.steps?.map((step) => step.state)).toEqual(["success", "failed", "success"]);
    expect(result.steps?.[1]?.error).toContain("UI tree exceeds 32 levels.");
    expect(result.steps?.[2]?.stream?.text).toContain("UI tree exceeds 32 levels.");
    const view = result.executions[0]?.result;
    expect(view?.kind === "view" && JSON.stringify(view.nodes).match(/"type":/g)).toHaveLength(32);
  });

  it("returns a password to the caller but redacts it in the kernel step and execution history", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const response = await kernel.runSource(`
      import { ui } from "dext";
      const result = await ui.show(ui.Dialog({title:"Publish", children:[ui.Card({title:"Credentials",children:[
        ui.PasswordInput({name:"token",label:"Token"}), ui.NumberInput({name:"limit",label:"Limit"})
      ]})]}));
      if (result.status === "submitted") {
        await ui.render(ui.KeyValue({label:"Length",value:result.values.token.length}));
      }`, { execution: { ui: {
      form: async () => ({ kind: "ui", type: "form", status: "submitted", action: "submit", answers: {
        token: { type: "input", value: "private-token" }, limit: { type: "input", value: "0" }
      } })
    } } });
    expect(response.executions[0]?.result).toMatchObject({ values: { limit: 0 } });
    expect(response.executions[1]?.result).toMatchObject({ nodes: [{ type: "KeyValue", value: 13 }] });
    expect(JSON.stringify(response)).not.toContain("private-token");
  });

  it("returns typed menu, switch and slider results to a workflow nested in tabs", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const source = await readFile("docs/examples/ui-flex-dialog.ts", "utf8");
    const response = await kernel.runSource(source, { execution: { ui: {
      form: async form => {
        expect(form.fields.map(field => field.id)).toEqual(["target", "optimize", "quality"]);
        return { kind: "ui", type: "form", status: "submitted", action: "submit", answers: {
          target: { type: "select", selected: ["Web"] }, optimize: { type: "input", value: "false" },
          quality: { type: "input", value: "0" }
        } };
      }
    } } });
    expect(response.executions[0]?.result).toMatchObject({ values: { target: "Web", optimize: false, quality: 0 } });
    expect(response.executions[1]?.result).toMatchObject({ nodes: [{ text: "Web · 关闭优化 · 0%" }] });
  });

  it("renders two full canvases without charging their shapes against the component limit", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const result = await kernel.runSource([
      'import { ui } from "dext";',
      'const shapes = Array.from({ length: 512 }, (_, x) => ({ type: "circle", color: "#1084ff", x, y: 4, radius: 2 }));',
      'const plot = ui.Canvas({ label: "Sample", width: 512, height: 8, shapes });',
      'await ui.render(ui.Stack({ children: [plot, plot] }));'
    ].join("\n"));
    const view = result.executions[0]?.result;
    expect(view).toMatchObject({ kind: "view", nodes: [{ type: "Stack", children: [
      { type: "Canvas" }, { type: "Canvas" }
    ] }] });
    const stack = view?.kind === "view" && view.nodes[0];
    if (!stack || stack.type !== "Stack") throw new Error("Missing stack");
    expect(stack.children.map(child => child.type === "Canvas" && child.shapes.length)).toEqual([512, 512]);
  });

  it("bounds ui.render node counts and JSON bytes before dispatch", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const calls: string[] = [];
    const kernel = host(root, (invocation, metadata) => {
      calls.push(invocation.method);
      return runtime.execute(invocation, [], metadata);
    });
    const result = await kernel.runSource([
      'import { ui } from "dext";',
      'const leaf = { id: undefined, type: "Text", tone: undefined, text: "" };',
      `const maxNodes = ${UI_VIEW_MAX_NODES};`,
      `const maxBytes = ${UI_VIEW_MAX_BYTES};`,
      'const textLimit = maxBytes - Buffer.byteLength(JSON.stringify([leaf]));',
      'await ui.render({ nodes: Array(maxNodes).fill(leaf) });',
      'await ui.render({ nodes: [{ ...leaf, text: "x".repeat(textLimit) }] });',
      'for (const nodes of [',
      '  [{ type: "TraceLine", children: Array(maxNodes).fill(leaf) }],',
      '  [{ ...leaf, text: "x".repeat(textLimit + 1) }],',
      '  [{ ...leaf, text: "中".repeat(Math.floor(textLimit / 3) + 1) }],',
      '  [{ ...leaf, text: "\\n".repeat(Math.floor(textLimit / 2) + 1) }],',
      '  [{ ...leaf, text: "x".repeat(maxBytes) }, new Date()]',
      ']) {',
      '  try { await ui.render({ nodes }); } catch (error) { console.log(error.message); }',
      '}'
    ].join("\n"));
    expect(calls).toEqual(["ui.render", "ui.render"]);
    const diagnostics = result.steps?.flatMap((step) => step.stream ? [step.stream.text] : []).join("");
    expect(diagnostics?.match(new RegExp(`UI tree exceeds ${UI_VIEW_MAX_NODES} nodes`, "g"))).toHaveLength(1);
    expect(diagnostics?.match(new RegExp(`UI tree exceeds ${UI_VIEW_MAX_BYTES} UTF-8 bytes`, "g"))).toHaveLength(4);
  });

  it("persists displays in script order when the kernel reports a later failure", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    const kernel = host(root, (invocation, metadata) => runtime.execute(invocation, [], metadata));
    const h = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, { execution })
    });
    try {
      const session = conversation("display-failure");
      await h.seed([session]);
      await h.coordinator.execute(h.controller.active(), "code", [
        'import { ui } from "dext";',
        'await ui.render({ nodes: [{ type: "Text", text: "First display" }] });',
        'console.log("Between displays (stdout)");',
        'console.error("Between displays (stderr)");',
        'await ui.render({ nodes: [{ type: "Text", text: "Second display" }] });',
        'throw new Error("Script stopped <here>");'
      ].join("\n"));
      const record = (await h.history.session(session.id))!.turns[0]!;
      expect(record.error).toContain("Script stopped <here>");
      expect(record.response?.steps?.map((step) => step.method)).toEqual(["ui.render", "stdout", "stderr", "ui.render"]);
      expect(h.messages).toContainEqual(expect.objectContaining({
        type: "executionFailed", sessionId: session.id, response: record.response
      }));
      const html = renderHistoryRecord(record, session.id);
      expect(html).toMatch(/data-script-view[^]*First display[^]*Between displays \(stdout\)[^]*Between displays \(stderr\)[^]*data-script-view[^]*Second display[^]*<pre role="alert" class="error-output">[^]*Script stopped &lt;here&gt;/);
    } finally {
      h.dispose();
    }
  });

  it("keeps recorded output when a stopped Code turn is reopened", { timeout: 30000 }, async () => {
    const root = await workspace();
    const runtime = builtinRuntime(root);
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const kernel = host(root, (invocation, metadata) => {
      if (invocation.method === "ask") {
        const signal = metadata.signal!;
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new ExecutionCancelledError()), { once: true });
          started();
        });
      }
      return runtime.execute(invocation, [], metadata);
    });
    const h = createConversationHarness({
      executeInput: (source, execution) => kernel.runSource(source, { execution, signal: execution.signal! })
    });
    const reopened = createConversationHarness();
    try {
      const session = conversation("display-cancelled");
      await h.seed([session]);
      const running = h.coordinator.execute(h.controller.active(), "code", [
        'import { ask, ui } from "dext";',
        'const report = await ui.render(ui.List({ id: "report", rowKey: "id", searchable: true, dataSource: [],',
        '  itemTemplate: ui.Text({ text: ui.field("title") }) }));',
        'await report.updateComponent("report", { dataSource: [{ id: 1, title: "Display before Stop" }] });',
        'await ask({ input: "Wait for Stop" });'
      ].join("\n"));
      await Promise.race([waiting, running.then(() => { throw new Error("The turn finished before Stop."); })]);
      const live = h.coordinator.active(session.id)!;
      expect(h.messages.filter(message => message.type === "display")).toMatchObject([
        { index: 0, step: { response: { result: { nodes: [{ dataSource: [] }] } } } },
        { type: "display", sessionId: session.id, turnId: live.turnId, index: 0, componentId: "report", step: live.displays?.[0] }
      ]);
      expect(live.displays).toMatchObject([
        { method: "ui.render", response: { result: { nodes: [{ itemTemplate: { text: { $field: "title" } } }] } } }
      ]);
      expect(h.coordinator.abort(session.id)).toBe(true);
      await running;
      const saved = (await h.history.session(session.id))!;
      const record = saved.turns[0]!;
      expect(record.error).toBe("Execution was cancelled.");
      expect(record.response?.steps?.map((step) => step.method)).toEqual(["ui.render"]);
      expect(h.messages).toContainEqual(expect.objectContaining({
        type: "executionFailed", sessionId: session.id, message: record.error, response: record.response
      }));
      await reopened.seed([saved]);
      const restored = reopened.controller.active().turns[0]!;
      expect(renderHistoryRecord(restored, session.id)).toMatch(/data-script-view[^]*Display before Stop[^]*<pre role="alert" class="error-output">[^]*Execution was cancelled\./);
    } finally {
      reopened.dispose();
      h.dispose();
    }
  });

  it("resolves dext/api/<id> against .dext/api and any configured root", { timeout: 30000 }, async () => {
    const root = await workspace();
    const shared = join(root, "shared-api");
    await mkdir(shared, { recursive: true });
    await writeFile(join(shared, "greeter.ts"), [
      "export async function greeter(name: string): Promise<string> {",
      "  return `hello ${name}`;",
      "}",
      ""
    ].join("\n"), "utf8");
    await mkdir(join(root, ".dext", "api"), { recursive: true });
    await writeFile(join(root, ".dext", "api", "project.ts"), [
      "export async function project(): Promise<string> { return \"project\"; }",
      ""
    ].join("\n"), "utf8");
    const file = await fixture(root, "consumer.ts", [
      "import { project } from \"dext/api/project\";",
      "import { greeter } from \"dext/api/greeter\";",
      "console.log(await project());",
      "console.log(await greeter(\"dext\"));",
      ""
    ].join("\n"));
    const kernel = host(root, async (invocation) => askResponse(invocation));
    const response = await kernel.run(file, { apiRoots: [join(root, ".dext", "api"), shared] });
    // Both writes land in the same tick, so they merge into one stdout step.
    expect(response.steps?.map((step) => step.stream?.text)).toEqual(["project\nhello dext\n"]);
  });

  it("re-evaluates the file on a second run of the same kernel", { timeout: 30000 }, async () => {
    const root = await workspace();
    const file = await fixture(root, "side-effect.ts", "console.log(\"top\");\nexport function entry() { return 1; }\n");
    const kernel = host(root, async (invocation) => askResponse(invocation));
    const first = await kernel.run(file);
    const second = await kernel.run(file);
    expect(first.steps?.map((step) => step.stream?.text)).toEqual(["top\n"]);
    expect(second.steps?.map((step) => step.stream?.text)).toEqual(["top\n"]);
  });

  it("queues requests above the dispatch limit", { timeout: 30000 }, async () => {
    const root = await workspace();
    const file = await fixture(root, "parallel.ts", [
      "import { ask } from \"dext\";",
      "const answers = await Promise.all([1, 2, 3, 4, 5, 6].map((value) => ask({ input: String(value) })));",
      "console.log(answers.map((answer) => answer.text).join(\",\"));",
      ""
    ].join("\n"));
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const overlap = new Promise<void>((resolve) => { release = resolve; });
    const kernel = host(root, async (invocation) => {
      active += 1;
      peak = Math.max(peak, active);
      if (active === 2) release();
      await overlap;
      active -= 1;
      return askResponse(invocation);
    }, 2);
    const response = await kernel.run(file);
    expect(peak).toBe(2);
    expect(response.steps?.filter((step) => step.method === "ask")).toHaveLength(6);
    expect(response.steps?.at(-1)?.stream?.text).toBe("1,2,3,4,5,6\n");
  });

  it("writes the run buffer where the extension keeps it, and prunes old ones", { timeout: 30000 }, async () => {
    // The composer's buffer is not project content: the extension points this at its
    // own storage so running Code never adds a file to the repository.
    const root = await workspace();
    const runs = join(root, "storage-runs");
    const kernel = new DextKernelHost({
      workspaceRoot: root,
      nodeExecPath: process.execPath,
      runnerDirectory,
      runsDirectory: runs,
      execute: async (invocation) => askResponse(invocation)
    });
    hosts.push(kernel);
    await mkdir(runs, { recursive: true });
    // Twenty-five stale buffers, plus the two this test writes.
    for (let index = 0; index < 25; index += 1) {
      await writeFile(join(runs, `run-${1700000000000 + index}-1.ts`), "export function entry() { return 1; }\n", "utf8");
    }
    await kernel.runSource("console.log(\"first\");");
    await kernel.runSource("console.log(\"second\");");
    const { readdir } = await import("node:fs/promises");
    const names = (await readdir(runs)).sort();
    expect(names).toHaveLength(20);
    // The newest survive; the oldest are gone.
    expect(names).toContain("run-1700000000024-1.ts");
    expect(names).not.toContain("run-1700000000000-1.ts");
    // The buffers of the two runs this test made are still there — pruning must never
    // delete the file the kernel is about to import.
    expect(names.some((name) => !name.startsWith("run-1700000000"))).toBe(true);
    // Nothing was written under the workspace.
    await expect(readdir(join(root, ".dext", "runs"))).rejects.toThrow();
  });

  it("reports busy during startup and execution, then cancels and restarts the kernel", { timeout: 30000 }, async () => {
    const root = await workspace();
    const stalled = await fixture(root, "stalled.ts", 'import { ask } from "dext";\nawait ask({ input: "started" });\nawait new Promise(() => {});\n');
    let started!: () => void;
    const called = new Promise<void>((resolve) => { started = resolve; });
    const kernel = host(root, async (invocation) => { started(); return askResponse(invocation); });
    expect(kernel.busy()).toBe(false);
    const ready = kernel.start();
    expect(kernel.busy()).toBe(true);
    const controller = new AbortController();
    const running = kernel.run(stalled, { signal: controller.signal });
    const cancelled = expect(running).rejects.toBeInstanceOf(ExecutionCancelledError);
    await Promise.all([ready, called]);
    expect(kernel.busy()).toBe(true);
    controller.abort();
    await cancelled;
    expect(kernel.busy()).toBe(false);
    expect(kernel.capabilities).toBeUndefined();
    const response = await kernel.run(languageFixture);
    expect(response.steps?.map((step) => step.method)).toEqual(["ask", "stdout", "stderr"]);
    expect(kernel.busy()).toBe(false);
  });

  it("names the import a run forgot", { timeout: 30000 }, async () => {
    // `git.commit()` was the old `.dx` spelling, and `ask(...)` always needed an
    // import: the bare V8 failure does not say which one.
    const root = await workspace();
    const api = join(root, "api", "git");
    await mkdir(api, { recursive: true });
    await writeFile(join(api, "commit.ts"), "export async function commit() { return 1; }\n", "utf8");
    const kernel = host(root, async (invocation) => askResponse(invocation));
    const apiRoots = [join(root, "api")];
    await expect(kernel.runSource("git.commit();", { apiRoots }))
      .rejects.toThrow(/git is not defined[\s\S]*import \{ commit \} from "dext\/api\/git\/commit";/);
    await expect(kernel.runSource('await ask({ input: "x" });', { apiRoots }))
      .rejects.toThrow(/ask is not defined[\s\S]*import \{ ask \} from "dext"/);
  });

  it("waits for a call the run did not await", { timeout: 30000 }, async () => {
    // `commit()` without `await` used to end the run while the agent it started was
    // still working: the turn closed, the panel stopped updating, and the answer — or
    // the failure — landed where nothing was listening any more.
    const root = await workspace();
    let release = (): void => {};
    let started: (() => void) | undefined;
    const called = new Promise<void>((resolve) => { started = resolve; });
    const kernel = host(root, async (invocation) => {
      started?.();
      await new Promise<void>((resolve) => { release = resolve; });
      return askResponse(invocation);
    });
    const running = kernel.runSource('import { ask } from "dext";\nask({ input: "floating" });\n');
    await called;
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The run is still open: the call it started has not answered yet.
    expect(kernel.busy()).toBe(true);
    release();
    const response = await running;
    expect(response.steps?.map((step) => step.method)).toContain("ask");
    // The call was not awaited, so its result is not the run's result — and the run says
    // nothing about it: an un-awaited call is ordinary TypeScript, and the editor's types
    // are what show the promise. Nothing is appended to the program's own output either.
    expect(response.steps?.some((step) => step.state === "success")).toBe(true);
    expect(response.steps?.some((step) => Object.hasOwn(step, "notice"))).toBe(false);
    expect(response.steps?.some((step) => step.stream && /not awaited/.test(step.stream.text))).toBe(false);
  });

  it("fails a run whose un-awaited call failed", { timeout: 30000 }, async () => {
    const root = await workspace();
    let release = (): void => {};
    let started: (() => void) | undefined;
    const called = new Promise<void>((resolve) => { started = resolve; });
    const kernel = host(root, async () => {
      started?.();
      await new Promise<void>((resolve) => { release = resolve; });
      throw new Error("the agent the call started failed");
    });
    const running = kernel.runSource('import { ask } from "dext";\nask({ input: "floating" });\n');
    const failed = expect(running).rejects.toThrow(/the agent the call started failed/);
    await called;
    release();
    await failed;
  });

  it("runs two Code conversations in parallel on separate kernels", { timeout: 30000 }, async () => {
    // A kernel's run state (generation, replay, `settleCalls`) is process-wide, so
    // concurrent Code conversations get a process each instead of queueing.
    const root = await workspace();
    const file = (name: string): Promise<string> => fixture(root, `${name}.ts`, [
      'import { ask } from "dext";',
      `const answer = await ask({ input: "${name}" });`,
      "console.log(answer.text);"
    ].join("\n"));
    let release = (): void => {};
    let started = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const first = host(root, async (invocation) => {
      if (invocation.arguments.some((argument) => argument.value === "slow")) {
        started();
        await gate;
      }
      return askResponse(invocation);
    });
    const second = host(root, async (invocation) => askResponse(invocation));
    const slow = first.run(await file("slow"));
    await entered;
    const fast = await second.run(await file("fast"));
    // The fast run finished while the slow one was still in flight.
    expect(first.busy()).toBe(true);
    expect(fast.steps?.at(-1)?.stream?.text).toBe("fast\n");
    release();
    const slowDone = await slow;
    expect(slowDone.steps?.at(-1)?.stream?.text).toBe("slow\n");
  });
});
