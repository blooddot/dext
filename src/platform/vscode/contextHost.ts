import * as vscode from "vscode";
import { extname, resolve } from "node:path";
import type { ContextHost, TextSnapshot } from "../../shared/contracts/context.js";
import { parseFileReference } from "../../features/workspace/domain/fileReference.js";
import type { DirRef, Range } from "../../shared/contracts/types.js";
import { worktreeRoot, type WorktreeExecutionScope } from "../../shared/contracts/worktree.js";
import { insideRealRoot, insideRoot } from "../node/insideRoot.js";
import type { DextStorage } from "./dextStorage.js";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

function localFileLink(value: string): { path: string; range?: Range } | undefined {
  const absolute = /^[A-Za-z]:[\\/]/.test(value) || (value.startsWith("/") && !/^[/\\]{2}/.test(value));
  if (!absolute) return undefined;
  // Dext's output links use `path:line` or `path:line:column`. The final
  // numeric suffix is unambiguous for the paths emitted by the providers.
  const location = /:(\d+)(?::(\d+))?$/.exec(value);
  const path = location ? value.slice(0, location.index) : value;
  if (!/^[A-Za-z]:[\\/]/.test(path) && !(path.startsWith("/") && !path.startsWith("//"))) return undefined;
  if (!location) return { path };
  const line = Number(location[1]);
  const character = Number(location[2] ?? "1");
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(character) || line < 1 || character < 1) {
    return { path };
  }
  const point = { line: line - 1, character: character - 1 };
  return { path, range: { start: point, end: point } };
}

function toRange(range: vscode.Range): Range {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character }
  };
}

async function snapshot(
  uri: vscode.Uri,
  range?: vscode.Range,
  symbol?: string
): Promise<TextSnapshot> {
  const document = await vscode.workspace.openTextDocument(uri);
  const content = range ? document.getText(range) : document.getText();
  return {
    uri: document.uri.toString(),
    content,
    version: document.version,
    ...(range ? { range: toRange(range) } : {}),
    ...(symbol ? { symbol } : {})
  };
}

export function workspaceFileUri(filePath: string, root?: string): { uri: vscode.Uri; range?: vscode.Range } | undefined {
  const parsed = parseFileReference(filePath);
  const absoluteUri = /^file:\/\//i.test(parsed.path)
    ? vscode.Uri.parse(parsed.path, true)
    : /^[A-Za-z]:[\\/]/.test(parsed.path) || (parsed.path.startsWith("/") && !parsed.path.startsWith("//"))
      ? vscode.Uri.file(parsed.path)
      : undefined;
  if (absoluteUri) {
    const range = parsed.range
      ? new vscode.Range(
        parsed.range.start.line,
        parsed.range.start.character,
        parsed.range.end.line,
        parsed.range.end.character
      )
      : undefined;
    return { uri: absoluteUri, ...(range ? { range } : {}) };
  }
  const folders = root ? [{ uri: vscode.Uri.file(root), name: "" }] : vscode.workspace.workspaceFolders;
  let folder = folders?.[0];
  if (!folder) return undefined;
  const normalized = parsed.path.replaceAll("\\", "/");
  let segments = normalized.split("/");
  if (folders && folders.length > 1) {
    const matchingFolder = folders.find((candidate) => candidate.name === segments[0]);
    if (matchingFolder) {
      folder = matchingFolder;
      segments = segments.slice(1);
    }
  }
  if (
    normalized.startsWith("/")
    || /^[A-Za-z]:/.test(normalized)
    || segments.length === 0
    || segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("ref.file paths must stay inside the current workspace.");
  }
  const uri = vscode.Uri.joinPath(folder.uri, ...segments);
  const range = parsed.range
    ? new vscode.Range(
      parsed.range.start.line,
      parsed.range.start.character,
      parsed.range.end.line,
      parsed.range.end.character
    )
    : undefined;
  return { uri, ...(range ? { range } : {}) };
}

function workspaceDirectoryUri(directoryPath: string, root?: string): vscode.Uri | undefined {
  if (root && directoryPath === ".") return vscode.Uri.file(root);
  const folders = root ? [{ uri: vscode.Uri.file(root), name: "" }] : vscode.workspace.workspaceFolders;
  let folder = folders?.[0];
  if (!folder) return undefined;
  const normalized = directoryPath.replaceAll("\\", "/");
  let segments = normalized.split("/");
  if (folders && folders.length > 1) {
    const matchingFolder = folders.find((candidate) => candidate.name === segments[0]);
    if (matchingFolder) {
      folder = matchingFolder;
      segments = segments.slice(1);
    }
  }
  if (
    normalized.startsWith("/")
    || /^[A-Za-z]:/.test(normalized)
    || segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("ref.dir paths must stay inside the current workspace.");
  }
  return vscode.Uri.joinPath(folder.uri, ...segments);
}

