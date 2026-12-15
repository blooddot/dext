import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { PLAN_DOCUMENT_START, PLAN_DOCUMENT_END } from "../src/features/conversations/domain/planResponse.js";
import type { AgentConversationRequest } from "../src/features/agents/host/agentRunner.js";
import { DextKernelHost } from "../src/runner/dextHost.js";
import { identifyGitWorktree } from "../src/platform/node/worktreeGit.js";
import type { ExecutionMetadata, InvocationAst, RuntimeResponse } from "../src/shared/contracts/types.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";
import { DextApplication } from "../src/app/application.js";
import type { McpServerConfig, McpToolConfig } from "../src/features/mcp/contracts/mcp.js";

vi.mock("vscode", () => {
  class FileSystemError extends Error { code = "FileNotFound"; }
  const uri = (path: string) => ({ scheme: "file", fsPath: path, toString: () => path });
  const missing = (error: unknown): never => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileSystemError();
    throw error;
  };
  return {
    env: { language: "en" },
    FileSystemError, FileType: { File: 1, Directory: 2 },
    Uri: { file: uri, joinPath: (root: { fsPath: string }, ...parts: string[]) => uri(join(root.fsPath, ...parts)) },
    workspace: { workspaceFolders: undefined, getConfiguration: () => ({ get: () => undefined }), fs: {
      readDirectory: async (value: { fsPath: string }) => readdir(value.fsPath, { withFileTypes: true }).then((entries) => entries.map((entry) => [entry.name, entry.isDirectory() ? 2 : 1])).catch(missing),
      createDirectory: async (value: { fsPath: string }) => { await mkdir(value.fsPath, { recursive: true }); },
      readFile: async (value: { fsPath: string }) => readFile(value.fsPath).catch(missing),
      stat: async (value: { fsPath: string }) => stat(value.fsPath).catch(missing),
      writeFile: async (value: { fsPath: string }, content: Uint8Array) => writeFile(value.fsPath, content)
    } }
  };
});

interface LoadedManifests {
  servers: McpServerConfig[];
  tools: McpToolConfig[];
  methods: unknown[];
  diagnostics: string[];
}

let root: string;
let application: DextApplication;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dext-mcp-manifests-"));
  await mkdir(mcpDirectory(), { recursive: true });
  application = Object.create(DextApplication.prototype) as DextApplication;
  Object.assign(application, {
    storage: { globalStorageUri: vscode.Uri.file(join(root, "global")) }
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.assign(vscode.workspace, { workspaceFolders: undefined, isTrusted: undefined });
  await rm(root, { recursive: true, force: true });
});

function mcpDirectory(): string {
  return join(root, "project", ".dext", "mcp");
}

function manifest(name: string): string {
  return JSON.stringify({ name, tools: [{ name: "ping", inputSchema: { type: "object", properties: {} } }] });
}

function load(): Promise<LoadedManifests> {
  return (application as unknown as {
    loadMcpManifests(folder: unknown, includeGlobal?: boolean): Promise<LoadedManifests>;
  }).loadMcpManifests({ uri: vscode.Uri.file(join(root, "project")) }, false);
}

describe("MCP manifest loading", () => {
  it("skips a manifest over the size limit instead of reading it", async () => {
    await writeFile(join(mcpDirectory(), "huge.jsonc"), manifest("huge").padEnd(300 * 1024, " "));
    await writeFile(join(mcpDirectory(), "small.jsonc"), manifest("small"));
    const loaded = await load();
    expect(loaded.servers.map((server) => server.name)).toEqual(["small"]);
    expect(loaded.diagnostics.join("\n")).toMatch(/huge\.jsonc: manifest is 307200 bytes, over the 262144-byte limit/);
  });

  it("reads at most 200 manifests and reports the rest once", async () => {
    for (let index = 0; index <= 200; index += 1) await writeFile(join(mcpDirectory(), `m${index}.jsonc`), manifest(`s${index}`));
    const loaded = await load();
    expect(loaded.servers).toHaveLength(200);
    expect(loaded.diagnostics.filter((message) => message.includes("reading the first 200 manifest files only"))).toHaveLength(1);
  });

  it("discovers a server's tools past an oversized manifest", async () => {
    Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(join(root, "project")) }] });
    await writeFile(join(mcpDirectory(), "a-huge.jsonc"), manifest("huge").padEnd(300 * 1024, " "));
    const target = join(mcpDirectory(), "local.jsonc");
    await writeFile(target, `${manifest("local")}\n`);
    Object.assign(application, {
      workspaceTrusted: true,
      reload: vi.fn(),
      mcp: {
        getServer: (name: string) => name === "local"
          ? { name: "local", transport: "stdio", command: "local-mcp", auth: { type: "token", env: "LOCAL_TOKEN" }, scope: "project" }
          : undefined,
        discoverServerTools: async () => [{ name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }]
      }
    });
    await expect(application.discoverAndPersistMcpTools("local")).resolves.toBe(1);
    expect(JSON.parse(await readFile(target, "utf8"))).toMatchObject({ name: "local", tools: [{ name: "ping" }] });
  });
});


