import { execFile } from "node:child_process";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { GitWorktreeIdentity, GitWorktreeOrigin } from "../../shared/contracts/worktree.js";
import { insideRealRoot, insideRoot } from "./insideRoot.js";

const exec = promisify(execFile);
const repositoryEnvironment = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_CONFIG",
  "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_DIR", "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX",
  "GIT_QUARANTINE_PATH", "GIT_REPLACE_REF_BASE", "GIT_SHALLOW_FILE", "GIT_WORK_TREE"
]);

/** Use Git's cwd discovery even when the extension was launched from a Git hook. */
async function worktreeGit(cwd: string, args: readonly string[], input?: string | Uint8Array, indexPath?: string): Promise<Buffer> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !repositoryEnvironment.has(key.toUpperCase()))
  );
  if (indexPath !== undefined) env.GIT_INDEX_FILE = indexPath;
  const pending = exec("git", [
    "--no-optional-locks", "-c", "core.fsmonitor=false", ...args
  ], {
    cwd, env, encoding: "buffer", windowsHide: true, maxBuffer: 32 * 1024 * 1024
  });
  if (input !== undefined) {
    pending.child.stdin?.on("error", () => {}); // Git's exit status carries the diagnostic if stdin closes first.
    pending.child.stdin?.end(input);
  }
  const result = await pending;
  return result.stdout;
}

export async function runWorktreeGit(cwd: string, args: readonly string[], input?: string | Uint8Array, indexPath?: string): Promise<string> {
  return (await worktreeGit(cwd, args, input, indexPath)).toString("utf8");
}

/** Commands such as merge-tree and merge-base use exit 1 for an ordinary result. */
export async function runWorktreeGitResult(cwd: string, args: readonly string[], input?: string): Promise<{ ok: boolean; stdout: string }> {
  try {
    return { ok: true, stdout: await runWorktreeGit(cwd, args, input) };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1 && "stdout" in error && Buffer.isBuffer(error.stdout)) {
      return { ok: false, stdout: error.stdout.toString("utf8") };
    }
    throw error;
  }
}

/** A missing path in a verified tree is the empty side of a file addition. */
export async function gitWorktreeTreeFile(root: string, commit: string, path: string): Promise<Uint8Array | undefined> {
  const entry = await runWorktreeGit(root, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", commit, "--", path]);
  if (!entry) return new Uint8Array();
  const gitlink = /^160000 commit ([0-9a-f]+)\t/u.exec(entry)?.[1];
  if (gitlink) return Buffer.from(`Submodule commit ${gitlink}\n`);
  const blob = /^(?:100644|100755|120000) blob ([0-9a-f]+)\t/u.exec(entry)?.[1];
  return blob ? gitWorktreeBlob(root, blob) : undefined;
}

export function gitWorktreeBlob(root: string, oid: string): Promise<Buffer> {
  return worktreeGit(root, ["cat-file", "blob", oid]);
}

export async function gitWorktreeBlobs(root: string, oids: readonly string[]): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  if (!oids.length) return blobs;
  const batch = await worktreeGit(root, ["cat-file", "--batch"], oids.join("\n") + "\n");
  let offset = 0;
  for (const oid of oids) {
    const newline = batch.indexOf(10, offset);
    const header = newline === -1 ? undefined : /^([\da-f]+) blob (\d+)$/u.exec(batch.toString("ascii", offset, newline));
    const size = Number(header?.[2]);
    const end = newline + 1 + size;
    if (header?.[1] !== oid || !Number.isSafeInteger(size) || batch[end] !== 10) {
      throw new Error("Git returned an invalid blob batch.");
    }
    blobs.set(oid, batch.subarray(newline + 1, end));
    offset = end + 1;
  }
  if (offset !== batch.length) throw new Error("Git returned extra data in the blob batch.");
  return blobs;
}

function outputLine(stdout: string): string {
  return stdout.replace(/\n$/, "");
}

export interface GitWorktreeRegistration {
  readonly root: string;
  readonly head?: string | undefined;
  readonly branchRef?: string | undefined;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly locked?: string | undefined;
  readonly prunable?: string | undefined;
}

export interface GitWorktreeChange {
  readonly path: string;
  readonly originalPath?: string | undefined;
  readonly index: string;
  readonly worktree: string;
  readonly kind: "tracked" | "renamed" | "unmerged" | "untracked";
}

const operationMarkers = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "apply"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["sequencer", "sequencer"],
  ["BISECT_START", "bisect"]
] as const;

type Operation = (typeof operationMarkers)[number][1];

