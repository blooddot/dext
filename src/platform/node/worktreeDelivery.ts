import type { BigIntStats } from "node:fs";
import { copyFile, lstat, mkdtemp, open, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GitWorktreeIdentity } from "../../shared/contracts/worktree.js";
import { contentHash } from "./hash.js";
import {
  gitWorktreeBlob, gitWorktreeFile, readGitWorktree, runWorktreeGit, runWorktreeGitResult, withGitWorktreeWrite,
  type GitWorktreeChange, type GitWorktreeState
} from "./worktreeGit.js";

export interface WorktreeFileVersion {
  readonly mode: string;
  readonly bytes: Uint8Array;
}

interface WorkingFile {
  readonly version: WorktreeFileVersion;
  readonly isSymbolicLink: boolean;
  readonly placeholderStat?: BigIntStats;
}

interface IndexEntry {
  readonly mode: string;
  readonly oid: string;
  readonly stage: number;
  readonly path: string;
}

export interface WorktreeReviewFile {
  readonly change: GitWorktreeChange;
  readonly versions: readonly {
    path: string;
    head?: WorktreeFileVersion | undefined;
    index?: WorktreeFileVersion | undefined;
    working?: WorktreeFileVersion | undefined;
    commit?: WorktreeFileVersion | undefined;
    commitOid?: string | undefined;
    indexEntries: readonly IndexEntry[];
  }[];
  readonly unavailable?: string;
}

export interface WorktreeReview {
  readonly state: GitWorktreeState;
  readonly files: readonly WorktreeReviewFile[];
}

function matches(needle: GitWorktreeChange, entry: GitWorktreeChange): boolean {
  return needle.path === entry.path && needle.originalPath === entry.originalPath && needle.kind === entry.kind
    && needle.index === entry.index && needle.worktree === entry.worktree;
}

