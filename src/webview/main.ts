import "../platform/browser/webviewValidation.js";
import "../../media/styles.css";
import { TranscriptView, type OutputTurnElements } from "../features/conversations/browser/transcriptView.js";
import { writeOutputClipboard } from "../features/conversations/browser/outputClipboard.js";
import { bindOutputSelection } from "../features/conversations/browser/outputSelection.js";
import { Alert } from "../shared/ui/components/feedback/feedbackComponents.js";
import { Toolbar } from "../shared/ui/components/layout/layoutComponents.js";
import { renderUiButton } from "../shared/ui/components/pageControls.js";
import { renderUiView } from "../shared/ui/rendering/uiViewPresentation.js";
import { DisplayComponents, syncButton } from "../platform/browser/ui/interactionComponents.js";
import { domUiAdapter } from "../platform/browser/ui/domUiAdapter.js";
import { TRANSCRIPT_PAGE_SIZE, type DextHistoryRecord } from "../features/conversations/contracts/history.js";
import type { ConversationSummary, LiveAgentEvent, SidebarHistorySession } from "../features/conversations/contracts/protocol.js";
import { prepareHistoryTrace } from "../features/conversations/domain/agentTraceReplay.js";
import { readHistoryResponse } from "../features/conversations/domain/historyResponse.js";
import { renderTurnError, renderTurnSteps, renderTurnJson, renderTurnMarkdown, renderTurnResult } from "../features/conversations/presentation/turnComponents.js";
import { CodeBlock, Markdown } from "../shared/ui/components/content/contentComponents.js";
import { selectForkTurns } from "../features/conversations/browser/forkMenu.js";
import { dialogUi as ui } from "../platform/browser/ui/dialogUi.js";
import { TraceIcon, TraceTitle } from "../shared/ui/components/content/traceComponents.js";
import { turnChanges } from "../features/conversations/domain/turnDiff.js";
import {
  presentTurn,
  turnOutputCopyText, turnSteps,
  turnUsage, updateTurnTokenUsage
} from "../features/conversations/presentation/turnPresentation.js";
import { RESOURCE_DIRECTORIES, RESOURCE_ICONS, RESOURCE_LABELS, type ResourceKind, type ResourceScope, type ResourceSession } from "../features/resources/contracts/resourceSession.js";
import { FileSearchClient } from "../features/workspace/browser/fileSearchClient.js";
import type { SidebarState, WebviewRequest, WebviewResponse } from "../platform/webviewProtocol.js";
import type {
  AgentStreamEvent,
  AgentTokenUsage,
  InputExecutionResponse,
  PlanAcceptanceItem,
  PlanExecutionOutcome,
  RuntimeResponse, WorkflowStepResponse
} from "../shared/contracts/types.js";
import type { UiFormAnswers } from "../shared/ui/contracts/uiForm.js";
import { MAX_PASTED_VIDEO_BYTES } from "../shared/lib/attachmentStore.js";
import { ClipboardClient } from "./clipboardClient.js";
import { DextCodeEditor } from "./codeEditor.js";
import { bindFileDropTarget, droppedFilePaths, fileSelectionDropEffect, isFileDrag } from "../platform/browser/fileDrop.js";
import { FileDropClient } from "./fileDropClient.js";
import { ImageAttachments } from "./imageAttachments.js";
import { editAgentSettings } from "./agentSettings.js";
import { McpAssistantView } from "./mcpAssistantView.js";
import { ReferenceField } from "./referenceField.js";
import { ReferenceEditorFocus } from "./referenceEditor.js";
import { colorizeCodeBlocks, colorizeSource, refreshSourceColors } from "./sourceHighlight.js";
import { setEditorTokenTheme } from "./monacoTheme.js";

import type { HarnessPresetOption } from "../features/agents/contracts/agent.js";
import { agentCapabilities, selectedPreset } from "../features/agents/domain/agentCapabilities.js";
import { presentAgentSelection } from "../features/agents/presentation/agentSelectionDefaults.js";
import { AgentInputView } from "../features/conversations/browser/agentInputView.js";
import { createInputNotificationView } from "../features/conversations/browser/inputNotificationView.js";
import { AgentTodoView } from "../features/conversations/browser/agentTodoView.js";
import { AgentTraceView } from "../features/conversations/browser/agentTraceView.js";
import { ComposerDraftStore } from "../features/conversations/browser/composerController.js";
import { observeComposerOverflow } from "../features/conversations/browser/composerOverflow.js";
import {
  appendPackRows, composerMenuCategory, composerMenuChoice, composerMenuEmpty, composerMenuItem
} from "../features/conversations/browser/composerMenu.js";
import { ConversationBrowser, ConversationViewStore, conversationSignature } from "../features/conversations/browser/conversationController.js";
import { createConversationFind } from "../features/conversations/browser/conversationFind.js";
import { ConversationPositions } from "../features/conversations/browser/conversationPositions.js";
import { enableConversationTabDrag } from "../features/conversations/browser/conversationTabDrag.js";
import { renderConversationTabs, selectRenderedConversationTab } from "../features/conversations/browser/conversationTabs.js";
import { bindMenuKeys, focusMenuItem, focusMenuSelection, setTabSelected } from "../platform/browser/navigationBindings.js";
import type { InteractionReferenceFieldOptions } from "../platform/browser/ui/interactionControls.js";
import { OutputScrollController } from "../features/conversations/browser/outputScrollController.js";
import { planActions, renderPlanToolbar as renderPlanToolbarView } from "../features/conversations/browser/planControls.js";
import { QueuedTurns, type QueuedTurn } from "../features/conversations/browser/queuedTurn.js";
import { installResultScrollProbe } from "../features/conversations/browser/scrollProbe.js";
import {
  groupSkills, selectionLabel, type SkillSelectionGroup
} from "../features/conversations/browser/skillSelection.js";
import { planExecutionLabel } from "../features/conversations/presentation/agentTodoPresentation.js";
import { renderProcessPanel, renderProcessProgress } from "../features/conversations/presentation/processComponents.js";
import { looksLikeGithubUrl } from "../features/resources/domain/skillSource.js";
import { outputExternalLink, outputLinkReference } from "../features/workspace/domain/outputLink.js";
import {
  contextReferenceIcon, contextReferenceLabel, inputReferenceDisplayParts, type ContextReferenceOccurrence, type InputReferenceDisplayPart
} from "../features/workspace/domain/fileReference.js";
import { createFileReferenceChip, fileReferenceChipDescriptor } from "../platform/browser/fileReferenceChip.js";
import { renderMarkdownDiagrams, rerenderMarkdownDiagrams } from "../platform/browser/markdownDiagrams.js";
import { createMonacoField } from "./codeEditorField.js";
import "./monacoDiff.js";
import { registerEditor } from "../platform/browser/ui/interactionControls.js";
import { registerMarkdownImages } from "../platform/browser/markdownImages.js";
import { registerSlashCommandProvider } from "./monacoSlashCommands.js";

interface WebviewState {
  interactionDrafts?: Record<string, UiFormAnswers>;
  queuedTurns?: Record<string, QueuedTurn | QueuedTurn[]>;
  pausedQueues?: string[];
}

interface VsCodeApi {
  postMessage(message: WebviewRequest): void;
  getState(): WebviewState | undefined;
  setState(state: WebviewState): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`Missing Webview element '${id}'.`);
  return value as T;
}

// The shared appearance bundle loaded first only mirrors the host theme choice;
// this bundle still owns the single acquireVsCodeApi() call.
const apiWindow = window as typeof window & { __dextApi?: VsCodeApi };
const vscode = apiWindow.__dextApi ?? (apiWindow.__dextApi = acquireVsCodeApi());
registerEditor(createMonacoField);
registerMarkdownImages(vscode);
bindOutputSelection(document);

const elements = {
  conversationTabs: element<HTMLElement>("conversation-tabs"),
  resourceToolbar: element<HTMLElement>("resource-toolbar"),
  resourceTarget: element<HTMLButtonElement>("resource-target"),
  resourceChoose: element<HTMLButtonElement>("resource-choose"),
  resourceTargetLabel: element<HTMLElement>("resource-target-label"),
  resourceStatus: element<HTMLElement>("resource-status"),
  resourceFlow: element<HTMLButtonElement>("resource-flow"),
  resourceUndo: element<HTMLButtonElement>("resource-undo"),
  resourceDiscard: element<HTMLButtonElement>("resource-discard"),
  resourceSave: element<HTMLButtonElement>("resource-save"),
  inputSection: element<HTMLElement>("input-section"),
  inputShell: element<HTMLElement>("input-shell"),
  inputError: element<HTMLElement>("input-error"),
  inputErrorMessage: element<HTMLElement>("input-error-message"),
  dismissInputError: element<HTMLButtonElement>("dismiss-input-error"),
  codeEditor: element<HTMLElement>("code-editor"),
  attachFiles: element<HTMLButtonElement>("attach-files"),
  modeControl: element<HTMLButtonElement>("mode-control"),
  modeControlIcon: element<HTMLElement>("mode-control-icon"),
  modeControlValue: element<HTMLElement>("mode-control-value"),
  modeMenu: element<HTMLElement>("mode-menu"),
  rulesMenuShell: element<HTMLElement>("rules-menu-shell"),
  rulesControl: element<HTMLButtonElement>("rules-control"),
  rulesControlValue: element<HTMLElement>("rules-control-value"),
  rulesMenu: element<HTMLElement>("rules-menu"),
  skillsMenuShell: element<HTMLElement>("skills-menu-shell"),
  skillsControl: element<HTMLButtonElement>("skills-control"),
  skillsControlValue: element<HTMLElement>("skills-control-value"),
  skillsMenu: element<HTMLElement>("skills-menu"),
  resourceSourceToggle: element<HTMLElement>("resource-source-toggle"),
  resourceSourceDescribe: element<HTMLButtonElement>("resource-source-describe"),
  resourceSourceImport: element<HTMLButtonElement>("resource-source-import"),
  permissionMenuShell: element<HTMLElement>("permission-menu-shell"),
  permissionControl: element<HTMLButtonElement>("permission-control"),
  permissionControlIcon: element<HTMLElement>("permission-control-icon"),
  permissionControlValue: element<HTMLElement>("permission-control-value"),
  permissionMenu: element<HTMLElement>("permission-menu"),
  agentControl: element<HTMLButtonElement>("agent-control"),
  agentControlValue: element<HTMLElement>("agent-control-value"),
  agentMenu: element<HTMLElement>("agent-menu"),
  modelControl: element<HTMLButtonElement>("model-control"),
  modelControlValue: element<HTMLElement>("model-control-value"),
  modelMenu: element<HTMLElement>("model-menu"),
  modelSubmenu: element<HTMLElement>("model-submenu"),
  composerMore: element<HTMLButtonElement>("composer-more"),
  composerCollapse: element<HTMLButtonElement>("composer-collapse"),
  run: element<HTMLButtonElement>("run"),
  queuedTurn: element<HTMLElement>("queued-turn"),
  problems: element<HTMLButtonElement>("problems"),
  resultSection: element<HTMLElement>("result-section"),
  resultBody: element<HTMLElement>("result-body"),
  result: element<HTMLElement>("result"),
  planToolbar: element<HTMLElement>("plan-toolbar"),
  planTarget: element<HTMLButtonElement>("plan-target"),
  planChoose: element<HTMLButtonElement>("plan-choose"),
  planTargetLabel: element<HTMLElement>("plan-target-label"),
  planStatus: element<HTMLElement>("plan-status"),
  planBuild: element<HTMLButtonElement>("plan-build"),
  planEdit: element<HTMLButtonElement>("plan-edit"),
  planDetach: element<HTMLButtonElement>("plan-detach"),
  attachmentBar: element<HTMLElement>("attachment-bar")
};

const browser = new ConversationBrowser();
const drafts = new ComposerDraftStore();
const pendingComposerDrafts = new Set<string>();
const collapsedInteractions = new Set<string>();
const pendingInteractionDrafts = new Map<string, UiFormAnswers>();
const DRAFT_SAVE_INTERVAL_MS = 500;
let draftSaveTimer: number | undefined;
const queuedTurns = new QueuedTurns();
const steerableTurns = new Set<string>();
const isMac = navigator.platform.startsWith("Mac");
const sendingInstructions = new Map<string, string>();
const queueErrors = new Map<string, string>();
/** The user-owned acceptance list each conversation has stored. The host owns it:
 * this cache only mirrors `planProgress`, so a toggle the host rejects cannot stay
 * visible in the panel. */
const planAcceptanceBySession = new Map<string, { path: string; items: PlanAcceptanceItem[] }>();
/** What produced a visible turn's plan label, kept so an acceptance toggle can
 * recompute the label without re-parsing the stored turn. */
const planLabelStates = new WeakMap<OutputTurnElements, {
  sessionId: string | undefined;
  events: readonly AgentStreamEvent[];
  error?: string;
  outcome?: PlanExecutionOutcome;
}>();
/** The turn the turn-stepping controls treat as current. It follows explicit
 * navigation or an expansion the reader performs, and falls back to the active
 * turn after a conversation is rebuilt. */
let turnAnchorId: string | undefined;
/** Codicons has no double-chevron glyph, so the transcript ends stack two: the
 * pair marks "all the way", one chevron is a single turn. */
const jumpAdapter = domUiAdapter(document);
const jumpToLatest = renderUiButton(jumpAdapter, ui.Button({
  action: "latest", icon: "chevron-down", iconOnly: true, label: "Jump to latest output"
}), { class: "stream-jump-latest" }, [TraceIcon(jumpAdapter, "chevron-down"), TraceIcon(jumpAdapter, "chevron-down")]);
const jumpToTop = renderUiButton(jumpAdapter, ui.Button({
  action: "top", icon: "chevron-up", iconOnly: true, label: "Jump to top"
}), { class: "stream-jump-top" }, [TraceIcon(jumpAdapter, "chevron-up"), TraceIcon(jumpAdapter, "chevron-up")]);
const jumpToPrevTurn = renderUiButton(jumpAdapter, ui.Button({ action: "previous", icon: "chevron-up", iconOnly: true, label: "Jump to previous turn" }), { class: "stream-jump-prev-turn" });
const jumpToNextTurn = renderUiButton(jumpAdapter, ui.Button({ action: "next", icon: "chevron-down", iconOnly: true, label: "Jump to next turn" }), { class: "stream-jump-next-turn" });
const scroll = new OutputScrollController({
  viewport: { body: elements.resultBody, section: elements.resultSection },
  conversation: { activeId: () => browser.activeId, renderedId: () => browser.renderedId },
  canFollow: () => resultFollowAllowed(),
  currentTurn: () => navigationTurn(),
  adjacentTurn: (offset) => neighboringTurn(offset),
  activateTurn: (turn) => activateNavigationTurn(turn)
});
// Keep the controls in the result panel's viewport layer instead of inside the
// scrollable output. This keeps them visible while the reader inspects history.
elements.resultSection.append(jumpToTop);
elements.resultSection.append(jumpToPrevTurn);
elements.resultSection.append(jumpToNextTurn);
elements.resultSection.append(jumpToLatest);
if (typeof ResizeObserver === "function") {
  // A following reader expects the newest output to stay in view when the
  // composer grows or the panel is maximized under the same conversation. The
  // result itself is observed as well: streamed Markdown, fonts, and hydrated
  // disclosures can grow the scrollHeight without changing the scroll port's
  // own size.
  const syncResultLayout = (): void => {
    scroll.measureLayout();
    pinResultToBottom();
  };
  const resultLayoutObserver = new ResizeObserver(syncResultLayout);
  resultLayoutObserver.observe(elements.resultBody);
  resultLayoutObserver.observe(elements.result);
}
// Console surface for the scroll port: `dextScrollWatch = true` logs a
// measurement on every scroll/layout pass and `dextScrollReport()` returns one
// on demand, naming whatever makes the range disagree with what it paints.
installResultScrollProbe({ body: elements.resultBody, result: elements.result });

let confirming = false;

const clipboard = new ClipboardClient((request) => vscode.postMessage(request));
const fileSearch = new FileSearchClient((request) => vscode.postMessage(request));
const fileDrop = new FileDropClient((request) => vscode.postMessage(request));
let executing = false;
let stopping = false;
let activeTurnId: string | undefined;
// The turn id alone is not enough when a history command activates another
// conversation while the previous tab is still running. Keep the session
// owner so a live row can never leak into the newly activated conversation.
let activeExecutionSessionId: string | undefined;
let hasErrors = false;
let problemCounts = { errors: 0, warnings: 0 };
let inputKind: "empty" | "workflow" | "invalid" = "empty";
type InputMode = "agent" | "ask" | "plan" | "code";
let inputMode: InputMode = "agent";
let activePlanPath: string | undefined;
let planStatus: "new" | "active" | "running" | "completed" | "failed" = "new";
// A Build leaves the composer before the host starts a turn: it re-reads the plan
// first. Remember whose build is
// still being prepared, so the wait survives a re-render (including a tab
// switch) instead of turning back into a clickable Build.
const pendingBuilds = new Map<string, string>();
type AgentPermission = "workspace-write" | "full-access";
const PERMISSION_LABEL: Record<AgentPermission, string> = {
  "workspace-write": "Workspace write",
  "full-access": "Full access"
};
const PERMISSION_ICON: Record<AgentPermission, string> = {
  "workspace-write": "codicon-edit",
  "full-access": "codicon-unlock"
};
let agentPermission: AgentPermission = "workspace-write";
type ResourceSource = "describe" | "import";
let resourceSource: ResourceSource = "describe";
let resourceSourceKey = "";
let sidebarState: SidebarState | undefined;
let lastSidebarState: SidebarState | undefined;
// The theme is independent of the active conversation. Keep a compact signature so switching tabs
// only updates the composer controls instead of rebuilding the document styles again.
let renderedThemeKey: string | undefined;
const resourceSessions = new Map<string, ResourceSession>();
const resourcePending = new Set<string>();
const resourceErrors = new Map<string, string>();
function activeResource(): ResourceSession | undefined { return resourceSessions.get(browser.activeId ?? ""); }
let restoringDraft = false;
const runningConversationIds = new Set<string>();
let agentStream: HTMLElement | undefined;
let agentProgress: { element: HTMLElement; label: string } | undefined;
let agentTokenUsage: AgentTokenUsage | undefined;
let pendingAgentEventBatches: Array<{ sessionId: string; events: AgentStreamEvent[] }> = [];
let agentEventBatchFrame: number | undefined;
let pendingAgentInputFocus: Extract<WebviewResponse, { type: "focusAgentInput" }> | undefined;
const attachments = new ImageAttachments({
  bar: elements.attachmentBar,
  post: (message) => vscode.postMessage(message),
  removeReference: (relativePath) => composer().removeFileReference(relativePath),
  onChanged: () => persistComposerDraft()
});
type PastedAttachment = Extract<WebviewResponse, { type: "imageAttachment" }>;
const pendingAttachments = new Map<number, {
  resolve(attachment: PastedAttachment): void;
  reject(error: Error): void;
}>();
let nextAttachmentId = 0;
function readImageData(file: File): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the pasted file."));
    reader.onload = () => {
      if (typeof reader.result !== "string") { reject(new Error("Could not read the pasted file.")); return; }
      const comma = reader.result.indexOf(",");
      resolve({ data: reader.result.slice(comma + 1), mimeType: reader.result.slice(5, reader.result.indexOf(";")) });
    };
    reader.readAsDataURL(file);
  });
}
async function storePastedAttachment(file: File): Promise<PastedAttachment> {
  if (file.type.startsWith("video/") && file.size > MAX_PASTED_VIDEO_BYTES) {
    throw new Error("A pasted video must be " + MAX_PASTED_VIDEO_BYTES / (1024 * 1024) + " MB or smaller. Drop the file instead.");
  }
  const image = await readImageData(file);
  return new Promise((resolve, reject) => {
    const requestId = ++nextAttachmentId;
    pendingAttachments.set(requestId, { resolve, reject });
    vscode.postMessage({ type: "pasteImage", requestId, ...image });
  });
}