async function validatedDocumentRange(
  uri: vscode.Uri,
  range?: vscode.Range,
  workspaceOnly = true
): Promise<{ document: vscode.TextDocument; range?: vscode.Range }> {
  if (workspaceOnly && !vscode.workspace.getWorkspaceFolder(uri)) {
    throw new Error("Files must stay inside the current workspace.");
  }
  const document = await vscode.workspace.openTextDocument(uri);
  if (range && !document.validateRange(range).isEqual(range)) {
    throw new Error("ref.file range is outside the target document.");
  }
  return { document, ...(range ? { range } : {}) };
}

/** The tab VS Code already has open for this local file. Dext's plans and
 * attachments open as `vscode-userdata:` while a chip names their `file:` path,
 * so opening the chip's URI would put a second tab on one file. A diff or a
 * local-history snapshot is a different view of the file and never matches. */
function openTabUri(uri: vscode.Uri): vscode.Uri {
  const local = (candidate: vscode.Uri): boolean => candidate.scheme === "file" || candidate.scheme === "vscode-userdata";
  if (!local(uri)) return uri;
  const key = (value: string): string => process.platform === "win32" ? value.toLowerCase() : value;
  const open = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.input instanceof vscode.TabInputText ? tab.input.uri : undefined)
    .filter((candidate): candidate is vscode.Uri =>
      candidate !== undefined && local(candidate) && key(candidate.fsPath) === key(uri.fsPath));
  return open.find((candidate) => candidate.scheme === uri.scheme) ?? open[0] ?? uri;
}

