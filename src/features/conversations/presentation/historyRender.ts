import { renderInteractionSummary } from "../../../shared/lib/ui/content/interactionSummary.js";
import { answerChoices, answeredCardTitle, interactionCardClass, presentAnswerChoice, presentAnswerField, renderInteractionHistory, type AnswerFieldPresentation } from "./uiInteractionPresentation.js";
import { readHistoryResponse } from "../domain/historyResponse.js";
import { turnChanges, type TurnChange } from "../domain/turnDiff.js";
import { turnMetrics } from "./turnMetrics.js";
import { renderCompaction, renderProcessFilter, renderTurnSection, renderTurnMode, renderTurnOutput, renderTurnMarkdown, renderTurnJson, renderTurnResult, renderTurnMessage, renderTurnDisclosureSummary } from "./turnComponents.js";
import { uiFieldAnswer } from "../../../shared/contracts/uiForm.js";
import { renderUiFields } from "../../../shared/lib/ui/uiViewPresentation.js";
import { htmlUiAdapter, type HtmlFragment } from "../../../shared/lib/ui/htmlUiAdapter.js";
import { CodeBlock, Markdown } from "../../../shared/lib/ui/content/contentComponents.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/lib/ui/content/disclosure.js";
import { Empty } from "../../../shared/lib/ui/feedback/feedbackComponents.js";
import {
  Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle
} from "../../../shared/lib/ui/content/traceComponents.js";
import { latestAgentTodos, renderAgentTodos, planExecutionLabel } from "./agentTodoPresentation.js";
import type { AgentStreamEvent, DextResult, InputExecutionResponse, PlanAcceptanceItem, RuntimeResponse, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import { DEFAULT_HISTORY_LIMITS, type DextHistoryRecord, type DextHistorySession, type DextHistorySummary } from "../contracts/history.js";
import {
  TURN_FORK_ACTION, TURN_COPY_ACTION, TURN_COPY_INPUT_ACTION, TURN_ADD_TO_INPUT_ACTION, TURN_DELETE_ACTION, presentTurn,
  turnTimestamp, turnUsage, presentTurnMode, turnOutputCopyText, type TurnRenderModel
} from "./turnPresentation.js";
import { processCopyText, presentAgentMessage } from "./agentMessagePresentation.js";
import { prepareHistoryTrace, type HistoryTraceEvent } from "../domain/agentTraceReplay.js";
import { truncateMiddle, TRUNCATION_MARKER } from "../domain/truncation.js";
import {
  contextReferenceLabel,
  inputReferenceDisplayParts,
  inputReferenceDisplayText,
  normalizeInputReferenceSource,
  type ContextReferenceOccurrence
} from "../../workspace/domain/fileReference.js";
import { terminalSegments } from "./terminalText.js";
import { escapeHtml } from "../../../shared/lib/html.js";

// Process events are also shown in the live conversation, where Markdown owns
// paragraph and soft-break layout. History must use the same interpretation:
// rendering the stored source with pre-wrap turns Markdown's blank lines into
// unusually large gaps after a conversation is reopened.
function historyMarkdown(source: string, className = "markdown-body"): HtmlFragment {
  return Markdown(htmlUiAdapter, source, { trustedLinks: true, copyCode: true, attributes: { class: className } });
}

function chevron(): string {
  return `<i class="disclosure-chevron codicon codicon-chevron-right"></i>`;
}

// VS Code reads this attribute to build the native context menu and passes the
// merged object to the invoked command.
function contextAttribute(context: Record<string, string | boolean>): string {
  return `data-vscode-context='${escapeHtml(JSON.stringify(context))}'`;
}

function copyButton(value: string, label = "Copy", textOnly?: string): string {
  // Character references survive HTML's CRLF normalization on history reload.
  const encode = (text: string) => escapeHtml(text).replaceAll("\r", "&#13;").replaceAll("\n", "&#10;");
  const filtered = textOnly === undefined ? "" : ` data-copy-text="${encode(textOnly)}"`;
  const escapedLabel = escapeHtml(label);
  return `<button class="copy-button codicon codicon-copy" type="button" data-copy="${encode(value)}"${filtered} title="${escapedLabel}" aria-label="${escapedLabel}"></button>`;
}

function markdownOutput(text: string): string {
  return renderTurnMarkdown(htmlUiAdapter, historyMarkdown(text)).html;
}

function jsonOutput(text: string): string {
  return renderTurnJson(htmlUiAdapter, text, { html: copyButton(text) })?.html ?? markdownOutput(text);
}

/** High-frequency conversation actions stay visible on hover; the complete
 * action set remains available from the native context menu. */
function historyActionButton(icon: string, command: string, label: string, sessionId: string, turnId?: string): string {
  const target = turnId ? ` data-turn-id="${escapeHtml(turnId)}"` : "";
  return `<button class="history-session-action icon-button compact" type="button" data-history-command="${escapeHtml(command)}" data-session-id="${escapeHtml(sessionId)}"${target} title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><i class="codicon codicon-${icon}"></i></button>`;
}

function historyTurnActions(sessionId: string, turnId: string, spill: boolean): string {
  return `<span class="history-turn-actions">${[
    ...(spill ? [historyActionButton("go-to-file", "dext.history.openSpill", "Open saved turn text", sessionId, turnId)] : []),
    historyActionButton(TURN_COPY_INPUT_ACTION.icon, "dext.history.copyTurnInput", TURN_COPY_INPUT_ACTION.label, sessionId, turnId),
    historyActionButton(TURN_FORK_ACTION.icon, "dext.history.forkFromTurn", TURN_FORK_ACTION.label, sessionId, turnId),
    historyActionButton(TURN_ADD_TO_INPUT_ACTION.icon, "dext.history.addTurnToDext", TURN_ADD_TO_INPUT_ACTION.label, sessionId, turnId),
    historyActionButton(TURN_COPY_ACTION.icon, "dext.history.copyTurn", TURN_COPY_ACTION.label, sessionId, turnId),
    historyActionButton(TURN_DELETE_ACTION.icon, "dext.history.deleteTurn", TURN_DELETE_ACTION.label, sessionId, turnId)
  ].join("")}</span>`;
}

function turnChangeTarget(command: string, sessionId: string, turnId: string, path: string): string {
  return `data-history-command="${command}" data-session-id="${escapeHtml(sessionId)}" data-turn-id="${escapeHtml(turnId)}" data-turn-path="${escapeHtml(path)}"`;
}

/** One row per changed file, with the turn's own reason. Rendered from the record
 * rather than the answer, so every turn that changed files gets one.
 * The live Conversation builds the same table from the same class names. */
function changedFiles(changes: readonly TurnChange[], sessionId: string | undefined, turnId: string): string {
  if (!sessionId || !changes.length) return "";
  const rows = changes.map((change) => {
    const path = escapeHtml(change.path);
    const label = `Open diff for ${path}`;
    return `<tr class="output-turn-change">
      <td class="output-turn-change-path">${changedFileLink(change, path)}</td>
      <td class="output-turn-change-reason">${escapeHtml(change.reason)}</td>
      <td class="output-turn-change-diff"><button class="icon-button compact" type="button" title="${label}" aria-label="${label}" ${turnChangeTarget("dext.history.openTurnDiff", sessionId, turnId, change.path)}><i class="codicon codicon-diff"></i></button></td>
      <td class="output-turn-change-actions"><button class="output-turn-change-add icon-button compact" type="button" title="Add this file's lines to Input" aria-label="Add this file's lines to Input" ${turnChangeTarget("dext.history.addTurnChangeToDext", sessionId, turnId, change.path)}><i class="codicon codicon-comment-add"></i></button></td>
    </tr>`;
  }).join("");
  // Wrapped in .markdown-body so the box, borders and type come from the same
  // table style the answer's own tables use.
  return `<div class="markdown-body"><table class="output-turn-changes"><thead><tr><th>File</th><th>Change</th><th>Diff</th><th aria-label="Add to Input"></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function changedFileLink(change: TurnChange, content: string): string {
  return `<a class="output-turn-change-link" href="#" data-open-file-reference="${escapeHtml(change.path)}" title="${escapeHtml(`${change.path} — ${change.reason}`)}">${content}</a>`;
}

/** Link inline file mentions, including paths abbreviated to a unique suffix. */
function linkChangedPaths(html: string, changes: readonly TurnChange[]): string {
  if (!changes.length) return html;
  return html.replace(/<a\b[^>]*>[\s\S]*?<\/a>|<code>([^<]*)<\/code>/g, (span, text: string | undefined) => {
    if (text === undefined) return span;
    const hits = changes.filter((change) => change.path === text || change.path.endsWith(`/${text}`));
    if (hits.length !== 1) return span;
    const [change] = hits as [TurnChange];
    return changedFileLink(change, span);
  });
}

function historySessionActions(session: { id: string; archivedAt?: number }, favorite: boolean): string {
  const favoriteCommand = favorite ? "dext.history.removeFavorite" : "dext.history.addFavorite";
  const favoriteLabel = favorite ? "Remove from favorites" : "Add to favorites";
  const favoriteIcon = favorite ? "star-full" : "star-empty";
  const archiveCommand = session.archivedAt ? "dext.history.unarchiveConversation" : "dext.history.archiveConversation";
  const archiveLabel = session.archivedAt ? "Restore conversation" : "Archive conversation";
  const archiveIcon = session.archivedAt ? "inbox" : "archive";
  return [
    historyActionButton("debug-continue", "dext.history.continueConversation", "Continue in Dext", session.id),
    historyActionButton("edit", "dext.history.renameConversation", "Rename conversation", session.id),
    historyActionButton(TURN_FORK_ACTION.icon, "dext.history.forkConversation", "Fork conversation", session.id),
    historyActionButton(TURN_ADD_TO_INPUT_ACTION.icon, "dext.history.addConversationToDext", "Add this conversation to Input as an @ reference", session.id),
    historyActionButton(TURN_COPY_ACTION.icon, "dext.history.copyConversation", "Copy conversation as Markdown", session.id),
    historyActionButton(favoriteIcon, favoriteCommand, favoriteLabel, session.id),
    historyActionButton(archiveIcon, archiveCommand, archiveLabel, session.id),
    historyActionButton("trash", "dext.history.deleteConversation", "Delete conversation", session.id)
  ].join("");
}

/** Render terminal ANSI SGR sequences as safe, theme-aware HTML. */
export function highlightTerminal(source: string): string {
  return terminalSegments(source).map((segment) => {
    const text = escapeHtml(segment.text);
    if (!segment.classes.length && segment.color === undefined) return text;
    const style = segment.color === undefined ? "" : ` style="color:${segment.color}"`;
    return `<span class="${segment.classes.join(" ")}"${style}>${text}</span>`;
  }).join("");
}

function referenceIcon(reference: ContextReferenceOccurrence): string {
  if (reference.kind === "dir") return "folder";
  if (reference.kind === "symbol") return "symbol-method";
  return "file";
}

/** The prompt keeps readable @path tokens as chips; everything around them is
 * escaped text. The raw source is preserved for copy and history replay. */
function renderedInputSource(source: string): string {
  return inputReferenceDisplayParts(source).map((part) => {
    if (part.kind === "text") return escapeHtml(part.value);
    const reference = part.reference;
    const label = contextReferenceLabel(reference);
    const title = escapeHtml(reference.payload);
    const open = reference.kind === "file" ? ` data-open-file-reference="${title}"` : "";
    return `<span class="attachment-chip turn-prompt-reference" title="${title}"><button class="attachment-open" type="button" title="Open ${escapeHtml(label)}" aria-label="Open ${escapeHtml(label)}"${open}><i class="codicon codicon-${referenceIcon(reference)}"></i><span class="attachment-label">${escapeHtml(label)}</span></button></span>`;
  }).join("");
}

function resultBody(result: DextResult, patchApplication?: RuntimeResponse["patchApplication"]): string {
  return renderTurnResult({
    ...htmlUiAdapter,
    markdown: (text) => ({ html: markdownOutput(text) }),
    json: (text) => ({ html: jsonOutput(text) }),
    plan: (path) => ({ html: planLink(path) })
  }, result, patchApplication).map((node) => node.html).join("");
}

// History opens the plan document; building it belongs to the live composer.
function planLink(planPath: string): string {
  const title = escapeHtml(planPath);
  const label = escapeHtml(`Plan: ${planPath.split("/").pop() ?? planPath}`);
  return `<div class="plan-actions"><span class="attachment-chip history-file-reference" title="${title}"><button class="attachment-open" type="button" title="Open ${label}" aria-label="Open ${label}" data-open-file-reference="${title}"><i class="codicon codicon-checklist"></i><span class="attachment-label">${label}</span></button></span></div>`;
}

function execution(response: RuntimeResponse): string {
  const body = resultBody(response.result, response.patchApplication);
  return body === "" ? "" : `<section class="history-execution execution-result">${body}</section>`;
}

function steps(response: InputExecutionResponse): WorkflowStepResponse[] {
  return response.steps ?? response.executions.map((item) => ({ method: item.method.id, state: "success", response: item }));
}

function output(response: InputExecutionResponse, decorate: (html: string) => string): string {
  return steps(response).map((step) => {
    if (step.quiet) return "";
    if (step.stream) {
      return decorate(historyMarkdown(step.stream.text, `markdown-body history-process-output process-output-${step.stream.channel}`).html);
    }
    if (step.response) {
      const html = execution(step.response);
      return step.response.result.kind === "view" ? html : decorate(html);
    }
    const summary = renderTurnDisclosureSummary(htmlUiAdapter, step.method, step.state, "history-meta");
    const errors = step.error ? [htmlUiAdapter.element("pre", { class: "error" }, [step.error])] : [];
    return TraceCollapsible(htmlUiAdapter, summary, TraceCollapsibleContent(htmlUiAdapter, errors),
      { class: "history-disclosure step-result" }).html;
  }).join("");
}

function processMessage(text: string): string {
  return renderTurnMessage({
    ...htmlUiAdapter,
    prose: historyMarkdown,
    code: (text) => CodeBlock(htmlUiAdapter, [text]),
  }, presentAgentMessage(text)).map((node) => node.html).join("");
}

function commandLabel(event: AgentStreamEvent): string {
  return (event.title ?? event.text.split(/\r?\n/, 1)[0] ?? "Command").slice(0, 180);
}

function historyTerminal(text: string): HtmlFragment {
  const highlighted = htmlUiAdapter.markup("code", {}, highlightTerminal(text), []);
  return CodeBlock(htmlUiAdapter, [highlighted], { class: "terminal-text" });
}

function commandRow(event: AgentStreamEvent, actions: HtmlFragment[], className = "process-command"): HtmlFragment {
  const summary = TraceCollapsibleTrigger(htmlUiAdapter, [
    TraceChevron(htmlUiAdapter),
    TraceIcon(htmlUiAdapter, "check", { class: "codicon codicon-check agent-trace-glyph" }),
    TraceTitle(htmlUiAdapter, [commandLabel(event)], { class: "agent-trace-command-label" })
  ]);
  return TraceCollapsible(htmlUiAdapter, summary, TraceCollapsibleContent(htmlUiAdapter, [historyTerminal(event.text), ...actions]),
    { class: `history-disclosure ${className}` });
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
      action = { html: '<button class="copy-button codicon codicon-copy" type="button" data-copy-process title="Copy process" aria-label="Copy process"></button>' };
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
  const rows: HtmlFragment[] = [];
  const spillButton = (label: string, line?: number) => historySpillButton(record, sessionId, label, line);
  const actions = (event: HistoryTraceEvent): HtmlFragment[] => event.spillLine === undefined ? [] : [{
    html: spillButton(event.phase === "tool" ? "Open command output" : "Open full process text", event.spillLine)
  }];
  let tools: HistoryTraceEvent[] = [];
  let groupId: string | undefined;
  const flushTools = (): void => {
    const firstTool = tools[0];
    if (!firstTool) return;
    // A lone unnamed command already names itself in the group summary, so only
    // real groups need a nested row per command.
    const lone = !firstTool.groupLabel && tools.length === 1;
    const label = firstTool.groupLabel ?? (lone ? commandLabel(firstTool) : `Ran ${tools.length} commands`);
    const body = lone ? [historyTerminal(firstTool.text), ...actions(firstTool)] : tools.map((event) => commandRow(event, actions(event)));
    const summary = TraceCollapsibleTrigger(htmlUiAdapter, [
      TraceChevron(htmlUiAdapter), TraceDescription(htmlUiAdapter, [label])
    ]);
    rows.push(TraceCollapsible(htmlUiAdapter, summary,
      TraceCollapsibleContent(htmlUiAdapter, body, { class: "disclosure-body" }, "div"),
      { class: "history-disclosure process-event process-command-group" }));
    tools = [];
    groupId = undefined;
  };
  for (const event of replayEvents) {
    if (event.phase === "tool") {
      if (event.solo) {
        flushTools();
        rows.push(commandRow(event, actions(event), "process-event process-command-solo"));
        continue;
      }
      if (tools.length && event.groupId !== groupId) flushTools();
      groupId = event.groupId;
      tools.push(event);
      continue;
    }
    flushTools();
    if (event.phase === "compaction") {
      rows.push(renderCompaction(htmlUiAdapter, event.text));
      continue;
    }
    const messageActions = actions(event);
    if (!/\S/.test(event.text) && !messageActions.some(action => action.html)) continue;
    const content = htmlUiAdapter.markup("div", { class: "agent-stream-text" }, processMessage(event.text), []);
    rows.push(TraceLine(htmlUiAdapter, [content, ...messageActions], { class: "process-message agent-stream-item agent-trace-message", "data-phase": event.phase, role: false }, "section"));
  }
  flushTools();
  const filter = replayEvents.some(event => event.phase === "tool") ? renderProcessFilter(htmlUiAdapter).html : "";
  return rows.length ? filter + Trace(htmlUiAdapter, rows, { class: "process-content", role: false }, "div").html : "";
}

/** A restored card keeps every choice the question offered, with the picked ones
 * marked, so an answer still reads in the context of its alternatives once the
 * form itself is gone. A field without options keeps its answer as plain text. */
function answerField(field: AnswerFieldPresentation): string {
  const head = `<strong>${escapeHtml(field.label)}</strong>`;
  if (!field.choices.length) return `${head}<p class="agent-input-answer">${escapeHtml(field.answer)}</p>`;
  const options = field.choices.map((choice) => {
    const row = presentAnswerChoice(choice);
    return `<li class="agent-input-choice${choice.selected ? " selected" : ""}${choice.custom ? " custom" : ""}">`
      + `<i class="codicon codicon-${row.icon}" aria-hidden="true"></i><span>`
      + `${row.source ? `<small class="agent-input-choice-source">${row.source}</small>` : ""}${escapeHtml(row.label)}`
      + `${row.description ? `<small>${escapeHtml(row.description)}</small>` : ""}</span></li>`;
  }).join("");
  return `${head}<ul class="agent-input-choices">${options}</ul>`;
}

function inputHistory(events: readonly AgentStreamEvent[]): string {
  const requests = new Map<string, NonNullable<AgentStreamEvent["uiInteraction" | "userInput"]>>();
  for (const event of events) {
    if (event.userInput) requests.set(`agent:${event.userInput.id}`, event.userInput);
    if (event.uiInteraction) requests.set(`ui:${event.uiInteraction.requestId}`, event.uiInteraction);
  }
  if (!requests.size) return "";
  const cards = [...requests.values()].map((state) => {
    if (!("form" in state)) {
      const questions = state.questions.map((question) => {
        const answers = state.status === "answered" ? state.answers?.[question.id]?.answers ?? [] : [];
        const answer = question.isSecret ? "Answer submitted" : answers.join(", ") || (state.status === "answered" ? "Answer submitted" : "No answer submitted");
        const choices = question.isSecret ? [] : answerChoices(question.options, answers);
        return `<div class="agent-input-field">${answerField({ label: question.question, answer, choices })}</div>`;
      }).join("");
      const summary = renderInteractionSummary(htmlUiAdapter, answeredCardTitle("Question", state.status === "answered"), [{ html: questions }]);
      return htmlUiAdapter.element("section", { class: "agent-input-card" }, [summary]);
    }
    const action = state.form.actions?.find((action) => action.id === state.action);
    const fields = renderUiFields(htmlUiAdapter, state.form, state.form.fields.map((field) =>
      field.hidden ? { html: "" } : ({ html: `<div class="agent-input-field">${answerField(presentAnswerField(field, uiFieldAnswer(state.answers, field.id)))}</div>` })));
    const description = state.form.description ? historyMarkdown(state.form.description, "interaction-description markdown-body").html : "";
    const title = answeredCardTitle(state.form.title, state.status === "submitted", action?.label);
    const summary = renderInteractionSummary(htmlUiAdapter, title, [{ html: description }, ...fields]);
    return htmlUiAdapter.element("section", { class: interactionCardClass(state.form) }, [summary]);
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

const TURN_ACTION_HINT = "Right-click for turn actions";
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
  return `<button type="button" class="turn-spill" data-history-command="dext.history.openSpill" data-session-id="${escapeHtml(sessionId)}" data-turn-id="${escapeHtml(record.id)}" data-spill-line="${line}">${label}</button>`;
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
  // An executed Plan keeps its own label and hides the instruction it was given.
  const promptHtml = executePlan ? "" : `<span class="output-turn-prompt">${renderedInputSource(record.input)}</span>`;
  const modeHtml = executePlan ? "" : renderTurnMode(htmlUiAdapter, presentTurnMode(record.mode)).html;
  const titleClass = `output-turn-title${record.mode === "code" ? " code-prompt" : ""}`;
  // An executed Plan hides its prompt, so its Plan name is the row label.
  const nameHidden = !record.title && !executePlan;
  const spillButton = (label: string, line?: number) => historySpillButton(record, sessionId, label, line);
  const lines = record.spillLines;
  const context = sessionId
    ? ` ${contextAttribute({
      webviewSection: "turn",
      sessionId,
      turnId: record.id,
      preventDefaultContextMenuItems: true
    })}`
    : "";
  const hint = sessionId ? ` title="${TURN_ACTION_HINT}"` : "";
  const target = sessionId ? ` data-session-id="${escapeHtml(sessionId)}" data-turn-id="${escapeHtml(record.id)}"` : "";
  const planOutcome = record.planOutcome ?? (planExecution?.result.kind === "plan" ? planExecution.result.planOutcome : undefined);
  const planStatusHtml = executePlan ? TraceDescription(htmlUiAdapter, [
    planExecutionLabel(record.process, record.error, planOutcome, acceptance)
  ], { class: "plan-status" }).html : "";
  const planPath = (record.executePlan ? record.planPath : undefined)
    ?? (planExecution?.result.kind === "plan" ? planExecution.result.planPath : undefined);
  const name = record.title || turnLabel(record, planPath).split(/\r?\n/, 1)[0]!.slice(0, 140);
  const title = TraceTitle(htmlUiAdapter, [
    TraceTitle(htmlUiAdapter, [name], { class: "output-turn-title-name", hidden: nameHidden }),
    { html: promptHtml }
  ], { class: titleClass });
  const startedAt = record.timing?.startedAt;
  const timestamp = dateLabel(startedAt ?? record.createdAt);
  const timeTitle = (startedAt === undefined ? "Recorded " : "Started ") + timestamp;
  return `<details class="history-record"${target}${context}${lazy ? ' data-history-turn-lazy="true"' : ""}><summary${hint}>${chevron()}${title.html}${spillButton("Open full input", lines?.input)}${modeHtml}${planStatusHtml}<span title="${timeTitle}" class="history-meta history-record-time">${escapeHtml(timestamp)}</span>${sessionId ? historyTurnActions(sessionId, record.id, Boolean(record.spillPath && !lines)) : ""}</summary><div class="history-record-body">${lazy ? "" : renderRecordBody(record, sessionId, acceptance, response)}</div></details>`;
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
  const outputHtml = response ? output(response, decorateOutput) : record.error ? "" : decorateOutput(
    renderTurnJson(htmlUiAdapter, record.output, { html: copyButton(record.output) })?.html
      ?? `<pre>${escapeHtml(record.output)}</pre>`);
  const errorHtml = record.error ? `<pre class="error">${escapeHtml(record.error)}</pre>` : "";
  const outputCopy = response ? turnOutputCopyText(steps(response), record.error) : record.error || record.output;
  const processSummary = processSection(turn.process, record, sessionId, lazyProcess);
  const outputSection = renderTurnOutput(htmlUiAdapter, [{ html: outputHtml + errorHtml + spillButton("Open full error", lines?.error) }],
    outputCopy ? { html: copyButton(outputCopy, "Copy output") } : undefined).section.html;
  return `${todoHtml}${processSummary}${outputSection}${changedFiles(changes, sessionId, record.id)}${turnMetrics(htmlUiAdapter, turnUsage(record.process), record.timing).map(item => item.html).join("")}`;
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
  return end < session.turns.length ? rows + `<button type="button" data-history-offset="${end}">Show more turns</button>` : rows;
}

export function renderHistoryTurnBody(session: DextHistorySession, turnId: string): string | undefined {
  const record = session.turns.find(turn => turn.id === turnId);
  if (!record) return undefined;
  const progress = session.planProgress;
  const acceptance = progress?.acceptance ?? [];
  const owner = acceptance.length && progress?.path ? lastPlanTurnIndex(session.turns, progress.path) : -1;
  return renderRecordBody(record, session.id, session.turns[owner] === record ? acceptance : [], readHistoryResponse(record), true);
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
    ? Empty(htmlUiAdapter, "Expand to load conversation turns.", { class: "history-lazy-placeholder" }, "div").html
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
  const star = favorite
    ? `<i class="history-favorite codicon codicon-star-full" title="Favorite" aria-label="Favorite"></i>`
    : "";
  const label = view.name ?? conversationTitle(session);
  // shortcut: this row filters on names and prompts only; replies are matched by
  // the host panel, which fills the hits span.
  const prompts = "turns" in session ? session.turns.map(historyTurnLabel) : [session.firstInput ?? ""];
  const searchText = [label, ...prompts].join(" ").toLocaleLowerCase();
  const summary = DisclosureTrigger(htmlUiAdapter, [{ html:
    `${chevron()}${star}<span class="history-summary-input${view.name ? " named" : ""}">${escapeHtml(label)}</span><span class="history-meta">${count}</span><span class="history-meta" data-history-search-hits hidden></span><span class="history-meta history-session-time">${escapeHtml(dateLabel(session.createdAt))}</span><span class="history-session-actions">${historySessionActions(session, favorite)}</span>`
  }], { title: SESSION_ACTION_HINT });
  return Disclosure(htmlUiAdapter, summary, [{ html: `<div class="history-session-body">${body}</div>` }], {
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
  const answer = response ? turnOutputCopyText(steps(response)) : record.error ? "" : record.output;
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
export function historyTranscript(session: DextHistorySession, turn?: DextHistoryRecord): string {
  const index = turn ? session.turns.indexOf(turn) : -1;
  const turns = turn && index >= 0 ? [turnSections(turn, index)] : session.turns.map(turnSections);
  return formatConversation(session, turns, DEFAULT_HISTORY_LIMITS.maxOutputLength);
}

export function historyTokenStyles(): string {
  return "";
}
