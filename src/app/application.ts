import { worktreeRoot, type WorktreeExecutionScope } from "../shared/contracts/worktree.js";
import { revalidateGitWorktree } from "../platform/node/worktreeGit.js";
import { applyEdits, modify } from "jsonc-parser/lib/esm/main.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative as relativePath, resolve, sep } from "node:path";
import * as vscode from "vscode";
import type { AgentAssertionSnapshot } from "../features/agents/host/agentAssertions.js";
import { DefaultAgentRunner } from "../features/agents/host/agentRouter.js";
import { FramesBridge } from "../features/agents/host/framesBridge.js";
import { VideoFrames } from "../features/conversations/host/videoFrames.js";
import { piDiscoveryIdentity, prunePiSessions } from "../features/agents/host/piAgentRunner.js";
import { installedPiPlugins } from "../features/agents/host/piPlugins.js";
import { runSingleTurnCli } from "../features/agents/host/agentRunner.js";
import { DEFAULT_AGENT_IDLE_TIMEOUT_MS, DEFAULT_AGENT_TIMEOUT_MS, MAX_AGENT_TIMEOUT_MS } from "../features/agents/domain/agentTimeout.js";
import { resolveOutputLanguage, type ResolvedOutputLanguage } from "../features/agents/domain/outputLanguage.js";
import type { ConversationTurnContext } from "../features/agents/domain/conversationInstructions.js";
import { REPAIR_OUTPUT_FIELD } from "../features/agents/domain/axAdapter.js";
import { BUILTIN_METHODS } from "../features/workflow/domain/builtins.js";
import { describeApiFlowIssue, type ApiFlow, type ApiFlowIssue } from "../features/workflow/contracts/apiFlow.js";
import { ContextResolver } from "../features/workflow/host/contextResolver.js";
import { DEXT_API_DIRECTORY, DEXT_DECLARATION_DIRECTORY, DEXT_DECLARATION_FILE, DEXT_TYPES_PATH, dextFiles, dextModuleDeclaration, dextSharedDeclaration, dextStorageFiles, dextTsconfig } from "../features/workflow/domain/dextApiTypes.js";
import { COMPOSER_GLOBAL_API_PATHS, composerGlobalApiModules, type ComposerApiSource } from "../features/workflow/domain/composerApiModules.js";
import { inputReferenceDisplayParts } from "../features/workspace/domain/fileReference.js";
import { clearHarnessPresetCache, listHarnessPresets } from "../features/agents/host/harnessPresets.js";
import { isIgnored, parseIgnoreRules, type IgnoreRule } from "../features/workspace/domain/ignoreRules.js";
import { MethodRegistry } from "../features/workflow/domain/registry.js";
import { agentResultCandidates, parseAgentResult } from "../shared/protocol/resultBoundary.js";
import { createResultRepair } from "../features/agents/host/resultRepair.js";
import { DextRuntime } from "../features/workflow/host/runtime.js";
import { SkillCatalog } from "../features/workflow/host/skillCatalog.js";
import { isSkillId } from "../features/workflow/contracts/skill.js";
import type { CallableDefinition, CodeRef, ExecutionMetadata, InputExecutionResponse, InvocationAst, RuntimeResponse } from "../shared/contracts/types.js";
import { AGENT_PERMISSIONS, DEFAULT_AGENT_PROFILE_IDS, SUPPORTED_AGENT_PROFILE_IDS, type AgentProfile, type AgentProvider, type AgentSelection, type WritableAgentPermission } from "../features/agents/contracts/agent.js";
import { AgentProfileStore } from "../features/agents/host/agentProfiles.js";
import { DEFAULT_DISPATCH_CONCURRENCY, DextKernelHost } from "../runner/dextHost.js";
import { VsCodeContextHost, worktreeUriAllowed } from "../platform/vscode/contextHost.js";
import { applyPatchHandler } from "../platform/vscode/patchHost.js";
import { execute, terminalRunHandler } from "../platform/vscode/terminalHost.js";
import { loadEditorTokenTheme } from "../platform/vscode/theme.js";
import type { SidebarState } from "../platform/webviewProtocol.js";

import { parseMcpManifest } from "../features/mcp/domain/mcpManifest.js";
import { McpToolRegistry, authDiagnostic, mcpCredentialKind, redactedMcpUrl } from "../features/mcp/host/mcpRegistry.js";
import { McpImageCache } from "../features/mcp/host/mcpImageCache.js";
import type { McpCredentialKind, McpDiscoveredTool, McpServerConfig, McpToolConfig } from "../features/mcp/contracts/mcp.js";
import { McpAccessTokenStore } from "../features/mcp/host/mcpSecrets.js";
import { DEFAULT_PLAN_DIRECTORY, planFileName, planPathSegments } from "../features/conversations/domain/planFile.js";
import { splitPlanResponse } from "../features/conversations/domain/planResponse.js";
import { DextStorage, type StorageLocation } from "../platform/vscode/dextStorage.js";
import { RESOURCE_DIRECTORIES, mergeResourceFiles, resourceFileLabels, resourceFileName, resourceFilePathSegments, resourceFiles, resourcePathSegments, RESOURCE_DRAFT_SCHEMA, resourcePrompt, type ResourceDocument, type ResourceFileLimits, type ResourceKind, type ResourceScope, type ResourceSession, type ResourceTarget } from "../features/resources/contracts/resourceSession.js";
import { skillEntryId, type ResourcePackRef } from "../features/resources/contracts/resourceDocuments.js";
import { importSkillPack, preflightSkillPack, SKILL_PACK_MAX_FILES, SKILL_PACK_MAX_BYTES, SKILL_FILE_MAX_BYTES, SKILL_SUPPORT_FILE_MAX_BYTES, type ImportSkillPackOptions, type SkillPackDraft } from "../features/resources/host/skillImporter.js";
import { isSkillPackId, normalizeSkillPackManifest, skillPackId, SKILL_PACK_MANIFEST_FILE, SKILL_PACK_SOURCE_FILE, SKILL_PACKS_DIRECTORY, SKILLS_DIRECTORY, type SkillPackManifest } from "../features/resources/domain/skillPack.js";
import { buildSkillPackUpgradePlan, compareSkillPackContent, type InstalledSkillPack } from "../features/resources/domain/skillPackUpgrade.js";
import { looksLikeGithubUrl } from "../features/resources/domain/skillSource.js";
import {
  parseSkillImportSelectionText,
  skillImportPrompt,
  SKILL_IMPORT_SELECTION_JSON_SCHEMA,
  type SkillImportAnalyzer
} from "../features/resources/domain/skillImportAnalysis.js";
import { insideRealRoot, insideRoot } from "../platform/node/insideRoot.js";

/** How many API modules the composer's TypeScript worker is given, and how many
 * bytes of source, so a large workspace cannot flood the Webview channel. */
const COMPOSER_MODULE_LIMIT = 200;
const COMPOSER_MODULE_BYTES = 2 * 1024 * 1024;
/** `@types/node` is 72 files today; the cap keeps a substituted package from
 * flooding the same channel. */
const COMPOSER_NODE_TYPES_LIMIT = 200;
const COMPOSER_NODE_CACHE_LIMIT = 4;
const COMPOSER_NODE_CACHE_CHARS = 4 * 1024 * 1024;

/** A repository ships its own `.dext/mcp` manifests, and an untrusted workspace still
 * has them read on every activation, so the walk is bounded in file size and count. */
const MCP_MANIFEST_LIMIT = 200;

function parseDraftObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
const MCP_MANIFEST_BYTES = 256 * 1024;

export interface SkillPackUpgradeConfirmation {
  label: string;
  detail: string;
  from: string;
  to: string;
  remove: string[];
}

export interface SkillPackUpgradeHost {
  confirm(plan: SkillPackUpgradeConfirmation): Promise<boolean>;
  dirtyPaths(): readonly string[];
  trash(path: string): Promise<void>;
}

export interface SkillPackUpgradeResult {
  updated: boolean;
  cancelled?: boolean;
  /** Release metadata was rewritten without replacing any pack content. */
  refreshed?: boolean;
  name: string;
  from: string;
  to: string;
  /** Short commit pins, when the replacement moved to another commit. */
  commitFrom?: string;
  commitTo?: string;
}

function skillPackRelease(manifest: Pick<SkillPackManifest, "upstreamVersion" | "releaseTag" | "commit">): string {
  if (manifest.releaseTag) return manifest.releaseTag;
  if (manifest.upstreamVersion) return `v${manifest.upstreamVersion.replace(/^v/i, "")}`;
  return manifest.commit ? manifest.commit.slice(0, 7) : "unknown";
}

function shortCommit(commit: string | undefined): string | undefined {
  return commit ? commit.slice(0, 7) : undefined;
}

/** The TypeScript sources below an API root, without requiring a workspace folder.
 * `workspace.findFiles` searches the workspace, while Dext's global API directory lives
 * in global storage; reading it directly keeps both roots on one code path. */
async function apiSourceFiles(root: vscode.Uri, limit: number, pattern: RegExp = /\.(ts|mts)$/i): Promise<vscode.Uri[]> {
  const files: vscode.Uri[] = [];
  const directories = [root];
  while (directories.length && files.length < limit) {
    const directory = directories.shift()!;
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(directory);
    } catch {
      continue;
    }
    for (const [name, type] of entries.sort(([left], [right]) => left.localeCompare(right))) {
      if (files.length >= limit) break;
      const uri = vscode.Uri.joinPath(directory, name);
      if (type === vscode.FileType.Directory) {
        if (name !== "node_modules") directories.push(uri);
      } else if (type === vscode.FileType.File && pattern.test(name)) {
        files.push(uri);
      }
    }
  }
  return files;
}

/**
 * The `@types/node` declaration files a workspace has installed, keyed by their path
 * below the package, so the composer can register them as virtual files.
 *
 * The files reference each other by ambient `node:*` specifier, so registering all of
 * them is what `/// <reference types="node" />` does for a generated API file in VS
 * Code; the relative `/// <reference path>` lines in the tree resolve because the path
 * below the package is preserved. A root without the package yields nothing, and the
 * next root is tried.
 */
async function composerNodeTypes(
  roots: readonly vscode.Uri[], cache: Map<string, Map<string, ComposerNodeType>>
): Promise<{ path: string; content: string }[]> {
  for (const root of roots) {
    const files = await apiSourceFiles(root, COMPOSER_NODE_TYPES_LIMIT, /\.d\.ts$/i);
    const previous = cache.get(root.fsPath);
    const sources = await Promise.all(files.map(async (uri): Promise<ComposerNodeType | undefined> => {
      const path = relativePath(root.fsPath, uri.fsPath).replaceAll("\\", "/");
      let stamp: string | undefined;
      try {
        const { mtime, ctime, size } = await vscode.workspace.fs.stat(uri);
        stamp = `${mtime}:${ctime}:${size}`;
      } catch { /* A provider without file metadata can still supply the source. */ }
      const saved = previous?.get(path);
      if (stamp !== undefined && saved?.stamp === stamp) return saved;
      try {
        return { path, content: new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)), stamp };
      } catch {
        return undefined;
      }
    }));
    const present = sources.filter((source) => source !== undefined);
    cache.delete(root.fsPath);
    if (present.length) {
      if (present.reduce((size, source) => size + source.content.length, 0) <= COMPOSER_NODE_CACHE_CHARS) {
        cache.set(root.fsPath, new Map(present.map((source) => [source.path, source])));
        if (cache.size > COMPOSER_NODE_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      }
      return present.map(({ path, content }) => ({ path, content }));
    }
  }
  return [];
}

interface ComposerNodeType {
  path: string;
  content: string;
  stamp: string | undefined;
}

/** Registry diagnostics name the server they rejected. Keeping the reason lets
 * a later "unknown API" explain the real cause instead of only "not connected". */
function mcpRejectionReasons(diagnostics: readonly string[]): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const message of diagnostics) {
    const match = /^MCP server '([^']+)' (.+)$/.exec(message);
    const name = match?.[1];
    const reason = match?.[2];
    if (name && reason) reasons.set(name, reason);
  }
  return reasons;
}

export class DextApplication {
  onApiReload: (() => void) | undefined;
  private readonly composerNodeCache = new Map<string, Map<string, ComposerNodeType>>();
  readonly registry = new MethodRegistry();
  private readonly contextResolver = new ContextResolver(new VsCodeContextHost());
  readonly runtime = new DextRuntime(
    this.registry,
    this.contextResolver,
    undefined,
    {
      terminalRun: terminalRunHandler,
      applyPatch: applyPatchHandler,
      queuePlanExecution: async ({ arguments: args, metadata }) => {
        if (!metadata.canQueuePlanExecution) throw new Error("executePlan requires a Dext Code conversation.");
        const planPath = await this.validateQueuedPlan(args.planPath, args.planHash, metadata);
        return { kind: "plan", planPath, text: "Plan queued for execution after this Code turn succeeds." };
      }
    }
  );
  /** The TypeScript kernels, one per concurrent Code conversation, created on first
   * use so a workspace without Code runs never pays for a child process. */
  private kernels: DextKernelHost[] = [];
  /** Kernels handed to a run that has not reached the kernel yet: a second
   * conversation must not reuse one, and pruning must not dispose it. */
  private readonly reservedKernels = new Set<DextKernelHost>();
  private readonly kernelWorktrees = new WeakMap<DextKernelHost, WorktreeExecutionScope["identity"]>();
  private dispatchConcurrency = DEFAULT_DISPATCH_CONCURRENCY;
  private configDiagnostics: string[] = [];
  /** The video-frame tool's private pipe; started once, disposed with Dext. */
  private frames: FramesBridge | undefined;

  /**
   * The workspace's generated declaration when it has one, otherwise the built-in
   * copy in Dext's own storage.
   *
   * A workspace that imports `dext` commits `.dext/api/dext.d.ts` — generated, and
   * the file its `tsconfig.json` maps `dext` at — so that is the declaration to open.
   * The storage copy is the fallback for a workspace that has no generated project
   * yet, and it is a pure function of the built-in registry, so one copy per
   * installation is enough.
   *
   * Neither path is in `dist/`: that is a build output, and a mapping into it would
   * turn a missing or rebuilt artifact into a TypeScript error inside the user's own
   * source file (`File '…/dist/dext.d.ts' is not a module`).
   */
  dextTypesPath(): string {
    const workspace = this.workspaceDeclarationPath();
    if (workspace && existsSync(workspace)) return workspace;
    return vscode.Uri.joinPath(this.storage.globalStorageUri, DEXT_DECLARATION_DIRECTORY, DEXT_DECLARATION_FILE).fsPath;
  }

  /** The declaration the editor's project files should describe right now: the
   * built-in surface plus the MCP tools this workspace's own manifests declare. */
  dextDeclaration(): string {
    return this.declarationText;
  }

