import { workingVersion, type WorktreeFileVersion } from "./worktreeDelivery.js";
import { gitWorktreeBlob, gitWorktreeMergeHeads, readGitWorktree, runWorktreeGit, withGitWorktreeWrite, type GitWorktreeState } from "./worktreeGit.js";
import {
  mergeWorktreeChecked, mergeWorktreeTrees, recheckWorktreeMerge, worktreeMergeIntent,
  type WorktreeMergeHost, type WorktreeMergeIntent, type WorktreeMergePreview, type WorktreeMergeReceipt
} from "./worktreeMerge.js";

const MAX_REPAIR_BYTES = 256 * 1024;

export interface WorktreeConflictStage {
  readonly stage: 1 | 2 | 3;
  readonly path: string;
  readonly mode: string;
  readonly oid: string;
  readonly text?: string | undefined;
  readonly size?: number | undefined;
}

export interface WorktreeConflictFile {
  readonly path: string;
  readonly status: string;
  readonly types: readonly string[];
  readonly stages: readonly WorktreeConflictStage[];
  readonly working?: WorktreeFileVersion | undefined;
  readonly workingText?: string | undefined;
  readonly manualReason?: string | undefined;
}

export interface WorktreeConflictScene {
  readonly intent: WorktreeMergeIntent;
  readonly state: GitWorktreeState;
  readonly files: readonly WorktreeConflictFile[];
  readonly index: string;
  readonly newResolutionPaths?: readonly string[];
}

export function worktreeMergeSite(intent: WorktreeMergeIntent) {
  const ours = intent.direction === "repair" ? intent.task : intent.target;
  const theirs = intent.direction === "repair" ? intent.target : intent.task;
  return { ours, theirs };
}

function textFile(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0) || bytes.length > MAX_REPAIR_BYTES) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return undefined; }
}

function regularFile(mode: string): boolean {
  return mode === "100644" || mode === "100755";
}

async function loadStage(root: string, entry: string): Promise<WorktreeConflictStage> {
  const match = /^(\d+) ([\da-f]+) ([123])\t([\s\S]+)$/u.exec(entry);
  if (!match) throw new Error("Git returned an invalid unmerged index entry.");
  const mode = match[1]!;
  const oid = match[2]!;
  const stage = Number(match[3]) as WorktreeConflictStage["stage"];
  const path = match[4]!;
  if (!regularFile(mode)) return { stage, path, mode, oid };
  const size = Number((await runWorktreeGit(root, ["cat-file", "-s", oid])).trim());
  const text = size <= MAX_REPAIR_BYTES ? textFile(await gitWorktreeBlob(root, oid)) : undefined;
  return { stage, path, mode, oid, text, size };
}

async function conflictFiles(state: GitWorktreeState, intent: WorktreeMergeIntent): Promise<WorktreeConflictFile[]> {
  const { root } = state.identity;
  const { ours, theirs } = worktreeMergeSite(intent);
  const raw = await runWorktreeGit(root, ["ls-files", "--unmerged", "-z"]);
  if (!raw) return [];
  const predicted = await mergeWorktreeTrees(root, ours.head, theirs.head).catch(() => undefined);
  const groups = new Map<string, WorktreeConflictStage[]>();
  for (const entry of raw.split("\0").filter(Boolean)) {
    const stage = await loadStage(root, entry);
    const group = groups.get(stage.path) ?? [];
    groups.set(stage.path, group);
    group.push(stage);
  }
  return Promise.all([...groups].map(async ([path, stages]) => {
    const change = state.changes.find((item) => item.path === path);
    const types = predicted?.conflicts.find((conflict) => conflict.path === path)?.types ?? [];
    const working = await workingVersion(state.identity, path).catch(() => undefined);
    const workingText = working && regularFile(working.mode) ? textFile(working.bytes) : undefined;
    const manualReason = stages.some((stage) => stage.text === undefined) || (working && workingText === undefined)
      ? "Use manual resolution for binary, large, or non-text versions."
      : !stages.some((stage) => stage.stage === 2) || !stages.some((stage) => stage.stage === 3) || types.some((type) => /rename/iu.test(type))
        ? "Use manual resolution for a deletion or rename conflict."
        : workingText === undefined ? "Open this path in the worktree and resolve it manually." : undefined;
    return { path, status: `${change?.index ?? "U"}${change?.worktree ?? "U"}`, types, stages, working, workingText, manualReason };
  }));
}

