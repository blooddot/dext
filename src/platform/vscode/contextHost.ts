import * as vscode from "vscode";
import { extname } from "node:path";
import { insideRealRoot, insideRoot, localPathKey } from "../node/localPath.js";
import type { MarkdownImageResponse } from "../../features/conversations/contracts/protocol.js";
import { outputLinkReference } from "../../features/workspace/domain/outputLink.js";
import type { FileRef, AttachmentRef, MediaRef } from "../../shared/contracts/fileReference.js";
import { attachmentPath } from "../../shared/lib/fileReference.js";
import type { ContextHost, TextSnapshot } from "../../shared/contracts/context.js";
import { parseFileReference } from "../../features/workspace/domain/fileReference.js";
import type { ContextReference, DirRef, Range } from "../../shared/contracts/types.js";
import type { DextStorage } from "./dextStorage.js";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".ogv"]);

/** A click may open an external file, but embedded media load automatically.
 * Only give the current Webview access to media under its own resource roots. */
export async function resolveMarkdownImage(
  source: string, storage: DextStorage, webview: vscode.Webview, video = false
): Promise<MarkdownImageResponse> {
  const response: MarkdownImageResponse = { type: "markdownImage", source, ...(video && { video: true }) };
  try {
    const reference = outputLinkReference(source);
    if (!reference || !vscode.workspace.isTrusted) return response;
    const uri = storage.uriForReference("attachments", reference) ?? workspaceFileUri(reference)?.uri;
    if (!uri || uri.authority || !["file", "vscode-userdata"].includes(uri.scheme)
      || !(video ? VIDEO_EXTENSIONS : IMAGE_EXTENSIONS).has(extname(uri.fsPath).toLowerCase())) return response;
    const global = storage.directory("attachments", "global");
    const root = insideRoot(global.fsPath, uri.fsPath) ? global : vscode.workspace.getWorkspaceFolder(uri)?.uri;
    if (!root || !insideRoot(root.fsPath, uri.fsPath) || !await insideRealRoot(root.fsPath, uri.fsPath)) return response;
    const file = uri.with({ scheme: root.scheme, query: "", fragment: "" });
    const info = await vscode.workspace.fs.stat(file);
    if (info.type === vscode.FileType.File) response.uri = webview.asWebviewUri(file).toString();
  } catch {
    // A removed or unavailable image keeps its original file link.
  }
  return response;
}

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

