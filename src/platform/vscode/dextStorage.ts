import * as vscode from "vscode";
import { FRAMES_TOOL } from "../../features/conversations/contracts/videoFrames.js";
import { maskReviewSnapshots } from "../../features/workspace/domain/fileReference.js";
import { attachmentByteLimit, MAX_ATTACHMENT_BYTES } from "../../shared/lib/attachmentStore.js";

export const STORAGE_LOCATIONS = ["global", "workspace"] as const;
export type StorageLocation = typeof STORAGE_LOCATIONS[number];
export type StoredDextFile = "attachments" | "plans";
export const DEFAULT_MAX_ATTACHMENT_FILES = 200;

const GLOBAL_REFERENCE_ROOT = ".dext-global";
const ATTACHMENT_FILE = /^(?:[a-f0-9]{24}\.(?:png|jpg|gif|webp|bmp|mp4|m4v|mov|webm)|terminal-[a-f0-9]{24}\.log|(?:conversation|context|review)-[a-f0-9]{24}\.md)$/i;
const ATTACHMENT_REFERENCE = /@((?:\.dext-global|\.dext)\/attachments\/(?:[a-f0-9]{24}\.(?:png|jpg|gif|webp|bmp|mp4|m4v|mov|webm)|terminal-[a-f0-9]{24}\.log|(?:conversation|context|review)-[a-f0-9]{24}\.md))/gi;
const EXTERNAL_FILE_REFERENCE = /@(file:\/\/\/[^\s@#"'`(){}[\],]+)/gi;
/** Reading a video as text tells an agent nothing, so a video path has to arrive
 * with the tool that turns it into stills. shortcut: the note names the tool even
 * in a checkout that never registered it, until a build without the frame bridge
 * has to be supported. */
const VIDEO_FILE = /\.(?:mp4|m4v|mov|webm)$/i;

function safeSegments(path: string): string[] | undefined {
  const segments = path.replaceAll("\\", "/").split("/");
  return segments.length && segments.every((segment) => segment && segment !== "." && segment !== "..")
    ? segments
    : undefined;
}

/** Attachment file names a history text still references, so pruning keeps them. */
export function referencedAttachmentNames(text: string): ReadonlySet<string> {
  const names = [...maskReviewSnapshots(text).matchAll(ATTACHMENT_REFERENCE)]
    .map((match) => (match[1] ?? "").split("/").at(-1) ?? "")
    .filter((name) => ATTACHMENT_FILE.test(name));
  return new Set(names);
}

/** Resolves Dext-owned transient files independently of the workspace. Global
 * references carry their location with them, so changing the setting never
 * strands a plan or image saved under the previous choice. */
export class DextStorage {
  constructor(readonly globalStorageUri: vscode.Uri) {}

  location(): StorageLocation {
    const value = vscode.workspace.getConfiguration("dext").get<string>("storage.location", "global");
    return value === "workspace" ? "workspace" : "global";
  }

  attachmentLimit(): number {
    const value = vscode.workspace.getConfiguration("dext").get<number>("attachments.maxFiles", DEFAULT_MAX_ATTACHMENT_FILES);
    return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_ATTACHMENT_FILES;
  }

  attachmentByteLimit(): number {
    const value = vscode.workspace.getConfiguration("dext")
      .get<number>("attachments.maxBytes", MAX_ATTACHMENT_BYTES);
    return attachmentByteLimit(value);
  }

  /** `location` defaults to the setting, so a caller that has already resolved
   * a location for this call (the code API's `location` argument) does not have
   * to read every file from the same place. */
  directory(kind: StoredDextFile, location: StorageLocation = this.location()): vscode.Uri {
    if (location === "global") return vscode.Uri.joinPath(this.globalStorageUri, kind);
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!workspace) throw new Error("Open a workspace to store Dext files in the project.");
    return vscode.Uri.joinPath(workspace, ".dext", kind);
  }

  reference(kind: StoredDextFile, name: string, location: StorageLocation = this.location()): string {
    if (!safeSegments(name)) throw new Error("Dext storage file names must not contain path traversal.");
    return location === "global"
      ? `${GLOBAL_REFERENCE_ROOT}/${kind}/${name}`
      : `.dext/${kind}/${name}`;
  }

  /** Resolves both current global references and the longstanding workspace
   * `.dext/...` paths. An unrelated path is never treated as Dext storage. */
  uriForReference(kind: StoredDextFile, reference: string): vscode.Uri | undefined {
    const normalized = reference.replaceAll("\\", "/");
    const globalPrefix = `${GLOBAL_REFERENCE_ROOT}/${kind}/`;
    const workspacePrefix = `.dext/${kind}/`;
    const prefix = normalized.startsWith(globalPrefix)
      ? globalPrefix
      : normalized.startsWith(workspacePrefix) ? workspacePrefix : undefined;
    if (!prefix) return undefined;
    const segments = safeSegments(normalized.slice(prefix.length));
    if (!segments) return undefined;
    if (prefix === globalPrefix) return vscode.Uri.joinPath(this.globalStorageUri, kind, ...segments);
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri;
    return workspace ? vscode.Uri.joinPath(workspace, ".dext", kind, ...segments) : undefined;
  }

  /** The original user text remains a compact token in history, while an agent
   * receives the on-disk path it needs to inspect an image or terminal log. */
  attachmentPrompt(input: string, images?: string[]): string {
    const references = maskReviewSnapshots(input);
    const ownedPaths = [...references.matchAll(ATTACHMENT_REFERENCE)]
      .map((match) => this.uriForReference("attachments", match[1] ?? "")?.fsPath)
      .filter((path): path is string => Boolean(path));
    const externalPaths = [...references.matchAll(EXTERNAL_FILE_REFERENCE)]
      .map((match) => {
        try {
          const uri = vscode.Uri.parse(match[1] ?? "", true);
          return uri.scheme === "file" ? uri.fsPath : undefined;
        } catch {
          return undefined;
        }
      })
      .filter((path): path is string => Boolean(path));
    const files = [...new Set(ownedPaths)].filter((path) => {
      if (!images || !/\.(png|jpg|gif|webp)$/i.test(path)) return true;
      images.push(path);
      return false;
    });
    const paths = [...new Set([...files, ...externalPaths])];
    if (!paths.length) return input;
    const listing = `Dext attachment files (read-only):\n${paths.map((path) => `- ${path}`).join("\n")}`;
    const video = paths.some((path) => VIDEO_FILE.test(path))
      ? `\n\nA video is not text: open ${FRAMES_TOOL} with that path and no times to learn its length, then ask for the seconds you need as stills.`
      : "";
    return `${input}\n\n${listing}${video}`;
  }

  async pruneAttachments(maxFiles: number, keep?: vscode.Uri, keepNames?: () => ReadonlySet<string> | Promise<ReadonlySet<string>>): Promise<void> {
    const directory = this.directory("attachments");
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(directory);
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return;
      throw error;
    }
    const attachments = entries
      .filter(([name, type]) => type === vscode.FileType.File && ATTACHMENT_FILE.test(name))
      .map(([name]) => ({ name, uri: vscode.Uri.joinPath(directory, name) }));
    const excess = attachments.length - maxFiles;
    if (excess <= 0) return;
    const keptNames = await keepNames?.();
    const dated = await Promise.all(attachments.map(async ({ name, uri }) => ({ name, uri, stat: await vscode.workspace.fs.stat(uri) })));
    dated.sort((left, right) => left.stat.mtime - right.stat.mtime || left.stat.ctime - right.stat.ctime);
    const protectedUri = keep?.toString();
    await Promise.all(dated
      .filter(({ name, uri }) => uri.toString() !== protectedUri && !keptNames?.has(name))
      .slice(0, excess)
      .map(({ uri }) => vscode.workspace.fs.delete(uri)));
  }
}
