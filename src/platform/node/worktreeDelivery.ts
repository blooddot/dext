import type { BigIntStats } from "node:fs";
import { copyFile, lstat, mkdtemp, open, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GitWorktreeIdentity } from "../../shared/contracts/worktree.js";
import { contentHash } from "./hash.js";
import {
  gitWorktreeBlob, gitWorktreeBlobs, gitWorktreeFile, readGitWorktree, runWorktreeGit, runWorktreeGitResult, withGitWorktreeWrite,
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

type TreeEntry = Pick<IndexEntry, "mode" | "oid">;
interface ReviewObjects {
  head: ReadonlyMap<string, TreeEntry>;
  index: ReadonlyMap<string, IndexEntry[]>;
  blobs: ReadonlyMap<string, Uint8Array>;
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

export type WorktreeReviewEntry = Pick<WorktreeReviewFile, "change" | "unavailable">;
type IndexOperation = "stage" | "unstage";

/** An installed index and its file list, with immutable Git objects loaded on demand. */
export interface WorktreeIndexReview {
  readonly state: GitWorktreeState;
  readonly files: readonly WorktreeReviewEntry[];
  loadFiles(entries: readonly WorktreeReviewEntry[], options?: {
    validate?: () => Promise<void>;
    indexOperation?: IndexOperation;
  }): Promise<WorktreeReviewFile[]>;
}

function matches(needle: GitWorktreeChange, entry: GitWorktreeChange): boolean {
  return needle.path === entry.path && needle.originalPath === entry.originalPath && needle.kind === entry.kind
    && needle.index === entry.index && needle.worktree === entry.worktree;
}

function parseIndexEntries(records: readonly string[]): IndexEntry[] {
  return records.map((record) => {
    const match = /^(\d+) ([\da-f]+) ([0-3])\t([^\0]+)$/u.exec(record);
    if (!match) throw new Error("Git returned an invalid index entry.");
    return { mode: match[1]!, oid: match[2]!, stage: Number(match[3]), path: match[4]! };
  });
}

async function readIndexEntries(root: string, paths: readonly string[], index?: string): Promise<IndexEntry[]> {
  const text = await runWorktreeGit(root, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...paths], undefined, index);
  return parseIndexEntries(text.split("\0").filter(Boolean));
}

async function indexVersions(root: string, path: string, index?: string): Promise<IndexEntry[]> {
  const entries = await readIndexEntries(root, [path], index);
  if (entries.some((entry) => entry.path !== path)) throw new Error(`Git returned an invalid index entry for "${path}".`);
  return entries;
}

async function readTreeEntries(root: string, commit: string | undefined, paths: readonly string[]): Promise<Map<string, TreeEntry>> {
  if (!commit) return new Map();
  const text = await runWorktreeGit(root, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", commit, "--", ...paths]);
  return new Map(text.split("\0").filter(Boolean).map((record) => {
    const match = /^(\d+) (?:blob|commit) ([\da-f]+)\t([^\0]+)$/u.exec(record);
    if (!match) throw new Error("Git returned an invalid tree entry.");
    return [match[3]!, { mode: match[1]!, oid: match[2]! }];
  }));
}

async function treeEntry(root: string, commit: string | undefined, path: string): Promise<TreeEntry | undefined> {
  const entries = await readTreeEntries(root, commit, [path]);
  if (entries.size && (entries.size !== 1 || !entries.has(path))) throw new Error(`Git returned an invalid tree entry for "${path}".`);
  return entries.get(path);
}

async function objectVersion(root: string, entry?: TreeEntry, blobs?: ReviewObjects["blobs"]): Promise<WorktreeFileVersion | undefined> {
  if (!entry) return undefined;
  const bytes = entry.mode === "160000" ? Buffer.from(`Submodule commit ${entry.oid}\n`) : blobs?.get(entry.oid) ?? await gitWorktreeBlob(root, entry.oid);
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

async function reviewFile(
  state: GitWorktreeState, change: GitWorktreeChange, includeCommitVersion: boolean,
  objects?: ReviewObjects, savedIndex?: ReviewObjects["index"]
): Promise<WorktreeReviewFile> {
  const root = state.identity.root;
  try {
    const versions = await Promise.all([...(change.originalPath ? [change.originalPath] : []), change.path].map(async (path) => {
      const [headEntry, indexEntries] = objects ? [objects.head.get(path), objects.index.get(path) ?? []] : await Promise.all([
        treeEntry(root, state.registration.head, path),
        savedIndex ? savedIndex.get(path) ?? [] : indexVersions(root, path)
      ]);
      const indexEntry = indexEntries.find((entry) => entry.stage === 0);
      // A regular file inherits symlink mode only from an existing index entry.
      const mode = indexEntry?.mode ?? (headEntry?.mode === "120000" ? undefined : headEntry?.mode);
      const [head, index, disk] = await Promise.all([
        objectVersion(root, headEntry, objects?.blobs), objectVersion(root, indexEntry, objects?.blobs), readWorkingVersion(state.identity, path, mode)
      ]);
      return { path, head, index, working: disk?.version,
        ...(includeCommitVersion ? await commitVersion(state, path, disk, indexEntry) : {}), indexEntries };
    }));
    return { change, versions, ...(change.kind === "unmerged" ? { unavailable: "Resolve the Git conflict before committing this file." } : {}) };
  } catch (error) {
    return { change, versions: [], unavailable: error instanceof Error ? error.message : String(error) };
  }
}

async function reviewObjects(state: GitWorktreeState, paths: ReadonlySet<string>, savedIndex?: ReviewObjects["index"]): Promise<ReviewObjects> {
  const { identity: { root }, registration: { head: commit } } = state;
  const [head, entries] = await Promise.all([
    readTreeEntries(root, commit, [...paths]),
    savedIndex ? [...paths].flatMap((path) => savedIndex.get(path) ?? []) : readIndexEntries(root, [...paths])
  ]);
  const index = new Map<string, IndexEntry[]>();
  for (const entry of entries) {
    if (!paths.has(entry.path)) throw new Error("Git returned index entries outside the review paths.");
    const versions = index.get(entry.path) ?? [];
    versions.push(entry);
    index.set(entry.path, versions);
  }
  if ([...head.keys()].some((path) => !paths.has(path))) throw new Error("Git returned tree entries outside the review paths.");
  const oids = new Set([...head.values(), ...entries.filter(({ stage }) => stage === 0)]
    .filter(({ mode }) => mode !== "160000").map(({ oid }) => oid));
  return { head, index, blobs: await gitWorktreeBlobs(root, [...oids]) };
}

async function reviewFilesInBatches(
  state: GitWorktreeState, requested: readonly GitWorktreeChange[] = state.changes, savedIndex?: ReviewObjects["index"]
): Promise<WorktreeReviewFile[]> {
  const files: WorktreeReviewFile[] = [];
  let changes: GitWorktreeChange[] = [];
  let paths = new Set<string>();
  let argumentLength = 0;
  const flush = async () => {
    // Fall back per file for unusual pathspecs, bad objects, or blobs exceeding Git's output buffer.
    const objects = await reviewObjects(state, paths, savedIndex).catch(() => undefined);
    if (objects) {
      files.push(...await Promise.all(changes.map((change) => reviewFile(state, change, false, objects))));
    } else {
      for (const change of changes) files.push(await reviewFile(state, change, false, undefined, savedIndex));
    }
    changes = [];
    paths = new Set();
    argumentLength = 0;
  };
  for (const change of requested) {
    const filePaths = change.originalPath ? [change.originalPath, change.path] : [change.path];
    const length = filePaths.reduce((total, path) => total + path.length * 2 + 3, 0);
    // Keep the argument list below Windows' command-line limit and bound simultaneous file reads.
    if (changes.length && (changes.length >= 32 || argumentLength + length > 8000)) await flush();
    changes.push(change);
    for (const path of filePaths) paths.add(path);
    argumentLength += length;
  }
  if (changes.length) await flush();
  return files;
}

export async function reviewGitWorktree(identity: GitWorktreeIdentity, includeCommitVersion = true): Promise<WorktreeReview> {
  const state = await readGitWorktree(identity);
  const files = includeCommitVersion ? [] : await reviewFilesInBatches(state);
  if (includeCommitVersion) {
    for (const change of state.changes) files.push(await reviewFile(state, change, true));
  }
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
  publish: (commit: string, tree: string, directory: string) => Promise<void>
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
    await publish(commit, tree, directory);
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
      const commit = await createSelectedCommit(current.state, versions, message.trim(), (value, _tree, directory) =>
        publishSelectedCommit(current.state, versions, join(directory, "updated-index"), value, authorizeWrite));
      return { status: "committed", commit, review: await reviewGitWorktree(identity) };
    } catch (error) {
      return { status: "failed", error: error instanceof Error ? error.message : String(error), review: await reviewGitWorktree(identity) };
    }
  });
}