export async function readWorktreeConflict(intent: WorktreeMergeIntent): Promise<WorktreeConflictScene | undefined> {
  const { ours, theirs } = worktreeMergeSite(intent);
  if (!ours.identity) return undefined;
  const state = await readGitWorktree(ours.identity);
  const heads = await gitWorktreeMergeHeads(ours.identity);
  if (!state.operations.includes("merge") || heads.length !== 1 || heads[0] !== theirs.head
    || state.registration.head !== ours.head || state.registration.branchRef !== ours.ref) return undefined;
  const index = await runWorktreeGit(ours.identity.root, ["ls-files", "--stage", "-z"]);
  const files = await conflictFiles(state, intent);
  const newResolutionPaths = files.length ? [] : (await mergeIndexPaths(state.identity.root, ours.head, theirs.head)).newResolutionPaths;
  if (index !== await runWorktreeGit(ours.identity.root, ["ls-files", "--stage", "-z"])) throw new Error("The Git index changed while reading the merge. Refresh the worktree.");
  return { intent, state, files, index, newResolutionPaths };
}

export async function beginWorktreeRepair(preview: WorktreeMergePreview, host: WorktreeMergeHost): Promise<{
  receipt: WorktreeMergeReceipt; scene?: WorktreeConflictScene;
}> {
  const identity = preview.source.state.identity;
  return withGitWorktreeWrite(identity, async () => {
    if (!preview.conflicts.length) throw new Error("Preview a merge with conflicts before starting task worktree repair.");
    await recheckWorktreeMerge(preview);
    if (preview.source.state.changes.length) throw new Error(`Commit or set aside local changes in task worktree "${identity.root}" before repair.`);
    const intent = worktreeMergeIntent(preview, "repair");
    await host.authorize(intent);
    await host.writeIntent(intent);
    await recheckWorktreeMerge(preview);
    await host.authorize(intent);
    let diagnostic: string | undefined;
    try {
      await mergeWorktreeChecked(identity.root, intent.task.head, intent.target.head, ["--no-ff", "--no-commit"]);
    } catch (error) {
      diagnostic = error instanceof Error ? error.message : String(error);
    }
    const scene = await readWorktreeConflict(intent);
    const receipt: WorktreeMergeReceipt = {
      intent, status: scene ? scene.files.length ? "conflict" : "pending" : "failed",
      ...(diagnostic ? { diagnostic } : !scene ? { diagnostic: "Git did not leave the expected merge in the task worktree." } : {})
    };
    await host.writeReceipt(receipt);
    return { receipt, ...(scene ? { scene } : {}) };
  });
}

function sameWorkingVersion(a?: WorktreeFileVersion, b?: WorktreeFileVersion): boolean {
  if (!a || !b) return a === b;
  return a.mode === b.mode && Buffer.compare(a.bytes, b.bytes) === 0;
}

export async function stageWorktreeResolution(
  reviewed: WorktreeConflictScene, path: string, authorize: (paths: readonly string[]) => Promise<void>
): Promise<WorktreeConflictScene> {
  const identity = reviewed.state.identity;
  return withGitWorktreeWrite(identity, async () => {
    const expected = reviewed.files.find((file) => file.path === path);
    if (!expected) throw new Error("Select a conflict file from the current merge.");
    await authorize([path]);
    const current = await readWorktreeConflict(reviewed.intent);
    const updated = current?.files.find((file) => file.path === path);
    if (!current || !updated || current.index !== reviewed.index || !sameWorkingVersion(expected.working, updated.working)) {
      throw new Error(`The reviewed resolution for "${path}" has changed. Refresh and review it before staging.`);
    }
    if (updated.workingText && /^(?:<{7,}(?: .*)?|={7,}|>{7,}(?: .*)?)\r?$/mu.test(updated.workingText)) {
      throw new Error(`Resolve the remaining conflict markers in "${path}" before staging.`);
    }
    await authorize([path]);
    await runWorktreeGit(identity.root, ["--literal-pathspecs", "add", "-A", "--", path]);
    const staged = await readWorktreeConflict(reviewed.intent);
    if (!staged || staged.files.some((file) => file.path === path)) throw new Error(`Git did not stage the reviewed resolution for "${path}".`);
    return staged;
  });
}