export function workspaceFileUri(filePath: string): { uri: vscode.Uri; range?: vscode.Range } | undefined {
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
  const folders = vscode.workspace.workspaceFolders;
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

function workspaceDirectoryUri(directoryPath: string): vscode.Uri | undefined {
  const folders = vscode.workspace.workspaceFolders;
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
  const key = localPathKey(uri.fsPath);
  const open = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.input instanceof vscode.TabInputText ? tab.input.uri : undefined)
    .filter((candidate): candidate is vscode.Uri =>
      candidate !== undefined && local(candidate) && localPathKey(candidate.fsPath) === key);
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

/** Opens an explicit local destination from a user click. */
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

/** Opens a Dext-owned global plan or attachment when its reference was created
 * under global storage; ordinary references retain workspace-only validation. */
export async function openDextFileReference(filePath: string, storage: DextStorage): Promise<void> {
  filePath = filePath.trim().replace(/^@(?=\.dext(?:-global)?\/)/i, "");
  if (await openLocalFileLink(filePath)) return;
  // Keep existing support for file URLs with an authority.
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

export class VsCodeContextHost implements ContextHost {
  constructor(private readonly storage?: () => DextStorage) {}

  referenceUri(path: string): string | undefined {
    return workspaceFileUri(path)?.uri.toString();
  }

  async locate(ref: Exclude<ContextReference, FileRef>): Promise<FileRef | undefined> {
    const editor = vscode.window.activeTextEditor;
    const location = ref.kind === "symbol" ? (await this.findSymbol(ref.name))?.location : undefined;
    const uri = ref.kind === "symbol" ? location?.uri : editor?.document.uri;
    if (!uri || uri.scheme !== "file" || !vscode.workspace.getWorkspaceFolder(uri)) return undefined;
    const range = ref.kind === "selection" ? editor?.selection : location?.range;
    return { kind: "file", path: uri.toString(), ...(range ? { range: toRange(range) } : {}) };
  }

  async resource(ref: FileRef | AttachmentRef): Promise<TextSnapshot | MediaRef | undefined> {
    const owned = attachmentPath(ref.path);
    const storage = this.storage?.();
    const target = owned ? storage?.uriForReference("attachments", ref.path) : workspaceFileUri(ref.path)?.uri;
    if (!target || target.authority || !["file", "vscode-userdata"].includes(target.scheme)) return undefined;
    const global = owned && ref.path.startsWith(".dext-global/");
    const root = global ? storage?.directory("attachments", "global") : vscode.workspace.getWorkspaceFolder(target)?.uri;
    if (!root || !insideRoot(root.fsPath, target.fsPath) || !await insideRealRoot(root.fsPath, target.fsPath)) return undefined;
    const extension = extname(target.fsPath).toLowerCase();
    const mediaType = IMAGE_EXTENSIONS.has(extension) ? "image"
      : VIDEO_EXTENSIONS.has(extension) || [".m4v", ".mov"].includes(extension) ? "video" : undefined;
    if (mediaType) {
      if (ref.range) throw new Error("Media does not support text ranges.");
      const stat = await vscode.workspace.fs.stat(target);
      if (!(stat.type & vscode.FileType.File)) throw new Error("Expected a media file.");
      return { kind: "media", mediaType, path: ref.path, uri: target.toString() };
    }
    const r = ref.range;
    const range = r && new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
    const validated = await validatedDocumentRange(owned ? openTabUri(target) : target, range, !global);
    return { uri: target.toString(), version: validated.document.version,
      content: validated.document.getText(range), ...(r ? { range: r } : {}) };
  }

  async selection(): Promise<TextSnapshot | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return undefined;
    }
    return snapshot(editor.document.uri, editor.selection);
  }

  async activeFile(): Promise<TextSnapshot | undefined> {
    const editor = vscode.window.activeTextEditor;
    return editor ? snapshot(editor.document.uri) : undefined;
  }

  async file(filePath: string): Promise<TextSnapshot | undefined> {
    const target = workspaceFileUri(filePath);
    // An absolute path is no exception: ref.dir and apply already refuse to
    // leave the workspace, and a read must not be the way around them.
    if (!target || !vscode.workspace.getWorkspaceFolder(target.uri)) return undefined;
    if (!target.range) return snapshot(target.uri);
    const { document, range } = await validatedDocumentRange(target.uri, target.range);
    if (!range) return undefined;
    return {
      uri: target.uri.toString(),
      content: document.getText(range),
      version: document.version,
      range: toRange(range)
    };
  }

  private async findSymbol(name: string): Promise<vscode.SymbolInformation | undefined> {
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
      "vscode.executeWorkspaceSymbolProvider",
      name
    );
    return symbols?.find((symbol) => symbol.name === name) ?? symbols?.[0];
  }

  async symbol(name: string): Promise<TextSnapshot | undefined> {
    const match = await this.findSymbol(name);
    if (!match) {
      return undefined;
    }
    return snapshot(match.location.uri, match.location.range, match.name);
  }

  async dir(directoryPath: string): Promise<DirRef | undefined> {
    const uri = workspaceDirectoryUri(directoryPath);
    if (!uri || !vscode.workspace.getWorkspaceFolder(uri)) return undefined;
    const stat = await vscode.workspace.fs.stat(uri);
    if ((stat.type & vscode.FileType.Directory) === 0) {
      throw new Error("ref.dir requires a workspace directory.");
    }
    return { kind: "dirRef", uri: uri.toString(), path: directoryPath.replaceAll("\\", "/") };
  }
}
