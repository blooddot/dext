import type { DextHistoryRecord } from "../contracts/history.js";
import { type TurnChange } from "../domain/turnDiff.js";
import {
  contextReferenceLabel,
  inputReferenceDisplayParts,
  inputReferenceDisplayText,
  normalizeInputReferenceSource,
  type ContextReferenceOccurrence
} from "../../workspace/domain/fileReference.js";
import { createFileReferenceChip, fileReferenceChipDescriptor } from "../../../platform/browser/fileReferenceChip.js";
import type { AgentInputView } from "./agentInputView.js";
import type { AgentTodoView } from "./agentTodoView.js";
import {
  TURN_ADD_TO_INPUT_ACTION,
  TURN_COPY_ACTION,
  TURN_COPY_INPUT_ACTION,
  TURN_DELETE_ACTION,
  TURN_EDIT_ACTION,
  TURN_FORK_ACTION,
  TURN_RETRY_ACTION,
  turnTimestamp,
  presentTurn,
  presentTurnMode,
  type TurnRenderModel
} from "../presentation/turnPresentation.js";
import { renderProcessFilter, renderTurnMode, renderTurnOutput, renderTurnSection } from "../presentation/turnComponents.js";
import { turnMetrics } from "../presentation/turnMetrics.js";
import type { AgentTokenUsage, TurnTiming } from "../../../shared/contracts/types.js";
import { TurnTitle } from "./turnTitle.js";
import { domUiAdapter } from "../../../platform/browser/domUiAdapter.js";
import { TraceChevron, TraceDescription, TraceTitle } from "../../../shared/lib/ui/content/traceComponents.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/lib/ui/content/disclosure.js";
import { Spinner } from "../../../shared/lib/ui/feedback/feedbackComponents.js";

export interface OutputTurnElements {
  disclosure: HTMLDetailsElement;
  title: TurnTitle;
  setRunning(running: boolean): void;
  planExecutionStatus?: HTMLElement;
  /** The plan this turn executed; the Webview only shows the acceptance group on
   * the turn that owns the conversation's stored progress. */
  planPath?: string;
  readonly mountedBody: OutputTurnBody | undefined;
  ensureBody(): OutputTurnBody;
  hydrated?: boolean;
  hydrate?: () => void;
  /** Built on request: stored Process rows cost one Markdown parse per event. */
  processPainted?: boolean;
  spillButton(label: string, line?: number): HTMLButtonElement;
  hydrateProcess?: () => void;
}

interface OutputTurnBody {
  setRunning(running: boolean): void;
  process: HTMLElement;
  processDisclosure: HTMLDetailsElement;
  processMeta?: HTMLElement;
  todos: AgentTodoView;
  questions: AgentInputView;
  output: HTMLElement;
  /** The changed-file table; filled when the turn's changed files are known. */
  changes: HTMLElement;
  /** Read at click time: a long timeline must not be joined per event. */
  setProcessCopy: (read: ((textOnly: boolean) => string) | undefined, tool: boolean) => void;
  setMetrics: (usage?: AgentTokenUsage, timing?: TurnTiming) => void;
  setOutputCopy: (text: string) => void;
}

export interface TranscriptTurnOptions {
  startedAt?: number | undefined;
  createdAt?: number;
  executePlan?: boolean;
  planPath?: string;
  lazy?: boolean;
  open?: boolean;
  title?: string;
  sessionId?: string;
  mode?: DextHistoryRecord["mode"];
  /** This stored turn has truncated text in an overflow file. */
  spill?: true | NonNullable<DextHistoryRecord["spillLines"]>;
}

