import type { SkillCatalog } from "../features/workflow/host/skillCatalog.js";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import * as vscode from "vscode";
import { insideRealRoot, insideRoot } from "../platform/node/insideRoot.js";
import { createConversationServices, type ConversationServices } from "./conversationSetup.js";
import type { DextApplication } from "./application.js";
import {
AttachmentStore,
MAX_PASTED_VIDEO_BYTES,
writeExactClipboardText
} from "../shared/lib/attachmentStore.js";
import type { AgentSelection } from "../features/agents/contracts/agent.js";
import { DEFAULT_HISTORY_LIMITS, type ConversationHistoryStore, type DextHistorySession } from "../features/conversations/contracts/history.js";
import type { ComposerDraft, ConversationPreferences } from "../features/conversations/contracts/preferences.js";
import type { ComposerWorktreeAction, ConversationWorktreeBinding } from "../features/conversations/contracts/worktree.js";
import { ConversationWorktrees } from "../features/conversations/host/conversationWorktree.js";
import { gitWorktreeFile, listGitWorktrees, runWorktreeGit, type WorktreeCreationRequest, type WorktreeStartPoint } from "../platform/node/worktreeGit.js";
import type { WorktreeConflictScene } from "../platform/node/worktreeConflict.js";
import { worktreeRoot, type GitWorktreeIdentity, type WorktreeExecutionScope } from "../shared/contracts/worktree.js";
import { planPathSegments } from "../features/conversations/domain/planFile.js";
import type { InputNotificationTarget } from "../features/conversations/host/inputNotifications.js";
import { normalizeInputReferenceSource } from "../features/workspace/domain/fileReference.js";
import { harnessPresetOrDefault } from "../features/agents/domain/harnessPresetDefault.js";
import { installedPiPlugins } from "../features/agents/host/piPlugins.js";
import { dedupeSkillIds, withoutSkills } from "../features/conversations/domain/agentSelection.js";
import type { McpServerConfig } from "../features/mcp/host/mcpRegistry.js";
import { RESOURCE_LABELS, resourceFileLabels, type ResourceKind, type ResourceScope, type ResourceSession, type ResourceTarget } from "../features/resources/contracts/resourceSession.js";
import { renderResourcePreview } from "../features/resources/presentation/resourceDocuments.js";
import { renderEditorTabHtml } from "../platform/editor-tabs/editorTabHtml.js";
import { FileSearchController } from "../features/workspace/host/fileSearchController.js";
import { referencedAttachmentNames } from "../platform/vscode/dextStorage.js";
import { ReadyMessageQueue } from "../shared/lib/readyMessageQueue.js";
import {
attachmentFileReference,
clipboardFileReference,
directoryAttachment,
fileAttachment,
pastedSelection,
selectionAttachment,
type SelectionTarget
} from "../platform/vscode/attachments.js";
import { clipboardFileReferences, copyFilePathKeepingFiles, copyFilePathKeepingLine } from "../platform/vscode/clipboardFiles.js";
import { openDextFileReference, openExternalLink, openLocalFileLink } from "../platform/vscode/contextHost.js";
import { appearanceColorStyle } from "../platform/vscode/appearanceColors.js";
import { changedWorkspaceFiles, dirtyBaseline, type DirtyBaseline } from "../platform/vscode/gitChanges.js";
import { TurnSnapshots } from "../platform/vscode/turnSnapshots.js";
import { dextBuiltinNames } from "../features/workflow/domain/dextTypesStatus.js";
import type { WebviewResponse } from "../platform/webviewProtocol.js";
import { webviewRequestSchema } from "../platform/webviewProtocol.js";
import type { DextAppearanceController } from "../platform/vscode/appearance.js";
import type { DextAppearance } from "../shared/contracts/appearance.js";
import { htmlUiAdapter } from "../shared/lib/ui/htmlUiAdapter.js";
import { Inline, Stack, Toolbar } from "../shared/lib/ui/layout/layoutComponents.js";
import { Menu, MenuTrigger, Tab, TabList } from "../shared/lib/ui/navigation/navigationComponents.js";
import { Button, Label } from "../shared/lib/ui/input/nativeControls.js";
import { Alert, Badge } from "../shared/lib/ui/feedback/feedbackComponents.js";
import { Form, NativeSelect, Textarea } from "../shared/lib/ui/input/formComponents.js";
import { Dialog } from "../shared/lib/ui/overlay/dialog.js";
import { Disclosure, DisclosureTrigger } from "../shared/lib/ui/content/disclosure.js";

function imageExtension(mimeType: string): string | undefined {
  const normalized = mimeType.toLowerCase().split(";")[0]!.trim();
  return ({
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    // Videos take the same path: an attachment file named by its MIME type.
    "video/mp4": ".mp4",
    "video/x-m4v": ".m4v",
    "video/quicktime": ".mov",
    "video/webm": ".webm"
  })[normalized];
}

/** The reverse of `imageExtension`, for opening an attachment in the annotation tab. */
import { IMAGE_MIME_TYPES, isVideoAttachment } from "../features/conversations/host/attachmentImage.js";
import { ImageAnnotatorPanel } from "../features/conversations/host/imageAnnotatorPanel.js";

/** Baselines kept for turns that never finish recording one. */
const MAX_TURN_BASELINES = 64;

/** The Webview host. It owns the VS Code surface, the HTML shell, message
 * dispatch and the features outside this round (resources, MCP, attachments).
 * Conversation state lives in the controllers created by conversationSetup. */
export class DextSidebarProvider implements vscode.WebviewViewProvider {
  static readonly viewType = "dext.sidebar";
  static readonly openInputNotificationCommand = "dext.openInputNotification";
  private view: vscode.WebviewView | undefined;
  private readonly messageQueue = new ReadyMessageQueue<WebviewResponse>();
  private readonly inputNotificationActions = new Map<string, (accepted: boolean) => void>();
  /** The Output channel that says whether the composer's types were sent. */
  private composerLog: vscode.OutputChannel | undefined;
  private composerTypesRequest: { worktree: ConversationWorktreeBinding | undefined; view: vscode.WebviewView; pending: Promise<void> } | undefined;
  private composerNodeTypes: {
    version: number; files: Awaited<ReturnType<DextApplication["composerTypes"]>>["nodeTypes"]; applied: boolean;
  } | undefined;
  private composerNodeTypesVersion = 0;
  private readonly attachments = new AttachmentStore();
  private readonly conversation: ConversationServices;
  private readonly worktrees: ConversationWorktrees;
  private worktreeFormSession: string | undefined;
  private readonly worktreeDrafts = new Map<string, { branch?: string; start?: WorktreeStartPoint; directory?: string }>();
  // MCP manifest generation is an Agent-backed operation too, but it is not a
  // conversation turn and therefore does not belong in the execution
  // coordinator. Keeping its controller separately lets the shared Stop button
  // cancel it.
  private mcpAssistantExecution: { requestId: string; controller: AbortController } | undefined;
  private readonly pendingAttachmentDeletes = new Set<string>();
  /** The last draft each conversation reported, written on a pause in typing
   * because a Memento update serializes the extension's whole workspace state. */
  private readonly pendingComposerDrafts = new Map<string, ComposerDraft>();
  private composerDraftTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly resourceOperations = new Set<string>();
  private draftPreview: vscode.WebviewPanel | undefined;
  private imageAnnotatorPanel: ImageAnnotatorPanel | undefined;
  private fileSearch = new FileSearchController(response => this.post(response));
  private disposed = false;
  // Model discovery opens an ACP session. Run it once when this sidebar first
  // needs Harness, or when the user explicitly switches to Harness, rather
  // than before every turn.
  private harnessModelsDiscovered = false;
  private harnessModelDiscovery: Promise<void> | undefined;
  private readonly piModelsDiscovered = new Set<string>();
  private readonly piModelDiscoveries = new Map<string, Promise<void>>();
  /** Git's dirty files when each running turn started, keyed by turn id. */
  private readonly turnBaselines = new Map<string, Promise<DirtyBaseline>>();

  private get activeSession(): DextHistorySession {
    return this.conversation.controller.active();
  }

  private sessionInMap(sessionId: string): DextHistorySession | undefined {
    return this.conversation.controller.session(sessionId);
  }