it("uses only global MCP definitions and credentials in an external worktree Code call", { tags: "worktree-integration" }, async () => {
  const repo = await createWorktreeRepository();
  const global = join(root, "global");
  const projectMcp = join(repo.root, ".dext", "mcp");
  const globalMcp = join(global, "mcp");
  const external = join(repo.directory, "external");
  const definition = (host: string, tools: string[]) => JSON.stringify({
    name: "shared",
    transport: "http",
    url: `https://${host}.example/mcp`,
    auth: { type: "bearer" },
    tools: tools.map((name) => ({ name, kind: "rest", method: "GET", url: `https://${host}.example/${name}`, inputSchema: { type: "object", properties: {} } }))
  });
  Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(repo.root) }], isTrusted: true });
  const secretGet = vi.fn(async (key: string) => key.includes(".global.") ? "global-token" : "project-token");
  const app = new DextApplication(undefined, { get: secretGet } as unknown as vscode.SecretStorage, vscode.Uri.file(global));
  try {
    await repo.git("worktree", "add", "-b", "external", external);
    const externalMcp = join(external, ".dext", "mcp");
    await Promise.all([projectMcp, globalMcp, externalMcp].map((directory) => mkdir(directory, { recursive: true })));
    await Promise.all([
      writeFile(join(projectMcp, "shared.jsonc"), definition("project", ["ping", "project-only"])),
      writeFile(join(globalMcp, "shared.jsonc"), definition("global", ["ping", "global-only"])),
      writeFile(join(externalMcp, "shared.jsonc"), definition("external", ["ping", "external-only"]))
    ]);
    await app.reload();
    const requests: Array<{ url: string; authorization: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, authorization: new Headers(init.headers).get("Authorization") });
      return new Response("ok");
    }));
    const validateWorktree = vi.fn(async () => undefined);
    const [currentIdentity, externalIdentity] = await Promise.all([identifyGitWorktree(repo.root), identifyGitWorktree(repo.root, external)]);
    expect(externalIdentity.root).toBe(await realpath(external));
    const host = app as unknown as {
      executeCodeCall(invocation: InvocationAst, metadata: ExecutionMetadata, context: []): Promise<RuntimeResponse>;
    };
    const call = (tool: string, identity: typeof currentIdentity) => host.executeCodeCall({
      kind: "invocation", method: `mcp.shared.${tool}`, arguments: [], source: "code"
    }, { worktree: { identity }, validateWorktree }, []);
    const results = await Promise.all([call("ping", currentIdentity), call("ping", externalIdentity), call("global-only", externalIdentity)]);
    expect(results.map(({ method }) => method.source)).toEqual(["project", "global", "global"]);
    expect(requests).toEqual(expect.arrayContaining([
      { url: "https://project.example/ping", authorization: "Bearer project-token" },
      { url: "https://global.example/ping", authorization: "Bearer global-token" },
      { url: "https://global.example/global-only", authorization: "Bearer global-token" }
    ]));
    await expect(call("project-only", externalIdentity)).rejects.toThrow("can only use global MCP tools");
    await expect(call("external-only", externalIdentity)).rejects.toThrow("can only use global MCP tools");
    expect(secretGet).toHaveBeenCalledTimes(3);
  } finally {
    await app.dispose();
    await repo.cleanup();
  }
});


