import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSelection } from "../src/features/agents/contracts/agent.js";
import type { WebviewResponse } from "../src/platform/webviewProtocol.js";

const host = vi.hoisted(() => ({ post: vi.fn() }));
const output = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("vscode", () => ({
  workspace: {
    findFiles: async () => [{ path: "src/current.ts" }],
    asRelativePath: (uri: { path: string }) => uri.path,
    getWorkspaceFolder: (uri: { path: string }) => ({ uri }),
    createFileSystemWatcher: () => ({ onDidCreate: () => ({ dispose() { } }), onDidDelete: () => ({ dispose() { } }), dispose() { } })
  },
  window: { ...host, createOutputChannel: () => ({ appendLine: (line: string) => { output.lines.push(line); } }) },
  commands: host,
  Uri: { joinPath: () => ({ toString: () => "" }) }
}));

import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import { webviewRequestSchema } from "../src/platform/webviewProtocol.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";

/**
 * The Composer gets its TypeScript support from the sidebar: the generated declaration
 * and the workspace's API modules. Both a push (on `ready`) and a pull (the composer
 * asking) deliver it, and the pull is what makes a Webview that missed the push — or
 * was created before it — still work. This is that path, on the host side.
 */
const types = {
  declaration: 'declare module "dext" { export function ask(options: { input: string }): Promise<unknown>; }',
  apiPaths: ["./api/*.ts", "./api/*.mts", "./api/*/index.ts"],
  modules: [{
    path: "api/git/commit.ts",
    specifier: "dext/api/git/commit",
    content: 'export async function commit(): Promise<string> { return "ok"; }'
  }],
  nodeTypes: [{ path: "fs/promises.d.ts", content: 'declare module "node:fs/promises" { export function readFile(path: string): Promise<unknown>; }' }]
};

const selection: AgentSelection = {
  mode: "agent", permission: "workspace-write", profileId: "codex", model: "model",
  reasoningEffort: "", speed: "", serviceTier: ""
};

