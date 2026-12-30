import { runInNewContext } from "node:vm";
import type * as VSCode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  receive: undefined as ((message: unknown) => void) | undefined,
  execute: vi.fn(),
  writeText: vi.fn(),
  update: vi.fn(),
  post: vi.fn(),
  openReference: vi.fn(async () => {}),
  html: ""
}));
vi.mock("vscode", () => ({
  ViewColumn: { Active: -1 },
  ConfigurationTarget: { Global: 1 },
  workspace: { getConfiguration: () => ({ get: () => undefined, update: state.update }) },
  Uri: { joinPath: (_: unknown, ...parts: string[]) => ({ toString: () => parts.join("/") }) },
  commands: { executeCommand: state.execute },
  env: { clipboard: { writeText: state.writeText } },
  window: {
    createWebviewPanel: () => ({
      onDidDispose: vi.fn(), dispose: vi.fn(),
      webview: {
        cspSource: "test:",
        asWebviewUri: (uri: unknown) => uri,
        set html(value: string) { state.html = value; },
        onDidReceiveMessage: (listener: typeof state.receive) => { state.receive = listener; },
        postMessage: state.post
      }
    })
  }
}));
vi.mock("../src/platform/vscode/theme.js", () => ({ loadEditorTokenTheme: () => undefined }));
vi.mock("../src/platform/vscode/contextHost.js", () => ({ openDextFileReference: vi.fn() }));

import { DextHistoryPanel } from "../src/features/conversations/host/historyEditorProvider.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { MemoryHistoryBackend } from "./historyBackend.js";
import { DextConversationPreferences } from "../src/features/conversations/host/conversationPreferences.js";
import type { DextStorage } from "../src/platform/vscode/dextStorage.js";
import { showMultiFileDiff } from "../src/platform/vscode/multiFileDiff.js";

class MemoryState {
  private values = new Map<string, unknown>();
  get<T>(key: string, fallback: T): T { return (this.values.get(key) as T | undefined) ?? fallback; }
  async update(key: string, value: unknown) { this.values.set(key, value); }
}

let panel: DextHistoryPanel;
let history: DextHistoryStore;
beforeEach(async () => {
  vi.clearAllMocks();
  const memory = new MemoryState() as unknown as VSCode.Memento;
  history = new DextHistoryStore(new MemoryHistoryBackend());
  await history.addSuccess("question", [], { kind: "workflow", executions: [] }, "session-1", "ask", "turn-1");
  panel = new DextHistoryPanel({} as VSCode.Uri, history, new DextConversationPreferences(memory), {} as DextStorage, undefined, state.openReference);
  await panel.showInActiveEditor();
});

it("shows only Loading until History can mount the search and sessions together", () => {
  const template = /<template id="history-initial">([\s\S]*?)<\/template>/.exec(state.html)!;
  expect(template[1]).toContain("data-history-search");
  expect(template[1]).toContain('data-history-session-id="session-1"');
  const initial = state.html.slice(0, template.index);
  expect(initial).toContain('data-ui="loading" role="status"');
  expect(initial).not.toContain("data-history-search");

  const replaceWith = vi.fn();
  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(state.html)![1]!;
  runInNewContext(script, {
    acquireVsCodeApi: () => ({}), window: { addEventListener: vi.fn() },
    document: {
      addEventListener: vi.fn(),
      querySelector: (selector: string) => selector === "#history-initial" ? { content: template[1] }
        : selector === 'body > [data-ui="loading"]' ? { replaceWith } : null
    }
  });
  expect(replaceWith).toHaveBeenCalledExactlyOnceWith(template[1]);
});