it("keeps Code kernels, Skills, and rules in their captured worktrees", { tags: "worktree-integration" }, async () => {
  const repo = await createWorktreeRepository();
  const external = join(repo.directory, "external");
  const global = join(root, "global");
  Object.assign(vscode.workspace, { workspaceFolders: [{ uri: vscode.Uri.file(repo.root) }], isTrusted: true });
  const app = new DextApplication(undefined, undefined, vscode.Uri.file(global));
  try {
    await repo.git("worktree", "add", "-b", "external", external);
    for (const [directory, label] of [[repo.root, "Window"], [external, "External"]] as const) {
      const skill = join(directory, ".dext", "skills", "review");
      const rules = join(directory, ".dext", "rules");
      const api = join(directory, ".dext", "api");
      await Promise.all([mkdir(join(skill, "commands"), { recursive: true }), mkdir(rules, { recursive: true }), mkdir(api, { recursive: true })]);
      await Promise.all([
        writeFile(join(skill, "SKILL.md"), `---\nname: ${label} review\ndescription: Review ${label} code.\n---\n${label} skill body.\n`),
        writeFile(join(skill, "commands", "review.md"), `# ${label} slash command\n`),
        writeFile(join(rules, "plan.md"), `${label} plan rule.\n`),
        writeFile(join(api, "review.ts"), `export const label = "${label}";\n`)
      ]);
    }
    await app.reload();
    const metadata = async (path: string): Promise<ExecutionMetadata> => ({
      worktree: { identity: await identifyGitWorktree(repo.root, path) },
      validateWorktree: async () => undefined,
      skills: ["review"],
      agent: "codex"
    });
    const [windowRun, externalRun] = await Promise.all([metadata(repo.root), metadata(external)]);
    const requests: AgentConversationRequest[] = [];
    app.runtime.setAgentRunner({
      run: async () => "unused",
      runConversation: async (request) => {
        requests.push(request);
        return request.mode === "plan" ? `Done.\n${PLAN_DOCUMENT_START}\n# Plan\n${PLAN_DOCUMENT_END}` : "Done.";
      }
    });
    await Promise.all([
      app.executeConversation("ask", "Review this.", { ...windowRun, skillLoading: "on-demand" }),
      app.executeConversation("ask", "Review this.", { ...externalRun, skillLoading: "every-turn" }),
      app.executeConversation("plan", "Plan this.", externalRun)
    ]);
    const windowAsk = requests.find(({ cwd, mode }) => cwd === windowRun.worktree!.identity.root && mode === "ask");
    const externalAsk = requests.find(({ cwd, mode }) => cwd === externalRun.worktree!.identity.root && mode === "ask");
    expect(windowAsk).toMatchObject({ permission: "read-only", allowWorkspaceWrite: false });
    expect(windowAsk?.skills).toMatchObject([{ name: "Window review", explicit: false,
      path: join(windowRun.worktree!.identity.root, ".dext", "skills", "review", "SKILL.md") }]);
    expect(externalAsk).toMatchObject({ permission: "read-only", allowWorkspaceWrite: false });
    expect(externalAsk?.skills).toMatchObject([{ name: "External review", explicit: true,
      path: join(externalRun.worktree!.identity.root, ".dext", "skills", "review", "SKILL.md") }]);
    expect(externalAsk?.input).not.toContain("External skill body.");
    expect(externalAsk?.input).not.toContain("Window skill body.");
    expect(requests.find(({ mode }) => mode === "plan")?.input).toContain("External plan rule.");
    const command = (await app.skillCatalog(externalRun.worktree!.identity.root)).resolveCommand("review", ["review"]);
    expect(command).toMatchObject({ status: "ok", command: { instruction: expect.stringContaining("External slash command") } });

    const code = vi.spyOn(DextKernelHost.prototype, "runSource").mockImplementation(async function (this: DextKernelHost, _source, metadata) {
      const root = this.workspaceRoot;
      expect(metadata?.apiRoots).toContain(join(root, ".dext", "api"));
      expect(metadata?.apiRoots).toContain(join(global, "api"));
      expect(metadata?.execution?.worktree?.identity.root).toBe(root);
      const label = await readFile(join(root, ".dext", "api", "review.ts"), "utf8");
      return { kind: "workflow", steps: [], executions: [], stdout: label };
    });
    const [windowCode, externalCode] = await Promise.all([app.executeInput("1", windowRun), app.executeInput("2", externalRun)]);
    expect(windowCode).toMatchObject({ stdout: expect.stringContaining("Window") });
    expect(externalCode).toMatchObject({ stdout: expect.stringContaining("External") });
    Object.assign(vscode.workspace, { isTrusted: false });
    await expect(app.executeInput("3", externalRun)).rejects.toThrow("A trusted local workspace is required");
    expect(code).toHaveBeenCalledTimes(2);
  } finally {
    await app.dispose();
    await repo.cleanup();
  }
});