  private running(sessionId: string): boolean {
    return this.conversation.coordinator.running(sessionId);
  }

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly application: DextApplication,
    private readonly history: ConversationHistoryStore,
    private readonly preferences: ConversationPreferences,
    /** Absent in lightweight host tests that do not exercise appearance. */
    private readonly appearance?: DextAppearanceController
  ) {
    this.worktrees = new ConversationWorktrees({
      workspaceRoot: () => {
        const root = vscode.workspace.workspaceFolders?.[0]?.uri;
        return root?.scheme === "file" && vscode.workspace.isTrusted && application.isTrustedLocalWorkspace() ? root.fsPath : undefined;
      },
      origins: application.globalState,
      open: (binding) => this.startConversation(false, undefined, binding)
    });
    // Every turn keeps a copy of the files it changed, so its diff is the turn's
    // own before/after rather than the last commit.
    const snapshots = new TurnSnapshots(application.storage.globalStorageUri);
    this.conversation = createConversationServices({
      history,
      preferences,
      worktrees: this.worktrees,
      post: (message) => this.post(message),
      postWhenReady: (message) => this.postWhenReady(message),
      currentSelection: () => this.application.state().agentSelection,
      setAgentSelection: (selection) => this.application.setAgentSelection(selection),
      endAgentSession: (sessionId) => this.application.endAgentSession(sessionId),
      profiles: () => this.application.agentProfiles(),
      outputLanguage: () => this.application.outputLanguage(),
      executeConversation: (mode, source, metadata, context) => this.application.executeConversation(mode, source, metadata, context),
      executeInput: (source, metadata) => this.application.executeInput(source, metadata),
      draftResource: (resource, source, metadata) => this.application.draftResource(resource, source, metadata),
      resolveSkillCommand: async (id, selectedSkillIds, args, agent, worktree) => {
        const catalog = worktree ? await this.application.skillCatalog(worktreeRoot(worktree)) : this.application.skills;
        return catalog.resolveCommand(id, selectedSkillIds, args, agent);
      },
      isTrustedLocalWorkspace: () => this.application.isTrustedLocalWorkspace(),
      readPlan: (planPath, worktree) => this.readPlanText(planPath, worktree),
      knownPlan: (reference, worktree) => Boolean(this.application.planUri(reference, worktree)),
      activeSessionId: () => this.activeSession.id,
      disposed: () => this.disposed,
      maxEventTextLength: () => vscode.workspace.getConfiguration("dext").get<number>("history.maxOutputLength", DEFAULT_HISTORY_LIMITS.maxOutputLength),
      resourceBusy: (sessionId) => this.resourceOperations.has(sessionId),
      changedFiles: async (since: number, sessionId: string, turnId: string, written: readonly string[], worktree) => {
        const baselinePromise = this.turnBaselines.get(turnId);
        this.turnBaselines.delete(turnId);
        if (worktree && !await this.worktrees.resolve({ ...worktree, locked: true }).catch(() => undefined)) return undefined;
        const baseline = await baselinePromise;
        const files = await changedWorkspaceFiles(since, written, baseline, worktree);
        if (files?.length) await snapshots.save(sessionId, turnId, files, worktree, baseline);
        return files;
      },
      turnStarted: async (turnId, worktree) => {
        // Unlike the turn's own writes, this read starts before the provider does,
        // so a wake that finishes immediately still finds it. Bounded like the
        // live executions it mirrors: a dropped wake must not grow it forever.
        if (this.turnBaselines.size >= MAX_TURN_BASELINES) this.turnBaselines.delete(this.turnBaselines.keys().next().value!);
        const baseline = dirtyBaseline(worktree);
        this.turnBaselines.set(turnId, baseline);
        if (worktree) await baseline;
      },
      notifyInput: () => this.notifyInput(),
      openInputTarget: (target) => this.openInputTarget(target),
      postActiveExecution: (sessionId, switchId, hostInitiated) => this.postActiveExecution(sessionId, switchId, hostInitiated),
      flushAttachmentDeletes: () => this.flushAttachmentDeletes(),
      runningChanged: () => this.updateRunningContext()
    });
    // The composer holds the declaration in memory instead of reading the generated
    // file, so a reload that changed it — an MCP manifest was added, an API module was
    // written — has to hand over the new text. Without this the editor's TypeScript
    // service would know about a manifest the composer still typed as the built-in
    // surface, and an API module the composer could not resolve at all.
    this.application.onApiReload = () => {
      if (!this.view) return;
      void this.postDextTypes("reload");
    };
  }

  /**
   * Hands the composer everything its TypeScript worker cannot read for itself: the
   * generated declaration and the workspace's own API modules. Both are extra
   * libraries in the worker, and the second one is why `import { commit } from
   * "dext/api/git/commit"` completes there.
   *
   * Both directions are logged to **Dext Input**, because the alternative is a composer
   * that completes nothing and no way to tell whether the input asked, the host
   * answered, or the Webview applied it.
   */
  private postDextTypes(reason: "ready" | "requested" | "reload" | "conversation"): Promise<void> {
    const view = this.view;
    if (!view || !this.messageQueue.isReady) return Promise.resolve();
    const worktree = this.activeSession.worktree;
    const current = this.composerTypesRequest;
    if (reason !== "reload" && current?.view === view && current.worktree === worktree) return current.pending;
    const pending: Promise<void> = this.sendDextTypes(view, worktree, reason, () => this.composerTypesRequest?.pending === pending)
      .finally(() => { if (this.composerTypesRequest?.pending === pending) this.composerTypesRequest = undefined; });
    this.composerTypesRequest = { view, worktree, pending };
    return pending;
  }

  private async sendDextTypes(
    view: vscode.WebviewView, worktree: ConversationWorktreeBinding | undefined,
    reason: "ready" | "requested" | "reload" | "conversation", isCurrent: () => boolean
  ): Promise<void> {
    if (worktree) {
      try { await this.worktrees.resolve(worktree); }
      catch { return; }
    }
    const { nodeTypes = [], ...types } = await this.application.composerTypes(worktree);
    if (!isCurrent() || view !== this.view || worktree !== this.activeSession.worktree || !this.messageQueue.isReady) return;
    if (!this.composerNodeTypes || this.composerNodeTypes.files.length !== nodeTypes.length
      || !this.composerNodeTypes.files.every((file, index) => file.path === nodeTypes[index]?.path && file.content === nodeTypes[index].content)) {
      this.composerNodeTypes = { version: ++this.composerNodeTypesVersion, files: nodeTypes, applied: false };
    }
    const { version, applied } = this.composerNodeTypes;
    const sendNodeTypes = !applied || reason === "requested";
    this.logComposer(`types ${reason}: ${dextBuiltinNames(types.declaration).length} built-in name(s), ${types.modules.length} API module(s), ${sendNodeTypes ? nodeTypes.length : 0} Node type file(s) sent`);
    // The next ready document requests a fresh snapshot. Never queue a delta intended for this document.
    await view.webview.postMessage({
      type: "dextTypes", ...types, nodeTypesVersion: version, ...(sendNodeTypes ? { nodeTypes } : {})
    } satisfies WebviewResponse);
  }

  /** The one line a broken composer can be diagnosed from, in the Output panel. */
  private logComposer(line: string): void {
    try {
      this.composerLog ??= vscode.window.createOutputChannel("Dext Input");
      this.composerLog.appendLine(`[composer] ${line}`);
    } catch {
      // A test harness or an unusual host may not offer an output channel.
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.fileSearch.dispose();
    this.fileSearch = new FileSearchController(response => this.post(response));
    this.view = view;
    // Lightweight host tests construct a partial application without the
    // optional image cache hook.
    this.application.setMcpImageWebview?.(view.webview);
    this.conversation.controller.clearOutputSignatures();
    this.messageQueue.markNotReady();
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "dist"),
        vscode.Uri.joinPath(this.extensionUri, "media"),
        this.application.storage.globalStorageUri,
        ...(vscode.workspace.workspaceFolders?.map((folder) => folder.uri) ?? [])
      ]
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((raw: unknown) => this.receive(raw));
    void this.discoverHarnessModelsOnce().then(
      () => this.refresh(),
      // The picker remains usable with the last known models when dsh is not
      // installed or its provider is temporarily unavailable.
      () => undefined
    );
    void this.discoverPiModelsOnce().then(() => this.refresh()).catch(() => undefined);
    view.onDidDispose(() => {
      // A hidden or reloaded view is gone before its last keystroke's debounce
      // would fire.
      void this.flushComposerDrafts();
      if (this.view === view) {
        this.fileSearch.dispose();
        this.view = undefined;
        this.composerNodeTypes = undefined;
        this.messageQueue.markNotReady();
      }
    });
  }

  /** Broadcasts the host-level choice into this document. */
  setAppearance(theme: DextAppearance): void {
    this.postWhenReady({ type: "dextAppearance", theme });
  }

  async refresh(): Promise<void> {
    const session = this.activeSession;
    const worktree = session.worktree;
    const catalog = await this.conversationSkillCatalog(worktree);
    if (session !== this.activeSession || worktree !== session.worktree) return;
    const state = this.application.state(catalog, worktree);
    const selected = this.conversation.controller.selection(session.id)?.profileId ?? state.agentSelection.profileId;
    const profile = state.agentProfiles?.find((item) => item.id === selected) ?? state.agentProfiles?.[0];
    if (profile) this.discoverCliModels(profile.id);
    if (worktree && !catalog) {
      state.skills = [];
      state.skillCommands = [];
    } else {
      state.agentSelection = this.validateInstalledSkills(state.agentSelection, this.skillIds(catalog));
    }
    await this.post({ type: "state", state });
    void this.postComposerWorktree(session).catch(() => undefined);
    await this.conversation.controller.postPlanContext();
  }

  async resourcesChanged(): Promise<void> {
    await this.conversation.controller.reconcileInstalledSkills(this.skillIds(), (scope) =>
      this.application.isExternalWorktree(scope));
    await this.refresh();
  }

  private async conversationSkillCatalog(worktree?: WorktreeExecutionScope): Promise<SkillCatalog | undefined> {
    if (!worktree) return undefined;
    try {
      await this.worktrees.resolve({ ...worktree, locked: true });
      return await this.application.skillCatalog(worktreeRoot(worktree));
    } catch {
      return undefined;
    }
  }

  /** The default catalog may be absent in a lightweight host test. */
  private skillIds(catalog = this.application.skills): Set<string> {
    return new Set((catalog?.list() ?? []).map((skill) => skill.id));
  }

  private installedPluginIds(): Set<string> {
    return new Set(installedPiPlugins().map((plugin) => plugin.id));
  }

  /** A persisted or late selection may name a skill that was uninstalled while
   * this conversation was closed. Drop it before the UI or a turn can use it. */
  private validateInstalledSkills(selection: AgentSelection, installed: ReadonlySet<string>): AgentSelection {
    if (selection.skills === undefined) return selection;
    const skills = dedupeSkillIds(selection.skills).filter((id) => installed.has(id));
    return skills.length ? { ...selection, skills } : withoutSkills(selection);
  }

  async setActivePlan(reference: string | undefined): Promise<void> {
    await this.conversation.controller.hydrate();
    await this.conversation.plans.setActivePlan(reference);
  }

  async setActivePlanFromUri(uri: vscode.Uri): Promise<void> {
    await this.conversation.controller.hydrate();
    const session = this.activeSession;
    const worktree = session.worktree;
    if (worktree) await this.worktrees.resolve(worktree);
    const globalRoot = this.application.storage.globalStorageUri.fsPath;
    const root = worktree ? worktreeRoot(worktree) : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    let reference: string | undefined;
    const globalRelative = relative(globalRoot, uri.fsPath);
    if (insideRoot(globalRoot, uri.fsPath, { allowRoot: false })) {
      const segments = globalRelative.split(/[\\/]+/).filter(Boolean);
      if (segments[0] === "plans" && segments.length > 1) reference = [".dext-global", ...segments].join("/");
    }
    if (!reference && root) {
      const workspaceRelative = relative(root, uri.fsPath);
      if (insideRoot(root, uri.fsPath, { allowRoot: false })) {
        const normalized = workspaceRelative.replaceAll("\\", "/");
        if (normalized.startsWith(".dext/plans/")) reference = normalized;
      }
    }
    if (!reference || !reference.endsWith(".plan.md")) throw new Error("The active editor is not a Dext plan file.");
    if (session !== this.activeSession || worktree !== session.worktree) return;
    await this.setActivePlan(reference);
  }

  private async choosePlan(): Promise<void> {
    await this.conversation.controller.hydrate();
    const session = this.activeSession;
    const worktree = session.worktree;
    if (worktree) await this.worktrees.resolve(worktree);
    const items: Array<vscode.QuickPickItem & { reference?: string }> = [{ label: "$(add) New plan", description: "Create a new plan document" }];
    const roots: Array<{ uri: vscode.Uri; prefix: string }> = [{ uri: vscode.Uri.joinPath(this.application.storage.globalStorageUri, "plans"), prefix: ".dext-global/plans" }];
    const root = worktree ? vscode.Uri.file(worktreeRoot(worktree)) : vscode.workspace.workspaceFolders?.[0]?.uri;
    if (root) roots.push({ uri: vscode.Uri.joinPath(root, ".dext", "plans"), prefix: ".dext/plans" });
    for (const root of roots) {
      try {
        for (const [name, type] of await vscode.workspace.fs.readDirectory(root.uri)) {
          if (type === vscode.FileType.File && name.endsWith(".plan.md")) items.push({ label: name, description: root.prefix, reference: `${root.prefix}/${name}` });
        }
      } catch { /* A plan directory may not exist yet. */ }
    }
    const picked = await vscode.window.showQuickPick(items, { title: "Select a Dext plan", placeHolder: "Choose a plan to edit or start a new one" });
    if (!picked || session !== this.activeSession || worktree !== session.worktree) return;
    await this.setActivePlan(picked.reference);
  }

  /** Reads the plan the user is editing. The path is validated before the read. */
  private async readPlanText(planPath: string, worktree?: WorktreeExecutionScope): Promise<string> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) throw new Error("Building a plan requires a trusted local workspace.");
    let target: vscode.Uri;
    if (worktree) {
      await this.worktrees.resolve({ ...worktree, locked: true });
      const identity = { ...worktree.identity, root: worktree.scopeRoot ?? worktree.identity.root };
      target = this.application.planUri(planPath, worktree)
        ?? vscode.Uri.file(await gitWorktreeFile(identity, planPathSegments(planPath).join("/")));
      const global = this.application.storage.directory("plans", "global").fsPath;
      if (insideRoot(global, target.fsPath)) {
        if (!await insideRealRoot(global, target.fsPath)) throw new Error("The saved Plan is outside Dext Plan storage.");
      } else {
        await gitWorktreeFile(identity, relative(identity.root, target.fsPath).replaceAll("\\", "/"));
      };
    } else {
      target = this.application.planUri(planPath) ?? vscode.Uri.joinPath(folder.uri, ...planPathSegments(planPath));
    }
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await vscode.workspace.fs.readFile(target));
  }

  private async persistResource(session: DextHistorySession): Promise<void> {
    if (!session.resource) return;
    await this.history.updateResourceContext(session.id, session.resource);
    await this.post({ type: "resourceContext", sessionId: session.id, resource: session.resource, busy: this.resourceOperations.has(session.id) });
    await this.conversation.controller.postConversationState();
  }

  private async resourceAction(sessionId: string, action: (session: DextHistorySession, resource: ResourceSession) => Promise<void>): Promise<void> {
    const session = this.sessionInMap(sessionId);
    if (!session?.resource) throw new Error("This resource conversation is no longer available.");
    if (this.running(sessionId) || this.resourceOperations.has(sessionId)) throw new Error("Wait for the current resource operation to finish.");
    this.resourceOperations.add(sessionId);
    try { await action(session, session.resource); }
    finally {
      this.resourceOperations.delete(sessionId);
      await this.post({ type: "resourceContext", sessionId, resource: session.resource });
    }
  }

  private async chooseResource(session: DextHistorySession, resource: ResourceSession): Promise<void> {
    const available = await this.application.listResources(resource.type);
    const items = [
      { label: "$(add) New resource", description: `Create a new ${RESOURCE_LABELS[resource.type]}`, value: undefined as typeof available[number] | undefined },
      ...available.map((item) => ({ label: item.name, description: `${item.scope === "project" ? "Project" : "Global"} · ${item.path}`, value: item }))
    ];
    const selected = await vscode.window.showQuickPick(items, { title: `Select ${RESOURCE_LABELS[resource.type]}`, placeHolder: "Choose a resource to edit or create a new one" });
    if (!selected) return;
    const next: ResourceSession = { type: resource.type, scope: selected.value?.scope ?? resource.scope };
    if (selected.value) next.target = await this.application.readResource(next.type, next.scope, selected.value.path, selected.value.name);
    session.resource = next;
    await this.persistResource(session);
  }

  private async selectResourceFile(session: DextHistorySession, resource: ResourceSession, uri: vscode.Uri): Promise<void> {
    const stat = await vscode.workspace.fs.stat(uri);
    if ((stat.type & vscode.FileType.Directory) !== 0) throw new Error("Choose a file, not a directory.");
    const root = this.application.resourceRoot(resource.type, resource.scope).fsPath.replace(/[\\/]$/, "");
    const candidate = uri.fsPath.replace(/[\\/]$/, "");
    const path = relative(root, candidate).replaceAll("\\", "/");
    if (!insideRoot(root, candidate, { allowRoot: false })) {
      throw new Error(`Select a file inside the ${RESOURCE_LABELS[resource.type]} directory.`);
    }
    const target = await this.application.readResource(resource.type, resource.scope, path, basename(path));
    session.resource = { type: resource.type, scope: resource.scope, target };
    await this.persistResource(session);
  }

  /** The draft is reviewed in a preview tab that reuses the resource detail page's
   * structure, so the draft is never printed into the conversation. */
  private async previewResource(resource: ResourceSession): Promise<void> {
    const draft = resource.draft ?? resource.target;
    if (!draft) throw new Error("Generate a draft or select a resource first.");
    const [primary = draft.name, ...supporting] = resourceFileLabels(resource, draft);
    const flow = resource.type === "api" ? await this.application.apiFlow(draft.content, draft.name.split(".").at(-1)) : undefined;
    const body = renderResourcePreview({
      kind: resource.type,
      label: primary,
      content: draft.content,
      files: (draft.files ?? []).map((file, index) => ({ label: supporting[index] ?? file.path, content: file.content })),
      ...(flow ? { flow } : {})
    });
    const panel = this.draftPreview ?? this.createDraftPreview();
    panel.title = `Dext Preview: ${draft.name}`;
    panel.webview.html = this.previewHtml(panel.webview, body);
    panel.reveal();
  }

  private createDraftPreview(): vscode.WebviewPanel {
    // shortcut: outside the editor-tab appearance broadcast, an open preview keeps
    // its palette until reopened; move it into EditorTabManager if that matters.
    const panel = vscode.window.createWebviewPanel("dext.resourcePreview", "Dext Preview", vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [this.extensionUri]
    });
    this.draftPreview = panel;
    panel.onDidDispose(() => { if (this.draftPreview === panel) this.draftPreview = undefined; });
    return panel;
  }

  /** The editor-tab shell, so a preview reads like the Resources page it reuses. */
  private previewHtml(webview: vscode.Webview, body: string): string {
    const stamp = this.assetStamp();
    const asset = (...parts: string[]): vscode.Uri =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...parts)).with({ query: `v=${stamp}` });
    return renderEditorTabHtml(body, asset("media", "editorTabs.css").toString(), webview.cspSource, {
      mermaidUri: asset("dist", "webview", "mermaid.js").toString(),
      appearance: {
        theme: this.appearance?.current ?? "auto",
        stylesheetUri: asset("media", "appearance.css").toString(),
        scriptUri: asset("dist", "webview", "appearance.js").toString(),
        colorStyle: appearanceColorStyle()
      },
      // Mermaid's SVG needs inline styles, so the script only loads with a flow.
      ...(body.includes("data-api-flow") ? { scriptUri: asset("dist", "webview", "apiFlow.js").toString() } : {})
    });
  }

  focusEditor(): void {
    this.postWhenReady({ type: "focusEditor" });
  }

  triggerSuggest(): void {
    this.postWhenReady({ type: "triggerSuggest" });
  }

  triggerParameterHints(): void {
    this.postWhenReady({ type: "triggerParameterHints" });
  }

  showChat(): void {
    this.postWhenReady({ type: "focusInput" });
  }

  /** Inserts reference expressions into the composer, keeping the migrated resource pages working. */
  insertReferences(expressions: readonly string[]): void {
    if (!expressions.length) return;
    this.showChat();
    this.postWhenReady({ type: "insertFileReferences", expressions: [...expressions] });
  }

  /** Routes a resource tab action into the existing edit/creation conversation flow.
   * With a target, the new tab opens on that saved document so the first request
   * revises it instead of creating another resource. */
  async editResource(type: ResourceKind, scope: ResourceScope, target?: Pick<ResourceTarget, "path" | "name">): Promise<void> {
    const document = target ? await this.application.readResource(type, scope, target.path, target.name) : undefined;
    await this.startConversation(false, { type, scope, ...(document ? { target: document } : {}) });
  }

  addMcp(): void {
    this.postWhenReady({ type: "mcpAssistant" });
  }

  async newConversation(): Promise<void> {
    await this.conversation.controller.hydrate();
    await this.startConversation();
  }

  // A new conversation opens its own tab, while clearing replaces the
  // conversation shown in the tab that is already active.
  private async startConversation(
    replaceActiveTab = false, resource?: ResourceSession, worktree?: ConversationWorktreeBinding
  ): Promise<DextHistorySession> {
    const session = await this.conversation.controller.start(replaceActiveTab, resource, worktree);
    // Another tab can be opened while preferences/history are being written.
    if (this.activeSession.id !== session.id) return session;
    this.updateRunningContext();
    await this.refresh();
    await this.post({ type: "outputSession", session, hostInitiated: true });
    return session;
  }

  /** The directory is confirmed in the host's native input. */
  async createConversationWorktree(sessionId: string, request: WorktreeCreationRequest): Promise<DextHistorySession> {
    await this.conversation.controller.hydrate();
    const session = this.sessionInMap(sessionId);
    if (!session || this.activeSession.id !== sessionId) throw new Error("The source conversation changed.");
    return this.worktrees.create(session, request);
  }

  /** The host resolves the selected registration before passing its directory here. */
  async selectConversationWorktree(sessionId: string, directory: string): Promise<void> {
    await this.conversation.controller.hydrate();
    await this.conversation.controller.selectWorktree(sessionId, directory);
    if (sessionId === this.activeSession.id) await this.refreshConversationResources();
  }

  async conversationWorktree(sessionId?: string): Promise<ConversationWorktreeBinding> {
    await this.conversation.controller.hydrate();
    const session = sessionId ? this.sessionInMap(sessionId) : this.activeSession;
    if (!session || session.id !== this.activeSession.id) throw new Error("The source conversation changed.");
    return this.worktrees.current(session);
  }

  async workspaceWorktree(): Promise<ConversationWorktreeBinding> {
    const binding = await this.worktrees.resolve();
    if (!binding) throw new Error("No Git worktrees are available in the current trusted local workspace.");
    return binding;
  }

  worktreeOrigin(identity: GitWorktreeIdentity) {
    return this.worktrees.origin(identity);
  }

  async resolveWorktreeConflict(sessionId: string, scene: WorktreeConflictScene) {
    await this.conversation.controller.hydrate();
    const session = this.sessionInMap(sessionId) ?? await this.history.session(sessionId);
    if (!session?.worktree || relative(session.worktree.identity.root, scene.state.identity.root) !== "") {
      throw new Error("The selected conversation is no longer bound to this worktree.");
    }
    await this.openConversation(session);
    return this.conversation.coordinator.resolveWorktreeConflict(session, scene);
  }

  async authorizeWorktreeWrite(identity: GitWorktreeIdentity, options: { checkUnsaved: boolean; paths?: readonly string[] }): Promise<void> {
    await this.validateWorktree({ identity });
    const root = identity.root;
    const primary = vscode.workspace.workspaceFolders?.[0]?.uri;
    const usesWindow = primary?.scheme === "file" && insideRoot(root, primary.fsPath);
    const running = this.conversation.controller.sessionsList().some((session) => {
      const active = this.conversation.coordinator.active(session.id);
      if (!active) return false;
      const bound = active.worktree ?? session.worktree;
      return bound ? relative(root, bound.identity.root) === "" : usesWindow;
    });
    if (running) throw new Error(`A conversation is still running in worktree "${root}".`);
    if (!options.checkUnsaved) return;
    const requested = options.paths?.map((path) => join(root, ...path.split("/")));
    for (const document of vscode.workspace.textDocuments) {
      if (!document.isDirty || document.uri.scheme !== "file") continue;
      const documentPath = document.uri.fsPath;
      if (!insideRoot(root, documentPath) && !await insideRealRoot(root, documentPath)) continue;
      if (requested && !(await Promise.all(requested.map(async (path) => relative(path, documentPath) === ""
        || (await insideRealRoot(path, documentPath) && await insideRealRoot(documentPath, path))))).includes(true)) continue;
      throw new Error(`Save the edited file "${documentPath}" before writing to worktree "${root}".`);
    }
  }

  async authorizeWorktreeRemoval(identity: GitWorktreeIdentity): Promise<void> {
    await this.conversation.controller.hydrate();
    const root = identity.root;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme === "file" && await insideRealRoot(root, folder.uri.fsPath)) {
        throw new Error("The worktree is open in this VS Code workspace.");
      }
    }
    if (this.conversation.controller.openSessions().some((session) => session.worktree && relative(root, session.worktree.identity.root) === "")) {
      throw new Error("Close the conversations using this worktree before removing it.");
    }
    await this.authorizeWorktreeWrite(identity, { checkUnsaved: true });
  }

  private async postComposerWorktree(session: DextHistorySession): Promise<void> {
    if (session.resource) return;
    const binding = session.worktree;
    const status = await this.worktrees.status(session);
    if (session === this.activeSession && binding === session.worktree) {
      await this.post({ type: "composerWorktree", sessionId: session.id, status });
    }
  }

  private async worktreeAction(sessionId: string, action: ComposerWorktreeAction): Promise<void> {
    const session = this.activeSession;
    if (session.id !== sessionId || session.resource) return;
    if (action === "refresh") return this.postComposerWorktree(session);
    if (this.worktreeFormSession) return;
    this.worktreeFormSession = sessionId;
    try {
      if (action === "manage") {
        await vscode.commands.executeCommand("dext.manageWorktrees", sessionId);
        return;
      }
      const binding = await this.conversationWorktree(sessionId);
      if (action === "select") {
        const status = await this.worktrees.status(session);
        if (status.locked) throw new Error("This conversation's worktree is locked. Start a new conversation to change it.");
        const candidates = (await listGitWorktrees(binding.identity.root)).filter((item) => !item.bare && item.prunable === undefined);
        const chosen = await vscode.window.showQuickPick(candidates.map((item) => ({
          label: item.branchRef?.replace(/^refs\/heads\//u, "") ?? "Detached HEAD",
          description: item.root, directory: item.root
        })), { title: "Select Existing Worktree", placeHolder: "Choose a directory from this repository" });
        if (chosen && session === this.activeSession) await this.selectConversationWorktree(sessionId, chosen.directory);
      } else if (action === "create") {
        await this.promptCreateWorktree(sessionId, binding.identity, (request) => this.createConversationWorktree(sessionId, request));
      }
    } finally {
      this.worktreeFormSession = undefined;
      void this.postComposerWorktree(session).catch(() => undefined);
    }
  }

  async createManagedWorktree(identity: GitWorktreeIdentity) {
    await this.validateWorktree({ identity });
    return this.promptCreateWorktree(identity.gitDir, identity, (request) => this.worktrees.createInWorktree(identity, request));
  }

  private async promptCreateWorktree<T>(key: string, identity: GitWorktreeIdentity, create: (request: WorktreeCreationRequest) => Promise<T>): Promise<T | undefined> {
    const draft = this.worktreeDrafts.get(key) ?? {};
    const branch = await vscode.window.showInputBox({ title: "Create Worktree", prompt: "Enter a new local branch name", value: draft.branch ?? "" });
    if (!branch?.trim()) return;
    draft.branch = branch.trim();
    this.worktreeDrafts.set(key, draft);
    const choices = [
      { label: "Current HEAD", startKind: "head" }, { label: "Local Branch", startKind: "branch" }, { label: "Commit", startKind: "commit" }
    ] as const;
    const defaults = [...choices].sort((a, b) => Number(b.startKind === draft.start?.kind) - Number(a.startKind === draft.start?.kind));
    const start = await vscode.window.showQuickPick(defaults, { title: "Starting Point", placeHolder: "Choose the starting point for the new branch" });
    if (!start) return;
    if (start.startKind === "branch") {
      const output = await runWorktreeGit(identity.root, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
      const branches = output.split(/\r?\n/u).filter(Boolean).map((ref) => ref.slice("refs/heads/".length));
      const previous = draft.start?.kind === "branch" && draft.start.ref;
      if (previous && branches.includes(previous)) branches.sort((a, b) => Number(b === previous) - Number(a === previous));
      const ref = await vscode.window.showQuickPick(branches, { title: "Select a Starting Branch" });
      if (!ref) return;
      draft.start = { kind: "branch", ref };
    } else if (start.startKind === "commit") {
      const revision = await vscode.window.showInputBox({ title: "Starting Commit", prompt: "Enter a commit ID", value: draft.start?.kind === "commit" ? draft.start.revision : "" });
      if (!revision?.trim()) return;
      draft.start = { kind: "commit", revision: revision.trim() };
    } else {
      draft.start = { kind: "head" };
    }
    const suggested = join(dirname(identity.root), `${basename(identity.root)}-${draft.branch.replace(/[^a-z0-9._-]/giu, "-")}`);
    const directory = await vscode.window.showInputBox({
      title: "Worktree Directory", prompt: "Enter the absolute path for the new worktree", value: draft.directory ?? suggested,
      validateInput: (value) => isAbsolute(value.trim()) ? undefined : "Enter an absolute local directory path."
    });
    if (!directory?.trim()) return;
    draft.directory = directory.trim();
    const confirm = await vscode.window.showInformationMessage("Create Worktree?", {
      modal: true, detail: `${draft.branch}\n${draft.directory}`
    }, "Create Worktree");
    if (confirm !== "Create Worktree") return;
    const created = await create({ branch: draft.branch, start: draft.start, directory: draft.directory });
    this.worktreeDrafts.delete(key);
    return created;
  }

  // History hands over its own copy of a conversation; an already open one
  // keeps the in-memory instance so that a running turn stays attached to it.
  async openConversation(session: DextHistorySession, initialSelection?: AgentSelection): Promise<void> {
    await this.conversation.controller.open(session, initialSelection);
  }

  async renameConversation(sessionId: string, title: string): Promise<void> {
    await this.conversation.controller.rename(sessionId, title);
  }

  private discoverCliModels(id?: string): void {
    if (id !== "codex" && id !== "claude") return;
    void this.application.discoverCliModels(id).then((changed) => {
      if (changed && !this.disposed) return this.refresh();
    }).catch(() => undefined);
  }

  private discoverHarnessModelsOnce(): Promise<void> {
    const selection = this.conversation.controller.selection(this.activeSession.id)
      ?? this.application.state().agentSelection;
    if (
      this.harnessModelsDiscovered
      || selection.profileId !== "deepseek-harness"
      || !this.application.agentProfiles().some((profile) => profile.id === "deepseek-harness")
    ) return Promise.resolve();
    if (this.harnessModelDiscovery) return this.harnessModelDiscovery;
    this.harnessModelDiscovery = this.application.discoverHarnessModels()
      .then(() => { this.harnessModelsDiscovered = true; })
      .finally(() => { this.harnessModelDiscovery = undefined; });
    return this.harnessModelDiscovery;
  }

  private async refreshHarnessPresets(): Promise<void> {
    await this.application.discoverHarnessPresets();
    await this.refresh();
  }

  private discoverPiModelsOnce(): Promise<void> {
    const selection = this.conversation.controller.selection(this.activeSession.id) ?? this.application.state().agentSelection;
    if (selection.profileId !== "pi" || !this.application.agentProfiles().some((profile) => profile.id === "pi")) return Promise.resolve();
    const key = `${this.application.piDiscoveryKey()}\u0000${selection.model ?? ""}`;
    if (this.piModelsDiscovered.has(key)) return Promise.resolve();
    const previous = this.piModelDiscoveries.get(key); if (previous) return previous;
    const operation = this.application.discoverPiModels(selection.model || undefined).then(() => { this.piModelsDiscovered.add(key); })
      .finally(() => this.piModelDiscoveries.delete(key));
    this.piModelDiscoveries.set(key, operation); return operation;
  }

  async renameTurn(sessionId: string, turnId: string, title: string): Promise<void> {
    await this.conversation.controller.renameTurn(sessionId, turnId, title);
  }

  async pinConversation(sessionId: string, pinned: boolean): Promise<void> {
    await this.conversation.controller.pin(sessionId, pinned);
  }

  async moveConversation(sessionId: string, beforeSessionId: string | null): Promise<void> {
    await this.conversation.controller.move(sessionId, beforeSessionId);
  }

  async closeTab(sessionId: string): Promise<void> {
    await this.conversation.controller.hydrate();
    const wasActive = this.activeSession.id === sessionId;
    await this.conversation.controller.close(sessionId);
    // Closing the visible tab repaints the shared sidebar state for the
    // neighbour; closing a background tab never did.
    if (wasActive) await this.refresh();
  }

  async retryTurn(sessionId: string, turnId: string): Promise<void> {
    await this.conversation.controller.hydrate();
    if (this.running(sessionId)) throw new Error("Stop this Dext turn before retrying a conversation turn.");
    const session = this.sessionInMap(sessionId) ?? await this.history.session(sessionId);
    const turn = session?.turns.find((item) => item.id === turnId);
    if (!session || !turn) throw new Error("Conversation turn not found.");
    if (session.archivedAt) {
      await this.history.setArchived(sessionId, false);
      delete session.archivedAt;
    }
    await vscode.commands.executeCommand("dext.sidebar.focus");
    this.showChat();
    await this.openConversation(session);
    if (turn.resourceSource) {
      await this.run(turn.mode ?? this.application.state().agentSelection.mode ?? "agent", turn.input, undefined, false, turn.resourceSource);
    } else {
      await this.run(turn.mode ?? this.application.state().agentSelection.mode ?? "agent", turn.input);
    }
  }

  async deleteTurn(turnId: string, sessionId = this.activeSession.id): Promise<void> {
    await this.conversation.controller.deleteTurn(turnId, sessionId);
  }

  async forgetConversation(sessionId: string): Promise<void> {
    await this.conversation.controller.forget(sessionId);
  }

  setInput(source: string): void {
    this.postWhenReady({ type: "setInput", source });
  }

  /** A History transcript becomes a read-only attachment, so the composer keeps
   * an @ reference instead of holding the whole conversation text. */
  async referenceConversation(text: string): Promise<void> {
    const attachment = await this.storeTextAttachment("conversation", text);
    this.postWhenReady({ type: "insertFileReferences", expressions: [`@${attachment.relativePath}`] });
  }

  async editTurnInput(sessionId: string, turnId: string): Promise<void> {
    await this.conversation.controller.hydrate();
    const execution = this.conversation.coordinator.active(sessionId);
    const session = this.sessionInMap(sessionId) ?? await this.history.session(sessionId);
    const source = execution?.turnId === turnId
      ? execution.source
      : session?.turns.find((turn) => turn.id === turnId)?.input;
    if (source === undefined) throw new Error("Conversation turn not found.");
    this.setInput(source);
  }

  /** The keyboard and Command Palette route into the same abort the composer's
   * Stop button uses, so there is only one way a turn ends early. */
  stopExecution(): void {
    if (this.conversation.coordinator.abort(this.activeSession.id)) return;
    if (this.mcpAssistantExecution) {
      this.mcpAssistantExecution.controller.abort();
      return;
    }
    throw new Error("No Dext turn is running in this conversation.");
  }

  async addSelectionToChat(target?: SelectionTarget): Promise<void> {
    const attachment = await selectionAttachment(target);
    const reference = attachmentFileReference(attachment);
    // One line the "Dext Input" channel answers "Add to Dext did nothing" with.
    this.logComposer(`selection: ${attachment.reference.uri} → ${reference ? "chip" : "no path"}`);
    if (!reference) {
      // A chip names a file; Dext never stores its own copy of the content.
      void vscode.window.showWarningMessage("This editor has no file on disk Dext can reference. Save it first, or open the file.");
      return;
    }
    this.postWhenReady({ type: "insertFileReferences", expressions: [reference.expression] });
  }

  async copySelectionWithContext(): Promise<string> {
    const editor = vscode.window.activeTextEditor;
    // VS Code's own multi-cursor copy joins every selection, and Dext can only
    // stage one range, so that copy is left entirely to VS Code.
    if (editor && editor.selections.length > 1) {
      await vscode.commands.executeCommand("editor.action.clipboardCopyAction");
      return vscode.env.clipboard.readText();
    }
    const attachment = await selectionAttachment();
    const copiedText = await writeExactClipboardText(vscode.env.clipboard, attachment.text);
    const reference = clipboardFileReference(attachment.reference);
    if (reference) {
      this.attachments.stageClipboard(attachment.text, reference, this.application.storage.attachmentByteLimit());
    } else {
      this.attachments.clearClipboard();
    }
    return copiedText;
  }

  /** Explorer Copy Path. Dext Input paste turns the path text into references,
   * but an Explorer paste reads VS Code's file list instead, so the files stay
   * pasteable while the paths wait here for the Dext paste that consumes them. */
  async copyFilePathWithFiles(): Promise<void> {
    this.attachments.stageFileCopy(await copyFilePathKeepingFiles(), "", this.application.storage.attachmentByteLimit());
  }

  /** Editor Copy Path with nothing selected. VS Code keeps its copy-line
   * behavior; the path waits here for the Dext paste that consumes it. */
  async copyFilePathWithLine(): Promise<void> {
    const { path, clipboardText } = await copyFilePathKeepingLine();
    this.attachments.stageFileCopy(path, clipboardText, this.application.storage.attachmentByteLimit());
  }

  /** Terminal text has no VS Code document URI. Save a bounded snapshot as a
   * Dext-owned log and stage its @attachment token for the next ordinary paste. */
  async copyTerminalSelectionWithContext(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
    const text = await vscode.env.clipboard.readText();
    if (!text) throw new Error("Select terminal output before copying it with context.");
    const attachment = await this.storeTextAttachment("terminal", text);
    this.attachments.stageClipboard(text, {
      payload: attachment.relativePath,
      expression: `@${attachment.relativePath}`
    }, this.application.storage.attachmentByteLimit());
  }

  async addFileToChat(resources?: readonly vscode.Uri[]): Promise<void> {
    const active = vscode.window.activeTextEditor?.document.uri;
    const uris = resources?.length ? resources : active ? [active] : [];
    if (!uris.length) throw new Error("Choose a file or directory before adding it to Dext input.");
    await this.addFileUris(uris);
  }

  dispose(): void {
    this.fileSearch.dispose();
    this.disposed = true;
    for (const resolve of this.inputNotificationActions.values()) resolve(false);
    this.inputNotificationActions.clear();
    void this.flushComposerDrafts();
    this.conversation.dispose();
    for (const session of this.conversation.controller.sessionsList()) {
      if (this.conversation.coordinator.running(session.id)) this.application.endAgentSession(session.id);
    }
    this.mcpAssistantExecution?.controller.abort();
    this.mcpAssistantExecution = undefined;
    this.draftPreview?.dispose();
    this.imageAnnotatorPanel?.dispose();
    this.attachments.dispose();
    this.messageQueue.clear();
  }

  private async receive(raw: unknown): Promise<void> {
    const parsed = webviewRequestSchema.safeParse(raw);
    if (!parsed.success) {
      await this.post({ type: "error", message: "Invalid Webview request." });
      return;
    }
    const request = parsed.data;
    try {
      switch (request.type) {
        case "conversationWorktree":
          await this.worktreeAction(request.sessionId, request.action);
          break;
        case "ready": {
          // A reloaded document starts request ids at one; invalidate the previous document's work.
          this.fileSearch?.dispose();
          this.fileSearch = new FileSearchController(response => this.post(response));
          this.composerNodeTypes = undefined;
          const pendingMessages = this.messageQueue.markReady();
          await this.conversation.controller.hydrate();
          this.updateRunningContext();
          await this.refresh();
          await this.conversation.controller.postConversationState();
          await this.postComposerDrafts();
          await this.post({ type: "outputSession", session: this.activeSession });
          await this.post({ type: "dextAppearance", theme: this.appearance?.current ?? "auto" });
          await this.postDextTypes("ready");
          await this.postActiveExecution(this.activeSession.id);
          await this.flushPendingMessages(pendingMessages);
          break;
        }
        case "composerDraft":
          this.queueComposerDraft(request.sessionId, { source: request.source, attachments: request.attachments });
          break;
        case "composerTypes": {
          await this.postDextTypes("requested");
          break;
        }
        case "setDextAppearance": {
          await this.appearance?.set(request.theme);
          break;
        }
        case "composerTypesApplied": {
          if (this.composerNodeTypes && request.nodeTypesVersion === this.composerNodeTypes.version) {
            this.composerNodeTypes.applied = true;
          }
          this.logComposer(`applied by the input: ${request.builtins} built-in name(s), ${request.modules} API module(s)`);
          break;
        }
        case "executeInput": {
          // A queued message can arrive while another tab is on screen, so it
          // names the conversation it was typed in.
          const target = request.sessionId ? this.sessionInMap(request.sessionId) : this.activeSession;
          if (!target) throw new Error("This conversation is no longer open.");
          await this.run(request.mode, request.source, request.planPath, false, request.resourceSource, target);
          break;
        }
        case "resourceOptions":
          await this.resourceAction(request.sessionId, async (session, resource) => {
            const requestedScope = request.scope;
            if (resource.type !== request.resourceType) {
              session.resource = { type: request.resourceType, scope: requestedScope };
            } else if (resource.scope !== requestedScope) {
              // Changing destination makes an explicit copy; it never moves or overwrites the source.
              const document = resource.draft ?? resource.target;
              session.resource = { type: resource.type, scope: requestedScope,
                ...(document ? { draft: { name: document.name, content: document.content, ...(document.files ? { files: structuredClone(document.files) } : {}) } } : {}) };
            }
            await this.persistResource(session);
          });
          break;
        case "selectDroppedFile": {
          const uri = /^vscode-remote:\/\//i.test(request.path) || /^file:\/\//i.test(request.path)
            ? vscode.Uri.parse(request.path, true)
            : vscode.Uri.file(request.path);
          if (request.target === "plan") {
            await this.setActivePlanFromUri(uri);
          } else {
            if (!request.sessionId) throw new Error("The resource conversation is no longer available.");
            await this.resourceAction(request.sessionId, (session, resource) => this.selectResourceFile(session, resource, uri));
          }
          break;
        }
        case "chooseResource":
          await this.resourceAction(request.sessionId, (session, resource) => this.chooseResource(session, resource));
          break;
        case "previewResource":
          await this.resourceAction(request.sessionId, (_session, resource) => this.previewResource(resource));
          break;
        case "saveResource":
          await this.resourceAction(request.sessionId, async (session, resource) => {
            const target = await this.application.saveResource(resource);
            session.resource = { type: resource.type, scope: resource.scope, target, saved: true };
            await this.persistResource(session);
            await this.application.reload();
            await this.refresh();
          });
          break;
        case "agentInputResponse":
          this.conversation.interactions.respondAgent(request.sessionId, request.turnId, request.requestId, request.answers);
          break;
        case "uiResponse":
          if (!this.conversation.interactions.respondUi(request.sessionId, request.turnId, request.requestId, request.response)) {
            await this.post({ type: "error", message: "Invalid or expired interaction response." });
          }
          break;
        case "stopExecution":
          this.conversation.coordinator.abortTurn(request.turnId);
          if (this.mcpAssistantExecution?.requestId === request.turnId) {
            this.mcpAssistantExecution.controller.abort();
          }
          break;
        case "retryTurn":
          await vscode.commands.executeCommand("dext.history.retryTurn", {
            sessionId: request.sessionId ?? this.activeSession.id, turnId: request.turnId
          });
          break;
        case "forkFromTurn":
          await vscode.commands.executeCommand("dext.history.forkFromTurn", {
            sessionId: request.sessionId ?? this.activeSession.id,
            turnId: request.turnId
          });
          break;
        case "addTurnToDext":
          await vscode.commands.executeCommand("dext.history.addTurnToDext", {
            sessionId: request.sessionId,
            turnId: request.turnId
          });
          break;
        case "renameTurn":
          await vscode.commands.executeCommand("dext.history.renameTurn", {
            sessionId: request.sessionId,
            turnId: request.turnId
          });
          break;
        case "deleteTurn":
          await vscode.commands.executeCommand("dext.history.deleteTurn", {
            sessionId: request.sessionId ?? this.activeSession.id, turnId: request.turnId
          });
          break;
        case "copyTurn":
          await vscode.commands.executeCommand("dext.history.copyTurn", {
            sessionId: request.sessionId, turnId: request.turnId
          });
          break;
        case "openSpillFile": {
          const path = this.history.spillPath(request.sessionId, request.turnId);
          if (!path) await vscode.window.showInformationMessage("This turn has no truncated output.");
          else await vscode.window.showTextDocument(vscode.Uri.file(path));
          break;
        }
        case "openTurnDiff":
          await vscode.commands.executeCommand("dext.history.openTurnDiff", {
            sessionId: request.sessionId, turnId: request.turnId, ...(request.path ? { path: request.path } : {})
          });
          break;
        case "addTurnChangeToInput":
          await vscode.commands.executeCommand("dext.history.addTurnChangeToDext", {
            sessionId: request.sessionId, turnId: request.turnId, path: request.path
          });
          break;
        case "buildPlan":
          await this.conversation.plans.build(request.planPath);
          break;
        case "togglePlanAcceptance":
          await this.conversation.plans.toggleAcceptance(request.planPath, request.itemId, request.checked);
          break;
        case "correctPlan":
          await this.conversation.plans.correct(request.planPath);
          break;
        case "choosePlan":
          await this.choosePlan();
          break;
        case "newConversation":
          await this.newConversation();
          break;
        case "selectConversation": {
          const selected = this.sessionInMap(request.sessionId);
          if (!selected) throw new Error("Conversation not found.");
          this.conversation.controller.activate(selected, request.switchId);
          break;
        }
        case "outputSessionRefMiss": {
          const selected = this.sessionInMap(request.sessionId);
          if (!selected) break;
          this.conversation.controller.markOutputPosted(selected);
          await this.post({ type: "outputSession", session: selected, ...(request.switchId !== undefined ? { switchId: request.switchId } : {}), ...(request.hostInitiated ? { hostInitiated: true as const } : {}) });
          break;
        }
        case "closeConversation":
          await this.conversation.controller.close(request.sessionId);
          break;
        case "moveConversation":
          await this.conversation.controller.move(request.sessionId, request.beforeSessionId);
          break;
        case "pinConversation":
          await this.conversation.controller.pin(request.sessionId, request.pinned);
          break;
        case "harnessPresetAction":
          await this.refreshHarnessPresets();
          break;
        case "conversationSkillLoading": {
          const { sessionId, skillLoading } = request;
          const controller = this.conversation.controller;
          const session = this.sessionInMap(sessionId);
          const previous = controller.selection(sessionId);
          if (!session || session.resource || !previous || this.running(sessionId) || previous.skillLoading === skillLoading) break;
          const selection = { ...previous, skillLoading };
          controller.setSelection(sessionId, selection);
          try {
            await this.preferences.setConversationSelection(sessionId, selection);
          } catch (error) {
            if (controller.selection(sessionId) === selection) {
              controller.setSelection(sessionId, previous);
              if (sessionId === this.activeSession.id) await this.refresh();
            }
            throw error;
          }
          if (sessionId === this.activeSession.id) await this.refresh();
          break;
        }
        case "agentSelection":
          {
          // Reject late menu clicks after execution has already started.
          if (this.running(this.activeSession.id)) {
            await this.refresh();
            break;
          }
          const previousSelection = this.conversation.controller.selection(this.activeSession.id);
          const previousProfileId = previousSelection?.profileId;
          // The Harness preset catalog is the only source of preset choices, so
          // an unset preset reads as the default it will run as. Only a Harness
          // conversation holds a preset: switching another provider's
          // conversation to the Harness starts it on that default, which is not
          // the preset change this guard rejects.
          const previousPreset = previousProfileId === "deepseek-harness" ? harnessPresetOrDefault(previousSelection?.agentPreset) : undefined;
          const requestedPreset = request.selection.profileId === "deepseek-harness"
            ? harnessPresetOrDefault(request.selection.agentPreset)
            : request.selection.agentPreset ?? "";
          if (this.activeSession.turns.length && previousPreset !== undefined && requestedPreset !== previousPreset) {
            throw new Error("Choose an Agent preset in a new conversation. This conversation keeps its original preset.");
          }
          // Skills are per-conversation. An absent field preserves the array
          // the tab already had; a present field replaces it, and ids that are
          // no longer installed are dropped rather than carried into a turn.
          const skillSession = this.activeSession;
          const skillWorktree = skillSession.worktree;
          const catalog = request.selection.skills === undefined ? undefined : await this.conversationSkillCatalog(skillWorktree);
          if (skillSession !== this.activeSession || skillWorktree !== skillSession.worktree) break;
          const installed = skillWorktree && !catalog ? new Set<string>() : this.skillIds(catalog);
          const requestedSkills = request.selection.skills === undefined
            ? previousSelection?.skills
            : dedupeSkillIds(request.selection.skills).filter((id) => installed.has(id));
          // Pi packages the user uninstalled are dropped for the same reason;
          // an absent list keeps the tab's stored default (every package).
          const requestedPlugins = request.selection.piPlugins === undefined
            ? previousSelection?.piPlugins
            : request.selection.piPlugins.filter((id) => this.installedPluginIds().has(id));
          const selection = {
            mode: this.activeSession.resource ? "ask" : request.selection.mode,
            permission: request.selection.permission,
            profileId: request.selection.profileId,
            model: request.selection.model,
            ...(request.selection.agentPreset !== undefined || previousSelection?.agentPreset ? { agentPreset: requestedPreset } : {}),
            reasoningEffort: request.selection.reasoningEffort,
            speed: request.selection.speed,
            serviceTier: request.selection.serviceTier,
            skillLoading: previousSelection?.skillLoading ?? "every-turn",
            ...(!this.activeSession.resource && requestedSkills?.length ? { skills: requestedSkills } : {}),
            ...(!this.activeSession.resource && requestedPlugins ? { piPlugins: requestedPlugins } : {})
          } satisfies AgentSelection;
          const sessionId = this.activeSession.id;
          this.conversation.controller.setSelection(sessionId, selection);
          this.updateRunningContext();
          // Publish the accepted selection before storage or ACP discovery can
          // delay it. Execution must also see it if the user sends immediately.
          const refresh = this.refresh();
          if (selection.profileId === "pi") {
            void this.discoverPiModelsOnce().then(() => { if (!this.disposed) return this.refresh(); }).catch(() => undefined);
          }
          if (selection.profileId === "deepseek-harness" && previousProfileId !== "deepseek-harness") {
            this.harnessModelsDiscovered = false;
            void this.discoverHarnessModelsOnce()
              .then(() => {
                // Refresh current state, never the selection that started this
                // request: the user may have changed models or conversations.
                if (!this.disposed) return this.refresh();
              })
              // Keep the last known models usable if discovery is unavailable.
              .catch(() => undefined);
          }
          await Promise.all([refresh, this.preferences.setConversationSelection(sessionId, selection)]);
          break;
          }
        case "openFileReference":
          await this.openReference(request.reference, request.sessionId, request.turnId);
          break;
        case "openBuiltinApiDefinition":
          // Every built-in API is declared in the generated `dext.d.ts` now, so
          // that is what the API panel opens; tsserver serves F12 from it too.
          await vscode.window.showTextDocument(vscode.Uri.file(this.application.dextTypesPath()), { preview: true });
          break;
        case "openExternalLink":
          await openExternalLink(request.url);
          break;
        case "searchFiles": {
          const session = this.activeSession;
          const worktree = session.worktree;
          const scope = worktree ? await this.worktrees.resolve(worktree).catch(() => null) : undefined;
          if (session === this.activeSession && session.worktree === worktree) await this.fileSearch.search(request, scope);
          break;
        }
        case "resolveDroppedFiles": {
          // A dropped video is copied into the attachments directory: the
          // annotation tab and the agent both need a Dext-owned file, and a copy
          // keeps a large video off the Webview's base64 bridge.
          const copied = await this.copyDroppedVideos(request.paths);
          const references = copied.remaining.length
            ? await clipboardFileReferences(copied.remaining.join("\n"))
            : [];
          const expressions = [...(references?.map((reference) => reference.expression) ?? []), ...copied.expressions];
          await this.post({
            type: "resolveDroppedFilesResult",
            requestId: request.requestId,
            expressions,
            ...(!expressions.length ? { error: "Could not reference the dropped files. Check that they still exist and are accessible." } : {})
          });
          break;
        }
        case "clipboardWrite": {
          try {
            await vscode.env.clipboard.writeText(request.text);
            await this.post({
              type: "clipboardWriteResult",
              requestId: request.requestId,
              success: true
            });
          } catch (error) {
            await this.post({
              type: "clipboardWriteResult",
              requestId: request.requestId,
              success: false
            });
            throw error;
          }
          break;
        }
        case "clipboardRead": {
          let text: string;
          try {
            text = await vscode.env.clipboard.readText();
          } catch (error) {
            await this.post({
              type: "clipboardReadResult",
              requestId: request.requestId,
              success: false,
              text: "",
              contextAttached: false
            });
            throw error;
          }
          // A Copy Path that handed the clipboard back keeps no text of its own
          // for an Explorer copy: VS Code's file list replaced it. The staged
          // paths stand in for that text, and never for a copy the user made
          // afterwards.
          const stagedPaths = this.attachments.stagedFilePath(text);
          const copiedText = text || stagedPaths || "";
          let codeReference: ReturnType<typeof this.attachments.clipboardReference> = undefined;
          let fileReferences: Awaited<ReturnType<typeof clipboardFileReferences>>;
          try {
            if (request.purpose === "code") {
              // A selection copied from a VS Code editor does not always pass
              // through Dext's context-copy command. Recover its file reference —
              // inside or outside the workspace — when the clipboard text still
              // matches a selection Dext saw. A document with no referenceable
              // file drops older staged context, which cannot stand in for this
              // copy.
              const selection = await pastedSelection(text);
              if (selection) {
                const attachment = await selectionAttachment(selection);
                codeReference = clipboardFileReference(attachment.reference);
                // A diff, a local-history snapshot or an unsaved editor has no
                // path to chip; it stays ordinary text rather than a copy Dext
                // would store for it.
                if (!codeReference) this.attachments.clearClipboard();
              } else {
                // File Copy Path carries the original resources, including
                // images. Resolve paths before falling back to staged context.
                fileReferences = await clipboardFileReferences(text);
                if (!fileReferences && stagedPaths) {
                  fileReferences = await clipboardFileReferences(stagedPaths);
                }
                if (!fileReferences) codeReference = this.attachments.clipboardReference(text);
              }
            }
          } catch (error) {
            await this.post({
              type: "clipboardReadResult",
              requestId: request.requestId,
              success: true,
              text: codeReference?.expression ?? copiedText,
              contextAttached: false,
              ...(codeReference ? { codeReference } : {})
            });
            throw error;
          }
          // One line the "Dext Input" channel answers "paste arrived as text"
          // with: the host decided on a reference or it did not.
          this.logComposer(`paste ${request.purpose}: ${codeReference?.payload ?? fileReferences?.[0]?.payload ?? "text only"}`);
          await this.post({
            type: "clipboardReadResult",
            requestId: request.requestId,
            success: true,
            text: request.purpose === "code"
              ? fileReferences?.map((reference) => reference.expression).join(" ") ?? codeReference?.expression ?? copiedText
              : copiedText,
            contextAttached: false,
            ...(codeReference ? { codeReference } : {}),
            ...(fileReferences ? { fileReferences } : {})
          });
          break;
        }
        case "chooseFiles": {
          const uris = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: true,
            canSelectMany: true,
            openLabel: "Add to Dext",
            ...(vscode.workspace.workspaceFolders?.[0]
              ? { defaultUri: vscode.workspace.workspaceFolders[0].uri }
              : {})
          });
          if (uris?.length) await this.addFileUris(uris);
          break;
        }
        case "pasteImage": {
          // A video crosses the bridge as base64, so it gets the bridge's ceiling
          // rather than the storage one.
          const limit = request.mimeType.toLowerCase().startsWith("video/") ? MAX_PASTED_VIDEO_BYTES : undefined;
          const attachment = await this.storeImage(request.data, request.mimeType, limit);
          const view = this.view;
          if (!view) throw new Error("Dext input is not ready.");
          await this.post({
            type: "imageAttachment",
            relativePath: attachment.relativePath,
            webviewUri: view.webview.asWebviewUri(attachment.uri).toString(),
            name: attachment.name,
            ...(request.requestId === undefined ? {} : { requestId: request.requestId })
          });
          break;
        }
        case "deleteImageAttachment":
          if (this.conversation.coordinator.anyRunning()) this.pendingAttachmentDeletes.add(request.relativePath);
          else await this.deleteImage(request.relativePath);
          break;
        case "reload":
          await this.application.reload();
          await this.refresh();
          break;
        case "addMcp":
          // Keep the entire add flow in the conversation webview so the user
          // gets a multiline, chat-like composer instead of an editor-level
          // one-line input box.
          await this.post({ type: "mcpAssistant" });
          break;
        case "generateMcp": {
          // Stream the selected Agent's process into the MCP dialog. A
          // notification progress item is intentionally not used here: it
          // hides the useful context in the bottom-right corner.
          if (this.mcpAssistantExecution) throw new Error("MCP generation is already running.");
          const controller = new AbortController();
          this.mcpAssistantExecution = { requestId: request.requestId, controller };
          this.updateRunningContext();
          await this.post({
            type: "executing",
            sessionId: this.activeSession.id,
            value: true,
            turnId: request.requestId,
            source: "Add MCP with AI"
          });
          try {
            const server = await this.application.generateMcpManifest(request.document, {
              signal: controller.signal,
              onAgentEvent: (event) => this.postWhenReady({ type: "mcpProgress", requestId: request.requestId, event })
            });
            await this.post({ type: "mcpGenerated", requestId: request.requestId, server });
            // Discover tools as soon as the draft arrives so the review step
            // can show an explicit allowlist before the user saves anything.
            try {
              const tools = await this.application.discoverMcpTools(server);
              await this.post({ type: "mcpToolsDiscovered", requestId: request.requestId, tools });
            } catch {
              // A draft remains editable/savable when discovery needs auth or
              // the endpoint is temporarily unavailable.
              await this.post({ type: "mcpToolsDiscovered", requestId: request.requestId, tools: [] });
            }
          } finally {
            if (this.mcpAssistantExecution?.requestId === request.requestId) {
              this.mcpAssistantExecution = undefined;
            }
            this.updateRunningContext();
            await this.post({ type: "executing", sessionId: this.activeSession.id, value: false, turnId: request.requestId });
          }
          break;
        }
        case "prepareMcp": {
          const server: McpServerConfig = request.server.transport === "stdio"
            ? { name: request.server.name, transport: "stdio", command: request.server.command, scope: request.scope ?? "project", ...(request.server.args ? { args: request.server.args } : {}), ...(request.server.auth ? { auth: request.server.auth } : {}), ...(request.server.timeoutMs !== undefined ? { timeoutMs: request.server.timeoutMs } : {}) }
            : { name: request.server.name, transport: "http", url: request.server.url, scope: request.scope ?? "project", ...(request.server.auth ? { auth: request.server.auth } : {}), ...(request.server.timeoutMs !== undefined ? { timeoutMs: request.server.timeoutMs } : {}) };
          const tools = await this.application.discoverMcpTools(server);
          await this.post({ type: "mcpToolsDiscovered", requestId: request.requestId, tools });
          break;
        }
        case "createMcp": {
          // Zod's optional fields are typed as `T | undefined`; normalize them
          // at the host boundary so exactOptionalPropertyTypes remains sound.
          const server: McpServerConfig = request.server.transport === "stdio"
            ? {
              name: request.server.name,
              transport: "stdio",
              command: request.server.command,
              ...(request.server.args ? { args: request.server.args } : {}),
              ...(request.server.auth ? { auth: request.server.auth } : {}),
              ...(request.server.timeoutMs !== undefined ? { timeoutMs: request.server.timeoutMs } : {})
            }
            : {
              name: request.server.name,
              transport: "http",
              url: request.server.url,
              ...(request.server.auth ? { auth: request.server.auth } : {}),
              ...(request.server.timeoutMs !== undefined ? { timeoutMs: request.server.timeoutMs } : {})
            };
          await this.application.createMcpManifest(server, request.scope ?? "project", request.selectedTools);
          await this.refresh();
          await this.post({ type: "mcpCreated", name: server.name });
          break;
        }
      }
    } catch (error) {
      await this.post({
        type: "error",
        ...("sessionId" in request && request.sessionId ? { sessionId: request.sessionId } : {}),
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private async run(mode: "agent" | "ask" | "plan" | "code", source: string, planPath?: string, executePlan = false, resourceSource?: "describe" | "import", session = this.activeSession): Promise<void> {
    await this.conversation.controller.hydrate();
    await this.conversation.coordinator.execute(session, mode, normalizeInputReferenceSource(source), {
      ...(planPath !== undefined ? { planPath } : {}),
      executePlan,
      ...(resourceSource ? { resourceSource } : {})
    });
  }

  // The stop keybinding is only live while a turn is running, which keeps a
  // convenient chord from shadowing anything the rest of the time.
  private updateRunningContext(): void {
    void vscode.commands.executeCommand(
      "setContext",
      "dext.running",
      this.running(this.activeSession.id) || Boolean(this.mcpAssistantExecution)
    );
    void vscode.commands.executeCommand(
      "setContext",
      "dext.planMode",
      (this.conversation.controller.selection(this.activeSession.id)?.mode
        ?? this.application.state().agentSelection.mode
        ?? "agent") === "plan"
    );
  }

  private async flushAttachmentDeletes(): Promise<void> {
    const pending = [...this.pendingAttachmentDeletes];
    this.pendingAttachmentDeletes.clear();
    for (const relativePath of pending) await this.deleteImage(relativePath);
  }

  private composerWorktreeRoot: string | undefined;

  private async refreshConversationResources(): Promise<void> {
    this.composerWorktreeRoot = this.activeSession.worktree && worktreeRoot(this.activeSession.worktree);
    await Promise.all([this.refresh(), this.postDextTypes("conversation")]);
  }

  private async postActiveExecution(sessionId: string, switchId?: number, hostInitiated = false): Promise<void> {
    if (sessionId === this.activeSession.id) void this.postComposerWorktree(this.activeSession).catch(() => undefined);
    const worktree = this.activeSession.worktree;
    if (sessionId === this.activeSession.id && this.composerWorktreeRoot !== (worktree && worktreeRoot(worktree))) {
      void this.refreshConversationResources().catch(() => undefined);
    }
    const execution = this.conversation.coordinator.active(sessionId);
    if (!execution) return;
    // Snapshot before awaiting the executing message. Events arriving after
    // this point are delivered through the normal single-event path and must
    // not be replayed a second time in the restore batch.
    const replayEvents = [...execution.events];
    await this.post({
      type: "executing",
      sessionId,
      value: true,
      turnId: execution.turnId,
      source: execution.source,
      mode: execution.mode,
      startedAt: execution.startedAt,
      ...(execution.planPath ? { planPath: execution.planPath } : {}),
      ...(execution.executePlan ? { executePlan: true } : {}),
      ...(switchId !== undefined ? { switchId } : {}),
      ...(hostInitiated ? { hostInitiated: true as const } : {})
    });
    if (replayEvents.length) {
      // A tab restore can contain dozens of buffered events. Send one IPC
      // message instead of awaiting one Webview post per event.
      await this.post({ type: "agentEvents", sessionId, events: replayEvents, ...(switchId !== undefined ? { switchId } : {}) });
    }
    const focus = this.conversation.interactions.pendingFocus(sessionId, execution.turnId);
    if (focus) this.postWhenReady({ type: "focusAgentInput", ...focus });
  }

  private async notifyInput(): Promise<boolean> {
    const id = randomBytes(12).toString("hex");
    const args = encodeURIComponent(JSON.stringify([id]));
    const action = new Promise<boolean>((resolve) => this.inputNotificationActions.set(id, resolve));
    try {
      // Closing a focused toast can restore the editor before the extension
      // sees the button selection. Clicking a message link leaves it open.
      const message = `Dext: AI needs your response. [View question](command:${DextSidebarProvider.openInputNotificationCommand}?${args})`;
      const dismissed = Promise.resolve(vscode.window.showInformationMessage(message)).then(() => false);
      return await Promise.race([action, dismissed]);
    } finally {
      this.inputNotificationActions.delete(id);
    }
  }

  acceptInputNotification(id: unknown): void {
    if (typeof id === "string") this.inputNotificationActions.get(id)?.(true);
  }

  private async openInputTarget(target: InputNotificationTarget): Promise<void> {
    // Revealing this view rewrites the layout the reader chose: a maximized
    // Secondary Side Bar drops back to its docked width, which reads as leaving
    // full screen. So the toast only switches and focuses the conversation; an
    // off-screen Dext picks the question up when it is shown again.
    if (!this.conversation.interactions.isWaiting(target) || this.disposed
      || this.conversation.coordinator.turnOf(target.sessionId) !== target.turnId) return;
    const session = this.sessionInMap(target.sessionId);
    if (!session) return;
    this.conversation.interactions.requestFocus(target);
    await this.openConversation(session);
  }

  /** A hidden Dext view has no live Webview document, and `postMessage`
   * resolves false for it. Keep that message for the next `ready` instead of
   * losing it: Add to Dext runs before the view is revealed. */
  private async post(message: WebviewResponse): Promise<void> {
    const view = this.view;
    if (!this.messageQueue.isReady || !view) {
      return;
    }
    if (await view.webview.postMessage(message) !== false) {
      return;
    }
    this.messageQueue.markNotReady();
    this.messageQueue.enqueue(message);
  }

  private postWhenReady(message: WebviewResponse): void {
    if (this.messageQueue.enqueue(message)) {
      return;
    }
    if (!this.view) {
      return;
    }
    void this.post(message);
  }

  private async flushPendingMessages(messages: readonly WebviewResponse[]): Promise<void> {
    for (const message of messages) {
      // The document can still be gone; `post` re-queues its own failure, so
      // the rest follows it instead of being dropped one by one.
      if (!this.messageQueue.isReady) {
        this.messageQueue.enqueue(message);
        continue;
      }
      await this.post(message);
    }
  }

  /** Typing coalesces into one write: each Memento update serializes the
   * extension's whole workspace state across renderer IPC. */
  private queueComposerDraft(sessionId: string, draft: ComposerDraft): void {
    this.pendingComposerDrafts.set(sessionId, draft);
    this.composerDraftTimer ??= setTimeout(() => void this.flushComposerDrafts(), 500);
  }

  private async flushComposerDrafts(): Promise<void> {
    if (this.composerDraftTimer) clearTimeout(this.composerDraftTimer);
    this.composerDraftTimer = undefined;
    const writes = [...this.pendingComposerDrafts];
    this.pendingComposerDrafts.clear();
    for (const [sessionId, draft] of writes) await this.preferences.setComposerDraft(sessionId, draft);
  }

  /** Drafts belong to the conversation, not to the document showing it, so a
   * hidden, reloaded or restarted Webview gets them back on its first state.
   * Image chips are re-resolved: a stored Webview URI dies with its document. */
  private async postComposerDrafts(): Promise<void> {
    const view = this.view;
    if (!view) return;
    const drafts = Object.entries(this.preferences.composerDrafts()).map(([sessionId, draft]) => [sessionId, {
      source: draft.source,
      attachments: draft.attachments.flatMap((attachment) => {
        const uri = this.application.storage.uriForReference("attachments", attachment.relativePath);
        // A file pruned since the draft was kept takes its chip with it.
        return uri ? [{ ...attachment, webviewUri: view.webview.asWebviewUri(uri).toString() }] : [];
      })
    }] as const);
    await this.post({ type: "composerDrafts", drafts: Object.fromEntries(drafts) });
  }

  private async addFileUris(uris: readonly vscode.Uri[]): Promise<void> {
    const references = await Promise.all(uris.map(async (uri) => {
      const stat = await vscode.workspace.fs.stat(uri);
      return (stat.type & vscode.FileType.Directory) !== 0
        ? await directoryAttachment(uri)
        : await fileAttachment(uri);
    }));
    const expressions = references.flatMap((reference) => reference ? [reference.expression] : []);
    if (expressions.length < uris.length) {
      const missing = uris
        .filter((_uri, index) => !references[index])
        .map((uri) => uri.fsPath || uri.toString())
        .join(", ");
      void vscode.window.showWarningMessage(`Dext needs a file on disk to reference: ${missing}`);
    }
    if (expressions.length) this.postWhenReady({ type: "insertFileReferences", expressions });
  }

  /** Attachment files saved history still points at, so pruning never breaks an
   * old conversation's image or log. */
  private async referencedAttachments(): Promise<ReadonlySet<string>> {
    // Attachments live as long as any conversation mentions them, so this is the
    // one path that still reads every body.
    return referencedAttachmentNames((await this.history.sessions(true)).map((session) => JSON.stringify(session)).join("\n"));
  }

  /** `limit` is the base64 bridge's own ceiling for a pasted video; the
   * configured attachment limit applies otherwise. */
  private async storeImage(data: string, mimeType: string, limit = this.application.storage.attachmentByteLimit()): Promise<{ relativePath: string; uri: vscode.Uri; name: string }> {
    const extension = imageExtension(mimeType);
    if (!extension) throw new Error("Unsupported attachment format. Paste a PNG, JPEG, GIF, WebP, BMP, MP4, M4V, MOV, or WebM file.");
    const name = `${randomBytes(12).toString("hex")}${extension}`;
    const buffer = Buffer.from(data, "base64");
    if (buffer.byteLength > limit) {
      throw new Error(`Attachments must be ${limit} bytes or smaller.${limit === MAX_PASTED_VIDEO_BYTES ? " Drop the file instead: a dropped file is copied, not encoded." : ""}`);
    }
    const directory = this.application.storage.directory("attachments");
    await vscode.workspace.fs.createDirectory(directory);
    const uri = vscode.Uri.joinPath(directory, name);
    await vscode.workspace.fs.writeFile(uri, buffer);
    await this.application.storage.pruneAttachments(this.application.storage.attachmentLimit(), uri, () => this.referencedAttachments());
    return { relativePath: this.application.storage.reference("attachments", name), uri, name };
  }

  private async storeTextAttachment(namePrefix: "terminal" | "conversation", text: string): Promise<{ relativePath: string; uri: vscode.Uri; name: string }> {
    const buffer = Buffer.from(text, "utf8");
    const limit = this.application.storage.attachmentByteLimit();
    if (buffer.byteLength > limit) {
      throw new Error(`Attachment text must be ${limit} bytes or smaller.`);
    }
    const name = `${namePrefix}-${randomBytes(12).toString("hex")}.${namePrefix === "terminal" ? "log" : "md"}`;
    const directory = this.application.storage.directory("attachments");
    await vscode.workspace.fs.createDirectory(directory);
    const uri = vscode.Uri.joinPath(directory, name);
    await vscode.workspace.fs.writeFile(uri, buffer);
    await this.application.storage.pruneAttachments(this.application.storage.attachmentLimit(), uri, () => this.referencedAttachments());
    return { relativePath: this.application.storage.reference("attachments", name), uri, name };
  }

  /** A dropped video is copied, not referenced: the annotation tab needs a file
   * Dext can reach and the base64 bridge is only for the clipboard. */
  private async copyDroppedVideos(paths: readonly string[]): Promise<{ expressions: string[]; remaining: string[] }> {
    const expressions: string[] = [];
    const remaining: string[] = [];
    for (const path of paths) {
      let uri: vscode.Uri | undefined;
      try {
        uri = vscode.Uri.parse(path, true);
      } catch {
        uri = undefined;
      }
      if (!uri?.scheme || !isVideoAttachment(uri.fsPath ?? "")) {
        remaining.push(path);
        continue;
      }
      const attachment = await this.copyAttachment(uri);
      expressions.push(`@${attachment.relativePath}`);
      const view = this.view;
      if (view) {
        this.postWhenReady({
          type: "imageAttachment",
          relativePath: attachment.relativePath,
          webviewUri: view.webview.asWebviewUri(attachment.uri).toString(),
          name: attachment.name
        });
      }
    }
    return { expressions, remaining };
  }

  /** The host-side twin of `storeImage`: the bytes never cross the Webview, so
   * the file has no size ceiling beyond the workspace's own. */
  private async copyAttachment(source: vscode.Uri): Promise<{ relativePath: string; uri: vscode.Uri; name: string }> {
    const name = `${randomBytes(12).toString("hex")}${extname(source.fsPath).toLowerCase()}`;
    const directory = this.application.storage.directory("attachments");
    await vscode.workspace.fs.createDirectory(directory);
    const uri = vscode.Uri.joinPath(directory, name);
    await vscode.workspace.fs.copy(source, uri, { overwrite: true });
    await this.application.storage.pruneAttachments(this.application.storage.attachmentLimit(), uri, () => this.referencedAttachments());
    return { relativePath: this.application.storage.reference("attachments", name), uri, name };
  }

  /** A Dext image attachment opens in the annotation tab; every other reference
   * keeps the ordinary editor behavior. Clicking the chip posts the same request
   * as clicking an `@` reference, so both land in the same tab. */
  async validateWorktree(scope: WorktreeExecutionScope): Promise<void> {
    await this.worktrees.resolve({ ...scope, locked: true });
  }

  async openReference(reference: string, sessionId?: string, turnId?: string): Promise<void> {
    const session = sessionId ? this.sessionInMap(sessionId) ?? await this.history.session(sessionId) : this.activeSession;
    if (!session) throw new Error("Conversation not found.");
    const active = turnId ? this.conversation.coordinator.active(session.id) : undefined;
    const turn = turnId ? session.turns.find(({ id }) => id === turnId) : undefined;
    if (turnId && !turn && active?.turnId !== turnId) throw new Error("Conversation turn not found.");
    const worktree = turnId ? turn ? turn.worktree : active?.worktree : session.worktree;
    if (worktree) {
      if (await openLocalFileLink(reference)) return;
      await this.worktrees.resolve(worktree);
    }
    const normalized = reference.replaceAll("\\", "/");
    const uri = worktree && !normalized.startsWith(".dext-global/")
      ? undefined : this.application.storage.uriForReference("attachments", normalized);
    if (uri && (IMAGE_MIME_TYPES[extname(uri.fsPath).toLowerCase()] || isVideoAttachment(uri.fsPath))) {
      this.imageAnnotatorTab().open(normalized);
      return;
    }
    await openDextFileReference(reference, this.application.storage, worktree);
  }

  /** Built on first use: it needs this provider's own extension Uri and composer. */
  private imageAnnotatorTab(): ImageAnnotatorPanel {
    return this.imageAnnotatorPanel ??= new ImageAnnotatorPanel({
      extensionUri: this.extensionUri,
      storage: this.application.storage,
      ...(this.application.globalState ? { state: this.application.globalState } : {}),
      onInsert: (text, previous) => this.postWhenReady({ type: "insertAnnotations", text, ...(previous ? { previous } : {}) }),
      // A video frame is stored exactly like a pasted still, so the block the
      // tab inserts can point an agent at the picture it describes.
      storeFrame: (data, mimeType) => this.storeImage(data, mimeType)
    });
  }

  private async deleteImage(relativePath: string): Promise<void> {
    const normalized = relativePath.replaceAll("\\", "/");
    if (!/^(?:\.dext|\.dext-global)\/attachments\/[a-f0-9]{24}\.(?:png|jpg|gif|webp|bmp|mp4|m4v|mov|webm)$/.test(normalized)) return;
    const uri = this.application.storage.uriForReference("attachments", normalized);
    if (!uri) return;
    try {
      await vscode.workspace.fs.delete(uri);
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error;
    }
  }

  /**
   * The cache key for the Webview's own assets: the bundle's modification time.
   *
   * A version number is not enough — reinstalling the same version is exactly the case
   * where the renderer keeps serving the old `main.js` — so the timestamp of the file
   * the editor runs from is what makes a rebuilt bundle a different URL.
   */
  private assetStamp(): string {
    try {
      return String(statSync(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "main.js").fsPath).mtimeMs);
    } catch {
      // Only reachable for a virtual or remote extension host, where `asWebviewUri`
      // already gives each asset a unique URL.
      return "0";
    }
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString("base64");
    // Every asset URL carries the bundle's timestamp, so a rebuilt `dist/` is a *new*
    // URL. Without it a Webview can be served the previous `main.js` from the renderer's
    // cache — the extension changes, the editor does not, and nothing says why.
    const stamp = this.assetStamp();
    const asset = (...parts: string[]): vscode.Uri =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...parts)).with({ query: `v=${stamp}` });
    const script = asset("dist", "webview", "main.js");
    const style = asset("dist", "webview", "main.css");
    const appearanceStyle = asset("media", "appearance.css");
    const appearanceScript = asset("dist", "webview", "appearance.js");
    const codicons = asset("dist", "codicons", "codicon.css");
    const theme = this.appearance?.current ?? "auto";
    const composerMenu = (id: string, label: string, content: string, menuClass = "composer-popover"): string =>
      MenuTrigger(htmlUiAdapter, `${id}-menu`, { id: `${id}-control`, class: "composer-control" }, [{ html: content }]).html
      + "\n" + Menu(htmlUiAdapter, label, { id: `${id}-menu`, class: menuClass }).html;
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}'; worker-src blob:; connect-src ${webview.cspSource};">
  <meta name="dext-script-nonce" content="${nonce}">
  <meta name="dext-mermaid" content="${asset("dist", "webview", "mermaid.js").toString()}">
  <meta name="dext-editor-worker" content="${asset("dist", "webview", "editor.worker.js").toString()}">
  <link rel="stylesheet" href="${codicons.toString()}">
  <link rel="stylesheet" href="${asset("dist", "markdown", "github-markdown.css").toString()}">
  <link rel="stylesheet" href="${style.toString()}">
  <link rel="stylesheet" href="${appearanceStyle.toString()}">
  <style>${appearanceColorStyle()}</style>
  <title>Dext</title>
</head>
<body data-dext-theme="${theme}">
  <div class="dext-topbar">
    ${TabList(htmlUiAdapter, "Dext conversations", { id: "conversation-tabs", class: "conversation-tabs" }, [], "nav").html}
  </div>
  ${Stack(htmlUiAdapter, [{ html: `
    <main id="dext-main">
    <section id="result-section" class="result-section" aria-live="polite">
      <div id="result-body" class="collapsible-body result-body" tabindex="-1"><div id="result"></div></div>
    </section>

    <section id="input-section" class="input-section">
      <div id="input-body" class="input-body">
        ${Toolbar(htmlUiAdapter, "Plan", { id: "plan-toolbar", class: "plan-toolbar", hidden: true }, [{ html: `
          <div class="plan-target-group">
            <button id="plan-target" class="plan-target" type="button" title="Select a plan"><i class="codicon codicon-checklist"></i><span id="plan-target-label">New plan</span></button>
            <button id="plan-choose" class="plan-choose" type="button" title="Select a plan" aria-label="Select a plan"><i class="codicon codicon-chevron-down"></i></button>
          </div>
          ${Badge(htmlUiAdapter, "New plan", { id: "plan-status", class: "plan-status" }).html}
          <button id="plan-build" class="primary plan-build" type="button" title="Build the active plan" aria-label="Build the active plan"><i class="codicon codicon-play" aria-hidden="true"></i><span>Build</span></button>
        ` }]).html}
        ${Toolbar(htmlUiAdapter, "Resource", { id: "resource-toolbar", class: "plan-toolbar resource-toolbar", hidden: true }, [{ html: `
          <div class="plan-target-group">
            <button id="resource-target" class="plan-target" type="button" title="Select a resource"><i class="codicon codicon-file-code"></i><span id="resource-target-label">New resource</span></button>
            <button id="resource-choose" class="plan-choose" type="button" title="Select a resource" aria-label="Select a resource"><i class="codicon codicon-chevron-down"></i></button>
          </div>
          ${Badge(htmlUiAdapter, "", { id: "resource-status", class: "plan-status", "aria-live": "polite" }).html}
          ${Button(htmlUiAdapter, { id: "resource-preview", class: "resource-preview" }, ["Preview"]).html}
          ${Button(htmlUiAdapter, { id: "resource-save", class: "primary resource-save" }, ["Save"]).html}
        ` }]).html}
        ${TabList(htmlUiAdapter, "Skill creation mode", { id: "resource-source-toggle", class: "resource-source-toggle", hidden: true }, [
          Tab(htmlUiAdapter, true, { id: "resource-source-describe", "data-resource-source": "describe" }, ["Describe"]),
          Tab(htmlUiAdapter, false, { id: "resource-source-import", "data-resource-source": "import" }, ["Import"])
        ]).html}
        <section id="input-shell" class="input-panel unified-input">
          <div id="queued-turn" class="queued-turn" role="status" aria-live="polite" hidden>
            <span id="queued-turn-label" class="queued-turn-label"></span>
            <button id="queued-turn-edit" class="icon-button" type="button" title="Edit queued message (sends with the current Agent and model)" aria-label="Edit queued message"><i class="codicon codicon-edit" aria-hidden="true"></i></button>
            <button id="queued-turn-withdraw" class="icon-button" type="button" title="Withdraw queued message" aria-label="Withdraw queued message"><i class="codicon codicon-close" aria-hidden="true"></i></button>
          </div>
          ${Inline(htmlUiAdapter, [], { attributes: {
            id: "attachment-bar", class: "attachment-bar hidden", "aria-label": "Image attachments", "data-gap": false
          } }).html}
          <div id="code-editor" class="code-editor" aria-label="Dext input"></div>
          <button id="attach-files" class="composer-attach icon-button" type="button" title="Attach workspace files, or hold Shift and drag files into the input" aria-label="Attach workspace files"><i class="codicon codicon-attach"></i></button>
        </section>

        ${Alert(htmlUiAdapter, [{ html: `
          <span id="input-error-message" class="input-error-message"></span>
          <button id="dismiss-input-error" class="icon-button input-error-close" type="button" title="Dismiss error" aria-label="Dismiss error"><i class="codicon codicon-close" aria-hidden="true"></i></button>
        ` }], { id: "input-error", class: "input-error", hidden: true }, "div").html}

        ${Toolbar(htmlUiAdapter, "Composer controls", { class: "action-row" }, [{ html: `
          <div id="composer-controls" class="composer-controls">
            <div class="composer-menu">
              ${composerMenu("mode", "Mode", '<i id="mode-control-icon" class="codicon codicon-comment-discussion" aria-hidden="true"></i><span class="composer-control-label">Mode</span><span id="mode-control-value" class="composer-control-value"></span><i class="codicon codicon-chevron-down"></i>')}
            </div>
            <div id="skills-menu-shell" class="composer-menu composer-skills">
              ${composerMenu("skills", "Skills", '<i class="codicon codicon-library" aria-hidden="true"></i><span class="composer-control-label">Skills</span><span id="skills-control-value" class="composer-control-value">No skills</span><i class="codicon codicon-chevron-down" aria-hidden="true"></i>', "composer-popover composer-skills-popover")}
            </div>
            <div class="composer-menu composer-worktree" id="worktree-menu-shell">
              ${composerMenu("worktree", "Worktree", '<i class="codicon codicon-source-control" aria-hidden="true"></i><span id="worktree-control-value" class="composer-control-value">Current Workspace</span><i class="codicon codicon-chevron-down" aria-hidden="true"></i>')}
            </div>
            <div id="permission-menu-shell" class="composer-menu">
              ${composerMenu("permission", "Permission", '<i id="permission-control-icon" class="codicon codicon-shield" aria-hidden="true"></i><span class="composer-control-label">Permission</span><span id="permission-control-value" class="composer-control-value"></span><i class="codicon codicon-chevron-down"></i>')}
            </div>
            <div id="composer-extras" class="composer-extras">
            <div class="composer-menu">
              ${composerMenu("agent", "Agent", '<span class="composer-control-label">Agent</span><span id="agent-control-value" class="composer-control-value"></span><i class="codicon codicon-chevron-down"></i>')}
            </div>
            <div class="composer-menu">
              ${composerMenu("model", "Model", '<span class="composer-control-label">Model</span><span id="model-control-value" class="composer-control-value"></span><i class="codicon codicon-chevron-down"></i>', "composer-popover composer-model-popover")}
              ${Menu(htmlUiAdapter, "Model options", { id: "model-submenu", class: "composer-popover composer-model-popover composer-model-submenu" }).html}
            </div>
            </div>
            <button id="composer-more" class="composer-more icon-button" type="button" title="More options" aria-label="More options" aria-controls="composer-extras" aria-expanded="false"><i class="codicon codicon-ellipsis"></i></button>
          </div>
          <div class="action-actions">
            <button id="composer-collapse" class="icon-button" type="button" title="Collapse input" aria-label="Collapse input" aria-controls="input-shell" aria-expanded="true"><i class="codicon codicon-chevron-down" aria-hidden="true"></i></button>
            <button id="problems" class="problems-status" type="button" disabled>No problems</button>
            <button id="run" class="primary circular-action" type="button" title="Send" aria-label="Send"><i class="codicon codicon-arrow-up" aria-hidden="true"></i><span id="run-label" hidden>Send</span></button>
          </div>
        ` }]).html}
      </div>
    </section>

    </main>
    ${Dialog(htmlUiAdapter, { labelledBy: "mcp-assistant-title" }, [
      Form(htmlUiAdapter, "Add MCP with AI", [{ html: `
        <header class="methods-dialog-header">
          <div id="mcp-assistant-title" class="methods-dialog-title"><i class="codicon codicon-sparkle"></i><span>Add MCP with AI</span></div>
          <button id="mcp-assistant-close" class="icon-button" type="button" title="Cancel" aria-label="Cancel"><i class="codicon codicon-close"></i></button>
        </header>
        <div class="mcp-assistant-body">
          <div class="mcp-assistant-message">Tell Dext what to connect. Paste MCP documentation, a registry URL, or a short description and Dext will draft the server configuration for you.</div>
          ${Textarea(htmlUiAdapter, { id: "mcp-assistant-input", class: "ui-dialog-input mcp-assistant-input", rows: "5",
            "aria-label": "Describe the MCP server", placeholder: "https://example.com/mcp/docs or describe the server" }).html}
          <div id="mcp-assistant-status" class="mcp-assistant-status" aria-live="polite"></div>
          ${Disclosure(htmlUiAdapter, DisclosureTrigger(htmlUiAdapter, [{ html: '<i class="disclosure-chevron codicon codicon-chevron-right" aria-hidden="true"></i><span>Process</span><span id="mcp-assistant-process-meta" class="disclosure-meta"></span>' }]),
            [htmlUiAdapter.element("div", { id: "mcp-assistant-process-body", class: "mcp-assistant-process-body" }, [])],
            { id: "mcp-assistant-process", class: "mcp-assistant-process", hidden: true }).html}
          <div id="mcp-assistant-tools" class="mcp-assistant-tools" hidden></div>
          ${Label(htmlUiAdapter, { class: "mcp-assistant-label", for: "mcp-assistant-preview" }, ["Review configuration"]).html}
          ${Textarea(htmlUiAdapter, { id: "mcp-assistant-preview", class: "ui-dialog-input mcp-assistant-preview", rows: "10", hidden: true }).html}
          ${Label(htmlUiAdapter, { id: "mcp-assistant-scope-label", class: "mcp-assistant-label", for: "mcp-assistant-scope", hidden: true }, ["Save to"]).html}
          ${NativeSelect(htmlUiAdapter, { id: "mcp-assistant-scope", class: "ui-dialog-input", hidden: true }, [
            htmlUiAdapter.element("option", { value: "project" }, ["Project (.dext/mcp)"]),
            htmlUiAdapter.element("option", { value: "global" }, ["Dext global storage"])
          ]).html}
        </div>
        <footer class="ui-dialog-actions">${Button(htmlUiAdapter, { id: "mcp-assistant-generate" }, ["Generate"]).html}${Button(htmlUiAdapter, { id: "mcp-assistant-save", hidden: true }, ["Save MCP"]).html}</footer>
      ` }], { class: "ui-dialog-surface", method: "dialog" })
    ], { id: "mcp-assistant-dialog", class: "ui-dialog mcp-assistant-dialog" }).html}
    ${Dialog(htmlUiAdapter, { labelledBy: "ui-dialog-title" }, [
      Form(htmlUiAdapter, "Confirm", [{ html: `
        <header class="methods-dialog-header">
          <div id="ui-dialog-title" class="methods-dialog-title"></div>
          <button id="ui-dialog-close" class="icon-button" type="button" title="Cancel" aria-label="Cancel"><i class="codicon codicon-close"></i></button>
        </header>
        <div id="ui-dialog-body" class="ui-dialog-body"></div>
        <footer id="ui-dialog-actions" class="ui-dialog-actions"></footer>
      ` }], { id: "ui-dialog-form", class: "ui-dialog-surface", method: "dialog" })
    ], { id: "ui-dialog", class: "ui-dialog" }).html}
  ` }], { attributes: { class: "app-shell", "data-gap": false } }).html}
  <script nonce="${nonce}" src="${appearanceScript.toString()}"></script>
  <script nonce="${nonce}" src="${script.toString()}"></script>
</body>
</html>`;
  }
}