export interface TranscriptHost {
  document: Document;
  /** The conversation result container that receives the new turn row. */
  result: HTMLElement;
  activeSessionId(): string | undefined;
  isExecuting(): boolean;
  activeTurnId(): string | undefined;
  activeExecutionSessionId(): string | undefined;
  copyInput(source: string): void;
  /** A copy control whose payload is resolved at click time, for content that is
   * still streaming when the title bar is created. */
  copyLive(read: () => string, format: "text" | "output"): HTMLButtonElement;
  edit(source: string): void;
  openInput(): void;
  retryTurn(sessionId: string, turnId: string): void;
  forkFromTurn(sessionId: string, turnId: string): void;
  addTurnToInput(sessionId: string, turnId: string): void;
  copyTurn(sessionId: string, turnId: string): void;
  openSpill(sessionId: string, turnId: string, line?: number): void;
  openTurnDiff(sessionId: string, turnId: string, path?: string): void;
  /** Add a changed file's lines as an @ reference. */
  addTurnChangeToInput(sessionId: string, turnId: string, path: string): void;
  deleteTurn(sessionId: string, turnId: string): void;
  createTodos(): AgentTodoView;
  createQuestions(turnId: string, sessionId: string | undefined): AgentInputView;
  openFileReference(reference: string, turnId: string, sessionId?: string): void;
  /** Optional composer grammar highlighter, injected by the browser entry so this
   * module never imports the webview implementation. */
  colorizeSource?(element: HTMLElement): void;
}

/**
 * Owns the conversation transcript rows: creation, selection and the single map
 * of visible turns. History restoration reuses the same rows, so a cached page
 * and a live one can never keep separate copies of the same turn.
 */