export interface GitWorktreeState {
  readonly identity: GitWorktreeIdentity;
  readonly registration: GitWorktreeRegistration;
  readonly indexPath: string;
  readonly changes: readonly GitWorktreeChange[];
  readonly operations: readonly Operation[];
}

function samePath(a: string, b: string): boolean {
  return relative(a, b) === "";
}

async function directory(path: string): Promise<{ path: string; fileId: string | undefined }> {
  const canonical = await realpath(path);
  const info = await stat(canonical, { bigint: true });
  if (!info.isDirectory()) throw new Error(`Expected a Git directory at "${path}".`);
  const fileId = info.ino === 0n ? undefined : `${info.dev}:${info.ino}:${info.birthtimeNs}`;
  return { path: canonical, fileId };
}

async function registrations(cwd: string): Promise<GitWorktreeRegistration[]> {
  const output = await runWorktreeGit(cwd, ["worktree", "list", "--porcelain", "-z"]);
  return output.split("\0\0").filter(Boolean).map((record) => {
    const attributes = new Map(record.split("\0").map((field) => {
      const separator = field.indexOf(" ");
      return separator < 0 ? [field, ""] : [field.slice(0, separator), field.slice(separator + 1)];
    }));
    const root = attributes.get("worktree");
    if (!root || !isAbsolute(root)) throw new Error("Git returned an invalid worktree registration.");
    const head = attributes.get("HEAD");
    return {
      root,
      head: head && !/^0+$/.test(head) ? head : undefined,
      branchRef: attributes.get("branch"),
      detached: attributes.has("detached"),
      bare: attributes.has("bare"),
      locked: attributes.get("locked"),
      prunable: attributes.get("prunable")
    };
  });
}

async function gitPath(cwd: string, ...args: string[]): Promise<string> {
  return outputLine(await runWorktreeGit(cwd, ["rev-parse", "--path-format=absolute", ...args]));
}

async function gitPaths(cwd: string, ...queries: readonly string[][]): Promise<string[]> {
  const paths = (await gitPath(cwd, ...queries.flat())).split("\n");
  if (paths.length === queries.length && paths.every((path) => isAbsolute(path))) return paths;
  return Promise.all(queries.map((query) => gitPath(cwd, ...query)));
}

const identityQueries = [["--show-toplevel"], ["--git-common-dir"], ["--git-dir"]];

async function identityFromPaths(paths: readonly string[]): Promise<GitWorktreeIdentity> {
  const [root, commonDir, gitDir] = await Promise.all([directory(paths[0]!), directory(paths[1]!), directory(paths[2]!)]);
  return {
    root: root.path, commonDir: commonDir.path, gitDir: gitDir.path,
    rootFileId: root.fileId, gitDirFileId: gitDir.fileId
  };
}

async function identityAt(cwd: string): Promise<GitWorktreeIdentity> {
  return identityFromPaths(await gitPaths(cwd, ...identityQueries));
}

/** Discover registrations from the host's known workspace, including stale entries. */
export async function listGitWorktrees(cwd: string): Promise<GitWorktreeRegistration[]> {
  return registrations(cwd);
}

async function locateGitWorktree(known: GitWorktreeIdentity, candidate?: string, registered?: GitWorktreeRegistration[]): Promise<{
  identity: GitWorktreeIdentity;
  registration: GitWorktreeRegistration;
  list: GitWorktreeRegistration[];
}> {
  const root = candidate === undefined ? known.root : (await directory(candidate)).path;
  const list = registered ?? await registrations(known.root);
  const registration = list.find((item) => samePath(item.root, root));
  if (!registration || registration.bare || registration.prunable !== undefined) {
    throw new Error(`Git worktree "${root}" is not registered as an available working directory in this repository.`);
  }
  const actual = samePath(root, known.root) ? known : await identityAt(root);
  if (!samePath(actual.root, root) || !samePath(actual.commonDir, known.commonDir)) {
    throw new Error(`Git worktree "${root}" belongs to a different repository or has moved.`);
  }
  if (!samePath(actual.gitDir, actual.commonDir)) {
    const backlink = outputLine(await readFile(join(actual.gitDir, "gitdir"), "utf8"));
    if (!backlink || !samePath(resolve(actual.gitDir, backlink), join(root, ".git"))) {
      throw new Error(`Git worktree "${root}" does not match its Git registration.`);
    }
  }
  return { identity: actual, registration, list };
}

/** Resolve a candidate only through the known repository's registrations. */
export async function identifyGitWorktree(cwd: string, candidate?: string): Promise<GitWorktreeIdentity> {
  return (await locateGitWorktree(await identityAt(cwd), candidate)).identity;
}

