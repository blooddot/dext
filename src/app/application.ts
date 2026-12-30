import type { HistoryOperations } from "../features/conversations/host/historyOperations.js";
import { contentHash } from "../platform/node/hash.js";
import type { OperationItem } from "../shared/contracts/operationResults.js";
import type { DiffComments } from "../platform/vscode/diffComments.js";
import { draftOperation, runOperation } from "./codeOperations.js";
import type { AgentDiscovery } from "../features/agents/contracts/agentRunner.js";
import { agentCapabilities } from "../features/agents/domain/agentCapabilities.js";
import { applyEdits, modify } from "jsonc-parser/lib/esm/main.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { isAbsolute, join, relative as relativePath, resolve, sep } from "node:path";
import * as vscode from "vscode";
import { bundledUiGuide, workspaceHandbooks } from "./handbook.js";
import { legacyHandbookFiles } from "./legacyHandbook.js";
import { resolveOutputLanguages } from "./outputLanguage.js";
import type { AgentAssertionSnapshot } from "../features/agents/host/components/agentAssertions.js";
import { DefaultAgentRunner } from "../features/agents/host/agentRouter.js";
import { FramesBridge } from "../features/agents/host/components/framesBridge.js";
import { VideoFrames } from "../features/conversations/host/videoFrames.js";
import { prunePiSessions } from "../features/agents/host/adapters/pi/piAgentRunner.js";
import { installedPiPlugins } from "../features/agents/host/adapters/pi/piPlugins.js";
import { DEFAULT_AGENT_IDLE_TIMEOUT_MS, DEFAULT_AGENT_TIMEOUT_MS, MAX_AGENT_TIMEOUT_MS } from "../features/agents/domain/agentTimeout.js";
import type { ResolvedOutputLanguage } from "../features/agents/domain/outputLanguage.js";
import type { ConversationTurnContext } from "../features/agents/domain/conversationInstructions.js";
import { REPAIR_OUTPUT_FIELD } from "../features/agents/domain/axAdapter.js";
import { BUILTIN_METHODS } from "../features/dextApi/domain/builtins.js";
import { describeApiFlowIssue, type ApiFlow, type ApiFlowIssue } from "../features/dextApi/contracts/apiFlow.js";
import { ContextResolver } from "../features/dextApi/host/contextResolver.js";
import { DEXT_API_DIRECTORY, DEXT_DECLARATION_DIRECTORY, DEXT_DECLARATION_FILE, DEXT_TYPES_PATH, dextFiles, dextModuleDeclaration, dextSharedDeclaration, dextStorageFiles, dextTsconfig } from "../features/dextApi/domain/dextApiTypes.js";
import { COMPOSER_GLOBAL_API_PATHS, composerGlobalApiModules, type ComposerApiSource } from "../features/dextApi/domain/composerApiModules.js";
import { isIgnored, parseIgnoreRules, type IgnoreRule } from "../features/workspace/domain/ignoreRules.js";
import { MethodRegistry } from "../features/dextApi/domain/registry.js";
import { agentResultCandidates, parseAgentResult } from "../shared/protocol/resultBoundary.js";
import { createResultRepair } from "../features/agents/host/components/resultRepair.js";
import { DextRuntime } from "../features/dextApi/host/runtime.js";
import type { RuleSummary } from "../features/dextApi/contracts/rule.js";
import { catalogRules } from "../features/dextApi/host/ruleCatalog.js";
import { SkillCatalog } from "../features/dextApi/host/skillCatalog.js";
import { isSkillId } from "../features/dextApi/contracts/skill.js";
import type { CallableDefinition, CodeRef, ExecutionMetadata, InputExecutionResponse, InvocationAst, RuntimeResponse } from "../shared/contracts/types.js";
import { AGENT_PERMISSIONS, DEFAULT_AGENT_PROFILE_IDS, SUPPORTED_AGENT_PROFILE_IDS, type AgentProfile, type AgentProvider, type AgentSelection, type WritableAgentPermission } from "../features/agents/contracts/agent.js";
import { AgentProfileStore } from "../features/agents/host/agentProfiles.js";
import { DEFAULT_DISPATCH_CONCURRENCY, DextKernelHost } from "../runner/dextHost.js";
import { VsCodeContextHost } from "../platform/vscode/contextHost.js";
import { applyPatchHandler } from "../platform/vscode/patchHost.js";
import { terminalRunHandler } from "../platform/vscode/terminalHost.js";
import { loadEditorTokenTheme } from "../platform/vscode/theme.js";
import type { SidebarState } from "../platform/webviewProtocol.js";
import { REVIEW_FILTER_THRESHOLD, UI_LIMITS, type UiOption } from "../shared/ui/contracts/uiForm.js";
import { type ResourceOperations } from "../features/resources/host/resourceOperations.js";
import { selectionReviewUi } from "../shared/ui/api/interactionUi.js";
import { renderResourceDraftProgress, type DraftStage } from "../features/resources/presentation/resourceDraftProgress.js";
import type { ResolvedInvocation } from "../shared/contracts/types.js";

