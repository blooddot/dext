import { operationResultView } from "./operationResults.js";
import { resourceResultView } from "./resourceResult.js";
import { renderProcessProgress } from "./processComponents.js";
import { contextReferenceIcon, contextReferenceLabel, inputReferenceDisplayParts } from "../../workspace/domain/fileReference.js";
import { FileReferenceChip, fileReferenceChipDescriptor } from "../../../shared/ui/components/content/fileReferenceChip.js";
import type { TurnChange } from "../domain/turnDiff.js";
import type { ApplyResult, DextResult, RuntimeResponse, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import { turnTimestamp, TURN_ADD_TO_INPUT_ACTION, patchApplicationText, resultCopyText, type TurnModePresentation, type TurnRenderModel } from "./turnPresentation.js";
import type { AgentMessagePresentation } from "./agentMessagePresentation.js";
import { formatJsonOutput } from "../../../shared/lib/jsonOutput.js";
import { renderUiView } from "../../../shared/ui/rendering/uiViewPresentation.js";
import type { Children, MarkupAdapter, UiRenderAdapter } from "../../../shared/ui/rendering/renderAdapter.js";
import { CodeBlock, Markdown, Text } from "../../../shared/ui/components/content/contentComponents.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/ui/components/content/disclosure.js";
import { Alert, Spinner } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import {
  TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  renderTraceNode, TraceDescription, TraceTitle
} from "../../../shared/ui/components/content/traceComponents.js";

/** Prompts and follow-up instructions display the same chips while copy keeps the raw source. */
export function renderInputSource<E>(adapter: UiRenderAdapter<E>, source: string): Children<E> {
  return inputReferenceDisplayParts(source).map((part) => {
    if (part.kind === "text") return part.value;
    const reference = part.reference;
    return FileReferenceChip(adapter, fileReferenceChipDescriptor(contextReferenceLabel(reference), reference.payload), {
      modifierClass: "turn-prompt-reference", icon: contextReferenceIcon(reference),
      ...(reference.kind === "file" && { reference: reference.payload })
    }).chip;
  });
}

export function renderInstructionText<E>(adapter: UiRenderAdapter<E>, text: string, spill?: E): E {
  return adapter.element("div", { class: "turn-instruction-text markdown-body" }, [
    ...renderInputSource(adapter, text), ...(spill ? [spill] : [])
  ]);
}

export function renderSingleInstruction<E>(adapter: UiRenderAdapter<E>, row: E): E {
  return adapter.element("div", { class: "turn-instructions", "data-turn-section": "instructions" }, [
    adapter.element("div", { class: "turn-instruction-label" }, ["User instruction"]), row
  ]);
}

export function renderInstructionGroup<E>(adapter: UiRenderAdapter<E>, rows: readonly E[]) {
  const count = adapter.element("span", {}, [String(rows.length)]);
  const label = adapter.element("span", {}, ["User instructions · ", count]);
  const items = adapter.element("div", { class: "turn-instruction-items" }, rows);
  const section = Disclosure(adapter, DisclosureTrigger(adapter, [TraceChevron(adapter), label]), [items], {
    class: "turn-section turn-instructions", "data-turn-section": "instructions"
  });
  return { section, count, items };
}

interface TurnHeader<E> {
  name: string;
  renamed: boolean;
  prompt: Children<E> | undefined;
  mode: TurnModePresentation;
  startedAt: number | undefined;
  createdAt: number | undefined;
  planStatus: string | undefined;
  spill?: E;
  history?: { actions?: E };
}

/** A prompt remains selectable after a rename. Executed Plans show only their name and status. */
export function renderTurnHeader<E>(adapter: UiRenderAdapter<E>, row: TurnHeader<E>) {
  const history = row.history;
  const plan = row.planStatus !== undefined;
  const prompt = !plan && row.prompt ? TraceTitle(adapter, row.prompt, { class: "output-turn-prompt" }) : undefined;
  const name = TraceTitle(adapter, [row.name], { class: "output-turn-title-name", hidden: !row.renamed && !!prompt });
  const title = TraceTitle(adapter, prompt ? [name, prompt] : [name], {
    class: "output-turn-title" + (prompt && row.mode.value === "code" ? " code-prompt" : "")
  });
  const date = new Date(row.startedAt ?? row.createdAt ?? Date.now());
  const stamp = turnTimestamp(date);
  const full = history ? `${date.getFullYear()}/${stamp.compact}` : stamp.full;
  const recorded = row.startedAt === undefined && row.createdAt !== undefined;
  const time = TraceDescription(adapter, [history ? full : stamp.time], {
    title: (recorded ? "Recorded " : "Started ") + full,
    class: history ? "history-meta history-record-time" : "output-turn-time"
  });
  const runningIcon = history ? undefined : Spinner(adapter, {
    class: "turn-running codicon", "data-ui-motion": "spin", hidden: true, title: "Dext turn running", role: false
  }, "Dext turn running");
  const planStatus = TraceDescription(adapter, [row.planStatus ?? "Running"], { class: "plan-status", hidden: !plan });
  const summary = DisclosureTrigger(adapter, [
    ...(runningIcon ? [runningIcon] : []), TraceChevron(adapter), title,
    ...(row.spill ? [row.spill] : []),
    ...(plan ? [] : [renderTurnMode(adapter, row.mode)]),
    ...(plan || !history ? [planStatus] : []), time,
    ...(history?.actions ? [history.actions] : [])
  ], { title: history?.actions ? "Right-click for turn actions" : false });
  return { summary, name, prompt, runningIcon, planStatus };
}

/** Live turns fill the count and table together when the change list arrives. */
export function renderTurnChanges<E>(adapter: UiRenderAdapter<E>, rows: readonly E[]) {
  const { element } = adapter;
  const count = element("span", {}, [String(rows.length)]);
  const summary = DisclosureTrigger(adapter, [
    TraceChevron(adapter), element("span", { class: "turn-section-meta" }, ["Changed files · ", count])
  ]);
  const headings = ["File", "Change", "Diff"].map(label => element("th", {}, [label]));
  headings.push(element("th", { "aria-label": "Add to Input" }, []));
  const body = element("tbody", {}, rows);
  const table = element("table", { class: "output-turn-changes" }, [
    element("thead", {}, [element("tr", {}, headings)]), body
  ]);
  const disclosure = Disclosure(adapter, summary, [element("div", { class: "turn-section-body markdown-body" }, [table])], {
    class: "turn-section", "data-turn-section": "changes", hidden: !rows.length
  });
  return { disclosure, count, body };
}

export function renderTurnChangeLink<E>(
  { element }: UiRenderAdapter<E>, file: TurnChange, content: E | string
): E {
  return element("a", {
    class: "output-turn-change-link", href: "#", "data-open-file-reference": file.path, title: `${file.path} — ${file.reason}`
  }, [content]);
}

export function renderTurnChangeRow<E>(
  { element }: UiRenderAdapter<E>, file: TurnChange, link: E,
  action: (kind: "diff" | "add", icon: string, label: string) => E
): E {
  const cell = (name: string, content: E | string) => element("td", { class: "output-turn-change-" + name }, [content]);
  return element("tr", { class: "output-turn-change" }, [
    cell("path", link), cell("reason", file.reason),
    cell("diff", action("diff", "diff", "Open diff for " + file.path)),
    cell("actions", action("add", TURN_ADD_TO_INPUT_ACTION.icon, "Add this file's lines to Input"))
  ]);
}

export function renderCompaction<E>(adapter: UiRenderAdapter<E>, text: string): E {
  const line = ui.TraceLine({ children: [ui.TraceIcon({ icon: "fold" }), ui.TraceDescription({ text })] });
  return renderTraceNode(adapter, line, { class: "agent-stream-item agent-trace-compaction", role: false },
    line.children.map(node => renderTraceNode(adapter, node, {})), "div");
}

export function renderProcessFilter<E>(adapter: UiRenderAdapter<E>, textOnly = false): E {
  return adapter.element("div", { class: "process-filter", role: "group", "aria-label": "Process view" }, [
    renderUiButton(adapter, ui.Button({ action: "all", label: "All" }), { "data-process-view": "all", "aria-pressed": String(!textOnly) }),
    renderUiButton(adapter, ui.Button({ action: "text", label: "Text" }), { "data-process-view": "text", "aria-pressed": String(textOnly) })
  ]);
}

/** The process line: one light `Worked …` row that unfolds into the timeline.
 * It never renders a section label of its own. */
export function renderTurnSection<E>(
  adapter: UiRenderAdapter<E>, process: TurnRenderModel["process"], children: readonly E[] = [],
  open = false, action?: E
): { disclosure: E; body: E; meta: E; summary: E } {
  const el = adapter.element;
  const meta = TraceDescription(adapter, renderProcessProgress(adapter, process.detail ?? ""), { class: "turn-section-meta disclosure-meta" });
  const summary = TraceCollapsibleTrigger(adapter, [
    TraceChevron(adapter),
    meta,
    ...(action ? [el("span", { class: "turn-section-actions" }, [action])] : [])
  ]);
  const content = TraceCollapsibleContent(adapter, children, { class: "turn-section-body" }, "div");
  return {
    disclosure: TraceCollapsible(adapter, summary, content, { class: "turn-section", "data-turn-section": "process", open }),
    body: content[0]!, meta, summary
  };
}

/** The answer is never a fold target: one divider separates it from the timeline. */
export function renderTurnOutput<E>(adapter: UiRenderAdapter<E>, children: readonly E[], copy?: E): { section: E; body: E } {
  const el = adapter.element;
  const body = el("div", { class: "turn-output-body" }, children);
  return {
    section: el("section", { class: "turn-output", "data-turn-section": "output" }, [...(copy ? [copy] : []), body]),
    body
  };
}

/** The submitted mode is plain metadata beside the prompt, not a pill. */
export function renderTurnMode<E>(adapter: UiRenderAdapter<E>, mode: TurnModePresentation): E {
  return adapter.element("span", { class: "turn-mode", "data-mode": mode.value, title: mode.title }, [mode.label]);
}

/** Copy controls belong to the section title bar, not to the content they copy. */
export function renderTurnMarkdown<E>(adapter: UiRenderAdapter<E>, body: E): E {
  return adapter.element("div", { class: "output-text-copyable" }, [body]);
}

/** A literal JSON view shared by both hosts. Copy always receives the raw source
 * and sits in the JSON title bar, so it stays exact even when Output has more
 * than one result. */
export function renderTurnJson<E>(adapter: UiRenderAdapter<E>, text: string, copy?: E): E | undefined {
  const formatted = formatJsonOutput(text);
  if (formatted === undefined) return undefined;
  const summary = DisclosureTrigger(adapter, [TraceChevron(adapter), Text("JSON"), ...(copy ? [copy] : [])]);
  const content = CodeBlock(adapter, ui.CodeBlock({ code: formatted }), { class: "json-output-text" });
  return adapter.element("div", { class: "output-text-copyable json-output" }, [
    Disclosure(adapter, summary, [content], { class: "execution-disclosure json-disclosure", open: true })
  ]);
}

export function renderTurnDisclosureSummary<E>(
  adapter: UiRenderAdapter<E>, label: string, detail: string, detailClass = "disclosure-meta"
): E {
  return TraceCollapsibleTrigger(adapter, [
    TraceChevron(adapter), TraceTitle(adapter, [label]), TraceDescription(adapter, [detail], { class: detailClass })
  ]);
}

export function renderTurnError<E>(adapter: UiRenderAdapter<E>, text: string): E {
  return Alert(adapter, text, { class: "error-output" }, "pre");
}

/** Sequential steps retain output order. Concurrent branches share one grid, including
 * branches without visible results so that the branch numbers remain meaningful. */
export function renderTurnSteps<E>(
  adapter: MarkupAdapter<E>, steps: readonly WorkflowStepResponse[],
  execution: (response: RuntimeResponse) => E[], prepareStream: (output: E) => E
): E[] {
  const rows: E[] = [];
  let branches: E[] = [];
  const flush = () => {
    if (!branches.length) return;
    rows.push(adapter.element("div", { class: "fan-out" }, branches));
    branches = [];
  };
  for (const step of steps) {
    if (step.branch === undefined) flush();
    if (step.quiet) continue;
    let content: E[];
    if (step.stream) {
      const { channel, text } = step.stream;
      content = [prepareStream(Markdown(adapter, ui.Markdown({ source: text }), {
        trustedLinks: true, copyCode: true,
        attributes: { class: `markdown-body process-output process-output-${channel}`, "data-channel": channel }
      }))];
    } else if (step.response) {
      content = execution(step.response);
    } else {
      const detail = step.state + (step.assignment ? " | " + step.assignment : "");
      const summary = renderTurnDisclosureSummary(adapter, step.method, detail);
      const errors = step.error ? [renderTurnError(adapter, String(step.error))] : [];
      content = [Disclosure(adapter, summary, errors, { class: "execution-disclosure step-disclosure" })];
    }
    if (step.branch !== undefined) {
      branches.push(adapter.element("section", {
        class: "execution-result fan-out-branch", "data-branch": String(step.branch + 1)
      }, content));
    } else if (content.length) {
      rows.push(adapter.element("section", { class: "execution-result" }, content));
    }
  }
  flush();
  return rows;
}

export interface TurnResultAdapter<E> extends MarkupAdapter<E> {
  markdown(text: string): E;
  json(text: string): E;
  plan(path: string): E;
}

/** One result dispatch and layout policy for History and Conversation. Host actions
 * (open a plan, copy output) remain callbacks on the adapters. */
export function renderTurnResult<E>(adapter: TurnResultAdapter<E>, result: DextResult, patchApplication?: ApplyResult): E[] {
  const textOutput = (text: string): E => formatJsonOutput(text) === undefined ? adapter.markdown(text) : adapter.json(text);
  if (result.kind === "apiEdit" || result.kind === "ask" || result.kind === "plan" || result.kind === "skill" || result.kind === "template") {
    return [textOutput(result.text), ...(result.kind === "plan" && result.planPath ? [adapter.plan(result.planPath)] : [])];
  }
  if (result.kind === "agent") {
    const notice = patchApplicationText(result, patchApplication);
    return [
      ...(result.text ? [textOutput(result.text)] : []),
      ...(notice ? [Alert(adapter, notice, {
        class: `patch-application ${patchApplication?.status ?? "ignored"}`,
        role: patchApplication?.status === "conflict" ? "alert" : "status"
      }, "div")] : [])
    ];
  }
  if (result.kind === "apply" || result.kind === "ui") return [adapter.markdown(resultCopyText(result))];
  const view = result.kind === "view" ? result : resourceResultView(result) ?? operationResultView(result);
  if (view) {
    const tree = renderUiView(adapter, view);
    if (tree) return [tree];
    if (result.kind === "view") return [];
  }
  const json = resultCopyText(result);
  return json ? [adapter.json(json)] : [];
}

export interface TurnMessageAdapter<E> extends UiRenderAdapter<E> {
  prose(text: string): E;
  code(text: string): E;
}

/** Process messages share structure too; the live view only owns when to update them. */
export function renderTurnMessage<E>(adapter: TurnMessageAdapter<E>, message: AgentMessagePresentation): E[] {
  if (!message.structured) return [adapter.prose(message.text)];
  const el = adapter.element;
  const disclosure = (label: string, detail: string, className: string, children: E[]): E =>
    TraceCollapsible(adapter, renderTurnDisclosureSummary(adapter, label, detail),
      TraceCollapsibleContent(adapter, children), { class: className });
  return [el("section", { class: `agent-result process-result-${message.kind}` }, [
    el("div", { class: "agent-result-heading" }, [
      renderTraceNode(adapter, ui.TraceTitle({ text: message.title }), { class: "agent-result-title" }),
      ...(message.meta.length ? [renderTraceNode(adapter, ui.TraceDescription({ text: message.meta.join(" · ") }), { class: "agent-result-meta" })] : [])
    ]),
    ...(message.text ? [adapter.prose(message.text)] : []),
    ...message.details.map(detail => renderTraceNode(adapter, ui.TraceLine({ children: [] }), {
      class: `agent-result-detail ${detail.tone}`, role: false
    }, [
      ...(detail.meta ? [renderTraceNode(adapter, ui.TraceDescription({ text: detail.meta }), { class: "agent-result-detail-meta" })] : []),
      Text(detail.text)
    ], "div")),
    ...message.references.map((reference) => disclosure(reference.uri.replaceAll("\\", "/").split("/").pop() ?? reference.uri,
      [reference.location, reference.symbol].filter(Boolean).join(" · "), "agent-result-reference", [
        el("div", { class: "agent-file-path" }, [reference.uri]),
        ...(reference.content ? [adapter.code(reference.content)] : [])
      ])),
    ...message.sections.map((section) => disclosure(section.title, "", `agent-result-section ${section.tone}`, [
      el("div", { class: "agent-result-section-body" }, [section.code ? adapter.code(section.text) : adapter.prose(section.text)])
    ]))
  ])];
}

