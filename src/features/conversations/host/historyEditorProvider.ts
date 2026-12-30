import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { TRANSCRIPT_PAGE_SIZE, type ConversationHistoryStore, type HistorySearchTurn, type HistorySearchHit } from "../contracts/history.js";
import type { ConversationPreferences } from "../contracts/preferences.js";
import { CleanForkDisplay, handleCompactFork } from "./compactFork.js";
import { compactForkRequestSchema, markdownImageRequestSchema, processFilterRequestSchema } from "../contracts/protocol.js";
import { orderHistorySessions } from "../domain/conversationOrder.js";
import {
  historyProcessCopyText, historyTokenStyles, renderHistoryProcessBody, renderHistorySession, renderHistorySessionBody, renderHistoryTurnBody
} from "../presentation/historyRender.js";
import { outputExternalLink, outputLinkReference } from "../../workspace/domain/outputLink.js";
import { openDextFileReference, openExternalLink, resolveMarkdownImage } from "../../../platform/vscode/contextHost.js";
import { appearanceColorStyle } from "../../../platform/vscode/appearanceColors.js";
import type { DextStorage } from "../../../platform/vscode/dextStorage.js";
import type { DextAppearanceController } from "../../../platform/vscode/appearance.js";
import { isDextAppearance, type DextAppearance } from "../../../shared/contracts/appearance.js";
import { htmlUiAdapter } from "../../../shared/ui/rendering/htmlUiAdapter.js";
import { Stack } from "../../../shared/ui/components/layout/layoutComponents.js";
import { renderTextControl, renderToolbar } from "../../../shared/ui/components/pageControls.js";
import { renderFeedback } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";

const HISTORY_SEARCH_CACHE_ENTRIES = 256;
const HISTORY_SEARCH_CACHE_CHARS = 4 * 1024 * 1024;