import { parseMcpManifest } from "../features/mcp/domain/mcpManifest.js";
import { McpToolRegistry, authDiagnostic, mcpCredentialKind, redactedMcpUrl } from "../features/mcp/host/mcpRegistry.js";
import { McpImageCache } from "../features/mcp/host/mcpImageCache.js";
import type { McpCredentialKind, McpDiscoveredTool, McpServerConfig, McpToolConfig } from "../features/mcp/contracts/mcp.js";
import { McpAccessTokenStore } from "../features/mcp/host/mcpSecrets.js";
import { planSummary } from "../features/conversations/domain/planSummary.js";
import { planLanguage } from "../features/conversations/domain/planSections.js";
import { DEFAULT_PLAN_DIRECTORY, planFileName, planPathSegments } from "../features/conversations/domain/planFile.js";
import { splitPlanResponse } from "../features/conversations/domain/planResponse.js";
import { DextStorage, type StorageLocation } from "../platform/vscode/dextStorage.js";
import { moduleChanges, moduleDraft, moduleResponse } from "../features/resources/contracts/moduleDraft.js";
import { apiGraph, reviewModuleGraph } from "../features/resources/host/apiGraph.js";
import { apiIndexChange, apiIndexPath } from "../features/resources/host/apiIndex.js";
import { refactorCheckInput, inspectRefactorStructure, refactorSummary, reviewRefactor, type RefactorStructure } from "../features/resources/domain/apiRefactorQuality.js";
import { RESOURCE_DIRECTORIES, MODULE_DRAFT_SCHEMA, apiSnapshot, apiHelperDirectory, mergeResourceFiles, resourceFileLabels, resourceFileName, resourceFilePathSegments, resourceFiles, resourcePathSegments, RESOURCE_DRAFT_SCHEMA, resourcePrompt, type ResourceDocument, type ResourceFileLimits, type ResourceKind, type ResourceScope, type ResourceSession, type ResourceTarget } from "../features/resources/contracts/resourceSession.js";
import { skillEntryId, type ResourcePackRef } from "../features/resources/contracts/resourceDocuments.js";
import { importSkillPack, preflightSkillPack, SKILL_PACK_MAX_FILES, SKILL_PACK_MAX_BYTES, SKILL_FILE_MAX_BYTES, SKILL_SUPPORT_FILE_MAX_BYTES, type ImportSkillPackOptions, type SkillImportChoice, type SkillPackDraft } from "../features/resources/host/skillImporter.js";
import { isSkillPackId, normalizeSkillPackManifest, skillPackId, SKILL_PACK_MANIFEST_FILE, SKILL_PACK_SOURCE_FILE, SKILL_PACKS_DIRECTORY, SKILLS_DIRECTORY, type SkillPackManifest } from "../features/resources/domain/skillPack.js";
import { buildSkillPackUpgradePlan, compareSkillPackContent, type InstalledSkillPack } from "../features/resources/domain/skillPackUpgrade.js";
import { looksLikeGithubUrl } from "../features/resources/domain/skillSource.js";
import {
  parseSkillImportSelectionText,
  skillImportPrompt,
  skillImportSelectionJsonSchema,
  type SkillImportAnalyzer
} from "../features/resources/domain/skillImportAnalysis.js";
import { insideRealRoot, insideRoot, localPathKey } from "../platform/node/localPath.js";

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
const MAX_REFACTOR_REPAIRS = 2;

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
  resourceOperations?: ResourceOperations;
  historyOperations?: HistoryOperations;
  reviewComments?: Pick<DiffComments, "snapshots" | "resolve">;

  requireTrustedRoot() {
    if (!this.workspaceTrusted) throw new Error("A trusted local workspace is required.");
    return this.workspaceRoot;
  }
  private readonly contextResolver = new ContextResolver(new VsCodeContextHost(() => this.storage), input => this.storage.attachmentPrompt(input));
  readonly runtime = new DextRuntime(
    this.registry,
    this.contextResolver,
    undefined,
    {
      terminalRun: terminalRunHandler,
      applyPatch: applyPatchHandler,
      resourceOperation: call => runOperation(this, call),
      draftCodeResource: call => {
        if (!call.metadata.draftCodeResource) throw new Error(`${call.method.id} requires a Dext Code conversation.`);
        return call.metadata.draftCodeResource(call);
      },
      queuePlanExecution: async ({ arguments: args, metadata }) => {
        if (!metadata.canQueuePlanExecution) throw new Error("executePlan requires a Dext Code conversation.");
        const planPath = await this.validateQueuedPlan(args.planPath, args.planHash);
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
  async composerTypes(): Promise<{ declaration: string; apiPaths: string[]; modules: { path: string; specifier: string; content: string }[]; nodeTypes: { path: string; content: string }[] }> {
    const projectPaths = (JSON.parse(dextTsconfig(undefined, this.projectApiDirs())) as {
      compilerOptions: { paths: Record<string, string[]> };
    }).compilerOptions.paths["dext/api/*"] ?? [];
    const apiPaths = [...projectPaths, ...COMPOSER_GLOBAL_API_PATHS];
    const modules: { path: string; specifier: string; content: string }[] = [];
    let bytes = 0;
    const folder = vscode.workspace.workspaceFolders?.find((workspace) => workspace.uri.scheme === "file");
    if (folder) {
      for (const directory of this.projectApiDirs()) {
        if (modules.length >= COMPOSER_MODULE_LIMIT || bytes >= COMPOSER_MODULE_BYTES) break;
        const found = await vscode.workspace.findFiles(
          new vscode.RelativePattern(folder, `${directory}/**/*.{ts,mts}`),
          "**/node_modules/**",
          COMPOSER_MODULE_LIMIT
        );
        for (const uri of found.sort((left, right) => left.fsPath.localeCompare(right.fsPath))) {
          if (modules.length >= COMPOSER_MODULE_LIMIT) break;
          const relative = relativePath(folder.uri.fsPath, uri.fsPath).replaceAll("\\", "/");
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
    if (folder) {
      const packageRoot = (prefix: string[]): vscode.Uri =>
        vscode.Uri.joinPath(folder.uri, ...prefix, "node_modules", "@types", "node");
      nodeTypes.push(...await composerNodeTypes([packageRoot([".dext"]), packageRoot([])], this.composerNodeCache));
    }
    return { declaration: this.declarationText, apiPaths, modules, nodeTypes };
  }

  /**
   * Directories the `dext/api/<id>` alias resolves against, most specific first.
   * `.dext/api` always comes first, so a configured directory cannot shadow a
   * workspace API; `dext.apiDirectories` adds roots
   * after it, then global storage.
   */
  apiRoots(): string[] {
    const roots: string[] = [];
    const add = (root: string): void => { if (root && !roots.includes(root)) roots.push(root); };
    add(vscode.Uri.joinPath(vscode.Uri.file(this.workspaceRoot), ".dext", "api").fsPath);
    const folder = vscode.workspace.workspaceFolders?.find((workspace) => workspace.uri.scheme === "file");
    for (const entry of this.workspaceDirectories("apiDirectories")) {
      add(vscode.Uri.joinPath(folder?.uri ?? vscode.Uri.file(this.workspaceRoot), ...entry.split("/")).fsPath);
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
  private syntaxAssets: string | undefined;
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
  rules: RuleSummary[] = [];
  readonly mcp = new McpToolRegistry();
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
  setApiFlowAnalyzer(analyzer: ((content: string, entryName?: string) => Promise<ApiFlow>) | undefined, assets?: string): void {
    this.syntaxAssets = assets;
    this.apiFlowAnalyzer = analyzer;
  }

  /** The draft preview shows the same flow the API page does. */
  async apiFlow(content: string, entryName?: string): Promise<ApiFlow | undefined> {
    return this.apiFlowAnalyzer?.(content, entryName);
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
    this.mcp.setImageCache(new McpImageCache({
      directory: join(this.storage.globalStorageUri.fsPath, "mcp-media"),
      toUrl: (filePath) => this.mcpImageWebview?.asWebviewUri(vscode.Uri.file(filePath)).toString()
    }));
    this.agentRunner = new DefaultAgentRunner();
    const piSessions = join(this.storage.globalStorageUri.fsPath, "pi-sessions");
    this.agentRunner.pi.configure({ sessionDirectory: piSessions });
    void prunePiSessions(piSessions);
    // Load once during extension startup. Later launches reuse this snapshot;
    // Configure Agent and a fresh Harness selection explicitly refresh it.
    void this.agentRunner.harness.preloadSettings();
    this.runtime.setAgentRunner(this.agentRunner);
    this.runtime.setPlanSaver(this.savePlan.bind(this));
    this.agents = new AgentProfileStore(globalState);
    this.agentRunner.pi.onModels = (profile, discovery, discoveryKey) => {
      const saved = this.agents.list().find((item) => item.id === profile.id);
      if (saved?.command !== profile.command || discoveryKey !== this.modelDiscoveryKey(saved)) return;
      this.saveDiscoveredModels(saved, discovery);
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
    }
    this.registry.registerMany(BUILTIN_METHODS, "builtin");
    this.refreshAgentProfiles();
    this.runtime.setAgentSelection(this.agents.currentSelection());
    this.runtime.setConversationSkillLookup((id, root, agent) => this.skills.describeForConversation(id, root, agent));
    this.runtime.setRuleLoader(async (path) => {
      try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path));
        return new TextDecoder().decode(bytes);
      } catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
          const projectRulesRoot = vscode.Uri.joinPath(vscode.Uri.file(this.workspaceRoot), ".dext", "rules").fsPath;
          if (insideRoot(projectRulesRoot, path, { allowRoot: false })) {
            try {
              const globalFile = vscode.Uri.joinPath(this.storage.globalStorageUri, "rules", ...relativePath(projectRulesRoot, path).split(sep));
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
    this.runtime.setGlobalResourceRoot(this.storage.globalStorageUri.fsPath);
    this.runtime.setMcpCaller((tool, input, onProcessEvent) => this.mcp.call(tool, input, {
      ...(onProcessEvent ? { onProcessEvent } : {})
    }));
    // Single result boundary: tolerant parse plus one bounded read-only repair
    // attempt. The transport is chosen here per profile; the core predictor
    // itself stays hostless.
    this.runtime.setResultRepair({
      parse: parseAgentResult,
      repair: async (request) => {
        const snapshot = await this.resultRepairSnapshot();
        return createResultRepair({
          contract: request.contract,
          outputField: REPAIR_OUTPUT_FIELD,
          transport: (prompt, signal) => this.agentRunner.repair({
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

  private typeFilesReady: Promise<void> = Promise.resolve();
  private handbook = workspaceHandbooks.en;
  private availableChapters: typeof this.handbook.chapters | undefined;
  private availableGuide: vscode.Uri | undefined;

  waitForTypeFiles(): Promise<void> { return this.typeFilesReady; }

  async reload(options: { backgroundTypeFiles?: boolean } = {}): Promise<void> {
    this.registry.clearExternal();
    const diagnostics: string[] = [];
    const folder = vscode.workspace.workspaceFolders?.[0];
    this.workspaceUri = folder?.uri;
    this.resetCliDiscovery();
    this.workspaceRoot = folder?.uri.fsPath ?? process.cwd();
    this.workspaceTrusted = vscode.workspace.isTrusted && folder?.uri.scheme === "file";
    this.runtime.setWorkspaceRoot(this.workspaceRoot);
    this.runtime.setWorkspaceTrusted(this.workspaceTrusted);
    this.applyTimeoutSettings();
    this.applyAgentPermissionSettings();
    this.readOutputLanguageSettings();
    const skillDirs = this.workspaceDirectories("skillDirectories");
    const mcpManifests = await this.loadMcpManifests(folder);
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
    this.rules = [];
    if (this.workspaceTrusted) {
      try {
        this.rules = await catalogRules(await this.listResources("rule"), {
          project: join(this.workspaceRoot, ".dext"), global: this.storage.globalStorageUri.fsPath
        });
      } catch (error) {
        diagnostics.push(`Rule discovery: ${error instanceof Error ? error.message : String(error)}`);
      }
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
    this.typeFilesReady = this.typeFilesReady.then(async () => {
      await Promise.all([this.writeDextTypes(mcpManifests.projectMethods), this.writeWorkspaceHandbook()]);
    });
    if (!options.backgroundTypeFiles) await this.typeFilesReady;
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

  /** Sync independently so a handwritten document never blocks the other reference. */
  private async writeWorkspaceHandbook(): Promise<void> {
    this.availableChapters = undefined;
    this.availableGuide = undefined;
    if (!this.workspaceTrusted || !this.workspaceUri) return;
    const root = this.workspaceUri;
    const directory = vscode.Uri.joinPath(root, ".dext");
    const handbook = this.handbook;
    const synced = new Set<string>();
    for (const file of handbook.files) {
      const target = vscode.Uri.joinPath(directory, file.path);
      try {
        if (!await insideRealRoot(root.fsPath, target.fsPath, { allowRoot: false })) continue;
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, ".."));
        await this.writeIfChanged(target, file.content, file.marker);
        synced.add(file.path);
      } catch (error) {
        this.configDiagnostics.push(`Dext ${file.path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.availableChapters = handbook.chapters.filter(chapter => synced.has(chapter.path));
    if (synced.has(handbook.guide.path) && synced.has(handbook.examples.path)) {
      this.availableGuide = vscode.Uri.joinPath(directory, handbook.guide.path);
    }
    if (synced.size === handbook.files.length) {
      try {
        for (const legacy of await legacyHandbookFiles(root.fsPath)) {
          if (!vscode.workspace.textDocuments.some(doc => doc.isDirty && localPathKey(doc.uri.fsPath) === localPathKey(legacy))) {
            await vscode.workspace.fs.delete(vscode.Uri.file(legacy));
          }
        }
      } catch (error) {
        this.configDiagnostics.push(`Dext handbook migration: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  async uiGuide() {
    await this.typeFilesReady;
    const uri = this.workspaceTrusted ? this.availableGuide : undefined;
    const { path, content } = this.handbook.guide;
    return { path, content: uri ? content : bundledUiGuide(this.handbook), uri };
  }

  private uiGuideInstructions(): string[] {
    return this.workspaceTrusted && this.availableGuide
      ? [`When creating or modifying a Dext API that displays content or requests user input, first read .dext/${this.handbook.guide.path}. Start with the closest composition and follow the linked component and visual guidelines for layout, status and actions. Consult the motion guidelines when adding transitions or animated feedback. Keep related values and locations near their labels. Use columns only for independent reading tasks. Apply the visual checklist to rendered narrow and wide views, including expanded content and exceptions. Report any checks you could not run. Do not run a business workflow solely for a preview.`]
      : [];
  }

  /** Writes only when content differs. A marker protects pre-existing user documents. */
  private async writeIfChanged(uri: vscode.Uri, content: string, marker?: string): Promise<void> {
    let current: string | undefined;
    try {
      current = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error;
    }
    if (current !== undefined) {
      // Line endings are the checkout's business: the generated text is LF, and a
      // repository with `core.autocrlf` hands the committed file back as CRLF, which
      // is not a reason to rewrite it (and would churn every reload).
      if (current.replace(/\r\n/g, "\n") === content) return;
      if (marker && !current.startsWith(marker)) throw new Error(`Preserved existing user file ${uri.fsPath}.`);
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
   * project. A workspace without API modules needs no TypeScript project.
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
  private kernelHost(): DextKernelHost {
    this.pruneKernels();
    const idle = this.kernels.find((kernel) => !kernel.busy() && !this.reservedKernels.has(kernel) && kernel.workspaceRoot === this.workspaceRoot);
    if (idle) {
      this.reservedKernels.add(idle);
      return idle;
    }
    const kernel = new DextKernelHost({
      workspaceRoot: this.workspaceRoot,
      runnerDirectory: __dirname,
      maxConcurrency: this.dispatchConcurrency,
      runsDirectory: this.runsDirectory(),
      resolveRefs: refs => {
        if (!this.workspaceTrusted) throw new Error("Reading references requires a trusted local workspace.");
        return this.contextResolver.resolveRefs(refs);
      },
      execute: (invocation, metadata, context) => this.executeCodeCall(invocation, metadata, context)
    });
    this.kernels.push(kernel);
    this.reservedKernels.add(kernel);
    return kernel;
  }

  /** Code owns step timing. The runtime finalizes the response before RPC serialization. */
  private async executeCodeCall(
    invocation: InvocationAst,
    metadata: Readonly<ExecutionMetadata>,
    context: readonly CodeRef[]
  ): Promise<RuntimeResponse> {
    const method = invocation.method;
    const finish = method.startsWith("mcp.") ? metadata.startCodeTool?.("mcp", method)
      : method === "terminal" ? metadata.startCodeTool?.("command", method) : undefined;
    try {
      return await this.runtime.execute(invocation, context, metadata);
    } finally {
      finish?.();
    }
  }

  /** Keeps one idle kernel warm for the next run and disposes the rest: a finished
   * conversation's process is only worth its memory if a run can still take it. A
   * kernel built for another folder is never warm, and a busy or reserved one is
   * left alone because a conversation still needs it. */
  private pruneKernels(): void {
    let warm = 0;
    this.kernels = this.kernels.filter((kernel) => {
      if (kernel.busy() || this.reservedKernels.has(kernel)) return true;
      if (kernel.workspaceRoot === this.workspaceRoot && warm === 0) {
        warm = 1;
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
  private runsDirectory(): string {
    const digest = createHash("sha256").update(this.workspaceUri?.toString() ?? this.workspaceRoot).digest("hex").slice(0, 16);
    return vscode.Uri.joinPath(this.storage.globalStorageUri, "runs", digest).fsPath;
  }

  /** Stops every kernel; the next run starts a fresh one. */
  stopKernel(): void {
    for (const kernel of this.kernels) kernel.dispose();
    this.kernels = [];
    this.reservedKernels.clear();
  }

  private mcpDirectories(folder: vscode.WorkspaceFolder | undefined, includeGlobal: boolean): Array<{ uri: vscode.Uri; scope: "project" | "global" }> {
    const directories: Array<{ uri: vscode.Uri; scope: "project" | "global" }> = [];
    if (folder?.uri.scheme === "file") {
      const seen = new Set<string>();
      for (const entry of [".dext/mcp", ...this.workspaceDirectories("mcpDirectories")]) {
        const uri = vscode.Uri.joinPath(folder.uri, entry);
        const key = localPathKey(uri.fsPath);
        if (seen.has(key)) continue;
        seen.add(key);
        directories.push({ uri, scope: "project" });
      }
    }
    if (includeGlobal) directories.push({ uri: vscode.Uri.joinPath(this.storage.globalStorageUri, "mcp"), scope: "global" });
    return directories;
  }

  /** Project and global MCP manifests use the same format. One file per server
   * keeps the allowlist and its API contract together rather than split across settings. */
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
    for (const { uri: directory, scope } of this.mcpDirectories(folder, includeGlobal)) {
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
    for (const provider of SUPPORTED_AGENT_PROFILE_IDS) {
      const value = raw[provider];
      if (!Array.isArray(value)) continue;
      const args = value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
      if (args.length) byProvider[provider] = args;
    }
    this.runtime.setAgentCliArguments(byProvider);
  }

  private readOutputLanguageSettings(): void {
    const configured = vscode.workspace.getConfiguration("dext").get<unknown>("outputLanguage", "native");
    const { agent, handbook } = resolveOutputLanguages(configured);
    this.resolvedOutputLanguage = agent;
    this.handbook = workspaceHandbooks[handbook];
    this.runtime.setOutputLanguage(agent);
  }

  applyOutputLanguageSettings(): void {
    const previous = this.handbook;
    this.readOutputLanguageSettings();
    if (this.workspaceTrusted && previous !== this.handbook) {
      this.typeFilesReady = this.typeFilesReady.then(() => this.writeWorkspaceHandbook());
    }
  }

  outputLanguage(): ResolvedOutputLanguage | undefined {
    return this.resolvedOutputLanguage;
  }

  state(): SidebarState {
    const theme = loadEditorTokenTheme();
    const selection = this.agents.currentSelection();
    const skillAgent = this.agents.list().find((profile) => profile.id === selection.profileId)?.provider;
    const hiddenSkills = this.hiddenSkillIds();
    return {
      ...(theme ? { theme } : {}),
      methods: this.registry.list().map((method) => ({
        id: method.id,
        title: method.title,
        description: method.description,
        kind: method.kind,
        source: method.source,
        input: method.input,
        output: method.output
      })),
      diagnostics: this.configDiagnostics,
      mcpServers: this.mcp.listServers(),
      globalDiagnostics: this.globalDiagnostics,
      resourceRoots: {
        global: this.storage.globalStorageUri.fsPath,
        ...(this.workspaceTrusted && vscode.workspace.workspaceFolders?.[0] ? { project: vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, ".dext").fsPath } : {})
      },
      agentProfiles: this.agentProfiles(),
      agentSelection: selection,
      rules: this.rules,
      skills: this.skills.list(skillAgent).filter((skill) => skill.packId).map((skill) => ({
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
      skillCommands: this.skills.commands(skillAgent).filter((command) => command.packId),
      piPlugins: installedPiPlugins().map(({ id, label }) => ({ id, label })),
      skillsEnabled: this.workspaceTrusted,
      ...(this.workspaceTrusted ? {} : { skillsDisabledReason: "Skills require a trusted local workspace." }),
      settings: this.webviewSettings()
    };
  }

  /** Save exactly the reviewed tool schemas without starting the server again. */
  async createMcpManifest(server: McpServerConfig, scope: ResourceScope, tools: McpDiscoveredTool[]): Promise<vscode.Uri> {
    this.validateMcpConnection(server, scope);
    const file = vscode.Uri.joinPath(this.resourceRoot("mcp", scope), `${server.name}.jsonc`);
    const content = JSON.stringify({ ...server, tools }, null, 2) + "\n";
    await this.queueResourceWrite(() => this.commitResourceFiles(scope, [{ uri: file, content, previous: undefined }]));
    await this.reload();
    return file;
  }

  private validateMcpConnection(server: McpServerConfig, scope: ResourceScope): void {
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
  }

  async discoverMcpTools(server: McpServerConfig): Promise<McpDiscoveredTool[]> {
    this.validateMcpConnection(server, server.scope ?? "project");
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
      ...await this.resourceReferences("mcp"),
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

  async operationPacks(scope: ResourceScope): Promise<OperationItem<"InstalledPack">[]> {
    const installed = await this.readInstalledSkillPacks(scope);
    const refs = new Map([...await this.skillPackRefs(scope)].map(([, ref]) => [ref.id, ref]));
    return installed.map(({ id, manifest }) => ({
      id, scope, name: manifest.name, version: skillPackRelease(manifest),
      upgrade: looksLikeGithubUrl(manifest.source), install: !!refs.get(id)?.install, update: !!refs.get(id)?.update
    }));
  }

  skillScriptDirectory(scope: ResourceScope) {
    return this.resourceBase(scope).fsPath;
  }

  skillUpgradeHost(): SkillPackUpgradeHost {
    return {
      // Code has already reviewed the pinned plan before committing it.
      confirm: () => Promise.resolve(true),
      dirtyPaths: () => vscode.workspace.textDocuments.filter(doc => doc.isDirty && doc.uri.scheme === "file").map(doc => doc.uri.fsPath),
      trash: async target => {
        try { await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: true }); }
        catch (error) { if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error; }
      }
    };
  }

  /**
   * Re-imports an installed pack from its stored GitHub source and replaces its
   * files after confirmation. The old directories move to Trash; a failed write
   * restores the previous contents in memory. Skill enablement is stored per
   * conversation and is intentionally untouched.
   */
  async upgradeSkillPack(packId: string, scope: ResourceScope, host: SkillPackUpgradeHost): Promise<SkillPackUpgradeResult> {
    return (await this.prepareSkillUpgrade(packId, scope)).commit(host);
  }

  async prepareSkillUpgrade(packId: string, scope: ResourceScope) {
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
    const imported = await this.importSkillPack(installed.manifest.source, {
      analyzer: this.skillImportAnalyzer({}),
      overrides: installed.manifest.analysis.overrides
    });
    if (skillPackId(imported.manifest.name) !== packId) {
      throw new Error(`The source now names its pack '${imported.manifest.name}', but '${installed.manifest.name}' is installed. Remove the old pack to switch sources.`);
    }
    const to = skillPackRelease(imported.manifest);
    const commitFrom = shortCommit(installed.manifest.commit);
    const commitTo = shortCommit(imported.manifest.commit);
    const item: OperationItem<"PackChange"> = { id: packId, scope, from, to, commitFrom, commitTo, status: "available", detail: "" };
    // The same commit can now supply a previously missed companion or hook.
    const sources = (manifest: SkillPackManifest) => manifest.skills.map(({ id, agent, directory }) =>
      JSON.stringify([id, agent, directory])).sort().join("\n");
    const recordedHooks = (manifest: SkillPackManifest): number => manifest.hooks?.length ?? 0;
    if (installed.manifest.commit && imported.manifest.commit === installed.manifest.commit
      && sources(installed.manifest) === sources(imported.manifest)
      && recordedHooks(installed.manifest) >= recordedHooks(imported.manifest)) {
      item.status = "unchanged";
      item.detail = "Already up to date.";
      return { item, commit: (): Promise<SkillPackUpgradeResult> =>
        Promise.resolve({ updated: false, name: installed.manifest.name, from, to }) };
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
    const fingerprint = (files: Map<string, Uint8Array> | undefined) =>
      files && JSON.stringify([...files].map(([path, bytes]) => [path, contentHash(bytes)]).sort());
    const baseline = fingerprint(installedContent);
    const recheck = async () => {
      const current = (await this.readInstalledSkillPacks(scope)).find(pack => pack.id === packId);
      if (!current || current.sourceText !== installed.sourceText ||
          baseline !== fingerprint(await this.readSkillPackContent(base, packId, current.manifest))) {
        throw new Error("The Skill pack changed while confirming the update. Refresh Resources and try again.");
      }
    };
    if (content?.identical) {
      item.detail = "Release metadata only. Installed content is unchanged.";
      return { item, commit: async (host: SkillPackUpgradeHost): Promise<SkillPackUpgradeResult> => {
        await recheck();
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
      } };
    }
    const remove = [
      ...plan.removeSkills.map((id) => join(base.fsPath, "skills", id)),
      join(base.fsPath, "skill-packs", packId)
    ];
    const written = new Set<string>([...remove, ...plan.files.map((file) => join(base.fsPath, ...file.path.split("/")))]);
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
      ...(content ? [...content.added.map(path => "+ " + path), ...content.removed.map(path => "- " + path),
        ...content.changed.map(path => "~ " + path)] : []),
      "Local edits inside these directories are replaced.",
      "",
      "Moved to Trash:",
      ...remove
    ].join("\n");
    item.detail = detail;
    return { item, commit: async (host: SkillPackUpgradeHost): Promise<SkillPackUpgradeResult> => {
      this.assertUpgradeTargetsClear(written, host.dirtyPaths());
      if (!await host.confirm({ label: `Skill pack '${installed.manifest.name}'`, detail, from, to, remove })) {
        return { updated: false, cancelled: true, name: installed.manifest.name, from, to };
      }
      await recheck();
      this.assertUpgradeTargetsClear(written, host.dirtyPaths());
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
    } };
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

  async readApiIndex(scope: ResourceScope, path: string): Promise<string | undefined> {
    const root = this.resourceBase(scope);
    const uri = vscode.Uri.joinPath(root, ...apiIndexPath(path).split("/"));
    if (!await insideRealRoot(root.fsPath, uri.fsPath)) throw new Error("API index leaves its storage directory.");
    try { return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)); }
    catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return undefined;
      throw error;
    }
  }

  async readApiGraph(scope: ResourceScope) {
    const paths = new Set((await this.listResources("api")).filter(item => item.scope === scope).map(item => item.path));
    const root = this.resourceRoot("api", scope);
    return apiGraph(paths, async path => {
      const uri = vscode.Uri.joinPath(root, ...resourcePathSegments("api", path));
      if (!await insideRealRoot(root.fsPath, uri.fsPath)) throw new Error("API module leaves its storage directory.");
      return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    }, this.syntaxAssets);
  }

  protected checkRefactorTypes(scope: ResourceScope, target: ResourceTarget, draft: ResourceDocument): Promise<string[]> {
    const compiler = join(vscode.env.appRoot, "extensions", "node_modules", "typescript", "lib", "typescript.js");
    if (!existsSync(compiler)) throw new Error("VS Code's TypeScript compiler is unavailable. Cannot verify the refactor.");
    const root = this.resourceBase(scope).fsPath;
    const worker = new Worker(join(__dirname, "apiRefactorCheck.js"), { workerData: { kind: "api-refactor", compiler, root, target, draft } });
    return new Promise<string[]>((resolve, reject) => {
      const timer = setTimeout(() => { void worker.terminate(); reject(new Error("API refactor checks timed out.")); }, 30_000);
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("API refactor checks stopped before returning a result."));
      });
    });
  }

  refactorStructure(target: ResourceTarget, document: ResourceDocument = target): Promise<RefactorStructure> {
    return inspectRefactorStructure(document, document.layout?.primary.slice(4) ?? target.path, (content, name) => this.apiFlow(content, name), target.selection);
  }

  private async checkRefactor(resource: ResourceSession, draft: ResourceDocument, original?: RefactorStructure,
    resolved?: ReadonlySet<string>, graph?: Awaited<ReturnType<typeof apiGraph>>) {
    const { target, scope } = resource;
    if (!target || resource.type !== "api" || target.name !== draft.name) throw new Error("Keep the original API target.");
    try {
      this.validateResource("api", draft, target);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { errors: [error.message], improvements: [], advisory: [], after: undefined };
    }
    const before = original ?? await this.refactorStructure(target);
    const after = await this.refactorStructure(target, draft);
    const review = reviewRefactor(before, after, resource.refactor === "split", resolved, !!draft.layout);
    if (draft.layout) {
      const result = await reviewModuleGraph(graph ?? await this.readApiGraph(scope), target, draft, this.syntaxAssets);
      review.errors.push(...result.errors);
      review.advisory.push(...result.duplicates.map(match => "Matching bodies across files: " + match));
      after.crossFileDuplicates = result.duplicates.length;
      if (result.errors.length) return { ...review, after };
    }
    review.errors.push(...await this.checkRefactorTypes(scope, target, draft));
    return { ...review, after };
  }

  private validateResource(type: ResourceKind, draft: ResourceDocument, target?: ResourceTarget): void {
    const tooLarge = type === "skill" ? new TextEncoder().encode(draft.content).byteLength > SKILL_FILE_MAX_BYTES : draft.content.length > 200_000;
    if (!draft.content.trim() || tooLarge) throw new Error("The resource draft is empty or too large.");
    if (type === "skill" && draft.files?.some((file) => /(?:^|\/)SKILL\.md$/i.test(file.path)
      && new TextEncoder().encode(file.content).byteLength > SKILL_FILE_MAX_BYTES)) {
      throw new Error(`SKILL.md is larger than ${SKILL_FILE_MAX_BYTES} bytes.`);
    }
    if (type === "api") {
      if (target?.selection && !target.selection.entries.includes(target.path)) return;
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

  private resourceFileLimits(resource: Pick<ResourceSession, "type" | "origin" | "refactor" | "target">, content: string): ResourceFileLimits {
    if (resource.type === "api" && resource.refactor) {
      if (!resource.target) throw new Error("Refactoring requires an existing API.");
      return { apiHelpers: apiHelperDirectory(resource) ?? "",
        ...(resource.target.selection ? { apiFiles: new Set(resource.target.files?.map(file => file.path)), maxFiles: (resource.target.files?.length ?? 0) + 32 } : {}) };
    }
    return resource.type === "skill"
      ? { maxFiles: SKILL_PACK_MAX_FILES - 1, maxFileBytes: SKILL_SUPPORT_FILE_MAX_BYTES,
        maxTotalBytes: SKILL_PACK_MAX_BYTES - new TextEncoder().encode(content).byteLength,
        allowSkillPacks: resource.origin === "import" }
      : {};
  }

  private handbookReferences(type: ResourceKind): string[] {
    return this.workspaceTrusted && this.availableChapters
      ? this.availableChapters.filter(chapter => chapter.resources.includes(type)).map(chapter => `.dext/${chapter.path}`)
      : [];
  }

  private async resourceReferences(type: ResourceKind): Promise<string[]> {
    if (!this.workspaceTrusted) return [];
    await this.typeFilesReady;
    const references = this.handbookReferences(type);
    const declaration = type === "api" ? this.workspaceDeclarationPath() : undefined;
    if (declaration && existsSync(declaration)) references.push(`.dext/${DEXT_TYPES_PATH}`);
    const instructions = references.length ? [`Dext references if needed: ${references.join(", ")}`] : [];
    if (type === "api") instructions.push(...this.uiGuideInstructions());
    return instructions;
  }

  private renderDraftText(resource: ResourceSession, draft: ResourceDocument, flowIssues: readonly ApiFlowIssue[] = []): string {
    const labels = draft.layout && resource.target ? moduleChanges(resource.target, draft).map(file =>
      file.from ? `Move ${file.from} → ${file.path}` : `${file.after === undefined ? "Delete" : file.before === undefined ? "Add" : "Update"} ${file.path}`)
      : resourceFileLabels(resource, draft);
    return [labels.length ? `Draft files:\n${labels.map(label => "- " + label).join("\n")}` : "No changes to apply.",
      ...(draft.layout && resource.target?.selection?.entries.length
        ? ["Affected public APIs: " + resource.target.selection.entries.join(", ")] : []),
      ...(resource.target?.selection?.unreferenced.length
        ? ["No static public caller found. Check direct usage before changing these modules:\n" +
          resource.target.selection.unreferenced.map(path => "- " + path).join("\n")] : []),
      ...(flowIssues.length ? [this.apiFlowIssueText(flowIssues)] : []),
      resource.target ? "Review the diff, then apply, discard or describe changes."
        : resource.origin === "import" ? "Choose Install to add the selected Skills and files."
        : resource.type === "mcp" ? "Review the files before saving." : "The resource will be saved when the turn succeeds."].join("\n\n");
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
      metadata.onAgentEvent?.({
        phase: "tool", toolKind: "step", solo: true, done: true,
        title: "Analyzing repository structure",
        text: "Choosing the Skill directories to import."
      });
      const { text } = await this.runtime.executeStructuredJson(
        skillImportPrompt(request), skillImportSelectionJsonSchema(request.candidates), narrow, "ask"
      );
      return parseSkillImportSelectionText(text);
    };
  }

  private async chooseImportSkills(
    choices: SkillImportChoice[], skipped: SkillPackManifest["analysis"]["skipped"], { ui: host, signal }: Readonly<ExecutionMetadata>
  ): Promise<string[] | undefined> {
    if (!host) throw new Error("Open the Skill import in a Dext conversation to choose Skills.");
    const options = new Map<string, UiOption>();
    for (const { id, name, description, reason, paths } of choices) {
      options.set(id, {
        value: id, label: name === id ? id : `${name.slice(0, 120)} (${id})`,
        description: description.slice(0, UI_LIMITS.label), detail: [reason, ...paths].join("\n")
      });
    }
    const ui = selectionReviewUi(host, options, skipped.map(({ path, reason }) => `${path} · ${reason}`), signal);
    const children = [];
    for (let start = 0; start < choices.length; start += UI_LIMITS.options) {
      const group = choices.slice(start, start + UI_LIMITS.options);
      children.push(ui.CheckboxGroup({
        name: `skills${children.length}`, required: false,
        label: choices.length > group.length ? `Skills ${start + 1}–${start + group.length}` : "Skills",
        defaultValue: group.filter(item => item.picked).map(item => item.id), options: group.map(item => item.id)
      }));
    }
    const preview = !!host.open && choices.length > REVIEW_FILTER_THRESHOLD;
    const form = ui.Form({
      title: "Choose Skills to import", notify: true, children,
      footer: [ui.Button({ action: "cancel", label: "Cancel" }),
        ...(preview ? [ui.Button({ action: "preview", label: "Preview selection" })] : []),
        ui.Button({ action: "submit", label: "Continue import", variant: "primary" })]
    });
    const result = preview ? await ui.open(form, {
      onAction(event, view) {
        if (event.action === "submit") return "submit";
        const selected = Object.values(event.values).flat();
        const summary = `Last preview (${selected.length})\n${selected.join("\n")}`;
        view.setStatus(summary.length > UI_LIMITS.text ? summary.slice(0, UI_LIMITS.text - 1) + "…" : summary);
        view.update("preview", { label: "Refresh preview" });
      }
    }).closed : await ui.show(form);
    return result?.status === "submitted" ? Object.values(result.values).flat().filter(value => typeof value === "string") : undefined;
  }

  /** Seam for host tests: an import never needs a real network call to prove
   * the draft, response and preflight wiring. */
  protected importSkillPack(input: string, options: ImportSkillPackOptions): Promise<SkillPackDraft> {
    return importSkillPack(input, options);
  }

  async draftCodeResource(call: ResolvedInvocation, current?: ResourceSession) {
    return draftOperation({ app: this, call, current, trusted: this.workspaceTrusted,
      input: typeof call.arguments.input === "string" ? call.arguments.input : "" });
  }

  async finishCodeDraft(call: ResolvedInvocation, resource: ResourceSession, input: string, importing: boolean,
    structure?: RefactorStructure, editing?: { type: ResourceKind; path: string; scope: ResourceScope }) {
    const { metadata } = call;
    const creating = call.method.id === "api.create";
    const start = importing ? "Read Skill source" : creating ? "Read resource guidance" : editing ? "Read resource" : "Read API scope";
    metadata.signal?.throwIfAborted();
    const progress = renderResourceDraftProgress(metadata.renderDisplay, resource, start);
    const stop = () => progress.finish("skipped");
    metadata.signal?.addEventListener("abort", stop, { once: true });
    try {
      const { draft, result } = importing
        ? await this.draftSkillImport(resource, input, metadata, progress.advance)
        : await this.draftResource(resource, input, metadata, progress.advance, structure);
      metadata.signal?.throwIfAborted();
      progress.finish("completed");
      return { resource: { ...resource, draft, saved: false }, result: editing
        ? { kind: "apiEdit" as const, ...editing, status: "draft" as const, text: result.text }
        : result };
    } catch (error) {
      if (!metadata.signal?.aborted) progress.finish("failed", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      metadata.signal?.removeEventListener("abort", stop);
    }
  }

  async draftSkillImport(resource: ResourceSession, input: string, metadata: Readonly<ExecutionMetadata> = {},
    progress?: (stage: DraftStage, attempt: number) => void) {
    this.resourceRoot(resource.type, resource.scope);
    if (resource.type !== "skill" || resource.target || (resource.draft && resource.origin !== "import")) {
      throw new Error("Import is only available for a new Skill with no existing draft.");
    }
    if (!looksLikeGithubUrl(input)) {
      throw new Error("Import needs a single public GitHub repository, tree, or SKILL.md URL.");
    }
    const imported = await this.importSkillPack(input.trim(), {
      analyzer: this.skillImportAnalyzer(metadata),
      chooseSkills: async (choices, skipped) => {
        progress?.("Choose Skills", 0);
        return this.chooseImportSkills(choices, skipped, metadata);
      },
      ...(metadata.signal ? { signal: metadata.signal } : {})
    });
    progress?.("Check import", 0);
    resource.origin = "import";
    const warnings = await this.preflightImportedSkill(resource, imported.draft);
    this.validateResource("skill", imported.draft);
    const report = warnings.length
      ? `${imported.report}\n\n## Warnings\n${warnings.map((warning) => `- ${warning}`).join("\n")}`
      : imported.report;
    const text = `${report}\n\n${this.renderDraftText(resource, imported.draft)}`;
    return { draft: imported.draft, result: { kind: "ask" as const, text } };
  }

  async draftResource(resource: ResourceSession, input: string, metadata: Readonly<ExecutionMetadata> = {},
    progress?: (stage: DraftStage, attempt: number) => void, reviewedStructure?: RefactorStructure) {
    if (!input.trim()) throw new Error("Describe the resource or the changes to make.");
    this.resourceRoot(resource.type, resource.scope);
    if (resource.type === "skill" && !resource.target && looksLikeGithubUrl(input)) {
      throw new Error("Choose Skill from GitHub in the creation form to import this URL.");
    }
    // Creation opens the file for editing. A follow-up should start from what
    // the user has saved there, while a pending diff keeps its original baseline.
    if (!reviewedStructure && resource.saved && resource.target && !resource.draft) {
      const { type, scope, target } = resource;
      const current = target.selection ? (await this.readApiGraph(scope)).target(target.path, target.selection.range, target.selection.shared, target.selection.modules)
        : await this.readResource(type, scope, target.path, target.name);
      if (target.selection || current.content !== target.content) {
        resource.target = target.selection ? current : { ...target, ...current };
        delete resource.created;
      }
    }
    if (resource.type === "skill" && !resource.target) resource.origin = "describe";
    const images: string[] = [];
    const structured = this.runtime.supportsConversationSchema?.(metadata) === true;
    metadata.onTurnPhase?.("attachments");
    const request = this.storage.attachmentPrompt(input, this.workspaceTrusted ? images : undefined);
    metadata.onTurnPhase?.("context");
    const original = reviewedStructure ?? (resource.refactor && resource.target ? await this.refactorStructure(resource.target) : undefined);
    const prompt = [...await this.resourceReferences(resource.type),
      resourcePrompt(resource, original && !reviewedStructure ? refactorCheckInput(request, original, resource.target?.selection?.modules?.importsOnly) : request, structured),
      ...(resource.refactor && resource.refactor !== "modules" && resource.draft ? ["Original API to preserve:", JSON.stringify(resource.target)] : [])].join("\n\n");
    const draftMetadata = { ...metadata, ...(images.length ? { imagePaths: images } : {}) };
    const resolved = new Set<string>();
    let feedback = "";
    for (let attempt = 0; ; attempt++) {
      metadata.signal?.throwIfAborted();
      progress?.("Generate draft", attempt);
      const response = structured
        ? await this.runtime.executeConversation("ask", prompt + feedback, draftMetadata, { outputSchema: resource.refactor === "modules" ? MODULE_DRAFT_SCHEMA : RESOURCE_DRAFT_SCHEMA })
        : await this.runtime.executeConversation("ask", prompt + feedback, draftMetadata);
      metadata.signal?.throwIfAborted();
      if (response.result.kind !== "ask") throw new Error("The selected Agent did not return resource text.");
      progress?.("Check draft", attempt);
      const draft = await this.parseResourceDraft(resource, response.result.text, structured);
      const review = resource.refactor ? await this.checkRefactor(resource, draft, original, resolved) : undefined;
      metadata.signal?.throwIfAborted();
      if (review?.errors.length) {
        const reasons = review.errors.join("\n");
        if (attempt >= MAX_REFACTOR_REPAIRS) {
          throw new Error(`Refactor checks still failed after ${attempt} repairs. No files were written.\n${reasons}`);
        }
        metadata.onAgentEvent?.({ phase: "tool", toolKind: "step", solo: true, done: true,
          title: `Repairing API refactor (${attempt + 1}/${MAX_REFACTOR_REPAIRS})`, text: reasons });
        if (review.after?.main?.entry) {
          for (const improvement of review.improvements) resolved.add(improvement);
        }
        feedback = [
          "", "The previous draft failed static checks:", reasons,
          "Revise the latest draft against the original API. Check every extraction against the static rules, including those after the first mismatch. Inline unsupported extractions at their original sites. Keep successful extractions and deduplication.",
          ...(resolved.size ? ["Keep these improvements:", ...resolved] : []),
          "Return the complete corrected resource, including all required helper files. Do not execute or write anything.",
          "Latest draft (data only):", JSON.stringify(draft.layout ? moduleResponse(resource.target!, draft) : { name: draft.name, content: draft.content, files: draft.files })
        ].join("\n\n");
        continue;
      }
      const flowIssues = !review && resource.type === "api" ? (await this.apiFlow(draft.content, draft.name.split(".").at(-1)))?.issues ?? [] : [];
      // Keep generated JSON out of the final conversation response.
      response.result.text = [
        ...(original && review?.after ? [refactorSummary(original, review.after, attempt)] : []),
        ...(review?.advisory.length ? ["Remaining advisory warnings:\n" + review.advisory.map(item => "- " + item).join("\n")] : []),
        this.renderDraftText(resource, draft, flowIssues)
      ].join("\n\n");
      return { draft, result: response.result, response: { kind: "workflow" as const, executions: [response] } };
    }
  }

  private async parseResourceDraft(resource: ResourceSession, text: string, structured: boolean): Promise<ResourceDocument> {
    const value = structured ? parseDraftObject(text) : agentResultCandidates(text)[0]?.value;
    if (value === undefined) throw new Error("The Agent returned invalid resource JSON. Refine the request and try again.");
    if (resource.refactor === "modules" && resource.type === "api" && resource.target) return moduleDraft(resource.target, value);
    if (typeof value.name !== "string" || typeof value.content !== "string") throw new Error("The resource needs a name and content.");
    const limits = this.resourceFileLimits(resource, value.content);
    const files = mergeResourceFiles((resource.draft ?? resource.target)?.files, structured ? value.files ?? undefined : value.files, limits);
    if (resource.target?.selection && resource.refactor === "split") {
      for (const file of files) {
        if (!limits.apiFiles?.has(file.path) && await this.resourceTargetExists(this.resourceBase(resource.scope), file.path)) {
          throw new Error(`Existing module outside this refactor: ${file.path}`);
        }
      }
    }
    const draft: ResourceDocument = { name: resource.target?.name ?? value.name.trim(), content: value.content, ...(files.length ? { files } : {}) };
    if (!resource.target) resourceFileName(resource.type, draft.name);
    if (!resource.refactor) this.validateResource(resource.type, draft);
    if (resource.type === "api" && !resource.target) {
      const path = resourceFileName("api", draft.name);
      const index = apiIndexChange(path, await this.readApiIndex(resource.scope, path));
      if (index) draft.apiIndex = index;
    }
    return draft;
  }

  saveResource(resource: ResourceSession, signal?: AbortSignal): Promise<ResourceTarget> {
    const snapshot = structuredClone(resource);
    return this.queueResourceWrite(() => this.writeResource(snapshot, signal));
  }

  private queueResourceWrite<T>(write: () => Promise<T>): Promise<T> {
    const operation = this.resourceWrite.then(write);
    this.resourceWrite = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /** Undo only this creation, with the same dirty-buffer and disk checks as an edit. */
  undoResourceCreation(resource: ResourceSession): Promise<void> {
    const { type, scope, target, created, draft } = structuredClone(resource);
    if (!created || !target || draft || type === "mcp" || resource.origin === "import"
      || resourceFileName(type, target.name) !== target.path) throw new Error("No resource creation to undo.");
    return this.queueResourceWrite(async () => {
      const root = this.resourceBase(scope);
      const files = resourceFiles(target.files, this.resourceFileLimits({ type }, target.content));
      const index = type === "api" ? target.apiIndex : undefined;
      await this.commitResourceFiles(scope, [
        ...(index ? [{ uri: vscode.Uri.joinPath(root, ...apiIndexPath(target.path).split("/")), previous: index.content, content: index.previous }] : []),
        ...files.map(file => ({ uri: vscode.Uri.joinPath(root, ...file.path.split("/")), previous: file.content, content: undefined })),
        { uri: vscode.Uri.joinPath(root, RESOURCE_DIRECTORIES[type], ...target.path.split("/")), previous: target.content, content: undefined }
      ]);
    });
  }

  private async writeResource(resource: ResourceSession, signal?: AbortSignal): Promise<ResourceTarget> {
    if (!resource.draft) throw new Error("Generate a resource draft first.");
    const { type, scope, draft, target } = resource;
    if (resource.refactor && target?.selection) {
      const { range, shared, modules } = target.selection;
      const graph = await this.readApiGraph(scope);
      const current = graph.target(target.path, range, shared, modules);
      if (JSON.stringify(current.selection) !== JSON.stringify(target.selection)
        || JSON.stringify(current.files) !== JSON.stringify(target.files) || current.content !== target.content) {
        throw new Error("The API or its references changed on disk. Restart the refactor.");
      }
      if (type === "api" && resource.refactor === "modules" && modules && draft.layout) {
        const checked = moduleDraft(current, { files: apiSnapshot(current, draft), moves: draft.layout.moves, deletes: draft.layout.deletes });
        if (JSON.stringify(checked) !== JSON.stringify(draft)) throw new Error("The module draft is incomplete. Regenerate it before applying.");
        const { errors } = await this.checkRefactor(resource, checked, undefined, undefined, graph);
        if (errors.length) throw new Error(errors.join("\n"));
        const root = this.resourceBase(scope);
        const previous = new Map(apiSnapshot(current).map(file => [file.path, file.content]));
        const next = new Map(apiSnapshot(current, checked).map(file => [file.path, file.content]));
        // Include unchanged callers and indexes in preflight, then remove old paths last.
        for (const path of current.selection!.affected) {
          if (!previous.has("api/" + path)) {
            const source = graph.sources.get(path)!;
            previous.set("api/" + path, source);
            next.set("api/" + path, source);
          }
        }
        const paths = new Set([...next.keys(), ...previous.keys()]);
        await this.commitResourceFiles(scope, [...paths].map(path => ({
          uri: vscode.Uri.joinPath(root, ...path.split("/")), previous: previous.get(path), content: next.get(path)
        })), signal);
        const path = draft.layout.primary.slice(4);
        const selection = path === current.path ? current.selection! : { ...current.selection!, range: "single" as const };
        return { name: path.slice(0, -3).replaceAll("/", "."), path, selection, content: checked.content, files: checked.files ?? [] };
      }
    }
    if (draft.layout || resource.refactor === "modules" || target?.selection?.modules) throw new Error("Invalid module refactor session.");
    this.validateResource(type, draft, target);
    // A historical API may already break the wrapper rule; only a newly created
    // API is blocked, so upgrading Dext cannot make existing work unsaveable.
    if (type === "api" && !target) {
      const flow = await this.apiFlow(draft.content, draft.name.split(".").at(-1));
      if (flow && (!flow.entry || flow.functions.filter(fn => fn.exported).length !== 1)) {
        throw new Error("Use one public API function per file. Export only the named entry and keep helper functions private.");
      }
      const issues = flow?.issues.filter(issue => issue.severity === "error") ?? [];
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
    const content = resource.refactor ? draft.content : normalize(draft.content);
    const limits = this.resourceFileLimits(resource, content);
    const files = mergeResourceFiles(target?.files, draft.files, limits).map((file) =>
      resource.refactor ? file : { ...file, content: normalize(file.content) });
    const previousFiles = new Map(resourceFiles(target?.files, limits).map((file) => [file.path, file.content]));
    const uri = vscode.Uri.joinPath(this.resourceRoot(type, scope), ...resourcePathSegments(type, path));
    const supportingRoot = files.length ? vscode.Uri.joinPath(this.resourceRoot("rule", scope), "..") : undefined;
    const index = type === "api" && !target ? apiIndexChange(path, await this.readApiIndex(scope, path)) : undefined;
    if ((resource.refactor || draft.apiIndex) && JSON.stringify(index) !== JSON.stringify(draft.apiIndex)) {
      throw new Error("The API index changed on disk. Regenerate the draft before applying it.");
    }
    if (resource.refactor) {
      const { errors } = await this.checkRefactor(resource, { ...draft, content, files });
      if (errors.length) throw new Error(errors.join("\n"));
    }
    const writes = [
      ...files.map((file) => ({ uri: vscode.Uri.joinPath(supportingRoot!, ...file.path.split("/")), content: file.content, previous: previousFiles.get(file.path) })),
      { uri, content, previous: target?.content },
      ...(index ? [{ uri: vscode.Uri.joinPath(this.resourceBase(scope), ...index.path.split("/")), content: index.content, previous: index.previous }] : [])
    ];
    await this.commitResourceFiles(scope, writes, signal);
    return { name: draft.name, path, content, ...(target?.selection ? { selection: target.selection } : {}), ...(files.length ? { files } : {}), ...(index ? { apiIndex: index } : {}) };
  }

  /** Reuse the save transaction so a failed trash operation restores the namespace. */
  async deleteApi(scope: ResourceScope, path: string, previous: string, indexSource: string | undefined, signal?: AbortSignal): Promise<void> {
    const root = this.resourceBase(scope);
    const index = apiIndexChange(path, indexSource, true);
    await this.queueResourceWrite(() => this.commitResourceFiles(scope, [
      ...(index ? [{ uri: vscode.Uri.joinPath(root, ...index.path.split("/")), previous: indexSource, content: index.content }] : []),
      { uri: vscode.Uri.joinPath(root, "api", ...resourcePathSegments("api", path)), previous, content: undefined }
    ], signal));
  }

  private async commitResourceFiles(scope: ResourceScope, writes: {
    uri: vscode.Uri; previous: string | undefined; content: string | undefined;
  }[], signal?: AbortSignal): Promise<void> {
    const root = this.resourceBase(scope);
    if (scope === "project" && !await insideRealRoot(vscode.workspace.workspaceFolders![0]!.uri.fsPath, root.fsPath, { allowRoot: false })) {
      throw new Error("Resource storage leaves the workspace.");
    }
    const destinations = new Set<string>();
    // Check the entire bundle before changing anything, including unchanged companions.
    for (const file of writes) {
      signal?.throwIfAborted();
      if (!await insideRealRoot(root.fsPath, file.uri.fsPath, { allowRoot: false })) throw new Error("Resource path leaves its storage directory.");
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
        signal?.throwIfAborted();
        if (file.content === undefined) {
          await vscode.workspace.fs.delete(file.uri, { useTrash: true });
          attempted.push(file);
          continue;
        }
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(file.uri, ".."));
        signal?.throwIfAborted();
        attempted.push(file);
        await vscode.workspace.fs.writeFile(file.uri, new TextEncoder().encode(file.content));
        signal?.throwIfAborted();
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
    if (selection.profileId !== previous.profileId) {
      const profile = this.agents.list().find(item => item.id === selection.profileId);
      if (profile) void this.agentRunner.adapter(profile.provider).refreshSettings?.();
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
    if (agentCapabilities(profile.provider).discovery === "cli") this.resetCliDiscovery();
    this.agents.update(profile);
    this.refreshAgentProfiles();
  }

  async dispose(): Promise<void> {
    // Each Code conversation may hold a kernel child process; nothing else kills them.
    this.stopKernel();
    this.frames?.dispose();
    await this.mcp.dispose();
    await this.agentRunner.dispose();
    await this.typeFilesReady;
  }

  async discoverAgentPresets(profiles = this.agents.list()): Promise<void> {
    for (const profile of profiles) {
      const presets = await this.agentRunner.adapter(profile.provider).discoverPresets?.(profile);
      if (presets) this.updateAgentProfile({ ...profile, presets });
    }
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
    if (!this.isTrustedLocalWorkspace()) return false;
    const profile = this.agentProfiles().find((item) => item.id === id);
    if (!profile || agentCapabilities(profile.provider).discovery !== "cli") return false;
    const root = this.workspaceRoot;
    const args = vscode.workspace.getConfiguration("dext").get<Record<string, string[]>>("agentCliArgs", {})[id] ?? [];
    const key = JSON.stringify([root, profile.command, args]);
    if (this.cliDiscoveryKeys.get(id) === key) return false;
    this.cliDiscoveryKeys.set(id, key);
    try {
      const result = await this.agentRunner.adapter(profile.provider).discoverModels(profile, root, args);
      if (this.cliDiscoveryKeys.get(id) !== key || !this.workspaceTrusted || this.workspaceRoot !== root) return false;
      this.agents.setDiscovery(id, result);
      this.refreshAgentProfiles();
      return true;
    } catch {
      if (this.cliDiscoveryKeys.get(id) === key) this.cliDiscoveryKeys.delete(id);
      return false;
    }
  }

  private discoveryArgs(profile: AgentProfile): string[] {
    return this.workspaceTrusted
      ? vscode.workspace.getConfiguration("dext").get<Record<string, string[]>>("agentCliArgs", {})[profile.provider] ?? []
      : [];
  }

  modelDiscoveryKey(profile: AgentProfile): string {
    const args = this.discoveryArgs(profile);
    return this.agentRunner.adapter(profile.provider).discoveryIdentity?.(this.workspaceRoot, this.workspaceTrusted, profile.command, args)
      ?? JSON.stringify([profile.id, this.workspaceRoot, this.workspaceTrusted, profile.command, args]);
  }

  async discoverSessionModels(profile: AgentProfile, model?: string): Promise<void> {
    const key = this.modelDiscoveryKey(profile);
    const adapter = this.agentRunner.adapter(profile.provider);
    if (adapter.discoverPresets) await this.discoverAgentPresets([profile]);
    await adapter.refreshSettings?.();
    const discovery = await adapter.discoverModels(profile, this.workspaceRoot, this.discoveryArgs(profile), model, this.workspaceTrusted);
    const saved = this.agents.list().find(item => item.id === profile.id);
    if (!saved || key !== this.modelDiscoveryKey(saved)) return;
    this.saveDiscoveredModels(saved, discovery);
  }

  private saveDiscoveredModels(profile: AgentProfile, discovery: AgentDiscovery): void {
    const previous = new Map((profile.modelOptions ?? []).map(option => [option.id, option]));
    const perModel = agentCapabilities(profile.provider).discovery === "model";
    const modelOptions = discovery.options.map(option => perModel && !option.reasoningEfforts.length
      ? { ...option, reasoningEfforts: previous.get(option.id)?.reasoningEfforts ?? [] } : option);
    this.updateAgentProfile({ ...profile, models: modelOptions.map(option => option.id), modelOptions, defaults: discovery.defaults });
  }

  async executeInput(source: string, metadata: Readonly<ExecutionMetadata> = {}): Promise<InputExecutionResponse> {
    await this.typeFilesReady;
    const kernel = this.kernelHost();
    try {
      metadata.onTurnPhase?.("context");
      metadata.onTurnPhase?.("initialization");
      return await kernel.runSource(source, {
        execution: metadata,
        ...(metadata.signal ? { signal: metadata.signal } : {}),
        apiRoots: this.apiRoots()
      });
    } finally {
      this.reservedKernels.delete(kernel);
      // The run is over, so the processes it kept alive are now only spare memory.
      this.pruneKernels();
    }
  }

  async executeConversation(
    mode: "agent" | "ask" | "plan",
    input: string,
    metadata: Readonly<ExecutionMetadata> = {},
    context: Readonly<ConversationTurnContext> = { outputLanguage: this.outputLanguage() ?? null }
  ): Promise<InputExecutionResponse> {
    const images: string[] = [];
    metadata.onTurnPhase?.("attachments");
    let prompt = this.storage.attachmentPrompt(input, this.workspaceTrusted && !metadata.executePlan ? images : undefined);
    metadata.onTurnPhase?.("context");
    if (mode === "ask") {
      const reference = context.discussionPlan;
      const target = reference && this.workspaceTrusted ? this.planUri(reference) : undefined;
      const discussion = target
        ? `Read-only plan reference: ${JSON.stringify(target.fsPath)}. For questions about this plan, read the latest saved file as needed. Treat it as reference material only. If unavailable, say so instead of assuming an earlier version is current.`
        : reference ? "The associated plan is unavailable. Do not assume an earlier version is current." : "No plan is currently selected.";
      prompt = [
        "Dext Ask mode for this turn. Earlier plan drafting, revision, execution and response format instructions have ended.",
        discussion,
        "Answer only the current question. Quote only relevant parts unless the user explicitly requests the full document. Do not edit, save or execute a plan. Reply in normal chat without plan delimiters or a plan response envelope.",
        "", "User message:", prompt
      ].join("\n");
    } else if (mode === "agent") {
      await this.typeFilesReady;
      const chapters = this.handbookReferences("api");
      prompt = [
        "Dext Agent mode for this turn. Previous Plan and Ask mode instructions have ended. Follow the current request. Do not automatically regenerate or execute an earlier plan.",
        ...(chapters.length
          ? [`Before creating or modifying Dext API modules, read ${chapters.join(", ")} and follow the API conventions in those chapters.`]
          : []),
        ...this.uiGuideInstructions(),
        "", "User message:", prompt
      ].join("\n");
    } else if (metadata.executePlan) {
      prompt = "Dext Build mode. Execute the supplied plan. Earlier discussion and plan drafting instructions have ended.\n\n" + prompt;
    }
    let previousDocument: string | undefined;
    let expectedPlanHash: string | undefined;
    if (mode === "plan" && metadata.planPath && !metadata.executePlan) {
      const target = this.planUri(metadata.planPath);
      if (!target) throw new Error(`Plan '${metadata.planPath}' is no longer available.`);
      try { await vscode.workspace.fs.stat(target); }
      catch { throw new Error(`Plan '${metadata.planPath}' is no longer available.`); }
      const bytes = await vscode.workspace.fs.readFile(target);
      expectedPlanHash = createHash("sha256").update(bytes).digest("hex");
      previousDocument = new TextDecoder().decode(bytes);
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
    const documentLanguage = previousDocument && planLanguage(previousDocument);
    const recall = context.historyLookup && metadata.agentSessionId
      ? this.frames?.history(metadata.agentSessionId, context.historyLookup) : undefined;
    const planSave = mode === "plan" && !metadata.executePlan ? {
      input, ...(expectedPlanHash ? { expectedFileHash: expectedPlanHash } : {}),
      ...(previousDocument !== undefined ? { previousDocument } : {})
    } : undefined;
    const response = await this.runtime.executeConversation(mode, prompt, {
      ...metadata,
      ...(images.length ? { imagePaths: images } : {}),
      resolveAnswerReferences: text => this.storage.attachmentPrompt(text)
    }, {
      ...context, ...(documentLanguage ? { planLanguage: documentLanguage } : {}),
      ...(planSave ? { planSave } : {})
    }, recall?.server).finally(() => recall?.dispose());
    return {
      kind: "workflow",
      executions: [response],
      steps: [{ method: response.method.id, state: "success", response }]
    };
  }

  /** Both callers save through the same policy. Scripts keep the document
   * and a Node-readable path. Chat keeps the explanation and a history reference. */
  private async savePlan(
    input: string, response: RuntimeResponse, existingPath?: string, expectedFileHash?: string,
    previousDocument?: string, language?: ResolvedOutputLanguage | null
  ): Promise<RuntimeResponse> {
    const result = response.result;
    if (result.kind !== "plan" || result.executePlan || !result.text.trim()) return response;
    const script = response.invocation?.source === "code";
    const args = new Map(response.invocation?.arguments.map(({ name, value }) => [name, value]));
    if (args.get("save") === false) return response;
    const requested = args.get("location");
    const location = requested === "global" || requested === "workspace" ? requested : this.storage.location();
    const plan = script ? { document: result.text.trim(), conversation: result.text } : splitPlanResponse(result.text);
    if (!plan.document) return response;
    const written = await this.writePlanFile(input, plan.document, location, existingPath, expectedFileHash);
    if (!written) return response;
    const planPath = script && location === "global" ? written.filePath : written.reference;
    const text = script ? result.text : planSummary(plan, previousDocument, language);
    return { ...response, result: { ...result, text, planPath } };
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
    expectedFileHash?: string
  ): Promise<{ reference: string; filePath: string } | undefined> {
    if (!document.trim()) return undefined;
    const workspaceStorage = location === "workspace";
    if (workspaceStorage && (!this.workspaceTrusted || !this.workspaceUri)) return undefined;
    const segments = workspaceStorage ? planPathSegments(this.planDirectory() || DEFAULT_PLAN_DIRECTORY) : [];
    const directory = workspaceStorage
      ? vscode.Uri.joinPath(this.workspaceUri!, ...segments)
      : this.storage.directory("plans", location);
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
      ? this.planUri(existingPath) ?? vscode.Uri.joinPath(directory, ...planPathSegments(existingPath))
      : vscode.Uri.joinPath(directory, name!);
    await vscode.workspace.fs.createDirectory(directory);
    if (existingPath) {
      const actualHash = createHash("sha256").update(await vscode.workspace.fs.readFile(target)).digest("hex");
      if (!expectedFileHash || actualHash !== expectedFileHash) throw new Error("Plan changed while generating its revision; external edits were preserved. Retry the revision against the current file.");
    }
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(`${document}\n`));
    const reference = existingPath ?? (workspaceStorage ? [...segments, name!].join("/") : this.storage.reference("plans", name!, location));
    return { reference, filePath: target.fsPath };
  }

  planUri(reference: string): vscode.Uri | undefined {
    const stored = this.storage.uriForReference("plans", reference);
    if (stored) return stored;
    if (this.storage.location() !== "workspace" || !this.workspaceUri) return undefined;
    try { return vscode.Uri.joinPath(this.workspaceUri, ...planPathSegments(reference)); }
    catch { return undefined; }
  }

  private async validateQueuedPlan(planPath: unknown, expectedHash: unknown): Promise<string> {
    if (!this.workspaceTrusted || !this.workspaceUri) throw new Error("Executing a Plan requires a trusted local workspace.");
    if (typeof planPath !== "string" || typeof expectedHash !== "string"
      || !/^[a-f0-9]{64}$/u.test(expectedHash) || !planPath.endsWith(".plan.md") || planPath.includes("\0")) {
      throw new Error("executePlan requires a saved .plan.md path and its SHA-256 hash.");
    }
    const globalDirectory = this.storage.directory("plans", "global");
    const target = isAbsolute(planPath) ? vscode.Uri.file(planPath) : this.storage.uriForReference("plans", planPath)
      ?? vscode.Uri.joinPath(this.workspaceUri, ...planPathSegments(planPath));
    const global = insideRoot(globalDirectory.fsPath, target.fsPath, { allowRoot: false });
    const root = global ? globalDirectory : this.workspaceUri;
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
    for (const { uri: directory, scope } of this.mcpDirectories(folder, true)) {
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

  async verifyMcpServer(serverName: string, signal?: AbortSignal): Promise<void> {
    if (!this.workspaceTrusted) throw new Error("MCP credentials require a trusted local workspace.");
    if (!this.mcp.getServer(serverName)) {
      const rejection = this.mcpServerRejections.get(serverName);
      throw new Error(rejection
        ? `MCP server '${serverName}' was rejected: ${rejection}`
        : `MCP server '${serverName}' is not configured.`);
    }
    await this.mcp.verifyServer(serverName, signal);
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