const referenceFocus = new ReferenceEditorFocus();
let queueEditor: { sessionId: string; field: ReferenceField } | undefined;
const referenceServices = {
  clipboard,
  focusTracker: referenceFocus,
  attach: storePastedAttachment,
  onOpenReference: openInputReference,
  onError: renderError
};

function createReferenceField(options: InteractionReferenceFieldOptions): ReferenceField {
  return new ReferenceField({
    ...referenceServices, resolveDroppedFiles: paths => fileDrop.resolve(paths, true)
  }, options);
}

document.addEventListener("focusin", event => {
  if (event.target instanceof HTMLInputElement && event.target.type === "password") referenceFocus.reset();
});

function createTurnQuestions(turnId: string, sessionId: string | undefined): AgentInputView {
  return new AgentInputView((requestId, answers) => {
    if (sessionId) vscode.postMessage({ type: "agentInputResponse", sessionId, turnId, requestId, answers });
  }, (state, response) => vscode.postMessage({ type: "uiResponse", sessionId: state.sessionId, turnId: state.turnId, requestId: state.requestId, response,
    ...(state.revision === undefined ? {} : { revision: state.revision }) }),
  `${sessionId}:${turnId}`, {
    collapsed: collapsedInteractions,
    get: (key) => pendingInteractionDrafts.get(key) ?? vscode.getState()?.interactionDrafts?.[key],
    set: (key, draft) => {
      pendingInteractionDrafts.delete(key);
      pendingInteractionDrafts.set(key, draft);
      scheduleDraftSave();
    }
  }, createReferenceField);
}

const transcript = new TranscriptView({
  document,
  result: elements.result,
  activeSessionId: () => browser.activeId,
  isExecuting: () => executing,
  activeTurnId: () => activeTurnId,
  activeExecutionSessionId: () => activeExecutionSessionId,
  copyInput: (source) => { void clipboard.write(source); },
  copyLive: copyButtonFrom,
  edit: (source) => composer().setValue(source),
  openInput: () => composer().focus(),
  retryTurn: (sessionId, turnId) => vscode.postMessage({ type: "retryTurn", sessionId, turnId }),
  compactFork: message => vscode.postMessage(message),
  forkFromTurn: (sessionId, turnId) => vscode.postMessage({ type: "forkFromTurn", sessionId, turnId }),
  addTurnToInput: (sessionId, turnId) => vscode.postMessage({ type: "addTurnToDext", sessionId, turnId }),
  copyTurn: (sessionId, turnId) => vscode.postMessage({ type: "copyTurn", sessionId, turnId }),
  deleteTurn: (sessionId, turnId) => vscode.postMessage({ type: "deleteTurn", sessionId, turnId }),
  openSpill: (sessionId, turnId, line) => vscode.postMessage({ type: "openSpillFile", sessionId, turnId, line }),
  openTurnDiff: (sessionId, turnId, path) =>
    vscode.postMessage({ type: "openTurnDiff", sessionId, turnId, ...(path ? { path } : {}) }),
  addTurnChangeToInput: (sessionId, turnId, path) =>
    vscode.postMessage({ type: "addTurnChangeToInput", sessionId, turnId, path }),
  createTodos: () => new AgentTodoView((itemId, checked) => {
    // Only one plan's acceptance is cached per conversation, and only its owner
    // row renders checkboxes, so this path is what the click belongs to.
    const sessionId = browser.activeId;
    const planPath = sessionId ? planAcceptanceBySession.get(sessionId)?.path : undefined;
    if (!sessionId || !planPath) return;
    vscode.postMessage({ type: "togglePlanAcceptance", planPath, itemId, checked });
  }),
  createQuestions: (turnId, sessionId) => createTurnQuestions(turnId, sessionId),
  openFileReference: (reference, turnId, sessionId = browser.activeId) => postFileReference(reference, sessionId, turnId),
  colorizeSource: (pre) => colorizeSource(pre)
});

const trace = new AgentTraceView({
  document,
  colorizeCode: (root) => colorizeCodeBlocks(root),
  codeBlock: (text) => codeBlock(text),
  panel: () => agentStreamPanel(),
  updateProgress: (label) => updateAgentProgress(label),
  revealResult: () => elements.resultSection.classList.remove("hidden"),
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => cancelAnimationFrame(handle)
});

// Keep the rendered DOM for recently visited conversations. Rebuilding a
// long conversation means reparsing every process event and rerendering every
// diff, which made an ordinary tab switch scale with conversation size.
type EarlierTurns = { session: SidebarHistorySession; remaining: number };
let earlierTurns: EarlierTurns | undefined;
const positions = new ConversationPositions({
  viewport: elements.resultBody, rows: elements.result,
  sessionId: () => browser.activeId, expanded: navigationTurn,
  reveal: revealTurn, expand: expandTurn, hold: () => scroll.holdPosition()
});
const conversationFind = createConversationFind({
  panel: elements.resultSection,
  search: (sessionId, query) => vscode.postMessage({ type: "findConversation", sessionId, query }),
  reveal: id => {
    positions.record();
    const row = revealTurn(id);
    if (row) {
      scroll.holdPosition();
      expandTurn(row);
      row.scrollIntoView({ block: "start" });
    }
    return row;
  }
});

type CachedConversationViewState = {
  earlier?: EarlierTurns;
  nodes: Node[];
  turns: Map<string, OutputTurnElements>;
  pendingAgentItems: HTMLElement[];
  activeTurnId?: string;
  signature: string;
};
const conversationViewCache = new ConversationViewStore<CachedConversationViewState>();

function cacheRenderedConversation(): void {
  if (!browser.renderedId || !browser.renderedSignature) return;
  // A running turn is represented by a live, non-persisted output row and
  // its process events are replayed when the tab becomes active again. Do
  // not cache that transient DOM or those events would be appended twice.
  // The tab strip can lag the first request. Never cache live controls even in that gap.
  if (runningConversationIds.has(browser.renderedId) || [...transcript.values()].some(turn => turn.mountedBody?.questions.hasControls)) {
    conversationViewCache.delete(browser.renderedId);
    transcript.releaseControls();
    elements.result.replaceChildren();
    return;
  }
  // Do not synchronously Markdown-render a potentially large trace from the
  // pointerdown handler. Keep the dirty items with the detached nodes and
  // render them after that conversation is restored.
  const pendingAgentItems = trace.takePendingItems();
  const activeTurnId = transcript.active?.disclosure.dataset.turnId;
  conversationViewCache.put(browser.renderedId, {
    nodes: [...elements.result.childNodes],
    turns: new Map(transcript.entries()),
    pendingAgentItems,
    ...(earlierTurns ? { earlier: earlierTurns } : {}),
    ...(activeTurnId ? { activeTurnId } : {}),
    signature: browser.renderedSignature
  });
  for (const turn of transcript.values()) turn.mountedBody?.questions.suspend();
  elements.result.replaceChildren();
}

/**
 * End the currently displayed conversation before asking the extension host
 * for another one.  Selection is local and synchronous, whereas an IPC
 * response (or a cold DOM rebuild) can take several frames.  Leaving the old
 * nodes in place during that gap makes a slow switch look like the newly
 * selected tab is lagging behind.  An empty result viewport is an honest
 * loading state and lets the browser paint the selection change immediately.
 */
function clearVisibleConversation(keepView = true): void {
  browser.renderGeneration += 1;
  pendingAgentInputFocus = undefined;
  scroll.beginSwitch();
  if (keepView) cacheRenderedConversation();
  earlierTurns = undefined;
  resetAgentTrace();
  clearInputError();
  elements.result.replaceChildren();
  transcript.clear();
  transcript.active = undefined;
  turnAnchorId = undefined;
  browser.clearRendered();
  elements.resultBody.dataset.loading = "true";
  elements.resultBody.setAttribute("aria-busy", "true");
}

function finishConversationLoading(): void {
  delete elements.resultBody.dataset.loading;
  elements.resultBody.setAttribute("aria-busy", "false");
  focusPendingAgentInput();
}

function focusPendingAgentInput(): void {
  const target = pendingAgentInputFocus;
  if (!target || elements.resultBody.dataset.loading) return;
  // The transcript must be visible and the composer draft must have restored
  // its focus before we hand focus to the requested card.
  requestAnimationFrame(() => {
    if (target !== pendingAgentInputFocus || target.sessionId !== browser.activeId || elements.resultBody.dataset.loading) return;
    pendingAgentInputFocus = undefined;
    flushAgentEventBatches();
    const turn = transcript.get(target.turnId);
    if (!turn) return;
    turn.hydrate?.();
    turn.disclosure.open = true;
    if (turn.ensureBody().questions.focusRequest(target.kind, target.requestId)) scroll.setFollowing(false);
  });
}

function restoreCachedAgentRenders(cached: CachedConversationViewState): void {
  refreshSourceColors(elements.result);
  transcript.setProcessFilter(document.body.hasAttribute("data-process-text-only"));
  for (const turn of cached.turns.values()) {
    if (turn.disclosure.open && turn.disclosure.dataset.awaitingStoredTurn) turn.hydrate?.();
  }
  for (const item of cached.pendingAgentItems) {
    if (item.isConnected) trace.scheduleMessageRender(item);
  }
  cached.pendingAgentItems = [];
}

let editor: DextCodeEditor | undefined;
function composerSource(): string {
  return editor?.source ?? (browser.activeId ? drafts.draft(browser.activeId)?.source : undefined) ?? "";
}

function composer(): DextCodeEditor {
  if (editor) return editor;
  editor = new DextCodeEditor({
    initialMode: inputMode === "code" ? "code" : "chat",
    parent: elements.codeEditor,
    workerUri: document.querySelector<HTMLMetaElement>('meta[name="dext-editor-worker"]')!.content,
    dropTarget: elements.inputShell,
    ...referenceServices,
    onAttachment: image => attachments.add(image.relativePath, image.webviewUri, image.name),
    files: fileSearch,
    resolveDroppedFiles: (paths) => fileDrop.resolve(paths),
    onRun: run,
    onDiagnosticsChanged(counts) {
      if (counts.errors === problemCounts.errors && counts.warnings === problemCounts.warnings) return;
      problemCounts = counts;
      hasErrors = counts.errors > 0;
      updateRunState();
    },
    onInputKindChanged(kind) {
      if (inputKind === kind) return;
      inputKind = kind;
      updateSendButton(composerSource());
    },
    onSourceChanged() {
      if (!elements.inputError.hidden) clearInputError();
      const source = composerSource();
      persistComposerDraft(source);
      updateSendButton(source);
    },
    // The host pushes the types too; asking means a Webview that missed that message
    // still gets a working editor instead of one that silently completes nothing.
    requestComposerTypes: () => vscode.postMessage({ type: "composerTypes" }),
    reportComposerTypes: (counts) => vscode.postMessage({ type: "composerTypesApplied", ...counts })
  });
  editor.setPlaceholder(composerPlaceholder(activeResource()));
  if (sidebarState) editor.applyTheme(sidebarState.theme);
  if (sidebarState?.settings) editor.setSubmitOnEnter(sidebarState.settings.submitOnEnter);
  elements.codeEditor.removeAttribute("tabindex");
  const initialDraft = browser.activeId && drafts.draft(browser.activeId)?.source;
  if (initialDraft) {
    restoringDraft = true;
    try { editor.restoreDraft(initialDraft); }
    finally { restoringDraft = false; }
  }
  return editor;
}

// A click or keyboard focus before the initial session paint mounts the real input immediately.
elements.codeEditor.addEventListener("pointerdown", (event) => {
  if (editor || event.button !== 0) return;
  event.preventDefault();
  if (!document.hasFocus()) window.focus();
  composer().focus();
}, { capture: true });
elements.codeEditor.addEventListener("focus", () => composer().focus(), { once: true });

registerSlashCommandProvider(() => ({
  commands: sidebarState?.skillCommands ?? [],
  selectedSkillIds: sidebarState?.agentSelection.skills ?? []
}));

function openInputReference(reference: ContextReferenceOccurrence): void {
  if (reference.kind === "file") {
    postFileReference(reference.payload, browser.activeId);
  }
}

function postFileReference(reference: string, sessionId?: string, turnId?: string): void {
  vscode.postMessage({ type: "openFileReference", reference, ...(sessionId ? { sessionId } : {}), ...(turnId ? { turnId } : {}) });
}

/** Open output links through the host, since Webview CSP prevents navigation. */
function openOutputLink(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  const link = target?.closest<HTMLAnchorElement>("a[href]");
  if (!link || !elements.result.contains(link)) return;
  const href = link.getAttribute("href") ?? "";
  const reference = outputLinkReference(href);
  const externalUrl = reference ? undefined : outputExternalLink(href);
  if (!reference && !externalUrl) return;
  event.preventDefault();
  event.stopPropagation();
  if (reference) {
    const turnId = link.closest<HTMLElement>(".output-turn")?.dataset.turnId;
    postFileReference(reference, browser.activeId, turnId);
  } else if (externalUrl) {
    vscode.postMessage({ type: "openExternalLink", url: externalUrl });
  }
}

function composerSelectionLocked(): boolean {
  return executing || runningConversationIds.has(browser.activeId ?? "") || resourcePending.has(browser.activeId ?? "");
}

/** A preset that runs outside the Harness sandbox needs Full access on every
 * writable turn. Read-only turns substitute a confined preset, so only the turns
 * that apply the selection as-is are blocked. */
function fullAccessPresetRestriction(writableTurn: boolean): string | undefined {
  const selection = sidebarState?.agentSelection;
  // An unset preset blocks the turn when the Harness default it will run as does.
  const profile = sidebarState?.agentProfiles.find(item => item.id === selection?.profileId);
  const presetId = selectedPreset(profile?.provider, selection?.agentPreset);
  const preset = profile?.presets?.find(item => item.id === presetId);
  if (!preset || !writableTurn) return undefined;
  return preset.error ?? (preset.requiresFullAccess && agentPermission !== "full-access"
    ? "This preset requires Full access in Agent or Plan mode." : undefined);
}

function updateSendButton(source: string): void {
  const resource = activeResource();
  const codeMode = !resource && inputMode === "code";
  // Agent and Code send a writable turn, so they apply the preset as-is. Ask and
  // Plan's Send are read-only and substitute a confined preset instead.
  const presetRestriction = fullAccessPresetRestriction(inputMode === "agent" || codeMode);
  const importing = pristineNewSkill(resource) && resourceSource === "import";
  const trimmed = source.trim();
  const invalidImport = importing && !looksLikeGithubUrl(trimmed);
  const disabled = executing
    ? stopping || !activeTurnId
    : resourcePending.has(browser.activeId ?? "") || !trimmed || Boolean(presetRestriction) || (codeMode && (hasErrors || inputKind === "invalid")) || invalidImport;
  const creating = resource && !resource.target && resource.type !== "mcp" && resource.origin !== "import";
  const label = executing ? (stopping ? "Stopping" : "Stop") : importing ? "Import" : creating ? "Generate and create" : codeMode ? "Run" : "Send";
  const title = !executing && (invalidImport ? "Paste a public GitHub URL" : presetRestriction) || label;
  syncButton(elements.run, ui.Button({
    action: "run", label, description: title, disabled, iconOnly: true,
    icon: executing ? "debug-stop" : codeMode ? "play" : "arrow-up"
  }));
}

function updateRunState(): void {
  const selectionLocked = composerSelectionLocked();
  for (const control of [elements.modeControl, elements.permissionControl, elements.agentControl, elements.modelControl]) {
    control.disabled = selectionLocked;
  }
  elements.rulesControl.disabled = selectionLocked || sidebarState?.skillsEnabled === false;
  elements.skillsControl.disabled = selectionLocked || sidebarState?.skillsEnabled === false;
  for (const menu of [elements.modeMenu, elements.permissionMenu, elements.agentMenu, elements.modelMenu, elements.modelSubmenu]) {
    for (const button of menu.querySelectorAll<HTMLButtonElement>("button")) button.disabled = selectionLocked || button.dataset.presetDisabled === "true" || button.dataset.permissionDisabled === "true";
  }
  if (selectionLocked) closeComposerMenus();
  const resource = activeResource();
  const codeMode = !resource && inputMode === "code";
  elements.inputSection.dataset.mode = resource ? "resource" : inputMode;
  if (resource) elements.inputSection.dataset.resourceType = resource.type;
  else delete elements.inputSection.dataset.resourceType;
  updateSendButton(composerSource());
  elements.run.classList.toggle("stopping", stopping);
  elements.run.classList.toggle("executing", executing);
  for (const [turnId, turn] of transcript.entries()) {
    const running = executing && turnId === activeTurnId && activeExecutionSessionId === browser.activeId;
    // The spinner replaces the chevron in the leading slot while it runs, so the
    // row is identifiable in the collapsed list without widening the gutter.
    turn.setRunning(running);
  }
  const parts = [
    problemCounts.errors ? `${problemCounts.errors} error${problemCounts.errors === 1 ? "" : "s"}` : "",
    problemCounts.warnings ? `${problemCounts.warnings} warning${problemCounts.warnings === 1 ? "" : "s"}` : ""
  ].filter(Boolean);
  elements.problems.textContent = parts.join(" · ") || "No problems";
  elements.problems.disabled = !codeMode || parts.length === 0;
  elements.problems.classList.toggle("has-problems", codeMode && parts.length > 0);
  elements.problems.classList.toggle("hidden", !codeMode);
  elements.inputShell.classList.toggle("conversation-mode", !codeMode);
  renderPlanToolbar();
  renderResourceToolbar();
  syncTurnActions();
}

/** One line per mode (and per resource draft) saying what the composer accepts. */
function composerPlaceholder(resource: ResourceSession | undefined): string {
  // The run button is Stop while a turn runs, so the composer has to say the
  // next message waits rather than looking ready to send.
  if (executing) {
    if (stopping) return "Stopping…";
    const queueKey = sidebarState?.settings?.submitOnEnter === false ? (isMac ? "⌘Enter" : "Ctrl+Enter") : "Enter";
    const steerKey = isMac ? "⌘⇧Enter" : "Ctrl+Shift+Enter";
    return canSteer() && inputMode !== "code"
      ? queueKey + " to queue · " + steerKey + " to steer"
      : "Working… " + queueKey + " queues next, Stop cancels";
  }
  if (resource) {
    return pristineNewSkill(resource) && resourceSource === "import"
      ? "Paste a GitHub URL"
      : resource.target ? `Describe changes to ${resource.target.name}…` : `Describe the ${RESOURCE_LABELS[resource.type]} to create…`;
  }
  if (inputMode === "plan") return activePlanPath ? "Describe changes to the selected plan…" : "Describe a new plan…";
  if (inputMode === "ask" && activePlanPath) return "Ask about the selected plan…";
  if (inputMode === "code") return "Write code to run…";
  return inputMode === "ask" ? "Ask a question, / for skills" : "Describe a task, / for skills";
}

