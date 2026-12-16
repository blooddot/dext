import type * as VSCode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  editor: undefined as VSCode.TextEditor | undefined,
  document: undefined as VSCode.TextDocument | undefined,
  workspace: true,
  clipboard: "",
  terminalSelection: "",
  commands: [] as string[],
  warnings: [] as string[],
  selection: { isEmpty: false, start: { line: 1, character: 0 }, end: { line: 4, character: 0 } },
  selections: [] as Array<{ isEmpty: boolean }>
}));

vi.mock("vscode", () => ({
  window: {
    activeTerminal: {},
    get activeTextEditor() { return state.editor; },
    showWarningMessage: (message: string) => { state.warnings.push(message); }
  },
  Uri: { parse: (uri: string) => ({ scheme: uri.split(":")[0], toString: () => uri }) },
  Range: class {
    readonly start: { line: number; character: number };
    readonly end: { line: number; character: number };
    constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
      this.start = { line: startLine, character: startCharacter };
      this.end = { line: endLine, character: endCharacter };
    }
  },
  commands: { executeCommand: async (command: string) => {
    state.commands.push(command);
    if (command === "workbench.action.terminal.copySelection" && state.terminalSelection) {
      state.clipboard = state.terminalSelection;
    }
  } },
  workspace: {
    getWorkspaceFolder: () => state.workspace ? {} : undefined,
    asRelativePath: (uri: VSCode.Uri) => uri.toString().replace("file:///repo/", ""),
    openTextDocument: async () => state.document,
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback })
  },
  env: { clipboard: {
    readText: async () => state.clipboard,
    writeText: async (text: string) => { state.clipboard = text; }
  } }
}));

import { AttachmentStore, MAX_ATTACHMENT_BYTES } from "../src/shared/lib/attachmentStore.js";
import { rememberSelection } from "../src/platform/vscode/attachments.js";
import { DextSidebarProvider } from "../src/app/sidebarProvider.js";

const selectedText = "# 项目说明\n\n保留文本内容。\n";
const payload = "README.md#L2,1-L5,1";
const reference = { expression: `@${payload}`, payload };
const externalPayload = "file:///repo/README.md#L2,1-L5,1";
const externalReference = { expression: `@${externalPayload}`, payload: externalPayload };
let sidebar: DextSidebarProvider;
let post: ReturnType<typeof vi.fn>;
let attachments: AttachmentStore;

beforeEach(() => {
  state.workspace = true;
  state.clipboard = selectedText;
  state.terminalSelection = "";
  state.commands = [];
  state.warnings = [];
  state.selections = [state.selection];
  state.document = {
    uri: { toString: () => "file:///repo/README.md" },
    languageId: "markdown", version: 1, getText: () => selectedText
  } as unknown as VSCode.TextDocument;
  state.editor = {
    document: state.document,
    get selection() { return state.selection; },
    get selections() { return state.selections; }
  } as unknown as VSCode.TextEditor;
  sidebar = Object.create(DextSidebarProvider.prototype) as DextSidebarProvider;
  post = vi.fn().mockResolvedValue(undefined);
  attachments = new AttachmentStore();
  Object.assign(sidebar, {
    attachments,
    post,
    postWhenReady: vi.fn(),
    application: { storage: { attachmentByteLimit: () => MAX_ATTACHMENT_BYTES } }
  });
});

it("inserts consecutive reviews verbatim without creating attachment files", () => {
  const store = vi.fn();
  const insert = vi.fn();
  Object.assign(sidebar, { storeTextAttachment: store, postWhenReady: insert });
  sidebar.insertReview("First");
  sidebar.insertReview("Second");
  expect(store).not.toHaveBeenCalled();
  expect(insert.mock.calls).toEqual([[{ type: "insertReview", text: "First" }], [{ type: "insertReview", text: "Second" }]]);
});

it("returns a failed media paste to the requesting editor", async () => {
  const receiver = sidebar as unknown as { receive(message: unknown): Promise<void> };
  await receiver.receive({ type: "pasteImage", requestId: 17, mimeType: "image/unsupported", data: "YQ==" });

  expect(post).toHaveBeenCalledWith({
    type: "attachmentFailed", requestId: 17, message: expect.stringContaining("Unsupported attachment format")
  });
});

async function paste(purpose: "code" | "text" = "code") {
  await (sidebar as unknown as { receive(message: unknown): Promise<void> }).receive({
    type: "clipboardRead", requestId: 1, purpose
  });
}