class MemoryState {
  private values = new Map<string, unknown>();
  get<T>(key: string, fallback: T): T { return this.values.has(key) ? this.values.get(key) as T : fallback; }
  async update(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
}

function sidebarHarness() {
  const posted: WebviewResponse[] = [];
  const application = {
    composerTypes: vi.fn(async () => types),
    state: () => ({ agentSelection: selection }),
    setAgentSelection: vi.fn(),
    endAgentSession: vi.fn(),
    agentProfiles: () => [],
    storage: { globalStorageUri: { fsPath: "/global-storage" } },
    onApiReload: undefined as (() => void) | undefined
  };
  const sidebar = new DextSidebarProvider(
    {} as never,
    application as never,
    new DextHistoryStore(new MemoryState() as never),
    new DextConversationPreferences(new MemoryState() as never)
  );
  const internals = sidebar as unknown as { view: unknown; messageQueue: { markReady(): WebviewResponse[] } };
  internals.view = { webview: { postMessage: async (message: WebviewResponse) => { posted.push(message); return true; } } };
  internals.messageQueue.markReady();
  return { sidebar, posted, application };
}

function receive(sidebar: DextSidebarProvider, request: unknown): Promise<void> {
  return (sidebar as unknown as { receive(raw: unknown): Promise<void> }).receive(request);
}

describe("the composer's TypeScript support", () => {
  beforeEach(() => { output.lines.length = 0; });

  it("accepts the requests the composer sends about it", () => {
    // A request the schema rejects is answered with "Invalid Webview request.", so this
    // is the difference between a pull that works and one that silently does nothing.
    expect(webviewRequestSchema.safeParse({ type: "composerTypes" }).success).toBe(true);
    expect(webviewRequestSchema.safeParse({ type: "composerTypesApplied", builtins: 24, modules: 3 }).success).toBe(true);
  });

  it("answers a request with the declaration and the workspace's APIs", async () => {
    const { sidebar, posted } = sidebarHarness();
    await receive(sidebar, { type: "composerTypes" });
    expect(posted.map((message) => message.type)).toEqual(["dextTypes"]);
    expect((posted[0] as unknown as typeof types).modules[0]!.specifier).toBe("dext/api/git/commit");
    expect((posted[0] as unknown as typeof types).declaration).toContain("declare module \"dext\"");
  });

  it("carries the Node declarations the workspace installed", async () => {
    const { sidebar, posted } = sidebarHarness();
    await receive(sidebar, { type: "composerTypes" });
    // Without these the composer's worker has nothing that declares `node:*`, so a
    // correct `import fs from "node:fs/promises"` was a `Cannot find module` there.
    expect((posted[0] as unknown as typeof types).nodeTypes[0]!.path).toBe("fs/promises.d.ts");
  });

  it("waits for the Code input to request its declarations", async () => {
    const { sidebar, posted } = sidebarHarness();
    await receive(sidebar, { type: "ready" });
    expect(posted.some(message => message.type === "dextTypes")).toBe(false);
    await receive(sidebar, { type: "composerTypes" });
    const pulled = posted.at(-1);
    expect(pulled?.type).toBe("dextTypes");
    expect((pulled as unknown as typeof types).modules[0]!.specifier).toBe("dext/api/git/commit");
    expect((pulled as unknown as typeof types).declaration).toContain("declare module \"dext\"");
  });

  it("records what the input applied", async () => {
    const { sidebar } = sidebarHarness();
    await receive(sidebar, { type: "composerTypesApplied", builtins: 24, modules: 3 });
    expect(output.lines).toContain("[composer] applied by the input: 24 built-in name(s), 3 API module(s)");
  });

  it("shares file discovery between simultaneous requests for the same composer", async () => {
    const { sidebar, posted, application } = sidebarHarness();
    let release!: (snapshot: typeof types) => void;
    application.composerTypes.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));

    const first = receive(sidebar, { type: "composerTypes" });
    const second = receive(sidebar, { type: "composerTypes" });
    expect(application.composerTypes).toHaveBeenCalledTimes(1);
    release(types);
    await Promise.all([first, second]);

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: "dextTypes", nodeTypes: types.nodeTypes });
  });

  it("omits acknowledged declarations on reload and resends them when contents or the document change", async () => {
    const { sidebar, posted, application } = sidebarHarness();
    await receive(sidebar, { type: "composerTypes" });
    const first = posted[0];
    expect(first).toMatchObject({ type: "dextTypes", nodeTypes: types.nodeTypes });
    if (first?.type !== "dextTypes") throw new Error("Missing composer types");
    await receive(sidebar, { type: "composerTypesApplied", builtins: 1, modules: 1, nodeTypesVersion: first.nodeTypesVersion });

    application.onApiReload?.();
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toMatchObject({ nodeTypesVersion: first.nodeTypesVersion });
    expect(posted[1]).not.toHaveProperty("nodeTypes");

    const changed = { ...types, nodeTypes: [{ ...types.nodeTypes[0]!, content: "new declaration" }] };
    application.composerTypes.mockResolvedValue(changed);
    application.onApiReload?.();
    await vi.waitFor(() => expect(posted).toHaveLength(3));
    const replacement = posted[2];
    expect(replacement).toMatchObject({ type: "dextTypes", nodeTypes: changed.nodeTypes });
    if (replacement?.type !== "dextTypes") throw new Error("Missing composer types");
    expect(replacement.nodeTypesVersion).not.toBe(first.nodeTypesVersion);
    await receive(sidebar, { type: "composerTypesApplied", builtins: 1, modules: 1, nodeTypesVersion: replacement.nodeTypesVersion });

    await receive(sidebar, { type: "ready" });
    await receive(sidebar, { type: "composerTypes" });
    expect(posted.filter((message) => message.type === "dextTypes").at(-1)).toMatchObject({ nodeTypes: changed.nodeTypes });
  });

  it("keeps the reload result when an older type request finishes afterward", async () => {
    const { sidebar, posted, application } = sidebarHarness();
    let release!: (snapshot: typeof types) => void;
    application.composerTypes.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const first = receive(sidebar, { type: "composerTypes" });

    const reloaded = { ...types, declaration: "updated declaration" };
    application.composerTypes.mockResolvedValue(reloaded);
    application.onApiReload?.();
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    release(types);
    await first;

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ declaration: reloaded.declaration });
  });

  it("restarts file search ownership when a browser document sends ready again", async () => {
    const { sidebar } = sidebarHarness();
    const post = vi.spyOn(sidebar as unknown as { post(message: WebviewResponse): Promise<void> }, "post")
      .mockImplementation(async () => undefined);
    await receive(sidebar, { type: "ready" });
    await receive(sidebar, { type: "searchFiles", requestId: 9, query: "" });
    await receive(sidebar, { type: "ready" });
    await receive(sidebar, { type: "searchFiles", requestId: 1, query: "" });
    expect(post.mock.calls.filter(([message]) => (message as { type: string }).type === "searchFilesResult")).toEqual([
      [{ type: "searchFilesResult", requestId: 9, files: ["src/current.ts"] }],
      [{ type: "searchFilesResult", requestId: 1, files: ["src/current.ts"] }]
    ]);
  });
});