function renderPlanToolbar(): void {
  editor?.setPlaceholder(composerPlaceholder(activeResource()));
  renderPlanToolbarView({
    document,
    elements: {
      toolbar: elements.planToolbar,
      target: elements.planTarget,
      choose: elements.planChoose,
      targetLabel: elements.planTargetLabel,
      status: elements.planStatus,
      build: elements.planBuild,
      edit: elements.planEdit,
      detach: elements.planDetach
    },
    hasResource: () => Boolean(activeResource()),
    inputMode: () => inputMode,
    activePlanPath: () => activePlanPath,
    planStatus: () => planStatus,
    executing: () => executing,
    stopping: () => stopping,
    activeTurnId: () => activeTurnId,
    buildRestriction: () => fullAccessPresetRestriction(true),
    preparingBuild: () => Boolean(activePlanPath) && !executing
      && (planStatus === "running"
        // The host reports its own state for this plan; the local wait only covers
        // the time before the first of those messages arrives.
        || (planStatus === "active" && pendingBuilds.get(browser.activeId ?? "") === activePlanPath)),
    onResourceActive: renderResourceToolbar
  });
}

function stopExecution(): void {
  if (!activeTurnId || stopping) return;
  stopping = true;
  vscode.postMessage({ type: "stopExecution", turnId: activeTurnId });
  updateRunState();
  renderQueuedTurn();
}

function canSteer(): boolean {
  return executing && !stopping && activeExecutionSessionId === browser.activeId
    && !!activeTurnId && steerableTurns.has(activeTurnId);
}

function steerDraft(): void {
  const sessionId = browser.activeId;
  const source = composerSource();
  if (!sessionId || !activeTurnId || !canSteer() || !source.trim()
    || sendingInstructions.has(activeTurnId) || queuedTurns.pending(sessionId)) return;
  sendingInstructions.set(activeTurnId, source);
  clearInputError();
  renderQueuedTurn();
  vscode.postMessage({ type: "steer", sessionId, turnId: activeTurnId, source });
}

function queuedSteerButton(sessionId: string, index: number): HTMLButtonElement {
  const busy = queuedTurns.steeringIndex(sessionId) === index;
  const button = renderUiButton(domUiAdapter(document), ui.Button({
    action: "steer", icon: "reply", iconOnly: true, loading: busy,
    label: busy ? "Sending instruction…" : "Steer the running turn",
    disabled: queuedTurns.pending(sessionId) || !activeTurnId || sendingInstructions.has(activeTurnId)
  }), { class: "icon-button queued-steer", "aria-busy": String(busy) }) as HTMLButtonElement;
  button.onclick = () => {
    if (!activeTurnId || !canSteer() || sendingInstructions.has(activeTurnId)) return;
    const turn = queuedTurns.steer(sessionId, index, activeTurnId);
    if (!turn) return;
    queueErrors.delete(sessionId);
    persistQueuedTurns();
    renderQueuedTurn();
    vscode.postMessage({ type: "steer", sessionId, turnId: activeTurnId, source: turn.source });
  };
  return button;
}

function renderQueuedTurn(): void {
  const id = browser.activeId ?? "";
  const list = queuedTurns.list(id);
  const panel = elements.queuedTurn;
  if (queueEditor) {
    if (queueEditor.sessionId === id && list.length && queueEditor.field.element.isConnected) return;
    queuedTurns.pause(queueEditor.sessionId);
    queueEditor.field.disable();
    queueEditor = undefined;
    persistQueuedTurns();
  }
  panel.hidden = !list.length;
  if (!list.length) {
    panel.replaceChildren();
    return;
  }
  const refresh = () => {
    panel.replaceChildren();
    persistQueuedTurns();
    renderQueuedTurn();
  };
  const adapter = domUiAdapter(document);
  const pending = queuedTurns.pending(id);
  const action = (label: string, icon: string, click: () => void): HTMLButtonElement => {
    const button = renderUiButton(adapter, ui.Button({ action: icon, icon, label, iconOnly: true, disabled: pending }), {
      class: "icon-button", "data-destructive": icon === "trash" || icon === "clear-all"
    }) as HTMLButtonElement;
    button.onclick = click;
    return button;
  };
  const title = adapter.element("span", { class: "queued-turn-label" }, [
    (queuedTurns.isPaused(id) ? "Queue paused" : "Queued") + " · " + list.length
  ]);
  const header = Toolbar(adapter, "Queue controls", { class: "queued-row" }, [title]);
  if (queuedTurns.isPaused(id)) {
    header.append(action("Resume queue", "play", () => {
      queueErrors.delete(id);
      queuedTurns.resume(id);
      refresh();
      flushQueuedTurn();
    }));
  } else header.append(action("Pause queue", "debug-pause", () => { queuedTurns.pause(id); refresh(); }));
  header.append(action("Clear queue", "clear-all", () => {
    queuedTurns.delete(id);
    queueErrors.delete(id);
    refresh();
  }));
  panel.replaceChildren(header);
  const error = queueErrors.get(id);
  if (error) panel.append(Alert(adapter, error, { class: "queued-error" }, "div"));
  let dragged = -1;
  list.forEach((turn, index) => {
    const row = adapter.element("div", {
      class: "queued-row queued-message", draggable: String(list.length > 1 && !pending)
    }, []);
    if (list.length > 1) {
      row.append(adapter.element("span", { class: "queued-grip", title: "Drag to reorder", "aria-hidden": "true" }, []));
    }
    row.ondragstart = event => {
      dragged = index;
      event.dataTransfer?.setData("application/x-dext-queue", String(index));
    };
    row.ondragover = event => { if (dragged >= 0) event.preventDefault(); };
    row.ondragend = () => { dragged = -1; };
    row.ondrop = event => {
      if (dragged < 0) return;
      event.preventDefault();
      event.stopPropagation();
      queuedTurns.move(id, dragged, index);
      refresh();
    };
    const label = adapter.element("span", {
      class: "queued-turn-label",
      title: [turn.mode, turn.queuedAgent?.profileId, turn.queuedAgent?.model, turn.source].filter(Boolean).join(" · ")
    }, inputReferenceDisplayParts(turn.source).map(queuedTurnPreview));
    row.append(label);
    const tools = Toolbar(adapter, `Queued message ${index + 1} actions`, { class: "queued-tools" }, [], "span");
    if (canSteer() && turn.mode !== "code" && !turn.resourceSource) tools.append(queuedSteerButton(id, index));
    tools.append(action("Edit queued message", "edit", () => {
      title.textContent = "Editing queued message";
      for (const button of panel.querySelectorAll("button")) button.disabled = true;
      const finishEdit = () => {
        queueEditor = undefined;
        input.disable();
        refresh();
        flushQueuedTurn();
      };
      const saveButton = action("Save", "check", () => {
        const source = input.value().trim();
        if (!source) return;
        turn.source = source;
        finishEdit();
      });
      const input = createReferenceField({
        ariaLabel: "Edit queued message", value: turn.source, required: true, multiline: true,
        onChange: () => { saveButton.disabled = !input.value().trim(); }
      });
      queueEditor = { sessionId: id, field: input };
      persistQueuedTurns();
      for (const item of panel.querySelectorAll<HTMLElement>(".queued-row")) item.draggable = false;
      row.replaceChildren(input.element, saveButton, action("Cancel", "close", finishEdit));
      row.scrollIntoView({ block: "nearest" });
      input.focus();
    }), action("Withdraw queued message", "trash", () => {
      queuedTurns.remove(id, index);
      queueErrors.delete(id);
      refresh();
    }));
    row.append(tools);
    panel.append(row);
  });
}

/** The queued preview names a reference the way the turn's own prompt chip does,
 * not as the @path it is stored as. */
function queuedTurnPreview(part: InputReferenceDisplayPart): HTMLElement | string {
  if (part.kind === "text") return part.value.replace(/\s+/g, " ");
  const { reference } = part;
  return createFileReferenceChip({
    document,
    ...fileReferenceChipDescriptor(contextReferenceLabel(reference), reference.payload),
    icon: contextReferenceIcon(reference),
    ...(reference.kind === "file" ? { onOpen: () => openInputReference(reference) } : {})
  });
}

function persistQueuedTurns(): void {
  const pausedQueues = queuedTurns.pausedIds();
  // A reload abandons the edit; leave the original message queued for review.
  if (queueEditor && !pausedQueues.includes(queueEditor.sessionId)) pausedQueues.push(queueEditor.sessionId);
  vscode.setState({ ...vscode.getState(), queuedTurns: queuedTurns.toRecord(), pausedQueues });
}

/** One payload builder for Send and Queue, so a queued message carries the same
 * mode, plan target and import intent it would have sent. */
function nextTurn(source: string): QueuedTurn {
  if (pristineNewSkill(activeResource()) && resourceSource === "import") {
    return { mode: "ask", source, resourceSource: "import" };
  }
  if (inputMode === "plan" && activePlanPath) return { mode: inputMode, source, planPath: activePlanPath };
  return { mode: inputMode, source };
}

function queuedTurnBlocked(): boolean {
  return pristineNewSkill(activeResource()) && resourceSource === "import" && !looksLikeGithubUrl(composerSource().trim());
}

function queueTurn(): void {
  const sessionId = browser.activeId;
  if (!sessionId || !composerSource().trim() || sendingInstructions.get(activeTurnId ?? "") === composerSource() || queuedTurnBlocked()) return;
  clearInputError();
  const turn = nextTurn(composerSource().trim());
  const selection = sidebarState?.agentSelection;
  if (selection) turn.queuedAgent = {
    profileId: selection.profileId ?? "", model: selection.model ?? "",
    reasoningEffort: selection.reasoningEffort ?? "", speed: selection.speed ?? "", serviceTier: selection.serviceTier ?? ""
  };
  queuedTurns.queue(sessionId, turn);
  clearSubmittedInput();
  persistQueuedTurns();
  renderQueuedTurn();
}

/** Sends the queued message once its conversation is idle. The message names
 * that conversation, so a background tab sends without being on screen. */
function flushQueuedTurn(): void {
  for (const sessionId of queuedTurns.sessions()) {
    if (queueEditor?.sessionId === sessionId) continue;
    if (runningConversationIds.has(sessionId) || (executing && activeExecutionSessionId === sessionId)) continue;
    const turn = queuedTurns.dispatch(sessionId);
    if (!turn) continue;
    persistQueuedTurns();
    renderQueuedTurn();
    vscode.postMessage({ type: "executeInput", sessionId, ...turn });
  }
}

function run(): void {
  if (executing) {
    queueTurn();
    return;
  }
  const source = composerSource().trim();
  if (!source || elements.run.disabled) return;
  if (queuedTurnBlocked()) return;
  clearInputError();
  vscode.postMessage({ type: "executeInput", ...nextTurn(source) });
  clearSubmittedInput();
}

async function openConfirmationDialog(message: string, onConfirm: () => void): Promise<void> {
  if (confirming) return;
  confirming = true;
  try {
    closeComposerMenus();
    const result = await ui.show(ui.Dialog({
      title: "Confirm", children: [ui.Text({ text: message })],
      footer: [
        ui.Button({ action: "cancel", label: "Cancel" }),
        ui.Button({ action: "submit", label: "Confirm", variant: "primary" })
      ]
    }));
    if (result.status === "submitted" && result.action === "submit") onConfirm();
  } catch (error) {
    renderInputError(error);
  } finally {
    confirming = false;
  }
}

const mcp = new McpAssistantView({
  post: (message) => vscode.postMessage(message),
  beforeOpen: () => closeComposerMenus()
});

function sendResourceAction(type: "chooseResource" | "openResource" | "resourceFlow" | "undoResource" | "discardResource" | "saveResource"): void {
  if (!browser.activeId || composerSelectionLocked()) return;
  resourceErrors.delete(browser.activeId);
  clearInputError();
  resourcePending.add(browser.activeId);
  vscode.postMessage({ type, sessionId: browser.activeId });
  updateRunState();
}

function changeResourceOptions(resourceType: ResourceKind, scope: ResourceScope): void {
  const sessionId = browser.activeId;
  const resource = activeResource();
  if (!sessionId || !resource || composerSelectionLocked()) return;
  closeComposerMenus();
  const submit = (): void => {
    if (browser.activeId !== sessionId || activeResource() !== resource || composerSelectionLocked()) return;
    resourceErrors.delete(sessionId);
    resourcePending.add(sessionId);
    vscode.postMessage({ type: "resourceOptions", sessionId, resourceType, scope });
    updateRunState();
  };
  if (resourceType !== "mcp" && resourceType !== resource.type && resource.draft) {
    void openConfirmationDialog("Discard the current resource draft and change its type?", submit);
  } else submit();
}

function pristineNewSkill(resource: ResourceSession | undefined): resource is ResourceSession {
  return Boolean(resource && resource.type === "skill" && !resource.target && !resource.draft);
}

/** Describe | Import belongs to one new Skill. A different type, target, draft,
 * conversation or mode starts a new decision, so the toggle resets to Describe. */
function renderResourceSource(resource: ResourceSession | undefined): void {
  const key = [
    browser.activeId ?? "", inputMode, resource?.type ?? "", resource?.scope ?? "",
    resource?.target?.path ?? "", resource?.draft ? "draft" : "", pristineNewSkill(resource) ? "new" : ""
  ].join("|");
  if (key !== resourceSourceKey) {
    resourceSourceKey = key;
    resourceSource = "describe";
  }
  const visible = pristineNewSkill(resource);
  elements.resourceSourceToggle.hidden = !visible;
  for (const button of [elements.resourceSourceDescribe, elements.resourceSourceImport]) {
    const selected = button.dataset.resourceSource === resourceSource;
    setTabSelected(button, selected, "is-selected");
    button.disabled = composerSelectionLocked();
  }
  elements.inputSection.classList.toggle("resource-import", visible && resourceSource === "import");
}

function renderResourceControls(): void {
  const resource = activeResource();
  renderResourceSource(resource);
  elements.modeControl.querySelector(".composer-control-label")!.textContent = resource ? "Resource" : "Mode";
  elements.permissionControl.querySelector(".composer-control-label")!.textContent = resource ? "Save to" : "Permission";
  elements.modeControl.title = resource ? "Resource type" : "Mode";
  elements.permissionControl.title = resource ? resourceDirectory(resource.scope, resource.type) : "Permission";
  if (!resource) return;
  elements.modeControlValue.textContent = RESOURCE_LABELS[resource.type];
  elements.modeControlIcon.className = `codicon codicon-${RESOURCE_ICONS[resource.type]}`;
  elements.permissionMenuShell.hidden = false;
  elements.permissionControlValue.textContent = resource.scope === "project" ? "Project" : "Global";
  elements.permissionControlIcon.className = "codicon codicon-folder";
  elements.permissionControl.classList.remove("is-full-access");
  renderComposerMenu(elements.modeMenu, (Object.entries(RESOURCE_LABELS) as Array<[ResourceKind, string]>)
    .map(([type, label]) => [type, label, `codicon-${RESOURCE_ICONS[type]}`]), resource.type,
  (type) => changeResourceOptions(type as ResourceKind, resource.scope));
  const resourceKindKeys = (Object.keys(RESOURCE_LABELS) as ResourceKind[]);
  for (const [index, button] of Array.from(elements.modeMenu.querySelectorAll("button")).entries()) {
    button.dataset.resourceType = resourceKindKeys[index]!;
  }
  const scopes: ResourceScope[] = sidebarState?.resourceRoots?.project ? ["project", "global"] : ["global"];
  renderComposerMenu(elements.permissionMenu, scopes.map((scope) => [scope,
    `${resource.target && resource.scope !== scope ? "Save as · " : ""}${scope === "project" ? "Project" : "Global"}`, "codicon-folder"]), resource.scope,
    (scope) => changeResourceOptions(resource.type, scope as ResourceScope));
  for (const [index, button] of Array.from(elements.permissionMenu.querySelectorAll("button")).entries()) {
    const path = resourceDirectory(scopes[index]!, resource.type);
    button.title = path;
    const detail = domUiAdapter(document).element("small", { class: "resource-directory" }, [path]);
    button.querySelector("span")?.append(detail);
  }
}

function resourceDirectory(scope: ResourceScope, type: ResourceKind): string {
  return `${sidebarState?.resourceRoots?.[scope] ?? (scope === "project" ? ".dext" : ".dext-global")}/${RESOURCE_DIRECTORIES[type]}`;
}

function renderResourceToolbar(): void {
  const resource = activeResource();
  elements.resourceToolbar.hidden = !resource?.draft && !resource?.target && !resourceErrors.has(browser.activeId ?? "");
  if (!resource) return;
  const locked = composerSelectionLocked();
  const document = resource.draft ?? resource.target;
  const fileCount = 1 + (document?.files?.length ?? 0) + (document?.apiIndex ? 1 : 0);
  const label = document?.name ?? "New resource";
  elements.resourceTargetLabel.textContent = resource.draft ? `${resource.target ? "Diff" : "Draft"} · ${label}` : label;
  elements.resourceTarget.querySelector(".codicon")!.className = `codicon codicon-${RESOURCE_ICONS[resource.type]}`;
  elements.resourceTarget.title = resource.draft ? (resource.target ? "Review changes" : "Open draft files")
    : fileCount > 1 ? "Open resource files" : resource.target ? `${resourceDirectory(resource.scope, resource.type)}/${resource.target.path}` : "Select a resource";
  elements.resourceTarget.disabled = locked;
  elements.resourceChoose.disabled = locked;
  elements.resourceFlow.hidden = resource.type !== "api" || !resource.target || !!resource.draft;
  elements.resourceUndo.hidden = !resource.created || !!resource.draft;
  elements.resourceDiscard.hidden = !resource.draft;
  elements.resourceSave.hidden = !resource.draft;
  elements.resourceFlow.disabled = elements.resourceUndo.disabled = elements.resourceDiscard.disabled = locked;
  elements.resourceSave.disabled = locked || !resource.draft;
  elements.resourceSave.textContent = resource.target ? "Apply" : resource.origin === "import" ? "Install" : "Create";
  elements.resourceSave.setAttribute("aria-label", elements.resourceSave.textContent);
  elements.resourceTarget.setAttribute("aria-label", elements.resourceTargetLabel.textContent);
  elements.resourceStatus.dataset.state = resourceErrors.has(browser.activeId ?? "") ? "error" : !locked && !resource.draft && resource.saved ? "saved" : "idle";
  elements.resourceStatus.textContent = resourceErrors.get(browser.activeId ?? "") ?? (resourcePending.has(browser.activeId ?? "") ? "Working…" : executing ? "Generating…" : resource.draft ? "Pending" : resource.created ? "Created" : resource.saved ? "Saved" : resource.target ? "Editing" : "New resource");
  if (fileCount > 1 && !resourceErrors.has(browser.activeId ?? "")) elements.resourceStatus.textContent += ` · ${fileCount} files`;
}

