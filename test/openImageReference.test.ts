import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DextStorage } from "../src/platform/vscode/dextStorage.js";

const mock = vi.hoisted(() => {
  class Uri {
    readonly scheme = "file";
    constructor(readonly fsPath: string, readonly authority = "") {}
    get path() { return this.fsPath; }
    static file(path: string) { return new Uri(path); }
    static parse(value: string) {
      if (!value.startsWith("file:")) throw new Error("Not a URI");
      const url = new URL(value);
      return new Uri(decodeURIComponent(url.pathname), url.hostname);
    }
    static joinPath(base: Uri, ...parts: string[]) { return new Uri([base.fsPath, ...parts].join("/")); }
  }
  class Range {
    readonly start;
    readonly end;
    constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
      this.start = { line: startLine, character: startCharacter };
      this.end = { line: endLine, character: endCharacter };
    }
    isEqual(other: Range) {
      return this.start.line === other.start.line && this.start.character === other.start.character
        && this.end.line === other.end.line && this.end.character === other.end.character;
    }
  }
  return { Uri, commands: { executeCommand: vi.fn() },
    workspace: { openTextDocument: vi.fn(), getWorkspaceFolder: vi.fn(), workspaceFolders: [{ uri: new Uri("C:/repo") }] },
    window: { showTextDocument: vi.fn(), tabGroups: { all: [] as Array<{ tabs: Array<{ input: unknown }> }> } },
    TabInputText: class { constructor(readonly uri: Uri) {} },
    Range, Selection: class { constructor(readonly anchor: Range["start"], readonly active: Range["end"]) {} },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    ViewColumn: { Active: 1 }
  };
});
vi.mock("vscode", () => mock);
import { openDextFileReference, openWorkspaceDocument, VsCodeContextHost } from "../src/platform/vscode/contextHost.js";
import { outputLinkReference } from "../src/features/workspace/domain/outputLink.js";

const worktreeRoot = resolve("test-worktree");
const gitDir = resolve(worktreeRoot, ".git");
const worktree = { identity: { root: worktreeRoot, commonDir: gitDir, gitDir } };
const storage = {
  uriForReference: () => undefined,
  directory: (kind: string, location: string) => mock.Uri.file(resolve("test-storage", location, kind))
} as unknown as DextStorage;

beforeEach(() => {
  vi.clearAllMocks();
  mock.commands.executeCommand.mockResolvedValue(undefined);
  mock.workspace.getWorkspaceFolder.mockReturnValue({});
});