  /**
   * What the composer's TypeScript worker needs to describe the workspace's own APIs.
   *
   * Monaco has no filesystem, so it cannot read `.dext/api`: the sources travel with
   * the declaration and are registered as virtual files, and `apiPaths` is the same
   * `dext/api/*` mapping the generated `.dext/tsconfig.json` gives VS Code — so a
   * specifier completes and type-checks the same way in both places. Without this the
   * composer resolved the built-in `dext` module and nothing else, and a correct
   * `import { commit } from "dext/api/git/commit"` was a `Cannot find module` there.
   *
   * Global APIs are included too, though the generated project deliberately omits them:
   * a committed mapping cannot name Dext's machine-local storage. The composer's extra
   * libraries are not committed, so it appends one virtual directory after the project
   * mapping; a project API still wins when both roots supply the same id.
   *
   * A workspace larger than the budget keeps the modules that fit, newest path first,
   * rather than sending nothing: completion for the rest still comes from the
   * generated project in VS Code.
   *
   * `nodeTypes` is the same idea for the Node built-ins an API imports: `import fs from
   * "node:fs/promises"` runs in the kernel, but the composer's worker has no
   * filesystem and no `node_modules`, so without those declarations every `node:*`
   * import was a `Cannot find module` that also disabled Run. They come from the
   * project's own install — `.dext` first, because that is where an API file is told to
   * install them, then the workspace root — so the composer types the Node its code
   * actually runs on rather than one Dext would ship.
   */
  async composerTypes(worktree?: WorktreeExecutionScope): Promise<{ declaration: string; apiPaths: string[]; modules: { path: string; specifier: string; content: string }[]; nodeTypes: { path: string; content: string }[] }> {
    const projectPaths = (JSON.parse(dextTsconfig(undefined, this.projectApiDirs())) as {
      compilerOptions: { paths: Record<string, string[]> };
    }).compilerOptions.paths["dext/api/*"] ?? [];
    const apiPaths = [...projectPaths, ...COMPOSER_GLOBAL_API_PATHS];
    const modules: { path: string; specifier: string; content: string }[] = [];
    let bytes = 0;
    const root = worktree ? vscode.Uri.file(worktreeRoot(worktree))
      : vscode.workspace.workspaceFolders?.find((workspace) => workspace.uri.scheme === "file")?.uri;
    if (root) {
      for (const directory of this.projectApiDirs()) {
        if (modules.length >= COMPOSER_MODULE_LIMIT || bytes >= COMPOSER_MODULE_BYTES) break;
        const found = await vscode.workspace.findFiles(
          new vscode.RelativePattern(root, `${directory}/**/*.{ts,mts}`),
          "**/node_modules/**",
          COMPOSER_MODULE_LIMIT
        );
        for (const uri of found.sort((left, right) => left.fsPath.localeCompare(right.fsPath))) {
          if (modules.length >= COMPOSER_MODULE_LIMIT) break;
          if (worktree && !await worktreeUriAllowed(worktree, uri)) continue;
          const relative = relativePath(root.fsPath, uri.fsPath).replaceAll("\\", "/");
          if (!relative) continue;
          const virtual = relative.startsWith(".dext/") ? relative.slice(".dext/".length) : `../${relative}`;
          // The generated declaration is already registered as the ambient lib.
          if (virtual === DEXT_TYPES_PATH) continue;
          // The alias is `dext/api/<id>` whatever directory the module lives in, so the
          // id is the path below the API directory the file was found in.
          const id = relativePath(directory, relative).replaceAll("\\", "/").replace(/\.(ts|mts)$/, "");
          let content: string;
          try {
            content = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
          } catch {
            continue;
          }
          bytes += content.length;
          modules.push({ path: virtual, specifier: `dext/api/${id}`, content });
        }
      }
    }
    const globalRoot = vscode.Uri.joinPath(this.storage.globalStorageUri, "api");
    const globalSources: ComposerApiSource[] = [];
    for (const uri of await apiSourceFiles(globalRoot, Math.max(0, COMPOSER_MODULE_LIMIT - modules.length))) {
      if (modules.length + globalSources.length >= COMPOSER_MODULE_LIMIT || bytes >= COMPOSER_MODULE_BYTES) break;
      if (!insideRoot(globalRoot.fsPath, uri.fsPath, { allowRoot: false })) continue;
      const relative = relativePath(globalRoot.fsPath, uri.fsPath).replaceAll("\\", "/");
      let content: string;
      try {
        content = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      } catch {
        continue;
      }
      bytes += content.length;
      globalSources.push({ relative, content });
    }
    modules.push(...composerGlobalApiModules(modules, globalSources));
    const nodeTypes: { path: string; content: string }[] = [];
    if (root) {
      const packageRoot = (prefix: string[]): vscode.Uri =>
        vscode.Uri.joinPath(root, ...prefix, "node_modules", "@types", "node");
      nodeTypes.push(...await composerNodeTypes([packageRoot([".dext"]), packageRoot([])], this.composerNodeCache));
    }
    const declaration = this.isExternalWorktree(worktree) ? dextModuleDeclaration(this.globalMcpMethods.list()) : this.declarationText;
    return { declaration, apiPaths, modules, nodeTypes };
  }

  /**
   * Directories the `dext/api/<id>` alias resolves against, most specific first.
   * `.dext/api` always comes first, so a configured directory cannot shadow a
   * workspace API; `dext.apiDirectories` adds roots
   * after it, then global storage.
   */
  apiRoots(root = this.workspaceRoot): string[] {
    const roots: string[] = [];
    const add = (root: string): void => { if (root && !roots.includes(root)) roots.push(root); };
    add(vscode.Uri.joinPath(vscode.Uri.file(root), ".dext", "api").fsPath);
    const folder = root === this.workspaceRoot
      ? vscode.workspace.workspaceFolders?.find((workspace) => workspace.uri.scheme === "file")?.uri
      : vscode.Uri.file(root);
    for (const entry of this.workspaceDirectories("apiDirectories")) {
      add(vscode.Uri.joinPath(folder ?? vscode.Uri.file(root), ...entry.split("/")).fsPath);
    }
    add(vscode.Uri.joinPath(this.storage.globalStorageUri, "api").fsPath);
    return roots;
  }

  /** The workspace-relative directories a `dext.*Directories` setting adds, in order.
   * An entry that is not a safe relative path is ignored, so one bad value cannot
   * take the whole reload down. */
  private workspaceDirectories(key: "apiDirectories" | "skillDirectories" | "mcpDirectories"): string[] {
    const configured: unknown = vscode.workspace.getConfiguration("dext").get(key);
    if (!Array.isArray(configured)) return [];
    const directories: string[] = [];
    for (const entry of configured) {
      if (typeof entry !== "string") continue;
      try { directories.push(planPathSegments(entry).join("/")); } catch { /* an unusable path is ignored */ }
    }
    return directories;
  }

  /** Skill ids the composer's Input menu leaves out. They stay installed, so
   * an API or an already stored selection can still load them. */
  private hiddenSkillIds(): Set<string> {
    const configured: unknown = vscode.workspace.getConfiguration("dext").get("hiddenSkills");
    return new Set(Array.isArray(configured) ? configured.filter(isSkillId) : []);
  }

  /** Flips one Skill's Input-menu visibility. The workspace setting outlives a
   * Skill pack upgrade, unlike a flag inside SKILL.md. */
  async toggleHiddenSkill(id: string): Promise<boolean> {
    if (!isSkillId(id)) throw new Error(`Unsafe Skill id '${String(id)}'.`);
    const hidden = !this.hiddenSkillIds().has(id);
    await this.setHiddenSkills([id], hidden);
    return hidden;
  }

  /** Hides or shows several Skills in one write; a pack row uses this. */
  async setHiddenSkills(ids: readonly string[], hidden: boolean): Promise<void> {
    if (!vscode.workspace.workspaceFolders?.length) throw new Error("Hiding a Skill from the Input menu needs an open workspace.");
    const next = this.hiddenSkillIds();
    for (const id of ids) {
      if (!isSkillId(id)) continue;
      if (hidden) next.add(id); else next.delete(id);
    }
    await vscode.workspace.getConfiguration("dext").update("hiddenSkills", [...next].sort(), vscode.ConfigurationTarget.Workspace);
  }

  /** Hides every Skill of a pack, or shows them all when any is hidden. */
  async toggleSkillPackVisibility(packId: string, scope?: ResourceScope): Promise<boolean> {
    const skills = (await this.listResources("skill"))
      .filter((item) => item.pack?.id === packId && (!scope || item.scope === scope))
      .flatMap((item) => {
        const id = skillEntryId({ kind: "skill", path: item.path });
        return id ? [id] : [];
      });
    if (!skills.length) throw new Error(`Skill pack '${packId}' has no installed Skills.`);
    const hidden = new Set(this.hiddenSkillIds());
    const hide = skills.some((id) => !hidden.has(id));
    await this.setHiddenSkills(skills, hide);
    return hide;
  }

  /** The workspace-relative directory saved plans go in, or the default. */
  private planDirectory(): string {
    const configured: unknown = vscode.workspace.getConfiguration("dext").get("planDirectory");
    if (typeof configured !== "string") return DEFAULT_PLAN_DIRECTORY;
    try { return planPathSegments(configured).join("/"); } catch { return DEFAULT_PLAN_DIRECTORY; }
  }
  private workspaceRoot = process.cwd();
  private workspaceUri: vscode.Uri | undefined;
  private workspaceTrusted = false;
  private resourceWrite: Promise<void> = Promise.resolve();
  /** Static API flow analysis for creation rules. Absent in hostless unit setups. */
  private apiFlowAnalyzer: ((content: string, entryName?: string) => Promise<ApiFlow>) | undefined;
  private globalDiagnostics: string[] = [];
  /** Why a configured server was dropped, by server name; a rejected server is
   * absent from the registry, so this is the only place that reason survives. */
  private mcpServerRejections = new Map<string, string>();
  /** Built-in host tool resolved per turn; a user setting and a saved model can disable it. */
  /** The declaration the current workspace's generated project describes: the
   * built-in surface plus the MCP tools its own manifests declare. Rebuilt on every
   * reload from the same registry the kernel executes. */
  private declarationText: string = dextModuleDeclaration();
  readonly skills = new SkillCatalog();
  readonly mcp = new McpToolRegistry();
  private readonly globalMcp = new McpToolRegistry();
  private readonly globalMcpMethods = new MethodRegistry();
  /** The sidebar Webview translates cached images into resource URLs; the
   * token never enters the URL or the Webview. */
  private mcpImageWebview: vscode.Webview | undefined;
  readonly agents: AgentProfileStore;
  private readonly agentRunner: DefaultAgentRunner;
  /** The normalized `dext.agent.*` limits. Kept in fields because the one-shot
   * result repair budgets itself from the same settings as any other turn
   * rather than from a private constant. */
  private agentTimeoutMs = DEFAULT_AGENT_TIMEOUT_MS;
  private agentIdleTimeoutMs = DEFAULT_AGENT_IDLE_TIMEOUT_MS;
  private readonly mcpSecrets: McpAccessTokenStore | undefined;
  /** Kept beside the runtime copy so prompts follow the same setting. */
  private resolvedOutputLanguage: ResolvedOutputLanguage | undefined;
  readonly storage: DextStorage;
  /** Dext's extension state; a tab that outlives its close keeps its marks here. */
  readonly globalState: vscode.Memento | undefined;

  /**
   * The same syntax-only analyser the API detail page uses. New APIs are rejected
   * when a function breaks the single-purpose wrapper rule; existing APIs stay
   * editable and only show the flow issues.
   */
  setApiFlowAnalyzer(analyzer: ((content: string, entryName?: string) => Promise<ApiFlow>) | undefined): void {
    this.apiFlowAnalyzer = analyzer;
  }

  /** The draft preview shows the same flow the API page does. */
  async apiFlow(content: string, entryName?: string): Promise<ApiFlow | undefined> {
    return this.apiFlowAnalyzer?.(content, entryName);
  }

  private async apiFlowIssues(content: string): Promise<ApiFlowIssue[]> {
    if (!this.apiFlowAnalyzer) return [];
    return (await this.apiFlowAnalyzer(content)).issues.filter((issue) => issue.severity === "error");
  }

  private apiFlowIssueText(issues: readonly ApiFlowIssue[]): string {
    return ["API flow issues:", ...issues.map((issue) => `- ${describeApiFlowIssue(issue)}`)].join("\n");
  }

  /** Called by the sidebar when its Webview exists. A cached MCP image URL is
   * only usable in a Webview whose localResourceRoots include global storage. */
  setMcpImageWebview(webview: vscode.Webview | undefined): void {
    this.mcpImageWebview = webview;
  }