export class TranscriptView {
  private turns = new Map<string, OutputTurnElements>();
  private readonly pendingCodePrompts = new WeakMap<Element, HTMLElement>();
  private readonly visiblePrompts = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      const prompt = this.pendingCodePrompts.get(target);
      if (prompt) this.host.colorizeSource?.(prompt);
      this.pendingCodePrompts.delete(target);
      this.visiblePrompts.unobserve(target);
    }
  });
  active: OutputTurnElements | undefined;

  constructor(private readonly host: TranscriptHost) {}

  setProcessFilter(textOnly: boolean): void {
    const { document } = this.host;
    document.body.toggleAttribute("data-process-text-only", textOnly);
    for (const button of document.querySelectorAll<HTMLElement>(".process-filter [data-process-view]")) {
      button.setAttribute("aria-pressed", String((button.dataset.processView === "text") === textOnly));
    }
  }

  get size(): number {
    return this.turns.size;
  }

  keys(): IterableIterator<string> {
    return this.turns.keys();
  }

  values(): IterableIterator<OutputTurnElements> {
    return this.turns.values();
  }

  entries(): IterableIterator<[string, OutputTurnElements]> {
    return this.turns.entries();
  }

  get(turnId: string): OutputTurnElements | undefined {
    return this.turns.get(turnId);
  }

  set(turnId: string, turn: OutputTurnElements): void {
    this.turns.set(turnId, turn);
    if (this.pendingCodePrompts.has(turn.disclosure)) this.visiblePrompts.observe(turn.disclosure);
  }

  clear(): void {
    this.visiblePrompts.disconnect();
    this.turns.clear();
    this.active = undefined;
  }

  select(turnId: string): OutputTurnElements | undefined {
    this.active = this.turns.get(turnId);
    return this.active;
  }

  /** Keep iteration chronological when older rows are mounted above the current page. */
  prependPage(render: (fragment: DocumentFragment) => void): void {
    const mounted = this.turns;
    const active = this.active;
    const page = this.host.document.createDocumentFragment();
    this.turns = new Map();
    try {
      render(page);
      this.host.result.prepend(page);
    } finally {
      for (const [id, turn] of mounted) this.turns.set(id, turn);
      this.active = active;
    }
  }

  last(): OutputTurnElements | undefined {
    return [...this.turns.values()].at(-1);
  }

  create(
    turnId: string,
    source: string,
    options: TranscriptTurnOptions = {},
    parent: HTMLElement | DocumentFragment = this.host.result
  ): OutputTurnElements {
    const { document } = this.host;
    const adapter = domUiAdapter(document);
    source = normalizeInputReferenceSource(source);
    const lazy = options.lazy === true;
    // Stored turns already declare their open state. Only a new live turn
    // needs to collapse the previously opened rows.
    if (!lazy) {
      for (const turn of this.turns.values()) {
        if (turn.disclosure.open) turn.disclosure.open = false;
      }
    }
    const summary = DisclosureTrigger(adapter, []);
    const runningIcon = Spinner(adapter, {
      class: "turn-running codicon codicon-loading codicon-modifier-spin", hidden: true, title: "Dext turn running", role: false
    }, "Dext turn running");
    const chevron = TraceChevron(adapter);
    const time = document.createElement("span");
    time.className = "output-turn-time";
    const timestamp = turnTimestamp(new Date(options.startedAt ?? options.createdAt ?? Date.now()));
    const recorded = options.startedAt === undefined && options.createdAt !== undefined;
    time.textContent = timestamp.time;
    time.title = (recorded ? "Recorded " : "Started ") + timestamp.full;
    const titleName = TraceTitle(adapter, [], { class: "output-turn-title-name" });
    const title = TraceTitle(adapter, [titleName], { class: "output-turn-title" });
    const sourceLabel = inputReferenceDisplayText(source);
    const defaultTitle = options.executePlan
      ? `Plan: ${options.planPath?.split("/").pop() ?? ""}`.trim() || "Dext turn"
      : sourceLabel.split(/\r?\n/, 1)[0]?.slice(0, 140) || "Dext turn";
    // The prompt is the row label: one clipped line closed, all of it open. It
    // never repeats in the body below.
    let prompt: HTMLSpanElement | undefined;
    if (!options.executePlan && sourceLabel) {
      prompt = document.createElement("span");
      prompt.className = "output-turn-prompt";
      for (const part of inputReferenceDisplayParts(source)) {
        prompt.append(part.kind === "ref" ? this.referenceChip(part.reference, turnId, options.sessionId) : document.createTextNode(part.value));
      }
      // Code was written by the reader as source, so it keeps the composer's
      // colors; prose stays prose.
      if (options.mode === "code") {
        title.classList.add("code-prompt");
        if (!lazy) this.host.colorizeSource?.(prompt);
      }
      title.append(prompt);
    }
    const turnTitle = new TurnTitle(titleName, defaultTitle, options.title, prompt);
    const sessionId = options.sessionId ?? this.host.activeSessionId();
    // Scope native actions to this title only, leaving selection menus in the
    // Process and Output bodies intact. Refresh at invocation so cached
    // rows and completed executions cannot retain stale running-state flags.
    const updateContext = (): void => {
      summary.dataset.vscodeContext = JSON.stringify({
        webviewSection: "conversationTurn",
        sessionId,
        turnId,
        dextTurnRunning: this.host.isExecuting() && this.host.activeExecutionSessionId() === sessionId && this.host.activeTurnId() === turnId,
        dextConversationRunning: this.host.isExecuting() && this.host.activeExecutionSessionId() === sessionId,
        preventDefaultContextMenuItems: true
      });
    };
    updateContext();
    summary.addEventListener("contextmenu", updateContext);
    // Keep the turn title as the primary row label, matching the history view;
    // metadata belongs at the trailing edge of the row rather than before it.
    const planExecutionStatus = TraceDescription(adapter, ["Running"], { class: "plan-status", hidden: !options.executePlan });
    summary.append(runningIcon, chevron, title,
      ...(options.executePlan ? [] : [renderTurnMode(adapter, presentTurnMode(options.mode))]),
      planExecutionStatus, time);
    const spillButton = (label: string, line?: number): HTMLButtonElement => {
      const button = this.actionButton("go-to-file", label, () => {
        if (sessionId) this.host.openSpill(sessionId, turnId, line);
      });
      button.className = "output-turn-action turn-spill";
      button.append(label);
      return button;
    };
    const lines = options.spill;
    if (lines === true) {
      // Older histories have one file without source locations.
      summary.append(spillButton("Open saved turn text"));
    } else if (lines?.input !== undefined) {
      summary.append(spillButton("Open full input", lines.input));
    }
    const disclosure = Disclosure(adapter, summary, [], {
      class: "output-turn", open: options.open ?? !lazy, "data-turn-id": turnId
    }) as HTMLDetailsElement;
    let mounted: OutputTurnBody | undefined;
    const ensureBody = () => mounted ??= this.createBody(disclosure, runningIcon, turnId, sessionId, source, lines, spillButton);
    if (!lazy) ensureBody();
    const turn: OutputTurnElements = {
      disclosure, title: turnTitle, planExecutionStatus, spillButton,
      ...(options.planPath ? { planPath: options.planPath } : {}),
      hydrated: !lazy,
      get mountedBody() { return mounted; },
      ensureBody,
      setRunning: running => { if (running || mounted) ensureBody().setRunning(running); }
    };
    parent.append(disclosure);
    if (lazy && prompt && options.mode === "code") this.pendingCodePrompts.set(disclosure, prompt);
    this.set(turnId, turn);
    this.active = turn;
    return turn;
  }

  private createBody(
    disclosure: HTMLDetailsElement, runningIcon: HTMLElement, turnId: string,
    sessionId: string | undefined, source: string, lines: TranscriptTurnOptions["spill"],
    spillButton: OutputTurnElements["spillButton"]
  ): OutputTurnBody {
    const { document } = this.host;
    const adapter = domUiAdapter(document);
    const body = document.createElement("div");
    body.className = "output-turn-body";
    const inputActions = document.createElement("span");
    inputActions.className = "output-turn-actions";
    inputActions.append(
      this.actionButton(TURN_EDIT_ACTION.icon, TURN_EDIT_ACTION.label, () => {
        this.host.edit(source);
        this.host.openInput();
      }),
      this.actionButton(TURN_COPY_INPUT_ACTION.icon, TURN_COPY_INPUT_ACTION.label, () => {
        this.host.copyInput(source);
      })
    );
    // Process and Output fill in as events stream, so their copy payloads are
    // read when clicked instead of being fixed at row creation.
    let readProcessCopy: ((textOnly: boolean) => string) | undefined;
    const textOnly = () => document.body.hasAttribute("data-process-text-only");
    const processCopy = this.host.copyLive(() => readProcessCopy?.(textOnly()) ?? "", "text");
    processCopy.title = "Copy process";
    processCopy.setAttribute("aria-label", processCopy.title);
    processCopy.hidden = true;
    const outputCopyText = { value: "" };
    const outputCopy = this.host.copyLive(() => outputCopyText.value, "output");
    outputCopy.title = "Copy output";
    outputCopy.setAttribute("aria-label", outputCopy.title);
    outputCopy.hidden = true;
    // Process is a timeline the reader opens on demand, never the default view
    // of a new turn. Its single "Worked" line keeps updating while it runs.
    const process = this.section(presentTurn({}).process);
    process.summary.append(inputActions);
    const toolbar = adapter.element("div", { class: "process-toolbar" }, [processCopy]);
    process.body.append(toolbar);
    const todos = this.host.createTodos();
    const questions = this.host.createQuestions(turnId, sessionId);
    const output = renderTurnOutput(adapter, []);
    if (lines && lines !== true) {
      if (lines.process !== undefined) process.body.append(spillButton("Open saved process text", lines.process));
      if (lines.error !== undefined) output.section.append(spillButton("Open full error", lines.error));
    }
    const changes = this.changesTable();
    const footer = document.createElement("div");
    footer.className = "turn-footer";
    // Keep actions outside the replaceable usage snapshot during streaming.
    const metrics = document.createElement("div");
    let activity: HTMLDivElement | undefined;
    let latestTiming: TurnTiming | undefined;
    footer.append(this.footerActions(sessionId, turnId, outputCopy), metrics);
    body.append(todos.element, questions.element, process.disclosure, output.section, changes, footer);
    disclosure.append(body);
    return {
      setRunning: (running: boolean) => {
        if (running === Boolean(activity)) return;
        const focus = document.activeElement;
        runningIcon.hidden = !running;
        footer.hidden = running;
        // Move the same disclosures so streaming updates keep their open state.
        if (running) {
          activity = document.createElement("div");
          activity.className = "turn-activity";
          process.disclosure.replaceWith(activity);
          activity.append(process.disclosure, metrics);
        } else {
          activity?.replaceWith(process.disclosure);
          activity = undefined;
          footer.append(metrics);
        }
        if (focus instanceof HTMLElement && (metrics.contains(focus) || process.summary.contains(focus))) {
          focus.focus({ preventScroll: true });
        }
      },
      process: process.body,
      processDisclosure: process.disclosure,
      processMeta: process.meta,
      todos,
      questions,
      output: output.body,
      changes,
      setMetrics: (usage?: AgentTokenUsage, timing?: TurnTiming) => {
        if (timing) latestTiming = timing;
        const [next] = turnMetrics(adapter, usage, latestTiming);
        const current = metrics.firstElementChild;
        if (!(current instanceof HTMLDetailsElement) || !(next instanceof HTMLDetailsElement)) {
          metrics.replaceChildren(...(next ? [next] : []));
          return;
        }
        // Keep the disclosure open and its summary focused across usage updates.
        current.firstElementChild!.replaceChildren(...next.firstElementChild!.childNodes);
        let focus: HTMLElement | undefined;
        for (const section of current.querySelectorAll<HTMLDetailsElement>("details[data-metric]")) {
          const replacement = next.querySelector<HTMLDetailsElement>(`details[data-metric="${section.dataset.metric}"]`);
          if (!replacement) continue;
          replacement.open = section.open;
          if (section.contains(document.activeElement)) focus = replacement.querySelector("summary") ?? undefined;
        }
        current.lastElementChild!.replaceWith(next.lastElementChild!);
        focus?.focus({ preventScroll: true });
      },
      setProcessCopy: (read, tool) => {
        if (tool && toolbar.firstElementChild === processCopy) toolbar.prepend(renderProcessFilter(adapter, textOnly()));
        readProcessCopy = read;
        processCopy.hidden = !read;
      },
      setOutputCopy: (text: string) => {
        outputCopyText.value = text;
        outputCopy.hidden = text.length === 0;
      }
    };
  }

  private footerActions(sessionId: string | undefined, turnId: string, outputCopy: HTMLButtonElement): HTMLElement {
    const actions = this.host.document.createElement("div");
    actions.className = "turn-footer-actions";
    actions.append(
      outputCopy,
      this.actionButton(TURN_RETRY_ACTION.icon, TURN_RETRY_ACTION.label, () => {
        if (sessionId) this.host.retryTurn(sessionId, turnId);
      }, turnId),
      this.actionButton(TURN_FORK_ACTION.icon, TURN_FORK_ACTION.label, () => {
        if (sessionId) this.host.forkFromTurn(sessionId, turnId);
      }, turnId),
      this.actionButton(TURN_ADD_TO_INPUT_ACTION.icon, TURN_ADD_TO_INPUT_ACTION.label, () => {
        if (sessionId) this.host.addTurnToInput(sessionId, turnId);
      }, turnId),
      this.actionButton(TURN_COPY_ACTION.icon, TURN_COPY_ACTION.label, () => {
        if (sessionId) this.host.copyTurn(sessionId, turnId);
      }, turnId),
      this.actionButton(TURN_DELETE_ACTION.icon, TURN_DELETE_ACTION.label, () => {
        if (sessionId) this.host.deleteTurn(sessionId, turnId);
      }, turnId)
    );
    return actions;
  }

  private section(section: TurnRenderModel["process"]): {
    disclosure: HTMLDetailsElement;
    body: HTMLElement;
    meta: HTMLElement;
    summary: HTMLElement;
  } {
    const view = renderTurnSection(domUiAdapter(this.host.document), section);
    // Legacy hooks still identify cached turns.
    view.disclosure.classList.add("output-turn-section");
    return { ...view, disclosure: view.disclosure as HTMLDetailsElement };
  }

  /** The prompt's @path tokens stay readable chips, at prose size. */
  private referenceChip(reference: ContextReferenceOccurrence, turnId: string, sessionId?: string): HTMLElement {
    const descriptor = fileReferenceChipDescriptor(contextReferenceLabel(reference), reference.payload);
    return createFileReferenceChip({
      document: this.host.document,
      ...descriptor,
      modifierClass: "turn-prompt-reference",
      icon: reference.kind === "dir" ? "folder" : reference.kind === "symbol" ? "symbol-method" : "file",
      ...(reference.kind === "file" ? { onOpen: () => this.host.openFileReference(reference.payload, turnId, sessionId) } : {})
    });
  }

  /** Hidden until [setChanges] fills it, so the row order never shifts.
   * The .markdown-body wrapper gives it the answer's own table style. */
  private changesTable(): HTMLElement {
    const wrapper = this.host.document.createElement("div");
    wrapper.className = "markdown-body";
    wrapper.hidden = true;
    const table = this.host.document.createElement("table");
    table.className = "output-turn-changes";
    const head = this.host.document.createElement("thead");
    const row = this.host.document.createElement("tr");
    for (const label of ["File", "Change", "Diff"]) {
      const cell = this.host.document.createElement("th");
      cell.textContent = label;
      row.append(cell);
    }
    const actions = this.host.document.createElement("th");
    actions.setAttribute("aria-label", "Add to Input");
    row.append(actions);
    head.append(row);
    table.append(head, this.host.document.createElement("tbody"));
    wrapper.append(table);
    return wrapper;
  }

  /** Show the changes and link matching file mentions in the answer. */
  setChanges(turn: OutputTurnElements, sessionId: string | undefined, turnId: string, files: readonly TurnChange[]): void {
    const { output, changes } = turn.ensureBody();
    changes.hidden = files.length === 0;
    const document = this.host.document;
    const rows = files.map((file) => {
      const item = document.createElement("tr");
      item.className = "output-turn-change";
      const path = document.createElement("td");
      path.className = "output-turn-change-path";
      const link = this.changedFileLink(file, turnId, sessionId);
      link.textContent = file.path;
      path.append(link);
      const text = document.createElement("td");
      text.className = "output-turn-change-reason";
      text.textContent = file.reason;
      const diff = document.createElement("td");
      diff.className = "output-turn-change-diff";
      diff.append(this.actionButton("diff", `Open diff for ${file.path}`, () => {
        if (sessionId) this.host.openTurnDiff(sessionId, turnId, file.path);
      }));
      const actions = document.createElement("td");
      actions.className = "output-turn-change-actions";
      const add = this.actionButton(TURN_ADD_TO_INPUT_ACTION.icon, "Add this file's lines to Input", () => {
        if (sessionId) this.host.addTurnChangeToInput(sessionId, turnId, file.path);
      }, turnId);
      add.classList.add("output-turn-change-add");
      actions.append(add);
      item.append(path, text, diff, actions);
      return item;
    });
    changes.querySelector("tbody")?.replaceChildren(...rows);
    for (const code of output.querySelectorAll("code")) {
      if (code.closest("[data-script-view], a")) continue;
      const path = code.textContent ?? "";
      // A path named by its tail counts too: that is how answers abbreviate it.
      const hits = files.filter((file) => file.path === path || file.path.endsWith(`/${path}`));
      if (hits.length !== 1) continue;
      const [file] = hits as [TurnChange];
      const link = this.changedFileLink(file, turnId, sessionId);
      code.replaceWith(link);
      link.append(code);
    }
  }

  private changedFileLink(file: TurnChange, turnId: string, sessionId?: string): HTMLAnchorElement {
    const link = this.host.document.createElement("a");
    link.href = "#";
    link.className = "output-turn-change-link";
    link.title = `${file.path} — ${file.reason}`;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.host.openFileReference(file.path, turnId, sessionId);
    });
    return link;
  }

  /** Keep a button inside the summary from folding the turn on click. */
  turnActionsDisabled(turnId?: string): boolean {
    return this.host.isExecuting() && (turnId === undefined || turnId === this.host.activeTurnId());
  }

  private actionButton(icon: string, label: string, activate: () => void, disableForTurn?: string): HTMLButtonElement {
    const button = this.host.document.createElement("button");
    button.type = "button";
    button.className = "output-turn-action icon-button compact";
    button.title = label;
    button.setAttribute("aria-label", label);
    if (disableForTurn !== undefined) {
      button.disabled = this.turnActionsDisabled(disableForTurn);
      button.dataset.disableWhileRunning = "true";
    }
    const glyph = this.host.document.createElement("i");
    glyph.className = `codicon codicon-${icon}`;
    button.append(glyph);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      activate();
    });
    return button;
  }
}
