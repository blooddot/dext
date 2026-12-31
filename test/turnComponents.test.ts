import { describe, expect, it, vi } from "vitest";
import { defaultTreeAdapter, html, parseFragment, serializeOuter } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { renderTurnSteps, renderTurnHeader, renderTurnResult, renderTurnSection, renderTurnMode, renderTurnOutput, renderTurnMessage, renderTurnJson } from "../src/features/conversations/presentation/turnComponents.js";
import {
  renderProcessMessage, renderProcessPanel, renderProcessProgress, renderToolCommand, renderToolGroup
} from "../src/features/conversations/presentation/processComponents.js";
import { htmlUiAdapter } from "../src/shared/ui/rendering/htmlUiAdapter.js";
import { domUiAdapter } from "../src/platform/browser/ui/domUiAdapter.js";
import { Spinner, renderFeedback } from "../src/shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../src/shared/ui/api/uiComponents.js";
import { Code, CodeBlock, Markdown, Separator, Text } from "../src/shared/ui/components/content/contentComponents.js";
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle
} from "../src/shared/ui/components/content/traceComponents.js";
import type { MarkupAdapter } from "../src/shared/ui/rendering/renderAdapter.js";
import { renderUiView, uiViewText } from "../src/shared/ui/rendering/uiViewPresentation.js";
import { Dialog } from "../src/shared/ui/components/overlay/dialog.js";
import { Field, Form, Textarea } from "../src/shared/ui/components/input/formComponents.js";
import { Button } from "../src/shared/ui/components/input/nativeControls.js";
import { presentTurn, presentTurnMode, resultCopyText } from "../src/features/conversations/presentation/turnPresentation.js";
import type { UiViewResult } from "../src/shared/ui/contracts/uiView.js";
import { presentAgentMessage } from "../src/features/conversations/presentation/agentMessagePresentation.js";

type ParsedElement = DefaultTreeAdapterTypes.Element;

// Use the existing HTML parser as the document's tree storage. The production
// DOM adapter still drives creation, attribute writes, and text insertion.
function parsedDocument(): Document {
  return {
    createElement(tag: string) {
      const node = defaultTreeAdapter.createElement(tag, html.NS.HTML, []);
      return Object.assign(node, {
        setAttribute: (name: string, value: string) => node.attrs.push({ name, value }),
        append: (...children: (string | ParsedElement)[]) => {
          for (const child of children) {
            if (typeof child === "string") defaultTreeAdapter.insertText(node, child);
            else defaultTreeAdapter.appendChild(node, child);
          }
        },
        insertAdjacentHTML: (_position: "afterbegin", source: string) => {
          for (const child of parseFragment(node, source, {}).childNodes) defaultTreeAdapter.appendChild(node, child);
        }
      });
    }
  } as unknown as Document;
}

function presentation<E>(adapter: MarkupAdapter<E>, interactive: boolean): E {
  const literal = Text('<img src=x onerror="bad"> & "quotes"');
  return adapter.element("section", { open: true, hidden: false, "aria-expanded": "false", title: literal }, [
    adapter.element("input", { type: "checkbox", checked: true, disabled: !interactive }, []),
    Separator(adapter),
    literal,
    Code(adapter, literal),
    CodeBlock(adapter, ui.CodeBlock({ code: literal })),
    renderFeedback(adapter, ui.Badge({ text: "Completed", status: "completed" })),
    Spinner(adapter, {}, "Loading"),
    Markdown(adapter, ui.Markdown({ source: "[label](file:///example.md) [bad](javascript:alert%281%29) ![alt < &](https://example.org/image.png)\n\n" + literal }),
      { trustedLinks: interactive })
  ]);
}

function comparableStructure(source: string) {
  return parseFragment(source).childNodes.map((node) => serializeOuter(node));
}

