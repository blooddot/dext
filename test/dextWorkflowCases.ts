import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEXT_METHODS } from "../src/shared/lib/dextApi.js";
import { UiInteractionBroker } from "../src/features/conversations/host/uiInteractionBroker.js";
import type { UiInteractionState } from "../src/shared/ui/contracts/uiForm.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DextRunError, ExecutionCancelledError } from "../src/shared/protocol/executionErrors.js";
import type { InvocationAst, RuntimeResponse, UiInteraction } from "../src/shared/contracts/types.js";
import { DextKernelHost, type DextKernelHostOptions } from "../src/runner/dextHost.js";
import { uiViewResultSchema } from "../src/shared/ui/contracts/uiView.js";

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function response(invocation: InvocationAst): RuntimeResponse {
  const input = invocation.arguments.find((arg) => arg.name === "input")?.value;
  return {
    invocation,
    method: { id: invocation.method, title: invocation.method, kind: "command", source: "builtin" },
    result: invocation.method === "ui.form"
      ? { kind: "ui", type: "form", status: "submitted", answers: {} }
      : { kind: "ask", text: typeof input === "string" ? input : "" },
    durationMs: 0
  };
}

function liveSession() {
  const broker = new UiInteractionBroker();
  const states: UiInteractionState[] = [];
  const ui: UiInteraction = {
    form: async () => { throw new Error("Expected a live request."); },
    open: (form, handlers, signal) => broker.open("session", "turn", form, handlers, signal, state => states.push(state))
  };
  function send(value: object) {
    const state = states.at(-1)!;
    return broker.respond("session", "turn", state.requestId, { kind: "ui", type: "form", ...value }, state.revision);
  }
  function respond(action: string, task?: string) {
    const value = action === "cancel" ? { status: "cancelled", answers: {} }
      : { status: "submitted", action, answers: task ? { task: { type: "input", value: task } } : {} };
    return send(value);
  }
  async function waitForState(expected: Partial<UiInteractionState>) {
    await vi.waitFor(() => expect(states.at(-1)).toMatchObject(expected), { timeout: 10000 });
    return states.at(-1)!;
  }
  return { execution: { ui }, states, respond, send, waitForState };
}

