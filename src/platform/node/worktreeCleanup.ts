import { lstat } from "node:fs/promises";
import { relative } from "node:path";
import type { GitWorktreeIdentity } from "../../shared/contracts/worktree.js";
import { gitCommitIncluded, localMergeBranches, type LocalMergeBranch } from "./worktreeMerge.js";
import { listGitWorktrees, readGitWorktree, revalidateGitWorktree, runWorktreeGit, withGitWorktreeWrite } from "./worktreeGit.js";

export interface WorktreeRemoval {
  readonly identity: GitWorktreeIdentity;
  readonly branchRef?: string;
  readonly head?: string;
  readonly targetRef?: string;
  readonly deliveryWarning?: "pending" | "target-unavailable";
}

export interface WorktreeBranchDeletion {
  readonly branchRef: string;
  readonly head: string;
  readonly targetRef: string;
  readonly targetHead: string;
}

export async function worktreeRemoval(
  anchor: GitWorktreeIdentity, identity: GitWorktreeIdentity, targetRef: string | undefined, authorize: () => Promise<void>
): Promise<WorktreeRemoval> {
  const live = await revalidateGitWorktree(anchor);
  if (relative(live.commonDir, identity.commonDir)) throw new Error("The worktree belongs to a different repository.");
  const state = await readGitWorktree(identity);
  const { registration, operations, changes } = state;
  if (!relative(identity.gitDir, identity.commonDir)) throw new Error("The main worktree cannot be removed.");
  if (registration.locked !== undefined) throw new Error(`Worktree "${identity.root}" is locked by Git.`);
  if (operations.length) throw new Error(`Worktree "${identity.root}" has a Git operation in progress.`);
  if (changes.length) throw new Error(`Worktree "${identity.root}" contains local changes.`);
  await authorize();
  const { branchRef, head } = registration;
  if (registration.detached && head) {
    const refs = await runWorktreeGit(live.root, ["for-each-ref", `--contains=${head}`, "--format=%(refname)", "refs/heads"]);
    if (!refs.trim()) throw new Error("The detached HEAD is not protected by any local branch.");
  }
  let deliveryWarning: WorktreeRemoval["deliveryWarning"];
  if (targetRef && head) {
    const target = (await localMergeBranches(live)).find((branch) => branch.ref === targetRef);
    if (!target) deliveryWarning = "target-unavailable";
    else if (!await gitCommitIncluded(live.root, head, target.head)) deliveryWarning = "pending";
  }
  return { identity: state.identity, ...(branchRef ? { branchRef } : {}), ...(head ? { head } : {}),
    ...(targetRef ? { targetRef } : {}), ...(deliveryWarning ? { deliveryWarning } : {}) };
}

export async function removeGitWorktree(
  anchor: GitWorktreeIdentity, expected: WorktreeRemoval, authorize: () => Promise<void>
): Promise<void> {
  await withGitWorktreeWrite(expected.identity, async () => {
    const current = await worktreeRemoval(anchor, expected.identity, undefined, authorize);
    if (expected.branchRef !== current.branchRef || expected.head !== current.head) throw new Error("The worktree changed after review. Confirm removal again.");
    await authorize();
    await runWorktreeGit(anchor.root, ["worktree", "remove", "--", current.identity.root]);
    if ((await listGitWorktrees(anchor.root)).some((item) => !relative(item.root, current.identity.root))) throw new Error("Git still lists the worktree after removal.");
    const exists = await lstat(current.identity.root).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (exists) throw new Error(`Git removed its registration, but the directory still exists at "${current.identity.root}".`);
  });
}

function getBranch(branches: readonly LocalMergeBranch[], ref: string): LocalMergeBranch {
  const branch = branches.find((candidate) => candidate.ref === ref);
  if (!branch) throw new Error(`Local branch ${ref} is unavailable.`);
  return branch;
}

export async function worktreeBranchDeletion(anchor: GitWorktreeIdentity, branchRef: string, targetRef: string): Promise<WorktreeBranchDeletion> {
  if (branchRef === targetRef) throw new Error("Select a different delivery target before deleting a branch.");
  const branches = await localMergeBranches(anchor);
  const branch = getBranch(branches, branchRef);
  const target = getBranch(branches, targetRef);
  if ((await listGitWorktrees(anchor.root)).some((entry) => entry.branchRef === branchRef)) {
    throw new Error("The branch is still checked out in a worktree.");
  }
  if (!await gitCommitIncluded(anchor.root, branch.head, target.head)) throw new Error(`The delivery target ${targetRef} does not contain the branch's current commit.`);
  return { branchRef, head: branch.head, targetRef, targetHead: target.head };
}

export async function deleteWorktreeBranch(anchor: GitWorktreeIdentity, expected: WorktreeBranchDeletion, authorize: () => Promise<void>): Promise<void> {
  await withGitWorktreeWrite(anchor, async () => {
    await authorize();
    const current = await worktreeBranchDeletion(anchor, expected.branchRef, expected.targetRef);
    if (expected.head !== current.head || expected.targetHead !== current.targetHead) throw new Error("The branch changed after review. Confirm deletion again.");
    await authorize();
    await runWorktreeGit(anchor.root, ["update-ref", "--stdin"],
      `verify ${current.targetRef} ${current.targetHead}\ndelete ${current.branchRef} ${current.head}\n`);
    if ((await localMergeBranches(anchor)).some(({ ref }) => ref === current.branchRef)) throw new Error("Git still lists the branch after deletion.");
  });
}
