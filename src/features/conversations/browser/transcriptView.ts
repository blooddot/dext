import type { DextHistoryRecord } from "../contracts/history.js";
import { type TurnChange } from "../domain/turnDiff.js";
import { inputReferenceDisplayText, normalizeInputReferenceSource } from "../../workspace/domain/fileReference.js";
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
  presentTurn,
  presentTurnMode,
  type TurnRenderModel
} from "../presentation/turnPresentation.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import type { UiButton } from "../../../shared/ui/contracts/uiComposition.js";
import { renderToolbar, renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { renderTurnChanges, renderTurnChangeLink, renderTurnChangeRow, renderInputSource, renderInstructionGroup, renderInstructionText, renderSingleInstruction, renderProcessFilter, renderTurnHeader, renderTurnOutput, renderTurnSection } from "../presentation/turnComponents.js";
import { openForkMenu } from "./forkMenu.js";
import type { CompactForkRequest } from "../contracts/protocol.js";
import { turnMetrics } from "../presentation/turnMetrics.js";
import type { AgentTokenUsage, TurnTiming } from "../../../shared/contracts/types.js";
import { TurnTitle } from "./turnTitle.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { Toolbar } from "../../../shared/ui/components/layout/layoutComponents.js";
import { Disclosure } from "../../../shared/ui/components/content/disclosure.js";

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
  addInstruction(text: string, id?: string, spill?: HTMLElement): void;
  setRunning(running: boolean): void;
  process: HTMLElement;
  processDisclosure: HTMLDetailsElement;
  processMeta?: HTMLElement;
  todos: AgentTodoView;
  questions: AgentInputView;
  output: HTMLElement;
  changes: ReturnType<typeof renderTurnChanges<HTMLElement>>;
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
  compactFork: (message: CompactForkRequest) => void;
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

  releaseControls(preserve?: OutputTurnElements): void {
    for (const turn of this.turns.values()) {
      if (turn !== preserve && turn.mountedBody?.questions.hasControls) turn.mountedBody.questions.dispose();
    }
  }

  clear(preserve?: OutputTurnElements): void {
    this.visiblePrompts.disconnect();
    this.releaseControls(preserve);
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
    const sourceLabel = inputReferenceDisplayText(source);
    const defaultTitle = options.executePlan
      ? `Plan: ${options.planPath?.split("/").pop() ?? ""}`.trim() || "Dext turn"
      : sourceLabel.split(/\r?\n/, 1)[0]?.slice(0, 140) || "Dext turn";
    const header = renderTurnHeader(adapter, {
      name: options.title || defaultTitle, renamed: !!options.title, mode: presentTurnMode(options.mode),
      startedAt: options.startedAt, createdAt: options.createdAt, planStatus: options.executePlan ? "Running" : undefined,
      prompt: options.executePlan || !sourceLabel ? undefined : renderInputSource(adapter, source)
    });
    const { summary, prompt, planStatus: planExecutionStatus } = header;
    if (prompt && options.mode === "code" && !lazy) this.host.colorizeSource?.(prompt);
    const turnTitle = new TurnTitle(header.name, defaultTitle, options.title, prompt);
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
    const spillButton = (label: string, line?: number): HTMLButtonElement => {
      const button = this.actionButton(ui.Button({ action: "open", icon: "go-to-file", label, iconOnly: true }), () => {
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
    // Follow-up instructions can mount long after the turn header.
    disclosure.addEventListener("click", event => {
      const reference = event.target instanceof Element
        ? event.target.closest<HTMLElement>(".turn-prompt-reference > [data-open-file-reference]")?.dataset.openFileReference
        : undefined;
      if (!reference) return;
      event.preventDefault();
      event.stopPropagation();
      this.host.openFileReference(reference, turnId, sessionId);
    });
    let mounted: OutputTurnBody | undefined;
    const ensureBody = () => mounted ??= this.createBody(disclosure, header.runningIcon!, turnId, sessionId, source, lines, spillButton);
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
    const inputActions = renderToolbar(adapter, ui.Toolbar({ label: "Input actions", children: [
      ui.Button({ action: "edit", iconOnly: true, ...TURN_EDIT_ACTION }),
      ui.Button({ action: "copyInput", iconOnly: true, ...TURN_COPY_INPUT_ACTION })
    ] }), { class: "output-turn-actions" }, node => this.actionButton(node, () => {
      if (node.action === "edit") {
        this.host.edit(source);
        this.host.openInput();
      } else this.host.copyInput(source);
    }), "span");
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
    const toolbar = Toolbar(adapter, "Process actions", { class: "process-toolbar" }, [processCopy]);
    process.body.append(toolbar);
    const todos = this.host.createTodos();
    const questions = this.host.createQuestions(turnId, sessionId);
    const output = renderTurnOutput(adapter, []);
    const instructionIds = new Set<string>();
    let singleInstruction: HTMLElement | undefined;
    let instructionGroup: ReturnType<typeof renderInstructionGroup<HTMLElement>> | undefined;
    if (lines && lines !== true) {
      if (lines.process !== undefined) process.body.append(spillButton("Open saved process text", lines.process));
      if (lines.error !== undefined) output.section.append(spillButton("Open full error", lines.error));
    }
    const changes = renderTurnChanges(adapter, []);
    // Keep actions outside the replaceable usage snapshot during streaming.
    const metrics = adapter.element("div", {}, []);
    let activity: HTMLElement | undefined;
    let latestTiming: TurnTiming | undefined;
    const footer = adapter.element("div", { class: "turn-footer" }, [this.footerActions(sessionId, turnId, outputCopy), metrics]);
    const body = adapter.element("div", { class: "output-turn-body" },
      [todos.element, questions.element, process.disclosure, output.section, changes.disclosure, footer]);
    disclosure.append(body);
    return {
      addInstruction(text, id, spill) {
        if (id && instructionIds.has(id)) return;
        if (id) instructionIds.add(id);
        const row = renderInstructionText(adapter, text, spill);
        if (instructionGroup) {
          instructionGroup.items.append(row);
          instructionGroup.count.textContent = String(instructionGroup.items.childElementCount);
        } else if (singleInstruction) {
          const section = singleInstruction.parentElement!;
          const hadFocus = section.contains(document.activeElement);
          instructionGroup = renderInstructionGroup(adapter, [singleInstruction, row]);
          section.replaceWith(instructionGroup.section);
          if (hadFocus) instructionGroup.section.querySelector("summary")?.focus({ preventScroll: true });
          singleInstruction = undefined;
        } else {
          singleInstruction = row;
          output.section.before(renderSingleInstruction(adapter, row));
        }
      },
      setRunning: (running: boolean) => {
        if (running === Boolean(activity)) return;
        const focus = document.activeElement;
        runningIcon.hidden = !running;
        footer.hidden = running;
        // Move the same disclosures so streaming updates keep their open state.
        if (running) {
          // Only output produced in this live turn retains navigation motion after completion.
          output.body.setAttribute("data-run-output", "");
          activity = adapter.element("div", { class: "turn-activity" }, []);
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
    const actions = ui.Toolbar({ label: "Turn actions", children: [
      ui.Button({ action: "retry", iconOnly: true, ...TURN_RETRY_ACTION }),
      ui.Button({ action: "fork", iconOnly: true, ...TURN_FORK_ACTION }),
      ui.Button({ action: "add", iconOnly: true, ...TURN_ADD_TO_INPUT_ACTION }),
      ui.Button({ action: "copy", iconOnly: true, ...TURN_COPY_ACTION }),
      ui.Button({ action: "delete", iconOnly: true, ...TURN_DELETE_ACTION })
    ] });
    return renderToolbar<HTMLElement, typeof actions.children>(domUiAdapter(this.host.document), actions, { class: "turn-footer-actions" },
      node => this.actionButton(node, button => {
        if (!sessionId) return;
        switch (node.action) {
          case "retry": return this.host.retryTurn(sessionId, turnId);
          case "fork": return openForkMenu(button, sessionId, turnId, () => this.host.forkFromTurn(sessionId, turnId), this.host.compactFork);
          case "add": return this.host.addTurnToInput(sessionId, turnId);
          case "copy": return this.host.copyTurn(sessionId, turnId);
          case "delete": return this.host.deleteTurn(sessionId, turnId);
        }
      }, turnId), "div", [outputCopy]);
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

  /** Show the changes and link matching file mentions in the answer. */
  setChanges(turn: OutputTurnElements, sessionId: string | undefined, turnId: string, files: readonly TurnChange[]): void {
    const { output, changes } = turn.ensureBody();
    const adapter = domUiAdapter(this.host.document);
    const rows = files.map(file => renderTurnChangeRow(adapter, file, this.changedFileLink(file, turnId, sessionId), (kind, icon, label) => {
      if (kind === "diff") return this.actionButton(ui.Button({ action: kind, icon, label, iconOnly: true }), () => {
        if (sessionId) this.host.openTurnDiff(sessionId, turnId, file.path);
      });
      const add = this.actionButton(ui.Button({ action: kind, icon, label, iconOnly: true }), () => {
        if (sessionId) this.host.addTurnChangeToInput(sessionId, turnId, file.path);
      }, turnId);
      add.classList.add("output-turn-change-add");
      return add;
    }));
    changes.body.replaceChildren(...rows);
    changes.count.textContent = String(rows.length);
    changes.disclosure.hidden = rows.length === 0;
    for (const code of output.querySelectorAll("code")) {
      if (code.closest("[data-script-view], a")) continue;
      const path = code.textContent ?? "";
      // A path named by its tail counts too: that is how answers abbreviate it.
      const hits = files.filter((file) => file.path === path || file.path.endsWith(`/${path}`));
      if (hits.length !== 1) continue;
      const [file] = hits as [TurnChange];
      const link = this.changedFileLink(file, turnId, sessionId);
      code.replaceWith(link);
      link.replaceChildren(code);
    }
  }

  private changedFileLink(file: TurnChange, turnId: string, sessionId?: string): HTMLElement {
    const link = renderTurnChangeLink(domUiAdapter(this.host.document), file, file.path);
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

  private actionButton(node: UiButton, activate: (button: HTMLButtonElement) => void, disableForTurn?: string): HTMLButtonElement {
    const button = renderUiButton(domUiAdapter(this.host.document), node, {
      class: "output-turn-action icon-button compact",
      disabled: disableForTurn !== undefined && this.turnActionsDisabled(disableForTurn),
      "data-disable-while-running": disableForTurn !== undefined ? "true" : false
    }) as HTMLButtonElement;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      activate(button);
    });
    return button;
  }
}
