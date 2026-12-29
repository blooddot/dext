import { agentCapabilities, selectedPreset } from "../features/agents/domain/agentCapabilities.js";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { basename, extname, relative } from "node:path";
import * as vscode from "vscode";
import { insideRoot } from "../platform/node/localPath.js";
import { CleanForkDisplay, handleCompactFork } from "../features/conversations/host/compactFork.js";
import { createConversationServices, type ConversationServices } from "./conversationSetup.js";
import type { DextApplication } from "./application.js";
import {
AttachmentStore,
MAX_PASTED_VIDEO_BYTES,
writeExactClipboardText
} from "../shared/lib/attachmentStore.js";
import type { AgentProfile, AgentSelection } from "../features/agents/contracts/agent.js";
import { DEFAULT_HISTORY_LIMITS, TRANSCRIPT_PAGE_SIZE, type ConversationHistoryStore, type DextHistorySession } from "../features/conversations/contracts/history.js";
import type { ConversationPreferences } from "../features/conversations/contracts/preferences.js";
import { planPathSegments } from "../features/conversations/domain/planFile.js";
import type { InputNotificationTarget } from "../features/conversations/host/inputNotifications.js";
import { InputNotificationPresenter } from "../features/conversations/host/inputNotificationPresenter.js";
import { normalizeInputReferenceSource } from "../features/workspace/domain/fileReference.js";
import { installedPiPlugins } from "../features/agents/host/adapters/pi/piPlugins.js";
import { dedupeSkillIds, withoutConversationResources } from "../features/conversations/domain/agentSelection.js";
import type { McpDiscoveredTool, McpServerConfig } from "../features/mcp/host/mcpRegistry.js";
import { RESOURCE_LABELS, resourceFileLabels, type ResourceKind, type ResourceScope, type ResourceSession, type ResourceTarget } from "../features/resources/contracts/resourceSession.js";
import type { InputExecutionResponse } from "../shared/contracts/types.js";
import { ResourceEditors } from "../features/resources/host/resourceEditors.js";
import { resourceEntryId } from "../features/resources/presentation/resourceDocuments.js";
import { resourcePathSegments, resourceFilePathSegments } from "../features/resources/contracts/resourceSession.js";
import { FileSearchController } from "../features/workspace/host/fileSearchController.js";
import { ReadyMessageQueue } from "../shared/lib/readyMessageQueue.js";
import {
attachmentFileReference,
clipboardFileReference,
directoryAttachment,
fileAttachment,
pastedSelection,
selectionAttachment,
terminalSelection,
type SelectionTarget
} from "../platform/vscode/attachments.js";
import { clipboardFileReferences, copyFilePathKeepingFiles, copyFilePathKeepingLine } from "../platform/vscode/clipboardFiles.js";
import { openDextFileReference, openExternalLink, resolveMarkdownImage } from "../platform/vscode/contextHost.js";
import { appearanceColorStyle } from "../platform/vscode/appearanceColors.js";
import { changedWorkspaceFiles, dirtyBaseline, type DirtyBaseline } from "../platform/vscode/gitChanges.js";
import { TurnSnapshots } from "../platform/vscode/turnSnapshots.js";
import { dextBuiltinNames } from "../features/dextApi/domain/dextTypesStatus.js";
import type { AgentSettings, AgentSettingsOption, WebviewResponse } from "../platform/webviewProtocol.js";
import { isRecord } from "../shared/lib/record.js";
import { webviewRequestSchema } from "../platform/webviewProtocol.js";
import type { DextAppearanceController } from "../platform/vscode/appearance.js";
import type { DextAppearance } from "../shared/contracts/appearance.js";
import { htmlUiAdapter } from "../shared/ui/rendering/htmlUiAdapter.js";
import { Inline, Stack } from "../shared/ui/components/layout/layoutComponents.js";
import { Menu, renderTab, TabList } from "../shared/ui/components/navigation/navigationComponents.js";
import { TraceIcon } from "../shared/ui/components/content/traceComponents.js";
import { Alert, renderFeedback } from "../shared/ui/components/feedback/feedbackComponents.js";
import { renderToolbar, renderUiButton } from "../shared/ui/components/pageControls.js";
import { ui } from "../shared/ui/api/uiComponents.js";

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
  static readonly openInputNotificationCommand = InputNotificationPresenter.openCommand;
  private view: vscode.WebviewView | undefined;
  private readonly messageQueue = new ReadyMessageQueue<WebviewResponse>();
  private readonly inputNotices = new InputNotificationPresenter(
    () => this.view?.visible === true,
    (ids) => {
      // A fresh document receives the current snapshot on ready. Replaying
      // an older snapshot from the message queue could revive a closed notice.
      if (this.messageQueue.isReady && !this.disposed) {
        void this.view?.webview.postMessage({ type: "inputNotifications", ids } satisfies WebviewResponse);
      }
    }
  );
  /** The Output channel that says whether the composer's types were sent. */
  private composerLog: vscode.OutputChannel | undefined;
  private selectingTab: Promise<void> | undefined;
  private composerTypesRequested = false;
  private composerTypesRequest: { view: vscode.WebviewView; pending: Promise<void> } | undefined;
  private composerNodeTypes: {
    version: number; files: Awaited<ReturnType<DextApplication["composerTypes"]>>["nodeTypes"]; applied: boolean;
  } | undefined;
  private composerNodeTypesVersion = 0;
  private readonly attachments = new AttachmentStore();
  private readonly conversation: ConversationServices;
  // MCP manifest generation is an Agent-backed operation too, but it is not a
  // conversation turn and therefore does not belong in the execution
  // coordinator. Keeping its controller separately lets the shared Stop button
  // cancel it.
  private agentSettings?: {
    id: string;
    resolve: (settings: AgentSettings | null | undefined) => void;
  };
  private mcpDiscovery?: { key: string; tools?: McpDiscoveredTool[] };
  private mcpAssistantExecution: { requestId: string; controller: AbortController } | undefined;
  private readonly pendingAttachmentDeletes = new Set<string>();
  private readonly resourceOperations = new Set<string>();
  private readonly resourceEditors = new ResourceEditors();
  private imageAnnotatorPanel: ImageAnnotatorPanel | undefined;
  private fileSearch = new FileSearchController(response => this.post(response));
  private disposed = false;
  private readonly discoveredModels = new Set<string>();
  private readonly modelDiscoveries = new Map<string, Promise<void>>();
  /** Git's dirty files when each running turn started, keyed by turn id. */
  private readonly turnBaselines = new Map<string, Promise<DirtyBaseline>>();
  private readonly forkDisplay = new CleanForkDisplay();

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
    // Every turn keeps a copy of the files it changed, so its diff is the turn's
    // own before/after rather than the last commit.
    const snapshots = new TurnSnapshots(application.storage.globalStorageUri);
    this.conversation = createConversationServices({
      history,
      preferences,
      post: (message) => this.post(message),
      postWhenReady: (message) => this.postWhenReady(message),
      currentSelection: () => this.application.state().agentSelection,
      validateInstalledResources: (selection) => this.validateInstalledResources(selection),
      setAgentSelection: (selection) => this.application.setAgentSelection(selection),
      endAgentSession: (sessionId) => this.application.endAgentSession(sessionId),
      profiles: () => this.application.agentProfiles(),
      outputLanguage: () => this.application.outputLanguage(),
      executeConversation: (mode, source, metadata, context) => this.application.executeConversation(mode, source, metadata, context),
      executeInput: (source, metadata) => this.application.executeInput(source, metadata),
      draftResource: (resource, source, metadata) => this.application.draftResource(resource, source, metadata),
      finishResourceDraft: (id, resource, response, signal) => this.finishResourceDraft(id, resource, response, signal),
      resolveSkillCommand: (id, selectedSkillIds, args, agent) => this.application.skills.resolveCommand(id, selectedSkillIds, args, agent),
      isTrustedLocalWorkspace: () => this.application.isTrustedLocalWorkspace(),
      readPlan: (planPath) => this.readPlanText(planPath),
      knownPlan: (reference) => Boolean(this.application.planUri(reference)),
      activeSessionId: () => this.activeSession.id,
      disposed: () => this.disposed,
      maxEventTextLength: () => vscode.workspace.getConfiguration("dext").get<number>("history.maxOutputLength", DEFAULT_HISTORY_LIMITS.maxOutputLength),
      resourceBusy: (sessionId) => this.resourceOperations.has(sessionId),
      changedFiles: async (since: number, sessionId: string, turnId: string, written: readonly string[]) => {
        const baseline = this.turnBaselines.get(turnId);
        this.turnBaselines.delete(turnId);
        const start = await baseline;
        const files = await changedWorkspaceFiles(since, written, start);
        if (files?.length) await snapshots.save(sessionId, turnId, files, start);
        return files;
      },
      turnStarted: (turnId) => {
        // Unlike the turn's own writes, this read starts before the provider does,
        // so a wake that finishes immediately still finds it. Bounded like the
        // live executions it mirrors: a dropped wake must not grow it forever.
        if (this.turnBaselines.size >= MAX_TURN_BASELINES) this.turnBaselines.delete(this.turnBaselines.keys().next().value!);
        const baseline = dirtyBaseline();
        this.turnBaselines.set(turnId, baseline);
        return baseline.then(() => undefined);
      },
      notifyInput: (signal) => this.inputNotices.notify(signal),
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
      if (!this.view || !this.composerTypesRequested) return;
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
  private postDextTypes(reason: "requested" | "reload"): Promise<void> {
    const view = this.view;
    if (!view || !this.messageQueue.isReady) return Promise.resolve();
    const current = this.composerTypesRequest;
    if (reason !== "reload" && current?.view === view) return current.pending;
    const pending: Promise<void> = this.sendDextTypes(view, reason, () => this.composerTypesRequest?.pending === pending)
      .finally(() => { if (this.composerTypesRequest?.pending === pending) this.composerTypesRequest = undefined; });
    this.composerTypesRequest = { view, pending };
    return pending;
  }

  private async sendDextTypes(
    view: vscode.WebviewView,
    reason: "requested" | "reload", isCurrent: () => boolean
  ): Promise<void> {
    const { nodeTypes = [], ...types } = await this.application.composerTypes();
    if (!isCurrent() || view !== this.view || !this.messageQueue.isReady) return;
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
    this.finishAgentSettings(null);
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
    void this.conversation.controller.hydrate().catch(() => undefined);
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((raw: unknown) => this.receive(raw));
    view.onDidChangeVisibility(() => this.inputNotices.refresh());
    this.inputNotices.refresh();
    this.discoverSessionModels();
    view.onDidDispose(() => {
      if (this.view === view) {
        this.finishAgentSettings(null);
        this.fileSearch.dispose();
        this.view = undefined;
        if (!this.disposed) this.inputNotices.refresh();
        this.composerNodeTypes = undefined;
        this.messageQueue.markNotReady();
      }
    });
  }

  /** Broadcasts the host-level choice into this document. */
  setAppearance(theme: DextAppearance): void {
    this.postWhenReady({ type: "dextAppearance", theme });
  }

  setProcessFilter(textOnly: boolean): void {
    if (this.messageQueue.isReady) this.postWhenReady({ type: "processFilter", textOnly });
  }

  async refresh(): Promise<void> {
    const session = this.activeSession;
    const state = this.application.state();
    const selected = this.conversation.controller.selection(session.id)?.profileId ?? state.agentSelection.profileId;
    const profile = state.agentProfiles?.find((item) => item.id === selected) ?? state.agentProfiles?.[0];
    if (profile) this.discoverCliModels(profile);
    state.agentSelection = this.validateInstalledResources(state.agentSelection);
    await this.post({ type: "state", state });
    await this.conversation.controller.postPlanContext();
  }

  async resourcesChanged(): Promise<void> {
    await this.conversation.controller.reconcileInstalledResources(this.installedSkillIds(), this.installedRuleIds());
    await this.refresh();
  }

  /** Only packed Skills can be selected or restored for a conversation. */
  private installedSkillIds(): Set<string> {
    return new Set(this.application.skills?.list().filter((skill) => skill.packId).map((skill) => skill.id));
  }

  private installedRuleIds(): Set<string> {
    return new Set((this.application.rules ?? []).map((rule) => rule.id));
  }

  private installedPluginIds(): Set<string> {
    return new Set(installedPiPlugins().map((plugin) => plugin.id));
  }

  private validateInstalledResources(selection: AgentSelection): AgentSelection {
    if (!selection.skills && !selection.rules) return selection;
    const installed = this.installedSkillIds();
    const installedRules = this.installedRuleIds();
    const skills = dedupeSkillIds(selection.skills).filter((id) => installed.has(id));
    const rules = [...new Set(selection.rules)].filter((id) => installedRules.has(id));
    return {
      ...withoutConversationResources(selection),
      ...(skills.length ? { skills } : {}),
      ...(rules.length ? { rules } : {})
    };
  }

  async setActivePlan(reference: string | undefined): Promise<void> {
    await this.conversation.controller.hydrate();
    await this.conversation.plans.setActivePlan(reference);
  }

  async setActivePlanFromUri(uri: vscode.Uri): Promise<void> {
    const globalRoot = this.application.storage.globalStorageUri.fsPath;
    const folder = vscode.workspace.workspaceFolders?.[0];
    let reference: string | undefined;
    const globalRelative = relative(globalRoot, uri.fsPath);
    if (insideRoot(globalRoot, uri.fsPath, { allowRoot: false })) {
      const segments = globalRelative.split(/[\\/]+/).filter(Boolean);
      if (segments[0] === "plans" && segments.length > 1) reference = [".dext-global", ...segments].join("/");
    }
    if (!reference && folder) {
      const workspaceRelative = relative(folder.uri.fsPath, uri.fsPath);
      if (insideRoot(folder.uri.fsPath, uri.fsPath, { allowRoot: false })) {
        const normalized = workspaceRelative.replaceAll("\\", "/");
        if (normalized.startsWith(".dext/plans/")) reference = normalized;
      }
    }
    if (!reference || !reference.endsWith(".plan.md")) throw new Error("The active editor is not a Dext plan file.");
    await this.setActivePlan(reference);
  }

  private async choosePlan(): Promise<void> {
    await this.conversation.controller.hydrate();
    const sessionId = this.activeSession.id;
    const items: Array<vscode.QuickPickItem & { reference?: string }> = [{ label: "$(add) New plan", description: "Create a new plan document" }];
    const roots: Array<{ uri: vscode.Uri; prefix: string }> = [{ uri: vscode.Uri.joinPath(this.application.storage.globalStorageUri, "plans"), prefix: ".dext-global/plans" }];
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder) roots.push({ uri: vscode.Uri.joinPath(folder.uri, ".dext", "plans"), prefix: ".dext/plans" });
    for (const root of roots) {
      try {
        for (const [name, type] of await vscode.workspace.fs.readDirectory(root.uri)) {
          if (type === vscode.FileType.File && name.endsWith(".plan.md")) items.push({ label: name, description: root.prefix, reference: `${root.prefix}/${name}` });
        }
      } catch { /* A plan directory may not exist yet. */ }
    }
    const picked = await vscode.window.showQuickPick(items, { title: "Select a Dext plan", placeHolder: "Choose a plan for this conversation or start a new one" });
    if (!picked || this.activeSession.id !== sessionId) return;
    await this.conversation.plans.setActivePlan(picked.reference);
  }

  /** Reads the plan the user is editing. The path is validated before the read. */
  private async readPlanText(planPath: string): Promise<string> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) throw new Error("Building a plan requires a trusted local workspace.");
    const target = this.application.planUri(planPath)
      ?? vscode.Uri.joinPath(folder.uri, ...planPathSegments(planPath));
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await vscode.workspace.fs.readFile(target));
  }

  private async persistResource(session: DextHistorySession): Promise<void> {
    if (!session.resource) return;
    await this.history.updateResourceContext(session.id, session.resource);
    await this.post({ type: "resourceContext", sessionId: session.id, resource: session.resource, busy: this.resourceOperations.has(session.id) });
    await this.conversation.controller.postConversationState();
  }

  private async resourceAction(sessionId: string, action: (session: DextHistorySession, resource: ResourceSession) => Promise<void>): Promise<void> {
    const session = this.sessionInMap(sessionId) ?? await this.conversation.controller.loadOpenSession(sessionId);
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
    if (!selected.value && resource.type === "mcp") {
      this.addMcp(resource.scope);
      return;
    }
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

  private async finishResourceDraft(sessionId: string, resource: ResourceSession, response: InputExecutionResponse, signal: AbortSignal): Promise<ResourceSession> {
    if (resource.target) {
      if (sessionId === this.activeSession.id) await this.resourceEditors.showDraft(resource);
      return resource;
    }
    if (resource.type === "mcp" || resource.origin === "import") return resource;
    const target = await this.application.saveResource(resource, signal);
    const saved = { type: resource.type, scope: resource.scope, target, saved: true, created: true };
    const result = response.executions[0]?.result;
    if (result?.kind === "ask") {
      const labels = resourceFileLabels(saved, target);
      result.text = [`Created ${RESOURCE_LABELS[resource.type]} · ${resource.scope === "project" ? "Project" : "Global"}`,
        ...labels.map(path => `- \`${path}\``)].join("\n");
    }
    await this.afterResourceWrite(sessionId, saved);
    return saved;
  }

  private async afterResourceWrite(sessionId: string, resource: ResourceSession): Promise<void> {
    // A UI failure after commit must never turn a saved file into a retryable creation.
    try {
      await this.application.reload();
      await this.refresh();
      if (resource.target && sessionId === this.activeSession.id) await this.openResourceFile(resource);
    } catch (error) {
      void vscode.window.showWarningMessage(`Resource saved. Could not refresh or open it: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async openResourceFile(resource: ResourceSession, choose = false): Promise<void> {
    const { target, type, scope } = resource;
    if (!target) throw new Error("Select a saved resource first.");
    const root = this.application.resourceRoot(type, scope);
    let file = vscode.Uri.joinPath(root, ...resourcePathSegments(type, target.path));
    if (choose && (target.files?.length || target.apiIndex)) {
      const labels = resourceFileLabels(resource, target);
      const selected = await vscode.window.showQuickPick(labels.map((label, index) => ({ label, index })), { title: "Open resource file" });
      if (!selected) return;
      const companion = selected.index ? target.files?.[selected.index - 1] ?? target.apiIndex : undefined;
      if (companion) file = vscode.Uri.joinPath(root, "..", ...resourceFilePathSegments(companion.path));
    }
    await vscode.window.showTextDocument(file, { preview: false });
  }

  private async undoResource(session: DextHistorySession, resource: ResourceSession): Promise<void> {
    if (!resource.target || !resource.created || resource.draft) throw new Error("No resource creation to undo.");
    const confirm = "Undo creation";
    const files = resourceFileLabels(resource, resource.target);
    const scope = resource.scope === "project" ? "Project" : "Global";
    if (await vscode.window.showWarningMessage(resource.target.apiIndex ? "Undo API creation and restore index.ts?" : `Move ${files.length} created file(s) to the trash?`, {
      modal: true, detail: [scope, ...files].join("\n")
    }, confirm) !== confirm) return;
    await this.application.undoResourceCreation(resource);
    session.resource = { type: resource.type, scope: resource.scope };
    await this.persistResource(session);
    await this.application.reload();
    await this.resourcesChanged();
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

  async openUiGuide(): Promise<void> {
    await this.resourceEditors.showGuide(await this.application.uiGuide());
  }

  insertUiExample(code: string, snippet: string): void {
    this.postWhenReady({ type: "insertUiExample", code, snippet });
  }

  /** Inserts reference expressions into the composer, keeping the migrated resource pages working. */
  insertReferences(expressions: readonly string[]): void {
    if (!expressions.length) return;
    this.showChat();
    this.postWhenReady({ type: "insertFileReferences", expressions: [...expressions] });
  }

  /** Start an Agent turn directly from an editor diagnostic, keeping the
   * diagnostic references in the prompt so the Agent can inspect and edit the
   * exact files and ranges reported by VS Code. */
  async fixProblem(references: readonly string[]): Promise<void> {
    if (!references.length) throw new Error("No diagnostic is available to fix.");
    await this.run("agent", [
      "Fix the following editor diagnostic(s) in the workspace.",
      "Inspect the referenced code, make the smallest correct change, and run a focused check when practical.",
      "",
      ...references.map(reference => `- ${reference}`)
    ].join("\n"));
  }

  /** Use the normal draft, diff, apply and discard path, pinned to this new session. */
  async refactorApi(scope: ResourceScope, target: ResourceTarget, split: boolean, request: string): Promise<void> {
    await vscode.commands.executeCommand("dext.sidebar.focus");
    const session = await this.startConversation(false, { type: "api", scope, target, refactor: target.selection?.modules ? "modules" : split ? "split" : "single" });
    if (!session || this.activeSession.id !== session.id) return;
    this.showChat();
    await this.conversation.coordinator.execute(session, "ask", request);
  }

  /** Routes a resource tab action into the existing edit/creation conversation flow.
   * With a target, the new tab opens on that saved document so the first request
   * revises it instead of creating another resource. */
  async editResource(type: ResourceKind, scope: ResourceScope, target?: Pick<ResourceTarget, "path" | "name">): Promise<void> {
    await vscode.commands.executeCommand("dext.sidebar.focus");
    if (type === "mcp" && !target) {
      this.addMcp(scope);
      return;
    }
    const document = target ? await this.application.readResource(type, scope, target.path, target.name) : undefined;
    await this.startConversation(false, { type, scope, ...(document ? { target: document } : {}) });
    this.showChat();
  }

  /** Only a command started by the host can accept a settings reply. A missing
   * document returns undefined for the native command palette fallback. */
  async editAgentSettings(profiles: AgentSettingsOption[]): Promise<AgentSettings | null | undefined> {
    const view = this.view;
    if (!view || !this.messageQueue.isReady || this.disposed || !profiles.length) return undefined;
    view.show?.(false);
    if (this.agentSettings) return null;
    const id = randomBytes(16).toString("hex");
    const pending = new Promise<AgentSettings | null | undefined>(resolve => { this.agentSettings = { id, resolve }; });
    try {
      const sent = await view.webview.postMessage({ type: "agentSettings", requestId: id, profiles } satisfies WebviewResponse);
      if (!sent) this.finishAgentSettings(undefined, id);
    } catch {
      this.finishAgentSettings(undefined, id);
    }
    return pending;
  }

  private finishAgentSettings(settings: AgentSettings | null | undefined, id?: string): void {
    const pending = this.agentSettings;
    if (!pending || (id && pending.id !== id)) return;
    delete this.agentSettings;
    pending.resolve(settings);
  }

  addMcp(scope: ResourceScope = "project"): void {
    this.postWhenReady({ type: "mcpAssistant", scope });
  }

  async newConversation(): Promise<void> {
    await this.conversation.controller.hydrate();
    await this.startConversation();
  }

  // A new conversation opens its own tab, while clearing replaces the
  // conversation shown in the tab that is already active.
  private async startConversation(replaceActiveTab = false, resource?: ResourceSession): Promise<DextHistorySession | undefined> {
    const session = await this.conversation.controller.start(replaceActiveTab, resource);
    // Another tab can be opened while preferences/history are being written.
    if (this.activeSession.id !== session.id) return;
    this.updateRunningContext();
    await this.refresh();
    await this.post({ type: "outputSession", session, hostInitiated: true });
    return session;
  }

  // History hands over its own copy of a conversation; an already open one
  // keeps the in-memory instance so that a running turn stays attached to it.
  async openConversation(session: DextHistorySession, initialSelection?: AgentSelection): Promise<void> {
    await this.conversation.controller.open(session, initialSelection);
  }

  async renameConversation(sessionId: string, title: string): Promise<void> {
    await this.conversation.controller.rename(sessionId, title);
  }

  private discoverCliModels(profile: AgentProfile): void {
    if (agentCapabilities(profile.provider).discovery !== "cli") return;
    void this.application.discoverCliModels(profile.id).then((changed) => {
      if (changed && !this.disposed) return this.refresh();
    }).catch(() => undefined);
  }

  /** A session probe is costly. Coalesce concurrent requests and refresh
   * only the current selection after discovery, even when tabs have changed. */
  private discoverSessionModels(switched = false): void {
    const selection = this.conversation.controller.selection(this.activeSession.id) ?? this.application.state().agentSelection;
    const profile = this.application.agentProfiles().find(item => item.id === selection.profileId);
    if (!profile) return;
    const policy = agentCapabilities(profile.provider).discovery;
    if (policy === "cli") return;
    const model = policy === "model" ? selection.model || undefined : undefined;
    const key = JSON.stringify([profile.id, this.application.modelDiscoveryKey(profile), model]);
    if (policy === "selection" && switched) this.discoveredModels.delete(key);
    if (this.discoveredModels.has(key) || this.modelDiscoveries.has(key)) return;
    const operation = this.application.discoverSessionModels(profile, model).then(async () => {
      this.discoveredModels.add(key);
      if (!this.disposed) await this.refresh();
    }).catch(() => {
      // Keep cached models available and allow a later selection to retry.
    }).finally(() => this.modelDiscoveries.delete(key));
    this.modelDiscoveries.set(key, operation);
  }

  private async refreshHarnessPresets(): Promise<void> {
    await this.application.discoverAgentPresets();
    await this.refresh();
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

  insertReview(text: string): void {
    this.postWhenReady({ type: "insertReview", text });
  }

  insertOutputSelection(text: string): void {
    this.postWhenReady({ type: "insertOutputSelection", text });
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

  async addTerminalSelectionToChat(): Promise<void> {
    const text = await terminalSelection("add");
    const attachment = await this.storeTextAttachment("terminal", text);
    this.postWhenReady({ type: "insertFileReferences", expressions: [`@${attachment.relativePath}`] });
  }

  async copyTerminalSelectionWithContext(): Promise<void> {
    const text = await terminalSelection("copy");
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
    this.finishAgentSettings(null);
    this.fileSearch.dispose();
    this.disposed = true;
    this.conversation.dispose();
    for (const session of this.conversation.controller.sessionsList()) {
      if (this.conversation.coordinator.running(session.id)) this.application.endAgentSession(session.id);
    }
    this.mcpAssistantExecution?.controller.abort();
    this.mcpAssistantExecution = undefined;
    this.resourceEditors.dispose();
    this.imageAnnotatorPanel?.dispose();
    this.attachments.dispose();
    this.messageQueue.clear();
  }

  private async receive(raw: unknown): Promise<void> {
    const parsed = webviewRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const mcpRequestId = isRecord(raw) && typeof raw.requestId === "string" &&
        (raw.type === "generateMcp" || raw.type === "prepareMcp" || raw.type === "createMcp") ? raw.requestId : undefined;
      await this.post({ type: "error", message: "Invalid Webview request.", ...(mcpRequestId ? { mcpRequestId } : {}) });
      return;
    }
    const request = parsed.data;
    try {
      // Keep actions sent immediately after a cold tab press on the selected conversation.
      while (this.selectingTab) await this.selectingTab;
      switch (request.type) {
        case "inputNotificationAction":
          this.inputNotices.respond(request.id, request.open);
          break;
        case "resolveMarkdownImage": {
          const webview = this.view?.webview;
          if (webview) await webview.postMessage(await resolveMarkdownImage(request.source, this.application.storage, webview, request.video));
          break;
        }
        case "agentSettingsResult":
          this.finishAgentSettings(request.unavailable ? undefined : request.settings ?? null, request.requestId);
          break;
        case "ready": {
          this.finishAgentSettings(null);
          // A reloaded document starts request ids at one; invalidate the previous document's work.
          this.fileSearch?.dispose();
          this.fileSearch = new FileSearchController(response => this.post(response));
          this.composerNodeTypes = undefined;
          this.composerTypesRequested = false;
          const pendingMessages = this.messageQueue.markReady();
          this.setProcessFilter(this.preferences.processTextOnly());
          this.inputNotices.refresh();
          await this.conversation.controller.hydrate();
          this.updateRunningContext();
          await this.refresh();
          await this.conversation.controller.postConversationState();
          await this.postComposerDrafts();
          await this.post({ type: "outputSession", session: this.activeSession });
          await this.post({ type: "dextAppearance", theme: this.appearance?.current ?? "auto" });
          await this.postActiveExecution(this.activeSession.id);
          await this.flushPendingMessages(pendingMessages);
          break;
        }
        case "composerDraft":
          await this.preferences.setComposerDraft(request.sessionId, { source: request.source, attachments: request.attachments });
          break;
        case "composerTypes": {
          this.composerTypesRequested = true;
          await this.postDextTypes("requested");
          break;
        }
        case "setProcessFilter":
          await this.preferences.setProcessTextOnly(request.textOnly);
          break;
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
        case "steer": {
          const { sessionId, turnId } = request;
          try {
            const images: string[] = [];
            const text = this.application.storage.attachmentPrompt(request.source, images);
            await this.conversation.coordinator.steer(sessionId, turnId, text, images);
            await this.post({ type: "steerResult", sessionId, turnId });
          } catch (error) {
            await this.post({ type: "steerResult", sessionId, turnId, error: error instanceof Error ? error.message : String(error) });
          }
          break;
        }
        case "executeInput": {
          // A queued message can arrive while another tab is on screen, so it
          // names the conversation it was typed in.
          try {
            await this.run(request.mode, request.source, request.planPath, false, request.resourceSource, request.sessionId, request.queuedAgent);
          } catch (error) {
            if (!request.sessionId) throw error;
            await this.post({ type: "queueRejected", sessionId: request.sessionId, message: error instanceof Error ? error.message : String(error) });
          }
          break;
        }
        case "resourceOptions":
          await this.resourceAction(request.sessionId, async (session, resource) => {
            const requestedScope = request.scope;
            if (request.resourceType === "mcp" && resource.type !== "mcp") {
              this.addMcp(requestedScope);
              return;
            }
            if (resource.type !== request.resourceType) {
              session.resource = { type: request.resourceType, scope: requestedScope };
            } else if (resource.scope !== requestedScope) {
              // Changing destination makes an explicit copy; it never moves or overwrites the source.
              const document = resource.draft ?? resource.target;
              session.resource = { type: resource.type, scope: requestedScope,
                ...(resource.origin ? { origin: resource.origin } : {}),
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
        case "openResource":
          await this.resourceAction(request.sessionId, (_session, resource) => resource.draft
            ? this.resourceEditors.showDraft(resource) : this.openResourceFile(resource, true));
          break;
        case "resourceFlow":
          await this.resourceAction(request.sessionId, async (_session, { type, scope, target }) => {
            if (type !== "api" || !target) throw new Error("Select a saved API first.");
            await vscode.commands.executeCommand("dext.viewResources", resourceEntryId({ kind: type, scope, path: target.path }), scope);
          });
          break;
        case "discardResource":
          await this.resourceAction(request.sessionId, async (session, resource) => {
            if (!resource.draft) return;
            delete resource.draft;
            if (resource.created) resource.saved = true;
            else delete resource.saved;
            if (!resource.target) delete resource.origin;
            await this.persistResource(session);
          });
          break;
        case "undoResource":
          await this.resourceAction(request.sessionId, (session, resource) => this.undoResource(session, resource));
          break;
        case "saveResource":
          await this.resourceAction(request.sessionId, async (session, resource) => {
            const target = await this.application.saveResource(resource);
            session.resource = { type: resource.type, scope: resource.scope, target, saved: true, ...(resource.refactor ? { refactor: resource.refactor } : {}) };
            await this.persistResource(session);
            await this.afterResourceWrite(session.id, session.resource);
          });
          break;
        case "agentInputResponse":
          this.conversation.interactions.respondAgent(request.sessionId, request.turnId, request.requestId, request.answers);
          break;
        case "uiResponse":
          if (!this.conversation.interactions.respondUi(request.sessionId, request.turnId, request.requestId, request.response, request.revision)) {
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
        case "compactFork":
          await handleCompactFork(this.history, request, result => { void this.post(result); });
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
        case "openSpillFile":
          await vscode.commands.executeCommand("dext.history.openSpill", request);
          break;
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
        case "detachPlan":
          if (request.sessionId === this.activeSession.id && request.planPath === this.activeSession.activePlanPath) {
            await this.conversation.plans.setActivePlan(undefined);
          }
          break;
        case "choosePlan":
          await this.choosePlan();
          break;
        case "newConversation":
          await this.newConversation();
          break;
        case "reopenClosedConversation":
          await this.conversation.controller.reopenLastClosed();
          break;
        case "openHistory":
          await vscode.commands.executeCommand("dext.openHistory");
          break;
        case "renameConversation": {
          const tab = this.conversation.controller.summarize(request.sessionId);
          if (tab && this.conversation.controller.ordered().includes(tab.id)) {
            await vscode.commands.executeCommand("dext.tab.renameConversation", { sessionId: tab.id, dextTabTitle: tab.title });
          }
          break;
        }
        case "findConversation":
          await this.post({
            type: "conversationMatches", sessionId: request.sessionId, query: request.query,
            turnIds: this.conversation.controller.matchingTurns(request.sessionId, request.query)
          });
          break;
        case "selectConversation": {
          const selection = this.conversation.controller.select(request.sessionId, request.switchId);
          this.selectingTab = selection.catch(() => undefined);
          try { await selection; } finally { this.selectingTab = undefined; }
          break;
        }
        case "loadStoredTurn": {
          const session = this.sessionInMap(request.sessionId);
          const record = session?.turns.find(turn => turn.id === request.turnId);
          if (session && record) {
            const turn = await this.forkDisplay.turn(this.history, session, record);
            await this.post({ type: "storedTurn", sessionId: session.id, turn });
          }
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
        case "agentSelection":
          {
          // Reject late menu clicks after execution has already started.
          if (this.running(this.activeSession.id)) {
            await this.refresh();
            break;
          }
          const previousSelection = this.conversation.controller.selection(this.activeSession.id);
          const previousProfileId = previousSelection?.profileId;
          const previousPreset = selectedPreset(previousProfileId, previousSelection?.agentPreset);
          const requestedPreset = selectedPreset(request.selection.profileId, request.selection.agentPreset)
            ?? request.selection.agentPreset ?? "";
          if (this.activeSession.turns.length && previousPreset !== undefined && requestedPreset !== previousPreset) {
            throw new Error("Choose an Agent preset in a new conversation. This conversation keeps its original preset.");
          }
          // Skills and rules are per-conversation. An absent field preserves the array
          // the tab already had; a present field replaces it, and ids that are
          // no longer installed are dropped rather than carried into a turn.
          const { skills, rules } = this.validateInstalledResources({
            ...previousSelection,
            ...(request.selection.skills ? { skills: request.selection.skills } : {}),
            ...(request.selection.rules ? { rules: request.selection.rules } : {})
          });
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
            ...(!this.activeSession.resource && skills?.length ? { skills } : {}),
            ...(!this.activeSession.resource && rules?.length ? { rules } : {}),
            ...(!this.activeSession.resource && requestedPlugins ? { piPlugins: requestedPlugins } : {})
          } satisfies AgentSelection;
          const sessionId = this.activeSession.id;
          this.conversation.controller.setSelection(sessionId, selection);
          this.updateRunningContext();
          // Publish the accepted selection before storage or ACP discovery can
          // delay it. Execution must also see it if the user sends immediately.
          const refresh = this.refresh();
          this.discoverSessionModels(selection.profileId !== previousProfileId);
          await Promise.all([refresh, this.preferences.setConversationSelection(sessionId, selection)]);
          break;
          }
        case "openFileReference":
          await this.openReference(request.reference, request.sessionId, request.turnId);
          break;
        case "openBuiltinApiDefinition":
          // Every built-in API is declared in the generated `dext.d.ts` now, so
          // that is what the API panel opens; tsserver serves F12 from it too.
          await this.application.waitForTypeFiles();
          await vscode.window.showTextDocument(vscode.Uri.file(this.application.dextTypesPath()), { preview: true });
          break;
        case "openExternalLink":
          await openExternalLink(request.url);
          break;
        case "searchFiles": {
          await this.fileSearch.search(request);
          break;
        }
        case "resolveDroppedFiles": {
          // A dropped video is copied into the attachments directory: the
          // annotation tab and the agent both need a Dext-owned file, and a copy
          // keeps a large video off the Webview's base64 bridge.
          const copied = await this.copyDroppedVideos(request.paths, request.referenceOnly);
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
          await this.resourcesChanged();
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
          delete this.mcpDiscovery;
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
          } finally {
            if (this.mcpAssistantExecution?.requestId === request.requestId) {
              this.mcpAssistantExecution = undefined;
            }
            this.updateRunningContext();
            await this.post({ type: "executing", sessionId: this.activeSession.id, value: false, turnId: request.requestId });
          }
          break;
        }
        case "prepareMcp":
        case "createMcp": {
          const scope = request.scope ?? "project";
          const server: McpServerConfig = request.server.transport === "stdio"
            ? { name: request.server.name, transport: "stdio", command: request.server.command, ...(request.server.args ? { args: request.server.args } : {}), ...(request.server.auth ? { auth: request.server.auth } : {}), ...(request.server.timeoutMs !== undefined ? { timeoutMs: request.server.timeoutMs } : {}) }
            : { name: request.server.name, transport: "http", url: request.server.url, ...(request.server.auth ? { auth: request.server.auth } : {}), ...(request.server.timeoutMs !== undefined ? { timeoutMs: request.server.timeoutMs } : {}) };
          const key = JSON.stringify([scope, server]);
          if (request.type === "prepareMcp") {
            const discovery = { key };
            this.mcpDiscovery = discovery;
            let tools: McpDiscoveredTool[] = [];
            let warning: string | undefined;
            try {
              tools = await this.application.discoverMcpTools({ ...server, scope });
            } catch (error) {
              warning = error instanceof Error ? error.message : String(error);
            }
            if (this.mcpDiscovery !== discovery) break;
            this.mcpDiscovery.tools = tools;
            await this.post({ type: "mcpToolsDiscovered", requestId: request.requestId, tools, ...(warning ? { warning } : {}) });
            break;
          }
          if (this.mcpDiscovery?.key !== key || !this.mcpDiscovery.tools) throw new Error("Discover tools for this configuration before saving.");
          const selected = this.mcpDiscovery.tools.filter(tool => request.selectedTools?.includes(tool.name));
          const file = await this.application.createMcpManifest(server, scope, selected);
          delete this.mcpDiscovery;
          await this.post({ type: "mcpCreated", name: server.name, ...(request.requestId ? { requestId: request.requestId } : {}) });
          await this.refresh();
          await vscode.window.showTextDocument(file, { preview: false });
          break;
        }
      }
    } catch (error) {
      if (request.type === "pasteImage" && request.requestId !== undefined) {
        await this.post({ type: "attachmentFailed", requestId: request.requestId, message: error instanceof Error ? error.message : String(error) });
        return;
      }
      await this.post({
        type: "error",
        ...((request.type === "generateMcp" || request.type === "prepareMcp" || request.type === "createMcp") && request.requestId
          ? { mcpRequestId: request.requestId } : {}),
        ...("sessionId" in request && request.sessionId ? { sessionId: request.sessionId } : {}),
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private async run(mode: "agent" | "ask" | "plan" | "code", source: string, planPath?: string, executePlan = false, resourceSource?: "describe" | "import",
    queuedSessionId?: string, queuedAgent?: Pick<AgentSelection, "profileId" | "model" | "reasoningEffort" | "speed" | "serviceTier">): Promise<void> {
    await this.conversation.controller.hydrate();
    const session = queuedSessionId ? this.sessionInMap(queuedSessionId) ?? await this.conversation.controller.loadOpenSession(queuedSessionId) : this.activeSession;
    if (!session) throw new Error("This conversation is no longer open.");
    await this.conversation.coordinator.execute(session, mode, normalizeInputReferenceSource(source), {
      ...(planPath !== undefined ? { planPath } : {}),
      ...(queuedAgent ? { queuedAgent } : {}),
      ...(queuedSessionId ? { queued: true } : {}),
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

  private async postActiveExecution(sessionId: string, switchId?: number, hostInitiated = false): Promise<void> {
    const execution = this.conversation.coordinator.active(sessionId);
    if (!execution) return;
    // Queue the execution and its baseline together, before another frame
    // can send a live delta for that same row.
    this.conversation.events.resetSession(sessionId);
    const replayEvents = [...execution.events];
    const started = this.post({
      ...(execution.displays && { displays: [...execution.displays] }),
      type: "executing",
      sessionId,
      value: true,
      turnId: execution.turnId,
      source: execution.source,
      ...(execution.steer ? { canSteer: true } : {}),
      mode: execution.mode,
      startedAt: execution.startedAt,
      ...(execution.planPath ? { planPath: execution.planPath } : {}),
      ...(execution.executePlan ? { executePlan: true } : {}),
      ...(switchId !== undefined ? { switchId } : {}),
      ...(hostInitiated ? { hostInitiated: true as const } : {})
    });
    const replay = replayEvents.length ? this.post({ type: "agentEvents", sessionId, events: replayEvents,
      ...(switchId !== undefined ? { switchId } : {}) }) : undefined;
    await Promise.all([started, replay]);
    const focus = this.conversation.interactions.pendingFocus(sessionId, execution.turnId);
    if (focus) this.postWhenReady({ type: "focusAgentInput", ...focus });
  }

  acceptInputNotification(id: unknown): void {
    if (typeof id === "string") this.inputNotices.respond(id, true);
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
    let payload = message;
    if (message.type === "outputSession") {
      // History reaches the Webview before the live replay. Identify the newest
      // turn now so the first paint doesn't expand the previous result.
      const liveTurnId = this.conversation.coordinator.turnOf(message.session.id);
      if (liveTurnId) payload = { ...message, liveTurnId };
    }
    if (payload.type === "outputSession" && payload.session.turns.length > TRANSCRIPT_PAGE_SIZE) {
      const { session } = payload;
      const previewCount = session.turns.length - 1;
      const turns = session.turns.map((record, i) => {
        if (i >= previewCount || record.executePlan) return record;
        const { id, input, title, mode, createdAt, timing, spillPath, spillLines } = record;
        return { id, input, createdAt, process: [], output: "", ...(title && { title }), ...(mode && { mode }),
          ...(timing && { timing }), ...(spillPath && { spillPath }), ...(spillLines && { spillLines }) };
      });
      payload = { ...payload, session: { ...session, turns, previewCount } };
    }
    if (await view.webview.postMessage(payload) !== false) return;
    this.messageQueue.markNotReady();
    if (message.type !== "agentEvent" && message.type !== "agentEvents") this.messageQueue.enqueue(message);
  }

  private postWhenReady(message: WebviewResponse): void {
    // On ready, the current execution is replayed from the coordinator.
    if (!this.messageQueue.isReady && message.type === "agentEvent") return;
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
    await this.application.storage.pruneAttachments(this.application.storage.attachmentLimit(), uri, () => this.history.referencedAttachments());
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
    await this.application.storage.pruneAttachments(this.application.storage.attachmentLimit(), uri, () => this.history.referencedAttachments());
    return { relativePath: this.application.storage.reference("attachments", name), uri, name };
  }

  /** A dropped video is copied, not referenced: the annotation tab needs a file
   * Dext can reach and the base64 bridge is only for the clipboard. */
  private async copyDroppedVideos(paths: readonly string[], referenceOnly = false): Promise<{ expressions: string[]; remaining: string[] }> {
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
      if (view && !referenceOnly) {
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
    await this.application.storage.pruneAttachments(this.application.storage.attachmentLimit(), uri, () => this.history.referencedAttachments());
    return { relativePath: this.application.storage.reference("attachments", name), uri, name };
  }

  /** A Dext image attachment opens in the annotation tab; every other reference
   * keeps the ordinary editor behavior. Clicking the chip posts the same request
   * as clicking an `@` reference, so both land in the same tab. */
  async openReference(reference: string, sessionId?: string, turnId?: string): Promise<void> {
    const session = sessionId ? this.sessionInMap(sessionId) ?? await this.history.session(sessionId) : this.activeSession;
    if (!session) throw new Error("Conversation not found.");
    const active = turnId ? this.conversation.coordinator.active(session.id) : undefined;
    const turn = turnId ? session.turns.find(({ id }) => id === turnId) : undefined;
    if (turnId && !turn && active?.turnId !== turnId) throw new Error("Conversation turn not found.");
    const normalized = reference.replaceAll("\\", "/");
    const uri = this.application.storage.uriForReference("attachments", normalized);
    if (uri && (IMAGE_MIME_TYPES[extname(uri.fsPath).toLowerCase()] || isVideoAttachment(uri.fsPath))) {
      this.imageAnnotatorTab().open(normalized);
      return;
    }
    await openDextFileReference(reference, this.application.storage);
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
    const adapter = htmlUiAdapter;
    const composerMenu = (id: string, label: string, icon?: string, value = "", menuClass = "composer-popover"): string =>
      renderUiButton(adapter, ui.Button({ action: id, label, icon }), {
        id: `${id}-control`, class: "composer-control", "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": `${id}-menu`
      }, [
        ...(icon ? [TraceIcon(adapter, icon, { id: `${id}-control-icon` })] : []),
        adapter.element("span", { class: "composer-control-label" }, [label]),
        adapter.element("span", { id: `${id}-control-value`, class: "composer-control-value" }, [value]),
        TraceIcon(adapter, "chevron-down")
      ]).html + Menu(adapter, label, { id: `${id}-menu`, class: menuClass }).html;
    const targetGroup = (kind: "plan" | "resource", icon: string) => {
      const title = `Select a ${kind}`;
      return adapter.element("div", { class: "plan-target-group" }, [
        renderUiButton(adapter, ui.Button({ action: "target", label: `New ${kind}`, description: title }), {
          id: `${kind}-target`, class: "plan-target"
        }, [
          TraceIcon(adapter, icon), adapter.element("span", { id: `${kind}-target-label` }, [`New ${kind}`])
        ]),
        renderUiButton(adapter, ui.Button({ action: "choose", icon: "chevron-down", label: title, iconOnly: true }), { id: `${kind}-choose`, class: "plan-choose" })
      ]);
    };
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src blob:; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}'; worker-src blob:; connect-src ${webview.cspSource};">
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
        ${renderToolbar(adapter, ui.Toolbar({ label: "Plan", children: [
          ui.Badge({ text: "New plan" }),
          ui.Button({ action: "build", label: "Build", description: "Build the active plan", icon: "play", variant: "primary" }),
          ui.Button({ action: "edit", label: "Edit", description: "Switch to Plan to edit this document", icon: "edit", variant: "primary" }),
          ui.Button({ action: "detach", label: "Detach plan from this conversation", icon: "close", iconOnly: true })
        ] }), { id: "plan-toolbar", class: "plan-toolbar", hidden: true }, node => node.type === "Badge"
          ? renderFeedback(adapter, node, { id: "plan-status", class: "plan-status" })
          : node.action === "detach" ? renderUiButton(adapter, node, { id: "plan-detach", class: "plan-choose", hidden: true })
          : renderUiButton(adapter, node, { id: "plan-" + node.action, class: "primary plan-build", "aria-label": node.description, hidden: true },
            [TraceIcon(adapter, node.icon), adapter.element("span", {}, [node.label])]),
        "div", [targetGroup("plan", "checklist")]).html}
        ${renderToolbar(adapter, ui.Toolbar({ label: "Resource", children: [
          ui.Badge({ text: "" }),
          ui.Button({ action: "flow", label: "View execution flow", icon: "type-hierarchy", iconOnly: true }),
          ui.Button({ action: "undo", label: "Undo creation", icon: "discard", iconOnly: true }),
          ui.Button({ action: "discard", label: "Discard changes", icon: "close", iconOnly: true }),
          ui.Button({ action: "save", label: "Save", variant: "primary" })
        ] }), { id: "resource-toolbar", class: "plan-toolbar resource-toolbar", hidden: true }, node =>
          node.type === "Badge"
            ? renderFeedback(adapter, node, { id: "resource-status", class: "plan-status", "aria-live": "polite" })
            : renderUiButton(adapter, node, { id: "resource-" + node.action,
              class: ("variant" in node && node.variant === "primary" ? "primary " : "") + "resource-" + node.action }),
        "div", [targetGroup("resource", "file-code")]).html}
        ${TabList(htmlUiAdapter, "Skill creation mode", { id: "resource-source-toggle", class: "resource-source-toggle", hidden: true },
          ["Describe", "Import"].map((title, index) => {
            const tab = ui.Tab({ title, value: title.toLowerCase(), children: [] });
            return renderTab(htmlUiAdapter, tab, index === 0, { id: "resource-source-" + tab.value, "data-resource-source": tab.value });
          })).html}
        <section id="input-shell" class="input-panel unified-input">
          <div id="queued-turn" class="queued-turn" aria-label="Queued messages" hidden></div>
          ${Inline(htmlUiAdapter, [], { attributes: {
            id: "attachment-bar", class: "attachment-bar hidden", "aria-label": "Image attachments", "data-gap": false
          } }).html}
          <div id="code-editor" class="code-editor" tabindex="0" aria-label="Dext input"></div>
          ${renderUiButton(adapter, ui.Button({ action: "attach", icon: "attach", label: "Attach workspace files", iconOnly: true }), {
            id: "attach-files", class: "composer-attach icon-button",
            title: "Attach workspace files, or hold Shift and drag files into the input"
          }).html}
        </section>

        ${Alert(adapter, [
          adapter.element("span", { id: "input-error-message", class: "input-error-message" }, []),
          renderUiButton(adapter, ui.Button({ action: "dismiss", icon: "close", label: "Dismiss error", iconOnly: true }), { id: "dismiss-input-error", class: "icon-button input-error-close" })
        ], { id: "input-error", class: "input-error", hidden: true }, "div").html}

        ${renderToolbar(adapter, ui.Toolbar({ label: "Composer controls", children: [
          ui.Button({ action: "collapse", icon: "chevron-down", iconOnly: true, label: "Collapse input" }),
          ui.Button({ action: "run", icon: "arrow-up", iconOnly: true, label: "Send", variant: "primary" })
        ] }), { class: "action-row" }, node => renderUiButton(adapter, node, node.action === "collapse"
          ? { id: "composer-collapse", class: "icon-button", "aria-controls": "input-shell", "aria-expanded": "true" }
          : { id: "run", class: "primary circular-action" }), "div", [{ html: `
          <div id="composer-controls" class="composer-controls">
            <div class="composer-menu">
              ${composerMenu("mode", "Mode", "comment-discussion")}
            </div>
            <div id="skills-menu-shell" class="composer-menu composer-skills" hidden>
              ${composerMenu("skills", "Skills", "library", "No skills", "composer-popover composer-skills-popover")}
            </div>
            <div id="rules-menu-shell" class="composer-menu composer-skills" hidden>
              ${composerMenu("rules", "Rules", "law", "No rules", "composer-popover composer-skills-popover")}
            </div>
            <div id="permission-menu-shell" class="composer-menu">
              ${composerMenu("permission", "Permission", "shield")}
            </div>
            ${renderUiButton(adapter, ui.Button({ action: "problems", label: "No problems", disabled: true }), { id: "problems", class: "problems-status" }).html}
            <div id="composer-extras" class="composer-extras">
            <div class="composer-menu">
              ${composerMenu("agent", "Agent")}
            </div>
            <div class="composer-menu">
              ${composerMenu("model", "Model", undefined, "", "composer-popover composer-model-popover")}
              ${Menu(htmlUiAdapter, "Model options", { id: "model-submenu", class: "composer-popover composer-model-popover composer-model-submenu" }).html}
            </div>
            </div>
            ${renderUiButton(adapter, ui.Button({ action: "more", icon: "ellipsis", label: "More options", iconOnly: true }), {
              id: "composer-more", class: "composer-more icon-button", "aria-controls": "composer-extras", "aria-expanded": "false"
            }).html}
          </div>
        ` }], { class: "action-actions" }).html}
      </div>
    </section>

    </main>
  ` }], { attributes: { class: "app-shell", "data-gap": false } }).html}
  <script nonce="${nonce}" src="${appearanceScript.toString()}"></script>
  <script nonce="${nonce}" src="${script.toString()}"></script>
</body>
</html>`;
  }
}