describe("workspace text selection clipboard references", () => {
  it.each(["markdown", "plaintext", "log", "csv", "tsv", "git-commit", "custom-text", "typescript"])(
    "keeps exact clipboard text and pastes a staged %s reference after editor focus is lost", async (languageId) => {
      Object.assign(state.document!, { languageId });
      await expect(sidebar.copySelectionWithContext()).resolves.toBe(selectedText);
      expect(state.clipboard).toBe(selectedText);
      state.editor = undefined;
      await paste();
      expect(post).toHaveBeenCalledExactlyOnceWith({
        type: "clipboardReadResult", requestId: 1, success: true,
        text: reference.expression, contextAttached: false, codeReference: reference
      });
    }
  );

  it("recovers the reference for a native copy after the editor lost focus", async () => {
    // Selecting and copying without Dext's binding stages nothing, and the
    // Dext input owns focus by the time the user pastes.
    rememberSelection(state.editor);
    state.editor = undefined;
    await paste();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "clipboardReadResult", requestId: 1, success: true,
      text: reference.expression, contextAttached: false, codeReference: reference
    });
  });

  it("keeps a different clipboard text as plain text", async () => {
    rememberSelection(state.editor);
    state.editor = undefined;
    state.clipboard = "unrelated text";
    await paste();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "clipboardReadResult", requestId: 1, success: true, text: "unrelated text", contextAttached: false
    });
  });

  it("recovers a Markdown range from a matching selection copied with native copy", async () => {
    await paste();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "clipboardReadResult", requestId: 1, success: true,
      text: reference.expression, contextAttached: false, codeReference: reference
    });
  });

  it("pastes raw Markdown text when plain-text paste is requested", async () => {
    await sidebar.copySelectionWithContext();
    await paste("text");
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "clipboardReadResult", requestId: 1, success: true, text: selectedText, contextAttached: false
    });
  });

  it("pastes an external file URI reference for a matching selection outside the workspace", async () => {
    attachments.stageClipboard(selectedText, reference);
    state.workspace = false;
    await paste();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "clipboardReadResult", requestId: 1, success: true,
      text: externalReference.expression, contextAttached: false, codeReference: externalReference
    });
  });

  it("stages an external file URI reference when copying an external text selection", async () => {
    attachments.stageClipboard(selectedText, reference);
    state.workspace = false;
    await sidebar.copySelectionWithContext();
    expect(state.clipboard).toBe(selectedText);
    expect(attachments.clipboardReference(selectedText)).toEqual(externalReference);
  });

  it("leaves a multi-cursor copy entirely to VS Code", async () => {
    state.selections = [state.selection, { isEmpty: false }];
    await expect(sidebar.copySelectionWithContext()).resolves.toBe(selectedText);
    expect(state.commands).toEqual(["editor.action.clipboardCopyAction"]);
    // The primary selection alone is not what a multi-cursor copy means, so
    // nothing is staged for the next paste.
    expect(attachments.clipboardReference(selectedText)).toBeUndefined();
  });
});

describe("terminal selections", () => {
  const relativePath = ".dext-global/attachments/terminal-0123456789abcdef01234567.log";
  const save = vi.fn();
  const insert = vi.fn();

  beforeEach(() => {
    save.mockReset().mockResolvedValue({ relativePath });
    insert.mockClear();
    Object.assign(sidebar, { storeTextAttachment: save, postWhenReady: insert });
  });

  it("inserts the selected output directly as a log and restores the previous clipboard text", async () => {
    state.terminalSelection = "one\r\n  two";
    await sidebar.addTerminalSelectionToChat();
    expect(save).toHaveBeenCalledExactlyOnceWith("terminal", state.terminalSelection);
    expect(insert).toHaveBeenCalledExactlyOnceWith({ type: "insertFileReferences", expressions: ["@" + relativePath] });
    expect(state.clipboard).toBe(selectedText);
  });

  it("rejects a vanished selection without attaching old clipboard text", async () => {
    await expect(sidebar.addTerminalSelectionToChat()).rejects.toThrow("Select terminal output first");
    expect(save).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(state.clipboard).toBe(selectedText);
  });

  it("keeps the copy shortcut available for a later paste without inserting twice", async () => {
    state.terminalSelection = "some output";
    await sidebar.copyTerminalSelectionWithContext();
    expect(state.clipboard).toBe(state.terminalSelection);
    expect(attachments.clipboardReference(state.clipboard)?.payload).toBe(relativePath);
    expect(insert).not.toHaveBeenCalled();
  });
});

describe("selections a chip cannot name by path", () => {
  const gitUri = "git:/repo/README.md?%7B%22path%22%3A%22README.md%22%7D";

  beforeEach(() => {
    state.workspace = false;
    state.document = {
      uri: { scheme: "git", toString: () => gitUri },
      languageId: "markdown", version: 1, getText: () => selectedText
    } as unknown as VSCode.TextDocument;
    state.editor = {
      document: state.document,
      get selection() { return state.selection; },
      get selections() { return state.selections; }
    } as unknown as VSCode.TextEditor;
  });

  it("Add to Dext warns instead of copying the text into an attachment", async () => {
    await sidebar.addSelectionToChat({
      uri: gitUri, version: 1,
      range: { start: { line: 1, character: 0 }, end: { line: 4, character: 0 } }
    });
    expect((sidebar as unknown as { postWhenReady: ReturnType<typeof vi.fn> }).postWhenReady).not.toHaveBeenCalled();
    expect(state.warnings).toHaveLength(1);
  });

  it("a paste of that selection stays ordinary text", async () => {
    await paste();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: "clipboardReadResult", requestId: 1, success: true, text: selectedText, contextAttached: false
    });
  });
});