/** Applies the editor theme and Dext token styles to the sidebar document. */
function applySidebarTheme(state: SidebarState): void {
  setEditorTokenTheme(state.theme);
  editor?.refreshLanguageState();
}

// The host-level appearance bundle writes `data-dext-theme` before dispatching
// this. Monaco and already-rendered Mermaid diagrams cannot recolour themselves
// from CSS alone, so they are rebuilt with the new light/dark base.
document.addEventListener("dext-appearance-change", () => {
  if (lastSidebarState) applySidebarTheme(lastSidebarState);
  rerenderMarkdownDiagrams(elements.result);
});

function displayOptionValue(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function renderSkillsMenu(groups: SkillSelectionGroup[], selected: readonly string[]): void {
  const menu = elements.skillsMenu;
  menu.replaceChildren();
  appendPackRows(menu, "skill", groups.map((group) => ({
    ...group,
    items: group.skills.map((skill) => ({
      ...skill,
      hint: skill.available === false ? "No version for this Agent or shared fallback"
        : [skill.variant ? `${displayOptionValue(skill.variant)} version` : "",
          ...group.commands.filter((command) => command.skillId === skill.id).map((command) => command.syntax)].filter(Boolean).join(" · ")
    }))
  })), selected, (skills) => submitAgentSelection({ skills }, true));
}

function renderRulesMenu(rules: NonNullable<SidebarState["rules"]>, selected: readonly string[]): void {
  const menu = elements.rulesMenu;
  menu.replaceChildren();
  const groups = new Map<string, typeof rules>();
  for (const rule of rules) {
    const group = groups.get(rule.packId) ?? [];
    group.push(rule);
    groups.set(rule.packId, group);
  }
  appendPackRows(menu, "rule", [...groups].map(([packId, rules]) => ({
    packId,
    name: rules[0]!.packName,
    items: rules.map((rule) => ({ ...rule, hint: rule.id.replace(/^project:/, "Project · ").replace(/^global:/, "Global · ") }))
  })), selected, (rules) => submitAgentSelection({ rules }, true));
}

function renderSelectionControls(state: SidebarState): void {
  const visible = !activeResource() && inputMode !== "code";
  const enabled = state.skillsEnabled !== false;
  const skillGroups = visible ? groupSkills(state.skills ?? [], state.skillCommands ?? [], state.agentSelection.skills) : [];
  const rules = state.rules ?? [];
  for (const kind of ["skills", "rules"] as const) {
    const isSkill = kind === "skills";
    const menu = isSkill ? elements.skillsMenu : elements.rulesMenu;
    const control = isSkill ? elements.skillsControl : elements.rulesControl;
    const value = isSkill ? elements.skillsControlValue : elements.rulesControlValue;
    const shell = isSkill ? elements.skillsMenuShell : elements.rulesMenuShell;
    shell.hidden = !visible || !(isSkill ? skillGroups : rules).length;
    if (shell.hidden) {
      if (!menu.hidden) closeComposerMenus();
      menu.replaceChildren();
      continue;
    }
    const selected = state.agentSelection[kind] ?? [];
    control.disabled = composerSelectionLocked() || !enabled;
    control.title = isSkill
      ? enabled ? "Skills for this conversation" : state.skillsDisabledReason ?? "Skills are disabled in this workspace."
      : enabled ? "Apply selected rules every turn in this conversation" : "Rules require a trusted local workspace.";
    value.textContent = selectionLabel(selected, state[kind], isSkill ? "skill" : "rule");
    control.classList.toggle("has-skills", selected.length > 0);
    control.dataset.count = String(selected.length);
    control.setAttribute("aria-label", `${isSkill ? "Skills" : "Rules"}: ${value.textContent}`);
    const focused = document.activeElement instanceof HTMLElement && menu.contains(document.activeElement)
      ? document.activeElement.dataset.value : undefined;
    if (isSkill) renderSkillsMenu(skillGroups, selected);
    else renderRulesMenu(rules, selected);
    if (focused) menu.querySelector<HTMLButtonElement>(`button[data-value="${CSS.escape(focused)}"]`)?.focus();
  }
}

function renderAgentControls(state: SidebarState): void {
  sidebarState = state;
  // A tab with no stored mode is a fresh conversation and must use Agent. Do
  // not retain the previous tab's mode in the webview-local fallback.
  inputMode = activeResource() ? "ask" : state.agentSelection.mode ?? "agent";
  if (state.settings) {
    editor?.setSubmitOnEnter(state.settings.submitOnEnter);
  }
  editor?.setMode(inputMode === "code" ? "code" : "chat");
  const selected = state.agentProfiles.find((item) => item.id === state.agentSelection.profileId)
    ?? state.agentProfiles[0];
  const effective = presentAgentSelection(selected, state.agentSelection);
  const options = effective.options;
  const selectedModel = options.find((item) => item.id === effective.model);
  const modeLabel: Record<InputMode, string> = { agent: "Agent", ask: "Ask", plan: "Plan", code: "Code" };
  const modeIcon: Record<InputMode, string> = {
    agent: "codicon-hubot",
    ask: "codicon-comment-discussion",
    plan: "codicon-checklist",
    code: "codicon-code"
  };
  elements.modeControlValue.textContent = modeLabel[inputMode];
  elements.modeControlIcon.className = `codicon ${modeIcon[inputMode]}`;
  // Invalidated legacy values fall back to the safe writable tier without a
  // migration step; the composer no longer offers a read-only Agent tier.
  agentPermission = state.agentSelection.permission === "full-access" ? "full-access" : "workspace-write";
  // Ask is the dedicated read-only mode. Agent and Plan choose their write
  // scope; Code carries its permission on each call.
  elements.permissionMenuShell.hidden = inputMode !== "agent" && inputMode !== "plan";
  elements.permissionControlValue.textContent = PERMISSION_LABEL[agentPermission];
  elements.permissionControlIcon.className = `codicon ${PERMISSION_ICON[agentPermission]}`;
  elements.permissionControl.classList.toggle("is-full-access", agentPermission === "full-access");
  elements.agentControlValue.textContent = selected?.label ?? "Choose";
  const selectedModelLabel = effective.modelLabel;
  const selectedEffort = effective.reasoningEffort;
  elements.modelControlValue.textContent = selectedEffort && selectedModel
    ? `${selectedModelLabel} ${displayOptionValue(selectedEffort)}`
    : selectedModelLabel;
  renderComposerMenu(elements.modeMenu, [
    ["agent", "Agent", "codicon-hubot"],
    ["ask", "Ask", "codicon-comment-discussion"],
    ["plan", "Plan", "codicon-checklist"],
    ["code", "Code", "codicon-code"]
  ], inputMode, (mode) => {
    inputMode = mode as InputMode;
    // The badge is local, so the editor has to follow it now: waiting for the host to
    // echo the selection leaves a Code badge above a plain-text model, which completes
    // nothing and shows no diagnostics at all.
    editor?.setMode(inputMode === "code" ? "code" : "chat");
    submitAgentSelection({});
  }, [], {
    agent: "composer-menu-option-mode-agent",
    ask: "composer-menu-option-mode-ask",
    plan: "composer-menu-option-mode-plan",
    code: "composer-menu-option-mode-code"
  });
  renderComposerMenu(elements.permissionMenu, [
    ["workspace-write", PERMISSION_LABEL["workspace-write"], PERMISSION_ICON["workspace-write"]],
    ["full-access", PERMISSION_LABEL["full-access"], PERMISSION_ICON["full-access"]]
  ], agentPermission, (permission) => {
    agentPermission = permission as AgentPermission;
    submitAgentSelection({ permission: agentPermission });
  }, ["full-access"]);
  for (const button of elements.permissionMenu.querySelectorAll<HTMLButtonElement>("button[data-value]")) {
    const permission = button.dataset.value as AgentPermission;
    if (selected?.writablePermissions && !selected.writablePermissions.includes(permission)) {
      button.disabled = true;
      button.dataset.permissionDisabled = "true";
      button.title = `${selected.label} requires an explicit Full access selection for writes. Ask and plan generation remain read-only.`;
    }
  }
  elements.permissionControl.title = selected?.writablePermissions && !selected.writablePermissions.includes("workspace-write") && agentPermission === "workspace-write"
    ? selected.label + " does not support Workspace write. Select Full access explicitly for Agent edits or plan execution." : "Permission";
  renderComposerMenu(elements.agentMenu, state.agentProfiles.map((item) => [item.id, item.label, "codicon-account"]), selected?.id ?? "", (profileId) => {
    submitAgentSelection({ profileId, model: "", reasoningEffort: "", speed: "", serviceTier: "",
      agentPreset: state.agentSelection.agentPreset ?? (!transcript.size ? selectedPreset(profileId, undefined) ?? "" : "") });
  });
  renderModelMenu(state, options, selectedModel);
  renderSelectionControls(state);
  renderResourceControls();
  updateRunState();
}

function renderComposerMenu(
  menu: HTMLElement,
  items: readonly (readonly [string, string, string])[],
  selected: string,
  onSelect: (value: string) => void,
  warningValues: readonly string[] = [],
  itemClasses: Readonly<Record<string, string>> = {}
): void {
  const choices = ui.Menu({
    id: menu.id, label: menu.getAttribute("aria-label") ?? menu.id,
    items: items.map(([action, label, icon]) => ({ action, label, icon: icon.replace(/^codicon-/, ""), checked: action === selected }))
  });
  menu.replaceChildren(...choices.items.map(({ action, label, icon, checked }) => {
    const itemClass = itemClasses[action];
    return composerMenuChoice(label, !!checked, "menuitemradio", {
      "data-value": action,
      class: `composer-menu-option${warningValues.includes(action) ? " composer-menu-option-warning" : ""}${itemClass ? ` ${itemClass}` : ""}`
    }, () => {
      if (!composerSelectionLocked()) onSelect(action);
    }, { leading: icon ?? "" });
  }));
}

function renderModelMenu(
  state: SidebarState,
  options: readonly { id: string; label: string; group?: string; reasoningEfforts: string[]; speedTiers: string[]; serviceTiers: string[]; defaultReasoningEffort?: string }[],
  selectedModel: { id: string; label: string; group?: string; reasoningEfforts: string[]; speedTiers: string[]; serviceTiers: string[]; defaultReasoningEffort?: string } | undefined
): void {
  const current = state.agentSelection;
  const profile = state.agentProfiles.find((item) => item.id === current.profileId) ?? state.agentProfiles[0];
  const effective = presentAgentSelection(profile, current);
  const selectedSpeed = effective.speed;
  const capabilities = profile && agentCapabilities(profile.provider);
  const modelOptions = capabilities?.model;
  const categories: { title: string; value: string; items: readonly { value: string; label: string; group?: string }[]; selected: string; onSelect: (value: string) => void }[] = [
    {
      title: "Model",
      value: effective.modelLabel,
      items: options.map((item) => ({ value: item.id, label: item.label, ...(item.group ? { group: item.group } : {}) })),
      selected: effective.model,
      onSelect: (model) => {
        const next = options.find((item) => item.id === model);
        const reasoningEffort = capabilities?.reasoningDefault === "cli" ? "" : next?.defaultReasoningEffort ?? "";
        submitAgentSelection({ model, reasoningEffort, speed: "", serviceTier: "" });
      }
    },
    {
      title: "Reasoning",
      value: displayOptionValue(effective.reasoningEffort || "CLI setting"),
      items: (selectedModel?.reasoningEfforts ?? []).map((item) => ({ value: item, label: displayOptionValue(item) })),
      selected: effective.reasoningEffort,
      onSelect: (reasoningEffort) => submitAgentSelection({ reasoningEffort })
    },
    {
      title: "Speed",
      value: displayOptionValue(selectedSpeed || "CLI setting"),
      items: (modelOptions?.kind === "options" ? modelOptions.speeds ?? [] : []).map((item) => ({ value: item, label: displayOptionValue(item) })),
      selected: selectedSpeed,
      onSelect: (speed) => submitAgentSelection({ speed, serviceTier: "" })
    }
  ];
  elements.modelMenu.replaceChildren();
  elements.modelMenu.dataset.modelMenuView = "categories";
  elements.modelSubmenu.replaceChildren();
  elements.modelSubmenu.hidden = true;
  if (profile && capabilities?.preset) {
    // The catalog is the only source of preset choices; an unset selection is
    // shown as the Harness default it will run as.
    const presetId = current.agentPreset || capabilities.preset.defaultId;
    const value = profile.presets?.find((preset) => preset.id === presetId)?.label ?? presetId;
    elements.modelMenu.append(composerMenuCategory("Agent preset", value, (event) => {
      event.stopPropagation();
      if (!composerSelectionLocked()) renderHarnessPresetChoices(state);
    }));
  }
  if (!options.length) {
    elements.modelMenu.append(composerMenuEmpty(capabilities?.emptyModelsHint ?? "No models are available for this Agent."));
    if (capabilities?.preset) appendHarnessPresetManagementMenu();
    return;
  }
  for (const category of categories) {
    if (!category.items.length) continue;
    elements.modelMenu.append(composerMenuCategory(category.title, category.value, (event) => {
      event.stopPropagation();
      if (composerSelectionLocked()) return;
      renderModelChoices(elements.modelSubmenu, category.title, category.items, category.selected, category.onSelect);
    }));
  }
  if (capabilities?.preset) appendHarnessPresetManagementMenu();
  if (capabilities?.plugins && state.piPlugins?.length) appendPluginCategory(state);
}

/** The installed Pi packages this conversation runs with. An absent selection
 * means every package, which is what a new conversation starts on. */
function appendPluginCategory(state: SidebarState): void {
  const installed = state.piPlugins ?? [];
  const selected = state.agentSelection.piPlugins;
  const count = selected ? selected.length : installed.length;
  const value = count === 0 ? "None" : count === installed.length ? `All (${count})` : `${count} of ${installed.length}`;
  elements.modelMenu.append(composerMenuCategory("Plugins", value, (event) => {
    event.stopPropagation();
    if (!composerSelectionLocked()) renderPluginChoices(state);
  }));
}

function renderPluginChoices(state: SidebarState): void {
  const menu = elements.modelSubmenu;
  renderModelChoices(menu, "Plugins", [], "", () => undefined);
  const installed = state.piPlugins ?? [];
  const selected = state.agentSelection.piPlugins ?? installed.map((plugin) => plugin.id);
  for (const plugin of installed) {
    const checked = selected.includes(plugin.id);
    menu.append(composerMenuChoice(plugin.label, checked, "menuitemcheckbox", {}, (event) => {
      event.stopPropagation();
      submitAgentSelection({ piPlugins: checked ? selected.filter((id) => id !== plugin.id) : [...selected, plugin.id] });
    }));
  }
}

function appendHarnessPresetManagementMenu(): void {
  const adapter = domUiAdapter(document);
  elements.modelMenu.append(composerMenuItem({ class: "composer-menu-option composer-preset-management" }, [
    TraceTitle(adapter, ["Manage presets"]), TraceIcon(adapter, "chevron-right")
  ], (event) => {
    event.stopPropagation();
    if (!composerSelectionLocked()) renderHarnessPresetManagement();
  }));
}

function renderHarnessPresetChoices(state: SidebarState): void {
  const profile = state.agentProfiles.find((item) => item.id === state.agentSelection.profileId);
  // Dext offers exactly the installed Harness catalog, and an unset selection
  // reads as the Harness default it will run as.
  const presets: readonly HarnessPresetOption[] = profile?.presets ?? [];
  const current = selectedPreset(profile?.provider, state.agentSelection.agentPreset) ?? "";
  const locked = transcript.size > 0;
  // Agent turns are always writable, and a Plan conversation applies the preset
  // when the plan builds. Ask is read-only and Code carries its own per-call
  // permission, so neither mode can decide a preset that needs Full access.
  const writable = inputMode === "agent" || inputMode === "plan";
  const fullAccess = state.agentSelection.permission === "full-access" && writable;
  const menu = elements.modelSubmenu;
  renderModelChoices(menu, "Agent preset", [], current, () => undefined);
  if (locked) {
    menu.append(composerMenuEmpty("This conversation keeps its preset. Start a new conversation to change it."));
  }
  if (!presets.length) {
    menu.append(composerMenuEmpty("No Harness presets found. Refresh presets or check the installed Harness."));
  }
  for (const preset of presets) {
    const restriction = preset.requiresFullAccess && !fullAccess;
    const buildOnly = !restriction && Boolean(preset.writableTurnsOnly) && writable && inputMode === "plan";
    const disabled = locked || Boolean(preset.error) || restriction;
    const title = preset.error || (restriction ? "Requires Full access in Agent or Plan mode."
      : buildOnly ? "Planning turns stay read-only; this preset runs when the plan builds." : preset.description);
    const label = `${preset.label}${preset.error ? " (unavailable)" : restriction ? " (Full access)" : buildOnly ? " (Build only)" : ""}`;
    menu.append(composerMenuChoice(label, preset.id === current, "menuitemradio", {
      disabled, "data-preset-disabled": String(disabled), title
    }, (event) => { event.stopPropagation(); submitAgentSelection({ agentPreset: preset.id }); }));
  }
  if (presets.length && !presets.some((preset) => preset.id === current)) {
    menu.append(composerMenuEmpty(`Preset '${current}' is unavailable. Refresh presets or choose another in a new conversation.`));
  }
  positionModelSubmenu();
}

function renderHarnessPresetManagement(): void {
  const menu = elements.modelSubmenu;
  renderModelChoices(menu, "Manage presets", [], "", () => undefined);
  const adapter = domUiAdapter(document);
  const actions: ["refresh", string][] = [["refresh", "Refresh presets"]];
  for (const [action, label] of actions) {
    menu.append(composerMenuItem({ role: "menuitem" }, [TraceTitle(adapter, [label])], (event) => {
      event.stopPropagation();
      if (composerSelectionLocked()) return;
      closeComposerMenus();
      vscode.postMessage({ type: "harnessPresetAction", action });
    }));
  }
  positionModelSubmenu();
}

function renderModelChoices(
  menu: HTMLElement,
  title: string,
  items: readonly { value: string; label: string; group?: string }[],
  selected: string,
  onSelect: (value: string) => void
): void {
  menu.replaceChildren();
  menu.dataset.modelMenuView = "choices";
  menu.hidden = false;
  positionModelSubmenu();
  const adapter = domUiAdapter(document);
  menu.append(adapter.element("div", { class: "composer-menu-submenu-heading" }, [title]));
  let priorGroup: string | undefined;
  for (const { value, label, group } of items) {
    if (group && group !== priorGroup) {
      menu.append(adapter.element("div", { class: "composer-model-group-heading" }, [group]));
    }
    priorGroup = group;
    menu.append(composerMenuChoice(label, value === selected, "menuitemradio", {}, (event) => {
      event.stopPropagation();
      if (composerSelectionLocked()) return;
      onSelect(value);
    }));
  }
}

function positionModelSubmenu(): void {
  if (elements.modelSubmenu.hidden) return;
  const modelMenu = elements.modelMenu.getBoundingClientRect();
  // The composer sits in a centered, clipped column (.app-shell), so a menu has
  // to fit inside that column rather than inside the wider host window.
  const column = elements.modelSubmenu.closest(".app-shell")?.getBoundingClientRect();
  const columnLeft = column ? column.left : 0;
  const columnTop = column ? column.top : 0;
  const columnRight = column ? column.right : document.documentElement.clientWidth || window.innerWidth;
  const submenuWidth = Math.min(216, Math.max(0, columnRight - columnLeft - 24));
  const gap = 4;
  const edgePadding = 8;
  const rightSpace = columnRight - modelMenu.right - gap - edgePadding;
  const leftSpace = modelMenu.left - columnLeft - gap - edgePadding;
  const fitsRight = rightSpace >= submenuWidth;
  const fitsLeft = leftSpace >= submenuWidth;
  const side = fitsRight ? "right" : fitsLeft ? "left" : "above";
  elements.modelSubmenu.dataset.submenuSide = side;
  elements.modelSubmenu.style.left = side === "above"
    ? `${modelMenu.left - elements.modelSubmenu.parentElement!.getBoundingClientRect().left}px` : "";
  elements.modelSubmenu.style.setProperty("--composer-model-menu-height", `${modelMenu.height}px`);
  elements.modelSubmenu.style.maxHeight = side === "above"
    ? `${Math.max(0, modelMenu.top - columnTop - gap - edgePadding)}px` : "";
}

window.addEventListener("resize", positionModelSubmenu);

function submitAgentSelection(change: Partial<SidebarState["agentSelection"]>, keepMenuOpen = false): void {
  if (composerSelectionLocked()) return;
  const selection = sidebarState?.agentSelection;
  if (!keepMenuOpen) closeComposerMenus();
  vscode.postMessage({
    type: "agentSelection", selection: {
      mode: inputMode,
      permission: change.permission ?? agentPermission,
      profileId: change.profileId ?? selection?.profileId ?? "",
      model: change.model ?? selection?.model ?? "",
      agentPreset: selectedPreset(change.profileId ?? selection?.profileId, change.agentPreset ?? selection?.agentPreset) ?? "",
      reasoningEffort: change.reasoningEffort ?? selection?.reasoningEffort ?? "",
      speed: change.speed ?? selection?.speed ?? "",
      serviceTier: change.serviceTier ?? selection?.serviceTier ?? "",
      ...(change.rules !== undefined ? { rules: change.rules } : {}),
      ...(change.skills !== undefined ? { skills: change.skills } : {}),
      ...(change.piPlugins !== undefined || selection?.piPlugins
        ? { piPlugins: change.piPlugins ?? selection?.piPlugins ?? [] }
        : {})
    }
  });
}

function leaveConversation(traversing = false): void {
  if (!traversing) positions.record();
  conversationFind.close();
  flushDrafts();
}

function selectConversation(sessionId: string, traversing = false): void {
  if (sessionId === browser.activeId) return;
  leaveConversation(traversing);
  const switchId = browser.beginSelection(sessionId);
  activePlanPath = undefined;
  planStatus = "new";
  // Commit the tab highlight and remove the prior tab's view in the same
  // event.  The replacement is restored from cache or received from the host
  // afterwards, so a slow response never leaves stale conversation content
  // below an already-selected tab.
  if (sidebarState) renderAgentControls(sidebarState);
  scheduleComposerDraftRestore(sessionId, switchId);
  selectRenderedConversationTab(elements.conversationTabs, elements.resultSection, sessionId);
  executing = false;
  stopping = false;
  activeTurnId = undefined;
  activeExecutionSessionId = undefined;
  updateRunState();
  renderQueuedTurn();
  clearVisibleConversation();
  const cached = conversationViewCache.get(sessionId);
  if (cached && !runningConversationIds.has(sessionId)) renderOutputSessionRef(sessionId, cached.signature, switchId);
  vscode.postMessage({ type: "selectConversation", sessionId, switchId });
}

function closeConversation(sessionId: string): void {
  if (runningConversationIds.has(sessionId)) return;
  if (drafts.hasUnsent(sessionId) || queuedTurns.list(sessionId).length) {
    const title = [...elements.conversationTabs.querySelectorAll<HTMLElement>(".conversation-tab")]
      .find((tab) => tab.dataset.sessionId === sessionId)?.title ?? "this conversation";
    void openConfirmationDialog(`Discard unsent messages in “${title}” and close it?`, () => {
      drafts.delete(sessionId);
      queuedTurns.delete(sessionId);
      persistQueuedTurns();
      vscode.postMessage({ type: "closeConversation", sessionId });
    });
    return;
  }
  vscode.postMessage({ type: "closeConversation", sessionId });
}

function pinConversation(sessionId: string, pinned: boolean): void {
  vscode.postMessage({ type: "pinConversation", sessionId, pinned });
}

function hasCommandModifier(event: KeyboardEvent): boolean {
  return !event.altKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
}

function switchTab(id: string | undefined, traversing = false): void {
  if (!id) return;
  if (id === browser.activeId) {
    if (traversing) positions.restore();
    return;
  }
  const focusTab = elements.conversationTabs.contains(document.activeElement);
  selectConversation(id, traversing);
  const label = elements.conversationTabs.querySelector<HTMLElement>('[aria-selected="true"]');
  if (focusTab) label?.focus({ preventScroll: true });
  label?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function conversationShortcut(event: KeyboardEvent): (() => void) | undefined {
  const id = browser.activeId;
  const key = event.key.toLowerCase();
  if (!event.ctrlKey && !event.metaKey && !event.altKey && key !== "home" && key !== "end" && key !== "f2") return;
  const target = event.target instanceof Element ? event.target : undefined;
  const editing = target?.closest("input, textarea, select, [contenteditable=true], .monaco-editor");
  const inComposer = target && elements.codeEditor.contains(target);
  if (event.ctrlKey && !event.metaKey && !event.altKey && key === "tab") {
    return () => switchTab(browser.adjacentTab(event.shiftKey ? -1 : 1));
  }
  if (hasCommandModifier(event)) {
    if (key === "t") return () => vscode.postMessage(event.shiftKey ? { type: "reopenClosedConversation" } : { type: "newConversation" });
    if (event.shiftKey || !id) return;
    if (key === "w") return () => closeConversation(id);
    if (key === "h") return () => vscode.postMessage({ type: "openHistory" });
    if (editing && !inComposer && !target?.closest(".conversation-find")) return;
    if (key === "f") {
      // Keep Monaco's own Find in Code mode and when there is no transcript.
      if (inComposer && (inputMode === "code" || !transcript.size)) return;
      return () => conversationFind.open(id);
    }
    if (key === "home") return jumpToFirstMessage;
    if (key === "end") return jumpToLastMessage;
    return;
  }
  if (event.ctrlKey || event.metaKey || event.shiftKey || !id) return;
  if (event.altKey) {
    if (isMac && editing) return;
    if (key === "arrowleft" || key === "arrowright") {
      return () => switchTab(positions.navigate(key === "arrowleft" ? -1 : 1), true);
    }
    return;
  }
  if (target?.closest('[role="menu"], [role="listbox"], [role="grid"], .composer-menu, .interaction-form')) return;
  if (key === "f2" && (!editing || inComposer)) return () => vscode.postMessage({ type: "renameConversation", sessionId: id });
  if (!editing && (key === "home" || key === "end")) return () => jumpByTurn(key === "home" ? -1 : 1);
}

// Capture inside the sidebar before Monaco or the Webview forwards the key
// to VS Code, where Ctrl+W would close the active file.
document.addEventListener("keydown", event => {
  if (event.defaultPrevented) return;
  const action = conversationShortcut(event);
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || event.isComposing || document.querySelector("dialog[open]")) return;
  action();
}, true);

// Match editor tab strips: double-clicking unused space creates a fresh tab,
// while double-clicking an existing tab keeps the browser's normal behaviour.
elements.conversationTabs.addEventListener("dblclick", (event) => {
  if (event.target instanceof Element && event.target.closest(".conversation-tab")) return;
  vscode.postMessage({ type: "newConversation" });
});

const conversationTabDrag = enableConversationTabDrag(elements.conversationTabs, (sessionId, beforeSessionId) => {
  vscode.postMessage({ type: "moveConversation", sessionId, beforeSessionId });
});

function renderConversations(sessions: readonly ConversationSummary[], activeId: string): void {
  if (browser.activeId !== activeId) leaveConversation();
  const firstInput = !browser.activeId && editor?.source;
  const activeChanged = browser.setActiveId(activeId);
  if (firstInput) persistComposerDraft(firstInput);
  else if (activeChanged) scheduleComposerDraftRestore(activeId);
  runningConversationIds.clear();
  for (const conversation of sessions) {
    if (conversation.running) runningConversationIds.add(conversation.id);
  }
  const openIds = sessions.map(conversation => conversation.id);
  browser.setTabs(openIds);
  positions.retain(openIds);
  if (browser.renderedId && !openIds.includes(browser.renderedId)) clearVisibleConversation(false);
  conversationViewCache.retain(openIds);
  for (const id of resourceSessions.keys()) if (!openIds.includes(id)) resourceSessions.delete(id);
  queuedTurns.retain(openIds);
  persistQueuedTurns();
  // The next scoped `executing` message installs the selected conversation's
  // turn id. Clear the previous one even when both tabs happen to be running,
  // otherwise Stop can briefly target the conversation we just left.
  if (activeChanged || !runningConversationIds.has(activeId)) {
    executing = false;
    stopping = false;
    activeTurnId = undefined;
    activeExecutionSessionId = undefined;
  }
  updateRunState();
  renderQueuedTurn();
  const activeTab = renderConversationTabs({
    document,
    container: elements.conversationTabs,
    panel: elements.resultSection,
    actions: { select: selectConversation, close: closeConversation, pin: pinConversation }
  }, sessions, activeId);
  conversationTabDrag.refresh();
  if (!conversationTabDrag.tracking()) activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  flushQueuedTurn();
}

const composerMenus = [
  { control: elements.modeControl, menu: elements.modeMenu },
  { control: elements.skillsControl, menu: elements.skillsMenu },
  { control: elements.rulesControl, menu: elements.rulesMenu },
  { control: elements.permissionControl, menu: elements.permissionMenu },
  { control: elements.agentControl, menu: elements.agentMenu },
  { control: elements.modelControl, menu: elements.modelMenu }
];

observeComposerOverflow(element<HTMLElement>("composer-controls"));

for (const item of composerMenus) {
  bindMenuKeys(item.menu, {
    close: () => { closeComposerMenus(); item.control.focus(); },
    ...(item.menu === elements.modelMenu ? {
      openSubmenu: (choice: HTMLButtonElement) => {
        choice.click();
        queueMicrotask(() => focusMenuItem(elements.modelSubmenu, 0));
      }
    } : {})
  });
}
bindMenuKeys(elements.modelSubmenu, {
  close: () => { closeComposerMenus(); elements.modelControl.focus(); },
  returnToParent: () => {
    elements.modelSubmenu.hidden = true;
    elements.modelSubmenu.replaceChildren();
    elements.modelMenu.hidden = false;
    focusMenuItem(elements.modelMenu, 0);
  }
});

function closeComposerMenus(except?: HTMLElement): void {
  for (const item of composerMenus) {
    const open = item.menu === except;
    item.menu.hidden = !open;
    item.control.setAttribute("aria-expanded", String(open));
  }
  if (except !== elements.modelMenu) elements.modelSubmenu.hidden = true;
}

function closeComposerExtras(): void {
  elements.composerMore.setAttribute("aria-expanded", "false");
  elements.composerMore.closest(".composer-controls")?.classList.remove("show-extra");
}

// The natural width can change when a pack opens or the active Agent changes.
function positionPackMenus(): void {
  for (const menu of [elements.skillsMenu, elements.rulesMenu]) {
    if (menu.hidden) continue;
    menu.style.left = "";
    const overflow = menu.getBoundingClientRect().right + 12 - window.innerWidth;
    if (overflow > 0) menu.style.left = `-${overflow}px`;
  }
}

const packMenuResize = new ResizeObserver(positionPackMenus);
packMenuResize.observe(elements.skillsMenu);
packMenuResize.observe(elements.rulesMenu);
window.addEventListener("resize", positionPackMenus);

function toggleComposerMenu(menu: HTMLElement): void {
  if (composerSelectionLocked()) return;
  closeComposerMenus(menu.hidden ? menu : undefined);
  if (!menu.hidden) {
    positionPackMenus();
    queueMicrotask(() => focusMenuSelection(menu, menu !== elements.skillsMenu));
  }
}

function copyButton(text: string): HTMLButtonElement {
  return copyButtonFrom(() => text);
}

/** Streaming sections resolve their payload at click time. */
function copyButtonFrom(read: () => string, format: "text" | "output" = "text"): HTMLButtonElement {
  const button = renderUiButton(domUiAdapter(document), ui.Button({ action: "copy", icon: "copy", iconOnly: true, label: "Copy" }), { class: "icon-button compact output-copy" }) as HTMLButtonElement;
  const icon = button.querySelector("i")!;
  const copy = async () => {
    const text = read();
    const rich = format === "output" && await writeOutputClipboard(text);
    if (!rich && !await clipboard.write(text)) return;
    icon.className = "codicon codicon-check";
    window.setTimeout(() => { icon.className = "codicon codicon-copy"; }, 900);
  };
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    void copy();
  });
  return button;
}

