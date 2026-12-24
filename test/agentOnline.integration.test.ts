import { randomInt, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentProfile } from "../src/features/agents/contracts/agent.js";
import { DefaultAgentRunner } from "../src/features/agents/host/agentRouter.js";
import { PlanTodoProgress } from "../src/features/conversations/domain/planTodoProgress.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { MethodRegistry } from "../src/features/dextApi/domain/registry.js";
import { ContextResolver } from "../src/features/dextApi/host/contextResolver.js";
import { DextRuntime } from "../src/features/dextApi/host/runtime.js";
import { DextKernelHost } from "../src/runner/dextHost.js";
import type { ExecutionMetadata } from "../src/shared/contracts/types.js";

const commands = {
  codex: process.env.DEXT_TEST_CODEX, claude: process.env.DEXT_TEST_CLAUDE,
  "deepseek-harness": process.env.DEXT_TEST_DSH, pi: process.env.DEXT_PI_SMOKE_COMMAND
};

// Explicit opt-in because these calls use the installed accounts and model quota.
describe.skipIf(process.env.DEXT_TEST_ONLINE !== "1").each(["codex", "claude", "deepseek-harness", "pi"] as const)(
  "%s online", provider => {
    it.each(["conversation", "code", "plan"] as const)("%s returns the computed result through Dext", async route => {
      const command = commands[provider];
      if (!command) throw new Error("Set the online test command for " + provider);
      const root = await mkdtemp(join(tmpdir(), "dext-online-"));
      const runner = new DefaultAgentRunner();
      const registry = new MethodRegistry();
      registry.registerMany(BUILTIN_METHODS, "builtin");
      const empty = async () => undefined;
      const runtime = new DextRuntime(registry, new ContextResolver({
        selection: empty, activeFile: empty, file: empty, symbol: empty, dir: empty
      }));
      const kernel = new DextKernelHost({
        workspaceRoot: root, runnerDirectory: resolve("dist"), nodeExecPath: process.execPath,
        execute: (invocation, metadata, context) => runtime.execute(invocation, context, metadata)
      });
      try {
        const profile: AgentProfile = { provider, command, label: provider, id: provider, models: [] };
        runner.pi.configure({ extensionPath: resolve("media/pi-extension.mjs"), sessionDirectory: join(root, "sessions") });
        runner.setTimeouts({ agentTimeoutMs: 90000, agentIdleTimeoutMs: 55000 });
        const presets = await runner.adapter(provider).discoverPresets?.(profile);
        if (presets) profile.presets = presets;
        runtime.setWorkspaceRoot(root);
        runtime.setWorkspaceTrusted(true);
        runtime.setAgentProfiles([profile]);
        runtime.setAgentSelection({ profileId: provider });
        // Exercise the real Plan protocol while confining this arithmetic probe to read-only tools.
        runtime.setAgentRunner({
          supportsConversationSchema: id => runner.supportsConversationSchema(id),
          run: request => runner.run(request),
          runConversation: request => runner.runConversation({ ...request, permission: "read-only", allowWorkspaceWrite: false })
        });
        const a = randomInt(100, 500), b = randomInt(100, 500);
        const sum = String(a + b);
        const task = "Compute " + a + " + " + b + " mentally. No files, shell, network tools or questions.";
        const input = task + " Follow any required result schema or result submission tool. The entire answer text must be digits only. No equation or explanation.";
        const metadata: ExecutionMetadata = {
          signal: AbortSignal.timeout(98000), agentSessionId: randomUUID(), piPlugins: [],
          requestAgentInput: async () => null,
          ui: { form: async () => ({ kind: "ui", type: "form", status: "cancelled", answers: {} }) }
        };
        if (route === "code") {
          const source = 'import { ask } from "dext"; const r = await ask(' + JSON.stringify({ input, cli: provider }) +
            '); if (r.kind !== "ask" || r.text.trim() !== "' + sum + '") throw Error("Unexpected Code result");';
          const response = await kernel.runSource(source, { execution: metadata });
          expect(response.executions[0]?.result).toMatchObject({ kind: "ask", text: expect.stringContaining(sum) });
        } else if (route === "conversation") {
          const response = await runtime.executeConversation("ask", input, { ...metadata, interactiveAsk: true }, { outputLanguage: null });
          expect(response.result).toMatchObject({ kind: "ask", text: expect.stringMatching(new RegExp("^\\s*" + sum + "\\s*$")) });
        } else {
          const progress = new PlanTodoProgress([{ id: "plan-1", text: task, status: "pending" }]);
          progress.beginRound(false);
          const response = await runtime.executeConversation("plan",
            "Execute this single read-only plan task now. " + task + " Include the sum in the reply." +
            " Report plan-1 completed using the Dext protocol. Leave verification pending for a later audit.", {
              ...metadata, executePlan: true, planTasks: progress.snapshot(), planTodo: value => { progress.report(value); },
              onAgentEvent: event => { progress.consume(event); }
            }, { outputLanguage: null });
          if (response.result.kind !== "plan") throw new Error("Expected a Plan result.");
          progress.consume({ phase: "message", id: "final", text: response.result.text, done: true });
          expect(response.result.text).toContain(sum);
          expect(progress.snapshot()[0]?.status).toBe("completed");
        }
      } finally {
        kernel.dispose();
        await runner.dispose();
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    }, 135000);
  }
);