describe("ref.file workspace containment", () => {
  const host = new VsCodeContextHost();

  it("refuses an absolute path outside the workspace", async () => {
    mock.workspace.getWorkspaceFolder.mockReturnValue(undefined);
    await expect(host.file("C:/outside/.env")).resolves.toBeUndefined();
    expect(mock.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it("still reads an absolute path inside the workspace", async () => {
    const document = { uri: { toString: () => "file:///C:/repo/file.ts" }, getText: () => "hello", version: 1 };
    mock.workspace.openTextDocument.mockResolvedValue(document);
    await expect(host.file("C:/repo/file.ts")).resolves.toMatchObject({ content: "hello", version: 1 });
  });
});

describe("opening image links from output", () => {
  it.each([
    "/C:/repo/.tmp-tb/todo-style-dark.png", "C:/repo/preview.PNG", "/home/user/project/preview.webp",
    "file:///C:/repo/image%20preview.png", "file:///c%3A/repo/preview.png", ".tmp-tb/todo-style-dark.png"
  ])("opens %s with the image editor instead of loading it as text", async (path) => {
    const storage = { uriForReference: () => undefined } as unknown as DextStorage;
    await openDextFileReference(outputLinkReference(path)!, storage);
    expect(mock.commands.executeCommand).toHaveBeenCalledOnce();
    expect(mock.commands.executeCommand.mock.lastCall?.slice(0, 2)).toEqual([
      "vscode.open", expect.objectContaining({ fsPath: expect.stringMatching(/\.(png|webp)$/i) })
    ]);
    expect(mock.workspace.openTextDocument).not.toHaveBeenCalled();
    expect(mock.window.showTextDocument).not.toHaveBeenCalled();
  });

  it("continues opening text files in the text editor", async () => {
    const doc = { getText: () => "hello" };
    mock.workspace.openTextDocument.mockResolvedValue(doc);
    await openDextFileReference("file.ts", { uriForReference: () => undefined } as unknown as DextStorage);
    expect(mock.workspace.openTextDocument).toHaveBeenCalledOnce();
    expect(mock.window.showTextDocument).toHaveBeenCalledWith(doc, { preview: false, viewColumn: 1 });
    expect(mock.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("preserves workspace validation for callers that require it", async () => {
    mock.workspace.getWorkspaceFolder.mockReturnValue(undefined);
    await expect(openWorkspaceDocument(mock.Uri.file("C:/outside/picture.png") as never)).rejects.toThrow("inside the current workspace");
    expect(mock.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("surfaces image editor errors without attempting to read binary content", async () => {
    mock.commands.executeCommand.mockRejectedValueOnce(new Error("Missing image"));
    await expect(openDextFileReference("file:///C:/repo/missing.png", { uriForReference: () => undefined } as unknown as DextStorage))
      .rejects.toThrow("Missing image");
    expect(mock.workspace.openTextDocument).not.toHaveBeenCalled();
  });
});

describe("opening output links in a worktree conversation", () => {
  it.each([
    ["/outside/planning%20notes.md", "/outside/planning notes.md"],
    ["C:/outside/demo.png", "C:/outside/demo.png"],
    ["file:///outside/design.pdf", "/outside/design.pdf"]
  ])("opens the external file at %s in its VS Code editor", async (href, fsPath) => {
    const reference = outputLinkReference(href)!;

    await openDextFileReference(reference, storage, worktree);

    expect(mock.commands.executeCommand).toHaveBeenCalledExactlyOnceWith("vscode.open", expect.objectContaining({ fsPath }), {
      preview: false, viewColumn: 1
    });
    expect(mock.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it.each([
    ["C:/outside/notes.md:3:2", "C:/outside/notes.md", [2, 1, 2, 1]],
    ["file:///outside/notes.md#L3,2-L4,1", "/outside/notes.md", [2, 1, 3, 0]]
  ] as const)("opens the external file at %s and selects the linked text", async (href, fsPath, coordinates) => {
    const [startLine, startCharacter, endLine, endCharacter] = coordinates;
    const range = new mock.Range(startLine, startCharacter, endLine, endCharacter);
    const document = { validateRange: vi.fn(() => range) };
    const editor = { revealRange: vi.fn(), selection: undefined };
    mock.workspace.openTextDocument.mockResolvedValue(document);
    mock.window.showTextDocument.mockResolvedValue(editor);

    await openDextFileReference(outputLinkReference(href)!, storage, worktree);

    expect(mock.workspace.openTextDocument).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fsPath }));
    expect(editor.selection).toEqual(new mock.Selection(range.start, range.end));
  });

  it("resolves a relative image link inside its worktree", async () => {
    await openDextFileReference("docs/demo.png", storage, worktree);

    expect(mock.commands.executeCommand).toHaveBeenCalledExactlyOnceWith("vscode.open", expect.objectContaining({
      fsPath: `${worktreeRoot}/docs/demo.png`
    }));
  });

  it("rejects traversal in a relative link", async () => {
    await expect(openDextFileReference("../demo.png", storage, worktree)).rejects.toThrow("inside the current workspace");
    expect(mock.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("allows an explicit external link in the editor while keeping ref.file within the worktree", async () => {
    const path = resolve(worktreeRoot, "..", "outside.md");

    await openDextFileReference(path, storage, worktree);
    await expect(new VsCodeContextHost(worktree).file(path)).resolves.toBeUndefined();

    expect(mock.commands.executeCommand).toHaveBeenCalledOnce();
    expect(mock.workspace.openTextDocument).not.toHaveBeenCalled();
  });
});