function codeBlock(content: string): HTMLElement {
  const adapter = domUiAdapter(document);
  return adapter.element("div", { class: "output-copyable" }, [CodeBlock(adapter, ui.CodeBlock({ code: content })), copyButton(content)]);
}

function jsonOutput(content: string): HTMLElement {
  return renderTurnJson(domUiAdapter(document), content, copyButton(content)) ?? copyableText(content);
}


function copyableText(content: string): HTMLElement {
  const adapter = domUiAdapter(document);
  const body = Markdown(adapter, ui.Markdown({ source: content }), { trustedLinks: true, copyCode: true });
  renderMarkdownDiagrams(body);
  colorizeCodeBlocks(body);
  return renderTurnMarkdown(adapter, body);
}

function syncTurnActions(): void {
  for (const button of elements.result.querySelectorAll<HTMLButtonElement>(".output-turn-action[data-disable-while-running], .plan-action.primary")) {
    const turn = button.closest<HTMLElement>(".output-turn");
    button.disabled = transcript.turnActionsDisabled(turn?.dataset.turnId);
  }
}


function renderExecution(response: RuntimeResponse): HTMLElement[] {
  return renderTurnResult({
    ...domUiAdapter(document),
    markdown: copyableText,
    json: jsonOutput,
    plan: (planPath) => planActions(document, planPath, (reference) => vscode.postMessage({ type: "openFileReference", reference }))
  }, response.result, response.patchApplication);
}

// A display owns one output position. Component updates keep neighboring DOM, focus
// and local browsing state. Replacing the whole tree starts with fresh bindings.
interface MountedDisplay {
  row: HTMLElement;
  components: DisplayComponents;
  snapshot: string;
}
const pendingDisplays = new WeakMap<HTMLElement, MountedDisplay[]>();

function appendDisplay(step: WorkflowStepResponse, index: number, componentId?: string): void {
  const target = transcript.active?.ensureBody().output;
  const result = step.response?.result;
  if (!target || result?.kind !== "view") return;
  const displays = pendingDisplays.get(target) ?? [];
  if (index > displays.length) return;
  const current = displays[index];
  const snapshot = JSON.stringify(result);
  if (current && componentId && current.components.patch(componentId, result.nodes)) {
    current.snapshot = snapshot;
    return;
  }
  if (current?.snapshot === snapshot) return;
  const adapter = domUiAdapter(document);
  const components = new DisplayComponents();
  const row = renderTurnSteps(adapter, [step], () => {
    const tree = renderUiView(adapter, result, (node, element) => components.observe(node, element));
    return tree ? [tree] : [];
  }, output => output)[0];
  if (!row) return;
  displays[index] = { row, components, snapshot };
  pendingDisplays.set(target, displays);
  if (current) current.row.replaceWith(row);
  else target.append(row);
  elements.resultSection.classList.remove("hidden");
}

function renderResult(response: InputExecutionResponse, error?: string): void {
  const target = transcript.active?.ensureBody().output ?? elements.result;
  const entries = turnSteps(response);
  trace.renderFileChanges(entries);
  const displays = pendingDisplays.get(target);
  pendingDisplays.delete(target);
  const render = (steps: WorkflowStepResponse[]) => renderTurnSteps(domUiAdapter(document), steps, renderExecution, output => {
    renderMarkdownDiagrams(output);
    colorizeCodeBlocks(output);
    return output;
  });
  if (displays && !entries.some(step => step.branch !== undefined)) {
    let display = 0;
    let index = 0;
    for (const step of entries) {
      const mounted = !step.quiet && step.method === "ui.render" && step.response?.result.kind === "view"
        ? displays[display++] : undefined;
      const reuse = mounted && mounted.snapshot === JSON.stringify(step.response?.result);
      for (const row of reuse ? [mounted.row] : render([step])) {
        const current = target.children[index++];
        if (row !== current) target.insertBefore(row, current ?? null);
      }
    }
    while (target.childElementCount > index) target.lastElementChild!.remove();
  } else target.replaceChildren(...render(entries));
  transcript.active?.ensureBody().setOutputCopy?.(turnOutputCopyText(entries, error));
  elements.resultSection.classList.remove("hidden");
}

function clearInputError(): void {
  elements.inputErrorMessage.textContent = "";
  elements.inputError.hidden = true;
}

function renderInputError(message: unknown): void {
  const text = message instanceof Error ? message.message : String(message);
  elements.inputErrorMessage.textContent = text;
  elements.inputError.hidden = false;
}

function renderOutputError(message: unknown, response?: InputExecutionResponse): void {
  const text = message instanceof Error ? message.message : String(message);
  const target = transcript.active?.ensureBody().output ?? elements.result;
  if (response) renderResult(response, text);
  else {
    target.replaceChildren();
    transcript.active?.ensureBody().setOutputCopy?.(text);
  }
  target.append(renderTurnError(domUiAdapter(document), text));
  elements.resultSection.classList.remove("hidden");
}

function renderError(message: unknown): void {
  renderInputError(message);
}

/** The turn the stepping controls start from: the turn the reader last expanded
 * or navigated to, otherwise the active turn. */
function navigationTurn(): HTMLElement | undefined {
  const anchored = turnAnchorId ? transcript.get(turnAnchorId)?.disclosure : undefined;
  return anchored ?? transcript.active?.disclosure;
}

function revealTurn(id: string): HTMLDetailsElement | undefined {
  if (!transcript.get(id) && earlierTurns) {
    const index = earlierTurns.session.turns.findIndex(turn => turn.id === id);
    if (index >= 0 && index < earlierTurns.remaining) revealEarlierTurns(earlierTurns.remaining - index);
  }
  return transcript.get(id)?.disclosure;
}

