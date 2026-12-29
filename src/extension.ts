import { agentCapabilities } from "./features/agents/domain/agentCapabilities.js";
import { workspaceFileUri } from "./platform/vscode/contextHost.js";
import * as vscode from "vscode";
import { DextApplication } from "./app/application.js";
import { DextConversationPreferences } from "./features/conversations/host/conversationPreferences.js";
import { defaultConversationSelection } from "./features/conversations/domain/agentSelection.js";
import { createApiReferenceSource } from "./features/dextApi/host/apiReference.js";
import { describeApiSource } from "./features/dextApi/host/apiSource.js";
import { describeApiFlow } from "./features/dextApi/host/apiFlow.js";
import { redactedMcpUrl } from "./features/mcp/host/mcpRegistry.js";
import { skillEntryId, type ResourceEditorDataSource } from "./features/resources/contracts/resourceDocuments.js";
import type { ResourcePage, ResourceScope } from "./features/resources/contracts/resourceSession.js";
import { ResourceBrowserProvider } from "./features/resources/host/resourceBrowserProvider.js";
import { formatApiFiles } from "./features/resources/host/resourceEditors.js";
import { createApiDataSource, createFileResourceDataSource } from "./features/resources/host/resourceEditorProvider.js";
import { managedResourcePath, removeManagedResource } from "./features/resources/host/resourceActions.js";
import { renderResourceError } from "./features/resources/presentation/resourceDocuments.js";
import { DextHistoryPanel } from "./features/conversations/host/historyEditorProvider.js";
import { conversationMarkdown, conversationTitle, historyTranscript, historyTurnMarkdown, historyTurnTitle } from "./features/conversations/presentation/historyRender.js";
import { turnChanges, changedSpan } from "./features/conversations/domain/turnDiff.js";
import { gitHeadUri } from "./platform/vscode/gitChanges.js";
import { showMultiFileDiff, type DiffFile } from "./platform/vscode/multiFileDiff.js";
import { DiffComments } from "./platform/vscode/diffComments.js";
import { TurnSnapshots } from "./platform/vscode/turnSnapshots.js";
import type { DextHistoryRecord, DextHistorySession } from "./features/conversations/contracts/history.js";
import { forkCandidates, needsHistory } from "./features/conversations/domain/conversationFork.js";
import { DEFAULT_HISTORY_LIMITS } from "./features/conversations/contracts/history.js";
import { openFileHistoryStore } from "./features/conversations/host/historyFileState.js";
import { renderEditorTabHtml } from "./platform/editor-tabs/editorTabHtml.js";
import type { VscodeWebviewPanelLike } from "./platform/editor-tabs/editorTabManager.js";
import { EditorTabManager, createVscodeEditorTabHost, wrapVscodeWebviewPanel, type EditorTabPanelHandle } from "./platform/editor-tabs/editorTabManager.js";
import { EditorTabRestorer } from "./platform/editor-tabs/editorTabSerializer.js";
import { restoreEditorTabState } from "./platform/editor-tabs/editorTabState.js";
import { EDITOR_TAB_VIEW_TYPES, parseEditorTabKey } from "./platform/editor-tabs/editorTabTypes.js";
import { DextSidebarProvider } from "./app/sidebarProvider.js";
import { DextAppearanceController } from "./platform/vscode/appearance.js";
import { appearanceColorStyle } from "./platform/vscode/appearanceColors.js";
import { loadEditorTokenTheme } from "./platform/vscode/theme.js";
import { parseDextAppearanceRequest } from "./platform/webviewProtocol.js";
import { DELETE_CONFIRMATION_DETAIL, TURN_DELETE_CONFIRMATION, TURN_RETRY_CONFIRMATION } from "./features/conversations/presentation/turnPresentation.js";
import { fileAttachment, type SelectionTarget } from "./platform/vscode/attachments.js";
import { DextSelectionActions, problemReferences, type ProblemTarget } from "./platform/vscode/selectionActions.js";
let activeApplication: DextApplication | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const application = new DextApplication(context.globalState, context.secrets, context.globalStorageUri);
  application.configurePiRuntime(vscode.Uri.joinPath(context.extensionUri, "media", "pi-extension.mjs").fsPath);
  application.configureVideoFrames(context.extensionUri);
  activeApplication = application;
  context.subscriptions.push({ dispose: () => { void application.dispose(); } });
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder) application.runtime.setWorkspaceRoot(folder.uri.fsPath);
  application.runtime.setWorkspaceTrusted(vscode.workspace.isTrusted && folder?.uri.scheme === "file");
  await application.reload({ backgroundTypeFiles: true });
  // Memento updates serialize the extension's entire state across renderer IPC.
  // Keep history in workspace storage files, and retire old keys only after a
  // backed-up, resumable import has committed to disk.
  const historyDirectory = vscode.Uri.joinPath(
    context.storageUri ?? context.globalStorageUri, "conversation-history"
  ).fsPath;
  const skippedHistory: string[] = [];
  const history = await openFileHistoryStore(
    historyDirectory,
    context.workspaceState,
    () => {
      const configuration = vscode.workspace.getConfiguration("dext");
      return {
        maxTurns: configuration.get<number>("history.maxTurns", DEFAULT_HISTORY_LIMITS.maxTurns),
        maxOutputLength: configuration.get<number>(
          "history.maxOutputLength",
          DEFAULT_HISTORY_LIMITS.maxOutputLength
        )
      };
    },
    (names) => skippedHistory.push(...names)
  );
  // A skipped conversation is absent from History, so say why instead of letting
  // the user conclude they lost it; the files stay where they are.
  if (skippedHistory.length) {
    const listed = skippedHistory.slice(0, 3).join(", ");
    void vscode.window.showWarningMessage(
      `Dext ignored ${skippedHistory.length} unreadable conversation history file(s): ${listed}${skippedHistory.length > 3 ? ", …" : ""}. They are unchanged in ${historyDirectory}.`
    );
  }
  const preferences = new DextConversationPreferences(context.workspaceState, textOnly => {
    sidebar.setProcessFilter(textOnly);
    historyPanel.setProcessFilter(textOnly);
  });
  // Appearance belongs to Dext, not to one Webview: the sidebar, History and every
  // editor tab are separate documents, so the choice is persisted host-side and
  // broadcast instead of being stored in a single document's localStorage.
  const appearance = new DextAppearanceController(context.globalState);
  // History trims whole conversations inside its own persist(), where no
  // preferences object exists; clear what trimming left behind at startup.
  await preferences.pruneConversations(history.summaries(true).map((summary) => summary.id));
  const historyPanel = new DextHistoryPanel(context.extensionUri, history, preferences, application.storage, appearance,
    (reference, sessionId, turnId) => sidebar.openReference(reference, sessionId, turnId));
  // Same root the sidebar writes to; the class only holds the path.
  const snapshots = new TurnSnapshots(application.storage.globalStorageUri);
  const sidebar = new DextSidebarProvider(context.extensionUri, application, history, preferences, appearance);
  const diffComments = new DiffComments();
  context.subscriptions.push(diffComments);
  // Unified editor tabs: Resources and History all go through one manager so
  // a stable key can never open twice, whichever recovery path runs first.
  const editors: {
    resources?: ResourceBrowserProvider;
  } = {};
  const renderEditorHtml = (panel: VscodeWebviewPanelLike, body: string): string => {
    const webview = (panel as vscode.WebviewPanel).webview;
    return renderEditorTabHtml(body,
      webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "media", "editorTabs.css")).toString(),
      webview.cspSource,
      {
        codiconStylesheetUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist", "codicons", "codicon.css")).toString(),
        // Both the conversation page and the API page lazy-load this one bundle;
        // it is listed for every editor tab so an API page can render its flow
        // without each tab paying for Mermaid up front.
        galleryUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist", "webview", "uiGallery.js")).toString(),
        editorTokenTheme: loadEditorTokenTheme(),
        mermaidUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist", "webview", "mermaid.js")).toString(),
        appearance: {
          theme: appearance.current,
          stylesheetUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "media", "appearance.css")).toString(),
          scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist", "webview", "appearance.js")).toString(),
          colorStyle: appearanceColorStyle()
        },
        scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist", "webview", "apiFlow.js")).toString()
      });
  };
  const editorTabs = new EditorTabManager(
    createVscodeEditorTabHost(vscode.window, { localResourceRoots: [context.extensionUri], renderHtml: renderEditorHtml }),
    (key, message) => {
      // The appearance menu is host-level; intercept it before the feature
      // provider, which only understands its own page protocol.
      const requestedTheme = parseDextAppearanceRequest(message);
      if (requestedTheme) {
        void reportCommandError(() => appearance.set(requestedTheme));
        return;
      }
      const kind = parseEditorTabKey(key)?.kind;
      const provider = kind === "globalResources" ? editors.resources : undefined;
      void reportCommandError(() => provider?.handleMessage(key, message) ?? Promise.resolve());
    }
  );
  const editorTabRestorer = new EditorTabRestorer(editorTabs);
  // Every document follows the persisted choice, including a sidebar that was
  // reloaded while another surface made the change.
  context.subscriptions.push(appearance.onDidChange(theme => {
    sidebar.setAppearance(theme);
    historyPanel.setAppearance(theme);
    editorTabs.postAll({ type: "dextAppearance", theme });
  }));
  context.subscriptions.push({ dispose: () => editorTabs.dispose() });
  const textDecoderForResources = new TextDecoder();
  // The Node and JavaScript reference the APIs page lists: generated at build time
  // from `@types/node` and TypeScript's own lib files, so it documents the same
  // declarations the editor and the kernel resolve. Only the brotli copy ships;
  // the host inflates it on the first API page render.
  const apiReference = createApiReferenceSource(vscode.Uri.joinPath(context.extensionUri, "dist", "api-reference.json.br").fsPath);
  // One analyser feeds both the detail page and the creation rules, so they cannot
  // disagree about whether a function breaks the wrapper rule.
  const structureAssets = vscode.Uri.joinPath(context.extensionUri, "dist", "structure-index").fsPath;
  const apiFlowFor = (content: string, entryName?: string) => describeApiFlow(content, structureAssets, entryName);
  application.setApiFlowAnalyzer(apiFlowFor, structureAssets);
  const resourceRoots = () => ({
    global: application.storage.globalStorageUri.fsPath,
    ...(vscode.workspace.isTrusted && folder?.uri.scheme === "file" ? { project: vscode.Uri.joinPath(folder.uri, ".dext").fsPath } : {})
  });
  const resourceDataSource = createFileResourceDataSource({
    roots: resourceRoots,
    describeApi: content => describeApiSource(content, structureAssets),
    describeApiFlow: apiFlowFor,
    syntaxAssets: structureAssets,
    listFiles: (kind) => application.listResources(kind),
    readFile: async (entry) => {
      const path = entry.source.path;
      if (!path) return undefined;
      try {
        return textDecoderForResources.decode(await vscode.workspace.fs.readFile(vscode.Uri.file(path)));
      } catch {
        // A resource removed since discovery has no readable detail.
        return undefined;
      }
    }
  });
  const apiDataSource = createApiDataSource({
    methods: () => application.registry.list(),
    reference: apiReference
  });
  const resourceCommandFor = (scope: ResourceScope, dataSource: ResourceEditorDataSource) =>
    async (command: string, payload: { id?: string; line?: number; kind?: string; pack?: string; path?: string; scope?: ResourcePage }): Promise<void | boolean> => {
      if (command.endsWith(".installSkillPack") || command.endsWith(".updateSkillPack")) {
        if (!payload.pack) throw new Error("Select a Skill pack first.");
        const script = command.endsWith(".installSkillPack") ? "install.mjs" : "update.mjs";
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: `Running ${script} for '${payload.pack}'…`
        }, async () => await application.runSkillPackScript(payload.pack!, script, scope, async (line) =>
          await vscode.window.showWarningMessage(`Run ${script} for '${payload.pack}'?`, {
            modal: true,
            detail: line
          }, "Run") === "Run"));
        await application.reload();
        return true;
      }
      if (command.endsWith(".upgradeSkillPack")) {
        if (!payload.pack) throw new Error("Select a Skill pack to update.");
        const result = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: `Checking Skill pack '${payload.pack}' for updates…`
        }, async () => await application.upgradeSkillPack(payload.pack!, scope, {
          confirm: async (plan) => await vscode.window.showWarningMessage(`Update ${plan.label}?`, {
            modal: true,
            detail: plan.detail
          }, "Update") === "Update",
          dirtyPaths: () => vscode.workspace.textDocuments.filter((document) => document.isDirty && document.uri.scheme === "file").map((document) => document.uri.fsPath),
          trash: async (target) => {
            try { await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: true }); }
            catch (error) { if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error; }
          }
        }));
        if (result.cancelled) return false;
        const pinChange = result.commitFrom && result.commitTo && result.commitFrom !== result.commitTo
          ? ` (commit ${result.commitFrom} → ${result.commitTo})`
          : "";
        if (result.updated) {
          await application.reload();
          await sidebar.resourcesChanged();
          void vscode.window.showInformationMessage(result.from === result.to
            ? `Updated Skill pack '${result.name}' at ${result.to}${pinChange}.`
            : `Updated Skill pack '${result.name}' from ${result.from} to ${result.to}.`);
        } else if (result.refreshed) {
          // The version label and commit pin changed even though no Skill file did.
          await sidebar.resourcesChanged();
          void vscode.window.showInformationMessage(`Skill pack '${result.name}' content is unchanged; release metadata now records ${result.commitTo ? `commit ${result.commitTo}` : "the source pin"} (${result.to}).`);
        } else {
          void vscode.window.showInformationMessage(`Skill pack '${result.name}' is already up to date (${result.to}).`);
        }
        return result.updated || Boolean(result.refreshed);
      }
      if (command.endsWith(".toggleSkillPackVisibility")) {
        if (!payload.pack) throw new Error("Select a Skill pack to toggle.");
        await application.toggleSkillPackVisibility(payload.pack, payload.scope === "project" ? "project" : "global");
        await sidebar.refresh();
        return true;
      }
      if (command.endsWith(".toggleSkillVisibility")) {
        const document = payload.id ? await dataSource.definition(payload.id) : undefined;
        const skillId = document ? skillEntryId(document.entry) : undefined;
        if (!document || !skillId) throw new Error("This resource is not a Skill's SKILL.md file.");
        await application.toggleHiddenSkill(skillId);
        await sidebar.refresh();
        return true;
      }
      if (/\.(refactorApi|refactorNamespace|refactorDirectory|apiReferences|formatApi|formatNamespace|openApiLine)$/.test(command)) {
        const api = payload.id ? await dataSource.definition(payload.id) : undefined;
        const root = resourceRoots()[scope];
        if (!api || !root || api.entry.kind !== "api" || api.entry.scope !== scope) throw new Error("Select a managed API.");
        const uri = vscode.Uri.file(managedResourcePath(api.entry, root));
        if (!command.endsWith(".openApiLine")) {
          const { path, name } = api.entry;
          const graph = await application.readApiGraph(scope);
          const group = graph.namespace(path);
          const namespace = command.endsWith("Namespace");
          const directory = command.endsWith(".refactorDirectory") ? payload.path : undefined;
          if (command.endsWith(".refactorDirectory") && !directory) throw new Error("Select a module directory.");
          const title = directory ?? (namespace ? group : name);
          if (command.endsWith(".apiReferences")) {
            const direct = new Set(graph.callers(path));
            const callers = graph.affected([path]).filter(file => file !== path);
            if (!callers.length) {
              void vscode.window.showInformationMessage(`No static references to ${path} in this API scope.`);
              return;
            }
            const caller = await vscode.window.showQuickPick(callers.map(file => ({
              label: file, description: [direct.has(file) ? "Direct" : "Indirect", graph.entries.has(file) ? "public API" : ""].join(" ")
            })), { title: `References to ${path}` });
            if (caller) await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), "api", caller.label));
            return;
          }
          const format = command.endsWith(".formatApi") || command.endsWith(".formatNamespace");
          const range = directory ? { directory } : namespace ? "namespace" : format || !graph.entries.has(path) ? "single" :
            (await vscode.window.showQuickPick([
              { label: "Current entry", range: "single" as const },
              { label: "Entry and dependencies", range: "dependencies" as const }
            ], { title: `Refactor ${name}` }))?.range;
          if (!range) return;
          const { shared, writable } = graph.selection(path, range);
          let includeShared = false;
          if (shared.length) {
            const affected = graph.affected(shared).filter(file => graph.entries.has(file));
            const choice = await vscode.window.showQuickPick([
              ...(writable.length ? [{ label: "Keep shared modules read-only", include: false }] : []),
              { label: `Include ${shared.length} shared module(s)`, include: true, description: shared.join(", "),
                detail: "Affected APIs: " + (affected.join(", ") || "No static public callers") }
            ], { title: `${format ? "Format" : "Refactor"} ${title} · shared modules` });
            if (!choice) return;
            includeShared = choice.include;
          }
          if (format) {
            const paths = includeShared ? [...writable, ...shared] : writable;
            await formatApiFiles(root, paths);
            return;
          }
          const count = writable.length + (includeShared ? shared.length : 0);
          const choices = await vscode.window.showQuickPick<vscode.QuickPickItem & { mode?: "split" | "modules" | "cleanup" }>([
            { label: "Code refactoring", kind: vscode.QuickPickItemKind.Separator },
            { label: "Extract focused functions", picked: true },
            { label: "Simplify entry orchestration", picked: true },
            { label: "Consolidate duplicate implementations", picked: true },
            { label: "Remove demonstrably unused private code", picked: true },
            { label: "Improve internal names and types", picked: true },
            { label: "Split into private TypeScript modules", mode: "split" },
            { label: "Module reorganization", kind: vscode.QuickPickItemKind.Separator },
            { label: "Extract shared functions across files", mode: "modules",
              detail: "Use shared/ under the nearest directory shared by the callers" },
            { label: "Move or rename modules by responsibility", mode: "modules" },
            { label: "Merge fragmented modules", mode: "cleanup", detail: "Allow deletion of superseded private files" },
            { label: "Simplify dependencies and remove cycles", mode: "modules" },
            { label: "Delete obsolete private modules", mode: "cleanup" }
          ], { title: `Refactor ${title} · ${count} file(s)`, canPickMany: true });
          if (!choices?.length) return;
          const modes = new Set(choices.map(choice => choice.mode));
          const cleanup = modes.has("cleanup");
          const target = graph.target(path, range, includeShared, modes.has("modules") || cleanup ? { cleanup } : undefined);
          const imports = target.selection?.modules?.importsOnly;
          const extra = await vscode.window.showInputBox({ title: "Additional refactoring instructions (optional)",
            ...(imports?.length ? { prompt: "May update imports only in: " + imports.join(", ") } : {}), placeHolder: "Press Enter to continue" });
          if (extra === undefined) return;
          await sidebar.refactorApi(scope, target, modes.has("split"), [`Refactor ${title} (${typeof range === "object" ? "directory" : range})`,
            ...choices.map(choice => "- " + choice.label), extra].join("\n"));
          return;
        }
        const editor = await vscode.window.showTextDocument(uri);
        if (payload.line) {
          const position = new vscode.Position(Math.min(payload.line, editor.document.lineCount) - 1, 0);
          editor.selection = new vscode.Selection(position, position);
          editor.revealRange(editor.selection);
        }
        return;
      }
      if (command.endsWith(".editResourceDocument")) {
        const document = payload.id ? await dataSource.definition(payload.id) : undefined;
        if (!document) throw new Error("This resource is no longer available. Refresh the list.");
        await sidebar.editResource(document.entry.kind, document.entry.scope,
          { path: document.entry.path, name: document.entry.name });
        return;
      }
      if (command.endsWith(".deleteResource") || command.endsWith(".openResourceFolder") || (command.endsWith(".openResourceSource") && payload.id)) {
        const document = payload.id ? await dataSource.definition(payload.id) : undefined;
        if (!document) throw new Error("This resource is no longer available. Refresh the list.");
        // The APIs page can show both scopes; resolve ownership from the current
        // data source entry rather than from the tab's creation default.
        const root = resourceRoots()[document.entry.scope];
        if (!root) throw new Error("Project resources require a trusted local workspace.");
        const path = managedResourcePath(document.entry, root);
        if (command.endsWith(".openResourceSource")) {
          await vscode.window.showTextDocument(vscode.Uri.file(path));
          return;
        }
        if (command.endsWith(".openResourceFolder")) {
          if (!await vscode.env.openExternal(vscode.Uri.joinPath(vscode.Uri.file(path), ".."))) throw new Error("VS Code could not open the resource folder.");
          return;
        }
        if (document.entry.kind === "api") {
          const entry = document.entry;
          if (entry.apiModule?.public === false) throw new Error("Select a public API entry.");
          const index = await application.readApiIndex(entry.scope, entry.path);
          if (await vscode.window.showWarningMessage(`Delete API '${entry.name}'?`, {
            modal: true, detail: `Move ${path} to Trash and remove its export from index.ts. Private modules are retained.`
          }, "Move to Trash") !== "Move to Trash") return false;
          await application.deleteApi(entry.scope, entry.path, document.content, index);
          await application.reload();
          await sidebar.resourcesChanged();
          return true;
        }
        let removed: boolean;
        try {
          removed = await removeManagedResource(document.entry, root, {
            confirm: async (plan) => await vscode.window.showWarningMessage(`Delete ${plan.label}?`, {
              modal: true,
              detail: `${plan.skills.length ? `This removes the entire pack and all ${plan.skills.length} Skills: ${plan.skills.join(", ")}.\n\n` : ""}Files and folders will be moved to Trash:\n${plan.targets.join("\n")}`
            }, "Move to Trash") === "Move to Trash",
            dirtyPaths: () => vscode.workspace.textDocuments.filter((document) => document.isDirty && document.uri.scheme === "file").map((document) => document.uri.fsPath),
            trash: async (target) => {
              try { await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: true }); }
              catch (error) { if (!(error instanceof vscode.FileSystemError) || error.code !== "FileNotFound") throw error; }
            }
          });
        } catch (error) {
          await application.reload();
          await sidebar.resourcesChanged();
          throw error;
        }
        if (removed) { await application.reload(); await sidebar.resourcesChanged(); }
        return removed;
      }
      if (command.endsWith(".newResource")) {
        const kind = payload.kind;
        if (kind !== "api" && kind !== "mcp" && kind !== "rule" && kind !== "skill") {
          throw new Error(`Unknown resource type '${payload.kind ?? ""}'.`);
        }
        await sidebar.editResource(kind, scope);
        return;
      }
      if (command.endsWith(".openResourceDirectory")) {
        const root = resourceRoots()[scope];
        if (!root) throw new Error("Open a local project folder to open project resources.");
        const directory = vscode.Uri.file(root);
        // A scope with no resources yet has no directory to reveal, so create the root first.
        await vscode.workspace.fs.createDirectory(directory);
        const opened = await vscode.env.openExternal(directory);
        if (!opened) throw new Error("VS Code could not open the resource directory.");
        return;
      }
      if (command.endsWith(".openResourceSource")) {
        if (!payload.path) throw new Error("This resource has no readable source file.");
        await vscode.window.showTextDocument(vscode.Uri.file(payload.path));
        return;
      }
      if (command.endsWith(".insertResourceReference")) {
        const entry = payload.id ? await dataSource.definition(payload.id) : undefined;
        if (!entry) throw new Error("Select a resource before inserting a reference.");
        if (entry.entry.apiModule?.public === false) throw new Error("Select a public API entry.");
        if (entry.entry.kind === "api") sidebar.insertReferences([`${entry.entry.name}()`]);
        else await sidebar.editResource(entry.entry.kind, entry.entry.scope);
        return;
      }
      await vscode.commands.executeCommand(command);
    };
  editors.resources = new ResourceBrowserProvider({
    manager: editorTabs,
    restorer: editorTabRestorer,
    dataSource: resourceDataSource,
    builtinDataSource: apiDataSource,
    scope: resourceRoots().project ? "project" : "global",
    availableScopes: () => resourceRoots().project ? ["project", "global", "builtin"] : ["global", "builtin"],
    onCommand: async (command, payload) => {
      const page = payload.scope ?? "global";
      // Resources refreshes its file listing; only the Dext page reloads runtime callables.
      if (page !== "builtin" && command === "dext.reloadMethods") return;
      return await resourceCommandFor(page === "project" ? "project" : "global", page === "builtin" ? apiDataSource : resourceDataSource)(command, payload);
    },
    openUiGuide: () => sidebar.openUiGuide(),
    insertExample: async (code, snippet) => {
      await vscode.commands.executeCommand("dext.sidebar.focus");
      sidebar.insertUiExample(code, snippet);
    },
    copyText: async (text) => { await vscode.env.clipboard.writeText(text); }
  });
  const resourceSerializer = {
    deserializeWebviewPanel: async (panel: vscode.WebviewPanel, state: unknown): Promise<void> => {
      const active = editors.resources;
      const restoredState = restoreEditorTabState(state).state;
      const resourceId = restoredState?.resourceId;
      // The browser keeps one stable key, so a panel restored without usable state can still be adopted.
      const key = active?.listTabKey ?? "";
      if (!active || !key) { panel.dispose(); return; }
      const adopted: EditorTabPanelHandle = wrapVscodeWebviewPanel(panel as unknown as VscodeWebviewPanelLike, {
        onDispose: () => { editorTabs.closeIfCurrent(key, adopted); },
        onMessage: (message) => { editorTabs.receive(key, message); }
      }, renderEditorHtml);
      const outcome = editorTabRestorer.adoptRestored({ ...(restoredState ?? {}), key }, () => adopted);
      if (outcome.status === "invalid") { adopted.dispose(); return; }
      if (outcome.status !== "opened") return;
      try {
        if (resourceId) await active.showDetail(resourceId);
        else await active.showList();
      } catch (error) {
        // A resource that disappeared keeps its stable key and shows a recoverable error.
        adopted.setHtml?.(renderResourceError(resourceId ?? key, error instanceof Error ? error.message : String(error)));
      }
    }
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("dext.viewResources", (id?: string, scope?: string) =>
      reportCommandError(() => (typeof id === "string" && (scope === "project" || scope === "global")
        ? editors.resources?.showDetail(id, scope) : editors.resources?.showList()) ?? Promise.resolve(undefined))
    ),
    vscode.commands.registerCommand("dext.openResourceSource", (path?: string) =>
      reportCommandError(() => resourceCommandFor("project", resourceDataSource)("dext.openResourceSource", typeof path === "string" ? { path } : {}))
    ),
    vscode.commands.registerCommand("dext.insertResourceReference", (id?: string) =>
      reportCommandError(() => resourceCommandFor("project", apiDataSource)("dext.insertResourceReference", typeof id === "string" ? { id } : {}))
    ),
    vscode.commands.registerCommand("dext.editResource", (kind?: string, scope?: string) =>
      reportCommandError(() => sidebar.editResource(
        (kind === "api" || kind === "mcp" || kind === "rule" || kind === "skill") ? kind : "rule",
        scope === "global" ? "global" : "project"
      ))
    ),
    vscode.window.registerWebviewPanelSerializer(EDITOR_TAB_VIEW_TYPES.globalResources, resourceSerializer)
  );
  if (folder?.uri.scheme === "file") {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, ".dext/mcp/**/*.jsonc"));
    const refreshMcpManifests = async (): Promise<void> => {
      await application.reload();
      await sidebar.refresh();
    };
    context.subscriptions.push(
      watcher,
      watcher.onDidCreate(() => { void refreshMcpManifests(); }),
      watcher.onDidChange(() => { void refreshMcpManifests(); }),
      watcher.onDidDelete(() => { void refreshMcpManifests(); })
    );
  }
  const reportCommandError = async <T>(run: () => Promise<T> | T): Promise<T | undefined> => {
    try {
      return await run();
    } catch (error) {
      await vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
  const reportInvalidAgentCliConfiguration = async (): Promise<void> => {
    const invalid = application.invalidAgentCliIds();
    if (!invalid.length) return;
    await vscode.window.showErrorMessage(
      `Unsupported Dext agent CLI profile${invalid.length === 1 ? "" : "s"}: ${invalid.join(", ")}. `
      + "Supported values: codex, claude, deepseek-harness, pi."
    );
  };
  await reportInvalidAgentCliConfiguration();
  const focusSidebar = async (): Promise<void> => {
    await vscode.commands.executeCommand("dext.sidebar.focus");
  };
  const insertReview = async (text: string): Promise<void> => {
    await focusSidebar();
    sidebar.insertReview(text);
  };
  // The History and sidebar webviews pass the right-clicked element's context
  // object.
  interface ConversationContext {
    forkMode?: "clean" | "selective";
    selectedIds?: string[];
    line?: number;
    sessionId?: string;
    turnId?: string;
    /** Set when the user clicked one changed file instead of the turn action. */
    path?: string;
    dextTabTitle?: string;
  }
  // The body is read only when a command actually needs it.
  const historySession = async (context?: ConversationContext): Promise<DextHistorySession> => {
    const session = context?.sessionId ? await history.session(context.sessionId) : undefined;
    if (!session) throw new Error("Conversation not found in Dext history.");
    return session;
  };
  /** Prefer the recorded starting point, then fall back for older history. */
  const turnStartUri = async (
    session: DextHistorySession, index: number, path: string
  ): Promise<vscode.Uri | undefined> => {
    const turn = session.turns[index];
    const savedStart = turn && await snapshots.find(session.id, turn.id, path, "start");
    if (savedStart) return savedStart;
    for (const earlierTurn of session.turns.slice(0, index).reverse()) {
      const saved = await snapshots.find(session.id, earlierTurn.id, path);
      if (saved) return saved;
    }
    const workspace = workspaceFileUri(path)?.uri;
    return workspace ? await gitHeadUri(workspace) : undefined;
  };
  /** A snapshot copy and a `git:` HEAD copy are both only readable this way. */
  const fileText = async (uri: vscode.Uri): Promise<string | undefined> => {
    try {
      return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    } catch {
      return undefined;
    }
  };
  const forkConversation = async (source: DextHistorySession, turns: readonly DextHistoryRecord[], exact = false, options?: ConversationContext): Promise<void> => {
    const selection = defaultConversationSelection(application.agents.currentSelection());
    // A session ID alone always branches at the live tip. Never use it for a
    // historical cut, including when an old record has no provider position.
    const boundary = turns.at(-1)?.providerTurn;
    const sessions = boundary ? { [boundary.provider]: boundary.sessionId }
      : exact ? undefined : source.providerSessions;
    const mode = options?.forkMode ?? "native";
    const ids = new Set(options?.selectedIds);
    const chosen = mode === "selective" ? turns.filter(turn => ids.has(turn.id)) : turns;
    if (!chosen.length || (mode === "selective" && chosen.length !== ids.size)) throw new Error("Selected conversation turns are no longer available.");
    const forked = await history.fork(chosen, sessions, sessions ? source.providerInstructionBaselines : undefined, {
      sessionId: source.id, turnId: turns.at(-1)!.id, mode, recall: mode !== "native" || needsHistory(source, turns)
    });
    // A fork of a conversation the user took the trouble to name would be hard
    // to recognize under a name derived from its first message.
    const name = preferences.title(source.id);
    if (name) await preferences.setTitle(forked.id, `${name} (${mode === "native" ? "fork" : mode + " fork"})`);
    await sidebar.openConversation(forked, selection);
    await focusSidebar();
    sidebar.showChat();
    historyPanel.refresh();
  };
  const renameConversation = async (sessionId: string, current: string): Promise<void> => {
    const name = await vscode.window.showInputBox({
      title: "Rename Dext conversation",
      prompt: "Leave the name empty to go back to the one taken from the first message.",
      value: current,
      ignoreFocusOut: true
    });
    if (name === undefined) return;
    await sidebar.renameConversation(sessionId, name);
    historyPanel.refresh();
  };
  // A conversation tab may still be unsaved, so it is addressed by id rather
  // than looked up in history.
  const tabSessionId = (context?: ConversationContext): string => {
    if (!context?.sessionId) throw new Error("Conversation tab not found.");
    return context.sessionId;
  };
  const updateHistoryContext = (): void => {
    void vscode.commands.executeCommand("setContext", "dext.historyFavoritesOnly", preferences.favoritesOnly());
    void vscode.commands.executeCommand("setContext", "dext.historyArchivedOnly", preferences.archivedOnly());
  };
  const setFavoritesOnly = async (favoritesOnly: boolean): Promise<void> => {
    await preferences.setFavoritesOnly(favoritesOnly);
    updateHistoryContext();
    historyPanel.refresh();
  };
  const setArchivedOnly = async (archivedOnly: boolean): Promise<void> => {
    await preferences.setArchivedOnly(archivedOnly);
    updateHistoryContext();
    historyPanel.refresh();
  };
  const setFavorite = async (context: ConversationContext | undefined, favorite: boolean): Promise<void> => {
    await preferences.setFavorite((await historySession(context)).id, favorite);
    historyPanel.refresh();
  };
  const updateTrustContext = (): void => {
    void vscode.commands.executeCommand("setContext", "dext.workspaceTrusted", vscode.workspace.isTrusted);
  };
  const openWorkspaceTrust = async (): Promise<void> => {
    const available = await vscode.commands.getCommands(true);
    const command = [
      "workbench.trust.manage",
      "workbench.action.manageTrustedUris",
      "workbench.action.configureWorkspaceTrust",
      "workbench.action.manageTrust"
    ].find((candidate) => available.includes(candidate));
    if (command) {
      await vscode.commands.executeCommand(command);
      return;
    }
    await vscode.window.showInformationMessage(
      "Use the Command Palette to run 'Workspaces: Manage Workspace Trust'."
    );
  };
  const pickMcpCredentialServer = async (verifyOnly = false): Promise<string | undefined> => {
    if (!application.isTrustedLocalWorkspace()) {
      await vscode.window.showErrorMessage("MCP credentials require a trusted local workspace.");
      return undefined;
    }
    if (verifyOnly) {
      // Verification is a read-only handshake, so any configured server is a
      // candidate — including stdio and servers a rejected manifest dropped.
      const choices = application.mcpServerChoices();
      if (!choices.length) {
        await vscode.window.showErrorMessage("No MCP servers are configured in .dext/mcp.");
        return undefined;
      }
      const picked = await vscode.window.showQuickPick(
        choices.map((choice) => ({
          label: choice.name,
          description: choice.reason ? "rejected configuration" : choice.detail
        })),
        { placeHolder: "Choose an MCP server to verify" }
      );
      if (!picked) return undefined;
      const choice = choices.find((candidate) => candidate.name === picked.label);
      if (choice?.reason) {
        await vscode.window.showErrorMessage(`MCP server '${picked.label}' was rejected: ${choice.reason}`);
        return undefined;
      }
      return picked.label;
    }
    const credential = await vscode.window.showQuickPick([
      { label: "HTTP · Bearer", description: "Send Authorization: Bearer ...", transport: "http" as const, credentialKind: "bearer" as const },
      { label: "HTTP · Query parameter", description: "Send the token as a URL query parameter (?name=...); the configured URL stays credential-free", transport: "http" as const, credentialKind: "query" as const },
      { label: "stdio · Environment token", description: "Inject the token into the configured child-process environment variable", transport: "stdio" as const, credentialKind: "token" as const }
    ], { placeHolder: "Choose MCP credential type" });
    if (!credential) return undefined;
    const servers = application.mcpCredentialServers(credential.transport, credential.credentialKind);
    if (!servers.length) {
      await vscode.window.showErrorMessage(`No ${credential.label} MCP servers are configured in .dext/mcp.`);
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      servers.map((server) => ({
        label: server.name,
        description: server.transport === "http" ? redactedMcpUrl(server) : `${server.command} ${(server.args ?? []).join(" ")}`
      })),
      { placeHolder: `Choose an MCP server (${credential.label})` }
    );
    return picked?.label;
  };
  updateTrustContext();
  updateHistoryContext();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DextSidebarProvider.viewType, sidebar),
    vscode.commands.registerCommand(DextSidebarProvider.openInputNotificationCommand, (id: unknown) => sidebar.acceptInputNotification(id)),
    historyPanel,
    vscode.commands.registerCommand("dext.openHistory", () => historyPanel.showInActiveEditor()),
    vscode.commands.registerCommand("dext.history.continueConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const restored = { ...session };
        if (restored.archivedAt) delete restored.archivedAt;
        if (session.archivedAt) await history.setArchived(session.id, false);
        await sidebar.openConversation(restored);
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.history.forkConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        return forkConversation(session, session.turns, false, context);
      })
    ),
    vscode.commands.registerCommand("dext.history.forkFromTurn", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        if (!context?.turnId) throw new Error("Conversation turn not found.");
        return forkConversation(session, forkCandidates(session, context.turnId), true, context);
      })
    ),
    vscode.commands.registerCommand("dext.history.renameConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        return renameConversation(session.id, preferences.title(session.id) ?? conversationTitle(session));
      })
    ),
    vscode.commands.registerCommand("dext.history.copyTurnInput", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const turn = session.turns.find((item) => item.id === context?.turnId);
        if (!turn) throw new Error("Conversation turn not found.");
        // Exactly what was submitted, without the answer or the Markdown wrapper.
        await vscode.env.clipboard.writeText(turn.input);
      })
    ),
    vscode.commands.registerCommand("dext.history.copyTurn", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const index = session.turns.findIndex((item) => item.id === context?.turnId);
        if (index === -1) throw new Error("Conversation turn not found.");
        await vscode.env.clipboard.writeText(historyTurnMarkdown(session.turns[index]!, index));
      })
    ),
    vscode.commands.registerCommand("dext.history.addTurnToDext", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const turn = session.turns.find((item) => item.id === context?.turnId);
        if (!turn) throw new Error("Conversation turn not found.");
        await sidebar.referenceConversation(historyTranscript(session, turn));
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.history.addConversationToDext", (context?: ConversationContext) =>
      reportCommandError(async () => {
        await sidebar.referenceConversation(historyTranscript(await historySession(context)));
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.history.openSpill", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const path = context?.sessionId && context.turnId && history.spillPath(context.sessionId, context.turnId);
        if (!path) {
          await vscode.window.showInformationMessage("This turn has no truncated output.");
          return;
        }
        const line = context?.line;
        await vscode.window.showTextDocument(vscode.Uri.file(path), line !== undefined && Number.isSafeInteger(line) && line >= 0
          ? { selection: new vscode.Range(line, 0, line, 0) } : {});
      })
    ),
    vscode.commands.registerCommand("dext.review.comment", (target?: SelectionTarget | vscode.Uri) =>
      reportCommandError(() => diffComments.add(target && "range" in target ? target : undefined))),
    vscode.commands.registerCommand("dext.review.edit", (thread: vscode.CommentThread) => diffComments.edit(thread)),
    vscode.commands.registerCommand("dext.review.save", (comment: vscode.Comment) => { diffComments.finish(comment, true); }),
    vscode.commands.registerCommand("dext.review.cancel", (comment: vscode.Comment) => { diffComments.finish(comment, false); }),
    vscode.commands.registerCommand("dext.review.insert", (target: vscode.CommentThread | vscode.Comment) =>
      reportCommandError(() => diffComments.insert(target, insertReview))),
    vscode.commands.registerCommand("dext.review.remove", (thread: vscode.CommentThread) => diffComments.remove(thread)),
    vscode.commands.registerCommand("dext.review.collect", () => reportCommandError(() => diffComments.collect(insertReview))),
    vscode.commands.registerCommand("dext.history.openTurnDiff", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const turn = session.turns.find((item) => item.id === context?.turnId);
        if (!turn) throw new Error("Conversation turn not found.");
        const index = session.turns.indexOf(turn);
        const changes = turnChanges(turn);
        if (!changes.length) {
          await vscode.window.showInformationMessage("This turn recorded no changed files.");
          return;
        }
        // `vscode.changes` takes three URIs per entry, so the reasons travel
        // separately; this is only the list of comparable files.
        const files: DiffFile[] = [];
        for (const change of changes) {
          const after = await snapshots.end(session.id, turn.id, change.path);
          const before = await turnStartUri(session, index, change.path);
          if (before && after) files.push({ path: change.path, before, after });
        }
        if (!files.length) {
          await vscode.window.showWarningMessage(
            "These files cannot be compared: the workspace is not in a Git repository, or they no longer exist."
          );
          return;
        }
        const title = `Dext turn — ${historyTurnTitle(turn)}`;
        diffComments.remember(turn.id, files);
        await showMultiFileDiff(title, snapshots.turnDirectory(session.id, turn.id), files, context?.path);
      })
    ),
    // The changed-file row's own action: a chip naming the lines the turn
    // changed, so the next request can point at the part of the diff it is about.
    vscode.commands.registerCommand("dext.history.addTurnChangeToDext", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const index = session.turns.findIndex((item) => item.id === context?.turnId);
        const turn = session.turns[index];
        const path = context?.path;
        if (!turn || !path || !turnChanges(turn).some((change) => change.path === path)) {
          throw new Error("Conversation turn file not found.");
        }
        const file = workspaceFileUri(path)?.uri;
        if (!file) throw new Error("This changed file is outside the workspace.");
        // The chip must name the file the Agent will open, so its lines come from
        // that file as it is now, not from the turn's own copy.
        const now = await fileText(file);
        const start = await turnStartUri(session, index, path);
        const before = start ? await fileText(start) : undefined;
        const range = now !== undefined && before !== undefined ? changedSpan(before, now) : undefined;
        const reference = await fileAttachment(file, range);
        if (!reference) throw new Error("This changed file has no path the Agent can read.");
        sidebar.insertReferences([reference.expression]);
        await focusSidebar();
      })
    ),
    vscode.commands.registerCommand("dext.history.retryTurn", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const turn = session.turns.find((item) => item.id === context?.turnId);
        if (!turn) throw new Error("Conversation turn not found.");
        const confirmed = await vscode.window.showWarningMessage(TURN_RETRY_CONFIRMATION, { modal: true }, "Retry");
        if (confirmed !== "Retry") return;
        await sidebar.retryTurn(session.id, turn.id);
        historyPanel.refresh();
      })
    ),
    vscode.commands.registerCommand("dext.history.deleteTurn", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        const turn = session.turns.find((item) => item.id === context?.turnId);
        if (!turn) throw new Error("Conversation turn not found.");
        if (!await confirmHistoryDeletion(TURN_DELETE_CONFIRMATION)) return;
        await sidebar.deleteTurn(turn.id, session.id);
        historyPanel.refresh();
      })
    ),
    vscode.commands.registerCommand("dext.history.editTurnInput", (context?: ConversationContext) =>
      reportCommandError(async () => {
        if (!context?.sessionId || !context.turnId) throw new Error("Conversation turn not found.");
        await sidebar.editTurnInput(context.sessionId, context.turnId);
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.history.copyConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        await vscode.env.clipboard.writeText(conversationMarkdown(await historySession(context)));
      })
    ),
    vscode.commands.registerCommand("dext.history.deleteConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        if (!await confirmHistoryDeletion(
          `Delete this Dext conversation and its ${session.turns.length} turn${session.turns.length === 1 ? "" : "s"}?`
        )) return;
        // Detach the conversation before erasing it so a refused close leaves
        // history intact.
        await sidebar.forgetConversation(session.id);
        await history.remove(session.id);
        await preferences.forget(session.id);
        historyPanel.refresh();
      })
    ),
    vscode.commands.registerCommand("dext.history.archiveConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        await sidebar.forgetConversation(session.id);
        await history.setArchived(session.id, true);
        await preferences.setPinned(session.id, false);
        historyPanel.refresh();
      })
    ),
    vscode.commands.registerCommand("dext.history.unarchiveConversation", (context?: ConversationContext) =>
      reportCommandError(async () => {
        const session = await historySession(context);
        await history.setArchived(session.id, false);
        historyPanel.refresh();
      })
    ),
    vscode.commands.registerCommand("dext.history.addFavorite", (context?: ConversationContext) =>
      reportCommandError(() => setFavorite(context, true))
    ),
    vscode.commands.registerCommand("dext.history.removeFavorite", (context?: ConversationContext) =>
      reportCommandError(() => setFavorite(context, false))
    ),
    vscode.commands.registerCommand("dext.history.showFavoritesOnly", () => setFavoritesOnly(true)),
    vscode.commands.registerCommand("dext.history.showAllConversations", () => setFavoritesOnly(false)),
    vscode.commands.registerCommand("dext.history.showArchived", () => setArchivedOnly(true)),
    vscode.commands.registerCommand("dext.history.showActive", () => setArchivedOnly(false)),
    vscode.commands.registerCommand("dext.tab.renameConversation", (context?: ConversationContext) =>
      reportCommandError(() => renameConversation(tabSessionId(context), context?.dextTabTitle ?? ""))
    ),
    vscode.commands.registerCommand("dext.tab.pinConversation", (context?: ConversationContext) =>
      reportCommandError(() => sidebar.pinConversation(tabSessionId(context), true))
    ),
    vscode.commands.registerCommand("dext.tab.unpinConversation", (context?: ConversationContext) =>
      reportCommandError(() => sidebar.pinConversation(tabSessionId(context), false))
    ),
    vscode.commands.registerCommand("dext.tab.closeConversation", (context?: ConversationContext) =>
      reportCommandError(() => sidebar.closeTab(tabSessionId(context)))
    ),
    vscode.commands.registerCommand("dext.addMcp", () => sidebar.addMcp()),
    vscode.commands.registerCommand("dext.newConversation", () =>
      reportCommandError(() => sidebar.newConversation())
    ),
    vscode.commands.registerCommand("dext.focus", async () => {
      await vscode.commands.executeCommand("dext.sidebar.focus");
      sidebar.focusEditor();
    }),
    vscode.commands.registerCommand("dext.stopExecution", () =>
      reportCommandError(() => Promise.resolve(sidebar.stopExecution()))
    ),
    vscode.commands.registerCommand("dext.reloadMethods", async () => {
      await application.reload();
      await sidebar.refresh();
    }),
    vscode.commands.registerCommand("dext.chooseAppearance", () =>
      reportCommandError(async () => {
        const kind = vscode.window.activeColorTheme.kind;
        if (kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight) {
          void vscode.window.showInformationMessage("Dext follows VS Code while a high-contrast theme is active.");
          return;
        }
        // One click, one palette: the first click after `auto` flips whatever the
        // workbench is already showing.
        const light = appearance.current === "light"
          || (appearance.current === "auto" && kind === vscode.ColorThemeKind.Light);
        await appearance.set(light ? "dark" : "light");
      })
    ),
    vscode.commands.registerCommand("dext.openWorkspaceTrust", openWorkspaceTrust),
    vscode.commands.registerCommand("dext.workspaceTrustedStatus", openWorkspaceTrust),
    vscode.commands.registerCommand("dext.workspaceUntrustedStatus", openWorkspaceTrust),
    vscode.commands.registerCommand("dext.setMcpAccessToken", () =>
      reportCommandError(async () => {
        const serverName = await pickMcpCredentialServer();
        if (!serverName) return;
        const token = await vscode.window.showInputBox({
          prompt: `Access token for MCP server '${serverName}'`,
          password: true,
          ignoreFocusOut: true
        });
        if (token === undefined) return;
        await application.setMcpAccessToken(serverName, token);
        try {
          const count = await application.discoverAndPersistMcpTools(serverName);
          await vscode.window.showInformationMessage(`Stored the token for '${serverName}' and discovered ${count} MCP tool${count === 1 ? "" : "s"}.`);
        } catch (error) {
          await vscode.window.showWarningMessage(`Stored the token for '${serverName}', but tool discovery failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      })
    ),
    vscode.commands.registerCommand("dext.clearMcpAccessToken", () =>
      reportCommandError(async () => {
        const serverName = await pickMcpCredentialServer();
        if (!serverName) return;
        const confirmed = await vscode.window.showWarningMessage(
          `Clear the stored access token for MCP server '${serverName}'?`,
          { modal: true },
          "Clear"
        );
        if (confirmed !== "Clear") return;
        await application.clearMcpAccessToken(serverName);
        await vscode.window.showInformationMessage(`Cleared the access token for MCP server '${serverName}'.`);
      })
    ),
    vscode.commands.registerCommand("dext.verifyMcpServer", () =>
      reportCommandError(async () => {
        const serverName = await pickMcpCredentialServer(true);
        if (!serverName) return;
        await application.verifyMcpServer(serverName);
        await vscode.window.showInformationMessage(`MCP server '${serverName}' is ready.`);
      })
    ),
    vscode.commands.registerCommand("dext.triggerSuggest", () => sidebar.triggerSuggest()),
    vscode.commands.registerCommand("dext.triggerParameterHints", () => sidebar.triggerParameterHints()),
    vscode.commands.registerCommand("dext.addOutputToChat", (context?: { dextOutputSelection?: unknown }) =>
      reportCommandError(async () => {
        const text = context?.dextOutputSelection;
        if (typeof text !== "string" || !text.trim()) return;
        await focusSidebar();
        sidebar.insertOutputSelection(text);
      })
    ),
    vscode.commands.registerCommand("dext.addSelectionToChat", (target?: SelectionTarget) =>
      reportCommandError(async () => {
        await sidebar.addSelectionToChat(target);
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.addProblemToChat", (target: ProblemTarget) =>
      reportCommandError(async () => {
        sidebar.insertReferences(await problemReferences(target));
        await focusSidebar();
      })
    ),
    vscode.commands.registerCommand("dext.fixProblem", (target: ProblemTarget) =>
      reportCommandError(async () => {
        const references = await problemReferences(target);
        await focusSidebar();
        sidebar.showChat();
        await sidebar.fixProblem(references);
      })
    ),
    vscode.commands.registerCommand("dext.addTerminalSelectionToChat", () =>
      reportCommandError(async () => {
        await sidebar.addTerminalSelectionToChat();
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.copySelectionWithContext", () =>
      reportCommandError(() => sidebar.copySelectionWithContext())
    ),
    vscode.commands.registerCommand("dext.copyTerminalSelectionWithContext", () =>
      reportCommandError(() => sidebar.copyTerminalSelectionWithContext())
    ),
    vscode.commands.registerCommand("dext.copyFilePathWithFiles", () =>
      reportCommandError(() => sidebar.copyFilePathWithFiles())
    ),
    vscode.commands.registerCommand("dext.copyFilePathWithLine", () =>
      reportCommandError(() => sidebar.copyFilePathWithLine())
    ),
    vscode.commands.registerCommand("dext.addFileToChat", (resource?: vscode.Uri, selection?: vscode.Uri[]) =>
      reportCommandError(async () => {
        // A multi-select in Explorer arrives as the focused resource plus the whole selection.
        await sidebar.addFileToChat(selection?.length ? selection : resource ? [resource] : undefined);
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.setActivePlan", (resource?: vscode.Uri) =>
      reportCommandError(async () => {
        const uri = resource ?? vscode.window.activeTextEditor?.document.uri;
        if (!uri) throw new Error("Open a Dext plan file before setting it as active.");
        await sidebar.setActivePlanFromUri(uri);
        await focusSidebar();
        sidebar.showChat();
      })
    ),
    vscode.commands.registerCommand("dext.configureAgent", async () => {
      const profiles = application.agentProfiles();
      const options = profiles.map(profile => ({
        id: profile.id, label: profile.label, command: profile.command,
        ...(agentCapabilities(profile.provider).discovery === "cli" &&
          { models: (application.agents.configured(profile.id) ?? profile).models.join(", ") })
      }));
      let settings = await sidebar.editAgentSettings(options);
      if (settings === undefined) {
        const picked = await vscode.window.showQuickPick(options.map(option => ({
          ...option, description: option.command || "Command not configured"
        })), { placeHolder: "Choose an Agent profile" });
        if (!picked) return;
        const command = await vscode.window.showInputBox({
          prompt: `CLI command for ${picked.label}`, value: picked.command, ignoreFocusOut: true
        });
        if (command === undefined) return;
        settings = { id: picked.id, command };
        if (picked.models !== undefined) {
          const models = await vscode.window.showInputBox({
            prompt: "Supported models, separated by commas; leave empty for CLI default",
            value: picked.models, ignoreFocusOut: true
          });
          if (models === undefined) return;
          settings.models = models;
        }
      }
      if (!settings) return;
      const { id, models } = settings;
      const profile = application.agentProfiles().find(item => item.id === id);
      if (!profile || !options.some(option => option.id === id)) return;
      const command = settings.command.trim();
      if (agentCapabilities(profile.provider).discovery !== "cli") {
        application.updateAgentProfile({ ...profile, command });
        try { await application.discoverSessionModels({ ...profile, command }); }
        catch (error) {
          const saved = profile.label + " settings saved";
          await vscode.window.showWarningMessage(`${saved}; model discovery failed: ${String(error)}`);
        }
      } else {
        if (models === undefined) return;
        application.updateAgentProfile({
          ...(application.agents.configured(id) ?? profile), modelOptions: [], command,
          models: models.split(",").map(model => model.trim()).filter(Boolean)
        });
      }
      await sidebar.refresh();
    }),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      // Update the next prompt and handbook before any early return, without reloading APIs.
      if (event.affectsConfiguration("dext.outputLanguage")) {
        application.applyOutputLanguageSettings();
      }
      // These four settings name the directories discovery walks, so the next
      // reload is what makes a change visible.
      if (
        event.affectsConfiguration("dext.apiDirectories")
        || event.affectsConfiguration("dext.skillDirectories")
        || event.affectsConfiguration("dext.mcpDirectories")
        || event.affectsConfiguration("dext.planDirectory")
      ) {
        await application.reload();
        await sidebar.refresh();
        return;
      }
      if (
        event.affectsConfiguration("dext.submitOnEnter")
      ) {
        await sidebar.refresh();
        return;
      }
      // Timeouts and the fan-out width take effect on the next turn without
      // reloading the API set, which would needlessly re-scan the workspace.
      if (
        event.affectsConfiguration("dext.agent.timeoutMs")
        || event.affectsConfiguration("dext.agent.idleTimeoutMs")
        || event.affectsConfiguration("dext.workflow.maxConcurrency")
      ) {
        application.applyTimeoutSettings();
        return;
      }
      if (
        event.affectsConfiguration("dext.agentPermission")
        || event.affectsConfiguration("dext.agentCliArgs")
        || event.affectsConfiguration("dext.agentCli")
      ) {
        application.applyAgentPermissionSettings();
        if (event.affectsConfiguration("dext.agentCliArgs")) application.resetCliDiscovery();
        application.refreshAgentProfiles();
        if (event.affectsConfiguration("dext.agentCli")) {
          await reportInvalidAgentCliConfiguration();
        }
        await sidebar.refresh();
        return;
      }
      if (
        event.affectsConfiguration("workbench.colorTheme")
        || event.affectsConfiguration("workbench.preferredDarkColorTheme")
        || event.affectsConfiguration("workbench.preferredLightColorTheme")
        || event.affectsConfiguration("workbench.preferredHighContrastColorTheme")
        || event.affectsConfiguration("workbench.preferredHighContrastLightColorTheme")
        || event.affectsConfiguration("window.autoDetectColorScheme")
        || event.affectsConfiguration("window.autoDetectHighContrast")
        || event.affectsConfiguration("editor.tokenColorCustomizations")
      ) {
        editorTabs.postAll({ type: "editorTokenTheme", theme: loadEditorTokenTheme() });
        await sidebar.refresh();
        historyPanel.refresh();
      }
    }),
    vscode.window.onDidChangeActiveColorTheme(async () => {
      editorTabs.postAll({ type: "editorTokenTheme", theme: loadEditorTokenTheme() });
      await sidebar.refresh();
      historyPanel.refresh();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(async () => {
      updateTrustContext();
      await application.reload();
      await sidebar.refresh();
    }),
  );

  const watcher = vscode.workspace.createFileSystemWatcher("**/.dext/api/**/*.ts");
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  let reloadRunning = false;
  let reloadQueued = false;
  const reload = (): void => {
    reloadQueued = true;
    if (reloadTimer !== undefined) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = undefined;
      if (reloadRunning) return;
      reloadRunning = true;
      reloadQueued = false;
      void application.reload()
        .then(() => sidebar.refresh())
        .finally(() => {
          reloadRunning = false;
          if (reloadQueued) reload();
        });
    }, 150);
  };
  watcher.onDidCreate(reload);
  watcher.onDidChange(reload);
  watcher.onDidDelete(reload);
  context.subscriptions.push(watcher, sidebar, new DextSelectionActions());
}

/** All conversation deletion entry points use the same native warning dialog. */
async function confirmHistoryDeletion(message: string): Promise<boolean> {
  return await vscode.window.showWarningMessage(
    message,
    { modal: true, detail: DELETE_CONFIRMATION_DETAIL },
    "Delete"
  ) === "Delete";
}

export async function deactivate(): Promise<void> { await activeApplication?.dispose(); activeApplication = undefined; }
