import { agentInputCard, interactionCardClass, renderInteractionAnswer, renderInteractionHistory } from "./uiInteractionPresentation.js";
import { readHistoryResponse } from "../domain/historyResponse.js";
import { turnChanges, type TurnChange } from "../domain/turnDiff.js";
import { turnMetrics } from "./turnMetrics.js";
import { FileReferenceChip, fileReferenceChipDescriptor } from "../../../shared/ui/components/content/fileReferenceChip.js";
import { renderUiButton, renderToolbar } from "../../../shared/ui/components/pageControls.js";
import { renderTurnChanges, renderTurnChangeLink, renderTurnChangeRow, renderCompaction, renderInputSource, renderInstructionGroup, renderInstructionText, renderSingleInstruction, renderProcessFilter, renderTurnSection, renderTurnHeader, renderTurnOutput, renderTurnMarkdown, renderTurnJson, renderTurnResult, renderTurnMessage, renderTurnSteps, renderTurnError } from "./turnComponents.js";
import { htmlUiAdapter, type HtmlFragment } from "../../../shared/ui/rendering/htmlUiAdapter.js";
import { CodeBlock, Markdown } from "../../../shared/ui/components/content/contentComponents.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/ui/components/content/disclosure.js";
import { renderFeedback } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import {
  TraceChevron, TraceDescription, TraceTitle
} from "../../../shared/ui/components/content/traceComponents.js";
import { latestAgentTodos, renderAgentTodos, planExecutionLabel } from "./agentTodoPresentation.js";
import type { AgentStreamEvent, InputExecutionResponse, PlanAcceptanceItem, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import { DEFAULT_HISTORY_LIMITS, type DextHistoryRecord, type DextHistorySession, type DextHistorySummary } from "../contracts/history.js";
import {
  TURN_FORK_ACTION, TURN_COPY_ACTION, TURN_COPY_INPUT_ACTION, TURN_ADD_TO_INPUT_ACTION, TURN_DELETE_ACTION, presentTurn,
  turnTimestamp, turnSteps, turnUsage, presentTurnMode, turnOutputCopyText, type TurnRenderModel
} from "./turnPresentation.js";
import { isUserInstruction, processCopyText, presentAgentMessage } from "./agentMessagePresentation.js";
import { prepareHistoryTrace, type HistoryTraceEvent } from "../domain/agentTraceReplay.js";
import { truncateMiddle, TRUNCATION_MARKER } from "../domain/truncation.js";
import {
  inputReferenceDisplayText,
  normalizeInputReferenceSource
} from "../../workspace/domain/fileReference.js";
import {
  renderProcessMessage, renderProcessPanel, renderToolCommand, renderToolGroup, toolGroupFor
} from "./processComponents.js";

// Process events are also shown in the live conversation, where Markdown owns
// paragraph and soft-break layout. History must use the same interpretation:
// rendering the stored source with pre-wrap turns Markdown's blank lines into
// unusually large gaps after a conversation is reopened.
function historyMarkdown(source: string, className = "markdown-body"): HtmlFragment {
  return Markdown(htmlUiAdapter, ui.Markdown({ source: source }), { trustedLinks: true, copyCode: true, attributes: { class: className } });
}

function copyButton(value: string, label = "Copy", textOnly?: string): string {
  // Character references survive HTML's CRLF normalization on history reload.
  return renderUiButton(htmlUiAdapter, historyActionButton("copy", "copy", label), {
    class: "copy-button codicon codicon-copy", "data-copy": value, "data-copy-text": textOnly ?? false
  }, []).html.replaceAll("\r", "&#13;").replaceAll("\n", "&#10;");
}

function markdownOutput(text: string): string {
  return renderTurnMarkdown(htmlUiAdapter, historyMarkdown(text)).html;
}

function jsonOutput(text: string): string {
  return renderTurnJson(htmlUiAdapter, text, { html: copyButton(text) })?.html ?? markdownOutput(text);
}

/** High-frequency conversation actions stay visible on hover; the complete
 * action set remains available from the native context menu. */
function historyActionButton(icon: string, action: string, label: string) {
  return ui.Button({ icon, action, label, iconOnly: true });
}

function historyToolbar(label: string, className: string, buttons: ReturnType<typeof historyActionButton>[], sessionId: string, turnId?: string) {
  return renderToolbar(htmlUiAdapter, ui.Toolbar({ label, children: buttons }), { class: className }, button =>
    renderUiButton(htmlUiAdapter, button, {
      class: "history-session-action icon-button compact", "data-history-command": button.action,
      "data-session-id": sessionId, "data-turn-id": turnId ?? false
    }), "span");
}

function historyTurnActions(sessionId: string, turnId: string, spill: boolean): HtmlFragment {
  return historyToolbar("Turn actions", "history-turn-actions", [
    ...(spill ? [historyActionButton("go-to-file", "dext.history.openSpill", "Open saved turn text")] : []),
    historyActionButton(TURN_COPY_INPUT_ACTION.icon, "dext.history.copyTurnInput", TURN_COPY_INPUT_ACTION.label),
    historyActionButton(TURN_FORK_ACTION.icon, "dext.history.forkFromTurn", TURN_FORK_ACTION.label),
    historyActionButton(TURN_ADD_TO_INPUT_ACTION.icon, "dext.history.addTurnToDext", TURN_ADD_TO_INPUT_ACTION.label),
    historyActionButton(TURN_COPY_ACTION.icon, "dext.history.copyTurn", TURN_COPY_ACTION.label),
    historyActionButton(TURN_DELETE_ACTION.icon, "dext.history.deleteTurn", TURN_DELETE_ACTION.label)
  ], sessionId, turnId);
}

function changedFiles(changes: readonly TurnChange[], sessionId: string | undefined, turnId: string): string {
  if (!sessionId || !changes.length) return "";
  const adapter = htmlUiAdapter;
  const rows = changes.map(file => renderTurnChangeRow(adapter, file, renderTurnChangeLink(adapter, file, file.path),
    (kind, icon, label) => renderUiButton(adapter, historyActionButton(icon, kind, label), {
      class: kind === "diff" ? "icon-button compact" : "output-turn-change-add icon-button compact",
      "data-history-command": kind === "diff" ? "dext.history.openTurnDiff" : "dext.history.addTurnChangeToDext",
      "data-session-id": sessionId, "data-turn-id": turnId, "data-turn-path": file.path
    })));
  return renderTurnChanges(adapter, rows).disclosure.html;
}

/** Link inline file mentions, including paths abbreviated to a unique suffix. */
function linkChangedPaths(html: string, changes: readonly TurnChange[]): string {
  if (!changes.length) return html;
  return html.replace(/<a\b[^>]*>[\s\S]*?<\/a>|<code>([^<]*)<\/code>/g, (span, text: string | undefined) => {
    if (text === undefined) return span;
    const hits = changes.filter((change) => change.path === text || change.path.endsWith(`/${text}`));
    if (hits.length !== 1) return span;
    const [change] = hits as [TurnChange];
    return renderTurnChangeLink(htmlUiAdapter, change, { html: span }).html;
  });
}

function historySessionActions(session: { id: string; archivedAt?: number }, favorite: boolean): HtmlFragment {
  const favoriteCommand = favorite ? "dext.history.removeFavorite" : "dext.history.addFavorite";
  const favoriteLabel = favorite ? "Remove from favorites" : "Add to favorites";
  const favoriteIcon = favorite ? "star-full" : "star-empty";
  const archiveCommand = session.archivedAt ? "dext.history.unarchiveConversation" : "dext.history.archiveConversation";
  const archiveLabel = session.archivedAt ? "Restore conversation" : "Archive conversation";
  const archiveIcon = session.archivedAt ? "inbox" : "archive";
  return historyToolbar("Conversation actions", "history-session-actions", [
    historyActionButton("debug-continue", "dext.history.continueConversation", "Continue in Dext"),
    historyActionButton("edit", "dext.history.renameConversation", "Rename conversation"),
    historyActionButton(TURN_FORK_ACTION.icon, "dext.history.forkConversation", "Fork conversation"),
    historyActionButton(TURN_ADD_TO_INPUT_ACTION.icon, "dext.history.addConversationToDext", "Add this conversation to Input as an @ reference"),
    historyActionButton(TURN_COPY_ACTION.icon, "dext.history.copyConversation", "Copy conversation as Markdown"),
    historyActionButton("diff", "dext.history.changes", "Inspect conversation changes in Code"),
    historyActionButton("export", "dext.history.export", "Export Markdown in Code"),
    historyActionButton("note", "dext.history.summarize", "Summarize in Code"),
    historyActionButton(favoriteIcon, favoriteCommand, favoriteLabel),
    historyActionButton(archiveIcon, archiveCommand, archiveLabel),
    historyActionButton("trash", "dext.history.deleteConversation", "Delete conversation")
  ], session.id);
}

// History opens the plan document; building it belongs to the live composer.
function planLink(planPath: string): string {
  const label = `Plan: ${planPath.split("/").pop() ?? planPath}`;
  const { chip } = FileReferenceChip(htmlUiAdapter, fileReferenceChipDescriptor(label, planPath), {
    modifierClass: "history-file-reference", icon: "checklist", reference: planPath
  });
  return htmlUiAdapter.element("div", { class: "plan-actions" }, [chip]).html;
}

function output(entries: readonly WorkflowStepResponse[], decorate: (html: string) => string): string {
  const linkFiles = (node: HtmlFragment) => ({ html: decorate(node.html) });
  const rows = renderTurnSteps(htmlUiAdapter, entries, response => {
    const nodes = renderTurnResult({
      ...htmlUiAdapter,
      markdown: text => ({ html: markdownOutput(text) }),
      json: text => ({ html: jsonOutput(text) }),
      plan: (path) => ({ html: planLink(path) })
    }, response.result, response.patchApplication);
    // A script view remains inert even if it names a changed file.
    return response.result.kind === "view" ? nodes : nodes.map(linkFiles);
  }, linkFiles);
  return rows.map(row => row.html).join("");
}

function processMessage(text: string): HtmlFragment[] {
  return renderTurnMessage({
    ...htmlUiAdapter,
    prose: historyMarkdown,
    code: (text) => CodeBlock(htmlUiAdapter, [text])
  }, presentAgentMessage(text));
}

function isProcessEvent(event: AgentStreamEvent): boolean {
  return event.phase !== "status" && event.phase !== "todo" && event.phase !== "input";
}

function processEvents(events: readonly AgentStreamEvent[], lines?: DextHistoryRecord["spillLines"]): HistoryTraceEvent[] {
  return prepareHistoryTrace(events, lines).filter(isProcessEvent);
}

export function historyProcessCopyText(record: DextHistoryRecord, textOnly = false): string {
  return processCopyText(processEvents(record.process, record.spillLines), textOnly);
}

export function renderHistoryProcessBody(record: DextHistoryRecord, sessionId: string): string {
  return processRows(processEvents(record.process, record.spillLines), record, sessionId);
}

function processSection(section: TurnRenderModel["process"], record: DextHistoryRecord, sessionId: string | undefined, lazy: boolean): string {
  let html = historySpillButton(record, sessionId, "Open saved process text", record.spillLines?.process);
  let action: HtmlFragment | undefined;
  if (lazy) {
    if (record.process.some(isProcessEvent)) {
      html += '<span data-history-process-lazy hidden></span>';
      action = renderUiButton(htmlUiAdapter, historyActionButton("copy", "copy", "Copy process"), {
        class: "copy-button codicon codicon-copy", "data-copy-process": true
      }, []);
    }
  } else {
    const events = processEvents(record.process, record.spillLines);
    html += processRows(events, record, sessionId);
    const text = processCopyText(events);
    if (text) action = { html: copyButton(text, "Copy process", events.some(event => event.phase === "tool") ? processCopyText(events, true) : undefined) };
  }
  return renderTurnSection(htmlUiAdapter, section, [{ html }], false, action).disclosure.html;
}

function processRows(replayEvents: readonly HistoryTraceEvent[], record: DextHistoryRecord, sessionId: string | undefined): string {
  interface Group { commands: HtmlFragment[]; title?: string }
  const adapter = htmlUiAdapter;
  const rows: (Group | HtmlFragment)[] = [];
  const named = new Map<string, Group>();
  let trailing: Group | undefined;
  const createGroup = (): Group => {
    const group: Group = { commands: [] };
    rows.push(group);
    return group;
  };
  for (const event of replayEvents) {
    const spill = historySpillButton(record, sessionId,
      event.phase === "tool" ? "Open command output" : "Open full process text", event.spillLine);
    const actions = spill ? [{ html: spill }] : [];
    if (event.phase === "tool") {
      const group = toolGroupFor(event, named, trailing, createGroup);
      trailing = event.groupId ? undefined : group;
      const output = isUserInstruction(event) ? renderInputSource(adapter, event.text) : undefined;
      const command = renderToolCommand(adapter, event, output, actions);
      if (group) {
        if (event.groupLabel) group.title = event.groupLabel;
        group.commands.push(command.disclosure);
      } else rows.push(command.disclosure);
      continue;
    }
    trailing = undefined;
    if (event.phase === "compaction") rows.push(renderCompaction(adapter, event.text));
    else if (/\S/.test(event.text) || spill) {
      rows.push(renderProcessMessage(adapter, event.phase, processMessage(event.text), actions).row);
    }
  }
  if (!rows.length) return "";
  // Resolve groups after the final event so later steps can update an earlier named group.
  const content = rows.map(row => {
    if ("html" in row) return row;
    if (!row.title && row.commands.length === 1) return row.commands[0]!;
    return renderToolGroup(adapter, row.commands, row.title).disclosure;
  });
  const filter = replayEvents.some(event => event.phase === "tool") ? renderProcessFilter(adapter).html : "";
  return filter + renderProcessPanel(adapter, content).html;
}

function inputHistory(events: readonly AgentStreamEvent[]): string {
  const requests = new Map<string, NonNullable<AgentStreamEvent["uiInteraction" | "userInput"]>>();
  for (const event of events) {
    if (event.userInput) requests.set(`agent:${event.userInput.id}`, event.userInput);
    if (event.uiInteraction) requests.set(`ui:${event.uiInteraction.requestId}`, event.uiInteraction);
  }
  if (!requests.size) return "";
  const cards = [...requests.values()].map((state) => {
    const card = "form" in state ? state : agentInputCard(state);
    const summary = renderInteractionAnswer(htmlUiAdapter, card, source =>
      historyMarkdown(source, "interaction-description markdown-body"));
    return htmlUiAdapter.element("section", { class: interactionCardClass(card.form) }, [summary]);
  });
  return renderInteractionHistory(htmlUiAdapter, cards).disclosure.html;
}

function outlineResponse(record: DextHistoryRecord): InputExecutionResponse | undefined {
  // Only executed Plans can change a row's label or status. Older records may
  // store that flag exclusively in the serialized workflow.
  if (record.executePlan && record.planPath && record.planOutcome) return undefined;
  if (!record.response && !record.output.includes('"executePlan"') && !record.output.includes("\\u")) return undefined;
  return readHistoryResponse(record);
}

function dateLabel(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}/${turnTimestamp(date).compact}`;
}

const SESSION_ACTION_HINT = "Right-click for conversation actions";

/** The prompt a turn is read by: the Plan it ran, or its whole input. */
export function historyTurnLabel(record: DextHistoryRecord): string {
  const planExecution = outlineResponse(record)?.executions.find((item) => item.result.kind === "plan" && item.result.executePlan);
  const planPath = (record.executePlan ? record.planPath : undefined)
    ?? (planExecution?.result.kind === "plan" ? planExecution.result.planPath : undefined);
  return turnLabel(record, planPath);
}

function turnLabel(record: DextHistoryRecord, planPath: string | undefined): string {
  if (planPath) return `Plan: ${planPath.split("/").pop() ?? planPath}`;
  return inputReferenceDisplayText(normalizeInputReferenceSource(record.input));
}

/** The name a renamed turn shows; without one the rendered prompt is the label. */
export function historyTurnTitle(record: DextHistoryRecord): string {
  return record.title || historyTurnLabel(record).split(/\r?\n/, 1)[0]!.slice(0, 140);
}

function historySpillButton(record: DextHistoryRecord, sessionId: string | undefined, label: string, line?: number): string {
  if (!sessionId || !record.spillPath || !Number.isSafeInteger(line)) return "";
  return renderUiButton(htmlUiAdapter, ui.Button({ action: "openSpill", label }), {
    class: "turn-spill", "data-history-command": "dext.history.openSpill", "data-session-id": sessionId,
    "data-turn-id": record.id, "data-spill-line": String(line)
  }).html;
}

export function renderHistoryRecord(
  record: DextHistoryRecord,
  sessionId?: string,
  acceptance: readonly PlanAcceptanceItem[] = [],
  lazy = false
): string {
  const response = lazy ? outlineResponse(record) : readHistoryResponse(record);
  const planExecution = response?.executions.find((item) => item.result.kind === "plan" && item.result.executePlan);
  const executePlan = record.executePlan || !!planExecution;
  const lines = record.spillLines;
  const context = sessionId ? JSON.stringify({
    webviewSection: "turn", sessionId, turnId: record.id, preventDefaultContextMenuItems: true
  }) : false;
  const planOutcome = record.planOutcome ?? (planExecution?.result.kind === "plan" ? planExecution.result.planOutcome : undefined);
  const planPath = (record.executePlan ? record.planPath : undefined)
    ?? (planExecution?.result.kind === "plan" ? planExecution.result.planPath : undefined);
  const name = record.title || turnLabel(record, planPath).split(/\r?\n/, 1)[0]!.slice(0, 140);
  const { summary } = renderTurnHeader(htmlUiAdapter, {
    name, renamed: !!record.title, mode: presentTurnMode(record.mode),
    prompt: executePlan ? undefined : renderInputSource(htmlUiAdapter, record.input),
    createdAt: record.createdAt, startedAt: record.timing?.startedAt,
    planStatus: executePlan ? planExecutionLabel(record.process, record.error, planOutcome, acceptance) : undefined,
    spill: { html: historySpillButton(record, sessionId, "Open full input", lines?.input) },
    history: sessionId ? { actions: historyTurnActions(sessionId, record.id, Boolean(record.spillPath && !lines)) } : {}
  });
  const body = htmlUiAdapter.markup("div", { class: "history-record-body" },
    lazy ? "" : renderRecordBody(record, sessionId, acceptance, response), []);
  return Disclosure(htmlUiAdapter, summary, [body], {
    class: "history-record", "data-session-id": sessionId ?? false, "data-turn-id": sessionId ? record.id : false,
    "data-vscode-context": context, "data-history-turn-lazy": lazy ? "true" : false
  }).html;
}

function renderRecordBody(
  record: DextHistoryRecord, sessionId: string | undefined, acceptance: readonly PlanAcceptanceItem[],
  response: InputExecutionResponse | undefined, lazyProcess = false
): string {
  const duration = response?.executions.reduce((total, item) => total + item.durationMs, 0) ?? 0;
  const turn = presentTurn({ durationMs: duration, timing: record.timing });
  const spillButton = (label: string, line?: number) => historySpillButton(record, sessionId, label, line);
  const lines = record.spillLines;
  // History is read-only: the same rows render disabled checkboxes, so a
  // confirmed state stays visible without offering a control that cannot write.
  const todoHtml = renderAgentTodos(latestAgentTodos(record.process), acceptance) + inputHistory(record.process);
  const changes = sessionId ? turnChanges(record) : [];
  const decorateOutput = (html: string): string => linkChangedPaths(html, changes);
  const entries = response && turnSteps(response);
  const outputHtml = entries ? output(entries, decorateOutput) : record.error ? "" : decorateOutput(
    renderTurnJson(htmlUiAdapter, record.output, { html: copyButton(record.output) })?.html
      ?? htmlUiAdapter.element("pre", {}, [record.output]).html);
  const errorHtml = record.error ? renderTurnError(htmlUiAdapter, record.error).html : "";
  const outputCopy = entries ? turnOutputCopyText(entries, record.error) : record.error || record.output;
  const processSummary = processSection(turn.process, record, sessionId, lazyProcess);
  const instructions = record.process.flatMap((event, index) => {
    if (!isUserInstruction(event)) return [];
    const spill = spillButton("Open full instruction", lines?.[index]);
    return [renderInstructionText(htmlUiAdapter, event.text, spill ? { html: spill } : undefined)];
  });
  const instructionSummary = instructions.length > 1 ? renderInstructionGroup(htmlUiAdapter, instructions).section.html
    : instructions.length ? renderSingleInstruction(htmlUiAdapter, instructions[0]!).html : "";
  const outputSection = renderTurnOutput(htmlUiAdapter, [{ html: outputHtml + errorHtml + spillButton("Open full error", lines?.error) }],
    outputCopy ? { html: copyButton(outputCopy, "Copy output") } : undefined).section.html;
  return `${todoHtml}${processSummary}${instructionSummary}${outputSection}${changedFiles(changes, sessionId, record.id)}${turnMetrics(htmlUiAdapter, turnUsage(record.process), record.timing).map(item => item.html).join("")}`;
}

/** The name a conversation carries until the user renames it: the opening line
 * of its first message, with @ references spelled out. An index summary names
 * a conversation without its body ever being read. */
export function conversationTitle(session: DextHistorySession | DextHistorySummary): string {
  if (session.resource) return session.resource.draft?.name ?? session.resource.target?.name ?? "New resource";
  const firstInput = "turns" in session ? session.turns[0]?.input : session.firstInput;
  if (firstInput === undefined) return "New conversation";
  const line = inputReferenceDisplayText(normalizeInputReferenceSource(firstInput))
    .split(/\r?\n/, 1)[0]!
    .trim()
    .slice(0, 140);
  return line || "New conversation";
}

export interface HistorySessionView {
  favorite?: boolean;
  name?: string;
  /** Render only the session row; the turn body can be requested on demand. */
  lazy?: boolean;
}

export function renderHistorySessionBody(session: DextHistorySession, lazyTurns = false, start = 0, end = session.turns.length): string {
  const progress = session.planProgress;
  const acceptance = progress?.acceptance ?? [];
  // Only the newest round of the plan owns the group, matching the live panel:
  // the same requirement must not appear as two independent checkboxes.
  const ownerIndex = acceptance.length && progress?.path ? lastPlanTurnIndex(session.turns, progress.path) : -1;
  const rows = session.turns.slice(start, end)
    .map((turn, index) => renderHistoryRecord(turn, session.id, start + index === ownerIndex ? acceptance : [], lazyTurns))
    .join("\n");
  return end < session.turns.length ? rows + renderUiButton(htmlUiAdapter, ui.Button({ action: "more", label: "Show more turns" }), { "data-history-offset": String(end) }).html : rows;
}

export function renderHistoryTurnBody(session: DextHistorySession, record: DextHistoryRecord): string {
  const progress = session.planProgress;
  const acceptance = progress?.acceptance ?? [];
  const owner = acceptance.length && progress?.path ? lastPlanTurnIndex(session.turns, progress.path) : -1;
  return renderRecordBody(record, session.id, session.turns[owner]?.id === record.id ? acceptance : [], readHistoryResponse(record), true);
}

function lastPlanTurnIndex(turns: readonly DextHistoryRecord[], planPath: string): number {
  let owner = -1;
  turns.forEach((turn, index) => {
    if (turn.planPath === planPath) owner = index;
  });
  return owner;
}

export function renderHistorySession(session: DextHistorySession | DextHistorySummary, view: HistorySessionView = {}): string {
  const favorite = view.favorite === true;
  const body = view.lazy
    ? renderFeedback(htmlUiAdapter, ui.Empty({ text: "Expand to load conversation turns." }), { class: "history-lazy-placeholder" }, "div").html
    : "turns" in session ? renderHistorySessionBody(session) : "";
  const turnCount = "turns" in session ? session.turns.length : session.turnCount;
  const count = `${turnCount} turn${turnCount === 1 ? "" : "s"}`;
  const context = {
    webviewSection: "session",
    sessionId: session.id,
    dextFavorite: favorite,
    ...(session.archivedAt ? { dextArchived: true } : {}),
    preventDefaultContextMenuItems: true
  };
  const label = view.name ?? conversationTitle(session);
  // shortcut: this row filters on names and prompts only; replies are matched by
  // the host panel, which fills the hits span.
  const prompts = "turns" in session ? session.turns.map(historyTurnLabel) : [session.firstInput ?? ""];
  const searchText = [label, ...prompts].join(" ").toLocaleLowerCase();
  const summary = DisclosureTrigger(htmlUiAdapter, [
    TraceChevron(htmlUiAdapter),
    ...(favorite ? [htmlUiAdapter.element("i", {
      class: "history-favorite codicon codicon-star-full", title: "Favorite", "aria-label": "Favorite"
    }, [])] : []),
    TraceTitle(htmlUiAdapter, [label], { class: "history-summary-input" + (view.name ? " named" : "") }),
    TraceDescription(htmlUiAdapter, [count], { class: "history-meta" }),
    TraceDescription(htmlUiAdapter, [], { class: "history-meta", "data-history-search-hits": true, hidden: true }),
    TraceDescription(htmlUiAdapter, [dateLabel(session.createdAt)], { class: "history-meta history-session-time" }),
    historySessionActions(session, favorite)
  ], { title: SESSION_ACTION_HINT });
  return Disclosure(htmlUiAdapter, summary, [htmlUiAdapter.element("div", { class: "history-session-body" }, [{ html: body }])], {
    class: `history-session${favorite ? " favorite" : ""}${session.archivedAt ? " archived" : ""}`,
    "data-history-lazy": view.lazy ? "true" : false,
    "data-history-session-id": view.lazy ? session.id : false,
    "data-history-version": view.lazy ? (("contentVersion" in session && session.contentVersion) || `${session.updatedAt}:${turnCount}`) : false,
    "data-history-search-id": session.id,
    "data-history-search-text": searchText,
    "data-vscode-context": JSON.stringify(context)
  }).html;
}

interface TurnSections {
  input: string;
  trace: string;
  output: string;
}

function turnSections(record: DextHistoryRecord, index: number): TurnSections {
  const response = readHistoryResponse(record);
  const answer = response ? turnOutputCopyText(turnSteps(response)) : record.error ? "" : record.output;
  // Providers can also have streamed the final answer as a Process message.
  const trace = processCopyText(processEvents(record.process)
    .filter((event) => event.phase !== "message" || event.text !== answer));
  const input = [
    `## Turn ${index + 1}${record.title ? ` — ${record.title}` : ""} — ${dateLabel(record.timing?.startedAt ?? record.createdAt)}`,
    "### Input",
    normalizeInputReferenceSource(record.input)
  ].join("\n\n");
  const output = [
    ...(!record.error || answer ? ["### Output", answer] : []),
    ...(record.error ? ["### Error", record.error] : [])
  ].join("\n\n");
  return { input, trace, output };
}