function expandTurn(row: HTMLDetailsElement): void {
  activateNavigationTurn(row);
  if (row.dataset.turnId) transcript.get(row.dataset.turnId)?.hydrate?.();
}

function jumpByTurn(direction: -1 | 1): void {
  const row = neighboringTurn(direction);
  // At the boundary keep Home/End usable inside a long first or last answer.
  if (!(row instanceof HTMLDetailsElement)) {
    if (direction === -1) jumpToFirstMessage();
    else jumpToLastMessage();
    return;
  }
  positions.record();
  scroll.holdPosition();
  expandTurn(row);
  row.scrollIntoView({ block: "start" });
  elements.resultBody.focus({ preventScroll: true });
}

/** The visible row before or after the current turn, in transcript order. */
function neighboringTurn(offset: -1 | 1): HTMLElement | undefined {
  const direction = offset < 0 ? "previousElementSibling" : "nextElementSibling";
  const current = navigationTurn();
  if (offset < 0 && current && !current.previousElementSibling) revealEarlierTurns();
  let row = current?.[direction];
  while (row && !row.matches("details.output-turn")) row = row[direction];
  return row instanceof HTMLElement ? row : undefined;
}

/** Make one exchange the current view: collapse every other turn, then reveal
 * the target's Input and Output instead of its Process timeline. The navigation
 * anchor moves here too, so repeated presses keep stepping in that direction. */
function activateNavigationTurn(target: HTMLElement): void {
  const turnId = target.dataset.turnId;
  if (!turnId) return;
  const turn = transcript.get(turnId);
  if (!turn) return;
  turnAnchorId = turnId;
  for (const row of elements.result.querySelectorAll<HTMLDetailsElement>(":scope > details.output-turn[open]")) {
    if (row !== target) row.open = false;
  }
  turn.disclosure.open = true;
}

/** Expanding a row by hand is also a navigation choice; it becomes the turn the
 * stepping controls move around. */
function rememberNavigationTurn(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLDetailsElement && target.open && target.classList.contains("output-turn")) {
    turnAnchorId = target.dataset.turnId;
  }
}

/** A running turn follows its Process timeline only while that timeline is
 * visible. Keeping the disclosure closed is an explicit reader choice; new
 * events must not reopen it or pull the reader back to the live end. */
function resultFollowAllowed(): boolean {
  return !executing || !transcript.active?.mountedBody || transcript.active.mountedBody.processDisclosure.open;
}

function pinResultToBottom(): void {
  scroll.pin();
}

function scrollResultToBottom(): void {
  if (!positions.restore()) scroll.scrollToBottom();
}

function agentStreamPanel(): HTMLElement {
  if (agentStream?.isConnected) return agentStream;
  const panel = renderProcessPanel(domUiAdapter(document));
  (transcript.active?.ensureBody().process ?? elements.result).append(panel);
  agentStream = panel;
  return panel;
}

function updateAgentProgress(label?: string): void {
  if (!agentProgress || label === agentProgress.label) return;
  const { element } = agentProgress;
  if (label) agentProgress.label = label;
  element.replaceChildren(...renderProcessProgress(
    domUiAdapter(document), agentProgress.label, trace.editedFileCount(), trace.commandCount()
  ));
}

function startAgentProgress(): void {
  agentStreamPanel();
  // Replaying a saved timeline must not overwrite its completed summary.
  const element = transcript.active?.ensureBody().processMeta;
  agentProgress = element && { element, label: "" };
  updateAgentProgress("Thinking");
}

function finishAgentProgress(): void {
  transcript.active?.ensureBody().todos.setRunning(false);
  transcript.active?.ensureBody().questions?.setRunning(false);
  updateAgentProgress("Worked");
}

function revealWaitingCard(kind: "agent" | "ui", requestId: string, blocking: boolean): void {
  // A question the agent answers in parallel does not park the turn; leaving
  // the reader where they were is the honest behaviour for it.
  if (!blocking || !transcript.active?.ensureBody().questions?.focusRequest(kind, requestId)) return;
  scroll.setFollowing(false);
}

function renderAgentEvent(event: LiveAgentEvent, replay = false, spillButton?: HTMLElement): void {
  if (event.phase === "input") {
    if (event.userInput && transcript.active?.ensureBody().questions?.update(event.userInput)) {
      revealWaitingCard("agent", event.userInput.id, event.userInput.blocking);
    }
    if (event.uiInteraction && transcript.active?.ensureBody().questions?.updateUi(event.uiInteraction)) {
      revealWaitingCard("ui", event.uiInteraction.requestId, true);
    }
    return;
  }
  if (event.phase === "todo") {
    if (event.todos) transcript.active?.ensureBody().todos.update(event.todos);
    return;
  }
  // A saved turn already has its final usage and timing in the footer.
  if (!replay && event.usage) {
    agentTokenUsage = updateTurnTokenUsage(agentTokenUsage, event.usage);
    transcript.active?.ensureBody().setMetrics?.(agentTokenUsage);
  }
  if (event.phase === "status") {
    if (event.text) updateAgentProgress(event.text);
    return;
  }
  trace.renderEvent(event, spillButton);
  // A getter: replaying a long turn calls this once per event, and joining the
  // whole timeline each time made hydration quadratic in its length.
  transcript.active?.ensureBody().setProcessCopy?.(trace.copyReader(), event.phase === "tool");
}

function resetAgentTrace(): void {
  trace.reset();
  agentStream = undefined;
  agentProgress = undefined;
  agentTokenUsage = undefined;
  pendingAgentEventBatches = [];
  if (agentEventBatchFrame !== undefined) cancelAnimationFrame(agentEventBatchFrame);
  agentEventBatchFrame = undefined;
}

function flushAgentEventBatches(): void {
  if (agentEventBatchFrame !== undefined) cancelAnimationFrame(agentEventBatchFrame);
  agentEventBatchFrame = undefined;
  const batches = pendingAgentEventBatches;
  pendingAgentEventBatches = [];
  const events = batches
    .filter((batch) => batch.sessionId === browser.activeId)
    .flatMap((batch) => batch.events);
  if (!events.length) return;
  for (const event of events) renderAgentEvent(event);
  if (scroll.consumeForcedInitialScroll()) {
    scrollResultToBottom();
  } else {
    pinResultToBottom();
  }
}

function queueAgentEvents(sessionId: string, events: readonly AgentStreamEvent[]): void {
  if (sessionId !== browser.activeId || !events.length) return;
  pendingAgentEventBatches.push({ sessionId, events: [...events] });
  if (agentEventBatchFrame === undefined) {
    agentEventBatchFrame = requestAnimationFrame(flushAgentEventBatches);
  }
}

/** Replay a stored turn synchronously without consuming the live turn's queues
 * or reusing its event IDs. */
function withIsolatedAgentTrace(turn: OutputTurnElements, render: () => void): void {
  const previous = {
    activeTurn: transcript.active, agentStream,
    agentProgress, agentTokenUsage,
    pendingAgentEventBatches, agentEventBatchFrame
  };
  const traceState = trace.isolate();
  agentEventBatchFrame = undefined;
  resetAgentTrace();
  transcript.active = turn;
  try {
    render();
    // Historical prose must be painted before restoring the live render queue.
    trace.flushMessageRenders();
  } finally {
    trace.restore(traceState);
    ({
      activeTurn: transcript.active, agentStream,
      agentProgress, agentTokenUsage,
      pendingAgentEventBatches, agentEventBatchFrame
    } = previous);
  }
}

function storedResponse(record: DextHistoryRecord): InputExecutionResponse | undefined {
  return readHistoryResponse(record);
}

/** Mirror the host's stored acceptance. An empty or absent list clears it, so a
 * plan that no longer carries acceptance stops offering a stale group. */
function storePlanAcceptance(sessionId: string, path: string | undefined, items: readonly PlanAcceptanceItem[] | undefined): void {
  if (!path || !items?.length) planAcceptanceBySession.delete(sessionId);
  else planAcceptanceBySession.set(sessionId, { path, items: items.map((item) => ({ ...item })) });
}

/** Several rounds of one plan each carry a Todo panel; only the newest may show
 * the acceptance group, or one requirement would have competing checkboxes. */
function ownsPlanAcceptance(turn: OutputTurnElements): boolean {
  const path = turn.planPath;
  if (!path) return false;
  let owner: OutputTurnElements | undefined;
  for (const candidate of transcript.values()) if (candidate.planPath === path) owner = candidate;
  return owner === turn;
}

function acceptanceForTurn(sessionId: string | undefined, turn: OutputTurnElements): PlanAcceptanceItem[] {
  if (!sessionId || !turn.planPath) return [];
  const stored = planAcceptanceBySession.get(sessionId);
  if (!stored || stored.path !== turn.planPath || !ownsPlanAcceptance(turn)) return [];
  return stored.items;
}

/** One place computes the plan label, so the live row, a restored row and an
 * acceptance toggle cannot disagree about wording. */
function setPlanLabel(
  turn: OutputTurnElements,
  sessionId: string | undefined,
  events: readonly AgentStreamEvent[],
  error?: string,
  outcome?: PlanExecutionOutcome
): void {
  planLabelStates.set(turn, {
    sessionId, events,
    ...(error === undefined ? {} : { error }),
    ...(outcome === undefined ? {} : { outcome })
  });
  refreshPlanLabel(turn);
}

function refreshPlanLabel(turn: OutputTurnElements): void {
  const state = planLabelStates.get(turn);
  if (!state || !turn.planExecutionStatus) return;
  turn.planExecutionStatus.textContent = planExecutionLabel(state.events, state.error, state.outcome, acceptanceForTurn(state.sessionId, turn));
}

/** A toggle answered by the host refreshes every visible round of that plan:
 * only the owner shows the group, but every round shows the same label. */
function refreshVisiblePlanAcceptance(sessionId: string, planPath: string): void {
  for (const turn of transcript.values()) {
    if (turn.planPath !== planPath) continue;
    turn.mountedBody?.todos.setAcceptance(acceptanceForTurn(sessionId, turn));
    refreshPlanLabel(turn);
  }
}

/** Populate a history turn only when its disclosure is opened.  The shell
 * still exposes the input title and turn actions, while expensive Markdown,
 * syntax highlighting, diffs, and streamed process events stay out of the
 * tab-switch critical path. */
function hydrateStoredTurn(record: DextHistoryRecord, turn: OutputTurnElements, sessionId: string | undefined): void {
  if (turn.hydrated) return;
  withIsolatedAgentTrace(turn, () => renderStoredTurn(record, turn, sessionId));
  turn.hydrated = true;
}

function renderStoredTurn(record: DextHistoryRecord, turn: OutputTurnElements, sessionId: string | undefined): void {
  const body = turn.ensureBody();
  body.processDisclosure.open = false;
  const response = storedResponse(record);
  // The links come from the same stored text, so they arrive with the answer.
  if (record.changedFiles !== undefined) transcript.setChanges(turn, sessionId, record.id, turnChanges(record));

  // Plan turns use a more useful title once their response has been parsed.
  // Keep that JSON parse off the tab-switch path and update the lightweight
  // summary only after deferred hydration completes.
  const planExecution = response?.executions.find((item) => item.result.kind === "plan" && item.result.executePlan);
  const planResult = planExecution?.result.kind === "plan" ? planExecution.result : undefined;
  if (record.executePlan || planResult?.executePlan) {
    const planPath = record.planPath ?? planResult?.planPath;
    // The acceptance group is addressed by path, so the row keeps it too.
    if (planPath) {
      turn.title.setPlanPath(planPath);
      turn.planPath = planPath;
    }
    if (turn.planExecutionStatus) {
      turn.planExecutionStatus.hidden = false;
      setPlanLabel(turn, sessionId, record.process, record.error, record.planOutcome ?? planResult?.planOutcome);
    }
  }

  // Only the events whose cards sit outside Process (todos and agent questions)
  // paint here; the timeline itself waits for its first expand.
  for (const event of record.process) if (event.phase === "todo" || event.phase === "input") renderAgentEvent(event);
  if (agentStream) finishAgentProgress();
  const duration = response?.executions.reduce((total, item) => total + item.durationMs, 0) ?? 0;
  if (body.processMeta) body.processMeta.textContent = presentTurn({ durationMs: duration, timing: record.timing }).process.detail ?? "";
  body.setMetrics?.(turnUsage(record.process), record.timing);
  body.todos.setRunning(false);
  // Only the newest round of this plan gets the user's checkboxes; the others
  // pass an empty list so the same requirement is not offered twice.
  body.todos.setAcceptance(acceptanceForTurn(sessionId, turn));
  if (record.error) renderOutputError(record.error, response);
  else if (response) renderResult(response);
  else if (record.output) {
    body.output.append(jsonOutput(record.output));
    body.setOutputCopy?.(record.output);
  }
}

/** A stored turn's timeline is the expensive half (one row and one Markdown
 * parse per event), so it is built the first time the reader opens Process. */
function hydrateStoredProcess(record: DextHistoryRecord, turn: OutputTurnElements): void {
  if (turn.processPainted) return;
  turn.processPainted = true;
  withIsolatedAgentTrace(turn, () => {
    const replay = prepareHistoryTrace(record.process, record.spillLines);
    for (const event of replay) {
      if (event.phase === "todo" || event.phase === "input") continue;
      const button = !record.spillPath || event.spillLine === undefined ? undefined
        : turn.spillButton(event.phase === "tool" ? "Open command output" : "Open full process text", event.spillLine);
      renderAgentEvent(event, true, button);
    }
  });
}

function hydrateOutputTurnOnOpen(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLDetailsElement) || !target.open) return;
  const row = target.closest<HTMLElement>("details.output-turn");
  const turnId = row?.dataset.turnId;
  const turn = turnId ? transcript.get(turnId) : undefined;
  if (!turn) return;
  if (target === row) turn.hydrate?.();
  else if (target.dataset.turnSection === "process") turn.hydrateProcess?.();
  else return;
  // A hydrated turn can be far taller than its collapsed row. Following the
  // output has to survive that growth; a reader who scrolled away is unaffected.
  pinResultToBottom();
}

function bindStoredTurn(turn: OutputTurnElements, sessionId: string, record: DextHistoryRecord): void {
  turn.hydrate = () => hydrateStoredTurn(record, turn, sessionId);
  turn.hydrateProcess = () => hydrateStoredProcess(record, turn);
}

function createStoredTurn(session: SidebarHistorySession, index: number, open: boolean, parent?: DocumentFragment): OutputTurnElements {
  const record = session.turns[index]!;
  const turn = transcript.create(record.id, record.input, {
    startedAt: record.timing?.startedAt,
    createdAt: record.createdAt,
    lazy: true,
    open,
    sessionId: session.id,
    mode: record.mode,
    ...(record.executePlan ? { executePlan: true, ...(record.planPath ? { planPath: record.planPath } : {}) } : {}),
    ...(record.title ? { title: record.title } : {}),
    ...(record.spillPath ? { spill: record.spillLines ?? true } : {})
  }, parent);
  // Closed history rows need their final status before deferred hydration.
  if (record.executePlan && turn.planExecutionStatus) setPlanLabel(turn, session.id, record.process, record.error, record.planOutcome);
  const cleanCopy = session.forkSource?.mode === "clean" && record.sourceTurnId;
  if (cleanCopy || (index < (session.previewCount ?? 0) && !record.executePlan)) {
    turn.hydrate = () => {
      if (turn.disclosure.dataset.awaitingStoredTurn) return;
      turn.disclosure.dataset.awaitingStoredTurn = "true";
      vscode.postMessage({ type: "loadStoredTurn", sessionId: session.id, turnId: record.id });
    };
  } else bindStoredTurn(turn, session.id, record);

  return turn;
}

/** Prepend a page without moving the row the reader is looking at. */
function revealEarlierTurns(count = TRANSCRIPT_PAGE_SIZE): void {
  if (!earlierTurns) return;
  const { session, remaining } = earlierTurns;
  const first = elements.result.firstElementChild;
  const before = first?.getBoundingClientRect().top;
  const start = Math.max(0, remaining - count);
  const planRows: OutputTurnElements[] = [];
  transcript.prependPage(rows => {
    for (let index = start; index < remaining; index++) {
      const turn = createStoredTurn(session, index, false, rows);
      if (turn.planExecutionStatus) planRows.push(turn);
    }
  });
  for (const turn of planRows) refreshPlanLabel(turn);
  earlierTurns = start ? { session, remaining: start } : undefined;
  if (first && before !== undefined) elements.resultBody.scrollTop += first.getBoundingClientRect().top - before;
}

function renderOutputSession(session: SidebarHistorySession, replayTurnId?: string): void {
  const signature = conversationSignature(session);
  // The session payload is the authority for acceptance; the toggles below only
  // ever mirror what it said.
  storePlanAcceptance(session.id, session.planProgress?.path, session.planProgress?.acceptance);
  const sessionTurnIds = new Set(session.turns.map((turn) => turn.id));
  // A newly streamed row is newer than the last historical signature. Deleting
  // that row can return to the same signature while the DOM still contains it.
  const visibleTurnsMatch = transcript.size + (earlierTurns?.remaining ?? 0) === sessionTurnIds.size
    && [...transcript.keys()].every((turnId) => sessionTurnIds.has(turnId));
  if (!replayTurnId && browser.renderedId === session.id && browser.renderedSignature === signature && visibleTurnsMatch) {
    return;
  }
  if (browser.renderedId && browser.renderedId !== session.id) cacheRenderedConversation();

  // Normally the host sends the historical session before replaying an active
  // execution. A cache-ref miss can invert those two deliveries, however. In
  // that case retain the already-created live row while rebuilding the stored
  // rows, otherwise accepting the late session would erase the stream.
  const liveTurn = executing && activeExecutionSessionId === session.id && transcript.active && activeTurnId
    ? transcript.active
    : undefined;
  const liveTurnId = liveTurn ? activeTurnId : undefined;

  const cached = conversationViewCache.get(session.id);
  // Also verify turn identities. Older builds persisted a different id than
  // the live row, so blindly restoring such a snapshot would keep delete and
  // retry actions broken until the webview was fully reloaded.
  const cacheMatchesSession = cached
    && cached.turns.size + (cached.earlier?.remaining ?? 0) === sessionTurnIds.size
    && [...cached.turns.keys()].every((turnId) => sessionTurnIds.has(turnId));
  if (!replayTurnId && !liveTurn && cached && cached.signature === signature && cacheMatchesSession) {
    elements.result.replaceChildren(...cached.nodes);
    for (const turn of cached.turns.values()) turn.mountedBody?.questions.resume();
    restoreCachedAgentRenders(cached);
    earlierTurns = cached.earlier;
    transcript.clear();
    for (const [turnId, turn] of cached.turns) transcript.set(turnId, turn);
    transcript.active = cached.activeTurnId ? transcript.get(cached.activeTurnId) : [...transcript.values()].at(-1);
    // The anchor is intentionally not cached: a restored conversation starts its
    // stepping controls from the active turn, like a fresh render does.
    turnAnchorId = undefined;
    conversationViewCache.put(session.id, cached);
    browser.renderedId = session.id;
    browser.renderedSignature = signature;
    elements.resultSection.classList.remove("hidden");
    finishConversationLoading();
    scrollResultToBottom();
    return;
  }

  clearInputError();
  elements.result.replaceChildren();
  transcript.clear(liveTurn);
  transcript.active = undefined;
  turnAnchorId = undefined;
  const renderGeneration = browser.beginRender();
  // A running turn may already be saved, or may arrive separately after history.
  const latestTurnId = liveTurnId ?? replayTurnId ?? session.turns.at(-1)?.id;
  const start = Math.max(0, session.turns.length - TRANSCRIPT_PAGE_SIZE);
  earlierTurns = start ? { session, remaining: start } : undefined;
  for (let index = start; index < session.turns.length; index++) {
    const turnId = session.turns[index]!.id;
    if (turnId !== liveTurnId) createStoredTurn(session, index, turnId === latestTurnId);
  }
  const latestTurn = latestTurnId ? transcript.get(latestTurnId) : undefined;
  if (liveTurn && liveTurnId) {
    elements.result.append(liveTurn.disclosure);
    transcript.set(liveTurnId, liveTurn);
    transcript.active = liveTurn;
  }
  // Set these before scheduling the correction: scrollResultToBottom rejects
  // callbacks that no longer belong to the visible conversation.
  browser.renderedId = session.id;
  browser.renderedSignature = signature;
  elements.resultSection.classList.remove("hidden");
  // Let the empty viewport paint first. This prevents a large restored turn
  // from blocking wheel/touch input for the duration of Markdown rendering.
  requestAnimationFrame(() => {
    setTimeout(() => {
      if (!browser.isCurrentRender(renderGeneration, session.id)) return;
      if (latestTurn?.disclosure.open) latestTurn.hydrate?.();
      finishConversationLoading();
      scrollResultToBottom();
    }, 0);
  });
}