export class DextHistoryPanel implements vscode.Disposable {
  static readonly viewType = "dext.history";
  private panel: vscode.WebviewPanel | undefined;
  private readonly searchTexts = new Map<string, { version: string; texts: HistorySearchTurn[]; chars: number }>();
  private searchCacheChars = 0;
  private bodyRevision = 0;
  private readonly forkDisplay = new CleanForkDisplay();
  private bodySession: { id: string; read: ReturnType<ConversationHistoryStore["session"]> } | undefined;
  private searchRevision = 0;
  private pendingSearch: string | undefined;
  private searching = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly history: ConversationHistoryStore,
    private readonly preferences: ConversationPreferences,
    private readonly storage: DextStorage,
    /** Absent in host tests that do not render the appearance menu. */
    private readonly appearance?: DextAppearanceController,
    private readonly openReference: (reference: string, sessionId?: string, turnId?: string) => Promise<void> = (reference) =>
      openDextFileReference(reference, this.storage)
  ) {}

  showInActiveEditor(): Promise<void> {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active);
      this.refresh();
      return Promise.resolve();
    }
    this.panel = vscode.window.createWebviewPanel(
      DextHistoryPanel.viewType,
      "Dext History",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "dist"),
          vscode.Uri.joinPath(this.extensionUri, "media"),
          // MCP images are cached under global storage and rendered from a
          // Webview resource URL in historical cards too.
          this.storage.globalStorageUri,
          ...(vscode.workspace.isTrusted ? vscode.workspace.workspaceFolders?.map(folder => folder.uri) ?? [] : [])
        ]
      }
    );
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.bodySession = undefined;
      this.bodyRevision++;
      this.cancelHistorySearch();
      this.searchTexts.clear();
      this.searchCacheChars = 0;
    });
    this.panel.webview.onDidReceiveMessage((raw: unknown) => {
      const message = raw as { offset?: number; type?: string; theme?: string; text?: string; reference?: string; command?: string; line?: number; sessionId?: string; turnId?: string; path?: string; query?: string };
      if (message.type === "compactFork") {
        const parsed = compactForkRequestSchema.safeParse(raw);
        const panel = this.panel;
        if (parsed.success && panel) void handleCompactFork(this.history, parsed.data, result => {
          void panel.webview.postMessage(result);
        }).catch((error: unknown) => vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)));
        return;
      }
      if (message.type === "resolveMarkdownImage") {
        const request = markdownImageRequestSchema.safeParse(raw);
        const webview = this.panel?.webview;
        if (request.success && webview) {
          void resolveMarkdownImage(request.data.source, this.storage, webview, request.data.video).then(result => webview.postMessage(result));
        }
        return;
      }
      if (message.type === "setProcessFilter") {
        const request = processFilterRequestSchema.safeParse(raw);
        if (request.success) void this.preferences.setProcessTextOnly(request.data.textOnly);
        return;
      }
      if (message.type === "setDextAppearance") {
        if (isDextAppearance(message.theme)) void this.appearance?.set(message.theme);
        return;
      }
      if (message.type === "copy" && typeof message.text === "string") {
        void vscode.env.clipboard.writeText(message.text);
      }
      if (message.type === "searchHistory" && typeof message.query === "string") {
        void this.searchHistory(message.query);
      }
      if (message.type === "cancelHistorySearch") this.cancelHistorySearch();
      if (typeof message.sessionId === "string") {
        if (message.type === "loadHistorySession") void this.loadBody(message.sessionId);
        if (message.type === "loadHistoryPage" && typeof message.offset === "number" && Number.isSafeInteger(message.offset) && message.offset > 0) {
          void this.loadBody(message.sessionId, undefined, message.offset, typeof message.turnId === "string" ? message.turnId : undefined);
        }
        if (typeof message.turnId === "string" && (message.type === "loadHistoryTurn"
          || message.type === "loadHistoryProcess" || message.type === "copyHistoryProcess")) {
          void this.loadBody(message.sessionId, { type: message.type, turnId: message.turnId });
        }
      }
      if ((message.type === "openFileReference" || message.type === "openOutputLink") && typeof message.reference === "string") {
        const reference = message.type === "openOutputLink" ? outputLinkReference(message.reference) : message.reference;
        const url = message.type === "openOutputLink" && !reference ? outputExternalLink(message.reference) : undefined;
        const opening = reference ? this.openReference(reference, message.sessionId, message.turnId) : url ? openExternalLink(url) : undefined;
        void opening?.catch((error: unknown) => vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)));
        return;
      }
      if (message.type === "historyCommand"
        && typeof message.command === "string"
        && typeof message.sessionId === "string"
        && message.sessionId.length > 0) {
        const turnCommands = [
          "dext.history.openTurnDiff",
          "dext.history.addTurnChangeToDext",
          "dext.history.forkFromTurn",
          "dext.history.copyTurnInput",
          "dext.history.copyTurn",
          "dext.history.addTurnToDext",
          "dext.history.openSpill",
          "dext.history.deleteTurn"
        ];
        if (turnCommands.includes(message.command)) {
          if (typeof message.turnId !== "string" || !message.turnId) return;
          const path = typeof message.path === "string" ? message.path : undefined;
          void vscode.commands.executeCommand(message.command, {
            sessionId: message.sessionId, turnId: message.turnId, ...(path ? { path } : {}),
            ...(Number.isSafeInteger(message.line) ? { line: message.line } : {})
          });
          return;
        }
        if (message.turnId) return;
        if ([
          "dext.history.continueConversation",
          "dext.history.forkConversation",
          "dext.history.addFavorite",
          "dext.history.removeFavorite",
          "dext.history.renameConversation",
          "dext.history.copyConversation",
          "dext.history.changes",
          "dext.history.export",
          "dext.history.summarize",
          "dext.history.addConversationToDext",
          "dext.history.archiveConversation",
          "dext.history.unarchiveConversation",
          "dext.history.deleteConversation"
        ].includes(message.command)) {
          void vscode.commands.executeCommand(message.command, { sessionId: message.sessionId });
        }
      }
    });
    this.panel.webview.html = this.html(this.panel.webview);
    return Promise.resolve();
  }

  refresh(): void {
    if (!this.panel) return;
    this.cancelHistorySearch();
    this.bodySession = undefined;
    this.bodyRevision++;
    void this.panel.webview.postMessage({
      type: "historyIndex", html: this.sessionIndex(), colors: appearanceColorStyle()
    });
  }

  /** The appearance choice is host-level; an already-open History page adopts
   * it without a reload, preserving expanded sessions and scroll position. */
  setAppearance(theme: DextAppearance): void {
    void this.panel?.webview.postMessage({ type: "dextAppearance", theme });
  }

  setProcessFilter(textOnly: boolean): void {
    void this.panel?.webview.postMessage({ type: "processFilter", textOnly });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private async loadBody(sessionId: string, request?: {
    type: "loadHistoryTurn" | "loadHistoryProcess" | "copyHistoryProcess"; turnId: string
  }, offset = 0, throughTurnId?: string): Promise<void> {
    const revision = this.bodyRevision;
    const textOnly = request?.type === "copyHistoryProcess" && this.preferences.processTextOnly();
    if (this.bodySession?.id !== sessionId) this.bodySession = { id: sessionId, read: this.history.session(sessionId) };
    const pending = this.bodySession;
    const session = await pending.read.catch(() => undefined);
    if (revision !== this.bodyRevision) return;
    if (!session && this.bodySession === pending) this.bodySession = undefined;
    const turnId = request?.turnId;
    const stored = request && session?.turns.find(turn => turn.id === turnId);
    const record = session && stored && await this.forkDisplay.turn(this.history, session, stored);
    if (revision !== this.bodyRevision) return;
    if (request && request.type !== "loadHistoryTurn") {
      if (request.type === "copyHistoryProcess") {
        const text = record && historyProcessCopyText(record, textOnly);
        if (!text) {
          void vscode.window.showWarningMessage("No process text available to copy.");
          return;
        }
        try {
          await vscode.env.clipboard.writeText(text);
          if (revision === this.bodyRevision) await this.panel?.webview.postMessage({ type: "historyProcessCopied", sessionId, turnId });
        } catch (error) {
          void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      await this.panel?.webview.postMessage({
        type: "historyProcessBody", sessionId, turnId, html: record && renderHistoryProcessBody(record, sessionId)
      });
      return;
    }
    if (turnId === undefined) {
      const target = throughTurnId ? session?.turns.findIndex(turn => turn.id === throughTurnId) : undefined;
      const end = Math.max(offset + TRANSCRIPT_PAGE_SIZE, (target ?? -1) + 1);
      await this.panel?.webview.postMessage({
        type: offset ? "historySessionPage" : "historySessionBody", sessionId,
        ...(offset ? { offset } : {}), html: session && renderHistorySessionBody(session, true, offset, end)
      });
      return;
    }
    const html = session && record && renderHistoryTurnBody(session, record);
    await this.panel?.webview.postMessage({
      type: "historyTurnBody", sessionId, turnId, html
    });
  }

  private cancelHistorySearch(): void {
    this.searchRevision++;
    this.pendingSearch = undefined;
  }

  /** Replies live only in the saved turns, so History asks the host to match them
   * and reports the number of matching turns per conversation. */
  private async searchHistory(query: string): Promise<void> {
    this.cancelHistorySearch();
    this.pendingSearch = query;
    if (this.searching) return;
    this.searching = true;
    try {
      while (this.pendingSearch !== undefined) {
        const next = this.pendingSearch;
        this.pendingSearch = undefined;
        const revision = this.searchRevision;
        const matches = await this.collectSearchMatches(next, revision);
        if (revision === this.searchRevision) {
          void this.panel?.webview.postMessage({ type: "historySearchResults", query: next, matches });
        }
      }
    } finally {
      this.searching = false;
    }
  }

  private async collectSearchMatches(query: string, revision: number): Promise<Record<string, HistorySearchHit[]>> {
    const needle = query.trim().toLocaleLowerCase();
    const matches: Record<string, HistorySearchHit[]> = {};
    if (needle.length < 2) return matches;
    const summaries = this.history.summaries(true).filter(({ turnCount }) => turnCount > 0);
    // Older workspaces may have multi-megabyte turns to index on first use.
    for (const { id, updatedAt, turnCount, contentVersion } of summaries) {
      if (revision !== this.searchRevision) break;
      const texts = await this.searchTextsFor(id, contentVersion ?? `${updatedAt}:${turnCount}`, revision);
      const hits: HistorySearchHit[] = [];
      texts.forEach(({ id: turnId, content }, index) => {
        const offset = content.toLocaleLowerCase().indexOf(needle);
        if (offset < 0) return;
        const snippet = content.slice(Math.max(0, offset - 42), offset + Math.min(needle.length, 100) + 68).replace(/\s+/g, " ");
        hits.push({ turnId, number: index + 1, snippet });
      });
      if (hits.length) matches[id] = hits;
    }
    return matches;
  }

  private removeCachedSearch(sessionId: string): void {
    const cached = this.searchTexts.get(sessionId);
    if (!cached) return;
    this.searchCacheChars -= cached.chars;
    this.searchTexts.delete(sessionId);
  }

  private async searchTextsFor(sessionId: string, version: string, revision: number): Promise<HistorySearchTurn[]> {
    const cached = this.searchTexts.get(sessionId);
    if (cached?.version === version) {
      this.searchTexts.delete(sessionId);
      this.searchTexts.set(sessionId, cached);
      return cached.texts;
    }
    this.removeCachedSearch(sessionId);
    const texts = await this.history.searchTurns(sessionId).catch(() => undefined);
    if (!texts || revision !== this.searchRevision) return [];
    const chars = texts.reduce((size, text) => size + text.content.length, 0);
    if (chars <= HISTORY_SEARCH_CACHE_CHARS) {
      while (this.searchTexts.size >= HISTORY_SEARCH_CACHE_ENTRIES || this.searchCacheChars + chars > HISTORY_SEARCH_CACHE_CHARS) {
        this.removeCachedSearch(this.searchTexts.keys().next().value!);
      }
      this.searchTexts.set(sessionId, { version, texts, chars });
      this.searchCacheChars += chars;
    }
    return texts;
  }

  private sessionIndex(): string {
    const ordering = this.preferences.historyOrdering();
    const favorites = new Set(ordering.favorites);
    // For the active view this is equivalent to orderHistorySessions(this.history.summaries(), ordering);
    // reading the index is also necessary when the archived view is selected.
    // An opened tab with no turn yet has nothing to render, so History lists only
    // conversations that recorded one.
    const sessions = orderHistorySessions(this.history.summaries(true), ordering)
      .filter((summary) => summary.turnCount > 0);
    const empty = ordering.archivedOnly
      ? "No archived Dext conversations."
      : ordering.favoritesOnly
      ? "No favorite Dext conversations yet."
      : "No Dext history yet.";
    return sessions.length
      ? sessions.map((session) => {
        const name = this.preferences.title(session.id);
        return renderHistorySession(session, {
          favorite: favorites.has(session.id),
          lazy: true,
          ...(name ? { name } : {})
        });
      }).join("\n")
      : renderFeedback(htmlUiAdapter, ui.Empty({ text: empty }), { class: "history-empty" }, "div").html;
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString("base64");
    const codicons = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "codicons", "codicon.css"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "styles.css"));
    const appearanceStyle = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "appearance.css"));
    const historyScript = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "history.js"));
    const uiKit = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "uiGallery.js"));
    const appearanceScript = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "appearance.js"));
    const markdownStyle = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "markdown", "github-markdown.css"));
    // The History entry includes Markdown helpers. Load Mermaid only when a turn contains a diagram.
    const mermaid = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", "mermaid.js"));
    const controls = ui.Toolbar({ label: "History controls", children: [
      ui.SearchInput({ name: "query", label: "Search conversations", placeholder: "Search conversations", required: false })
    ] });
    const content = Stack(htmlUiAdapter, [
      renderToolbar(htmlUiAdapter, controls, { class: "history-toolbar" }, search =>
        renderTextControl(htmlUiAdapter, search, { class: "history-search", "data-history-search": true })),
      htmlUiAdapter.markup("div", { class: "history-content" }, this.sessionIndex(), []),
      renderFeedback(htmlUiAdapter, ui.Empty({ text: "No conversations match your search." }), { class: "history-empty", "data-history-search-empty": true, hidden: true }, "div")
    ], { tag: "section", attributes: { class: "history-view", "aria-label": "Dext History", "data-gap": false } });
    // VS Code may reveal the frame before linked styles arrive. Keep the entire
    // index inert until the blocking stylesheets and scripts have settled.
    const loading = renderFeedback(htmlUiAdapter, ui.Loading({ label: "Loading conversations…" }));
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; worker-src blob:; media-src blob:; connect-src ${webview.cspSource}; img-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="dext-ui-gallery" content="${uiKit.toString()}">
  <meta name="dext-script-nonce" content="${nonce}">
  <meta name="dext-mermaid" content="${mermaid.toString()}">
  <style>
    body > [data-ui="loading"] { position: fixed; inset: 0; font: var(--vscode-font-size, 13px) var(--vscode-font-family, sans-serif); }
    @keyframes history-loading { to { transform: rotate(1turn); } }
    @media (prefers-reduced-motion: no-preference) {
      body:not(.vscode-reduce-motion) > [data-ui="loading"] > span { animation: history-loading 900ms linear infinite; }
    }
  </style>
  <link rel="stylesheet" href="${codicons.toString()}">
  <link rel="stylesheet" href="${markdownStyle.toString()}">
  <link rel="stylesheet" href="${style.toString()}">
  <link rel="stylesheet" href="${appearanceStyle.toString()}">
  <style id="history-colors">${appearanceColorStyle()}</style>
  <style>${historyTokenStyles()}</style>
  <title>Dext History</title>