export async function openWorkspaceDocument(uri: vscode.Uri, range?: Range, workspaceOnly = true): Promise<void> {
  // Let VS Code select its image editor when no text range was requested.
  if (!range && IMAGE_EXTENSIONS.has(extname(uri.fsPath).toLowerCase())) {
    if (workspaceOnly && !vscode.workspace.getWorkspaceFolder(uri)) {
      throw new Error("Files must stay inside the current workspace.");
    }
    await vscode.commands.executeCommand("vscode.open", uri);
    return;
  }
  const vscodeRange = range
    ? new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character)
    : undefined;
  const validated = await validatedDocumentRange(openTabUri(uri), vscodeRange, workspaceOnly);
  const editor = await vscode.window.showTextDocument(validated.document, {
    preview: false,
    viewColumn: vscode.ViewColumn.Active
  });
  if (validated.range) {
    editor.selection = new vscode.Selection(validated.range.start, validated.range.end);
    editor.revealRange(validated.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

/** Opens an explicit local destination from a user click, independent of the worktree. */
export async function openLocalFileLink(reference: string): Promise<boolean> {
  const parsed = parseFileReference(reference.trim());
  const local = localFileLink(parsed.path);
  const uri = local ? vscode.Uri.file(local.path)
    : /^file:\/\//i.test(parsed.path) ? vscode.Uri.parse(`file${parsed.path.slice(4)}`, true) : undefined;
  if (!uri || uri.authority || /^[/\\]{2}/.test(uri.path)) return false;

  const range = parsed.range ?? local?.range;
  if (range) await openWorkspaceDocument(uri, range, false);
  else await vscode.commands.executeCommand("vscode.open", openTabUri(uri), { preview: false, viewColumn: vscode.ViewColumn.Active });
  return true;
}

/** Opens a browser/email link after checking that it is an allowed URI scheme. */
export async function openExternalLink(url: string): Promise<void> {
  const uri = vscode.Uri.parse(url, true);
  if (!new Set(["http", "https", "mailto"]).has(uri.scheme.toLowerCase())) {
    throw new Error("Only HTTP(S) and mailto links can be opened from output.");
  }
  const opened = await vscode.env.openExternal(uri);
  if (!opened) {
    throw new Error("VS Code could not open this link in an external application.");
  }
}

export async function openWorkspaceFileReference(filePath: string): Promise<void> {
  const target = workspaceFileUri(filePath);
  if (!target) throw new Error("Open a workspace before opening a ref.file reference.");
  if (!target.range && IMAGE_EXTENSIONS.has(extname(target.uri.fsPath).toLowerCase())) {
    await vscode.commands.executeCommand("vscode.open", target.uri);
    return;
  }
  const validated = await validatedDocumentRange(target.uri, target.range, Boolean(vscode.workspace.getWorkspaceFolder(target.uri)));
  const editor = await vscode.window.showTextDocument(validated.document, {
    preview: false,
    viewColumn: vscode.ViewColumn.Active
  });
  if (validated.range) {
    editor.selection = new vscode.Selection(validated.range.start, validated.range.end);
    editor.revealRange(validated.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

/** Plans follow the conversation worktree. Attachments use the window's Dext storage. */
export async function openDextFileReference(filePath: string, storage: DextStorage, worktree?: WorktreeExecutionScope): Promise<void> {
  filePath = filePath.trim().replace(/^@(?=\.dext(?:-global)?\/)/i, "");
  if (await openLocalFileLink(filePath)) return;
  if (worktree) {
    const workspace = vscode.Uri.file(worktreeRoot(worktree));
    const stored = storage.uriForReference("plans", filePath, workspace)
      ?? storage.uriForReference("attachments", filePath);
    const target = stored ? { uri: stored, range: undefined } : workspaceFileUri(filePath, workspace.fsPath);
    // VS Code's global storage can use the local user-data provider.
    if (!target || (target.uri.scheme !== "file" && stored?.scheme !== "vscode-userdata")) {
      throw new Error("This file is outside the conversation worktree or Dext storage.");
    }
    const path = target.uri.fsPath;
    const inDirectory = (root: string): Promise<boolean> | boolean =>
      insideRoot(root, path, { allowRoot: false }) && insideRealRoot(root, path, { allowRoot: false });
    const windowRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const inStorage = await inDirectory(storage.directory("plans", "global").fsPath)
      || await inDirectory(storage.directory("attachments", "global").fsPath)
      || (windowRoot && await inDirectory(storage.directory("attachments", "workspace").fsPath) && await insideRealRoot(windowRoot, path));
    if (!inStorage && !await worktreeUriAllowed(worktree, target.uri)) {
      throw new Error("This file is outside the conversation worktree or Dext storage.");
    }
    return openWorkspaceDocument(target.uri, target.range, false);
  }
  // Keep existing support for file URLs with an authority in unbound conversations.
  try {
    const parsed = parseFileReference(filePath);
    if (/^file:\/\//i.test(parsed.path)) {
      return openWorkspaceDocument(vscode.Uri.parse(parsed.path, true), parsed.range, false);
    }
  } catch {
    // Fall through to the ordinary reference resolver, which will report an
    // invalid relative path with its usual error message.
  }
  const uri = storage.uriForReference("plans", filePath) ?? storage.uriForReference("attachments", filePath);
  if (!uri) return openWorkspaceFileReference(filePath);
  if (IMAGE_EXTENSIONS.has(extname(uri.fsPath).toLowerCase())) {
    await vscode.commands.executeCommand("vscode.open", uri);
    return;
  }
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, {
    preview: false,
    viewColumn: vscode.ViewColumn.Active
  });
}

export async function worktreeUriAllowed(scope: WorktreeExecutionScope, uri: vscode.Uri): Promise<boolean> {
  const root = worktreeRoot(scope);
  if (uri.scheme !== "file" || !insideRoot(root, uri.fsPath) || !await insideRealRoot(root, uri.fsPath)) return false;
  const identity = scope.identity;
  return !(await Promise.all([
    resolve(identity.root, ".git"), identity.commonDir, identity.gitDir
  ].map(async (gitPath) => insideRoot(gitPath, uri.fsPath) || await insideRealRoot(gitPath, uri.fsPath)))).some(Boolean);
}

export class VsCodeContextHost implements ContextHost {
  constructor(private readonly worktree?: WorktreeExecutionScope) {}

  private allows(uri: vscode.Uri): boolean | Promise<boolean> {
    if (!this.worktree) return Boolean(vscode.workspace.getWorkspaceFolder(uri));
    return worktreeUriAllowed(this.worktree, uri);
  }

  async selection(): Promise<TextSnapshot | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || (this.worktree && !await this.allows(editor.document.uri))) {
      return undefined;
    }
    return snapshot(editor.document.uri, editor.selection);
  }

  async activeFile(): Promise<TextSnapshot | undefined> {
    const editor = vscode.window.activeTextEditor;
    return editor && (!this.worktree || await this.allows(editor.document.uri)) ? snapshot(editor.document.uri) : undefined;
  }

  async file(filePath: string): Promise<TextSnapshot | undefined> {
    const target = workspaceFileUri(filePath, this.worktree && worktreeRoot(this.worktree));
    // An absolute path is no exception: ref.dir and apply already refuse to
    // leave the workspace, and a read must not be the way around them.
    if (!target || !await this.allows(target.uri)) return undefined;
    if (!target.range) return snapshot(target.uri);
    const { document, range } = await validatedDocumentRange(target.uri, target.range, !this.worktree);
    if (!range) return undefined;
    return {
      uri: target.uri.toString(),
      content: document.getText(range),
      version: document.version,
      range: toRange(range)
    };
  }

  async symbol(name: string): Promise<TextSnapshot | undefined> {
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
      "vscode.executeWorkspaceSymbolProvider",
      name
    );
    const candidates = this.worktree && symbols
      ? (await Promise.all(symbols.map(async (symbol) => await this.allows(symbol.location.uri) ? symbol : undefined))).filter((symbol) => symbol !== undefined)
      : symbols;
    const match = candidates?.find((symbol) => symbol.name === name) ?? candidates?.[0];
    if (!match) {
      return undefined;
    }
    return snapshot(match.location.uri, match.location.range, match.name);
  }

  async dir(directoryPath: string): Promise<DirRef | undefined> {
    const uri = workspaceDirectoryUri(directoryPath, this.worktree && worktreeRoot(this.worktree));
    if (!uri || !await this.allows(uri)) return undefined;
    const stat = await vscode.workspace.fs.stat(uri);
    if ((stat.type & vscode.FileType.Directory) === 0) {
      throw new Error("ref.dir requires a workspace directory.");
    }
    return { kind: "dirRef", uri: uri.toString(), path: directoryPath.replaceAll("\\", "/") };
  }
}