function planFixture<E>(adapter: MarkupAdapter<E>, interactive: boolean): E {
  const task = TraceLine(adapter, [
    TraceIcon(adapter, "check"),
    TraceTitle(adapter, [
      Markdown(adapter, ui.Markdown({ source: "**Check** the output." }), { trustedLinks: true }),
      TraceDescription(adapter, ["verify: npm test"], { class: "agent-todo-verify" }, "div")
    ], { class: "agent-todo-text" }, "div"),
    renderFeedback(adapter, ui.Badge({ text: "Completed" }), { class: "agent-todo-status" })
  ], { class: "agent-todo-item", "data-status": "completed" });
  const phase = TraceCollapsible(adapter, TraceCollapsibleTrigger(adapter, [
    TraceIcon(adapter, "chevron-right"), TraceTitle(adapter, ["Build"]), TraceDescription(adapter, ["1/1"])
  ], { class: "agent-todo-item" }), TraceCollapsibleContent(adapter, [
    Trace(adapter, [task], { class: "agent-todo-list" })
  ]));
  const acceptanceRow = TraceLine(adapter, [
    adapter.element("input", { id: "acceptance-a", type: "checkbox", checked: true, disabled: !interactive }, []),
    adapter.element("label", { for: "acceptance-a" }, ["Review output"])
  ], { class: "agent-acceptance-item" });
  return TraceCollapsible(adapter, TraceCollapsibleTrigger(adapter, [
    TraceIcon(adapter, "chevron-right"), TraceTitle(adapter, ["Todo"]), TraceDescription(adapter, ["1/1 completed"])
  ]), TraceCollapsibleContent(adapter, [
    Trace(adapter, [TraceLine(adapter, [phase], { class: "agent-todo-group" })], { class: "agent-todo-list" }),
    Trace(adapter, [acceptanceRow], { class: "agent-acceptance-list" })
  ]), { class: "agent-todos", open: true });
}

function traceFixture<E>(adapter: MarkupAdapter<E>, interactive: boolean): E {
  const details = TraceCollapsible(adapter, TraceCollapsibleTrigger(adapter, [
    TraceIcon(adapter, "chevron-right"), TraceTitle(adapter, ["example.ts"]), TraceDescription(adapter, ["2:3"])
  ]), TraceCollapsibleContent(adapter, [CodeBlock(adapter, ui.CodeBlock({ code: "const value = 1;" }))]), { class: "agent-result-reference" });
  const json = TraceCollapsible(adapter, TraceCollapsibleTrigger(adapter, [
    TraceIcon(adapter, "chevron-right"), TraceTitle(adapter, ["JSON"]),
    adapter.element("button", { disabled: !interactive }, ["Copy"])
  ]), TraceCollapsibleContent(adapter, [CodeBlock(adapter, ui.CodeBlock({ code: '{"value":1}' }))]), { class: "json-disclosure", open: true });
  const process = TraceCollapsible(adapter, TraceCollapsibleTrigger(adapter, [
    TraceIcon(adapter, "terminal"), TraceTitle(adapter, ["Ran 1 command"]), TraceDescription(adapter, ["10ms"])
  ]), TraceCollapsibleContent(adapter, [Trace(adapter, [
    TraceLine(adapter, [TraceDescription(adapter, ["stdout"]), Text("Finished"), details, json],
      { class: "agent-result-detail" })
  ], { class: "agent-trace-tool-body" }, "div")]), { class: "agent-trace-tool" });
  return Trace(adapter, [TraceLine(adapter, [process], {}, "div")], { class: "turn-section-body" }, "div");
}