export function isStagedWorktreeChange(change: GitWorktreeChange): boolean {
  return change.kind !== "untracked" && change.kind !== "unmerged" && change.index !== ".";
}

function assertIndexContext(reviewed: GitWorktreeState, live: GitWorktreeState): void {
  if (reviewed.registration.head !== live.registration.head || reviewed.registration.branchRef !== live.registration.branchRef
    || live.operations.length || live.changes.some(({ kind }) => kind === "unmerged")) {
    throw new Error("The branch, HEAD, or Git operation changed. Refresh Worktrees before retrying.");
  }
}

async function copyIndex(state: GitWorktreeState, path: string): Promise<void> {
  await copyFile(state.indexPath, path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

function indexChangePaths(change: GitWorktreeChange, direction: IndexOperation): string[] {
  return [change.path, ...((direction === "stage" ? change.worktree : change.index) === "R" && change.originalPath ? [change.originalPath] : [])];
}

async function reviewIndexFile(
  state: GitWorktreeState, change: GitWorktreeChange, direction: IndexOperation,
  index: ReadonlyMap<string, IndexEntry[]>, trackedPaths: ReadonlySet<string>
): Promise<WorktreeReviewFile> {
  try {
    const versions = await Promise.all(indexChangePaths(change, direction).map(async (path) => {
      const indexEntries = index.get(path) ?? [];
      if (direction === "unstage") {
        await gitWorktreeFile(state.identity, path);
        return { path, indexEntries };
      }
      const indexed = indexEntries.find(({ stage }) => stage === 0);
      const head = !indexed && trackedPaths.has(path) ? await treeEntry(state.identity.root, state.registration.head, path) : undefined;
      const mode = indexed?.mode ?? (head?.mode === "120000" ? undefined : head?.mode);
      return { path, indexEntries, working: await workingVersion(state.identity, path, mode) };
    }));
    return { change, versions };
  } catch (error) {
    return { change, versions: [], unavailable: error instanceof Error ? error.message : String(error) };
  }
}

function captureIndexReview(state: GitWorktreeState, records: readonly string[]): WorktreeIndexReview {
  const pathsOf = ({ path, originalPath }: GitWorktreeChange) => originalPath ? [originalPath, path] : [path];
  const changedPaths = new Set(state.changes.flatMap(pathsOf));
  const trackedPaths = new Set(state.changes.filter(({ kind }) => kind !== "untracked").flatMap(pathsOf));
  const index = new Map<string, IndexEntry[]>();
  for (const entry of parseIndexEntries(records.filter((record) => changedPaths.has(record.slice(record.indexOf("\t") + 1))))) {
    const versions = index.get(entry.path) ?? [];
    versions.push(entry);
    index.set(entry.path, versions);
  }
  const loaded = new Map<GitWorktreeChange, Promise<WorktreeReviewFile>>();
  return {
    state, files: state.changes.map((change) => ({ change })),
    async loadFiles(entries, { validate, indexOperation } = {}) {
      const requested = [...new Set(entries.map(({ change }) => change))];
      const missing = requested.filter((change) => !loaded.has(change));
      if (indexOperation) {
        if (missing.length) await validate?.();
        const files: WorktreeReviewFile[] = [];
        for (const { change } of entries) {
          files.push(await (loaded.get(change) ?? reviewIndexFile(state, change, indexOperation, index, trackedPaths)));
        }
        return files;
      }
      if (missing.length) {
        const pending = (async () => {
          await validate?.();
          return reviewFilesInBatches(state, missing, index);
        })();
        missing.forEach((change, i) => {
          loaded.set(change, pending.then((files) => files[i]!).catch((error: unknown) => {
            loaded.delete(change);
            throw error;
          }));
        });
      }
      return Promise.all(entries.map(({ change }) => loaded.get(change)!));
    }
  };
}

export function changeWorktreeIndex(
  reviewed: WorktreeReview, selected: readonly WorktreeReviewFile[], direction: IndexOperation,
  authorize: (identity: GitWorktreeIdentity, paths: readonly string[]) => void | Promise<void>
): Promise<WorktreeIndexReview> {
  const { state } = reviewed;
  const { identity: { root, gitDir }, indexPath } = state;
  return withGitWorktreeWrite(state.identity, async () => {
    if (!selected.length) throw new Error("There are no eligible files in this section.");
    const paths = new Set(selected.flatMap(({ change }) => indexChangePaths(change, direction)));
    const lockPath = `${indexPath}.lock`;
    await authorize(state.identity, [...paths]);
    const directory = await mkdtemp(join(gitDir, "dext-stage-"));
    try {
      const lock = await open(lockPath, "wx");
      let installed = false;
      try {
        const readEntries = async (index?: string) =>
          (await runWorktreeGit(root, ["ls-files", "--stage", "-z"], undefined, index)).split("\0").filter(Boolean);
        const [live, original] = await Promise.all([readGitWorktree(state.identity), readEntries()]);
        assertIndexContext(state, live);
        const entryPath = (entry: string) => entry.slice(entry.indexOf("\t") + 1);
        const selectedEntries = new Map<string, string[]>();
        for (const entry of original) {
          const path = entryPath(entry);
          if (!paths.has(path)) continue;
          const list = selectedEntries.get(path) ?? [];
          list.push(entry);
          selectedEntries.set(path, list);
        }
        const versions = selected.flatMap((file) => file.versions.filter(({ path }) => paths.has(path)));
        const checkWorkingFiles = async () => {
          if (direction !== "stage") return;
          for (const version of versions) {
            if (fileVersion(await workingVersion(state.identity, version.path, version.working?.mode)) !== fileVersion(version.working)) {
              throw new Error(`"${version.path}" changed after review. Refresh Worktrees before retrying.`);
            }
          }
        };
        for (const file of selected) {
          const eligible = direction === "stage" ? file.change.kind === "untracked" || file.change.worktree !== "." : isStagedWorktreeChange(file.change);
          if (!eligible || file.unavailable || !live.changes.some((change) => matches(file.change, change))) {
            throw new Error(`"${file.change.path}" changed or is unavailable. Refresh Worktrees before retrying.`);
          }
        }
        for (const version of versions) {
          const expected = version.indexEntries.map(({ mode, oid, stage, path }) => `${mode} ${oid} ${stage}\t${path}`).join("\0");
          if ((selectedEntries.get(version.path) ?? []).join("\0") !== expected) {
            throw new Error(`The index entry for "${version.path}" changed after review.`);
          }
        }
        await checkWorkingFiles();
        const temporaryIndex = join(directory, "index");
        await copyIndex(state, temporaryIndex);
        const command = direction === "stage" ? ["add", "-A"] : ["reset", "-q"];
        await runWorktreeGit(root, ["-c", "core.splitIndex=false", "-c", "hook.post-index-change.enabled=false", "--literal-pathspecs",
          ...command, "--pathspec-from-file=-", "--pathspec-file-nul"], [...paths].join("\0") + "\0", temporaryIndex);
        const unselected = (entries: readonly string[]) => entries.filter((entry) => !paths.has(entryPath(entry))).join("\0");
        await checkWorkingFiles();
        const [updated, next] = await Promise.allSettled([readEntries(temporaryIndex), readGitWorktree(state.identity, temporaryIndex)]);
        if (updated.status === "rejected") throw updated.reason;
        if (next.status === "rejected") throw next.reason;
        if (unselected(updated.value) !== unselected(original)) throw new Error("The operation would change files outside the selected paths.");
        assertIndexContext(state, next.value);
        const captured = captureIndexReview(next.value, updated.value);
        await lock.writeFile(await readFile(temporaryIndex));
        await lock.close();
        await rename(lockPath, indexPath);
        installed = true;
        return captured;
      } finally {
        await lock.close();
        if (!installed) await rm(lockPath, { force: true });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

/** Commit the reviewed index tree while retaining the live index and working-file contents. */
export function commitStagedWorktree(
  reviewed: WorktreeReview, message: string, authorize: (identity: GitWorktreeIdentity) => void | Promise<void>
): Promise<string> {
  const { state } = reviewed;
  const { identity, registration: { branchRef, head }, indexPath } = state;
  return withGitWorktreeWrite(identity, async () => {
    const staged = reviewed.files.filter(({ change }) => isStagedWorktreeChange(change));
    if (!branchRef || !staged.length || !message.trim()) throw new Error("Check out a branch, stage files, and enter a commit message.");
    if (staged.some(({ unavailable }) => unavailable)) throw new Error("Some staged files could not be reviewed. Refresh Worktrees before committing.");
    assertIndexContext(state, await readGitWorktree(identity));
    const versions = [...new Map(staged.flatMap(({ change, versions }) => versions
      .filter(({ path }) => path === change.path || change.index === "R")
      .map((version) => [version.path, { ...version, commit: version.index, commitOid: version.indexEntries.find(({ stage }) => stage === 0)?.oid }] as const)
    )).values()];
    await authorize(identity);
    return createSelectedCommit(state, versions, message.trim(), async (commit, tree, directory) => {
      await authorize(identity);
      const lock = await open(`${indexPath}.lock`, "wx");
      try {
        assertIndexContext(state, await readGitWorktree(identity));
        const index = join(directory, "live-index");
        await copyIndex(state, index);
        if ((await runWorktreeGit(identity.root, ["write-tree"], undefined, index)).trim() !== tree) {
          throw new Error("Staged changes changed after review. Refresh Worktrees before committing.");
        }
        await runWorktreeGit(identity.root, ["update-ref", "-m", "commit: Dext staged files", branchRef, commit, head ?? "0".repeat(commit.length)]);
      } finally {
        await lock.close();
        await rm(`${indexPath}.lock`, { force: true });
      }
    });
  });
}