async function mergeIndexPaths(root: string, ours: string, theirs: string) {
  const expected = await mergeWorktreeTrees(root, ours, theirs);
  const [predicted, staged] = await Promise.all([
    runWorktreeGit(root, ["diff", "--no-renames", "--name-only", "-z", ours, expected.tree, "--"]),
    runWorktreeGit(root, ["diff", "--cached", "--no-renames", "--name-status", "-z", ours, "--"])
  ]);
  const expectedPaths = predicted.split("\0").filter(Boolean);
  const affected = new Set(expected.conflicts.map((file) => file.path));
  const allowed = new Set([...expectedPaths, ...affected]);
  const changes = new Map<string, string>();
  const entries = staged.split("\0");
  for (let i = 0; entries[i]; i += 2) changes.set(entries[i + 1]!, entries[i]!);
  const movedRename = expected.conflicts.some(({ path, types }) => changes.get(path) === "D" && types.some((type) => /rename/iu.test(type)));
  const newResolutionPaths = movedRename
    ? [...changes].filter(([path, status]) => status === "A" && !allowed.has(path)).map(([path]) => path)
    : [];
  return { expected, expectedPaths, affected, allowed, changes, newResolutionPaths };
}

async function verifyMergeIndex(scene: WorktreeConflictScene, approvedPaths: readonly string[]): Promise<void> {
  const { ours, theirs } = worktreeMergeSite(scene.intent);
  const { root } = scene.state.identity;
  const { expected, expectedPaths, affected, allowed, changes, newResolutionPaths } = await mergeIndexPaths(root, ours.head, theirs.head);
  if (approvedPaths.some((path) => !newResolutionPaths.includes(path))) {
    throw new Error("The confirmed rename resolution paths changed. Refresh the worktree.");
  }
  const other = [...changes.keys()].find((path) => !allowed.has(path) && !approvedPaths.includes(path));
  if (other && newResolutionPaths.includes(other)) {
    throw new Error(`Review and select the new resolution path "${other}", or unstage it if it is unrelated to the merge.`);
  }
  if (other) throw new Error(`The index contains a staged change unrelated to this merge: "${other}".`);
  for (const path of expectedPaths) {
    if (affected.has(path)) continue;
    const [actual, merged] = await Promise.all([
      runWorktreeGit(root, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", path]),
      runWorktreeGit(root, ["--literal-pathspecs", "ls-tree", "-z", expected.tree, "--", path])
    ]);
    const actualObject = /^(\d+) ([\da-f]+) 0\t/u.exec(actual)?.slice(1).join(" ");
    const expectedObject = /^(\d+) (?:blob|commit) ([\da-f]+)\t/u.exec(merged)?.slice(1).join(" ");
    if (actualObject !== expectedObject) throw new Error(`The staged version of "${path}" differs from the Git merge result.`);
  }
}

export async function finishWorktreeConflict(
  reviewed: WorktreeConflictScene, action: "continue" | "abort", host: Pick<WorktreeMergeHost, "authorize" | "writeReceipt">,
  approvedPaths: readonly string[] = []
): Promise<WorktreeMergeReceipt> {
  const { intent, state: { identity } } = reviewed;
  return withGitWorktreeWrite(identity, async () => {
    const { ours, theirs } = worktreeMergeSite(intent);
    await host.authorize(intent);
    const current = await readWorktreeConflict(intent);
    if (!current) throw new Error("The original Git merge is no longer in progress. Refresh the worktree.");
    if (action === "continue") {
      if (current.files.length) throw new Error(`Unresolved Git conflicts: ${current.files.map(({ path }) => path).join(", ")}.`);
      if (current.index !== reviewed.index) throw new Error("The merge index changed after review. Refresh before continuing.");
      await verifyMergeIndex(current, approvedPaths);
    }
    await host.authorize(intent);
    const finalIndex = await runWorktreeGit(identity.root, ["ls-files", "--stage", "-z"]);
    if (finalIndex !== current.index) throw new Error("The merge index changed. Refresh before continuing.");
    await runWorktreeGit(identity.root, action === "continue"
      ? ["-c", "core.editor=true", "merge", "--continue"] : ["merge", "--abort"]);
    const state = await readGitWorktree(identity);
    const head = state.registration.head;
    if (state.operations.includes("merge") || !head || state.registration.branchRef !== ours.ref) {
      throw new Error("Git did not finish the expected merge. Refresh the worktree to inspect the actual state.");
    }
    if (action === "continue") {
      const parents = (await runWorktreeGit(identity.root, ["rev-list", "--parents", "-n", "1", head])).trim().split(" ").slice(1);
      if (parents.join(" ") !== `${ours.head} ${theirs.head}`) throw new Error("Git left an unexpected merge commit. Inspect the worktree.");
    } else if (head !== ours.head) {
      throw new Error("Git aborted the merge but left a different HEAD. Inspect the worktree.");
    }
    const receipt: WorktreeMergeReceipt = { intent, status: action === "continue" ? "merged" : "aborted", ...(action === "continue" ? { resultHead: head } : {}) };
    await host.writeReceipt(receipt);
    return receipt;
  });
}