function renderOutputSessionRef(sessionId: string, signature: string, switchId?: number, hostInitiated = false): void {
  if (browser.renderedId === sessionId && browser.renderedSignature === signature) {
    return;
  }
  if (browser.renderedId && browser.renderedId !== sessionId) cacheRenderedConversation();
  const cached = conversationViewCache.get(sessionId);
  if (!cached || cached.signature !== signature) {
    vscode.postMessage({ type: "outputSessionRefMiss", sessionId, signature, ...(switchId !== undefined ? { switchId } : {}), ...(hostInitiated ? { hostInitiated: true as const } : {}) });
    return;
  }
  elements.result.replaceChildren(...cached.nodes);
  for (const turn of cached.turns.values()) turn.mountedBody?.questions.resume();
  restoreCachedAgentRenders(cached);
  earlierTurns = cached.earlier;
  transcript.clear();
  for (const [turnId, turn] of cached.turns) transcript.set(turnId, turn);
  transcript.active = cached.activeTurnId ? transcript.get(cached.activeTurnId) : [...transcript.values()].at(-1);
  turnAnchorId = undefined;
  conversationViewCache.put(sessionId, cached);
  browser.renderedId = sessionId;
  browser.renderedSignature = signature;
  elements.resultSection.classList.remove("hidden");
  finishConversationLoading();
  scrollResultToBottom();
}

function persistComposerDraft(source = composerSource()): void {
  if (!browser.activeId || restoringDraft) return;
  drafts.save(browser.activeId, source, attachments.all());
  pendingComposerDrafts.add(browser.activeId);
  scheduleDraftSave();
}

function scheduleDraftSave(): void {
  draftSaveTimer ??= window.setTimeout(flushDrafts, DRAFT_SAVE_INTERVAL_MS);
}

function flushDrafts(): void {
  window.clearTimeout(draftSaveTimer);
  draftSaveTimer = undefined;
  for (const sessionId of pendingComposerDrafts) {
    const draft = drafts.draft(sessionId);
    if (draft) vscode.postMessage({
      type: "composerDraft", sessionId, source: draft.source,
      attachments: draft.attachments.map(({ relativePath, name }) => ({ relativePath, name }))
    });
  }
  pendingComposerDrafts.clear();
  if (!pendingInteractionDrafts.size) return;
  const state = vscode.getState();
  const interactionDrafts = { ...state?.interactionDrafts };
  for (const [key, draft] of pendingInteractionDrafts) {
    delete interactionDrafts[key];
    if (Object.keys(draft).length) interactionDrafts[key] = draft;
  }
  pendingInteractionDrafts.clear();
  const entries = Object.entries(interactionDrafts).slice(-32);
  while (JSON.stringify(entries).length > 200000) entries.shift();
  vscode.setState({ ...state, interactionDrafts: Object.fromEntries(entries) });
}

window.addEventListener("pagehide", flushDrafts);
window.addEventListener("blur", flushDrafts);
document.addEventListener("visibilitychange", () => { if (document.hidden) flushDrafts(); });

function restoreComposerDraft(sessionId: string): void {
  const draft = drafts.draft(sessionId);
  restoringDraft = true;
  try {
    attachments.clear();
    editor?.restoreDraft(draft?.source ?? "");
    for (const attachment of draft?.attachments ?? []) {
      attachments.add(attachment.relativePath, attachment.webviewUri, attachment.name);
    }
  } finally {
    restoringDraft = false;
  }
  updateRunState();
}

function scheduleComposerDraftRestore(sessionId: string, switchId?: number): void {
  referenceFocus.reset();
  requestAnimationFrame(() => {
    if (browser.activeId !== sessionId) return;
    if (switchId !== undefined && switchId !== browser.switchId) return;
    restoreComposerDraft(sessionId);
  });
}

function clearSubmittedInput(): void {
  composer().setValue("");
  // The chips stand for references that just left the composer with the turn,
  // so they go with it. The files stay on disk because the recorded turn and
  // its history entry still point at them.
  attachments.clear();
  persistComposerDraft();
  flushDrafts();
}

elements.run.addEventListener("click", () => (executing ? stopExecution() : run()));
// Leave Monaco's insert-line-before shortcut intact outside a steerable draft.
elements.codeEditor.addEventListener("keydown", event => {
  if (event.key !== "Enter" || !event.shiftKey || !hasCommandModifier(event) || event.isComposing || !canSteer() || inputMode === "code" || !composerSource().trim()) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) steerDraft();
}, true);
elements.dismissInputError.addEventListener("click", () => {
  clearInputError();
  composer().focus();
});
elements.planTarget.addEventListener("click", () => {
  if (activePlanPath) vscode.postMessage({ type: "openFileReference", reference: activePlanPath });
  else vscode.postMessage({ type: "choosePlan" });
});
elements.planChoose.addEventListener("click", () => vscode.postMessage({ type: "choosePlan" }));
elements.planEdit.addEventListener("click", () => {
  if (!activePlanPath || inputMode !== "ask" || targetSelectionLocked()) return;
  inputMode = "plan";
  submitAgentSelection({});
  editor?.focus();
});
elements.planDetach.addEventListener("click", () => {
  if (!activePlanPath || !browser.activeId || targetSelectionLocked()) return;
  vscode.postMessage({ type: "detachPlan", sessionId: browser.activeId, planPath: activePlanPath });
});
elements.planBuild.addEventListener("click", () => {
  if (planStatus === "running" && executing) {
    stopExecution();
    return;
  }
  if (!activePlanPath || executing) return;
  // The host answers with a planContext message (and an error when it refuses),
  // so the toolbar reports the wait from the click onwards.
  if (browser.activeId) pendingBuilds.set(browser.activeId, activePlanPath);
  vscode.postMessage({ type: "buildPlan", planPath: activePlanPath });
  updateRunState();
});
elements.result.addEventListener("click", openOutputLink);
document.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : undefined;
  const button = target?.closest<HTMLButtonElement>("button.markdown-code-copy[data-copy]");
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  void clipboard.write(button.dataset.copy ?? "").then((success) => {
    if (!success) return;
    button.classList.replace("codicon-copy", "codicon-check");
    window.setTimeout(() => button.classList.replace("codicon-check", "codicon-copy"), 900);
  });
});
elements.result.addEventListener("toggle", hydrateOutputTurnOnOpen, true);
elements.result.addEventListener("toggle", (event) => {
  if (event.target instanceof HTMLDetailsElement && event.target.open) trace.revealPending(event.target);
}, true);
elements.result.addEventListener("toggle", rememberNavigationTurn, true);
// Expanding a command's output or a stored turn changes the height under the
// reader. A following reader keeps the newest output in view; one who scrolled
// away is left where they are.
elements.result.addEventListener("toggle", () => scroll.pin(), true);
// The block the reader just unfolded is what they want to read, so the view
// holds the header they clicked instead of being pulled to the live end.
// Following resumes from the jump control or by scrolling back to the end.
elements.result.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : undefined;
  const filter = target?.closest<HTMLElement>(".process-filter [data-process-view]");
  if (filter && filter.getAttribute("aria-pressed") !== "true") {
    const textOnly = filter.dataset.processView === "text";
    scroll.holdPosition();
    transcript.setProcessFilter(textOnly);
    vscode.postMessage({ type: "setProcessFilter", textOnly });
  }
  if (target?.closest("summary") && !target.closest("button")) {
    if (target.closest(".output-turn > summary")) positions.record();
    scroll.holdPosition();
  }
}, true);
elements.resultBody.addEventListener("scroll", () => {
  positions.scrolled();
  if (earlierTurns && elements.resultBody.scrollTop < elements.resultBody.clientHeight / 2
    && !elements.resultBody.dataset.loading) revealEarlierTurns();
  scroll.onScroll();
}, { passive: true });
let suppressJumpRailClick = false;
const jumpRailSelector = ".stream-jump-top, .stream-jump-prev-turn, .stream-jump-next-turn, .stream-jump-latest";
elements.resultSection.addEventListener("pointerdown", (event) => {
  const target = event.target instanceof Element ? event.target : undefined;
  if (!target?.closest(jumpRailSelector)) return;
  // A drag can release outside the button without ever dispatching a click.
  suppressJumpRailClick = false;
  scroll.beginJumpRailPointer(event);
}, true);
const moveJumpRailPointer = (event: PointerEvent): void => {
  if (!scroll.moveJumpRailPointer(event)) return;
  suppressJumpRailClick = true;
  event.preventDefault();
};
elements.resultSection.addEventListener("pointermove", moveJumpRailPointer, { capture: true, passive: false });
window.addEventListener("pointermove", moveJumpRailPointer, { passive: false });
elements.resultBody.addEventListener("pointerdown", (event) => {
  // Overlay scrollbars report no width through offsetWidth/clientWidth, even
  // though their thumb still receives pointer input. The controller keeps a
  // narrow fallback hit strip so releasing that thumb at the track end snaps.
  if (scroll.beginPointerGesture(event)) positions.beginScroll();
}, { passive: true });
const endResultScrollGesture = (event: PointerEvent): void => {
  // A drag whose height was measured before the last batch can stop short of
  // the real end. Releasing against the track's end still means "newest
  // output", so the controller snaps with the height of this frame.
  if (scroll.endJumpRailPointer()) {
    suppressJumpRailClick = event.type === "pointerup";
    event.preventDefault();
  }
  // Touch scrolling can cancel pointer events before the finger lifts.
  if (event.pointerType === "touch") return;
  if (event.type === "pointerup") scroll.endPointerGesture(event);
  else scroll.endPointerGesture();
};
// On the window: a drag that ends outside the panel must still end the gesture.
window.addEventListener("pointerup", endResultScrollGesture, { passive: false });
window.addEventListener("pointercancel", endResultScrollGesture, { passive: false });
window.addEventListener("blur", () => {
  scroll.endJumpRailPointer();
  scroll.endPointerGesture();
  suppressJumpRailClick = false;
});
elements.resultBody.addEventListener("wheel", (event) => {
  // Wheeling up is a deliberate move into earlier output. Wheeling down is
  // handled by the scroll handler, so returning to the end resumes following.
  if (event.deltaY) positions.beginScroll(true);
  scroll.onWheel(event.deltaY);
}, { passive: true });
elements.resultBody.addEventListener("touchstart", () => {
  positions.beginScroll();
  scroll.beginTouchGesture();
}, { passive: true });
for (const type of ["touchend", "touchcancel"]) {
  elements.resultBody.addEventListener(type, () => scroll.endPointerGesture(), { passive: true });
}
// #result-body is focusable so the jump control can hand the reader a keyboard
// scroller; these are the keys that move it.
elements.resultBody.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || (event.target instanceof Element && event.target.closest(".interaction-form"))) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true], .monaco-editor")) return;
  if (!event.repeat && ["PageDown", "PageUp", "ArrowUp", "ArrowDown"].includes(event.key)) positions.beginScroll();
  scroll.onKeydown(event);
});
function jumpToLastMessage(): void {
  positions.record();
  scroll.followToBottom();
  elements.resultBody.focus({ preventScroll: true });
}

function jumpToFirstMessage(): void {
  positions.record();
  if (earlierTurns) revealEarlierTurns(earlierTurns.remaining);
  scroll.jumpToTop();
}

jumpToLatest.addEventListener("click", () => {
  if (suppressJumpRailClick) {
    suppressJumpRailClick = false;
    return;
  }
  jumpToLastMessage();
});
jumpToTop.addEventListener("click", () => {
  if (suppressJumpRailClick) {
    suppressJumpRailClick = false;
    return;
  }
  jumpToFirstMessage();
});
jumpToPrevTurn.addEventListener("click", () => {
  if (suppressJumpRailClick) {
    suppressJumpRailClick = false;
    return;
  }
  positions.record();
  scroll.jumpToPreviousTurn();
});
jumpToNextTurn.addEventListener("click", () => {
  if (suppressJumpRailClick) {
    suppressJumpRailClick = false;
    return;
  }
  positions.record();
  scroll.jumpToNextTurn();
});
elements.problems.addEventListener("click", () => composer().goToFirstDiagnostic());
elements.resourceTarget.addEventListener("click", () => sendResourceAction(activeResource()?.draft || activeResource()?.target ? "openResource" : "chooseResource"));
elements.resourceChoose.addEventListener("click", () => {
  const resource = activeResource();
  const sessionId = browser.activeId;
  const choose = (): void => {
    if (browser.activeId === sessionId && activeResource() === resource) sendResourceAction("chooseResource");
  };
  if (resource?.draft) void openConfirmationDialog("Discard the current resource draft and select another resource?", choose);
  else choose();
});
elements.resourceFlow.addEventListener("click", () => sendResourceAction("resourceFlow"));
elements.resourceUndo.addEventListener("click", () => sendResourceAction("undoResource"));
elements.resourceDiscard.addEventListener("click", () => sendResourceAction("discardResource"));
elements.resourceSave.addEventListener("click", () => sendResourceAction("saveResource"));