describe("shared view primitives", () => {
  it.each(["info", "warning", "error"] as const)("keeps %s feedback consistent in the live view and History without changing copied text", (tone) => {
    const report: UiViewResult = { kind: "view", nodes: [
      { type: "Text", text: "Summary", tone },
      { type: "Badge", status: "completed", text: "Build", tone },
      { type: "TraceLine", tone, children: [{ type: "TraceDescription", text: "Details", tone }] },
      { type: "Alert", text: "Check files", tone }
    ] };

    const markup = renderUiView(htmlUiAdapter, report)!.html;
    const dom = renderUiView(domUiAdapter(parsedDocument()), report);

    expect(comparableStructure(markup)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
    expect(markup.match(/data-ui-tone="\w+"/g)).toEqual(Array(5).fill(`data-ui-tone="${tone}"`));
    expect(markup).toContain(`class="codicon codicon-${tone}" aria-hidden="true"`);
    expect(uiViewText(report)).toBe("Summary\n\nBuild\n\nDetails\n\nCheck files");
  });

  it("preserves section hierarchy, layout defaults and text order in both media", () => {
    const report = { kind: "view", nodes: [{
      type: "Stack", children: [{
        type: "Section", title: "Report <today>", description: "Overview & scope", children: [{
          type: "Inline", children: [
            { type: "Badge", text: "Done", status: "completed", tone: "info" },
            { type: "Section", title: "Details", children: [
              { type: "Empty", text: "No failures" }, { type: "CodeBlock", code: "<source>" }
            ] }
          ]
        }]
      }]
    }] } satisfies UiViewResult;
    const markup = renderUiView(htmlUiAdapter, report)!.html;
    const dom = renderUiView(domUiAdapter(parsedDocument()), report);
    expect(comparableStructure(markup)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
    expect(markup).toContain('<div data-ui="stack" data-gap="md"><section data-ui="section"><h3>Report &lt;today&gt;</h3>');
    expect(markup).toContain('<div data-ui="inline" data-gap="sm" data-wrap="true">');
    expect(markup).toMatch(/data-status="completed"[^>]*data-ui-tone="info">Done<\/span><section data-ui="section"><h4>Details<\/h4>/);
    expect(markup).toContain('<p data-ui="empty">No failures</p>');
    expect(markup).toContain('<pre><code>&lt;source&gt;</code></pre>');
    expect(markup).toContain('title="Copy" disabled');
    expect(uiViewText(report)).toBe("Report <today>\nOverview & scope\nDone\nDetails\nNo failures\n<source>");
  });

  it("preserves the form name, field text and disabled native controls in both media", () => {
    const fixture = <E>(adapter: MarkupAdapter<E>) => Dialog(adapter, { label: "Review & submit" }, [
      Form(adapter, "Review & submit", [
        Field(adapter, "Comment", [
          Textarea(adapter, { "aria-label": "Comment", disabled: true }, "<saved>")
        ], { description: "Optional & visible" }),
        Button(adapter, { type: "submit", disabled: true }, ["Submit"])
      ], { novalidate: true })
    ]);
    const source = fixture(htmlUiAdapter).html;
    expect(comparableStructure(source)).toEqual([serializeOuter(fixture(domUiAdapter(parsedDocument())) as unknown as ParsedElement)]);
    expect(source).toContain('<dialog aria-label="Review &amp; submit"><form aria-label="Review &amp; submit" novalidate>');
    expect(source).toContain('<legend>Comment</legend><p>Optional &amp; visible</p><textarea aria-label="Comment" disabled>&lt;saved&gt;</textarea>');
    expect(source).toContain('<button type="submit" disabled>Submit</button>');
  });

  it.each([true, false])("produces equivalent parsed markup and DOM for interactive=%s", (interactive) => {
    const staticMarkup = presentation(htmlUiAdapter, interactive).html;
    const dom = presentation(domUiAdapter(parsedDocument()), interactive);
    expect(comparableStructure(staticMarkup)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
    expect(staticMarkup).toContain(`<input type="checkbox" checked${interactive ? "" : " disabled"}><hr>`);
    expect(staticMarkup).toContain('open aria-expanded="false"');
    expect(staticMarkup).not.toMatch(/<\/(?:input|hr)>| hidden|<img src=x/);
    expect(staticMarkup).toContain('<code>&lt;img');
    expect(staticMarkup).toContain('role="status" aria-label="Loading"');
  });

  it("keeps trusted links while making script destinations and images inert", () => {
    const trusted = presentation(htmlUiAdapter, true).html;
    expect(trusted).toContain('href="file:///example.md"');
    expect(trusted).not.toContain('href="javascript:');
    const inert = presentation(htmlUiAdapter, false).html;
    expect(inert).toContain('label bad alt &lt; &amp;');
    expect(inert).not.toMatch(/<a\b|<img\b|\b(?:href|src)=["']/);
  });

  it("preserves the trusted Markdown host's fenced-code copy control", () => {
    const source = "```ts\nconst n = 1;\n```";
    const options = { trustedLinks: true, copyCode: true };
    const staticMarkup = Markdown(htmlUiAdapter, ui.Markdown({ source }), options).html;
    const dom = Markdown(domUiAdapter(parsedDocument()), ui.Markdown({ source }), options);
    expect(comparableStructure(staticMarkup)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
    expect(staticMarkup).toContain('class="markdown-code-copy codicon codicon-copy"');
    expect(staticMarkup).toContain('class="language-ts"');
  });

  it.each([["Plan", planFixture], ["agent trace", traceFixture]] as const)(
    "composes %s with matching tags, classes, attributes, and nesting", (name, fixture) => {
      const live = fixture(htmlUiAdapter, true).html;
      const readonly = fixture(htmlUiAdapter, false).html;
      for (const [interactive, source] of [[true, live], [false, readonly]] as const) {
        const dom = fixture(domUiAdapter(parsedDocument()), interactive);
        expect(comparableStructure(source)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
      }
      expect(readonly.match(/ disabled(?=>)/g)).toHaveLength(1);
      expect(comparableStructure(readonly.replace(" disabled>", ">"))).toEqual(comparableStructure(live));
      expect(live).toContain('<summary');
      expect(live).toContain('aria-hidden="true"');
      if (name === "Plan") {
        expect(live).toContain('<input id="acceptance-a" type="checkbox" checked><label for="acceptance-a">');
        expect(live).toContain('verify: npm test');
      } else {
        expect(live).toContain('<div role="listitem">');
        expect(live).toContain('agent-result-reference');
      }
    }
  );
});

describe("shared turn rendering", () => {
  it.each(["agent", "code", "plan"] as const)("keeps %s header content identical across live and static renderers", mode => {
    const render = <E>(adapter: MarkupAdapter<E>) => renderTurnHeader(adapter, {
      name: "Build <&>", renamed: mode === "code", prompt: ["Review <file>"], mode: presentTurnMode(mode),
      createdAt: 1000, startedAt: undefined, planStatus: mode === "plan" ? "Running" : undefined
    }).summary;
    const html = render(htmlUiAdapter).html;
    const dom = render(domUiAdapter(parsedDocument()));

    expect(comparableStructure(html)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
    expect(html).toMatch(/turn-running.*disclosure-chevron.*output-turn-title.*output-turn-time/);
    expect(html).toContain("Build &lt;&amp;&gt;");
    expect(html.includes('class="output-turn-title-name" hidden')).toBe(mode === "agent");
    expect(html.includes("Review &lt;file&gt;")).toBe(mode !== "plan");
    expect(html.includes('class="turn-mode"')).toBe(mode !== "plan");
    expect(html.includes("code-prompt")).toBe(mode === "code");
  });

  it("keeps branch numbering, hidden steps, stream escaping and failure order in both output renderers", () => {
    const render = <E>(adapter: MarkupAdapter<E>) => renderTurnSteps(adapter, [
      { method: "one", state: "success", branch: 0, stream: { channel: "stdout", text: "first" } },
      { method: "two", state: "success", branch: 1, quiet: true },
      { method: "three", state: "success", branch: 2, stream: { channel: "stderr", text: "<img>" } },
      { method: "boundary", state: "success", quiet: true },
      { method: "four", state: "success", branch: 0 },
      { method: "last", state: "failed", assignment: "result", error: "stopped <now>" }
    ], () => [], stream => stream);
    const markup = render(htmlUiAdapter).map(row => row.html).join("");
    const dom = render(domUiAdapter(parsedDocument()));

    expect(comparableStructure(markup)).toEqual(dom.map(row => serializeOuter(row as unknown as ParsedElement)));
    expect(markup.match(/class="fan-out"/g)).toHaveLength(2);
    expect([...markup.matchAll(/data-branch="(\d+)"/g)].map(match => match[1])).toEqual(["1", "3", "1"]);
    expect(markup).toMatch(/first[^]*&lt;img&gt;[^]*four[^]*failed \| result[^]*stopped &lt;now&gt;/);
    expect(markup).not.toMatch(/two|boundary/);
  });

  it.each([
    [0, 0, "Thinking"],
    [1, 0, "Thinking · Edited 1 file"],
    [0, 1, "Thinking · Ran 1 command"],
    [2, 3, "Thinking · Edited 2 files · Ran 3 commands"]
  ] as const)("keeps the active summary readable for %i edits and %i commands", (files, commands, expected) => {
    const content = renderProcessProgress(htmlUiAdapter, "Thinking", files, commands);
    expect(htmlUiAdapter.element("span", {}, content).html.replace(/<[^>]+>/g, "")).toBe(expected);
  });

  it("renders a terminal log with more segments than a single DOM call can accept", () => {
    const text = "x\n".repeat(75_000);
    const view = { kind: "view", nodes: [ui.TerminalOutput({ label: "Log", text })] };
    const output = renderUiView(domUiAdapter(parsedDocument()), view);
    expect(serializeOuter(output as unknown as ParsedElement)).toContain(text);
  });

  it("renders identical process rows, tool glyphs and colored output in the sidebar and History", () => {
    const render = <E>(adapter: MarkupAdapter<E>) => {
      const event = { phase: "tool" as const, toolKind: "mcp" as const, title: "<Lookup>", text: "\x1b[31mred & hot\x1b[0m\x1b[38;2;10;20;30mrgb" };
      const command = renderToolCommand(adapter, event);
      return renderProcessPanel(adapter, [
        renderProcessMessage(adapter, "reasoning", [adapter.element("p", {}, ["Inspect"])]).row,
        renderToolGroup(adapter, [command.disclosure], "Tools & checks").disclosure
      ]);
    };

    const markup = render(htmlUiAdapter).html;
    const dom = render(domUiAdapter(parsedDocument()));

    expect(comparableStructure(markup)).toEqual([serializeOuter(dom as unknown as ParsedElement)]);
    expect(markup).toContain("codicon-plug");
    expect(markup).toContain('style="color:rgb(10, 20, 30)"');
    expect(markup).toContain("&lt;Lookup&gt;");
    expect(markup).toContain('<span class="ansi-red">red &amp; hot</span>');
  });

  it("escapes model text and gives only Process an elapsed-time field", () => {
    const model = presentTurn({ durationMs: 1000 });
    const mode = renderTurnMode(htmlUiAdapter, presentTurnMode("agent"));
    expect(mode.html).toContain('data-mode="agent"');
    expect(mode.html).toContain("Submitted in Agent mode");
    expect(renderTurnMode(htmlUiAdapter, presentTurnMode("ask")).html).toContain(">Ask<");
    model.process.detail = '<img src=x onerror="alert(1)">';
    const process = renderTurnSection(htmlUiAdapter, model.process).disclosure.html;
    expect(process).toContain("&lt;img");
    expect(process).not.toContain("<img");
    const output = renderTurnOutput(htmlUiAdapter, [{ html: "<p>answer</p>" }], { html: "<button></button>" }).section.html;
    expect(output).not.toContain("Worked");
    expect(output).not.toContain("<summary");
  });

  it("keeps section actions in the title bar after its metadata", () => {
    const model = presentTurn({ durationMs: 1_000 });
    const action = htmlUiAdapter.element("button", { class: "copy-button" }, []);
    const html = renderTurnSection(htmlUiAdapter, model.process, [], true, action).disclosure.html;
    const summary = html.slice(0, html.indexOf("</summary>"));
    expect(summary).toContain('class="turn-section-actions"');
    expect(summary).toContain('class="copy-button"');
    expect(summary.indexOf("Worked for")).toBeLessThan(summary.indexOf("turn-section-actions"));
    expect(html.slice(html.indexOf("</summary>"))).not.toContain("copy-button");
  });

  function resultAdapter() {
    const literal = (text: string) => htmlUiAdapter.element("span", {}, [text]);
    return {
      ...htmlUiAdapter, markdown: vi.fn(literal), json: vi.fn(literal),
      patch: vi.fn((change: { uri: string }) => literal(change.uri)), plan: vi.fn(literal)
    };
  }

  it.each(["ask", "agent", "plan", "skill", "template"] as const)("routes complete %s JSON to the JSON adapter with its exact original text", (kind) => {
    const text = ' \r\n' + JSON.stringify([{ 中文: '第一行\n"引号" C:\\path **bold** `code` <img src=x>', long: "x".repeat(4000) }]) + '\r\n ';
    const result = Object.freeze({ kind, text });
    const adapter = resultAdapter();
    renderTurnResult(adapter, result);
    expect(adapter.json).toHaveBeenCalledWith(text);
    expect(adapter.markdown).not.toHaveBeenCalled();
    expect(result.text).toBe(text);
    const html = renderTurnJson(htmlUiAdapter, text, { html: "copy" })!.html;
    expect(html).toContain('json-disclosure" open');
    expect(html).toContain('class="json-output-text"');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<strong>');
  });

  it.each(['# Heading\n\n**bold**', '{"partial":', '{invalid}', 'Here is {"x":1}', '```json\n{}\n```'])("preserves Markdown dispatch for %s", (text) => {
    const adapter = resultAdapter();
    renderTurnResult(adapter, { kind: "ask", text });
    expect(adapter.markdown).toHaveBeenCalledWith(text);
    expect(adapter.json).not.toHaveBeenCalled();
  });

  it("ignores legacy Agent patches and dispatches Plan links without granting actions to History", () => {
    const adapter = resultAdapter();
    const change = { uri: "a.ts", before: "old", after: "new" };
    renderTurnResult(adapter, { kind: "agent", text: "Answer", patch: { kind: "patch", title: "Edit", changes: [change] } });
    expect(adapter.markdown).toHaveBeenCalledWith("Answer");
    expect(adapter.patch).not.toHaveBeenCalled();
    renderTurnResult(adapter, { kind: "plan", text: "Plan", planPath: "plans/a.md" });
    expect(adapter.plan).toHaveBeenCalledWith("plans/a.md");
  });

  it("keeps a typed MCP payload visible instead of dropping its kind", () => {
    const adapter = resultAdapter();
    renderTurnResult(adapter, { kind: "mcp.custom", answer: "kept" });
    expect(adapter.json).toHaveBeenLastCalledWith(JSON.stringify({ kind: "mcp.custom", answer: "kept" }, null, 2));
  });

  it("keeps terminal results out of Output so the API decides what people see", () => {
    const adapter = resultAdapter();
    const nodes = renderTurnResult(adapter, { kind: "terminal", command: "git status", cwd: ".",
      status: "failed", exit_code: 1, stdout: "output", stderr: "error", duration_ms: 1234 });
    expect(nodes).toEqual([]);
    expect(adapter.json).not.toHaveBeenCalled();
  });

  it("keeps a plain return value out of Output and still shows a typed MCP payload", () => {
    const adapter = resultAdapter();
    expect(renderTurnResult(adapter, { ready: true, blockers: [] } as never)).toEqual([]);
    expect(adapter.json).not.toHaveBeenCalled();
  });

  it("uses the same readable structured Process content for both adapters", () => {
    const prose = vi.fn((text: string) => htmlUiAdapter.element("p", {}, [text]));
    const content = renderTurnMessage({ ...htmlUiAdapter, prose, code: prose },
      presentAgentMessage(JSON.stringify({ kind: "agent", text: "Readable answer", patch: { kind: "patch", title: "Edit", changes: [{ uri: "a", before: "b", after: "c" }] } })));
    expect(content[0]?.html).toContain("Readable answer");
    expect(content[0]?.html).not.toContain("data-diff");
    expect(content[0]?.html).not.toContain('&quot;kind&quot;');
  });

  it("renders the same inert display structure on every redraw and copies only its visible text", () => {
    const result: UiViewResult = { kind: "view", nodes: [
      { type: "Markdown", source: "**First** [link](https://example.org/hidden) [bad](javascript:alert%281%29) ![alt](https://example.org/image)" },
      { type: "Trace", ordered: true, children: [{ type: "TraceLine", children: [
        { type: "TraceTitle", text: "Second" }, { type: "TraceDescription", text: "Details" }, { type: "CodeBlock", code: "<test>" }
      ] }] }, { type: "Spinner", label: "Pending" }
    ] };
    const expected = renderTurnResult(resultAdapter(), result)[0]!.html;
    expect(expected).toContain("<strong>First</strong> link bad alt");
    expect(expected).toContain("<ol><li>");
    expect(expected).toContain("<code>&lt;test&gt;</code>");
    expect(expected).toMatch(/<button[^>]+aria-label="Copy"[^>]+disabled>/);
    expect(expected).not.toMatch(/<a\b|<img\b|data-copy|example\.org|javascript:|codicon-modifier-spin/);
    const domAdapter = domUiAdapter(parsedDocument());
    const literal = (text: string) => domAdapter.element("span", {}, [text]);
    const adapter = { ...domAdapter, markdown: literal, json: literal, plan: literal };
    for (let redraw = 0; redraw < 2; redraw++) {
      const display = renderTurnResult(adapter, result);
      expect(display).toHaveLength(1);
      expect(comparableStructure(expected)).toEqual([serializeOuter(display[0] as unknown as ParsedElement)]);
    }
    expect(resultCopyText(result)).toBe("First link bad alt\n\nSecond\nDetails\n<test>\n\nPending");
  });
});