async function locateExpectedWorktree(expected: GitWorktreeIdentity, known?: GitWorktreeIdentity, registered?: GitWorktreeRegistration[]) {
  const located = await locateGitWorktree(known ?? await identityAt(expected.root), undefined, registered);
  const actual = located.identity;
  if (!samePath(expected.root, actual.root) || !samePath(expected.gitDir, actual.gitDir)
    || !samePath(expected.commonDir, actual.commonDir)
    || (expected.rootFileId && expected.rootFileId !== actual.rootFileId)
    || (expected.gitDirFileId && expected.gitDirFileId !== actual.gitDirFileId)) {
    throw new Error(`Git worktree "${expected.root}" has moved or been replaced.`);
  }
  return located;
}

export async function revalidateGitWorktree(expected: GitWorktreeIdentity): Promise<GitWorktreeIdentity> {
  const [known, registered] = await Promise.all([identityAt(expected.root), registrations(expected.root)]);
  return (await locateExpectedWorktree(expected, known, registered)).identity;
}

/** Resolve ordinary working files while keeping Git administration paths private. */
export async function gitWorktreeFile(identity: GitWorktreeIdentity, path: string): Promise<string> {
  const segments = path.split("/");
  const invalid = segments.some((segment) => !segment || segment === "." || segment === ".."
    || segment.toLowerCase() === ".git" || segment.includes("\0")
    || (process.platform === "win32" && /[\\:<>|"*?]|[. ]$/u.test(segment)));
  const candidate = join(identity.root, ...segments);
  const within = !invalid && insideRoot(identity.root, candidate, { allowRoot: false })
    && await insideRealRoot(identity.root, candidate, { allowRoot: false });
  if (!within || await insideRealRoot(identity.gitDir, candidate)
    || await insideRealRoot(identity.commonDir, candidate)) {
    throw new Error(`Path "${path}" is outside the working files of "${identity.root}".`);
  }
  return candidate;
}

function parseChanges(stdout: string): GitWorktreeChange[] {
  const entries = stdout.split("\0");
  const changes: GitWorktreeChange[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.startsWith("? ")) {
      changes.push({ kind: "untracked", path: entry.slice(2), index: "?", worktree: "?" });
      continue;
    }
    const type = entry[0];
    if (type !== "1" && type !== "2" && type !== "u") {
      throw new Error("Git returned an invalid worktree status.");
    }
    const kind = type === "1" ? "tracked" : type === "2" ? "renamed" : "unmerged";
    const pattern = {
      "1": /^1 (..)(?: [^ ]+){6} (.*)$/su,
      "2": /^2 (..)(?: [^ ]+){7} (.*)$/su,
      u: /^u (..)(?: [^ ]+){8} (.*)$/su
    }[type];
    const [, xy, path] = pattern.exec(entry) ?? [];
    const originalPath = type === "2" ? entries[++i] : undefined;
    if (!xy || !path || (type === "2" && !originalPath)) throw new Error("Git returned an invalid status path.");
    changes.push({ kind, path, originalPath, index: xy.charAt(0), worktree: xy.charAt(1) });
  }
  return changes;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function readGitWorktree(expected: GitWorktreeIdentity, reviewIndex?: string): Promise<GitWorktreeState> {
  const [paths, registered] = await Promise.all([
    gitPaths(expected.root, ...identityQueries, ["--git-path", "index"], ...operationMarkers.map(([marker]) => ["--git-path", marker])),
    registrations(expected.root)
  ]);
  const { identity, registration } = await locateExpectedWorktree(expected, await identityFromPaths(paths), registered);
  const { root } = identity;
  const [, , , indexPath, ...markers] = paths;
  const [status, operations] = await Promise.all([
    runWorktreeGit(root, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--renames"], undefined, reviewIndex),
    Promise.all(operationMarkers.map(async ([, operation], index) =>
      await pathExists(markers[index]!) ? [operation] : []))
  ]);
  return { identity, registration, changes: parseChanges(status), indexPath: indexPath!, operations: operations.flat() };
}

export type WorktreeStartPoint =
  | { readonly kind: "head" }
  | { readonly kind: "branch"; readonly ref: string }
  | { readonly kind: "commit"; readonly revision: string };

export interface WorktreeCreationRequest {
  readonly branch: string;
  readonly directory: string;
  readonly start: WorktreeStartPoint;
}

export class WorktreeCreationError extends Error {
  constructor(message: string, readonly available: GitWorktreeOrigin | undefined, cause: unknown) {
    super(message, { cause });
  }
}

const writeQueues = new Map<string, Promise<void>>();
const activeWorktreeWrites = new Set<string>();

export function gitWorktreeWriteInProgress(identity: GitWorktreeIdentity): boolean {
  return [...activeWorktreeWrites].some((root) => samePath(identity.root, root));
}

export async function withGitWorktreeWrite<T>(
  identity: GitWorktreeIdentity, write: () => Promise<T>, additionalWorktrees: readonly GitWorktreeIdentity[] = []
): Promise<T> {
  const previous = writeQueues.get(identity.commonDir) ?? Promise.resolve();
  const operation = previous.then(async () => {
    const roots = [identity, ...additionalWorktrees].map((worktree) => worktree.root);
    for (const root of roots) activeWorktreeWrites.add(root);
    try {
      return await write();
    } finally {
      for (const root of roots) activeWorktreeWrites.delete(root);
    }
  });
  const settled = operation.then(() => undefined, () => undefined);
  writeQueues.set(identity.commonDir, settled);
  try {
    return await operation;
  } finally {
    if (writeQueues.get(identity.commonDir) === settled) writeQueues.delete(identity.commonDir);
  }
}

export async function gitWorktreeMergeHeads(identity: GitWorktreeIdentity): Promise<string[]> {
  const path = await gitPath(identity.root, "--git-path", "MERGE_HEAD");
  return readFile(path, "utf8").then((text) => text.split(/\r?\n/u).filter(Boolean), (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function localBranchRef(cwd: string, branch: string): Promise<string> {
  const ref = branch.startsWith("refs/heads/") ? branch : `refs/heads/${branch}`;
  await runWorktreeGit(cwd, ["check-ref-format", ref]);
  return ref;
}

async function creationDirectory(path: string, source: GitWorktreeIdentity): Promise<string> {
  if (!isAbsolute(path)) throw new Error("Choose an absolute local directory for the new worktree.");
  const normalized = resolve(path);
  const parent = await realpath(dirname(normalized));
  const target = join(parent, basename(normalized));
  if (insideRoot(source.commonDir, target) || insideRoot(source.gitDir, target)
    || insideRoot(target, source.root) || insideRoot(source.root, target)) {
    throw new Error("Choose a separate directory outside the source worktree and Git administration.");
  }
  try {
    const existing = await lstat(target);
    if (!existing.isDirectory() || existing.isSymbolicLink()) {
      throw new Error(`Worktree destination "${target}" is occupied.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return target;
}

/** Caller authorizes the destination and rechecks the current workspace before Git writes. */
export async function createGitWorktree(
  source: GitWorktreeIdentity,
  request: WorktreeCreationRequest,
  authorize: () => void
): Promise<GitWorktreeOrigin> {
  return withGitWorktreeWrite(source, async () => {
    const { identity: { root }, registration: current, list } = await locateExpectedWorktree(source);
    const branchRef = await localBranchRef(root, request.branch);
    const branch = branchRef.slice("refs/heads/".length);
    const destination = await creationDirectory(request.directory, source);
    const start = request.start;
    const sourceBranchRef = start.kind === "branch" ? await localBranchRef(root, start.ref)
      : start.kind === "head" ? current.branchRef : undefined;
    const revision = start.kind === "branch" ? sourceBranchRef
      : start.kind === "head" ? current.head : start.revision;
    if (!revision) throw new Error("Choose a starting commit. The selected worktree has no HEAD commit.");
    const sourceHead = outputLine(await runWorktreeGit(root, [
      "rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`
    ]));
    const inspect = async (): Promise<GitWorktreeOrigin> => {
      const { identity, registration } = await locateGitWorktree(await identityAt(root), destination);
      if (registration.branchRef !== branchRef || registration.head !== sourceHead) {
        throw new Error("The worktree does not match the requested branch and starting commit.");
      }
      return { identity, branchRef, sourceHead, sourceBranchRef };
    };
    if (list.some((item) => !item.bare && (insideRoot(item.root, destination) || insideRoot(destination, item.root)))) {
      throw new Error(`Worktree destination "${destination}" overlaps a registered worktree.`);
    }
    authorize();
    try {
      await runWorktreeGit(root, ["worktree", "add", "-b", branch, "--", destination, sourceHead]);
      return await inspect();
    } catch (error) {
      const available = await inspect().catch(() => undefined);
      const reason = error instanceof Error ? error.message.trim() : String(error);
      throw new WorktreeCreationError(
        available ? `Git registered the worktree at "${destination}", but creation did not finish: ${reason}` : reason,
        available, error
      );
    }
  });
}
