import { lstat, readFile, readlink } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { gitWorktreeFile, readGitWorktree } from "../node/worktreeGit.js";
import { worktreeRoot, type WorktreeExecutionScope } from "../../shared/contracts/worktree.js";
import * as vscode from "vscode";

/** The slice of the built-in Git extension API this feature needs, taken from
 * `extensions/git/src/api/git.d.ts`. Only the members used here are declared. */
interface GitChange {
  readonly uri: vscode.Uri;
}

interface GitRepository {
  readonly state: {
    readonly workingTreeChanges: readonly GitChange[];
    readonly indexChanges: readonly GitChange[];
  };
}

interface GitApi {
  readonly repositories: readonly GitRepository[];
  getRepository(uri: vscode.Uri): GitRepository | null;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

async function gitApi(): Promise<GitApi | undefined> {
  const extension = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>("vscode.git");
  if (!extension) return undefined;
  const api = extension.isActive ? extension.exports : await extension.activate();
  return api?.getAPI(1);
}

/** What one file looked like when a turn started. mtime alone is too coarse for
 * two writes in the same second, so the size comes along. */
interface FileStamp {
  mtime: number;
  key: string;
}

async function fileStamp(uri: vscode.Uri, worktree?: WorktreeExecutionScope): Promise<FileStamp | undefined> {
  try {
    if (worktree) {
      const stat = await lstat(uri.fsPath);
      return { mtime: stat.mtimeMs, key: `${stat.mtimeMs}:${stat.size}` };
    }
    const stat = await vscode.workspace.fs.stat(uri);
    return { mtime: stat.mtime, key: `${stat.mtime}:${stat.size}` };
  } catch {
    return undefined; // Deleted, or outside the workspace.
  }
}

/** Snapshot Git's link text even when the target cannot be opened. */
export async function readWorktreeSnapshot(path: string): Promise<{ bytes: Uint8Array; isSymbolicLink: boolean } | undefined> {
  try {
    const stat = await lstat(path);
    const isSymbolicLink = stat.isSymbolicLink();
    const bytes = isSymbolicLink ? await readlink(path, { encoding: "buffer" }) : await readFile(path);
    return { bytes, isSymbolicLink };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** Every path Git reports as dirty, worktree and index. The paths are
 * workspace-relative — with the folder name only in a multi-root workspace,
 * the form `contextHost.workspaceFileUri` resolves back to a file. */
interface DirtyFile {
  path: string;
  uri: vscode.Uri;
  deleted?: boolean;
}

async function dirtyPaths(worktree?: WorktreeExecutionScope, includeRenameSources = false): Promise<{ files: DirtyFile[]; head?: string | undefined } | undefined> {
  if (worktree) {
    try {
      const { identity, changes, registration } = await readGitWorktree(worktree.identity);
      const paths = changes.flatMap((change) => {
        const current = { path: change.path, deleted: change.index === "D" || change.worktree === "D" };
        return includeRenameSources && change.originalPath
          ? [current, { path: change.originalPath, deleted: true }]
          : [current];
      });
      const resolved = await Promise.all(paths.map(async (change) => {
        const path = relative(worktreeRoot(worktree), join(identity.root, ...change.path.split("/"))).replaceAll("\\", "/");
        try {
          const uri = vscode.Uri.file(await gitWorktreeFile({ ...identity, root: worktreeRoot(worktree) }, path));
          return { path, uri, deleted: change.deleted };
        } catch { return undefined; }
      }));
      return { files: resolved.filter((file) => file !== undefined), head: registration.head };
    } catch {
      return undefined;
    }
  }
  const git = await gitApi();
  if (!git?.repositories.length) return undefined;
  return { files: git.repositories.flatMap((repository) =>
    [...repository.state.workingTreeChanges, ...repository.state.indexChanges]
      .map((change) => ({ path: vscode.workspace.asRelativePath(change.uri), uri: change.uri }))) };
}

/** What Git reported dirty when a turn started, keyed by path. A file that was
 * already uncommitted before the turn is only this turn's change if it moved. */
export interface DirtyBaseline {
  readonly stamps: ReadonlyMap<string, string>;
  readonly head: string | undefined;
  /** A missing dirty file has empty content. Undefined marks a failed read. */
  readonly contents: ReadonlyMap<string, Uint8Array | undefined>;
}

export async function dirtyBaseline(worktree?: WorktreeExecutionScope): Promise<DirtyBaseline> {
  const dirty = await dirtyPaths(worktree, true);
  const stamps = new Map<string, string>();
  const contents = new Map<string, Uint8Array | undefined>();
  for (const file of dirty?.files ?? []) {
    const stamp = await fileStamp(file.uri, worktree);
    if (stamp) stamps.set(file.path, stamp.key);
    else if (file.deleted) stamps.set(file.path, "deleted");
    if (worktree) {
      const before = await readWorktreeSnapshot(file.uri.fsPath)
        .then((snapshot) => snapshot?.bytes ?? new Uint8Array(), () => undefined);
      contents.set(file.path, before);
    }
  }
  return { stamps, head: dirty?.head, contents };
}

/** A path as the agent named it, in the workspace-relative form the rest of
 * Dext resolves. Undefined for a file outside every workspace folder. */
function workspacePath(path: string): string | undefined {
  const normalized = path.replaceAll("\\", "/");
  if (!/^[A-Za-z]:\//.test(normalized) && !normalized.startsWith("/")) {
    // Relative to the workspace root the agent ran in; `..` would leave it.
    const segments = normalized.split("/");
    return segments.some((segment) => !segment || segment === "." || segment === "..") ? undefined : normalized;
  }
  const uri = vscode.Uri.file(normalized);
  return vscode.workspace.getWorkspaceFolder(uri) ? vscode.workspace.asRelativePath(uri) : undefined;
}

/** Paths a turn wrote. What the agent reported writing wins: it is the only
 * source that names the turn's own files. Without it, Git's dirty files that
 * moved since `since` stand in. Absent when the workspace is not a Git
 * repository and the agent reported nothing, which is the signal that no diff
 * can be offered.
 * shortcut: the Git fallback compares mtime and size, so a file the turn
 * rewrote to the same bytes is missed, and one another process rewrote inside
 * the turn's window is counted. Providers that report writes never take it. */
export async function changedWorkspaceFiles(
  since: number,
  written: readonly string[] = [],
  baseline?: DirtyBaseline,
  worktree?: WorktreeExecutionScope
): Promise<string[] | undefined> {
  const resolved = worktree
    ? await Promise.all(written.map(async (input) => {
      const root = worktreeRoot(worktree);
      const path = (isAbsolute(input) ? relative(root, input) : input).replaceAll("\\", "/");
      try {
        await gitWorktreeFile({ ...worktree.identity, root }, path);
        return path;
      } catch { return undefined; }
    }))
    : written.map(workspacePath);
  const reported = [...new Set(resolved.filter((path) => path !== undefined))].sort();
  if (reported.length) return reported;
  const dirty = await dirtyPaths(worktree);
  if (!dirty) return undefined;
  const paths = new Set<string>();
  for (const file of dirty.files) {
    const stamp = await fileStamp(file.uri, worktree);
    const previous = baseline?.stamps.get(file.path);
    if (stamp && stamp.mtime >= since && previous !== stamp.key) paths.add(file.path);
    if (!stamp && file.deleted && baseline && previous !== "deleted") paths.add(file.path);
  }
  return [...paths].sort();
}

/** Git's empty tree, which the `git:` file system serves as an empty file. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** The `HEAD` side of a workspace file, or undefined outside a repository. A
 * file HEAD never committed gets the empty tree, so a new file opens as a
 * whole-file addition instead of a diff that cannot load.
 * shortcut: the constant is Git's sha1 empty tree, so a sha256 repository still
 * fails for new files. Upgrade to asking the Git extension for its empty tree. */
export async function gitHeadUri(uri: vscode.Uri): Promise<vscode.Uri | undefined> {
  const git = await gitApi();
  if (!git?.getRepository(uri)) return undefined;
  const head = git.toGitUri(uri, "HEAD");
  try {
    await vscode.workspace.fs.stat(head);
    return head;
  } catch {
    return git.toGitUri(uri, EMPTY_TREE);
  }
}