</head>
<body class="history-panel" data-dext-theme="${this.appearance?.current ?? "auto"}"${this.preferences.processTextOnly() ? " data-process-text-only" : ""}>
  ${loading.html}
  <template id="history-initial">${content.html}</template>
  <script nonce="${nonce}" src="${appearanceScript.toString()}"></script>
  <script nonce="${nonce}" src="${historyScript.toString()}"></script>
  <script nonce="${nonce}">
    document.querySelector('body > [data-ui="loading"]')?.replaceWith(document.querySelector('#history-initial').content);
    const vscode = window.__dextApi || (window.__dextApi = acquireVsCodeApi());
    window.dextRegisterMarkdownImages?.(vscode);
    const renderContent = (root) => {
      window.dextLoadDiffEditors?.(root);
      window.dextRenderDiagrams?.(root);
    };
    const rerenderDiagrams = (root) => window.dextRerenderDiagrams?.(root);
    renderContent(document.querySelector('.history-content'));
    // Reply text lives only in the saved turns, so the host matches it; names and
    // prompts filter instantly here and the host hits are unioned in.
    const hostHits = new Map();
    let hostQuery = '';
    let searchTimer = 0;
    let requestedQuery;
    const cancelSearch = () => {
      window.clearTimeout(searchTimer);
      if (requestedQuery === undefined) return;
      requestedQuery = undefined;
      vscode.postMessage({ type: 'cancelHistorySearch' });
    };
    let destination;
    const loadPage = (more, turnId) => {
      if (!more || more.disabled) return;
      more.disabled = true;
      vscode.postMessage({ type: 'loadHistoryPage', sessionId: more.closest('.history-session').dataset.historySessionId, offset: Number(more.dataset.historyOffset), turnId });
    };
    const pages = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) loadPage(entry.target);
    }, { rootMargin: '160px' }) : undefined;
    const observePage = (row) => {
      const more = row.querySelector('[data-history-offset]');
      if (more) pages?.observe(more);
    };
    const revealHit = (row) => {
      if (destination?.row !== row || !row.open || row.dataset.historyLoaded !== 'true') return;
      const { turnId, query } = destination;
      const record = [...row.querySelectorAll('.history-record')].find(item => item.dataset.turnId === turnId);
      if (!record) { loadPage(row.querySelector('[data-history-offset]'), turnId); return; }
      record.open = true;
      if (record.dataset.historyTurnLazy) return;
      destination = undefined;
      const walker = document.createTreeWalker(record, NodeFilter.SHOW_TEXT);
      let anchor = record;
      const ranges = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.parentElement?.getClientRects().length) continue;
        const text = node.data.toLocaleLowerCase();
        for (let offset = text.indexOf(query); offset >= 0 && offset + query.length <= node.length; offset = text.indexOf(query, offset + query.length)) {
          const range = new Range();
          range.setStart(node, offset);
          range.setEnd(node, offset + query.length);
          if (!ranges.length) anchor = node.parentElement;
          ranges.push(range);
        }
      }
      if (window.CSS?.highlights) CSS.highlights.set('history-hit', new Highlight(...ranges));
      record.querySelector('summary')?.focus({ preventScroll: true });
      anchor.scrollIntoView({ block: 'center' });
    };
    const renderedHits = new WeakMap();
    const showHits = (row, hits, needle) => {
      const previous = renderedHits.get(row);
      if (previous && previous.needle === needle && previous.results.isConnected &&
          (previous.hits === hits || (previous.hits.length === hits.length && hits.every((hit, index) => {
            const old = previous.hits[index];
            return hit.turnId === old.turnId && hit.number === old.number && hit.snippet === old.snippet;
          })))) return;
      const list = row.querySelector(':scope > .history-hits') || row.nextElementSibling;
      if (list?.classList.contains('history-hits')) list.remove();
      renderedHits.delete(row);
      if (!hits.length) return;
      const results = window.dextHistoryMatches(hits, needle, turnId => {
        destination = { row, turnId, query: needle };
        row.open = true;
        revealHit(row);
      });
      renderedHits.set(row, { hits, needle, results });
      if (row.open) row.querySelector('.history-session-body').before(results);
      else row.after(results);
    };
    const filterSessions = () => {
      destination = undefined;
      window.CSS?.highlights?.delete('history-hit');
      const input = document.querySelector('[data-history-search]');
      if (!input) return;
      const query = input.value.trim();
      const needle = query.toLocaleLowerCase();
      // Host hits belong to the query they answered, so a new query waits for its own.
      const matched = query === hostQuery;
      let visible = 0;
      document.querySelectorAll('[data-history-search-text]').forEach((row) => {
        const results = matched && needle ? hostHits.get(row.getAttribute('data-history-search-id')) ?? [] : [];
        const hits = results.length;
        showHits(row, results, needle);
        const local = needle !== '' && (row.getAttribute('data-history-search-text') || '').includes(needle);
        row.hidden = needle !== '' && !local && hits === 0;
        const badge = row.querySelector('[data-history-search-hits]');
        if (badge) {
          badge.hidden = hits === 0;
          badge.textContent = hits + (hits === 1 ? ' turn' : ' turns');
        }
        if (!row.hidden) visible += 1;
      });
      const empty = document.querySelector('[data-history-search-empty]');
      if (empty) empty.hidden = needle === '' || visible > 0;
    };
    document.addEventListener('input', (event) => {
      if (!event.target?.matches?.('[data-history-search]')) return;
      filterSessions();
      const query = event.target.value.trim();
      if (query === requestedQuery) return;
      cancelSearch();
      // Local names and prompts already cover a one-character search.
      if (query.length < 2) return;
      searchTimer = window.setTimeout(() => {
        requestedQuery = query;
        vscode.postMessage({ type: 'searchHistory', query });
      }, 250);
    });
    document.addEventListener('keydown', (event) => {
      const input = event.target?.matches?.('[data-history-search]') ? event.target : null;
      if (!input || event.key !== 'Escape') return;
      input.value = '';
      cancelSearch();
      filterSessions();
    });
    document.addEventListener('dext-appearance-change', () => {
      rerenderDiagrams(document.querySelector('.history-content'));
    });
    function syncProcessFilter(root) {
      const view = document.body.hasAttribute('data-process-text-only') ? 'text' : 'all';
      for (const button of root.querySelectorAll('.process-filter [data-process-view]')) {
        button.setAttribute('aria-pressed', String(button.dataset.processView === view));
      }
    }
    function setProcessFilter(textOnly) {
      document.body.toggleAttribute('data-process-text-only', textOnly);
      syncProcessFilter(document);
    }
    function showCopied(copyButton) {
      copyButton.classList.remove('codicon-copy');
      copyButton.classList.add('codicon-check');
      setTimeout(() => {
        copyButton.classList.remove('codicon-check');
        copyButton.classList.add('codicon-copy');
      }, 900);
    }
    document.addEventListener('click', async (event) => {
      const more = event.target?.closest?.('[data-history-offset]');
      if (more) { loadPage(more); return; }
      const target = event.target instanceof Element ? event.target : null;
      const filter = target?.closest('.process-filter [data-process-view]');
      if (filter) {
        if (filter.getAttribute('aria-pressed') === 'true') return;
        const textOnly = filter.dataset.processView === 'text';
        setProcessFilter(textOnly);
        vscode.postMessage({ type: 'setProcessFilter', textOnly });
        return;
      }
      const copyButton = target?.closest('button[data-copy],button[data-copy-process]');
      if (copyButton) {
        event.preventDefault();
        event.stopPropagation();
        if (copyButton.hasAttribute('data-copy-process')) {
          const record = copyButton.closest('.history-record');
          vscode.postMessage({ type: 'copyHistoryProcess', sessionId: record.dataset.sessionId, turnId: record.dataset.turnId });
        } else {
          const filtered = document.body.hasAttribute('data-process-text-only') ? copyButton.dataset.copyText : undefined;
          const text = filtered ?? copyButton.dataset.copy;
          if (!text) return;
          const rich = copyButton.matches('.turn-output > button') && await window.dextWriteOutputClipboard?.(text);
          if (!rich) vscode.postMessage({ type: 'copy', text });
          showCopied(copyButton);
        }
        return;
      }
      const reference = target?.closest('[data-open-file-reference]');
      if (reference) {
        event.preventDefault();
        event.stopPropagation();
        const turn = reference.closest('[data-session-id][data-turn-id]');
        vscode.postMessage({ type: 'openFileReference', reference: reference.dataset.openFileReference || '', sessionId: turn?.dataset.sessionId, turnId: turn?.dataset.turnId });
        return;
      }
      const historyAction = target?.closest('[data-history-command]');
      if (historyAction) {
        event.preventDefault();
        event.stopPropagation();
        const command = historyAction.dataset.historyCommand;
        if (command === 'dext.history.forkFromTurn' || command === 'dext.history.forkConversation') {
          window.dextHistoryFork(historyAction, vscode);
          return;
        }
        vscode.postMessage({
          type: 'historyCommand',
          command: historyAction.dataset.historyCommand || '',
          sessionId: historyAction.dataset.sessionId || '',
          turnId: historyAction.dataset.turnId || '',
          line: historyAction.dataset.spillLine === undefined ? undefined : Number(historyAction.dataset.spillLine),
          path: historyAction.dataset.turnPath || ''
        });
        return;
      }
      const link = target?.closest('.history-record-body a[href]');
      const turn = link?.closest('.history-record[data-session-id][data-turn-id]');
      const href = link?.getAttribute('href')?.trim();
      if (!turn || !href || href.startsWith('#')) return;
      event.preventDefault();
      event.stopPropagation();
      vscode.postMessage({ type: 'openOutputLink', reference: href, sessionId: turn.dataset.sessionId, turnId: turn.dataset.turnId });
    });
    document.addEventListener('toggle', (event) => {
      const target = event.target instanceof HTMLDetailsElement ? event.target : null;
      if (destination && target && !target.open && (destination.row === target ||
        (destination.turnId === target.dataset.turnId && destination.row.contains(target)))) destination = undefined;
      if (target?.classList.contains('history-session')) {
        const hits = target.open ? target.nextElementSibling : target.querySelector(':scope > .history-hits');
        if (hits?.classList.contains('history-hits')) {
          if (target.open) target.querySelector('.history-session-body').before(hits);
          else target.after(hits);
        }
      }
      if (target?.open && target.dataset.turnSection === 'process' && !target.dataset.historyLoading && target.querySelector('[data-history-process-lazy]')) {
        const record = target.closest('.history-record');
        target.dataset.historyLoading = 'true';
        vscode.postMessage({ type: 'loadHistoryProcess', sessionId: record.dataset.sessionId, turnId: record.dataset.turnId });
      }
      if (target?.open && target.dataset.historyTurnLazy && !target.dataset.historyLoading) {
        target.dataset.historyLoading = 'true';
        vscode.postMessage({ type: 'loadHistoryTurn', sessionId: target.dataset.sessionId, turnId: target.dataset.turnId });
      }
      if (!target?.open || target.dataset.historyLazy !== 'true' || target.dataset.historyLoaded === 'true' || target.dataset.historyLoading === 'true') return;
      const sessionId = target.dataset.historySessionId;
      if (!sessionId) return;
      target.dataset.historyLoading = 'true';
      vscode.postMessage({ type: 'loadHistorySession', sessionId });
    }, true);
    // An open turn keeps its actions over the short Worked line instead of
    // covering the prompt, which is the row label now.
    document.addEventListener('toggle', (event) => {
      const record = event.target instanceof HTMLDetailsElement && event.target.classList.contains('history-record') ? event.target : null;
      const actions = record?.querySelector(':scope > :is(summary, .history-record-body) > .history-turn-actions');
      const body = record?.querySelector(':scope > .history-record-body');
      const summary = record?.querySelector(':scope > summary');
      if (!actions || !body || !summary) return;
      (record?.open ? body : summary).append(actions);
    }, true);
    function refreshIndex(message) {
      const content = document.querySelector('.history-content');
      const template = document.createElement('template');
      template.innerHTML = message.html;
      const top = content.scrollTop;
      const focused = document.activeElement;
      const previous = new Map([...content.querySelectorAll('details.history-session')].map(row => [row.dataset.historySessionId, row]));
      pages?.disconnect();
      for (const row of template.content.querySelectorAll('details.history-session')) {
        const old = previous.get(row.dataset.historySessionId);
        if (!old) continue;
        // The host cancels outstanding reads on refresh. Reuse only complete,
        // current transcripts, including their open turns and rendered diagrams.
        if (old.dataset.historyVersion === row.dataset.historyVersion && old.dataset.historyLoaded
            && !old.querySelector('[data-history-loading], [data-history-offset]:disabled')) {
          row.querySelector('.history-session-body').replaceWith(old.querySelector('.history-session-body'));
          row.dataset.historyLoaded = 'true';
          observePage(row);
        }
        row.open = old.open;
      }
      content.replaceChildren(template.content);
      const colors = document.getElementById('history-colors');
      if (colors && colors.textContent !== message.colors) colors.textContent = message.colors;
      cancelSearch();
      filterSessions();
      const query = document.querySelector('[data-history-search]').value.trim();
      if (query.length >= 2) {
        requestedQuery = query;
        vscode.postMessage({ type: 'searchHistory', query });
      }
      content.scrollTop = top;
      if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    }
    window.addEventListener('message', (event) => {
      const message = event.data;
      if (message?.type === 'forkChoices') {
        window.dextSelectFork(message, vscode);
        return;
      }
      if (message?.type === 'historyIndex' && typeof message.html === 'string') {
        refreshIndex(message);
        return;
      }
      if (message?.type === 'processFilter') {
        setProcessFilter(message.textOnly);
        return;
      }
      if (message?.type === 'historySearchResults') {
        // A result for an older query must not hide the rows the current one shows.
        const input = document.querySelector('[data-history-search]');
        if (!input || !message.matches || input.value.trim() !== message.query) return;
        hostHits.clear();
        Object.entries(message.matches).forEach(([id, hits]) => hostHits.set(id, hits));
        hostQuery = message.query;
        filterSessions();
        return;
      }
      if (!message || !['historySessionBody','historySessionPage','historyTurnBody','historyProcessBody','historyProcessCopied'].includes(message.type) || typeof message.sessionId !== 'string') return;
      const target = [...document.querySelectorAll('details.history-session')].find(item => item.dataset.historySessionId === message.sessionId);
      if (!target) return;
      if (message.type === 'historySessionPage') {
        const more = target.querySelector('[data-history-offset]');
        if (!more || Number(more.dataset.historyOffset) !== message.offset) return;
        if (typeof message.html !== 'string') { more.disabled = false; return; }
        pages?.unobserve(more);
        more.insertAdjacentHTML('beforebegin', message.html);
        window.dextLoadDiffEditors?.(target);
        more.remove();
        observePage(target);
        revealHit(target);
        return;
      }
      const record = message.type !== 'historySessionBody'
        ? [...target.querySelectorAll('.history-record')].find(item => item.dataset.turnId === message.turnId) : undefined;
      if (message.type !== 'historySessionBody' && !record) return;
      if (message.type === 'historyProcessCopied') {
        const button = record.querySelector('button[data-copy-process]');
        if (button) showCopied(button);
        return;
      }
      if (message.type === 'historyProcessBody') {
        const marker = record.querySelector('[data-history-process-lazy]');
        if (!marker) return;
        delete marker.closest('details').dataset.historyLoading;
        if (typeof message.html !== 'string') {
          marker.hidden = false;
          marker.textContent = 'Unable to load. Collapse and reopen to retry.';
          return;
        }
        const body = marker.parentElement;
        marker.outerHTML = message.html;
        syncProcessFilter(body);
        renderContent(body);
        return;
      }
      const row = record ?? target;
      const body = row.querySelector(record ? '.history-record-body' : '.history-session-body');
      if (!body) return;
      delete row.dataset.historyLoading;
      // Keep the open row's toolbar connected, including keyboard focus, as
      // the reply replaces the placeholder or an earlier retry message.
      const actions = body.querySelector(':scope > .history-turn-actions');
      for (const child of [...body.childNodes]) if (child !== actions) child.remove();
      if (typeof message.html !== 'string') {
        body.prepend('Unable to load. Collapse and reopen to retry.');
        return;
      }
      body.insertAdjacentHTML('afterbegin', message.html);
      if (record) delete record.dataset.historyTurnLazy;
      else { target.dataset.historyLoaded = 'true'; observePage(target); }
      renderContent(body);
      if (!record || (record.open && destination?.turnId === record.dataset.turnId)) revealHit(target);
    });
  </script>
</body>
</html>`;
  }
}