  constructor(globalState?: vscode.Memento, secretStorage?: vscode.SecretStorage, globalStorageUri?: vscode.Uri) {
    this.globalState = globalState;
    // Extension activation always supplies VS Code's Dext-specific global
    // storage root. The plain file URI keeps lightweight hostless tests from
    // needing to implement Uri.joinPath just to construct the application.
    this.storage = new DextStorage(globalStorageUri ?? vscode.Uri.file(process.cwd()));
    const imageCache = new McpImageCache({
      directory: join(this.storage.globalStorageUri.fsPath, "mcp-media"),
      toUrl: (filePath) => this.mcpImageWebview?.asWebviewUri(vscode.Uri.file(filePath)).toString()
    });
    this.mcp.setImageCache(imageCache);
    this.globalMcp.setImageCache(imageCache);
    this.agentRunner = new DefaultAgentRunner();
    const piSessions = join(this.storage.globalStorageUri.fsPath, "pi-sessions");
    this.agentRunner.pi.configure({ sessionDirectory: piSessions });
    void prunePiSessions(piSessions);
    // Load once during extension startup. Later launches reuse this snapshot;
    // Configure Agent and a fresh Harness selection explicitly refresh it.
    void this.agentRunner.harness.preloadSettings();
    this.runtime.setAgentRunner(this.agentRunner);
    this.agents = new AgentProfileStore(globalState);
    this.agentRunner.pi.onModels = (profile, discovery, discoveryKey) => {
      const saved = this.agents.list().find((item) => item.id === profile.id);
      if (saved?.command !== profile.command || discoveryKey !== this.piDiscoveryKey()) return;
      const previous = new Map((saved.modelOptions ?? []).map((option) => [option.id, option]));
      const modelOptions = discovery.options.map((option) => option.reasoningEfforts.length ? option : { ...option, reasoningEfforts: previous.get(option.id)?.reasoningEfforts ?? [] });
      this.updateAgentProfile({ ...saved, models: modelOptions.map((option) => option.id), modelOptions, defaults: discovery.defaults });
    };
    this.agentRunner.harness.onModels = (profile, options) => {
      const saved = this.agents.list().find((item) => item.id === profile.id);
      const modelOptions = [...(saved?.modelOptions ?? []).filter((item) => !options.some((next) => next.id === item.id)), ...options];
      this.updateAgentProfile({ ...profile, ...(saved?.presets ? { presets: saved.presets } : {}), models: modelOptions.map((item) => item.id), modelOptions });
    };
    if (secretStorage) {
      const mcpSecrets = new McpAccessTokenStore(secretStorage, () => this.workspaceUri?.toString());
      this.mcpSecrets = mcpSecrets;
      this.mcp.setAccessTokenProvider(async (server) => mcpSecrets.get(
        server.name,
        server.scope === "global" ? "global" : "workspace",
        mcpCredentialKind(server)
      ));
      this.globalMcp.setAccessTokenProvider((server) => mcpSecrets.get(server.name, "global", mcpCredentialKind(server)));
    }
    this.registry.registerMany(BUILTIN_METHODS, "builtin");
    this.refreshAgentProfiles();
    this.runtime.setAgentSelection(this.agents.currentSelection());
    this.runtime.setScopedContextResolver((scope) => new ContextResolver(new VsCodeContextHost(scope)));
    this.runtime.setSkillLoader(async (skill, workspace, agent, root) => (await this.skillCatalog(root)).load(skill, root, workspace.path, agent));
    this.runtime.setConversationSkillLookup(async (id, root, agent) => (await this.skillCatalog(root)).describeForConversation(id, root, agent));
    this.runtime.setRuleLoader(async (path, root) => {
      try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path));
        return new TextDecoder().decode(bytes);
      } catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
          const projectRulesRoot = vscode.Uri.joinPath(vscode.Uri.file(root), ".dext", "rules").fsPath;
          const relativePath = path.startsWith(`${projectRulesRoot}${sep}`)
            ? path.slice(projectRulesRoot.length + 1)
            : undefined;
          if (relativePath) {
            try {
              const globalFile = vscode.Uri.joinPath(this.storage.globalStorageUri, "rules", ...relativePath.split(/[\\\\/]/));
              const bytes = await vscode.workspace.fs.readFile(globalFile);
              return new TextDecoder().decode(bytes);
            } catch (globalError) {
              if (globalError instanceof vscode.FileSystemError && globalError.code === "FileNotFound") return undefined;
              throw globalError;
            }
          }
          return undefined;
        }
        throw error;
      }
    });
    this.runtime.setTemplateRoot(this.storage.globalStorageUri.fsPath);
    this.runtime.setMcpCaller((tool, input, onProcessEvent) => this.mcp.call(tool, input, {
      ...(onProcessEvent ? { onProcessEvent } : {})
    }));
    this.runtime.setGlobalMcp(this.globalMcpMethods, (tool, input, onProcessEvent) => this.globalMcp.call(tool, input, {
      ...(onProcessEvent ? { onProcessEvent } : {})
    }));
    // Single result boundary: tolerant parse plus one bounded read-only repair
    // attempt. The transport is chosen here per profile; the core predictor
    // itself stays hostless.
    this.runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async (request) => {
        if (request.profile.provider !== "codex" && request.profile.provider !== "claude") {
          return { diagnostics: `Result repair is not available for '${request.profile.label}'.` };
        }
        const snapshot = await this.resultRepairSnapshot();
        return createResultRepair({
          contract: request.contract,
          outputField: REPAIR_OUTPUT_FIELD,
          transport: (prompt, signal) => runSingleTurnCli({
            profile: request.profile,
            cwd: request.cwd,
            prompt,
            // A repair is budgeted exactly like the turn it is repairing: the
            // limits the user configured, not a hardcoded cap. With the default
            // unlimited total limit it is bounded by the idle limit and by the
            // outer turn's cancellation signal instead.
            timeoutMs: this.agentTimeoutMs,
            idleTimeoutMs: this.agentIdleTimeoutMs,
            ...(signal ? { signal } : {})
          })
        }).repair({ ...request, snapshot });
      }
    });
  }

  /** Workspace facts for the preview-result assertions. Read at repair time so
   * the conflict checks see the current disk state. */
  private async resultRepairSnapshot(): Promise<AgentAssertionSnapshot> {
    const root = this.workspaceUri ?? vscode.Uri.file(this.workspaceRoot);
    const rules: IgnoreRule[] = [];
    for (const name of [".gitignore", ".dextignore"]) {
      try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, name));
        rules.push(...parseIgnoreRules(new TextDecoder().decode(bytes)));
      } catch {
        // A missing ignore file is the normal case.
      }
    }
    return {
      // Result repair is always read-only, so the hard workspace checks run.
      apply: false,
      resolve: (uri) => {
        try {
          const parsed = vscode.Uri.parse(uri, true);
          const folder = vscode.workspace.getWorkspaceFolder(parsed);
          if (parsed.scheme !== "file" || !folder) return undefined;
          const relativePath = vscode.workspace.asRelativePath(parsed, false).replaceAll("\\", "/");
          return insideRoot(folder.uri.fsPath, parsed.fsPath) ? relativePath : undefined;
        } catch {
          return undefined;
        }
      },
      read: async (relativePath) => {
        try {
          const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, ...relativePath.split("/")));
          return new TextDecoder().decode(bytes);
        } catch {
          return undefined;
        }
      },
      isIgnored: (relativePath) => isIgnored(rules, relativePath)
    };
  }

  private readonly loadingSkillCatalogs = new Map<string, Promise<SkillCatalog>>();

  async skillCatalog(root = this.workspaceRoot): Promise<SkillCatalog> {
    if (!relativePath(this.workspaceRoot, root)) return this.skills;
    const existing = this.loadingSkillCatalogs.get(root);
    if (existing) return existing;
    const catalog = new SkillCatalog();
    const loading = catalog.reload(root, this.workspaceDirectories("skillDirectories"), join(this.storage.globalStorageUri.fsPath, "skills"), true)
      .then(() => catalog);
    this.loadingSkillCatalogs.set(root, loading);
    try { return await loading; }
    finally { this.loadingSkillCatalogs.delete(root); }
  }

  async reload(): Promise<void> {
    this.registry.clearExternal();
    const diagnostics: string[] = [];
    const folder = vscode.workspace.workspaceFolders?.[0];
    this.workspaceUri = folder?.uri;
    const root = folder?.uri.fsPath ?? process.cwd();
    this.resetCliDiscovery();
    this.workspaceRoot = folder?.uri.scheme === "file" ? await realpath(root).catch(() => root) : root;
    this.workspaceTrusted = vscode.workspace.isTrusted && folder?.uri.scheme === "file";
    this.runtime.setWorkspaceRoot(this.workspaceRoot);
    this.runtime.setWorkspaceTrusted(this.workspaceTrusted);
    this.applyTimeoutSettings();
    this.applyAgentPermissionSettings();
    this.applyOutputLanguageSettings();
    const skillDirs = this.workspaceDirectories("skillDirectories");
    const [mcpManifests, globalMcpManifests] = await Promise.all([
      this.loadMcpManifests(folder), this.loadMcpManifests(undefined)
    ]);
    this.configureGlobalMcp(globalMcpManifests);
    // The declaration a project commits is generated from its own manifests only: a
    // global manifest lives on one machine, and the committed file has to be the same
    // text for everyone who checks out the repository.
    this.declarationText = dextModuleDeclaration(mcpManifests.projectMethods);
    const mcpRegistryDiagnostics = [
      ...this.mcp.setServers(mcpManifests.servers),
      ...this.mcp.setTools(mcpManifests.tools)
    ];
    this.mcpServerRejections = mcpRejectionReasons(mcpRegistryDiagnostics);
    this.runtime.setMcpServerDiagnostics(mcpRegistryDiagnostics);
    diagnostics.push(...mcpManifests.diagnostics, ...mcpRegistryDiagnostics);
    const activeMcpTools = new Set(this.mcp.list().map((tool) => `${tool.server}.${tool.tool}`));
    this.registry.registerMany(
      mcpManifests.methods.filter((method) => activeMcpTools.has(method.id.slice("mcp.".length))),
      "project"
    );
    // A manifest method whose server is not connected is deliberately not
    // registered. Remembering the declared set lets a later failure say
    // "server not connected" instead of "unknown name".
    this.runtime.setDeclaredMcpTools(mcpManifests.methods.map((method) => method.id));
    try {
      await this.skills.reload(this.workspaceRoot, skillDirs, vscode.Uri.joinPath(this.storage.globalStorageUri, "skills").fsPath);
    } catch (error) {
      diagnostics.push(`Skill discovery: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.onApiReload?.();
    const nonMcpDiagnostics = diagnostics.filter((message) =>
      !mcpManifests.diagnostics.includes(message) && !mcpRegistryDiagnostics.includes(message)
    );
    this.configDiagnostics = [
      ...mcpManifests.projectDiagnostics,
      ...nonMcpDiagnostics
    ];
    this.globalDiagnostics = [
      ...mcpManifests.globalDiagnostics,
      ...mcpRegistryDiagnostics
    ];
    await this.writeDextTypes(mcpManifests.projectMethods);
  }

  /**
   * Keep the editor's view of `dext` in step with the registry.
   *
   * The workspace's own project files are the mapping the editor uses, and they are
   * generated into the workspace because every path in them is relative: the same
   * files work on another machine and in CI. The storage copy stays as the fallback
   * for a workspace that has no generated project yet, and the storage project beside
   * it is what maps `dext` for the global APIs under its own `api/`.
   */
  private async writeDextTypes(methods: readonly CallableDefinition[]): Promise<void> {
    try {
      const directory = vscode.Uri.joinPath(this.storage.globalStorageUri, DEXT_DECLARATION_DIRECTORY);
      await vscode.workspace.fs.createDirectory(directory);
      await this.writeIfChanged(vscode.Uri.joinPath(directory, DEXT_DECLARATION_FILE), dextSharedDeclaration());
      await this.writeProjectFiles(this.storage.globalStorageUri, dextStorageFiles());
      await this.writeWorkspaceDextProject(methods);
    } catch {
      // A read-only or virtual workspace cannot hold the generated project; the
      // editor simply falls back to its own TypeScript defaults.
    }
  }

  /** Writes `content` only when the file differs, so a reload does not touch mtimes. */
  private async writeIfChanged(uri: vscode.Uri, content: string): Promise<void> {
    try {
      const current = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      // Line endings are the checkout's business: the generated text is LF, and a
      // repository with `core.autocrlf` hands the committed file back as CRLF, which
      // is not a reason to rewrite it (and would churn every reload).
      if (current.replace(/\r\n/g, "\n") === content) return;
    } catch {
      // Missing: write it below.
    }
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
  }

  /**
   * Writes the generated project a workspace commits: the declaration beside its
   * APIs, the `paths` project that maps `dext` at it, and the ESM marker.
   *
   * Every path in those files is relative, so the same files work on another machine
   * and in CI — the reason Dext generates them into the project instead of pointing a
   * mapping at its own storage. The declaration is not only the built-in surface: a
   * workspace's own MCP manifests declare tools, and typing them is what keeps the
   * editor and the kernel agreeing about `mcp.<server>.<tool>`.
   */
  private async writeWorkspaceDextProject(methods: readonly CallableDefinition[]): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.find((workspace) => workspace.uri.scheme === "file");
    if (!folder) return;
    if (!await this.workspaceImportsDext(folder)) return;
    await this.writeProjectFiles(vscode.Uri.joinPath(folder.uri, ".dext"), dextFiles(methods, this.projectApiDirs()));
  }

  /** Writes generated project files below `root`. A `createOnly` file is left as it is
   * once it exists: its dependencies and scripts belong to whoever owns the project. */
  private async writeProjectFiles(root: vscode.Uri, files: readonly { path: string; content: string; createOnly?: boolean }[]): Promise<void> {
    await vscode.workspace.fs.createDirectory(root);
    for (const file of files) {
      const uri = vscode.Uri.joinPath(root, ...file.path.split("/"));
      if (file.createOnly) {
        try {
          await vscode.workspace.fs.stat(uri);
          continue;
        } catch (error) {
          if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error;
        }
      }
      await this.writeIfChanged(uri, file.content);
    }
  }

  /**
   * The directories `dext/api/<id>` resolves against that belong to the project, so
   * the generated project can map them relatively and stay portable. The
   * APIs in Dext's own storage are deliberately absent: they live
   * on one machine, and a committed mapping cannot name them.
   */
  private projectApiDirs(): string[] {
    const dirs = [DEXT_API_DIRECTORY, ...this.workspaceDirectories("apiDirectories")];
    return [...new Set(dirs.map((dir) => dir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "")).filter(Boolean))];
  }

  /** The declaration this workspace's editor project maps `dext` at, when it has one. */
  workspaceDeclarationPath(): string | undefined {
    const folder = vscode.workspace.workspaceFolders?.find((workspace) => workspace.uri.scheme === "file");
    if (!folder) return undefined;
    return vscode.Uri.joinPath(folder.uri, ".dext", ...DEXT_TYPES_PATH.split("/")).fsPath;
  }

  /**
   * Whether the workspace holds a TypeScript file that is part of the generated
   * project. A workspace that never writes an API module gets no generated files at
   * all, so Dext does not add a `tsconfig.json` to a project that does not use it.
   */
  private async workspaceImportsDext(folder: vscode.WorkspaceFolder): Promise<boolean> {
    const found = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, ".dext/api/**/*.ts"), undefined, 1);
    return found.length > 0;
  }

  /** A timeout that fires cuts the turn off with nothing the user can do about
   * it, so these follow the settings rather than the values they were built
   * with. Nonsense values fall back to the default instead of failing a run. */
  applyTimeoutSettings(): void {
    const configuration = vscode.workspace.getConfiguration("dext");
    const positive = (key: string, fallback: number): number => {
      const value = configuration.get<number>(key, fallback);
      return Number.isInteger(value) && value > 0 ? value : fallback;
    };
    const timeout = (key: string, fallback: number): number => {
      const value = configuration.get<number>(key, fallback);
      return Number.isInteger(value) && value >= 0 && value <= MAX_AGENT_TIMEOUT_MS ? value : fallback;
    };
    this.agentTimeoutMs = timeout("agent.timeoutMs", DEFAULT_AGENT_TIMEOUT_MS);
    this.agentIdleTimeoutMs = timeout("agent.idleTimeoutMs", DEFAULT_AGENT_IDLE_TIMEOUT_MS);
    this.agentRunner.setTimeouts({
      agentTimeoutMs: this.agentTimeoutMs,
      agentIdleTimeoutMs: this.agentIdleTimeoutMs
    });
    this.dispatchConcurrency = positive("workflow.maxConcurrency", DEFAULT_DISPATCH_CONCURRENCY);
    for (const kernel of this.kernels) kernel.setMaxConcurrency(this.dispatchConcurrency);
  }

  /** A kernel for one Code run. The kernel's run state (generation,
   * `settleCalls`) is process-wide, so concurrent Code conversations each get
   * their own process instead of queueing behind one.
   *
   * shortcut: no cap on concurrent kernels, so a user running many conversations at
   * once pays one child process each; add a pool cap when that shows up in memory reports. */
  private kernelHost(root = this.workspaceRoot, worktree?: WorktreeExecutionScope): DextKernelHost {
    const identity = worktree?.identity;
    const matches = (kernel: DextKernelHost): boolean => {
      const saved = this.kernelWorktrees.get(kernel);
      return saved?.gitDir === identity?.gitDir && saved?.commonDir === identity?.commonDir
        && saved?.rootFileId === identity?.rootFileId && saved?.gitDirFileId === identity?.gitDirFileId;
    };
    this.kernels = this.kernels.filter((kernel) => {
      if (kernel.workspaceRoot !== root || kernel.busy() || this.reservedKernels.has(kernel) || matches(kernel)) return true;
      kernel.dispose();
      return false;
    });
    this.pruneKernels();
    const idle = this.kernels.find((kernel) => !kernel.busy() && !this.reservedKernels.has(kernel) && kernel.workspaceRoot === root && matches(kernel));
    if (idle) {
      this.reservedKernels.add(idle);
      return idle;
    }
    const kernel = new DextKernelHost({
      workspaceRoot: root,
      runnerDirectory: __dirname,
      maxConcurrency: this.dispatchConcurrency,
      runsDirectory: this.runsDirectory(root),
      execute: (invocation, metadata, context) => this.executeCodeCall(invocation, metadata, context)
    });
    this.kernels.push(kernel);
    if (identity) this.kernelWorktrees.set(kernel, identity);
    this.reservedKernels.add(kernel);
    return kernel;
  }

  /** One Code-mode call, executed where Dext's storage lives.
   *
   * `plan()` saves its document here rather than in `executeInput` afterwards:
   * `DextHost.onRequest` serializes this response for the kernel's JSON boundary
   * and records it as the call's step, so a `planPath` added here is already
   * part of both. Everything else is returned exactly as the runtime produced it. */
  private async executeCodeCall(
    invocation: InvocationAst,
    metadata: Readonly<ExecutionMetadata>,
    context: readonly CodeRef[]
  ): Promise<RuntimeResponse> {
    await this.assertCurrentWorktree(metadata);
    const response = await this.runtime.execute(invocation, context, metadata);
    if (invocation.method !== "plan") return response;
    const result = response.result;
    if (result.kind !== "plan" || !result.text.trim()) return response;
    const args = new Map(invocation.arguments.map((argument) => [argument.name, argument.value]));
    // The declared `default: true` is applied by the runtime's zod contract, which
    // this wrapper never sees, so an absent `save` means "save".
    if (args.get("save") === false) return response;
    const requested = args.get("location");
    const location: StorageLocation = requested === "global" || requested === "workspace"
      ? requested
      : this.storage.location();
    const input = args.get("input");
    await this.assertCurrentWorktree(metadata);
    const written = await this.writePlanFile(typeof input === "string" ? input : "", result.text.trim(), location, undefined, undefined, metadata.worktree);
    if (!written) return response;
    // The `.dext-global/...` reference is only resolvable inside Dext, so global
    // storage hands out the file's own path. The workspace location already
    // produces the workspace-relative plan path UI history stores.
    return {
      ...response,
      result: { ...result, planPath: location === "global" ? written.filePath : written.reference }
    };
  }

  /** Keep at most one idle kernel per root and bound the total idle pool.
   * Busy and reserved kernels remain attached to their runs. */
  private pruneKernels(): void {
    const warm = new Set<string>();
    this.kernels = this.kernels.filter((kernel) => {
      if (kernel.busy() || this.reservedKernels.has(kernel)) return true;
      if (!warm.has(kernel.workspaceRoot) && existsSync(kernel.workspaceRoot) && warm.size < 2) {
        warm.add(kernel.workspaceRoot);
        return true;
      }
      kernel.dispose();
      return false;
    });
  }

  /**
   * Where a Code run's buffer is written: Dext's own storage, keyed by workspace.
   *
   * A run buffer is an implementation detail of the kernel (it imports a real file),
   * not project content, so it belongs beside the extension's other generated state
   * rather than in the repository. The key is the workspace URI, which keeps two
   * windows on different folders apart and is stable across restarts.
   */
  private runsDirectory(root = this.workspaceRoot): string {
    const digest = createHash("sha256").update((root === this.workspaceRoot ? this.workspaceUri?.toString() : undefined) ?? root).digest("hex").slice(0, 16);
    return vscode.Uri.joinPath(this.storage.globalStorageUri, "runs", digest).fsPath;
  }

  /** Stops every kernel; the next run starts a fresh one. */
  stopKernel(): void {
    for (const kernel of this.kernels) kernel.dispose();
    this.kernels = [];
    this.reservedKernels.clear();
  }

  /** Project and global MCP manifests use the same format. One file per server
   * keeps the allowlist and its API contract together rather than split across settings. */
  private configureGlobalMcp(manifests: {
    servers: McpServerConfig[];
    tools: McpToolConfig[];
    methods: CallableDefinition[];
  }): void {
    this.globalMcp.setServers(manifests.servers);
    this.globalMcp.setTools(manifests.tools);
    this.globalMcpMethods.clearExternal();
    const tools = new Set(this.globalMcp.list().map((tool) => `${tool.server}.${tool.tool}`));
    this.globalMcpMethods.registerMany(manifests.methods.filter((method) => tools.has(method.id.slice("mcp.".length))), "global");
  }

  private async loadMcpManifests(folder: vscode.WorkspaceFolder | undefined, includeGlobal = true): Promise<{
    servers: McpServerConfig[];
    tools: McpToolConfig[];
    methods: CallableDefinition[];
    /** The subset the workspace's own manifests declare, which is what the generated
     * declaration may describe: the file is committed, so it cannot depend on a
     * machine's global configuration. */
    projectMethods: CallableDefinition[];
    diagnostics: string[];
    projectDiagnostics: string[];
    globalDiagnostics: string[];
  }> {
    const directories: Array<{ uri: vscode.Uri; scope: "project" | "global" }> = [];
    if (folder?.uri.scheme === "file") directories.push({ uri: vscode.Uri.joinPath(folder.uri, ".dext", "mcp"), scope: "project" });
    if (folder?.uri.scheme === "file") {
      for (const entry of this.workspaceDirectories("mcpDirectories")) directories.push({ uri: vscode.Uri.joinPath(folder.uri, entry), scope: "project" });
    }
    if (includeGlobal) directories.push({ uri: vscode.Uri.joinPath(this.storage.globalStorageUri, "mcp"), scope: "global" });
    const uniqueDirectories = directories.filter((item, index, all) => all.findIndex((candidate) => candidate.scope === item.scope && candidate.uri.fsPath === item.uri.fsPath) === index);
    const servers: McpServerConfig[] = [];
    const tools: McpToolConfig[] = [];
    const methods: CallableDefinition[] = [];
    const projectMethods: CallableDefinition[] = [];
    const diagnostics: string[] = [];
    const projectDiagnostics: string[] = [];
    const globalDiagnostics: string[] = [];
    const seenServerNames = new Set<string>();
    let manifestFiles = 0;
    let manifestCapReported = false;
    for (const { uri: directory, scope } of uniqueDirectories) {
      const visit = async (current: vscode.Uri, depth: number): Promise<void> => {
        if (depth > 12) return;
        let entries: [string, vscode.FileType][];
        try { entries = await vscode.workspace.fs.readDirectory(current); }
        catch (error) {
          if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return;
          const message = `MCP manifest discovery: ${error instanceof Error ? error.message : String(error)}`;
          diagnostics.push(message);
          (scope === "global" ? globalDiagnostics : projectDiagnostics).push(message);
          return;
        }
        for (const [name, type] of entries.sort(([left], [right]) => left.localeCompare(right))) {
          if (type === vscode.FileType.Directory) {
            await visit(vscode.Uri.joinPath(current, name), depth + 1);
            continue;
          }
          if (type !== vscode.FileType.File || !name.toLowerCase().endsWith(".jsonc")) continue;
          const file = vscode.Uri.joinPath(current, name);
          if (manifestFiles >= MCP_MANIFEST_LIMIT) {
            if (!manifestCapReported) {
              manifestCapReported = true;
              const message = `MCP manifest discovery: reading the first ${MCP_MANIFEST_LIMIT} manifest files only; ${file.fsPath} and later files are ignored.`;
              diagnostics.push(message);
              (scope === "global" ? globalDiagnostics : projectDiagnostics).push(message);
            }
            continue;
          }
          manifestFiles += 1;
          try {
            const size = (await vscode.workspace.fs.stat(file)).size;
            if (size > MCP_MANIFEST_BYTES) throw new Error(`manifest is ${size} bytes, over the ${MCP_MANIFEST_BYTES}-byte limit; not read.`);
            const manifest = parseMcpManifest(new TextDecoder().decode(await vscode.workspace.fs.readFile(file)), file.fsPath);
            if (manifest.server && seenServerNames.has(manifest.server.name)) continue;
            if (manifest.server) {
              seenServerNames.add(manifest.server.name);
              servers.push({ ...manifest.server, scope });
            }
            tools.push(...manifest.tools);
            methods.push(...manifest.methods);
            if (scope === "project") projectMethods.push(...manifest.methods);
            diagnostics.push(...manifest.diagnostics);
            (scope === "global" ? globalDiagnostics : projectDiagnostics).push(...manifest.diagnostics);
          } catch (error) {
            const message = `${file.fsPath}: ${error instanceof Error ? error.message : String(error)}`;
            diagnostics.push(message);
            (scope === "global" ? globalDiagnostics : projectDiagnostics).push(message);
          }
        }
      };
      await visit(directory, 0);
    }
    return { servers, tools, methods, projectMethods, diagnostics, projectDiagnostics, globalDiagnostics };
  }

  /** The permission default and the passthrough arguments are both settings, so
   * they are re-read whenever configuration changes rather than cached at
   * construction. */
  applyAgentPermissionSettings(): void {
    const configuration = vscode.workspace.getConfiguration("dext");
    const configured = configuration.get<string>("agentPermission", "workspace-write");
    this.runtime.setDefaultAgentPermission(
      AGENT_PERMISSIONS.includes(configured as WritableAgentPermission)
        ? configured as WritableAgentPermission
        : "workspace-write"
    );
    const raw = configuration.get<Record<string, unknown>>("agentCliArgs", {}) ?? {};
    const byProvider: Partial<Record<AgentProvider, readonly string[]>> = {};
    for (const provider of ["codex", "claude", "deepseek-harness", "pi"] as const) {
      const value = raw[provider];
      if (!Array.isArray(value)) continue;
      const args = value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
      if (args.length) byProvider[provider] = args;
    }
    this.runtime.setAgentCliArguments(byProvider);
  }

  /** Resolves the interaction-language setting for the next turn. `auto`
   * follows `vscode.env.language`, the editor display language, rather than the
   * operating system locale; an unsupported display language resolves to no
   * instruction. */
  applyOutputLanguageSettings(): void {
    const configuration = vscode.workspace.getConfiguration("dext");
    this.resolvedOutputLanguage = resolveOutputLanguage(
      configuration.get<unknown>("outputLanguage", "auto"),
      vscode.env.language
    );
    this.runtime.setOutputLanguage(this.resolvedOutputLanguage);
  }

  outputLanguage(): ResolvedOutputLanguage | undefined {
    return this.resolvedOutputLanguage;
  }

  isExternalWorktree(worktree?: WorktreeExecutionScope): boolean {
    return worktree !== undefined && relativePath(this.workspaceRoot, worktreeRoot(worktree)) !== "";
  }

  state(skills = this.skills, worktree?: WorktreeExecutionScope): SidebarState {
    const theme = loadEditorTokenTheme();
    const selection = this.agents.currentSelection();
    const skillAgent = this.agents.list().find((profile) => profile.id === selection.profileId)?.provider;
    const hiddenSkills = this.hiddenSkillIds();
    const globalOnly = this.isExternalWorktree(worktree);
    const methods = globalOnly
      ? [...this.registry.list().filter(({ id }) => !id.startsWith("mcp.")), ...this.globalMcpMethods.list()]
      : this.registry.list();
    return {
      ...(theme ? { theme } : {}),
      methods: methods.map((method) => ({
        id: method.id,
        title: method.title,
        description: method.description,
        kind: method.kind,
        source: method.source,
        input: method.input,
        output: method.output
      })),
      diagnostics: this.configDiagnostics,
      mcpServers: (globalOnly ? this.globalMcp : this.mcp).listServers(),
      globalDiagnostics: this.globalDiagnostics,
      resourceRoots: {
        global: this.storage.globalStorageUri.fsPath,
        ...(this.workspaceTrusted && vscode.workspace.workspaceFolders?.[0] ? { project: vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, ".dext").fsPath } : {})
      },
      agentProfiles: this.agentProfiles(),
      agentSelection: selection,
      skills: skills.list(skillAgent).map((skill) => ({
        id: skill.id,
        title: skill.title,
        description: skill.description,
        ...(skill.variant ? { variant: skill.variant } : {}),
        ...(skill.available !== undefined ? { available: skill.available } : {}),
        commandIds: [...skill.commandIds],
        ...(skill.packId ? { packId: skill.packId } : {}),
        ...(skill.packName ? { packName: skill.packName } : {}),
        ...(hiddenSkills.has(skill.id) ? { hidden: true } : {})
      })),
      skillCommands: skills.commands(skillAgent),
      piPlugins: installedPiPlugins().map(({ id, label }) => ({ id, label })),
      skillsEnabled: this.workspaceTrusted,
      ...(this.workspaceTrusted ? {} : { skillsDisabledReason: "Skills require a trusted local workspace." }),
      settings: this.webviewSettings()
    };
  }

  /** Creates a project-owned MCP manifest. The server is verified and its
   * tools are discovered when possible, so the generated file is immediately
   * usable while keeping the explicit allowlist required by Dext. */
  async createMcpManifest(server: McpServerConfig, scope: "project" | "global" = "project", selectedTools?: readonly string[]): Promise<void> {
    if (!/^[A-Za-z0-9_.-]+$/.test(server.name)) {
      throw new Error("MCP server names must use letters, numbers, dots, underscores, or hyphens.");
    }
    if (server.transport === "http") {
      let url: URL;
      try { url = new URL(server.url); } catch { throw new Error("MCP HTTP URL is invalid."); }
      const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
      if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
        throw new Error("MCP HTTP URL must use HTTPS or loopback HTTP.");
      }
      if (url.username || url.password || url.search || url.hash) {
        throw new Error("MCP HTTP URL must not contain credentials, query strings, or fragments.");
      }
    } else if (!server.command.trim()) {
      throw new Error("MCP stdio command is required.");
    }
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (scope === "project" && (!folder || folder.uri.scheme !== "file" || !this.workspaceTrusted)) {
      throw new Error("Creating an MCP configuration requires a trusted local workspace.");
    }
    const directory = scope === "global"
      ? vscode.Uri.joinPath(this.storage.globalStorageUri, "mcp")
      : vscode.Uri.joinPath(folder!.uri, ".dext", "mcp");
    await vscode.workspace.fs.createDirectory(directory);
    const file = vscode.Uri.joinPath(directory, `${server.name}.jsonc`);
    try {
      await vscode.workspace.fs.stat(file);
      throw new Error(`MCP configuration '${server.name}' already exists.`);
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error;
    }
    const initial = { ...server, tools: [] };
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(`${JSON.stringify(initial, null, 2)}\n`));
    await this.reload();
    let tools: Array<Record<string, unknown>> = [];
    try {
      const discovered = await this.mcp.discoverServerTools(server.name);
      const selected = selectedTools === undefined ? discovered : discovered.filter((tool) => selectedTools.includes(tool.name));
      tools = selected.map((tool) => ({
        // Manifest tools are local allowlist entries.  The server is already
        // declared by the containing file, so the parser expects the MCP
        // protocol's tool name here (not the registry's flattened
        // `{server, tool}` representation).
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {})
      }));
    } catch {
      // Saving the server is still useful when discovery needs credentials or
      // the endpoint is temporarily unavailable; the user can edit/reload it.
    }
    const manifest = { ...server, tools };
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`));
    await this.reload();
  }

  async discoverMcpTools(server: McpServerConfig): Promise<McpDiscoveredTool[]> {
    return this.mcp.discoverTools(server);
  }

  /** Ask the currently selected Agent CLI to turn MCP documentation or a
   * natural-language description into a server manifest. */
  async generateMcpManifest(document: string, metadata: Readonly<ExecutionMetadata> = {}): Promise<McpServerConfig> {
    const trimmed = document.trim();
    let documentUrl: string | undefined;
    try {
      const url = new URL(trimmed);
      if (["http:", "https:"].includes(url.protocol)) documentUrl = trimmed;
    } catch {
      // Natural-language MCP descriptions are also accepted by the resource creator.
    }
    let documentation = "";
    if (documentUrl) {
      try {
        const fetched = await fetch(documentUrl, { signal: AbortSignal.timeout(15_000) });
        if (fetched.ok) documentation = (await fetched.text()).slice(0, 80_000);
      } catch {
        // The selected CLI may still be able to access the URL itself.
      }
    }
    const selection = this.agents.currentSelection();
    const response = await this.runtime.executeConversation("ask", [
      "You generate Dext MCP configuration.",
      "Read the MCP documentation or interpret the user's description and return exactly one JSON object, with no markdown fences or commentary.",
      "Allowed shape: {name, transport:'http', url, auth?:{type:'bearer'}|{type:'query',name:'key'}, timeoutMs?} or {name, transport:'stdio', command, args?, auth?:{type:'token',env:'ENV_NAME'}, timeoutMs?}.",
      "Use the actual MCP endpoint or install command from the documentation; do not invent credentials.",
      documentUrl ? `Documentation URL: ${documentUrl}` : `User description: ${trimmed}`,
      documentation ? `Documentation content:\n${documentation}` : "No documentation was fetched; infer only what the URL or user description supports."
    ].join("\n"), {
      ...(selection.profileId ? { agent: selection.profileId } : {}),
      ...metadata
    });
    if (response.result.kind !== "ask") throw new Error("The selected Agent did not return text.");
    const raw = response.result.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error("The Agent returned invalid JSON. Try again or paste a direct MCP configuration."); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The Agent returned an invalid MCP configuration.");
    const candidate = value as Record<string, unknown>;
    if (candidate.transport === "http" && typeof candidate.name === "string" && typeof candidate.url === "string") {
      const auth = candidate.auth && typeof candidate.auth === "object" && !authDiagnostic(candidate.auth)
        ? (candidate.auth as Record<string, unknown>).type === "query"
          ? { type: "query" as const, name: (candidate.auth as Record<string, unknown>).name as string }
          : { type: "bearer" as const }
        : undefined;
      return {
        name: candidate.name, transport: "http", url: candidate.url,
        ...(auth ? { auth } : {}),
        ...(typeof candidate.timeoutMs === "number" ? { timeoutMs: candidate.timeoutMs } : {})
      };
    }
    if (candidate.transport === "stdio" && typeof candidate.name === "string" && typeof candidate.command === "string") {
      const args = Array.isArray(candidate.args) ? candidate.args.filter((item): item is string => typeof item === "string") : undefined;
      const auth = candidate.auth && typeof candidate.auth === "object" && !Array.isArray(candidate.auth)
        ? candidate.auth as Record<string, unknown>
        : undefined;
      const stdioAuth = auth?.type === "token" && typeof auth.env === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(auth.env)
        ? { type: "token" as const, env: auth.env }
        : undefined;
      return {
        name: candidate.name,
        transport: "stdio",
        command: candidate.command,
        ...(args?.length ? { args } : {}),
        ...(stdioAuth ? { auth: stdioAuth } : {}),
        ...(typeof candidate.timeoutMs === "number" ? { timeoutMs: candidate.timeoutMs } : {})
      };
    }
    throw new Error("The Agent returned an unsupported MCP configuration shape.");
  }

  resourceRoot(type: ResourceKind, scope: ResourceScope): vscode.Uri {
    if (scope === "global") return vscode.Uri.joinPath(this.storage.globalStorageUri, RESOURCE_DIRECTORIES[type]);
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || folder.uri.scheme !== "file" || !this.workspaceTrusted) throw new Error("Project resources require a trusted local workspace.");
    return vscode.Uri.joinPath(folder.uri, ".dext", RESOURCE_DIRECTORIES[type]);
  }

  async listResources(type: ResourceKind): Promise<Array<{ name: string; path: string; scope: ResourceScope; pack?: ResourcePackRef; hidden?: boolean }>> {
    const items: Array<{ name: string; path: string; scope: ResourceScope; pack?: ResourcePackRef; hidden?: boolean }> = [];
    for (const scope of ["project", "global"] as const) {
      if (scope === "project" && (!vscode.workspace.workspaceFolders?.[0] || !this.workspaceTrusted)) continue;
      const root = this.resourceRoot(type, scope);
      const hiddenSkills = type === "skill" ? this.hiddenSkillIds() : undefined;
      const owned = type === "skill" ? await this.skillPackRefs(scope) : undefined;
      const visit = async (directory: vscode.Uri, prefix = "", depth = 0): Promise<void> => {
        if (depth > 12 || items.length >= 2000) return;
        let entries: [string, vscode.FileType][];
        try { entries = await vscode.workspace.fs.readDirectory(directory); }
        catch (error) { if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return; throw error; }
        for (const [name, kind] of entries) {
          const path = `${prefix}${name}`;
          if (kind === vscode.FileType.Directory) await visit(vscode.Uri.joinPath(directory, name), `${path}/`, depth + 1);
          if (kind !== vscode.FileType.File) continue;
          if (type === "api" && path.endsWith(".d.ts")) continue;
          try { resourcePathSegments(type, path); } catch { continue; }
          const label = type === "api" ? path.slice(0, -3).replaceAll("/", ".") : type === "skill" ? path.split("/").at(-2)! : name.replace(/\.(?:md|jsonc?)$/, "");
          const pack = owned?.get(path);
          const skillId = skillEntryId({ kind: type, path });
          const hidden = Boolean(skillId && hiddenSkills?.has(skillId));
          items.push({ name: label, path, scope, ...(pack ? { pack } : {}), ...(hidden ? { hidden: true } : {}) });
        }
      };
      await visit(root);
    }
    return items.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Installed canonical skills tagged with the pack that owns them, so the
   * Resources page can group a pack and offer its update action. */
  private async skillPackRefs(scope: ResourceScope): Promise<Map<string, ResourcePackRef>> {
    const result = new Map<string, ResourcePackRef>();
    const directory = vscode.Uri.joinPath(this.resourceBase(scope), "skill-packs");
    let entries: [string, vscode.FileType][];
    try { entries = await vscode.workspace.fs.readDirectory(directory); }
    catch (error) { if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return result; throw error; }
    for (const [id] of entries) {
      if (!isSkillPackId(id)) continue;
      let manifest: SkillPackManifest | undefined;
      try {
        const source = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(directory, id, "pack.json")));
        manifest = normalizeSkillPackManifest(JSON.parse(source) as unknown, id);
      } catch { continue; }
      if (!manifest) continue;
      const scripts = new Set<string>();
      try {
        for (const [name, kind] of await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(directory, id))) {
          if (kind === vscode.FileType.File && (name === "install.mjs" || name === "update.mjs")) scripts.add(name);
        }
      } catch { /* An unreadable pack directory simply offers no button. */ }
      const ref: ResourcePackRef = {
        id,
        name: manifest.name,
        ...(manifest.upstreamVersion ? { upstreamVersion: manifest.upstreamVersion } : {}),
        ...(manifest.releaseTag ? { releaseTag: manifest.releaseTag } : {}),
        ...(manifest.commit ? { commit: manifest.commit } : {}),
        updatable: Boolean(manifest.source),
        ...(scripts.has("install.mjs") ? { install: true } : {}),
        ...(scripts.has("update.mjs") ? { update: true } : {})
      };
      for (const skill of manifest.skills) {
        if (skill.file?.startsWith("skills/")) result.set(skill.file.slice("skills/".length), ref);
        else if (!skill.agent || skill.agent === "shared") result.set(`${skill.id}/SKILL.md`, ref);
      }
    }
    return result;
  }

  private async readInstalledSkillPacks(scope: ResourceScope): Promise<Array<InstalledSkillPack & { sourceText: string }>> {
    const directory = vscode.Uri.joinPath(this.resourceBase(scope), "skill-packs");
    let entries: [string, vscode.FileType][];
    try { entries = await vscode.workspace.fs.readDirectory(directory); }
    catch (error) { if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return []; throw error; }
    const packs: Array<InstalledSkillPack & { sourceText: string }> = [];
    for (const [id, type] of entries) {
      if (type !== vscode.FileType.Directory || !isSkillPackId(id)) continue;
      try {
        const sourceText = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(directory, id, "pack.json")));
        const manifest = normalizeSkillPackManifest(JSON.parse(sourceText) as unknown, id);
        if (manifest) packs.push({ id, manifest, sourceText });
      } catch { /* An unreadable pack cannot be updated, but it must not hide the others. */ }
    }
    return packs;
  }

  /**
   * Runs a pack's own `install.mjs` or `update.mjs` once the user has seen the
   * exact command. The click is the only trigger: nothing scans and runs a pack.
   */
  async runSkillPackScript(packId: string, script: "install.mjs" | "update.mjs", scope: ResourceScope, confirm: (command: string) => Promise<boolean>): Promise<void> {
    if (!isSkillPackId(packId)) throw new Error(`Invalid Skill pack id '${String(packId)}'.`);
    if (!this.workspaceTrusted) throw new Error("Running a Skill pack script requires a trusted local workspace.");
    const file = vscode.Uri.joinPath(this.resourceBase(scope), "skill-packs", packId, script);
    try { await vscode.workspace.fs.stat(file); } catch { throw new Error(`Skill pack '${packId}' has no ${script}.`); }
    const command = `node "${file.fsPath}"`;
    if (!await confirm(command)) return;
    const result = await execute(command, this.workspaceRoot, 180_000, {});
    if (result.kind !== "terminal" || result.status !== "succeeded") {
      const tail = `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).filter(Boolean).slice(-12).join("\n");
      throw new Error(`${script} failed for '${packId}'${tail ? `:\n${tail}` : "."}`);
    }
  }

  /**
   * Re-imports an installed pack from its stored GitHub source and replaces its
   * files after confirmation. The old directories move to Trash; a failed write
   * restores the previous contents in memory. Skill enablement is stored per
   * conversation and is intentionally untouched.
   */
  async upgradeSkillPack(packId: string, scope: ResourceScope, host: SkillPackUpgradeHost): Promise<SkillPackUpgradeResult> {
    if (!isSkillPackId(packId)) throw new Error(`Invalid Skill pack id '${String(packId)}'.`);
    this.resourceRoot("skill", scope);
    const base = this.resourceBase(scope);
    const packs = await this.readInstalledSkillPacks(scope);
    const installed = packs.find((pack) => pack.id === packId);
    if (!installed) throw new Error(`Skill pack '${packId}' is no longer installed. Refresh Resources and try again.`);
    if (!looksLikeGithubUrl(installed.manifest.source)) {
      throw new Error(`Skill pack '${installed.manifest.name}' has no GitHub source to update from.`);
    }
    const from = skillPackRelease(installed.manifest);
    const imported = await this.importSkillPack(installed.manifest.source, { analyzer: this.skillImportAnalyzer({}) });
    if (skillPackId(imported.manifest.name) !== packId) {
      throw new Error(`The source now names its pack '${imported.manifest.name}', but '${installed.manifest.name}' is installed. Remove the old pack to switch sources.`);
    }
    const to = skillPackRelease(imported.manifest);
    const commitFrom = shortCommit(installed.manifest.commit);
    const commitTo = shortCommit(imported.manifest.commit);
    // A pack installed before Dext recorded hooks lacks the files those hooks
    // read even at the same commit, so it has to reach the content comparison.
    const recordedHooks = (manifest: SkillPackManifest): number => manifest.hooks?.length ?? 0;
    if (installed.manifest.commit && imported.manifest.commit === installed.manifest.commit
      && recordedHooks(installed.manifest) >= recordedHooks(imported.manifest)) {
      return { updated: false, name: installed.manifest.name, from, to };
    }
    this.validateResource("skill", imported.draft);
    const plan = await buildSkillPackUpgradePlan({
      packId,
      existing: installed.manifest,
      draft: imported.draft,
      otherPacks: packs.filter((pack) => pack.id !== packId),
      exists: (relativePath) => this.resourceTargetExists(base, relativePath)
    });
    // A new commit is not automatically new pack content. README, hook, test and
    // workflow changes leave every installed Skill identical, and a legacy pack
    // may record the default branch while its files match the release.
    const installedContent = await this.readSkillPackContent(base, packId, installed.manifest);
    const content = installedContent ? compareSkillPackContent({ packId, planFiles: plan.files, installed: installedContent }) : undefined;
    if (content?.identical) {
      const refreshed = await this.refreshSkillPackMetadata(base, packId, plan.files, host.dirtyPaths());
      return {
        updated: false,
        name: installed.manifest.name,
        from,
        to,
        ...(refreshed ? { refreshed: true } : {}),
        ...(commitFrom ? { commitFrom } : {}),
        ...(commitTo ? { commitTo } : {})
      };
    }
    const remove = [
      ...plan.removeSkills.map((id) => join(base.fsPath, "skills", id)),
      join(base.fsPath, "skill-packs", packId)
    ];
    const written = new Set<string>([...remove, ...plan.files.map((file) => join(base.fsPath, ...file.path.split("/")))]);
    this.assertUpgradeTargetsClear(written, host.dirtyPaths());
    const detail = [
      ...(from === to
        ? [
            `Version ${to} is unchanged, but the source content differs.`,
            ...(commitFrom && commitTo && commitFrom !== commitTo
              ? [`The installed copy is pinned to commit ${commitFrom}; the source now resolves to ${commitTo}.`]
              : []),
            ...(content
              ? [`Files changed: ${content.changed.length}, added: ${content.added.length}, removed: ${content.removed.length}.`]
              : [])
          ]
        : [`From ${from} to ${to}.`]),
      ...(plan.addedSkills.length ? [`Added Skills: ${plan.addedSkills.join(", ")}.`] : []),
      ...(plan.removedSkills.length ? [`Removed Skills: ${plan.removedSkills.join(", ")}.`] : []),
      "Local edits inside these directories are replaced.",
      "",
      "Moved to Trash:",
      ...remove
    ].join("\n");
    if (!await host.confirm({ label: `Skill pack '${installed.manifest.name}'`, detail, from, to, remove })) {
      return { updated: false, cancelled: true, name: installed.manifest.name, from, to };
    }
    // Import can take a while. Refuse to overwrite a pack that changed while
    // the user was reading the confirmation.
    const current = (await this.readInstalledSkillPacks(scope)).find((pack) => pack.id === packId);
    if (!current || current.sourceText !== installed.sourceText) {
      throw new Error("The Skill pack changed while confirming the update. Refresh Resources and try again.");
    }
    const backups = await this.backupSkillPackPaths(remove);
    const writeFiles: string[] = [];
    try {
      for (const path of remove) await host.trash(path);
      for (const file of plan.files) {
        const uri = vscode.Uri.joinPath(base, ...file.path.split("/"));
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(file.content));
        writeFiles.push(uri.fsPath);
      }
    } catch (error) {
      const failures = await this.restoreSkillPackFiles(writeFiles, backups);
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(failures.length
        ? `Skill pack update failed: ${message}. Could not restore: ${failures.join(", ")}.`
        : `Skill pack update failed: ${message}. The previous pack was restored.`);
    }
    return {
      updated: true,
      name: installed.manifest.name,
      from,
      to,
      ...(commitFrom ? { commitFrom } : {}),
      ...(commitTo ? { commitTo } : {})
    };
  }

  /**
   * Reads the files the installed manifest claims, so an update can compare
   * bytes instead of trusting a commit pin. Returns undefined when a manifest
   * path falls outside the pack's own directories, which makes the caller fall
   * back to the confirmation flow.
   */
  private async readSkillPackContent(base: vscode.Uri, packId: string, manifest: SkillPackManifest): Promise<Map<string, Uint8Array> | undefined> {
    const roots = new Set<string>([`${SKILL_PACKS_DIRECTORY}/${packId}`]);
    for (const skill of manifest.skills) {
      if (!skill.file) continue;
      let parts: string[];
      try { parts = resourceFilePathSegments(skill.file); } catch { return undefined; }
      const directory = parts.slice(0, -1);
      if (!directory.length) return undefined;
      if (directory[0] === SKILL_PACKS_DIRECTORY) {
        if (directory[1] !== packId) return undefined;
        continue; // Already covered by the pack directory.
      }
      if (directory[0] !== SKILLS_DIRECTORY || directory.length < 2) return undefined;
      roots.add(directory.join("/"));
    }
    const files = new Map<string, Uint8Array>();
    const visit = async (relative: string): Promise<void> => {
      let entries: [string, vscode.FileType][];
      try { entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(base, ...relative.split("/"))); }
      catch (error) { if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return; throw error; }
      for (const [name, kind] of entries) {
        const path = `${relative}/${name}`;
        if (kind === vscode.FileType.Directory) await visit(path);
        else if (kind === vscode.FileType.File) files.set(path, await vscode.workspace.fs.readFile(vscode.Uri.joinPath(base, ...path.split("/"))));
      }
    };
    for (const root of roots) await visit(root);
    return files;
  }

  /** Rewrites only generated release metadata after the content comparison found
   * nothing to replace. Unsaved editor copies are left alone. */
  private async refreshSkillPackMetadata(
    base: vscode.Uri,
    packId: string,
    files: ReadonlyArray<{ path: string; content: string }>,
    dirtyPaths: readonly string[]
  ): Promise<boolean> {
    const metadata = files.filter((file) => file.path === `${SKILL_PACKS_DIRECTORY}/${packId}/${SKILL_PACK_MANIFEST_FILE}`
      || file.path === `${SKILL_PACKS_DIRECTORY}/${packId}/${SKILL_PACK_SOURCE_FILE}`);
    if (!metadata.length) return false;
    const targets = new Set(metadata.map((file) => join(base.fsPath, ...file.path.split("/"))));
    try { this.assertUpgradeTargetsClear(targets, dirtyPaths); }
    catch { return false; }
    let written = false;
    for (const file of metadata) {
      const uri = vscode.Uri.joinPath(base, ...file.path.split("/"));
      try {
        if (new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)) === file.content) continue;
      } catch { /* A missing metadata file is written below. */ }
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(file.content));
      written = true;
    }
    return written;
  }

  private assertUpgradeTargetsClear(targets: ReadonlySet<string>, dirtyPaths: readonly string[]): void {
    for (const dirty of dirtyPaths) {
      const path = resolve(dirty);
      for (const target of targets) {
        if (insideRoot(target, path)) {
          throw new Error(`This Skill pack has unsaved files: ${dirty}. Save or discard those changes before updating it.`);
        }
      }
    }
  }

  private async backupSkillPackPaths(targets: readonly string[]): Promise<Array<{ path: string; content: Uint8Array }>> {
    const files: Array<{ path: string; content: Uint8Array }> = [];
    const visit = async (path: string): Promise<void> => {
      const uri = vscode.Uri.file(path);
      let stat: vscode.FileStat;
      try { stat = await vscode.workspace.fs.stat(uri); }
      catch (error) { if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return; throw error; }
      const legacyDirectory = (stat as unknown as { isDirectory?: () => boolean }).isDirectory;
      const isDirectory = typeof legacyDirectory === "function"
        ? legacyDirectory.call(stat)
        : (stat.type & vscode.FileType.Directory) !== 0;
      if (!isDirectory) {
        files.push({ path, content: await vscode.workspace.fs.readFile(uri) });
        return;
      }
      const entries = await vscode.workspace.fs.readDirectory(uri);
      for (const [name] of entries) await visit(join(path, name));
    };
    for (const target of targets) await visit(target);
    return files;
  }

  private async restoreSkillPackFiles(written: readonly string[], backups: ReadonlyArray<{ path: string; content: Uint8Array }>): Promise<string[]> {
    const failures: string[] = [];
    for (const path of [...written].reverse()) {
      try { await vscode.workspace.fs.delete(vscode.Uri.file(path)); }
      catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) failures.push(path); }
    }
    for (const file of backups) {
      try {
        const uri = vscode.Uri.file(file.path);
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
        await vscode.workspace.fs.writeFile(uri, file.content);
      } catch { failures.push(file.path); }
    }
    return failures;
  }

  async readResource(type: ResourceKind, scope: ResourceScope, path: string, name: string): Promise<ResourceTarget> {
    const uri = vscode.Uri.joinPath(this.resourceRoot(type, scope), ...resourcePathSegments(type, path));
    const content = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    if (type === "skill" ? new TextEncoder().encode(content).byteLength > SKILL_FILE_MAX_BYTES : content.length > 200_000) throw new Error("This resource is too large to edit in a conversation.");
    // MCP manifest names can differ from their filenames.
    const manifest = type === "mcp" ? parseMcpManifest(content, path) : undefined;
    return { name: manifest?.server?.name ?? name, path, content };
  }

  private validateResource(type: ResourceKind, draft: ResourceDocument): void {
    const tooLarge = type === "skill" ? new TextEncoder().encode(draft.content).byteLength > SKILL_FILE_MAX_BYTES : draft.content.length > 200_000;
    if (!draft.content.trim() || tooLarge) throw new Error("The resource draft is empty or too large.");
    if (type === "skill" && draft.files?.some((file) => /(?:^|\/)SKILL\.md$/i.test(file.path)
      && new TextEncoder().encode(file.content).byteLength > SKILL_FILE_MAX_BYTES)) {
      throw new Error(`SKILL.md is larger than ${SKILL_FILE_MAX_BYTES} bytes.`);
    }
    if (type === "api") {
      // A Dext API is an ordinary TypeScript module now: the editor's own
      // TypeScript service reports type errors, so this only checks the shape a
      // callable API needs — an entry function the kernel can import, named after
      // the file.
      const leaf = draft.name.split(".").at(-1) ?? "";
      const named = leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!leaf || !new RegExp(`\\bexport\\s+(?:async\\s+)?(?:function\\s+${named}\\b|const\\s+${named}\\b)`).test(draft.content)) {
        throw new Error(`The API must export ${leaf}(), named after api/${draft.name.split(".").join("/")}.ts. Rename main to ${leaf}.`);
      }
    } else if (type === "mcp") {
      const manifest = parseMcpManifest(draft.content, draft.name);
      const server = manifest.server;
      if (!server || manifest.diagnostics.length) throw new Error(`Invalid MCP manifest: ${manifest.diagnostics.join("\n")}`);
      if (server.name !== draft.name) throw new Error("The MCP manifest name must match the resource name.");
      const diagnostics = new McpToolRegistry().setServers([server]);
      if (diagnostics.length) throw new Error(`Invalid MCP configuration: ${diagnostics.join("\n")}`);
    }
  }

  private resourceFileLimits(resource: Pick<ResourceSession, "type" | "origin">, content: string): ResourceFileLimits {
    return resource.type === "skill"
      ? { maxFiles: SKILL_PACK_MAX_FILES - 1, maxFileBytes: SKILL_SUPPORT_FILE_MAX_BYTES,
        maxTotalBytes: SKILL_PACK_MAX_BYTES - new TextEncoder().encode(content).byteLength,
        allowSkillPacks: resource.origin === "import" }
      : {};
  }

  /** The draft's files are reviewed in the Preview tab, so the transcript only lists them. */
  private renderDraftText(resource: ResourceSession, draft: ResourceDocument, flowIssues: readonly ApiFlowIssue[] = []): string {
    return [`Draft files:\n${resourceFileLabels(resource, draft).map((label) => `- ${label}`).join("\n")}`,
      ...(flowIssues.length ? [this.apiFlowIssueText(flowIssues)] : []),
      "Use Preview to review the draft, then save or describe further changes."].join("\n\n");
  }

  /** A path lookup relative to the `.dext/` (or global) root. */
  private async resourceTargetExists(base: vscode.Uri, relativePath: string): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(base, ...relativePath.split("/")));
      return true;
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return false;
      throw error;
    }
  }

  private resourceBase(scope: ResourceScope): vscode.Uri {
    return vscode.Uri.joinPath(this.resourceRoot("rule", scope), "..");
  }

  /** Re-checks an imported pack against the target scope. Run both before the
   * draft is shown and immediately before writing. */
  private async preflightImportedSkill(resource: ResourceSession, draft: ResourceDocument): Promise<string[]> {
    const base = this.resourceBase(resource.scope);
    let otherBase: vscode.Uri | undefined;
    if (resource.scope === "project") otherBase = vscode.Uri.joinPath(this.storage.globalStorageUri, "rules", "..");
    else {
      try { otherBase = this.resourceBase("project"); } catch { /* No trusted project is an expected case. */ }
    }
    const other = otherBase;
    return (await preflightSkillPack(draft, {
      exists: (relativePath) => this.resourceTargetExists(base, relativePath),
      ...(other ? { otherScopeExists: (relativePath: string) => this.resourceTargetExists(other, relativePath) } : {})
    })).warnings;
  }

  /** One narrow, read-only analysis call. It selects directories; it never
   * writes files or returns SKILL.md contents. */
  private skillImportAnalyzer(metadata: Readonly<ExecutionMetadata>): SkillImportAnalyzer {
    return async (request) => {
      const selection = this.agents.currentSelection();
      const profileId = metadata.agent ?? selection.profileId;
      const profile = (profileId ? this.agents.list().find((candidate) => candidate.id === profileId) : undefined)
        ?? this.agents.list()[0];
      const narrow = {
        ...(profile ? { agent: profile.id } : {}),
        ...(metadata.model ? { model: metadata.model } : {}),
        ...(metadata.reasoningEffort ? { reasoningEffort: metadata.reasoningEffort } : {}),
        ...(metadata.speed ? { speed: metadata.speed } : {}),
        ...(metadata.serviceTier ? { serviceTier: metadata.serviceTier } : {}),
        ...(metadata.signal ? { signal: metadata.signal } : {})
      };
      let announced = false;
      const announce = (): void => {
        if (announced) return;
        announced = true;
        metadata.onAgentEvent?.({
          phase: "tool", toolKind: "step", solo: true, done: true,
          title: "Analyzing repository structure",
          text: "Choosing the Skill directories to import."
        });
      };
      announce();
      const prompt = skillImportPrompt(request);
      let text: string;
      if (profile?.provider === "deepseek-harness") {
        const response = await this.runtime.executeConversation("ask", prompt, narrow);
        if (response.result.kind !== "ask") throw new Error("The analyzer did not return text.");
        text = response.result.text;
      } else {
        try {
          text = (await this.runtime.executeStructuredJson(prompt, SKILL_IMPORT_SELECTION_JSON_SCHEMA, narrow)).text;
        } catch (error) {
          if (metadata.signal?.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          if (!/does not support/.test(message)) throw error;
          const response = await this.runtime.executeConversation("ask", prompt, narrow);
          if (response.result.kind !== "ask") throw new Error("The analyzer did not return text.");
          text = response.result.text;
        }
      }
      return parseSkillImportSelectionText(text);
    };
  }

  /** Seam for host tests: an import never needs a real network call to prove
   * the draft, response and preflight wiring. */
  protected importSkillPack(input: string, options: ImportSkillPackOptions): Promise<SkillPackDraft> {
    return importSkillPack(input, options);
  }

  async draftResource(resource: ResourceSession, input: string, metadata: Readonly<ExecutionMetadata> = {}): Promise<{ draft: ResourceDocument; response: InputExecutionResponse }> {
    if (!input.trim()) throw new Error("Describe the resource or the changes to make.");
    this.resourceRoot(resource.type, resource.scope);
    const resourceSource = metadata.resourceSource ?? "describe";
    // Import is a deterministic installer for a new Skill. A draft produced by
    // an earlier import may be replaced on retry; a model draft or an existing
    // saved resource may not.
    if (resourceSource === "import" && (resource.type !== "skill" || resource.target
      || (resource.draft && resource.origin !== "import"))) {
      throw new Error("Import is only available for a new Skill with no existing draft.");
    }
    if (resourceSource === "import") {
      if (!looksLikeGithubUrl(input)) {
        throw new Error("Import needs a single public GitHub repository, tree, or SKILL.md URL.");
      }
      const started = Date.now();
      const imported = await this.importSkillPack(input.trim(), {
        analyzer: this.skillImportAnalyzer(metadata),
        ...(metadata.signal ? { signal: metadata.signal } : {})
      });
      resource.origin = "import";
      const warnings = await this.preflightImportedSkill(resource, imported.draft);
      this.validateResource("skill", imported.draft);
      const report = warnings.length
        ? `${imported.report}\n\n## Warnings\n${warnings.map((warning) => `- ${warning}`).join("\n")}`
        : imported.report;
      const text = `${report}\n\n${this.renderDraftText(resource, imported.draft)}`;
      const execution = {
        invocation: {
          kind: "invocation" as const,
          method: "ask",
          arguments: [{ name: "input", value: input.trim() }],
          source: "chat" as const
        },
        method: { id: "ask", title: "Ask", kind: "command" as const, source: "builtin" as const },
        result: { kind: "ask" as const, text },
        durationMs: Date.now() - started
      };
      return { draft: imported.draft, response: { kind: "workflow", executions: [execution] } };
    }
    if (resource.type === "skill" && !resource.target && looksLikeGithubUrl(input)) {
      throw new Error("This is a GitHub URL. Switch to Import to install a Skill from it.");
    }
    if (resource.type === "skill" && !resource.target) resource.origin = "describe";
    const images: string[] = [];
    const structured = this.runtime.supportsConversationSchema?.(metadata) === true;
    const prompt = resourcePrompt(resource, this.storage.attachmentPrompt(input, this.workspaceTrusted ? images : undefined), structured);
    const draftMetadata = { ...metadata, resourceSource, ...(images.length ? { imagePaths: images } : {}) };
    const response = structured
      ? await this.runtime.executeConversation("ask", prompt, draftMetadata, { outputSchema: RESOURCE_DRAFT_SCHEMA })
      : await this.runtime.executeConversation("ask", prompt, draftMetadata);
    if (response.result.kind !== "ask") throw new Error("The selected Agent did not return resource text.");
    const value = structured ? parseDraftObject(response.result.text) : agentResultCandidates(response.result.text)[0]?.value;
    if (value === undefined) throw new Error("The Agent returned invalid resource JSON. Refine the request and try again.");
    if (typeof value.name !== "string" || typeof value.content !== "string") throw new Error("The resource needs a name and content.");
    const limits = this.resourceFileLimits(resource, value.content);
    const files = mergeResourceFiles((resource.draft ?? resource.target)?.files, structured ? value.files ?? undefined : value.files, limits);
    const draft: ResourceDocument = { name: resource.target?.name ?? value.name.trim(), content: value.content, ...(files.length ? { files } : {}) };
    if (!resource.target) resourceFileName(resource.type, draft.name);
    this.validateResource(resource.type, draft);
    const flowIssues = resource.type === "api" ? await this.apiFlowIssues(draft.content) : [];
    // Keep generated JSON out of the final conversation response; list the files instead.
    response.result.text = this.renderDraftText(resource, draft, flowIssues);
    return { draft, response: { kind: "workflow", executions: [response] } };
  }

  saveResource(resource: ResourceSession): Promise<ResourceTarget> {
    const snapshot = structuredClone(resource);
    const operation = this.resourceWrite.then(() => this.writeResource(snapshot));
    this.resourceWrite = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async writeResource(resource: ResourceSession): Promise<ResourceTarget> {
    if (!resource.draft) throw new Error("Generate a resource draft first.");
    const { type, scope, draft, target } = resource;
    this.validateResource(type, draft);
    // A historical API may already break the wrapper rule; only a newly created
    // API is blocked, so upgrading Dext cannot make existing work unsaveable.
    if (type === "api" && !target) {
      const issues = await this.apiFlowIssues(draft.content);
      if (issues.length) {
        throw new Error(`${this.apiFlowIssueText(issues)}\n\nA new API must keep each top-level Dext API call in its own named wrapper and compose the wrappers in the entry function.`);
      }
    }
    // A pack install names directories, not individual files, so check the
    // pack and skill roots as well as every destination file.
    if (type === "skill" && resource.origin === "import") {
      await this.preflightImportedSkill(resource, draft);
    }
    const path = target?.path ?? resourceFileName(type, draft.name);
    // Skill files retain their exact bytes, including files at the size limit.
    const normalize = (content: string): string => type === "skill" || content.endsWith("\n") ? content : `${content}\n`;
    const content = normalize(draft.content);
    const limits = this.resourceFileLimits(resource, content);
    const files = mergeResourceFiles(target?.files, draft.files, limits).map((file) => ({ ...file, content: normalize(file.content) }));
    const previousFiles = new Map(resourceFiles(target?.files, limits).map((file) => [file.path, file.content]));
    const uri = vscode.Uri.joinPath(this.resourceRoot(type, scope), ...resourcePathSegments(type, path));
    const supportingRoot = files.length ? vscode.Uri.joinPath(this.resourceRoot("rule", scope), "..") : undefined;
    const writes = [
      ...files.map((file) => ({ uri: vscode.Uri.joinPath(supportingRoot!, ...file.path.split("/")), content: file.content, previous: previousFiles.get(file.path) })),
      { uri, content, previous: target?.content }
    ];
    const destinations = new Set<string>();
    // Check the entire bundle before changing anything, including unchanged companions.
    for (const file of writes) {
      const key = file.uri.toString().toLowerCase();
      if (destinations.has(key)) throw new Error("A supporting file duplicates the primary resource path.");
      destinations.add(key);
      if ((vscode.workspace.textDocuments ?? []).some((document) => document.uri.toString().toLowerCase() === key && document.isDirty)) {
        throw new Error(`This resource has unsaved editor changes: ${file.uri.fsPath}. Save them and select the resource again before updating it.`);
      }
      if (file.previous !== undefined) {
        const current = new TextDecoder().decode(await vscode.workspace.fs.readFile(file.uri));
        if (current !== file.previous) throw new Error(`This resource changed on disk: ${file.uri.fsPath}. Select it again to load the latest version before saving.`);
      } else {
        try { await vscode.workspace.fs.stat(file.uri); throw new Error(`Resource '${file.uri.fsPath}' already exists. Select it to edit, or choose a different name.`); }
        catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error; }
      }
    }
    const attempted: typeof writes = [];
    try {
      for (const file of writes) {
        if (file.content === file.previous) continue;
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(file.uri, ".."));
        attempted.push(file);
        await vscode.workspace.fs.writeFile(file.uri, new TextEncoder().encode(file.content));
      }
    } catch (error) {
      const failures: string[] = [];
      for (const file of attempted.reverse()) {
        try {
          if (file.previous !== undefined) await vscode.workspace.fs.writeFile(file.uri, new TextEncoder().encode(file.previous));
          else await vscode.workspace.fs.delete(file.uri);
        } catch (rollbackError) {
          if (!(file.previous === undefined && rollbackError instanceof vscode.FileSystemError && rollbackError.code === "FileNotFound")) failures.push(file.uri.fsPath);
        }
      }
      if (failures.length) throw new Error(`Resource save failed: ${String(error)}. Could not restore: ${failures.join(", ")}. Check these files before retrying.`);
      throw error;
    }
    return { name: draft.name, path, content, ...(files.length ? { files } : {}) };
  }

  /** The webview cannot read configuration itself, so the settings it renders
   * with travel with the rest of its state. */
  private webviewSettings(): NonNullable<SidebarState["settings"]> {
    const configuration = vscode.workspace.getConfiguration("dext");
    return {
      submitOnEnter: configuration.get<boolean>("submitOnEnter", true) !== false
    };
  }

  setAgentSelection(selection: AgentSelection): void {
    const previous = this.agents.currentSelection();
    this.agents.setSelection(selection);
    this.runtime.setAgentSelection(selection);
    if (selection.profileId === "deepseek-harness" && previous.profileId !== "deepseek-harness") {
      void this.agentRunner.harness.refreshSettings();
    }
  }

  /** Profiles exposed to the composer. */
  agentProfiles(): AgentProfile[] {
    const configured = vscode.workspace.getConfiguration("dext").get<unknown>("agentCli", DEFAULT_AGENT_PROFILE_IDS);
    const ids = Array.isArray(configured)
      ? [...new Set(configured
        .filter((item): item is string => typeof item === "string" && item.trim() !== "")
        .map((item) => item.trim()))]
      : [];
    const enabledIds = ids.filter((id) => (SUPPORTED_AGENT_PROFILE_IDS as readonly string[]).includes(id));
    const selectedIds = enabledIds.length ? enabledIds : DEFAULT_AGENT_PROFILE_IDS;
    return this.agents.list(selectedIds);
  }

  /** Returns non-empty profile IDs that cannot be used by `dext.agentCli`. */
  invalidAgentCliIds(): string[] {
    const configured = vscode.workspace.getConfiguration("dext").get<unknown>("agentCli", DEFAULT_AGENT_PROFILE_IDS);
    if (!Array.isArray(configured)) return [];
    return [...new Set(configured
      .filter((item): item is string => typeof item === "string" && item.trim() !== "")
      .map((item) => item.trim())
      .filter((id) => !(SUPPORTED_AGENT_PROFILE_IDS as readonly string[]).includes(id)))];
  }

  refreshAgentProfiles(): void {
    const profiles = this.agentProfiles();
    this.runtime.setAgentProfiles(profiles);
    const selection = this.agents.currentSelection();
    if (selection.profileId && !profiles.some((profile) => profile.id === selection.profileId)) {
      const fallback = profiles[0];
      if (fallback) {
        const next = { ...selection, profileId: fallback.id, model: "", reasoningEffort: "", speed: "", serviceTier: "" };
        this.agents.setSelection(next);
        this.runtime.setAgentSelection(next);
      }
    }
  }

  updateAgentProfile(profile: AgentProfile): void {
    if (profile.provider === "codex" || profile.provider === "claude") this.resetCliDiscovery();
    this.agents.update(profile);
    this.refreshAgentProfiles();
  }

  async dispose(): Promise<void> {
    // Each Code conversation may hold a kernel child process; nothing else kills them.
    this.stopKernel();
    this.frames?.dispose();
    await Promise.all([this.mcp.dispose(), this.globalMcp.dispose()]);
    await this.agentRunner.dispose();
  }

  async discoverHarnessPresets(): Promise<void> {
    const profile = this.agents.list().find((item) => item.provider === "deepseek-harness");
    if (!profile) return;
    clearHarnessPresetCache();
    const presets = await listHarnessPresets(profile);
    this.updateAgentProfile({ ...profile, presets });
  }

  configurePiRuntime(extensionPath: string): void { this.agentRunner.pi.configure({ extensionPath }); }

  /** Video frames are decoded by the editor, so a provider's own child process
   * cannot reach them; it is handed a tool that asks this bridge instead. */
  configureVideoFrames(extensionUri: vscode.Uri): void {
    const script = vscode.Uri.joinPath(extensionUri, "dist", "framesMcp.js").fsPath;
    // A source checkout without a build has no tool process to launch.
    if (!existsSync(script)) return;
    const videoFrames = new VideoFrames({ extensionUri, storage: this.storage });
    this.frames = new FramesBridge(script, (path, times) => videoFrames.capture(path, times));
    this.runtime.setHostMcpServers([this.frames.mcpServer]);
  }

  private readonly cliDiscoveryKeys = new Map<string, string>();

  resetCliDiscovery(): void {
    this.cliDiscoveryKeys.clear();
    this.agents.clearDiscovery();
  }

  async discoverCliModels(id: string): Promise<boolean> {
    if (!this.isTrustedLocalWorkspace() || (id !== "codex" && id !== "claude")) return false;
    const profile = this.agentProfiles().find((item) => item.id === id);
    if (!profile) return false;
    const root = this.workspaceRoot;
    const args = vscode.workspace.getConfiguration("dext").get<Record<string, string[]>>("agentCliArgs", {})[id] ?? [];
    const key = JSON.stringify([root, profile.command, args]);
    if (this.cliDiscoveryKeys.get(id) === key) return false;
    this.cliDiscoveryKeys.set(id, key);
    try {
      const result = await this.agentRunner.cli.discoverModels(profile, root, args);
      if (this.cliDiscoveryKeys.get(id) !== key || !this.workspaceTrusted || this.workspaceRoot !== root) return false;
      this.agents.setDiscovery(id, result);
      this.refreshAgentProfiles();
      return true;
    } catch {
      if (this.cliDiscoveryKeys.get(id) === key) this.cliDiscoveryKeys.delete(id);
      return false;
    }
  }

  piDiscoveryKey(): string {
    const profile = this.agents.list().find((item) => item.provider === "pi");
    const args = this.workspaceTrusted ? vscode.workspace.getConfiguration("dext").get<Record<string, string[]>>("agentCliArgs", {}).pi ?? [] : [];
    return piDiscoveryIdentity(this.workspaceRoot, this.workspaceTrusted, profile?.command, args);
  }

  async discoverPiModels(model?: string): Promise<void> {
    const key = this.piDiscoveryKey(), root = this.workspaceRoot;
    const profile = this.agents.list().find((item) => item.provider === "pi");
    if (!profile) return;
    const args = this.workspaceTrusted ? vscode.workspace.getConfiguration("dext").get<Record<string, string[]>>("agentCliArgs", {}).pi ?? [] : [];
    const discovery = await this.agentRunner.pi.discoverModels(profile, root, args, model, this.workspaceTrusted);
    if (key !== this.piDiscoveryKey()) return;
    this.agentRunner.pi.onModels?.(profile, discovery, key);
  }

  async discoverHarnessModels(): Promise<void> {
    const profile = this.agents.list().find((item) => item.provider === "deepseek-harness");
    if (!profile) return;
    await this.discoverHarnessPresets();
    const args = this.workspaceTrusted
      ? vscode.workspace.getConfiguration("dext").get<Record<string, string[]>>("agentCliArgs", {})["deepseek-harness"] ?? []
      : [];
    await this.agentRunner.harness.refreshSettings();
    const modelOptions = await this.agentRunner.harness.discoverModels(profile, this.workspaceRoot, args);
    const defaultModel = modelOptions.find((item) => item.isDefault);
    this.updateAgentProfile({ ...profile, presets: this.agents.list().find((item) => item.id === profile.id)?.presets ?? [], models: modelOptions.map((item) => item.id), modelOptions, defaults: {
      ...(defaultModel ? { model: defaultModel.id } : {}),
      ...(defaultModel?.defaultReasoningEffort ? { reasoningEffort: defaultModel.defaultReasoningEffort } : {})
    } });
  }

  /**
   * Runs Code mode. The third argument carries the kernel-only options, which is
   * only the creation mode a resource draft was requested from.
   */
  async executeInput(
    source: string,
    metadata: Readonly<ExecutionMetadata> = {},
    run: { resourceSource?: "describe" | "import" } = {}
  ): Promise<InputExecutionResponse> {
    await this.assertCurrentWorktree(metadata);
    const root = metadata.worktree ? worktreeRoot(metadata.worktree) : this.workspaceRoot;
    const apiRoots = this.apiRoots(root);
    const globalApiRoot = join(this.storage.globalStorageUri.fsPath, "api");
    const allowedApiRoots = metadata.worktree
      ? (await Promise.all(apiRoots.map(async (apiRoot) =>
        apiRoot === globalApiRoot || await worktreeUriAllowed(metadata.worktree!, vscode.Uri.file(apiRoot)) ? apiRoot : undefined)))
        .filter((path): path is string => path !== undefined)
      : apiRoots;
    const kernel = this.kernelHost(root, metadata.worktree);
    try {
      return await kernel.runSource(source, {
        execution: { ...metadata, ...(run.resourceSource ? { resourceSource: run.resourceSource } : {}) },
        ...(metadata.signal ? { signal: metadata.signal } : {}),
        apiRoots: allowedApiRoots,
        context: await this.codeContext(source, metadata.worktree)
      });
    } finally {
      this.reservedKernels.delete(kernel);
      // The run is over, so the processes it kept alive are now only spare memory.
      this.pruneKernels();
    }
  }

  /**
   * The `@path` tokens in a Code run's source. The old compiler turned them into
   * typed references; the kernel cannot, so the host resolves them once per run
   * and attaches them to every API call the run makes. A token that cannot be
   * resolved stays readable text instead of failing the run.
   */
  private async codeContext(source: string, worktree?: WorktreeExecutionScope): Promise<CodeRef[]> {
    const resolver = worktree ? new ContextResolver(new VsCodeContextHost(worktree)) : this.contextResolver;
    const references: CodeRef[] = [];
    const seen = new Set<string>();
    for (const part of inputReferenceDisplayParts(source)) {
      if (part.kind !== "ref" || part.reference.kind !== "file") continue;
      const path = part.reference.payload;
      if (seen.has(path)) continue;
      seen.add(path);
      try {
        references.push(await resolver.resolveReference({ kind: "file", path }));
      } catch {
        // An unresolvable token is reported by the turn when the model needs it;
        // there is nothing to attach.
      }
    }
    return references;
  }

  async executeConversation(
    mode: "agent" | "ask" | "plan",
    input: string,
    metadata: Readonly<ExecutionMetadata> = {},
    context: Readonly<ConversationTurnContext> = { outputLanguage: this.outputLanguage() ?? null }
  ): Promise<InputExecutionResponse> {
    await this.assertCurrentWorktree(metadata);
    const images: string[] = [];
    let prompt = this.storage.attachmentPrompt(input, this.workspaceTrusted && !metadata.executePlan ? images : undefined);
    let expectedPlanHash: string | undefined;
    if (mode === "plan" && metadata.planPath && !metadata.executePlan) {
      const target = this.planUri(metadata.planPath, metadata.worktree);
      if (!target) throw new Error(`Plan '${metadata.planPath}' is no longer available.`);
      await this.assertPlanPath(target, metadata.worktree);
      try { await vscode.workspace.fs.stat(target); }
      catch { throw new Error(`Plan '${metadata.planPath}' is no longer available.`); }
      expectedPlanHash = createHash("sha256").update(await vscode.workspace.fs.readFile(target)).digest("hex");
      prompt = [
        "Revise the selected plan document according to the user's request.",
        "Keep the plan complete and internally consistent after applying the requested changes.",
        `Read the current plan from this file before revising it: ${target.fsPath}`,
        "Do not edit that file directly; return the complete revised plan in the required response format so Dext can save it.",
        "",
        "Requested changes:",
        prompt
      ].join("\n");
    }
    const response = await this.runtime.executeConversation(mode, prompt, images.length ? { ...metadata, imagePaths: images } : metadata, context);
    const save = mode === "plan" && !metadata.executePlan;
    if (save) await this.assertCurrentWorktree(metadata);
    const saved = save ? await this.savePlan(input, response, metadata.planPath, expectedPlanHash, metadata.worktree) : response;
    return {
      kind: "workflow",
      executions: [saved],
      steps: [{ method: saved.method.id, state: "success", response: saved }]
    };
  }

  private async assertCurrentWorktree(metadata: Readonly<ExecutionMetadata>): Promise<void> {
    const worktree = metadata.worktree;
    if (!worktree) return;
    const boundRoot = worktreeRoot(worktree);
    if (!this.workspaceTrusted || !vscode.workspace.isTrusted) {
      throw new Error(`This conversation is bound to "${boundRoot}". A trusted local workspace is required.`);
    }
    if (!metadata.validateWorktree) throw new Error("This worktree cannot be validated by the current host.");
    try {
      await metadata.validateWorktree();
    } catch (error) {
      // Reclaim idle processes whose Git registration no longer matches.
      if (!await revalidateGitWorktree(worktree.identity).catch(() => undefined)) {
        this.kernels = this.kernels.filter((kernel) => {
          if (kernel.workspaceRoot !== boundRoot || kernel.busy() || this.reservedKernels.has(kernel)) return true;
          kernel.dispose();
          return false;
        });
      }
      throw error;
    }
  }

  /** A plan is only useful if it survives the turn. The model's document goes
   * to the configured storage location, while its concise explanation remains
   * in the chat beside the file reference. */
  private async savePlan(input: string, response: InputExecutionResponse["executions"][number], existingPath?: string, expectedFileHash?: string, worktree?: WorktreeExecutionScope): Promise<InputExecutionResponse["executions"][number]> {
    const result = response.result;
    if (result.kind !== "plan" || !result.text.trim()) return response;
    const plan = splitPlanResponse(result.text);
    if (!plan.document) return response;
    const written = await this.writePlanFile(input, plan.document, this.storage.location(), existingPath, expectedFileHash, worktree);
    if (!written) return response;
    return { ...response, result: { ...result, text: plan.conversation, planPath: written.reference } };
  }

  /** The one place a plan document is written. `location` is resolved by the
   * caller: the UI's Plan turn passes the setting, and the code API passes its
   * own `location` argument or the setting. Whether to save at all is also the
   * caller's decision, so this method only writes what it was handed.
   *
   * Returns the storage reference history stores plus the file's native path,
   * which is what an outside process needs for a plan kept in global storage. */
  private async writePlanFile(
    input: string,
    document: string,
    location: StorageLocation,
    existingPath?: string,
    expectedFileHash?: string,
    worktree?: WorktreeExecutionScope
  ): Promise<{ reference: string; filePath: string } | undefined> {
    if (!document.trim()) return undefined;
    const workspaceStorage = location === "workspace";
    const workspace = worktree ? vscode.Uri.file(worktreeRoot(worktree)) : this.workspaceUri;
    if (workspaceStorage && (!this.workspaceTrusted || !workspace)) return undefined;
    const segments = workspaceStorage ? planPathSegments(this.planDirectory() || DEFAULT_PLAN_DIRECTORY) : [];
    const directory = workspaceStorage
      ? vscode.Uri.joinPath(workspace!, ...segments)
      : this.storage.directory("plans", location);
    await this.assertPlanPath(directory, worktree);
    let name: string | undefined;
    if (!existingPath) {
      const now = new Date();
      // Two sessions can save in the same second, and a non-ASCII goal always
      // slugs to "plan", so the timestamp alone does not identify the file.
      // shortcut: stat and writeFile are not atomic, so two windows can still
      // collide; use exclusive create when .dext/plans is shared between windows.
      for (let sequence = 1; sequence <= 100 && !name; sequence++) {
        const candidate = planFileName(input, now, sequence);
        try { await vscode.workspace.fs.stat(vscode.Uri.joinPath(directory, candidate)); }
        catch (error) {
          if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error;
          name = candidate;
        }
      }
      if (!name) throw new Error("One hundred plans already share this name; choose a different goal or directory.");
    }
    const target = existingPath
      ? this.planUri(existingPath, worktree) ?? vscode.Uri.joinPath(directory, ...planPathSegments(existingPath))
      : vscode.Uri.joinPath(directory, name!);
    await this.assertPlanPath(target, worktree);
    await vscode.workspace.fs.createDirectory(directory);
    if (existingPath) {
      const actualHash = createHash("sha256").update(await vscode.workspace.fs.readFile(target)).digest("hex");
      if (!expectedFileHash || actualHash !== expectedFileHash) throw new Error("Plan changed while generating its revision; external edits were preserved. Retry the revision against the current file.");
    }
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(`${document}\n`));
    const reference = existingPath ?? (workspaceStorage ? [...segments, name!].join("/") : this.storage.reference("plans", name!, location));
    return { reference, filePath: target.fsPath };
  }

  planUri(reference: string, worktree?: WorktreeExecutionScope): vscode.Uri | undefined {
    const workspace = worktree ? vscode.Uri.file(worktreeRoot(worktree)) : this.workspaceUri;
    if (worktree && isAbsolute(reference) && insideRoot(this.storage.directory("plans", "global").fsPath, reference, { allowRoot: false })) {
      return vscode.Uri.file(reference);
    }
    const stored = this.storage.uriForReference("plans", reference, workspace);
    if (stored) return stored;
    if ((!worktree && this.storage.location() !== "workspace") || !workspace) return undefined;
    try { return vscode.Uri.joinPath(workspace, ...planPathSegments(reference)); }
    catch { return undefined; }
  }

  private async assertPlanPath(uri: vscode.Uri, worktree?: WorktreeExecutionScope): Promise<void> {
    if (!worktree) return;
    const global = this.storage.directory("plans", "global").fsPath;
    if (insideRoot(global, uri.fsPath) && await insideRealRoot(global, uri.fsPath)) return;
    if (!await worktreeUriAllowed(worktree, uri)) throw new Error("The saved Plan must stay inside the conversation worktree or global Dext Plan storage.");
  }

  private async validateQueuedPlan(planPath: unknown, expectedHash: unknown, metadata: Readonly<ExecutionMetadata> = {}): Promise<string> {
    if (!this.workspaceTrusted || !this.workspaceUri) throw new Error("Executing a Plan requires a trusted local workspace.");
    await this.assertCurrentWorktree(metadata);
    if (typeof planPath !== "string" || typeof expectedHash !== "string"
      || !/^[a-f0-9]{64}$/u.test(expectedHash) || !planPath.endsWith(".plan.md") || planPath.includes("\0")) {
      throw new Error("executePlan requires a saved .plan.md path and its SHA-256 hash.");
    }
    const globalDirectory = this.storage.directory("plans", "global");
    const workspace = metadata.worktree ? vscode.Uri.file(worktreeRoot(metadata.worktree)) : this.workspaceUri;
    const target = isAbsolute(planPath) ? vscode.Uri.file(planPath) : this.storage.uriForReference("plans", planPath, workspace)
      ?? vscode.Uri.joinPath(workspace, ...planPathSegments(planPath));
    await this.assertPlanPath(target, metadata.worktree);
    const global = insideRoot(globalDirectory.fsPath, target.fsPath, { allowRoot: false });
    const root = global ? globalDirectory : workspace;
    if (!insideRoot(root.fsPath, target.fsPath, { allowRoot: false }) || !await insideRealRoot(root.fsPath, target.fsPath, { allowRoot: false })) {
      throw new Error("The saved Plan must stay inside the current workspace or Dext Plan storage.");
    }
    const reference = planPathSegments(relativePath(root.fsPath, target.fsPath)).join("/");
    const bytes = await vscode.workspace.fs.readFile(target);
    if (createHash("sha256").update(bytes).digest("hex") !== expectedHash) throw new Error("The saved Plan has changed. Synchronize it before executing.");
    return global ? this.storage.reference("plans", reference, "global") : reference;
  }

  endAgentSession(sessionId: string): void {
    this.runtime.endAgentSession(sessionId);
  }

  isTrustedLocalWorkspace(): boolean {
    return this.workspaceTrusted;
  }

  mcpCredentialServers(transport?: "http" | "stdio", kind?: McpCredentialKind): McpServerConfig[] {
    return this.mcp.listServers().filter((server) => {
      if (!server.auth || (transport && server.transport !== transport)) return false;
      return kind === undefined || mcpCredentialKind(server) === kind;
    });
  }

  /** Every configured server plus the ones a rejected manifest dropped, so
   * Verify can select any server and explain a rejection instead of hiding it. */
  mcpServerChoices(): Array<{ name: string; detail: string; reason?: string }> {
    const choices: Array<{ name: string; detail: string; reason?: string }> = this.mcp.listServers().map((server) => ({
      name: server.name,
      detail: server.transport === "http"
        ? redactedMcpUrl(server)
        : `${server.command} ${(server.args ?? []).join(" ")}`.trim()
    }));
    for (const [name, reason] of this.mcpServerRejections) {
      if (choices.some((choice) => choice.name === name)) continue;
      choices.push({ name, detail: "rejected configuration", reason });
    }
    return choices.sort((left, right) => left.name.localeCompare(right.name));
  }

  async setMcpAccessToken(serverName: string, token: string): Promise<void> {
    const server = this.assertCredentialServer(serverName);
    if (!this.mcpSecrets) throw new Error("VS Code SecretStorage is not available.");
    await this.mcpSecrets.store(
      serverName,
      token,
      server.scope === "global" ? "global" : "workspace",
      mcpCredentialKind(server)
    );
  }

  /** Discovers the authenticated server's tools and updates its manifest's
   * explicit allowlist while preserving JSONC comments and formatting. */
  async discoverAndPersistMcpTools(serverName: string): Promise<number> {
    const server = this.assertCredentialServer(serverName);
    const discovered = await this.mcp.discoverServerTools(serverName);
    const folder = vscode.workspace.workspaceFolders?.[0];
    const directories: Array<{ uri: vscode.Uri; scope: "project" | "global" }> = [];
    if (folder?.uri.scheme === "file") directories.push({ uri: vscode.Uri.joinPath(folder.uri, ".dext", "mcp"), scope: "project" });
    if (folder?.uri.scheme === "file") {
      for (const entry of this.workspaceDirectories("mcpDirectories")) directories.push({ uri: vscode.Uri.joinPath(folder.uri, entry), scope: "project" });
    }
    directories.push({ uri: vscode.Uri.joinPath(this.storage.globalStorageUri, "mcp"), scope: "global" });
    for (const { uri: directory, scope } of directories) {
      if (server.scope && server.scope !== scope) continue;
      let files = 0;
      const visit = async (current: vscode.Uri, depth: number): Promise<number | undefined> => {
        if (depth > 12) return undefined;
        let entries: [string, vscode.FileType][];
        try { entries = await vscode.workspace.fs.readDirectory(current); }
        catch (error) {
          if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return undefined;
          throw error;
        }
        for (const [name, type] of entries.sort(([left], [right]) => left.localeCompare(right))) {
          if (type === vscode.FileType.Directory) {
            const found = await visit(vscode.Uri.joinPath(current, name), depth + 1);
            if (found !== undefined) return found;
            continue;
          }
          if (type !== vscode.FileType.File || !name.toLowerCase().endsWith(".jsonc")) continue;
          if (files >= MCP_MANIFEST_LIMIT) return undefined;
          files += 1;
          const file = vscode.Uri.joinPath(current, name);
          let source: string;
          // One unreadable or oversized manifest must not abort the discovery that finds the target.
          try {
            if ((await vscode.workspace.fs.stat(file)).size > MCP_MANIFEST_BYTES) continue;
            source = new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
          } catch { continue; }
          const parsed = parseMcpManifest(source, file.fsPath);
          if (parsed.server?.name !== serverName) continue;
          const tools = discovered.map((tool) => {
            // Some MCP servers (including older Teambition package versions)
            // omit outputSchema from tools/list. Keep a schema authored in the
            // manifest so rediscovery does not silently disable result hints.
            const existing = parsed.tools.find((candidate) => candidate.tool === tool.name);
            return {
              name: tool.name,
              ...(tool.description ? { description: tool.description } : {}),
              ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
              ...(tool.outputSchema ?? existing?.outputSchema
                ? { outputSchema: tool.outputSchema ?? existing?.outputSchema } : {})
            };
          });
          const edits = modify(source, ["tools"], tools, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
          await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(applyEdits(source, edits)));
          await this.reload();
          return tools.length;
        }
        return undefined;
      };
      const found = await visit(directory, 0);
      if (found !== undefined) return found;
    }
    throw new Error(`MCP manifest for '${serverName}' could not be found.`);
  }

  async clearMcpAccessToken(serverName: string): Promise<void> {
    const server = this.assertCredentialServer(serverName);
    if (!this.mcpSecrets) throw new Error("VS Code SecretStorage is not available.");
    await this.mcpSecrets.delete(
      serverName,
      server.scope === "global" ? "global" : "workspace",
      mcpCredentialKind(server)
    );
  }

  async verifyMcpServer(serverName: string): Promise<void> {
    if (!this.workspaceTrusted) throw new Error("MCP credentials require a trusted local workspace.");
    if (!this.mcp.getServer(serverName)) {
      const rejection = this.mcpServerRejections.get(serverName);
      throw new Error(rejection
        ? `MCP server '${serverName}' was rejected: ${rejection}`
        : `MCP server '${serverName}' is not configured.`);
    }
    await this.mcp.verifyServer(serverName);
  }

  private assertCredentialServer(serverName: string): McpServerConfig {
    if (!this.workspaceTrusted) throw new Error("MCP credentials require a trusted local workspace.");
    const server = this.mcp.getServer(serverName);
    if (!server) {
      const rejection = this.mcpServerRejections.get(serverName);
      if (rejection) throw new Error(`MCP server '${serverName}' was rejected: ${rejection}`);
    }
    if (!server?.auth) throw new Error(`MCP server '${serverName}' does not declare a token credential.`);
    return server;
  }
}