/** Same behavioral contract for src and dist: catches separate runtime registries. */
export function workflowCases(runnerDirectory: string): void {
  describe("imported workflow lifetime", () => {
    const roots: string[] = [];
    const hosts: DextKernelHost[] = [];
    afterEach(async () => {
      for (const host of hosts.splice(0)) host.dispose();
      for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    });
    async function setup(source: string, execute: (invocation: InvocationAst) => Promise<RuntimeResponse> = async (call) => response(call), maxConcurrency = 4, resolveRefs?: DextKernelHostOptions["resolveRefs"]) {
      const root = await mkdtemp(join(tmpdir(), "dext-workflow-"));
      roots.push(root);
      const api = join(root, ".dext", "api");
      await mkdir(api, { recursive: true });
      await writeFile(join(api, "fix.ts"), source);
      const kernel = new DextKernelHost({ workspaceRoot: root, runnerDirectory, execute, maxConcurrency, ...(resolveRefs ? { resolveRefs } : {}) });
      hosts.push(kernel);
      return { root, api, kernel };
    }

    it("runs typed imported references through the kernel without recording their contents", { timeout: 30000 }, async () => {
      const resolveRefs = vi.fn(async () => [{ kind: "codeRef" as const, content: "private", contentHash: "h", uri: "src/A.ts", documentVersion: 1 }]);
      const { kernel } = await setup([
        'import { ref, type Ref } from "dext";',
        'export async function fix(input: string | Ref) {',
        '  const [item] = await ref.resolve(input);',
        '  if (item?.kind !== "codeRef" || item.content !== "private") throw new Error("Incorrect read");',
        '}'
      ].join("\n"), undefined, 4, resolveRefs);
      const run = await kernel.runSource([
        'import { ref } from "dext";',
        'import { fix as run } from "dext/api/fix";',
        'ref.parse("@unrelated.ts");',
        'await ref.resolve("https://example.com/@src/A.ts");',
        'await run(ref.file("src/A.ts"));'
      ].join("\n"));
      expect(resolveRefs.mock.calls).toEqual([[[{ kind: "file", path: "src/A.ts" }]]]);
      expect(run.steps).toEqual([]);
    });

    it("binds grouped and top-level catalog methods to their kernel RPC names", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const names = DEXT_METHODS.map(method => method.id);
      const calls = names.map(name => name === "api.create" ? 'await dext.api.create("rule", "global", "api.create");' : name.includes(".")
        ? "await dext." + name + (["api.flow", "api.format", "api.references", "api.edit", "api.delete"].includes(name) ? '({path:"demo.ts"});' : "();")
        : "await dext." + name + "({ input: " + JSON.stringify(name) + " });");

      const result = await kernel.runSource(["import * as dext from 'dext';", 'if ("refactorApi" in dext) throw new Error("Unexpected top-level refactorApi");', ...calls].join("\n"));

      expect(result.executions.map(entry => entry.invocation.method)).toEqual(names);
      expect(result.executions.map(entry => entry.result)).toEqual(names.map(text => ({ kind: "ask", text: text.includes(".") && text !== "api.create" ? "" : text })));
    });

    it("returns Markdown to Code and records only the export receipt", { timeout: 30000 }, async () => {
      const { kernel } = await setup("", async call => ({
        ...response(call), result: { kind: "historyExport", sessionId: "demo", status: "completed", markdown: "PRIVATE_TRANSCRIPT" }
      }));
      const run = await kernel.runSource('import {history} from "dext"; if ((await history.export({sessionId:"demo"})).markdown.length !== 18) throw Error("Missing body");');
      expect(run.executions[0]?.result).toMatchObject({ kind: "historyExport", markdown: "" });
      expect(JSON.stringify(run)).not.toContain("PRIVATE_TRANSCRIPT");
    });

    it("keeps preview edits live and submits only the last values from ui.open", { timeout: 30000 }, async () => {
      const { kernel } = await setup("", async call => ({
        ...response(call), result: uiViewResultSchema.parse({ kind: "view", nodes: call.arguments[0]?.value })
      }));
      const { execution, states, respond, waitForState } = liveSession();
      const source = await readFile("docs/examples/ui-live-review.ts", "utf8");
      const run = kernel.runSource(source, { execution });
      await waitForState({ status: "waiting" });
      expect(respond("save", "短")).toBe(true);
      const invalid = await waitForState({ busy: false, fieldErrors: { revision: 2, messages: { task: "任务名称至少需要两个字符。" } } });
      expect(invalid.answers).toBeUndefined();
      expect(respond("preview", "草稿")).toBe(true);
      const preview = await waitForState({ busy: false, feedback: "上次预览的任务为「草稿」" });
      expect(preview.fieldErrors).toBeUndefined();
      expect(preview.form.actions[0]?.label).toBe("刷新预览");
      expect(respond("save", "最终版本")).toBe(true);
      const result = await run;
      expect(states.at(-1)).toMatchObject({ status: "submitted", action: "save" });
      expect(result.executions.map(item => item.invocation.method)).toEqual(["ui.render"]);
      expect(JSON.stringify(result.executions)).toContain("最终版本");
      expect(JSON.stringify(result.executions)).not.toContain("草稿");
    });

    it("links fields from a partial draft, resets the initial options and omits hidden answers", { timeout: 30000 }, async () => {
      const { kernel } = await setup("", async call => ({
        ...response(call), result: uiViewResultSchema.parse({ kind: "view", nodes: call.arguments[0]?.value })
      }));
      const { execution, states, send, waitForState } = liveSession();
      const source = await readFile("docs/examples/ui-linked-fields.ts", "utf8");
      const run = kernel.runSource(source, { execution });
      await waitForState({ watchChanges: true });
      const mode = { type: "radio", selected: ["远程"] };
      expect(send({ status: "changed", name: "mode", answers: { mode } })).toBe(true);
      const remote = await waitForState({ busy: false });
      expect(remote.fieldUpdates?.branch?.value?.answer).toEqual({ type: "input", value: "main" });
      expect(remote.form.fields[1]).toMatchObject({ options: [{ value: "测试环境" }, { value: "预发布环境" }] });
      expect(remote.form.fields[2]?.hidden).toBe(false);
      expect(remote.form.fields[3]?.disabled).toBe(true);
      const answers = { mode, target: { type: "select", selected: ["测试环境"] } };
      expect(send({ status: "submitted", action: "run", answers })).toBe(false);
      expect(send({ status: "submitted", action: "reset", answers: { ...answers, branch: { type: "input", value: "temp" } } })).toBe(true);
      const reset = await waitForState({ busy: false, feedback: "" });
      expect(reset.form).toEqual(states[0]?.form);
      expect(send({ status: "submitted", action: "run", answers: {
        mode: { type: "radio", selected: ["本地"] }, target: { type: "select", selected: ["当前项目"] },
        branch: { type: "input", value: "forged" }
      } })).toBe(true);
      const completed = await run;
      expect(completed.executions[0]?.result).toMatchObject({ nodes: [{ text: "当前项目" }] });
      expect(states.at(-1)?.fieldUpdates).toBeUndefined();
      expect(states.at(-1)?.answers).not.toHaveProperty("branch");
    });

    it("omits undefined live properties and preserves explicit field clears", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const { execution, states } = liveSession();
      await kernel.runSource(`
        import { ui } from "dext";
        const view = await ui.open(ui.Dialog({ title: "Review", footer: undefined, children: [
          ui.Progress({ id: "bar", label: "Build", value: 0, max: undefined }),
          ui.Input({ name: "note", label: "Note", defaultValue: "draft" })
        ] }));
        await view.updateComponent("bar", { label: "Ready", value: undefined });
        await view.update("submit", { label: undefined, loading: true });
        await view.updateField("note", { value: "edited", hidden: undefined });
        await view.updateFields({ note: { value: undefined, required: false } });
        await view.setValues({ note: null, unused: undefined });
        await view.setErrors({ note: "Check", unused: undefined });
        await view.close();
        await view.closed;
      `, { execution });

      expect(states.at(-3)).toMatchObject({
        form: { layout: [expect.objectContaining({ label: "Ready", value: 0 }), { type: "Field", name: "note" }],
          actions: [expect.objectContaining({ loading: true })] },
        fieldUpdates: { note: { value: { answer: { type: "input", value: "" } } } }
      });
      expect(states.at(-4)?.fieldUpdates?.note?.value?.answer).toEqual({ type: "input", value: "edited" });
      expect(states.at(-2)?.fieldErrors?.messages).toStrictEqual({ note: "Check" });
    });

    it("routes component events through the kernel and closes once after submission", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const { execution, states, send, waitForState } = liveSession();
      const run = kernel.runSource(`
        import { ui } from "dext";
        const events = [];
        const view = await ui.open(ui.Dialog({ title: "Build", children: [
          ui.Button({id:"start", action:"run", label:"Run"}),
          ui.Progress({id:"bar", label:"Build", value:0}),
          ui.Input({id:"entry", name:"note", label:"Note"})
        ]}), {
          async onOpen(view) { events.push("open"); await view.updateComponent("bar", {value:10}); },
          async onEvent(event, view) {
            events.push(event.id);
            if (event.id === "start") {
              try { await view.updateComponent("bar", {value:101}); } catch { events.push("invalid"); }
              await view.updateComponent("bar", {value:90});
            }
            if (event.id === "entry") await view.setStatus(event.value);
          },
          onClose(result) { events.push(result.status); }
        });
        await view.closed;
        console.log(events.join(","));
      `, { execution });
      const opened = await waitForState({ busy: false, watchEvents: true });
      expect(opened.form.layout?.[1]).toMatchObject({ value: 10 });
      expect(send({ status: "event", id: "bar" })).toBe(false);
      const recovered = states.at(-1)!;
      expect(recovered).toMatchObject({ revision: opened.revision! + 1, busy: false, form: opened.form });
      expect(send({ status: "event", id: "start" })).toBe(true);
      const updated = await waitForState({ busy: false, layoutRevision: recovered.revision! + 2 });
      expect(updated.form.layout?.[1]).toMatchObject({ value: 90 });
      const answers = { note: { type: "input", value: "draft" } };
      expect(send({ status: "changed", name: "note", answers })).toBe(true);
      await waitForState({ busy: false, feedback: "draft" });
      expect(send({ status: "submitted", action: "submit", answers })).toBe(true);
      expect((await run).steps?.at(-1)?.stream?.text).toBe("open,start,invalid,entry,submit,submitted\n");
      expect(states.at(-1)?.watchEvents).toBeUndefined();
    });

    it("reads the current draft and validates inside a menu callback without blocking IPC", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const { execution, states, send, waitForState } = liveSession();
      const run = kernel.runSource(`
        import { ui } from "dext";
        const view = await ui.open(ui.Dialog({ title: "Review", children: [
          ui.Menu({id:"tools", label:"Tools", items:[{action:"inspect", label:"Inspect"}]}),
          ui.Input({name:"note", label:"Note", rules:[{minLength:3,message:"Short"}]}),
          ui.PasswordInput({name:"password", label:"Secret"})
        ]}), {
          async onEvent(event, view) {
            if (event.type !== "action") return;
            const draft = await view.getValues();
            const valid = await view.validateField("note");
            if (!valid) await view.focus("note");
            await view.resetFields(["note"]);
            await view.setStatus([event.action, draft.note, valid, Object.keys(draft)].join(":"));
          }
        });
        await view.closed;
      `, { execution });
      await waitForState({ watchEvents: true });
      expect(send({ status: "event", event: "action", id: "tools", value: "inspect" })).toBe(true);
      await waitForState({ busy: true, query: { op: "values", id: 2 } });
      expect(send({ status: "query", id: 2, answers: { note: { type: "input", value: "ab" } } })).toBe(true);
      await waitForState({ query: { op: "validate", name: "note", id: 3 } });
      expect(send({ status: "query", id: 3, valid: false })).toBe(true);
      await waitForState({ query: { op: "focus", name: "note", id: 4 } });
      expect(send({ status: "query", id: 4, valid: true })).toBe(true);
      const ready = await waitForState({ busy: false, feedback: "inspect:ab:false:note" });
      expect(ready.fieldUpdates?.note?.reset).toBe(true);
      expect(send({ status: "cancelled", answers: {} })).toBe(true);
      await run;
      expect(states.at(-1)).not.toHaveProperty("query");
    });

    const openDialog = 'import { ui, ask } from "dext"; const dialog = ui.Dialog({ title: "Review", children: [] });';

    it("runs nested APIs in callbacks with one dispatch slot and handles cancellation during an action", { timeout: 30000 }, async () => {
      const { kernel } = await setup("", async call => response(call), 1);
      const { execution, respond, waitForState } = liveSession();
      const run = kernel.runSource([openDialog,
        'const view = await ui.open(dialog, {',
        '  async onAction(event, controls) {',
        '    const result = await ask({ input: "preview" });',
        '    await controls.setStatus(result.text);',
        '    await new Promise(() => {});',
        '  },',
        '  async onCancel() { await ask({ input: "cancel" }); }',
        '});',
        'console.log((await view.closed).status);'
      ].join("\n"), { execution });
      await waitForState({ status: "waiting" });
      expect(respond("submit")).toBe(true);
      await waitForState({ busy: true, feedback: "preview" });
      expect(respond("cancel")).toBe(true);
      const result = await run;
      expect(result.executions.map(item => item.result)).toEqual([{ kind: "ask", text: "preview" }, { kind: "ask", text: "cancel" }]);
      expect(result.steps?.at(-1)?.stream?.text).toBe("cancelled\n");
    });

    it("rejects failed callbacks, releases abandoned views and accepts another run", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const { execution, states, waitForState, respond } = liveSession();
      const failed = kernel.runSource(openDialog + 'await (await ui.open(dialog, { onAction() { throw new Error("preview failed"); } })).closed;', { execution });
      await waitForState({ status: "waiting" });
      expect(respond("submit")).toBe(true);
      await expect(failed).rejects.toThrow("preview failed");
      await kernel.runSource(openDialog + "await ui.open(dialog);", { execution });
      expect(states.map(state => state.status)).toEqual(["waiting", "waiting", "closed", "waiting", "closed"]);
      const next = kernel.runSource(openDialog + "console.log((await (await ui.open(dialog)).closed).status);", { execution });
      await waitForState({ status: "waiting" });
      expect(respond("submit")).toBe(true);
      expect((await next).steps?.at(-1)?.stream?.text).toBe("submitted\n");
    });

    it("rejects invalid updates without terminating the view and closes explicitly without cancellation", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const { execution, states } = liveSession();
      await expect(kernel.runSource(openDialog + "await ui.open(dialog);")).rejects.toThrow("requires an interactive Dext host");
      const result = await kernel.runSource([openDialog,
        'const view = await ui.open(dialog, { onCancel() { throw new Error("not cancelled"); } });',
        'try { await view.update("missing", { label: "X" }); } catch (error) { console.log(error.message); }',
        'await view.setStatus("ready");',
        'await view.close(); await view.close();',
        'console.log(await view.closed);',
        'try { await view.setStatus("late"); } catch (error) { console.log(error.message); }'
      ].join("\n"), { execution });
      expect(states.map(state => state.feedback)).toEqual([undefined, "ready", undefined]);
      expect(states.at(-1)?.status).toBe("closed");
      expect(result.steps?.map(step => step.stream?.text).join("")).toBe("Unknown form action: missing\nundefined\nUI view is closed.\n");
    });

    it("removes the live request when the run is stopped", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const { execution, waitForState, respond, states } = liveSession();
      const controller = new AbortController();
      const run = kernel.runSource(openDialog + "await (await ui.open(dialog)).closed;", { execution, signal: controller.signal });
      await waitForState({ status: "waiting" });
      controller.abort();
      await expect(run).rejects.toBeInstanceOf(ExecutionCancelledError);
      expect(states.at(-1)?.status).toBe("closed");
      expect(respond("submit")).toBe(false);
    });

    it("records two read-only display calls in stream order and keeps them when the run fails", { timeout: 30000 }, async () => {
      const calls: string[] = [];
      const { kernel } = await setup("", async (call) => {
        calls.push(call.method);
        if (call.method === "ui.render") return {
          ...response(call), result: uiViewResultSchema.parse({ kind: "view", nodes: call.arguments[0]?.value })
        };
        throw new Error("failed after displays");
      });
      const source = [
        'import { ask, ui } from "dext";',
        'const first = await ui.render(ui.Text({ text: "one" }));',
        'console.log("between", typeof first.id);',
        'const second = await ui.render({ nodes: [{ type: "Code", text: "two" }] });',
        'if (second.id === first.id) throw new Error("duplicate view id");',
        'await second.updateContent({ nodes: [ui.Code({ text: "updated" })] });',
        'await ask({ input: "after displays" });'
      ].join("\n");
      const failure = await kernel.runSource(source).then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(DextRunError);
      expect((failure as Error).message).toContain("failed after displays");
      expect(calls).toEqual(["ui.render", "ui.render", "ask"]);
      const steps = (failure as DextRunError).response?.steps ?? [];
      // The failed turn keeps what the user could already see, in stream order.
      expect(steps.map((step) => step.method)).toEqual(["ui.render", "stdout", "ui.render"]);
      expect(steps[1]?.stream?.text).toBe("between string\n");
      expect(steps.filter((step) => step.method === "ui.render").map((step) => step.response?.result)).toEqual([
        { kind: "view", nodes: [{ type: "Text", text: "one" }] },
        { kind: "view", nodes: [{ type: "Code", text: "updated" }] }
      ]);
    });

    it.each(["stdout", "stderr"] as const)(
      "drains large %s writes before subsequent API calls in an un-awaited workflow", { timeout: 30000 }, async (channel) => {
        const payload = "x".repeat(2 * 1024 * 1024);
        const calls: string[] = [];
        const { kernel } = await setup(`
          import { ask, ui } from "dext";
          export async function fix() {
            await ui.form({ title: "Confirm", fields: [] });
            console.${channel === "stdout" ? "log" : "error"}("x".repeat(${payload.length}));
            // Windows pipe writes can block synchronously inside console. On POSIX,
            // wait for the queued write too, so an unread pipe cannot pass this test.
            await new Promise<void>((resolve, reject) => {
              process.${channel}.write("drained\\n", (error) => error ? reject(error) : resolve());
            });
            await ask({ input: "after output" });
            console.log("done");
          }
        `, async (call) => { calls.push(call.method); return response(call); });
        const controller = new AbortController();
        // Bound failures in the parent, which stays responsive even if the child
        // blocks in a synchronous write. Always kill the real child on failure.
        const deadline = setTimeout(() => controller.abort(), 10000);
        try {
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const result = await kernel.runSource('import { fix } from "dext/api/fix"; fix();', {
              signal: controller.signal
            });
            const output = (name: string): string => result.steps
              ?.filter((step) => step.stream?.channel === name).map((step) => step.stream!.text).join("") ?? "";
            // Exact text proves IPC output is neither lost nor duplicated by the
            // host's raw pipe consumption; the trailing API and runDone must arrive.
            expect(output(channel)).toBe(`${payload}\ndrained\n${channel === "stdout" ? "done\n" : ""}`);
            if (channel === "stderr") expect(output("stdout")).toBe("done\n");
            expect(result.executions.map((entry) => entry.invocation.method)).toEqual(["ui.form", "ask"]);
            expect(result.steps?.at(-1)?.stream?.text).toBe("done\n");
            expect(kernel.busy()).toBe(false);
            // The replacement child must get its own readers as well.
            kernel.kill();
          }
          expect(calls).toEqual(["ui.form", "ask", "ui.form", "ask"]);
        } finally {
          clearTimeout(deadline);
          kernel.dispose();
        }
      }
    );

    it.each(["fix();", "await fix();", "export const main = async () => { await fix(); };"])(
      "waits across timers, native file IO and a held form: %s", { timeout: 30000 }, async (entry) => {
        const form = deferred();
        const answer = deferred();
        const { root, kernel } = await setup(`
          import { ask, ui } from "dext";
          import { setTimeout as delay } from "node:timers/promises";
          import { writeFile, readFile } from "node:fs/promises";
          export async function fix() {
            await ask({ input: "scope" });
            await delay(80);
            await writeFile("knowledge.txt", "root cause");
            const title = await readFile("knowledge.txt", "utf8");
            await ui.form({ title, fields: [] });
            await delay(30);
            await ask({ input: "complete" });
          }
        `, async (call) => {
          if (call.method === "ui.form") { form.resolve(); await answer.promise; }
          return response(call);
        });
        const running = kernel.runSource(`import { fix } from "dext/api/fix"; ${entry}`);
        // Race against completion so a premature runDone fails immediately.
        expect(await Promise.race([form.promise.then(() => "form"), running.then(() => "done")])).toBe("form");
        expect(kernel.busy()).toBe(true);
        expect(await readFile(join(root, "knowledge.txt"), "utf8")).toBe("root cause");
        answer.resolve();
        const result = await running;
        expect(result.steps?.map((step) => step.method)).toEqual(["ask", "ui.form", "ask"]);
      }
    );

    it.each(["throw new Error('workflow broke')", "throw undefined"])(
      "reports native workflow rejection and resets on the next run: %s", { timeout: 30000 }, async (failure) => {
        const { kernel } = await setup(`
          import { setTimeout as delay } from "node:timers/promises";
          export async function fix() { await delay(40); ${failure}; }
        `);
        await expect(kernel.runSource('import { fix } from "dext/api/fix"; fix();'))
          .rejects.toThrow(failure.includes("undefined") ? "undefined" : "workflow broke");
        const result = await kernel.runSource('import { ask } from "dext"; await ask({ input: "fresh" });');
        expect(result.steps?.map((step) => step.method)).toEqual(["ask"]);
      }
    );

    it("supports named aliases, default/namespace imports, reexports and concurrent calls", { timeout: 30000 }, async () => {
      const started = deferred();
      const release = deferred();
      let count = 0;
      const { api, kernel } = await setup(`
        import { ask } from "dext";
        import { setTimeout as delay } from "node:timers/promises";
        export async function fix(input: string) { await delay(20); return ask({ input }); }
        export default fix;
        export function sync() { return 42; }
      `, async (call) => {
        if (++count === 3) started.resolve();
        await release.promise;
        return response(call);
      });
      await writeFile(join(api, "barrel.ts"), 'export { fix as renamed, default, sync } from "./fix.ts";');
      const running = kernel.runSource(`
        import def, { renamed as named, sync } from "dext/api/barrel";
        import * as api from "dext/api/barrel";
        console.log(sync());
        const result = await Promise.all([def("one"), named("two"), api["renamed"]("three")]);
        console.log(result.map(item => item.text).join(","));
      `);
      expect(await Promise.race([started.promise.then(() => "parallel"), running.then(() => "done")])).toBe("parallel");
      release.resolve();
      const result = await running;
      expect(result.steps?.filter((step) => step.method === "ask")).toHaveLength(3);
      expect(result.steps?.at(-1)?.stream?.text).toBe("one,two,three\n");
    });

    it.each([
      'import { fix as go } from "dext/api/fix"; go();',
      'import go from "dext/api/barrel"; go?.();',
      'import * as api from "dext/api/barrel"; api["fix"]();'
    ])("tracks floating import forms: %s", { timeout: 30000 }, async (source) => {
      const { api, kernel } = await setup(`
        import { ask } from "dext";
        import { setTimeout as delay } from "node:timers/promises";
        export async function fix() { await delay(30); await ask({ input: "done" }); }
        export default fix;
      `);
      await writeFile(join(api, "barrel.ts"), 'export { default } from "./fix.ts"; export * from "./fix.ts";');
      const result = await kernel.runSource(source);
      expect(result.steps?.map((step) => step.method)).toEqual(["ask"]);
    });

    it("tracks a call to a method below an exported object", { timeout: 30000 }, async () => {
      const { api, kernel } = await setup(`
        import { ask } from "dext";
        import { setTimeout as delay } from "node:timers/promises";
        export async function audit(since: string) {
          await ask({ input: "first " + since });
          await delay(40);
          await ask({ input: "second" });
          console.log("audited");
        }
      `);
      await writeFile(join(api, "release.ts"), 'import { audit } from "./fix.ts"; export const release = { audit };');
      const result = await kernel.runSource(`
        import { release } from "dext/api/release";
        release.audit("0.1.1");
      `);
      expect(result.steps?.map((step) => step.method)).toEqual(["ask", "ask", "stdout"]);
      expect(result.steps?.at(-1)?.stream?.text).toBe("audited\n");
    });

    it("preserves caught rejections and Promise.all/Promise.race semantics", { timeout: 30000 }, async () => {
      const { kernel } = await setup(`
        import { setTimeout as delay } from "node:timers/promises";
        export async function fix() { await delay(30); throw new Error("expected"); }
      `);
      const result = await kernel.runSource(`
        import { fix } from "dext/api/fix";
        try { await fix(); } catch { console.log("caught"); }
        await Promise.all([fix(), fix()]).catch(() => console.log("all caught"));
        await Promise.race([Promise.resolve("winner"), fix()]);
        console.log("race finished");
      `);
      const output = result.steps?.map((step) => step.stream?.text ?? "").join("");
      expect(output).toContain("caught\n");
      expect(output).toContain("all caught\n");
      expect(output).toContain("race finished\n");
      expect(output).not.toContain("Unhandled rejection");
    });

    it("does not fail a run whose API failure was caught", { timeout: 30000 }, async () => {
      let attempts = 0;
      const { kernel } = await setup(`
        import { ask } from "dext";
        export async function fix() {
          let answer;
          for (let attempt = 0; attempt < 3 && !answer; attempt += 1) {
            try { answer = await ask({ input: "retry" }); } catch { /* try again */ }
          }
          console.log(answer.text);
        }
      `, async (call) => {
        if (++attempts === 1) throw new Error("transient");
        return response(call);
      });
      // A caller that handled the failure and finished successfully must be
      // reported as a success, or every retry/fallback workflow is unusable.
      const result = await kernel.runSource('import { fix } from "dext/api/fix"; fix();');
      expect(attempts).toBe(2);
      expect(result.steps?.at(-1)?.stream?.text).toBe("retry\n");
    });

    it("preserves namespace receivers, optional chains, live imports and awaited arguments", { timeout: 30000 }, async () => {
      const { kernel } = await setup(`
        export const absent = undefined;
        export let value = 1;
        export function increment() { value++; }
        export function receiver() { return this.value; }
        export async function fix(value: number) { return value; }
      `);
      const result = await kernel.runSource(`
        import { absent, fix, increment, value } from "dext/api/fix";
        import * as api from "dext/api/fix";
        const __dextTrackWorkflow = "collision";
        console.log(absent?.().property);
        increment();
        console.log(api.receiver(), value, __dextTrackWorkflow);
        console.log(await fix(await Promise.resolve(7)));
      `);
      const output = result.steps?.map((step) => step.stream?.text ?? "").join("");
      expect(output).toBe("undefined\n2 2 collision\n7\n");
    });

    it("reports immediate and chained unhandled workflow failures", { timeout: 30000 }, async () => {
      const { kernel } = await setup('export async function fix() { throw new Error("immediate"); }');
      await expect(kernel.runSource('import { fix } from "dext/api/fix"; fix();')).rejects.toThrow("immediate");
      await expect(kernel.runSource('import { fix } from "dext/api/fix"; fix().then(() => {});')).rejects.toThrow("immediate");
    });

    it("keeps external configured API modules fresh across consecutive runs through a symlinked root", { timeout: 30000 }, async () => {
      const { kernel } = await setup("");
      const directory = await mkdtemp(join(tmpdir(), "dext-shared-api-"));
      const aliasParent = await mkdtemp(join(tmpdir(), "dext-shared-api-link-"));
      roots.push(directory, aliasParent);
      const external = join(aliasParent, "api");
      await symlink(directory, external, process.platform === "win32" ? "junction" : "dir");
      await writeFile(join(directory, "fix.ts"), `
        import { ask } from "dext";
        import { setTimeout as delay } from "node:timers/promises";
        let count = 0;
        export async function fix() { await delay(20); await ask({ input: String(++count) }); }
      `);
      for (let run = 0; run < 2; run++) {
        const result = await kernel.runSource('import { fix } from "dext/api/fix"; fix();', { apiRoots: [external] });
        expect(result.executions[0]?.result).toEqual({ kind: "ask", text: "1" });
      }
    });

    it("does not wait for shadowed functions or unrelated background tasks", { timeout: 30000 }, async () => {
      const { kernel } = await setup('export function fix() { return 42; }');
      const result = await kernel.runSource(`
        import { fix } from "dext/api/fix";
        console.log(fix());
        function local(fix: () => Promise<void>) { fix(); }
        local(() => new Promise(() => {}));
        new Promise(() => {});
      `);
      expect(result.steps?.at(-1)?.stream?.text).toBe("42\n");
    });

    it("ignores old background output and refuses its API calls during a new run", { timeout: 30000 }, async () => {
      const calls: string[] = [];
      const { kernel } = await setup("", async (call) => {
        calls.push(call.method);
        await new Promise((resolve) => setTimeout(resolve, 150));
        return response(call);
      });
      await kernel.runSource(`
        import { ask } from "dext";
        setTimeout(async () => { console.log("stale"); await ask({ input: "stale" }); }, 80);
      `);
      const result = await kernel.runSource('import { ui } from "dext"; await ui.form({ title: "new", fields: [] });');
      expect(calls).toEqual(["ui.form"]);
      expect(result.steps?.map((step) => step.method)).toEqual(["ui.form"]);
    });

    it("cancels during a native async gap and starts a clean next run", { timeout: 30000 }, async () => {
      const scope = deferred();
      const calls: string[] = [];
      const { kernel } = await setup(`
        import { ask, ui } from "dext";
        export async function fix() {
          await ask({ input: "scope" });
          await new Promise(() => {});
          await ui.form({ title: "old form", fields: [] });
        }
      `, async (call) => { calls.push(call.method); scope.resolve(); return response(call); });
      const controller = new AbortController();
      const running = kernel.runSource('import { fix } from "dext/api/fix"; fix();', { signal: controller.signal });
      const cancelled = expect(running).rejects.toBeInstanceOf(ExecutionCancelledError);
      await scope.promise;
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(kernel.busy()).toBe(true);
      controller.abort();
      await cancelled;
      await kernel.runSource('import { ask } from "dext"; await ask({ input: "next" });');
      expect(calls).toEqual(["ask", "ask"]);
    });

    it("isolates late replies and queued calls after cancellation", { timeout: 30000 }, async () => {
      const oldStarted = deferred();
      const newStarted = deferred();
      const oldAnswer = deferred();
      const newAnswer = deferred();
      const calls: string[] = [];
      const { kernel } = await setup(`
        import { ui, ask } from "dext";
        export async function fix() {
          await Promise.all([
            ui.form({ title: "old", fields: [] }),
            ask({ input: "old queued" })
          ]);
          await ask({ input: "old continuation" });
        }
      `, async (call) => {
        calls.push(call.method);
        if (call.method === "ui.form") { oldStarted.resolve(); await oldAnswer.promise; }
        else { newStarted.resolve(); await newAnswer.promise; }
        return response(call);
      }, 1);
      const controller = new AbortController();
      const running = kernel.runSource('import { fix } from "dext/api/fix"; fix();', { signal: controller.signal });
      const cancelled = expect(running).rejects.toBeInstanceOf(ExecutionCancelledError);
      await oldStarted.promise;
      controller.abort();
      await cancelled;
      const next = kernel.runSource('import { ask } from "dext"; await ask({ input: "new" });');
      await newStarted.promise; // Old host execution must not occupy the new queue.
      oldAnswer.resolve(); // Request id 1 in both children: must not answer the new ask.
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(kernel.busy()).toBe(true);
      expect(calls).toEqual(["ui.form", "ask"]);
      newAnswer.resolve();
      const result = await next;
      expect(result.steps?.map((step) => step.method)).toEqual(["ask"]);
      expect(result.executions[0]?.result).toEqual({ kind: "ask", text: "new" });
    });
  });
}