// Target selection owns drops only on the Plan/Resource target controls.
// The editor itself keeps handling file drops as references in the input.
const planTargetGroup = elements.planTarget.closest<HTMLElement>(".plan-target-group");
const resourceTargetGroup = elements.resourceTarget.closest<HTMLElement>(".plan-target-group");
function targetSelectionLocked(): boolean {
  return composerSelectionLocked() || (!activeResource() && planStatus === "running");
}
function bindTargetFileSelection(target: HTMLElement | null, kind: "plan" | "resource"): (() => void) | undefined {
  if (!target) return undefined;
  const canSelect = (): boolean => kind === "resource" ? !!activeResource() : !activeResource() && !elements.planToolbar.hidden;
  return bindFileDropTarget(target, {
    dragover: (event) => {
      if (!canSelect() || !isFileDrag(event)) return false;
      event.preventDefault();
      const effect = targetSelectionLocked() ? "none" : fileSelectionDropEffect(event.dataTransfer!.effectAllowed);
      event.dataTransfer!.dropEffect = effect;
      target.classList.toggle("file-drop-shift", event.shiftKey && effect !== "none");
      return true;
    },
    drop: (event) => {
      target.classList.remove("file-drop-shift");
      if (!canSelect() || !isFileDrag(event)) return false;
      event.preventDefault();
      // Dropping without Shift on the target control is intentionally a no-op.
      if (!event.shiftKey || targetSelectionLocked()) return true;
      const paths = droppedFilePaths(event.dataTransfer);
      if (paths.length !== 1) {
        renderError(new Error(paths.length ? "Drop one target file at a time." : "The dropped file did not include a path. Drag a file from the VS Code Explorer."));
        return true;
      }
      const resource = activeResource();
      const sessionId = browser.activeId;
      if (kind === "resource" && !sessionId) return true;
      const submit = (): void => {
        if (kind === "resource" && (browser.activeId !== sessionId || activeResource() !== resource)) return;
        if (targetSelectionLocked()) return;
        clearInputError();
        if (kind === "resource" && sessionId) {
          resourceErrors.delete(sessionId);
          resourcePending.add(sessionId);
        }
        vscode.postMessage({ type: "selectDroppedFile", target: kind, path: paths[0]!, ...(sessionId ? { sessionId } : {}) });
        updateRunState();
      };
      if (resource?.draft) void openConfirmationDialog("Discard the current resource draft and select another resource?", submit);
      else submit();
      return true;
    },
    leave: () => target.classList.remove("file-drop-shift")
  });
}
const removePlanTargetFileDrop = bindTargetFileSelection(planTargetGroup, "plan");
const removeResourceTargetFileDrop = bindTargetFileSelection(resourceTargetGroup, "resource");
elements.attachFiles.addEventListener("click", () => {
  referenceFocus.reset();
  vscode.postMessage({ type: "chooseFiles" });
});
let composerCollapsed = false;
function setComposerCollapsed(collapsed: boolean): void {
  composerCollapsed = collapsed;
  elements.inputSection.classList.toggle("composer-collapsed", collapsed);
  elements.composerCollapse.setAttribute("aria-expanded", String(!collapsed));
  elements.composerCollapse.title = collapsed ? "Expand input" : "Collapse input";
  elements.composerCollapse.setAttribute("aria-label", elements.composerCollapse.title);
  const icon = elements.composerCollapse.querySelector<HTMLElement>("i");
  if (icon) icon.className = `codicon codicon-chevron-${collapsed ? "up" : "down"}`;
  if (!collapsed) composer().focus();
}
elements.composerCollapse.addEventListener("click", () => setComposerCollapsed(!composerCollapsed));
for (const button of [elements.resourceSourceDescribe, elements.resourceSourceImport]) {
  button.addEventListener("click", () => {
    if (composerSelectionLocked()) return;
    const next = button.dataset.resourceSource;
    if (next !== "describe" && next !== "import") return;
    resourceSource = next;
    renderResourceControls();
    updateRunState();
    composer().focus();
  });
}
elements.composerMore.addEventListener("click", (event) => {
  event.stopPropagation();
  closeComposerMenus();
  const controls = elements.composerMore.closest(".composer-controls");
  const open = !controls?.classList.contains("show-extra");
  controls?.classList.toggle("show-extra", open);
  elements.composerMore.setAttribute("aria-expanded", String(open));
  if (open) {
    controls?.querySelector<HTMLButtonElement>(".composer-extras .composer-menu:not([hidden]) > button")?.focus();
  }
});
for (const item of composerMenus) {
  item.control.addEventListener("click", () => toggleComposerMenu(item.menu));
  const shell = item.control.closest<HTMLElement>(".composer-menu");
  shell?.addEventListener("focusout", (event) => {
    if (!item.menu.hidden && event.relatedTarget instanceof Node && !shell.contains(event.relatedTarget)) {
      closeComposerMenus();
    }
  });
}
document.addEventListener("click", (event) => {
  if (event.target instanceof Element && event.target.closest(".composer-menu")) return;
  closeComposerExtras();
  closeComposerMenus();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (elements.composerMore.getAttribute("aria-expanded") === "true") elements.composerMore.focus();
  closeComposerExtras();
  closeComposerMenus();
});
const showInputNotifications = createInputNotificationView((id, open) => {
  vscode.postMessage({ type: "inputNotificationAction", id, open });
});
window.addEventListener("message", (event: MessageEvent<WebviewResponse>) => {
  const message = event.data;
  if (message.type === "conversationMatches") {
    if (message.sessionId !== browser.activeId) return;
    const hits = [...message.turnIds];
    // The newest exchange may still be streaming and absent from saved history.
    const latest = transcript.last()?.disclosure;
    const id = latest?.dataset.turnId;
    if (id && !hits.includes(id) && [...latest.querySelectorAll(".output-turn-title, .turn-output-body")]
      .some(node => node.textContent?.toLocaleLowerCase().includes(message.query.toLocaleLowerCase()))) hits.push(id);
    conversationFind.accept(message.sessionId, message.query, hits);
    return;
  }
  if (message.type === "processFilter") {
    transcript.setProcessFilter(message.textOnly);
    return;
  }
  if (message.type === "inputNotifications") {
    showInputNotifications(message.ids);
    return;
  }
  if (clipboard.accept(message) || fileSearch.accept(message) || fileDrop.accept(message)) return;
  if (message.type === "steering") {
    if (message.available) steerableTurns.add(message.turnId);
    else steerableTurns.delete(message.turnId);
    if (message.turnId === activeTurnId) {
      renderQueuedTurn();
      editor?.setPlaceholder(composerPlaceholder(activeResource()));
    }
    return;
  }
  if (message.type === "steerResult") {
    if (queuedTurns.acknowledge(message.sessionId, !message.error, message.turnId)) {
      if (message.error) queueErrors.set(message.sessionId, message.error);
      persistQueuedTurns();
      renderQueuedTurn();
      if (!message.error) flushQueuedTurn();
      return;
    }
    const sent = sendingInstructions.get(message.turnId);
    sendingInstructions.delete(message.turnId);
    if (message.sessionId === browser.activeId) {
      if (message.error) renderInputError(message.error);
      else if (sent === composerSource()) clearSubmittedInput();
      renderQueuedTurn();
    } else if (!message.error && sent && drafts.draft(message.sessionId)?.source === sent) {
      drafts.delete(message.sessionId);
      vscode.postMessage({ type: "composerDraft", sessionId: message.sessionId, source: "", attachments: [] });
    }
    return;
  }
  if (message.type === "queueRejected") {
    if (!queuedTurns.acknowledge(message.sessionId, false)) return;
    queueErrors.set(message.sessionId, message.message);
    persistQueuedTurns();
    renderQueuedTurn();
    return;
  }
  if (message.type === "executing") {
    if (message.value) {
      if (message.canSteer) steerableTurns.add(message.turnId);
      if (message.queued && queuedTurns.acknowledge(message.sessionId, true)) {
        persistQueuedTurns();
        renderQueuedTurn();
      }
    } else steerableTurns.delete(message.turnId);
  }
  if (message.type === "executionFailed" || (message.type === "execution" && message.response.executions.some(
    item => item.result.kind === "plan" && item.result.planOutcome && item.result.planOutcome.status !== "completed"
  ))) {
    queuedTurns.pause(message.sessionId);
    persistQueuedTurns();
    renderQueuedTurn();
  }
  if (message.type === "state") {
    lastSidebarState = message.state;
    const themeKey = JSON.stringify([message.state.theme, message.state.diagnostics]);
    if (themeKey !== renderedThemeKey) {
      renderedThemeKey = themeKey;
      applySidebarTheme(message.state);
    }
    // Controls are conversation-scoped, unlike the theme above.
    renderAgentControls(message.state);
  }
  if (message.type === "inputKind") {
    inputKind = message.kind;
    updateRunState();
  }
  if (message.type === "insertFileReferences") {
    referenceFocus.target(composer()).insertFileReferences(message.expressions);
  }
  if (message.type === "insertReview") {
    referenceFocus.target(composer()).insertReview(message.text);
  }
  if (message.type === "insertOutputSelection") {
    referenceFocus.target(composer()).insertOutputSelection(message.text);
  }
  if (message.type === "insertUiExample") {
    const hasUi = /^\s*import\s*\{([^}]*,)?\s*ui\s*(,[^}]*)?\}\s*from\s*["']dext["']/m.test(composerSource());
    composer().insertText(hasUi ? message.snippet : message.code);
    persistComposerDraft();
    composer().focus();
  }
  if (message.type === "insertAnnotations") {
    // The annotation tab composed this block; keep the caret in Input so the
    // next keystroke continues the message the user is writing.
    if (message.previous) composer().replaceText(message.previous, message.text);
    else composer().insertText(message.text);
    persistComposerDraft();
    composer().focus();
  }
  if (message.type === "attachmentFailed") {
    pendingAttachments.get(message.requestId)?.reject(new Error(message.message));
    pendingAttachments.delete(message.requestId);
    return;
  }
  if (message.type === "imageAttachment") {
    if (message.requestId !== undefined) {
      pendingAttachments.get(message.requestId)?.resolve(message);
      pendingAttachments.delete(message.requestId);
    } else {
      attachments.add(message.relativePath, message.webviewUri, message.name);
      composer().insertFileReferences([`@${message.relativePath}`]);
    }
  }
  if (message.type === "composerDrafts") {
    drafts.replace(message.drafts);
    // Anything already typed in this document wins over the stored copy.
    if (browser.activeId && !editor?.source) restoreComposerDraft(browser.activeId);
  }
  if (message.type === "outputSession") {
    if (message.switchId !== undefined && message.switchId !== browser.switchId) return;
    // History can delete a turn in another tab. Do not keep that tab's stale
    // DOM just because its snapshot must not replace the visible conversation.
    if (message.session.id !== browser.activeId) conversationViewCache.delete(message.session.id);
    // A pre-click payload can arrive after the local tab selection.  It has
    // no switch id to reject, so also require it to match the visible tab.
    if (!message.hostInitiated && browser.activeId && message.session.id !== browser.activeId) return;
    // A live row may have been restored before a delayed historical payload.
    // Rebuilding the session in that case would silently remove the running
    // turn from the pane.
    if (executing && transcript.active && activeTurnId && message.session.id === browser.activeId
      && elements.resultBody.dataset.loading !== "true") return;
    renderOutputSession(message.session, message.liveTurnId);
    if (!editor) requestAnimationFrame(() => setTimeout(composer, 0));
  }
  if (message.type === "storedTurn" && message.sessionId !== browser.renderedId) {
    // A switch can detach a still-loading preview. A cache miss on return
    // requests a fresh snapshot instead of leaving an unanswered placeholder.
    const cached = conversationViewCache.get(message.sessionId);
    if (cached?.turns.get(message.turn.id)?.disclosure.dataset.awaitingStoredTurn) conversationViewCache.delete(message.sessionId);
  }
  if (message.type === "storedTurn" && message.sessionId === browser.renderedId) {
    const turn = transcript.get(message.turn.id);
    if (turn?.disclosure.dataset.awaitingStoredTurn) {
      delete turn.disclosure.dataset.awaitingStoredTurn;
      bindStoredTurn(turn, message.sessionId, message.turn);
      if (turn.disclosure.open) {
        turn.hydrate?.();
        positions.restore(message.turn.id);
        conversationFind.highlight(message.turn.id, turn.disclosure);
      }
    }
  }
  if (message.type === "outputSessionRef") {
    if (message.switchId !== undefined && message.switchId !== browser.switchId) return;
    if (!message.hostInitiated && browser.activeId && message.sessionId !== browser.activeId) return;
    if (executing && transcript.active && activeTurnId && message.sessionId === browser.activeId) return;
    renderOutputSessionRef(message.sessionId, message.signature, message.switchId, message.hostInitiated === true);
  }
  if (message.type === "activeConversation") {
    if (message.switchId !== undefined && message.switchId !== browser.switchId) return;
    // Messages emitted by refreshes before a click have no switch id.  Once
    // the tab press has committed locally, an older active-id must not undo
    // that selection (and trigger another layout/scroll pass).
    if (!message.hostInitiated && message.switchId === undefined && browser.activeId && message.activeId !== browser.activeId) return;
    // History actions (Continue/Fork) activate a conversation from the host,
    // without going through selectConversation(). Clear the previous tab's
    // execution state before its historical DOM is restored; otherwise the
    // old live row can be appended to the newly selected conversation.
    const activeChanged = browser.activeId !== message.activeId;
    if (activeChanged) {
      leaveConversation();
      executing = false;
      stopping = false;
      activeTurnId = undefined;
      activeExecutionSessionId = undefined;
      clearVisibleConversation();
    }
    browser.activeId = message.activeId;
    if (activeChanged) scheduleComposerDraftRestore(message.activeId, message.switchId);
    if (message.resource) resourceSessions.set(message.activeId, message.resource);
    else resourceSessions.delete(message.activeId);
    selectRenderedConversationTab(elements.conversationTabs, elements.resultSection, message.activeId);
    if (lastSidebarState) renderAgentControls({ ...lastSidebarState, agentSelection: message.selection });
    activePlanPath = message.planPath;
    planStatus = message.planStatus;
    renderPlanToolbar();
  }
  if (message.type === "conversations") {
    if (message.switchId !== undefined && message.switchId !== browser.switchId) return;
    if (!message.hostInitiated && message.switchId === undefined && browser.activeId && message.activeId !== browser.activeId) return;
    if (message.resource) resourceSessions.set(message.activeId, message.resource);
    else resourceSessions.delete(message.activeId);
    renderConversations(message.sessions, message.activeId);
    if (message.selection && lastSidebarState) {
      renderAgentControls({ ...lastSidebarState, agentSelection: message.selection });
    }
    if (message.planStatus) {
      activePlanPath = message.planPath;
      planStatus = message.planStatus;
      renderPlanToolbar();
    }
  }
  if (message.type === "planContext") {
    // The host answers a Build with planContext: "running" once it accepts the
    // plan, or the unchanged status when it refuses it. Either way the wait that
    // Build was reporting is over and the host's own state takes over.
    pendingBuilds.delete(message.sessionId);
    if (message.sessionId !== browser.activeId) return;
    activePlanPath = message.path;
    planStatus = message.status;
    renderPlanToolbar();
  }
  if (message.type === "planAcceptance") {
    // The host persisted the new state; re-render from it rather than from the
    // click, so a rejected toggle cannot stay checked.
    storePlanAcceptance(message.sessionId, message.planPath, message.items);
    if (message.sessionId === browser.activeId) refreshVisiblePlanAcceptance(message.sessionId, message.planPath);
  }
  if (message.type === "resourceContext") {
    resourceSessions.set(message.sessionId, message.resource);
    if (message.busy) resourcePending.add(message.sessionId);
    else resourcePending.delete(message.sessionId);
    if (message.sessionId === browser.activeId && sidebarState) renderAgentControls(sidebarState);
  }
  if (message.type === "forkChoices") selectForkTurns(message, request => vscode.postMessage(request));
  if (message.type === "agentSettings") {
    closeComposerMenus();
    const reply = { type: "agentSettingsResult", requestId: message.requestId } as const;
    void editAgentSettings(message.profiles).then(settings => vscode.postMessage({ ...reply, ...(settings && { settings }) }),
      error => {
        vscode.postMessage({ ...reply, unavailable: true });
        console.error("Unable to open Agent settings", error);
      });
  }
  if (message.type === "mcpAssistant") mcp.open(message.scope);
  if (message.type === "mcpProgress") mcp.progress(message.requestId, message.event);
  if (message.type === "mcpToolsDiscovered") mcp.toolsDiscovered(message.requestId, message.tools, message.warning);
  if (message.type === "mcpGenerated") mcp.generated(message.requestId, message.server);
  if (message.type === "mcpCreated" && message.requestId) mcp.created(message.requestId);
  if (message.type === "display" && message.sessionId === browser.activeId && message.turnId === activeTurnId) {
    appendDisplay(message.step, message.index, message.componentId);
  }
  if (message.type === "execution") {
    // A background turn changes the session while its DOM may be cached.
    // Drop that snapshot so returning to the tab renders the new turn once.
    conversationViewCache.delete(message.sessionId);
    // The turn this build was waiting for has run; the toolbar shows its result.
    pendingBuilds.delete(message.sessionId);
  }
  if (message.type === "execution" && message.sessionId === browser.activeId) {
    transcript.select(message.turnId);
    const planResult = message.response.executions.find((execution) => execution.result.kind === "plan" && execution.result.executePlan)?.result;
    // Acceptance is part of the label, so the live row must read the same list a
    // reload would; otherwise it says Completed and then becomes "awaiting".
    if (transcript.active?.planExecutionStatus && !transcript.active.planExecutionStatus.hidden) {
      setPlanLabel(transcript.active, message.sessionId, [], undefined, planResult?.kind === "plan" ? planResult.planOutcome : undefined);
    }
    renderResult(message.response);
  }
  if (message.type === "executionFailed") {
    conversationViewCache.delete(message.sessionId);
    pendingBuilds.delete(message.sessionId);
  }
  if (message.type === "executionFailed" && message.sessionId === browser.activeId) {
    transcript.select(message.turnId);
    if (transcript.active?.planExecutionStatus && !transcript.active.planExecutionStatus.hidden) {
      setPlanLabel(transcript.active, message.sessionId, [], message.message, message.planOutcome);
    }
    renderOutputError(message.message, message.response);
  }
  if (message.type === "turnTiming" && message.sessionId === browser.activeId && message.turnId === activeTurnId) {
    transcript.get(message.turnId)?.ensureBody().setMetrics?.(agentTokenUsage, message.timing);
  }
  if (message.type === "agentEvent" && message.sessionId === browser.activeId) {
    if (pendingAgentEventBatches.length) flushAgentEventBatches();
    renderAgentEvent(message.event);
    if (scroll.consumeForcedInitialScroll()) {
      scrollResultToBottom();
    } else {
      pinResultToBottom();
    }
  }
  if (message.type === "agentEvents"
    && (message.switchId === undefined || message.switchId === browser.switchId)
    && message.sessionId === browser.activeId) {
    queueAgentEvents(message.sessionId, message.events);
  }
  if (message.type === "focusAgentInput" && message.sessionId === browser.activeId) {
    pendingAgentInputFocus = message;
    focusPendingAgentInput();
  }
  if (message.type === "executing"
    && (message.switchId === undefined || message.switchId === browser.switchId)
    && (message.sessionId === browser.activeId || mcp.owns(message.turnId, message.value))
  ) {
    // MCP manifest generation belongs to the dialog, not to a conversation turn.
    if (mcp.updateExecution(message.turnId, message.value)) return;
    // The last batch can arrive in the same frame as completion. Apply it
    // before freezing the command counts and moving metrics to the footer.
    if (!message.value) flushAgentEventBatches();
    executing = message.value;
    if (message.value) {
      if (message.switchId !== undefined) {
        // The row is appended after the restored conversation's initial
        // scroll correction. Keep the replay pinned to the newest event.
        scroll.forceInitialBottom();
        scrollResultToBottom();
      }
      activeTurnId = message.turnId;
      activeExecutionSessionId = message.sessionId;
      stopping = false;
      const existingTurn = transcript.get(message.turnId);
      if (existingTurn) {
        transcript.active = existingTurn;
      } else {
        transcript.create(message.turnId, message.source ?? "Dext turn", {
          startedAt: message.startedAt,
          mode: message.mode,
          ...(message.executePlan ? { executePlan: true } : {}),
          ...(message.planPath ? { planPath: message.planPath } : {})
        });
        resetAgentTrace();
        startAgentProgress();
      }
      message.displays?.forEach((step, index) => appendDisplay(step, index));
      // A new or resumed live turn becomes the turn the stepping controls move
      // around; transcript.create already collapsed the exchange before it.
      turnAnchorId = message.turnId;
      transcript.active?.ensureBody().todos.setRunning(true);
      transcript.active?.ensureBody().questions?.setRunning(true);
      elements.resultSection.classList.remove("hidden");
    } else {
      scroll.consumeForcedInitialScroll();
      if (activeTurnId === message.turnId) activeTurnId = undefined;
      if (activeExecutionSessionId === message.sessionId) activeExecutionSessionId = undefined;
      stopping = false;
      const ended = transcript.select(message.turnId);
      // The live row never reads a stored record, so its changed files arrive
      // with this message instead.
      if (ended && message.changes?.length) transcript.setChanges(ended, message.sessionId, message.turnId, message.changes);
      finishAgentProgress();
      ended?.ensureBody().setMetrics?.(agentTokenUsage, message.timing);
      if (transcript.active) {
        transcript.active.ensureBody().processDisclosure.open = false;
        // Collapsing the process timeline changes the height around the reader;
        // a following reader keeps the reply end.
        pinResultToBottom();
      }
    }
    updateRunState();
    renderQueuedTurn();
    if (!executing) flushQueuedTurn();
  }
  if (message.type === "error") {
    if (message.mcpRequestId) { mcp.fail(message.mcpRequestId, message.message); return; }
    // A refused request will never send the state message its control was
    // waiting for, so the pending wait ends here.
    if (message.sessionId) pendingBuilds.delete(message.sessionId);
    else pendingBuilds.clear();
    if (message.sessionId && resourceSessions.has(message.sessionId)) {
      resourcePending.delete(message.sessionId);
      resourceErrors.set(message.sessionId, message.message);
      if (message.sessionId !== browser.activeId) return;
    }
    renderInputError(message.message);
    // A rejected request still owns whatever it disabled when it was sent, such
    // as Plan's Build button, so re-render instead of waiting for a state message.
    updateRunState();
  }
  if (message.type === "setInput") {
    composer().setValue(message.source);
    composer().focus();
  }
  if (message.type === "focusEditor") composer().focus();
  if (message.type === "focusInput") referenceFocus.target(composer()).focus();
  if (message.type === "triggerSuggest") composer().triggerSuggest();
  if (message.type === "triggerParameterHints") composer().triggerParameterHints();
});

window.addEventListener("unload", () => {
  removePlanTargetFileDrop?.();
  removeResourceTargetFileDrop?.();
  transcript.clear();
  scroll.dispose();
  clipboard.dispose();
  fileDrop.dispose();
  queueEditor?.field.disable();
  editor?.destroy();
});

queuedTurns.replace(vscode.getState()?.queuedTurns ?? {}, vscode.getState()?.pausedQueues);
updateRunState();
vscode.postMessage({ type: "ready" });
