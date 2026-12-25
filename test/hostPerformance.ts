import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { DextApplication } from "../src/app/application.js";
import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import { HistoryFiles, openFileHistoryStore } from "../src/features/conversations/host/historyFileState.js";
import { DextKernelHost } from "../src/runner/dextHost.js";
import { StdioMcpTransport } from "../src/features/mcp/host/mcpRegistry.js";

function budget(name: string, samples: number[], limit: number, percentile = 0.5): void {
  assert.ok(samples.length && samples.every(Number.isFinite), name);
  const sorted = [...samples].sort((a, b) => a - b);
  const ms = sorted[Math.ceil(sorted.length * percentile) - 1]!;
  console.log(`PERF ${name} p${percentile * 100}=${ms.toFixed(1)} limit=${limit} n=${samples.length}`);
  assert.ok(ms < limit, `${name}: ${ms} exceeds ${limit}`);
}

async function elapsed(run: () => Promise<void>): Promise<number> {
  const start = performance.now();
  await run();
  return performance.now() - start;
}

async function runtimeChecks(app: DextApplication, root: string): Promise<void> {
  const node = process.env.DEXT_PERF_NODE!;
  const file = join(root, "entry.ts");
  await writeFile(file, 'export function main() { console.log("kernel ready"); }');
  const server = join(root, "server.cjs");
  await writeFile(server, `require("node:readline").createInterface({input:process.stdin}).on("line", line => {
    const m=JSON.parse(line);
    if (m.id !== undefined) console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,
      result:m.method==="initialize" ? {} : {content:[{type:"text",text:"ok"}]}}));
  });`);
  const coldKernel: number[] = [], warmKernel: number[] = [], coldMcp: number[] = [], warmMcp: number[] = [];
  for (let i = 0; i < 5; i++) {
    const kernel = new DextKernelHost({ workspaceRoot: root, runnerDirectory: __dirname, nodeExecPath: node,
      execute: async () => { throw new Error("Unexpected API request"); } });
    const mcp = new StdioMcpTransport();
    const serverConfig = { name: "fixture", transport: "stdio" as const, command: node, args: [server] };
    try {
      for (const times of [coldKernel, warmKernel]) {
        times.push(await elapsed(async () => {
          const result = await kernel.run(file);
          assert.deepEqual(result.steps?.map(step => step.stream?.text), ["kernel ready\n"]);
        }));
      }
      for (const times of [coldMcp, warmMcp]) {
        times.push(await elapsed(async () => {
          assert.equal((await mcp.call(serverConfig, "echo", {})).content, "ok");
        }));
      }
    } finally { kernel.dispose(); await mcp.dispose(); }
  }
  budget("kernel cold ms", coldKernel, 1500);
  budget("kernel warm ms", warmKernel, 150);
  budget("MCP stdio cold ms", coldMcp, 1000);
  budget("MCP stdio warm ms", warmMcp, 50);
  for (let i = 0; i < 40; i++) {
    const id = "fixture-" + i;
    const dir = join(root, ".dext", "skills", id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: ${id}\ndescription: fixture\n---\nPerf`);
  }
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) samples.push(await elapsed(async () => {
    await app.skills.reload(root);
    assert.equal(app.skills.list().length, 40);
  }));
  budget("40 skills reload ms", samples, 1200);
}

interface BrowserReport {
  below: number[];
  full: number[];
  belowLarge: number[];
  fullLarge: number[];
  switches: number[];
  firstOutput: number[];
}

export async function runPerformance(): Promise<void> {
  const extension = vscode.extensions.getExtension<{ activationMs: number }>("blooddot.dext")!;
  budget("extension activation ms", [(await extension.activate()).activationMs], 3000);
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const storage = vscode.Uri.file(join(root, "storage"));
  const state = new Map<string, unknown>();
  const memento = { keys: () => [...state.keys()], update: async (key: string, value: unknown) => { state.set(key, value); },
    get: <T>(key: string, fallback?: T) => (state.get(key) ?? fallback) as T };
  const app = new DextApplication(undefined, undefined, storage);
  const historyDir = join(root, "history");
  const protectedFile = "f".repeat(24) + ".png";
  const files = await HistoryFiles.open(historyDir);
  // About 231 MiB, including two real 400-turn tabs. Keep the large payload out of the summary.
  const padding = "x".repeat(870_000);
  for (let i = 0; i < 280; i++) {
    const id = "session-" + i;
    const count = i < 2 ? 400 : 1;
    const turns = Array.from({ length: count }, (_, n) => ({
      id: id + "-turn-" + n, createdAt: n + 1, input: "Question " + n,
      output: count === 1 ? padding : "answer " + n, process: []
    }));
    if (i === 2) turns[0]!.output += "@.dext-global/attachments/" + protectedFile;
    await files.writeTurns({ id, createdAt: i + 1, updatedAt: i + 1, ...(i === 2 ? { archivedAt: 1 } : {}), turns });
  }
  const history = await openFileHistoryStore(historyDir, memento);
  const preferences = new DextConversationPreferences(memento);
  await preferences.setConversationLayout({ openConversationIds: ["session-0", "session-1"], activeConversationId: "session-0" });
  await app.reload();
  // The transport supplies a deterministic first message. All scheduling, IPC and rendering are real.
  app.discoverCliModels = async () => false;
  app.discoverSessionModels = async () => {};
  let answers = 0;
  app.runtime.setAgentRunner({
    run: async () => { throw new Error("Unexpected method call"); },
    runConversation: async ({ metadata }) => {
      const text = "Perf reply " + ++answers;
      metadata.onAgentEvent?.({ phase: "message", id: "reply", text, done: true });
      return text;
    }
  });
  const sidebar = new DextSidebarProvider(extension.extensionUri, app, history, preferences);
  const panel = vscode.window.createWebviewPanel("dext.perf", "Dext performance", vscode.ViewColumn.One, { enableScripts: true });
  const requests = new vscode.EventEmitter<unknown>();
  const visibility = new vscode.EventEmitter<void>();
  const attachments = app.storage.directory("attachments").fsPath;
  const probe = await readFile(join(__dirname, "..", "test", "fixtures", "performanceWebview.mjs"), "utf8");
  await mkdir(attachments, { recursive: true });
  let nextSeed = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = new Promise<BrowserReport>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Performance Webview timed out")), 90_000);
      panel.webview.onDidReceiveMessage(async (message: { type: string; report: BrowserReport; error?: string; full?: boolean; removed?: string }) => {
        if (message.type === "performanceResult") {
          if (message.error) reject(new Error(message.error));
          else resolve(message.report);
        } else if (message.type === "prepareAttachments") {
          try {
            let present = await readdir(attachments);
            const deadline = performance.now() + 5000;
            while (message.removed && present.includes(message.removed)) {
              assert.ok(performance.now() < deadline, "Previous preview was not deleted");
              await delay(10);
              present = await readdir(attachments);
            }
            if (message.full) {
              if (!nextSeed) {
                await writeFile(join(attachments, protectedFile), "");
                await utimes(join(attachments, protectedFile), 1, 1);
                present.push(protectedFile);
              }
              for (let count = present.length; count < 200; count++) {
                const name = (++nextSeed).toString(16).padStart(24, "0") + ".png";
                await writeFile(join(attachments, name), "", { flag: "wx" });
              }
            }
            assert.equal((await readdir(attachments)).length, message.full ? 200 : 0);
            await panel.webview.postMessage({ type: "attachmentsPrepared" });
          } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
        } else requests.fire(message);
      });
    });
    // Adapt the panel lifecycle to a WebviewView. Route only fixture control messages to the test.
    const webview: vscode.Webview = {
      get html() { return panel.webview.html; },
      set html(html) {
        const nonce = /<script nonce="([^"]+)"/.exec(html)![1];
        panel.webview.html = html.replace("</body>", () => `<script nonce="${nonce}">${probe}</script></body>`);
      },
      get options() { return panel.webview.options; },
      set options(value) { panel.webview.options = value; },
      cspSource: panel.webview.cspSource,
      asWebviewUri: uri => panel.webview.asWebviewUri(uri),
      postMessage: message => panel.webview.postMessage(message),
      onDidReceiveMessage: requests.event
    };
    sidebar.resolveWebviewView({ webview, viewType: "dext.perf", visible: true, onDidDispose: panel.onDidDispose,
      onDidChangeVisibility: visibility.event, show: () => panel.reveal() });
    const report = await result;
    assert.equal(report.below.length, 5);
    assert.equal(report.full.length, 5);
    assert.equal(report.belowLarge.length, 5);
    assert.equal(report.fullLarge.length, 5);
    assert.equal(report.switches.length, 20);
    assert.equal(report.firstOutput.length, 5);
    budget("paste preview below limit ms", report.below, 800);
    budget("paste preview crossing limit ms", report.full, 800);
    budget("large paste preview below limit ms", report.belowLarge, 1500);
    budget("large paste preview crossing limit ms", report.fullLarge, 1500);
    budget("400-turn tab switch ms", report.switches, 500, 0.95);
    budget("send to first visible local Agent output ms", report.firstOutput, 1000, 0.95);
    const retained = await readdir(attachments);
    assert.equal(retained.length, 200);
    assert.ok(retained.includes(protectedFile));
    await runtimeChecks(app, root);
    budget("extension host peak RSS MiB", [process.resourceUsage().maxRSS / 1024], 1024);
  } finally {
    clearTimeout(timer);
    panel.dispose(); requests.dispose(); visibility.dispose(); sidebar.dispose();
    await app.dispose();
  }
}