async function indexVersions(root: string, path: string, index?: string): Promise<IndexEntry[]> {
  const text = await runWorktreeGit(root, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", path], undefined, index);
  return text.split("\0").filter(Boolean).map((record) => {
    const match = /^(\d+) ([\da-f]+) ([0-3])\t([^\0]+)$/u.exec(record);
    if (!match || match[4] !== path) throw new Error(`Git returned an invalid index entry for "${path}".`);
    return { mode: match[1]!, oid: match[2]!, stage: Number(match[3]), path };
  });
}

async function treeEntry(root: string, commit: string, path: string): Promise<{ mode: string; oid: string } | undefined> {
  const text = await runWorktreeGit(root, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", commit, "--", path]);
  if (!text) return undefined;
  const match = /^(\d+) (?:blob|commit) ([\da-f]+)\t([^\0]+)\0$/u.exec(text);
  if (!match || match[3] !== path) throw new Error(`Git returned an invalid tree entry for "${path}".`);
  return { mode: match[1]!, oid: match[2]! };
}

async function objectVersion(root: string, entry?: { mode: string; oid: string }): Promise<WorktreeFileVersion | undefined> {
  if (!entry) return undefined;
  const bytes = entry.mode === "160000" ? Buffer.from(`Submodule commit ${entry.oid}\n`) : await gitWorktreeBlob(root, entry.oid);
  return { mode: entry.mode, bytes };
}

export async function workingVersion(identity: GitWorktreeIdentity, path: string, mode?: string): Promise<WorktreeFileVersion | undefined> {
  return (await readWorkingVersion(identity, path, mode))?.version;
}

async function readWorkingVersion(identity: GitWorktreeIdentity, path: string, mode?: string): Promise<WorkingFile | undefined> {
  const file = await gitWorktreeFile(identity, path);
  const info = await lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (!info) return undefined;
  if (info.isSymbolicLink()) {
    return { version: { mode: "120000", bytes: await readlink(file, { encoding: "buffer" }) }, isSymbolicLink: true };
  }
  if (info.isFile()) {
    const bytes = await readFile(file);
    if (mode === "120000") {
      const symlinks = await runWorktreeGitResult(identity.root, ["config", "--type=bool", "--get", "core.symlinks"]);
      if (symlinks.stdout.trim() === "false") {
        return { version: { mode, bytes }, isSymbolicLink: false, placeholderStat: info };
      }
    }
    const executable = (info.mode & 0o100n) !== 0n || (process.platform === "win32" && mode === "100755");
    return { version: { mode: executable ? "100755" : "100644", bytes }, isSymbolicLink: false };
  }
  if (info.isDirectory() && mode === "160000") {
    const oid = (await runWorktreeGit(file, ["rev-parse", "--verify", "HEAD"])).trim();
    return { version: { mode, bytes: Buffer.from(`Submodule commit ${oid}\n`) }, isSymbolicLink: false };
  }
  throw new Error(`"${path}" is not a Git file that can be reviewed.`);
}

async function stageSymlinkPlaceholder(
  state: GitWorktreeState, entry: IndexEntry, stat: BigIntStats, bytes: Uint8Array
): Promise<string> {
  const { root, gitDir } = state.identity;
  const { mode, oid, path } = entry;
  const directory = await mkdtemp(join(gitDir, "dext-review-"));
  try {
    const index = join(directory, "index");
    // Writes to the review index must not invoke the repository's hooks.
    const git = (args: readonly string[]) => runWorktreeGit(root, [
      "-c", "core.splitIndex=false", "-c", `core.hooksPath=${directory}`, "-c", "hook.post-index-change.enabled=false", ...args
    ], undefined, index);
    await copyFile(state.indexPath, index);
    // Seed the reviewed entry without stat information so Git runs the clean conversion.
    await git(["update-index", "--cacheinfo", `${mode},${oid},${path}`]);
    await git(["--literal-pathspecs", "add", "--sparse", "--", path]);
    const [staged] = await indexVersions(root, path, index);
    const file = await gitWorktreeFile(state.identity, path);
    const current = await lstat(file, { bigint: true });
    if (staged?.mode !== mode || staged.stage !== 0 || !current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino
      || current.mtimeNs !== stat.mtimeNs || current.ctimeNs !== stat.ctimeNs || !Buffer.from(bytes).equals(await readFile(file))) {
      throw new Error(`"${path}" changed while it was being reviewed. Refresh the review.`);
    }
    return staged.oid;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function commitVersion(state: GitWorktreeState, path: string, disk?: WorkingFile, indexEntry?: IndexEntry): Promise<{
  commit?: WorktreeFileVersion | undefined;
  commitOid?: string | undefined;
}> {
  if (!disk) return {};
  const { version: working, isSymbolicLink } = disk;
  if (working.mode === "160000") {
    return { commit: working, commitOid: Buffer.from(working.bytes).toString().trim().slice("Submodule commit ".length) };
  }
  const { root } = state.identity;
  const filter = isSymbolicLink ? "--no-filters" : `--path=${path}`;
  // hash-object does not load the index used by Git's automatic CRLF conversion.
  const oid = disk.placeholderStat && indexEntry
    ? await stageSymlinkPlaceholder(state, indexEntry, disk.placeholderStat, working.bytes)
    : (await runWorktreeGit(root, ["hash-object", "-w", filter, "--stdin"], working.bytes)).trim();
  return { commit: await objectVersion(root, { mode: working.mode, oid }), commitOid: oid };
}

async function reviewFile(state: GitWorktreeState, change: GitWorktreeChange): Promise<WorktreeReviewFile> {
  const root = state.identity.root;
  try {
    const versions = await Promise.all([...(change.originalPath ? [change.originalPath] : []), change.path].map(async (path) => {
      const [headEntry, indexEntries] = await Promise.all([
        state.registration.head ? treeEntry(root, state.registration.head, path) : undefined,
        indexVersions(root, path)
      ]);
      const indexEntry = indexEntries.find((entry) => entry.stage === 0);
      // A regular file inherits symlink mode only from an existing index entry.
      const mode = indexEntry?.mode ?? (headEntry?.mode === "120000" ? undefined : headEntry?.mode);
      const [head, index, disk] = await Promise.all([
        objectVersion(root, headEntry), objectVersion(root, indexEntry), readWorkingVersion(state.identity, path, mode)
      ]);
      return { path, head, index, working: disk?.version, ...await commitVersion(state, path, disk, indexEntry), indexEntries };
    }));
    return { change, versions, ...(change.kind === "unmerged" ? { unavailable: "Resolve the Git conflict before committing this file." } : {}) };
  } catch (error) {
    return { change, versions: [], unavailable: error instanceof Error ? error.message : String(error) };
  }
}

export async function reviewGitWorktree(identity: GitWorktreeIdentity): Promise<WorktreeReview> {
  const state = await readGitWorktree(identity);
  const files: WorktreeReviewFile[] = [];
  for (const change of state.changes) files.push(await reviewFile(state, change));
  const current = await readGitWorktree(state.identity);
  if (current.registration.head !== state.registration.head || current.registration.branchRef !== state.registration.branchRef
    || current.changes.length !== state.changes.length || current.changes.some((change, index) => !matches(change, state.changes[index]!))) {
    throw new Error("The worktree changed while it was being reviewed. Refresh the review.");
  }
  return { state, files };
}

function fileVersion(version: WorktreeFileVersion | undefined): string | undefined {
  return version && `${version.mode}:${contentHash(version.bytes)}`;
}

function reviewFingerprint(file: WorktreeReviewFile): string {
  return JSON.stringify(file.versions.map(({ path, head, indexEntries, working, commit, commitOid }) =>
    [path, fileVersion(head), indexEntries, fileVersion(working), fileVersion(commit), commitOid]));
}

export type WorktreeCommitResult =
  | { readonly status: "committed"; readonly commit: string; readonly review: WorktreeReview }
  | { readonly status: "failed"; readonly error: string; readonly review: WorktreeReview };

type SelectedVersion = WorktreeReviewFile["versions"][number];

async function setIndexVersions(root: string, index: string, versions: readonly SelectedVersion[], objectId: string): Promise<void> {
  const zero = "0".repeat(objectId.length);
  const removals = versions.map(({ path }) => `0 ${zero}\t${path}\0`);
  const additions = versions.flatMap(({ path, commit, commitOid }) => commit && commitOid
    ? [`${commit.mode} ${commitOid}\t${path}\0`] : []);
  await runWorktreeGit(root, ["update-index", "-z", "--index-info"], [...removals, ...additions].join(""), index);
}

async function publishSelectedCommit(
  state: GitWorktreeState, versions: readonly SelectedVersion[], updatedIndex: string, commit: string,
  authorize: () => void | Promise<void>
): Promise<void> {
  const { root } = state.identity;
  const { branchRef, head } = state.registration;
  const lockPath = `${state.indexPath}.lock`;
  await authorize();
  const lock = await open(lockPath, "wx");
  let installed = false;
  try {
    const live = await readGitWorktree(state.identity);
    if (live.registration.branchRef !== branchRef || live.registration.head !== head || live.operations.length
      || live.changes.some(({ kind }) => kind === "unmerged")) {
      throw new Error("The checked-out branch, HEAD, or Git operation changed. Refresh the review before committing.");
    }
    for (const version of versions) {
      if (JSON.stringify(await indexVersions(root, version.path)) !== JSON.stringify(version.indexEntries)) {
        throw new Error(`The index entry for "${version.path}" changed. Refresh the review before committing.`);
      }
    }
    await copyFile(state.indexPath, updatedIndex).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const paths = new Set(versions.map(({ path }) => path));
    const unselectedEntries = async (index?: string) =>
      (await runWorktreeGit(root, ["ls-files", "--stage", "-z"], undefined, index)).split("\0")
        .filter((entry) => !paths.has(entry.slice(entry.indexOf("\t") + 1))).join("\0");
    const unselected = await unselectedEntries();
    await setIndexVersions(root, updatedIndex, versions, commit);
    if (await unselectedEntries(updatedIndex) !== unselected) throw new Error("The selection would change unselected index entries.");
    await lock.writeFile(await readFile(updatedIndex));
    await lock.close();
    const old = head ?? "0".repeat(commit.length);
    await runWorktreeGit(root, ["update-ref", "-m", "commit: Dext selected files", branchRef!, commit, old]);
    try {
      await rename(lockPath, state.indexPath);
      installed = true;
    } catch (error) {
      await runWorktreeGit(root, head ? ["update-ref", branchRef!, head, commit] : ["update-ref", "-d", branchRef!, commit]);
      throw error;
    }
  } finally {
    await lock.close();
    if (!installed) await rm(lockPath, { force: true });
  }
}

async function createSelectedCommit(
  state: GitWorktreeState, versions: readonly SelectedVersion[], message: string,
  authorize: () => void | Promise<void>
): Promise<string> {
  const { root, gitDir } = state.identity;
  const { head } = state.registration;
  const directory = await mkdtemp(join(gitDir, "dext-commit-"));
  try {
    const index = join(directory, "index");
    const messageFile = join(directory, "COMMIT_EDITMSG");
    const git = (args: readonly string[], input?: Uint8Array) => runWorktreeGit(root, args, input, index);
    await git(["read-tree", ...(head ? [head] : ["--empty"])]);
    const base = (await git(["write-tree"])).trim();
    await setIndexVersions(root, index, versions, base);
    const tree = (await git(["write-tree"])).trim();
    const changed = (await git(["diff-tree", "--no-renames", "-r", "--name-only", "-z", base, tree])).split("\0").filter(Boolean);
    const paths = new Set(versions.map(({ path }) => path));
    if (tree === base || changed.some((path) => !paths.has(path))) {
      throw new Error("The selection has no changes to commit or would affect unselected paths.");
    }
    for (const { path, commit, commitOid } of versions) {
      const entry = await treeEntry(root, tree, path);
      if (entry?.oid !== commitOid || entry?.mode !== commit?.mode) {
        throw new Error(`The selected tree differs from the reviewed version of "${path}".`);
      }
    }
    await git(["hook", "run", "--ignore-missing", "pre-commit"]);
    await writeFile(messageFile, `${message}\n`);
    await git(["hook", "run", "--ignore-missing", "prepare-commit-msg", "--", messageFile, "message"]);
    await git(["hook", "run", "--ignore-missing", "commit-msg", "--", messageFile]);
    if ((await git(["write-tree"])).trim() !== tree) {
      throw new Error("A Git commit hook changed the selected tree. Refresh the review before committing.");
    }
    const [sign, cleanup, edited] = await Promise.all([
      runWorktreeGitResult(root, ["config", "--type=bool", "--get", "commit.gpgSign"]),
      runWorktreeGitResult(root, ["config", "--get", "commit.cleanup"]),
      readFile(messageFile)
    ]);
    const cleanupMode = cleanup.stdout.trim();
    const cleaned = cleanupMode === "verbatim" ? edited
      : Buffer.from(await git(["stripspace", ...(cleanupMode === "strip" ? ["--strip-comments"] : [])], edited));
    if (!cleaned.toString().trim()) throw new Error("The Git commit message is empty.");
    await writeFile(messageFile, cleaned);
    const commit = (await git(["commit-tree", tree, ...(head ? ["-p", head] : []),
      ...(sign.stdout.trim() === "true" ? ["-S"] : []), "-F", messageFile])).trim();
    const [actualCommit, ...parents] = (await git(["rev-list", "--parents", "-n", "1", commit])).trim().split(" ");
    if (actualCommit !== commit || parents.join(" ") !== (head ?? "") || (await git(["rev-parse", `${commit}^{tree}`])).trim() !== tree) {
      throw new Error("Git created a commit with a different tree or parent. Refresh the review before committing.");
    }
    await publishSelectedCommit(state, versions, join(directory, "updated-index"), commit, authorize);
    await runWorktreeGit(root, ["hook", "run", "--ignore-missing", "post-commit"]).catch(() => {});
    return commit;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The host owns the reviewed snapshot and rechecks editor and worktree authorization at the write boundary. */
export function commitWorktreeSelection(
  reviewed: WorktreeReview, paths: readonly string[], message: string,
  authorize: (identity: GitWorktreeIdentity, paths: readonly string[]) => void | Promise<void>
): Promise<WorktreeCommitResult> {
  return withGitWorktreeWrite(reviewed.state.identity, async () => {
    const current = await reviewGitWorktree(reviewed.state.identity);
    const { identity, registration, operations } = current.state;
    if (!paths.length || !message.trim()) throw new Error("Select files and enter a commit message.");
    if (!registration.branchRef || operations.length || current.files.some((item) => item.change.kind === "unmerged")) {
      throw new Error("A checked-out local branch with no active Git operation is required to commit selected files.");
    }
    const old = reviewed.state.registration;
    const selected = [...new Set(paths)].map((path) => {
      const before = reviewed.files.find((item) => item.change.path === path);
      const now = current.files.find((item) => item.change.path === path);
      if (!before || !now || before.unavailable || now.unavailable || !matches(before.change, now.change)
        || reviewFingerprint(before) !== reviewFingerprint(now)) {
        throw new Error(`"${path}" changed or is unavailable. Refresh the review before committing.`);
      }
      return before;
    });
    if (old.head !== registration.head || old.branchRef !== registration.branchRef) {
      throw new Error("The checked-out branch or HEAD changed. Refresh the review before committing.");
    }
    const versions = [...new Map(selected.flatMap(({ versions }) => versions.map((version) => [version.path, version] as const))).values()];
    const writePaths = versions.map(({ path }) => path);
    const authorizeWrite = () => authorize(identity, writePaths);
    await authorizeWrite();
    try {
      const commit = await createSelectedCommit(current.state, versions, message.trim(), authorizeWrite);
      return { status: "committed", commit, review: await reviewGitWorktree(identity) };
    } catch (error) {
      return { status: "failed", error: error instanceof Error ? error.message : String(error), review: await reviewGitWorktree(identity) };
    }
  });
}