const PROCESS_HEADING = "\n\n### Process\n\n";

function formatTurn({ input, trace, output }: TurnSections): string {
  return input + (trace ? PROCESS_HEADING + trace : "") + "\n\n" + output;
}

export function historyTurnMarkdown(record: DextHistoryRecord, index = 0): string {
  return formatTurn(turnSections(record, index));
}

export function conversationMarkdown(session: DextHistorySession): string {
  return formatConversation(session, session.turns.map(turnSections));
}

function formatConversation(session: DextHistorySession, turns: TurnSections[], limit = Infinity): string {
  const header = `# Dext conversation — ${dateLabel(session.createdAt)}`;
  // Reserve room for every input, answer and error before adding long tool logs.
  let remaining = limit - header.length;
  for (const { input, output } of turns) remaining -= input.length + output.length + 4; // Two blank lines.
  const body = turns.map(({ input, trace, output }) => {
    const available = remaining - PROCESS_HEADING.length;
    if (trace.length > available) {
      trace = available > TRUNCATION_MARKER.length
        ? truncateMiddle(trace, available) : "";
    }
    if (trace) remaining = available - trace.length;
    return formatTurn({ input, trace, output });
  });
  const text = [header, ...body].join("\n\n");
  return text.length <= limit ? text : `${text.slice(0, limit)}\n\n… truncated`;
}

/** The transcript a History row saves as a read-only attachment and references
 * with `@`, so the input keeps a chip instead of the whole text. `turn`
 * narrows it to that one turn. */
export function historyTranscript(session: DextHistorySession, turn?: DextHistoryRecord, answersOnly = false): string {
  const index = turn ? session.turns.indexOf(turn) : -1;
  const turns = turn && index >= 0 ? [turnSections(turn, index)] : session.turns.map(turnSections);
  if (answersOnly) return turns.map(({ input, output }) => input + "\n\n" + output).join("\n\n");
  return formatConversation(session, turns, DEFAULT_HISTORY_LIMITS.maxOutputLength);
}

export function historyTokenStyles(): string {
  return "";
}