describe("History turn action routing", () => {
  it("loads fork previews from history and forwards the selected ids at the saved boundary", async () => {
    const request = { type: "compactFork", sessionId: "session-1", turnId: "turn-1" };
    state.receive!({ ...request, forkMode: "choose" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith(expect.objectContaining({
      type: "forkChoices", turnId: "turn-1", turns: [expect.objectContaining({ id: "turn-1", input: "question" })]
    })));
    const selected = { ...request, forkMode: "selective", selectedIds: ["turn-1"] };
    state.receive!(selected);
    expect(state.execute).toHaveBeenCalledWith("dext.history.forkFromTurn", selected);
  });

  it("pages a long session and includes a searched turn beyond the next page", async () => {
    const turns = Array.from({ length: 160 }, (_, i) => ({ id: String(i), input: "prompt " + i, createdAt: i, process: [], output: "answer" }));
    const read = vi.spyOn(history, "session").mockResolvedValue({ id: "long", createdAt: 0, updatedAt: 159, turns });
    state.receive!({ type: "loadHistorySession", sessionId: "long" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('data-history-offset="48"') })));
    expect(state.post).not.toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('data-turn-id="48"') }));
    state.receive!({ type: "loadHistoryPage", sessionId: "long", offset: 48, turnId: "123" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith(expect.objectContaining({ type: "historySessionPage", offset: 48, html: expect.stringContaining('data-turn-id="123"') })));
    expect(state.post).toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('data-history-offset="124"') }));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["C:/outside/design%20notes.md:14", "C:/outside/design notes.md:14"],
    ["./docs/workflow.md", "docs/workflow.md"]
  ])("opens the saved output link %s with its originating turn", (href, reference) => {
    const listeners = new Map<string, (event: unknown) => void>();
    const turn = { dataset: { sessionId: "session-1", turnId: "turn-1" } };
    class OutputLink {
      closest(selector: string) {
        if (selector === ".history-record-body a[href]") return this;
        return selector === ".history-record[data-session-id][data-turn-id]" ? turn : null;
      }
      getAttribute() { return href; }
    }
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(state.html)![1]!;
    runInNewContext(script, {
      acquireVsCodeApi: () => ({ postMessage: state.receive }), Element: OutputLink,
      document: {
        querySelector: () => null,
        addEventListener: (type: string, callback: (event: unknown) => void) => listeners.set(type, callback)
      },
      window: { addEventListener: vi.fn() }
    });

    const event = { target: new OutputLink(), preventDefault: vi.fn(), stopPropagation: vi.fn() };
    listeners.get("click")!(event);

    expect(state.openReference).toHaveBeenCalledExactlyOnceWith(reference, "session-1", "turn-1");
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("reveals the selected file in a stable diff tab and keeps selection on older hosts", async () => {
    const source = { path: "/saved turn" } as VSCode.Uri;
    const first = { path: "tracked.txt", before: {} as VSCode.Uri, after: {} as VSCode.Uri };
    const selected = { path: "second.txt", before: {} as VSCode.Uri, after: {} as VSCode.Uri };
    const files = [first, selected];
    await showMultiFileDiff("Turn", source, files, selected.path);
    expect(state.execute).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", {
      title: "Turn", multiDiffSourceUri: source,
      resources: files.map((file) => ({ originalUri: file.before, modifiedUri: file.after })),
      reveal: { modifiedUri: selected.after }
    });
    state.execute.mockImplementation(async (command: string) => {
      if (command === "_workbench.openMultiDiffEditor") throw new Error("Unavailable");
    });
    try {
      await showMultiFileDiff("Turn", source, files, selected.path);
      expect(state.execute).toHaveBeenLastCalledWith("vscode.diff", selected.before, selected.after, selected.path);
      await showMultiFileDiff("Turn", source, files);
      expect(state.execute).toHaveBeenLastCalledWith("vscode.changes", "Turn",
        files.map((file) => [file.after, file.before, file.after]));
    } finally {
      state.execute.mockReset();
    }
  });
  it.each(["openTurnDiff", "forkFromTurn", "copyTurnInput", "copyTurn", "openSpill", "deleteTurn"])("routes %s with the clicked turn and session", (action) => {
    state.receive?.({ type: "historyCommand", command: `dext.history.${action}`, sessionId: "session-1", turnId: "turn-1" });
    expect(state.execute).toHaveBeenCalledExactlyOnceWith(`dext.history.${action}`, { sessionId: "session-1", turnId: "turn-1" });
  });

  it.each(["changes", "export", "summarize"])("routes %s only from a session", action => {
    const command = "dext.history." + action;
    const message = { type: "historyCommand", command, sessionId: "original" };
    state.receive?.({ ...message, turnId: "other" });
    state.receive?.(message);
    expect(state.execute).toHaveBeenCalledExactlyOnceWith(command, { sessionId: "original" });
  });

  it("rejects a missing turn target and prevents a child action from invoking a parent command", () => {
    state.receive?.({ type: "historyCommand", command: "dext.history.forkFromTurn", sessionId: "session-1" });
    state.receive?.({ type: "historyCommand", command: "dext.history.renameConversation", sessionId: "session-1", turnId: "turn-1" });
    state.receive?.({ type: "historyCommand", command: "unknown.command", sessionId: "session-1" });
    state.receive?.({ type: "historyCommand", command: "dext.history.editTurnInput", sessionId: "session-1", turnId: "turn-1" });
    state.receive?.({ type: "historyCommand", command: "dext.history.retryTurn", sessionId: "session-1", turnId: "turn-1" });
    expect(state.execute).not.toHaveBeenCalled();
    state.receive?.({ type: "historyCommand", command: "dext.history.renameConversation", sessionId: "session-1", turnId: "" });
    expect(state.execute).toHaveBeenCalledExactlyOnceWith("dext.history.renameConversation", { sessionId: "session-1" });
  });

  it("shows and copies the original Thinking in History after two Clean Forks", async () => {
    await history.addSuccess("next", [{ phase: "message", text: "Original progress" }],
      { kind: "workflow", executions: [] }, "session-1", "ask", "turn-2");
    let session = (await history.session("session-1"))!;
    for (let i = 0; i < 2; i++) {
      session = await history.fork(session.turns, undefined, undefined, {
        mode: "clean", recall: true, sessionId: session.id, turnId: session.turns.at(-1)!.id
      });
    }
    const target = { sessionId: session.id, turnId: session.turns.at(-1)!.id };
    const reads = vi.spyOn(history, "session");
    state.receive?.({ type: "loadHistoryTurn", ...target });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historyTurnBody", ...target, html: expect.stringContaining("data-history-process-lazy")
    }));
    state.receive?.({ type: "loadHistoryProcess", ...target });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historyProcessBody", ...target, html: expect.stringContaining("Original progress")
    }));
    state.receive?.({ type: "copyHistoryProcess", ...target });
    await vi.waitFor(() => expect(state.writeText).toHaveBeenCalledWith("Original progress"));
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("copies a folded trace and renders its rows only on a separate process request", async () => {
    await history.addSuccess("question", [
      { phase: "message", id: "m", text: "Working" },
      { phase: "message", id: "m", text: " on it" },
      { phase: "tool", text: "echo hello", solo: true }
    ], { kind: "workflow", executions: [] }, "session-1", "ask", "turn-2");
    const reads = vi.spyOn(history, "session");
    const target = { sessionId: "session-1", turnId: "turn-2" };
    state.receive?.({ type: "loadHistoryTurn", ...target });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historyTurnBody", ...target, html: expect.stringContaining("data-history-process-lazy")
    }));
    expect(state.post).not.toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining("Working") }));

    state.receive?.({ type: "copyHistoryProcess", ...target });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({ type: "historyProcessCopied", ...target }));
    expect(state.writeText).toHaveBeenCalledExactlyOnceWith("Working on it\n\necho hello");

    state.receive?.({ type: "setProcessFilter", textOnly: true });
    state.receive?.({ type: "setProcessFilter", textOnly: "false" });
    state.receive?.({ type: "copyHistoryProcess", ...target });
    await vi.waitFor(() => expect(state.writeText).toHaveBeenLastCalledWith("Working on it"));

    state.receive?.({ type: "loadHistoryProcess", ...target });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historyProcessBody", ...target, html: expect.stringContaining("Working on it")
    }));
    expect(state.post).toHaveBeenLastCalledWith(expect.objectContaining({ html: expect.stringContaining('class="agent-trace-command"') }));
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("includes turn actions without rename when the session is expanded lazily", async () => {
    const reads = vi.spyOn(history, "session");
    state.receive?.({ type: "loadHistorySession", sessionId: "session-1" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('data-history-command="dext.history.copyTurn"') })));
    expect(state.post).not.toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('dext.history.renameTurn') }));
    expect(state.post).toHaveBeenLastCalledWith(expect.objectContaining({ html: expect.stringContaining('data-history-turn-lazy="true"') }));
    expect(state.post).not.toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringContaining('data-turn-section="output"') }));
    state.receive?.({ type: "loadHistoryTurn", sessionId: "session-1", turnId: "turn-1" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historyTurnBody", sessionId: "session-1", turnId: "turn-1", html: expect.stringContaining('data-turn-section="output"')
    }));
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("retries a failed session read when a turn is requested again", async () => {
    const read = vi.spyOn(history, "session").mockRejectedValueOnce(new Error("read failed"));
    const request = { type: "loadHistoryTurn", sessionId: "session-1", turnId: "turn-1" };
    state.receive?.(request);
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({ ...request, type: "historyTurnBody", html: undefined }));
    state.receive?.(request);
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({ ...request, type: "historyTurnBody", html: expect.stringContaining("turn-output") }));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("discards a body reply belonging to the page before a refresh", async () => {
    const session = await history.session("session-1");
    vi.spyOn(history, "session").mockResolvedValue(session);
    state.receive?.({ type: "loadHistorySession", sessionId: "session-1" });
    panel.refresh();
    state.receive?.({ type: "loadHistoryTurn", sessionId: "session-1", turnId: "turn-1" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith(expect.objectContaining({ type: "historyTurnBody" })));
    expect(state.post).not.toHaveBeenCalledWith(expect.objectContaining({ type: "historySessionBody" }));
  });

  it("forwards a toolbar click without toggling the row", () => {
    const clickListeners = new Map<string, (event: unknown) => void>();
    const windowListeners = new Map<string, (event: unknown) => void>();
    const postMessage = vi.fn();
    class Element {
      dataset = { historyCommand: "dext.history.copyTurn", sessionId: "session-1", turnId: "turn-1" };
      closest(selector: string) { return selector === "[data-history-command]" ? this : null; }
    }
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(state.html)![1]!;
    class Details {}
    const moved = { label: "actions" };
    const bodyTarget = { append: vi.fn() };
    const summaryTarget = { append: vi.fn() };
    const record = Object.assign(new Details(), {
      classList: { contains: (name: string) => name === "history-record" },
      open: true,
      querySelector: (selector: string) => selector.includes("history-turn-actions") ? moved
        : selector.includes("history-record-body") ? bodyTarget : summaryTarget
    });
    runInNewContext(script, {
      acquireVsCodeApi: () => ({ postMessage }), Element, HTMLDetailsElement: Details,
      document: {
        addEventListener: (type: string, callback: (event: unknown) => void) => clickListeners.set(type, callback),
        querySelector: () => null,
        querySelectorAll: () => []
      },
      window: { addEventListener: (type: string, callback: (event: unknown) => void) => windowListeners.set(type, callback) }
    });
    const event = { target: new Element(), preventDefault: vi.fn(), stopPropagation: vi.fn() };
    clickListeners.get("click")!(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({ type: "historyCommand", command: "dext.history.copyTurn", sessionId: "session-1", turnId: "turn-1", path: "" });
    // An opened turn moves its toolbar out of the prompt and onto the body.
    clickListeners.get("toggle")!({ target: record });
    expect(bodyTarget.append).toHaveBeenCalledWith(moved);
    record.open = false;
    clickListeners.get("toggle")!({ target: record });
    expect(summaryTarget.append).toHaveBeenCalledWith(moved);
  });

  it("matches reply text the page never renders, counting the matching turns", async () => {
    const response = {
      kind: "workflow" as const,
      executions: [{
        invocation: { kind: "invocation" as const, method: "agent", source: "chat" as const, arguments: [] as never[] },
        method: { id: "agent", title: "Agent", kind: "command" as const, source: "builtin" as const },
        result: { kind: "agent" as const, text: "The retry budget lives in retryPolicy.ts." }, durationMs: 1
      }]
    };
    await history.addSuccess("unrelated prompt", [], response, "session-2", "agent", "turn-2");
    panel.refresh();
    state.receive?.({ type: "searchHistory", query: "retryPolicy" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historySearchResults", query: "retryPolicy", matches: { "session-2": [{ turnId: "turn-2", number: 1, snippet: expect.stringContaining("retryPolicy") }] }
    }));
    // A one-character query stays local, so the host reports no server-side hits.
    state.post.mockClear();
    state.receive?.({ type: "searchHistory", query: " r " });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({ type: "historySearchResults", query: " r ", matches: {} }));
  });

  it("reuses unchanged search text across refreshes and reads only the changed conversation", async () => {
    const empty = { kind: "workflow" as const, executions: [] };
    await history.addSuccess("before refresh", [], empty, "session-2", "ask", "turn-2");
    const read = vi.spyOn(history, "session");
    state.receive?.({ type: "searchHistory", query: "before refresh" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historySearchResults", query: "before refresh", matches: { "session-2": [{ turnId: "turn-2", number: 1, snippet: expect.stringContaining("before refresh") }] }
    }));
    expect(read).toHaveBeenCalledTimes(2);

    read.mockClear();
    await history.addSuccess("after refresh", [], empty, "session-2", "ask", "turn-3");
    panel.refresh();
    state.receive?.({ type: "searchHistory", query: "after refresh" });
    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith({
      type: "historySearchResults", query: "after refresh", matches: { "session-2": [{ turnId: "turn-3", number: 2, snippet: expect.stringContaining("after refresh") }] }
    }));
    expect(read).toHaveBeenCalledExactlyOnceWith("session-2");
  });

  it("keeps only the latest query and caps reads while a superseded batch drains", async () => {
    for (let index = 2; index <= 9; index++) {
      await history.addSuccess("latest text", [], { kind: "workflow", executions: [] }, `session-${index}`, "ask");
    }
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const session = history.session.bind(history);
    const read = vi.spyOn(history, "session").mockImplementation(async (id) => {
      await gate;
      return session(id);
    });

    state.receive?.({ type: "searchHistory", query: "old term" });
    expect(read).toHaveBeenCalledTimes(1);
    state.receive?.({ type: "cancelHistorySearch" });
    state.receive?.({ type: "searchHistory", query: "intermediate term" });
    state.receive?.({ type: "searchHistory", query: "latest text" });
    expect(read).toHaveBeenCalledTimes(1);
    release();

    await vi.waitFor(() => expect(state.post).toHaveBeenCalledWith(expect.objectContaining({
      type: "historySearchResults", query: "latest text"
    })));
    expect(state.post).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1 + 9);
  });

  it("lists only conversations that recorded a turn", async () => {
    const initial = state.html;
    await history.updateResourceContext("empty-shell", { type: "rule", scope: "global" });
    await history.addSuccess("second", [], { kind: "workflow", executions: [] }, "session-2", "ask", "turn-2");
    panel.refresh();
    expect(state.html).toBe(initial);
    expect(state.post).toHaveBeenCalledExactlyOnceWith({
      type: "historyIndex", colors: expect.any(String),
      html: expect.stringContaining('data-history-session-id="session-2"')
    });
    expect(state.post).not.toHaveBeenCalledWith(expect.objectContaining({ html: expect.stringMatching(/empty-shell|<script|<html/) }));
  });

  it("unions host reply matches with local name and prompt hits", () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const windowListeners = new Map<string, (event: unknown) => void>();
    const posted: unknown[] = [];
    const record = { dataset: { turnId: "b" }, open: false, querySelector: () => null, scrollIntoView: vi.fn() };
    let selectHit: (turnId: string) => void;
    const row = (text: string, id: string) => {
      const hits = { hidden: true, textContent: "" };
      return {
        hidden: false,
        hits,
        open: false, dataset: { historyLoaded: "true" },
        querySelectorAll: () => [record],
        after: vi.fn(),
        getAttribute: (name: string) => name === "data-history-search-text" ? text
          : name === "data-history-search-id" ? id : null,
        querySelector: (selector: string) => selector === "[data-history-search-hits]" ? hits : null
      };
    };
    const rows = [row("auth refactor explain a.ts", "session-1"), row("release notes", "session-2")];
    const input = { value: "", matches: (selector: string) => selector === "[data-history-search]" };
    const empty = { hidden: true };
    let debounced: (() => void) | undefined;
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(state.html)![1]!;
    runInNewContext(script, {
      NodeFilter: { SHOW_TEXT: 4 },
      acquireVsCodeApi: () => ({ postMessage: (message: unknown) => posted.push(message) }),
      document: {
        addEventListener: (type: string, callback: (event: unknown) => void) => listeners.set(type, callback),
        querySelector: (selector: string) => selector === "[data-history-search]" ? input
          : selector === "[data-history-search-empty]" ? empty : null,
        createTreeWalker: () => ({ nextNode: () => false }),
        querySelectorAll: (selector: string) => selector === "[data-history-search-text]" ? rows : []
      },
      window: {
        dextHistoryMatches: (_hits: unknown, _query: string, select: (turnId: string) => void) => {
          selectHit = select;
          return {};
        },
        addEventListener: (type: string, callback: (event: unknown) => void) => windowListeners.set(type, callback),
        setTimeout: (callback: () => void) => { debounced = callback; return 1; },
        clearTimeout: () => undefined
      }
    });
    input.value = "AUTH";
    listeners.get("input")!({ target: input });
    expect(rows.map((item) => item.hidden)).toEqual([false, true]);
    expect(empty.hidden).toBe(true);
    // The reply text is not in the page, so the host is asked for it after a pause.
    debounced!();
    expect(posted).toContainEqual({ type: "searchHistory", query: "AUTH" });
    // A result for a query the reader has already moved past changes nothing.
    windowListeners.get("message")!({ data: { type: "historySearchResults", query: "AUT", matches: { "session-2": Array(3).fill({ snippet: "auth", turnId: "b", number: 1 }) } } });
    expect(rows.map((item) => item.hidden)).toEqual([false, true]);
    windowListeners.get("message")!({ data: { type: "historySearchResults", query: "AUTH", matches: { "session-2": Array(3).fill({ snippet: "auth", turnId: "b", number: 1 }) } } });
    expect(rows.map((item) => item.hidden)).toEqual([false, false]);
    expect(rows[1]!.hits.hidden).toBe(false);
    expect(rows[1]!.hits.textContent).toBe("3 turns");
    selectHit!("b");
    expect(rows[1]!.open).toBe(true);
    expect(record.open).toBe(true);
    expect(record.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    rows[1]!.open = false;
    input.value = "missing";
    listeners.get("input")!({ target: input });
    expect(rows.map((item) => item.hidden)).toEqual([true, true]);
    expect(empty.hidden).toBe(false);
    listeners.get("keydown")!({ key: "Escape", target: input });
    expect(input.value).toBe("");
    expect(rows.map((item) => item.hidden)).toEqual([false, false]);
    expect(rows[1]!.hits.hidden).toBe(true);
    expect(empty.hidden).toBe(true);
  });
});
