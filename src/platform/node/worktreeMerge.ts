import { lstat, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import type { GitWorktreeIdentity, WorktreeCommit, WorktreeFileDelta } from "../../shared/contracts/worktree.js";
import { contentHash } from "./hash.js";
import { workingVersion } from "./worktreeDelivery.js";
import {
  gitWorktreeMergeHeads, identifyGitWorktree, listGitWorktrees, readGitWorktree, revalidateGitWorktree, runWorktreeGit, runWorktreeGitResult, withGitWorktreeWrite,
  type GitWorktreeRegistration, type GitWorktreeState
} from "./worktreeGit.js";

export interface LocalMergeBranch {
  readonly ref: string;
  readonly head: string;
  readonly registration?: GitWorktreeRegistration;
}

export interface WorktreeMergeConflict {
  readonly path: string;
  readonly types: readonly string[];
}

interface MergeSide {
  readonly head: string;
  readonly branchRef: string;
  readonly state?: GitWorktreeState;
  readonly fingerprint?: string;
}

export interface WorktreeMergeIntent {
  readonly id: string;
  readonly direction: "delivery" | "repair";
  readonly task: { readonly identity: GitWorktreeIdentity; readonly ref: string; readonly head: string };
  readonly target: { readonly identity?: GitWorktreeIdentity; readonly ref: string; readonly head: string };
  readonly startedAt: number;
}

export interface WorktreeMergeReceipt {
  readonly intent: WorktreeMergeIntent;
  readonly status: "merged" | "conflict" | "pending" | "failed" | "aborted";
  readonly resultHead?: string;
  readonly diagnostic?: string;
}

export interface WorktreeMergeHost {
  authorize(intent: WorktreeMergeIntent): Promise<void>;
  writeIntent(intent: WorktreeMergeIntent): Promise<void>;
  writeReceipt(receipt: WorktreeMergeReceipt): Promise<void>;
}

export interface WorktreeMergePreview {
  readonly source: MergeSide & { readonly state: GitWorktreeState };
  readonly target: MergeSide;
  readonly kind: "up-to-date" | "fast-forward" | "merge";
  readonly tree: string;
  readonly commits: readonly WorktreeCommit[];
  readonly files: readonly WorktreeFileDelta[];
  readonly conflicts: readonly WorktreeMergeConflict[];
  readonly blocked?: string;
}

const objectId = /^[\da-f]{40}(?:[\da-f]{24})?$/u;

export async function localMergeBranches(identity: GitWorktreeIdentity): Promise<LocalMergeBranch[]> {
  return readLocalBranches((await revalidateGitWorktree(identity)).root);
}

async function readLocalBranches(root: string): Promise<LocalMergeBranch[]> {
  const [registrations, output] = await Promise.all([
    listGitWorktrees(root), runWorktreeGit(root, ["for-each-ref", "--format=%(objectname)%09%(refname)", "refs/heads"])
  ]);
  return output.split("\n").filter(Boolean).map((line) => {
    const [head, ref] = line.split("\t");
    if (!head || !objectId.test(head) || !ref?.startsWith("refs/heads/")) throw new Error("Git returned an invalid local branch.");
    const registration = registrations.find((item) => item.branchRef === ref && !item.bare && item.prunable === undefined);
    return { ref, head, ...(registration ? { registration } : {}) };
  });
}

async function fingerprint(state: GitWorktreeState): Promise<string> {
  const index = await readFile(state.indexPath).then(contentHash, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  const dirty = [];
  for (const change of state.changes) {
    const paths = [];
    for (const path of new Set([change.path, ...(change.originalPath ? [change.originalPath] : [])])) {
      try {
        const version = await workingVersion(state.identity, path);
        paths.push([path, version?.mode, version && contentHash(version.bytes)]);
      } catch (error) {
        paths.push([path, error instanceof Error ? error.message : String(error)]);
      }
    }
    dirty.push([change, paths]);
  }
  return contentHash(JSON.stringify([state.identity, state.registration, state.operations, index, dirty]));
}

function parseMergeTree(output: string, conflicted: boolean): { tree: string; conflicts: WorktreeMergeConflict[] } {
  const fields = output.split("\0");
  const tree = fields.shift()?.trim();
  if (!tree || !objectId.test(tree)) throw new Error("Git did not return a merge result tree.");
  if (!conflicted) return { tree, conflicts: [] };
  const conflicts = new Map<string, Set<string>>();
  let index = 0;
  while (fields[index]) {
    const path = /^\d+ [\da-f]+ [123]\t([\s\S]+)$/u.exec(fields[index++]!)?.[1];
    if (!path) throw new Error("Git returned an invalid conflict stage.");
    if (!conflicts.has(path)) conflicts.set(path, new Set());
  }
  index++;
  while (fields[index]) {
    const count = Number(fields[index++]);
    if (!Number.isSafeInteger(count) || count < 0 || index + count + 1 >= fields.length) {
      throw new Error("Git returned an invalid conflict description.");
    }
    const paths = fields.slice(index, index + count);
    index += count;
    const type = fields[index++]!;
    index++; // Git's prose diagnostic is ancillary to the type and paths.
    if (!type.startsWith("CONFLICT")) continue;
    for (const path of paths) {
      if (!conflicts.has(path)) conflicts.set(path, new Set());
      conflicts.get(path)!.add(type);
    }
  }
  if (!conflicts.size) throw new Error("Git reported a conflict without affected paths.");
  return { tree, conflicts: [...conflicts].map(([path, kinds]) => ({ path, types: [...kinds] })) };
}

export async function mergeWorktreeTrees(root: string, ours: string, theirs: string): Promise<{
  tree: string; conflicts: WorktreeMergeConflict[];
}> {
  const result = await runWorktreeGitResult(root, ["merge-tree", "--write-tree", "--messages", "-z", ours, theirs]);
  return parseMergeTree(result.stdout, !result.ok);
}

export async function mergeWorktreeChecked(
  root: string, head: string, incoming: string, flags: readonly string[], fastForwardTree?: string
): Promise<void> {
  // Older ort checkouts ignore --no-overwrite-ignore, so check paths the
  // simulated merge would add before asking Git to update the worktree.
  const tree = fastForwardTree ?? (await mergeWorktreeTrees(root, "HEAD", incoming)).tree;
  const added = (await runWorktreeGit(root, ["diff", "--no-renames", "--name-only", "--diff-filter=A", "-z", head, tree, "--"]))
    .split("\0").filter(Boolean);
  const existing = new Map<string, boolean>();
  for (const path of added) {
    let prefix = "";
    for (const part of path.split("/")) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const stat = await lstat(join(root, prefix)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!stat) break;
      if (!stat.isDirectory() || prefix === path) {
        existing.set(prefix, stat.isDirectory());
        break;
      }
    }
  }
  if (existing.size) {
    const { stdout } = await runWorktreeGitResult(root, ["check-ignore", "-z", "--stdin"], `${[...existing.keys()].join("\0")}\0`);
    const blocked = (path: string): never => { throw new Error(`The merge would overwrite the ignored local path "${path}".`); };
    if (stdout) blocked(stdout.split("\0")[0]!);
    for (const [path, directory] of existing) {
      if (!directory) continue;
      const ignored = await runWorktreeGit(root, ["--literal-pathspecs", "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", path]);
      if (ignored) blocked(ignored.split("\0")[0]!);
    }
  }
  await runWorktreeGit(root, ["merge", ...flags, "--no-edit", "--no-autostash", "--no-overwrite-ignore", incoming]);
}

function parseFileDelta(output: string): WorktreeFileDelta[] {
  const entries = output.split("\0");
  const files: WorktreeFileDelta[] = [];
  for (let index = 0; entries[index];) {
    const status = entries[index++]!;
    const path = entries[index++];
    if (!path) throw new Error("Git returned a merge change without a path.");
    if (status.startsWith("R") || status.startsWith("C")) {
      const renamed = entries[index++];
      if (!renamed) throw new Error("Git returned a rename without its new path.");
      files.push({ status, path: renamed, originalPath: path });
    } else {
      files.push({ status, path });
    }
  }
  return files;
}

export async function worktreeBranchDistance(root: string, source: string, target: string): Promise<{ ahead: number; behind: number }> {
  if (source === target) return { ahead: 0, behind: 0 };
  const output = await runWorktreeGit(root, ["rev-list", "--left-right", "--count", `${source}...${target}`, "--"]);
  const [ahead, behind] = output.trim().split(/\s+/u).map(Number);
  if (ahead === undefined || behind === undefined || !Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind)) {
    throw new Error("Git returned an invalid branch comparison.");
  }
  return { ahead, behind };
}

export async function worktreeBranchCommits(root: string, source: string, target: string) {
  const output = await runWorktreeGit(root, ["log", "--left-right", "--format=%m%x00%H%x00%s", "-z", `${source}...${target}`, "--"]);
  const fields = output.split("\0");
  const sourceOnly: WorktreeCommit[] = [];
  const targetOnly: WorktreeCommit[] = [];
  for (let index = 0; fields[index]; index += 3) {
    const [side, oid, subject] = fields.slice(index, index + 3);
    if ((side !== "<" && side !== ">") || !oid || !objectId.test(oid) || subject === undefined) {
      throw new Error("Git returned an invalid branch commit.");
    }
    (side === "<" ? sourceOnly : targetOnly).push({ oid, subject });
  }
  return { sourceOnly, targetOnly };
}

export async function worktreeCommitDelta(root: string, oid: string): Promise<{ parent?: string; files: WorktreeFileDelta[] }> {
  const parents = (await runWorktreeGit(root, ["rev-list", "--parents", "-n", "1", oid, "--"])).trim().split(" ");
  const parent = parents[1];
  const output = await runWorktreeGit(root, [
    "diff-tree", "--no-commit-id", "-r", "-z", "--name-status", "--find-renames",
    ...(parent ? [parent, oid] : ["--root", oid]), "--"
  ]);
  return { ...(parent ? { parent } : {}), files: parseFileDelta(output) };
}

function targetReason(target?: GitWorktreeState): string | undefined {
  if (!target) return "Check out the target branch in an available worktree before merging.";
  const path = target.identity.root;
  if (target.operations.length) return `The target worktree "${path}" has a Git operation in progress.`;
  if (target.changes.length) return `The target worktree "${path}" has local changes.`;
  return undefined;
}

export async function previewWorktreeMerge(sourceIdentity: GitWorktreeIdentity, targetRef: string): Promise<WorktreeMergePreview> {
  const sourceState = await readGitWorktree(sourceIdentity);
  const { root } = sourceState.identity;
  const { head: sourceHead, branchRef: sourceRef } = sourceState.registration;
  if (!sourceHead || !sourceRef) throw new Error("Check out a source branch with a commit before reviewing a merge.");
  if (sourceRef === targetRef) throw new Error("Choose a different local branch as the merge target.");
  const targetBranch = (await readLocalBranches(root)).find((branch) => branch.ref === targetRef);
  if (!targetBranch) throw new Error("The selected local target branch is unavailable.");
  const targetState = targetBranch.registration
    ? await readGitWorktree(await identifyGitWorktree(root, targetBranch.registration.root)) : undefined;
  if (targetState && (targetState.registration.head !== targetBranch.head || targetState.registration.branchRef !== targetRef)) {
    throw new Error("The target worktree changed while building the preview. Refresh the preview.");
  }
  const targetHead = targetBranch.head;
  const [sourceFingerprint, targetFingerprint, included, incoming] = await Promise.all([
    fingerprint(sourceState), targetState && fingerprint(targetState),
    runWorktreeGitResult(root, ["merge-base", "--is-ancestor", sourceHead, targetHead]),
    runWorktreeGitResult(root, ["merge-base", "--is-ancestor", targetHead, sourceHead])
  ]);
  const kind = included.ok ? "up-to-date" : incoming.ok ? "fast-forward" : "merge";
  const { tree, conflicts } = kind === "merge" ? await mergeWorktreeTrees(root, targetHead, sourceHead) : {
    tree: (await runWorktreeGit(root, ["rev-parse", `${kind === "fast-forward" ? sourceHead : targetHead}^{tree}`])).trim(), conflicts: []
  };
  const [commitOutput, deltaOutput, sourceNow, targetNow] = await Promise.all([
    runWorktreeGit(root, ["log", "--format=%H%x00%s", "-z", `${targetHead}..${sourceHead}`, "--"]),
    runWorktreeGit(root, ["diff", "--name-status", "-z", "--find-renames", targetHead, tree, "--"]),
    readGitWorktree(sourceState.identity), readLocalBranches(root)
  ]);
  const currentTarget = targetNow.find((branch) => branch.ref === targetRef);
  if (sourceNow.registration.head !== sourceHead || sourceNow.registration.branchRef !== sourceRef || currentTarget?.head !== targetHead
    || relative(currentTarget.registration?.root ?? root, targetBranch.registration?.root ?? root) !== "") {
    throw new Error("A branch or checkout changed while building the preview. Refresh the preview.");
  }
  const fields = commitOutput.split("\0");
  const commits = [];
  for (let index = 0; fields[index]; index += 2) commits.push({ oid: fields[index]!, subject: fields[index + 1] ?? "" });
  const blocked = sourceState.operations.length ? `The source worktree "${root}" has a Git operation in progress.` : targetReason(targetState);
  return {
    source: { head: sourceHead, branchRef: sourceRef, state: sourceState, fingerprint: sourceFingerprint },
    target: { head: targetHead, branchRef: targetRef, ...(targetState ? { state: targetState, fingerprint: targetFingerprint! } : {}) },
    kind, tree, commits, files: parseFileDelta(deltaOutput), conflicts, ...(blocked ? { blocked } : {})
  };
}

export function sameWorktreeMergePreview(previous: WorktreeMergePreview, current: WorktreeMergePreview): boolean {
  return previous.source.head === current.source.head && previous.source.branchRef === current.source.branchRef
    && previous.target.head === current.target.head && previous.target.branchRef === current.target.branchRef
    && previous.source.fingerprint === current.source.fingerprint && previous.target.fingerprint === current.target.fingerprint
    && previous.tree === current.tree && JSON.stringify(previous.conflicts) === JSON.stringify(current.conflicts);
}

export async function gitCommitIncluded(root: string, commit: string, head: string): Promise<boolean> {
  if (!objectId.test(commit) || !objectId.test(head)) return false;
  return (await runWorktreeGitResult(root, ["merge-base", "--is-ancestor", commit, head])).ok;
}

/** An exact first-parent result is stronger evidence than current ancestry alone. */
export async function recoverWorktreeMergeResult(
  root: string, intent: WorktreeMergeIntent, currentHead: string, receipt?: WorktreeMergeReceipt
): Promise<{ included: boolean; resultHead?: string }> {
  const ours = intent.direction === "delivery" ? intent.target.head : intent.task.head;
  const theirs = intent.direction === "delivery" ? intent.task.head : intent.target.head;
  if (!await gitCommitIncluded(root, theirs, currentHead).catch(() => false)) return { included: false };
  if (!objectId.test(ours) || receipt?.status === "aborted") return { included: true };
  if (!await gitCommitIncluded(root, ours, currentHead).catch(() => false)) return { included: true };
  const fastForward = intent.direction === "delivery" && await gitCommitIncluded(root, ours, theirs).catch(() => false);
  const output = await runWorktreeGit(root, ["rev-list", "--first-parent", "--parents", currentHead, `^${ours}`]);
  const entries = output.split("\n").filter(Boolean).map((line) => line.trim().split(" "));
  const verified = entries.find(([commit, ...parents]) => fastForward ? commit === theirs : parents.length === 2 && parents[0] === ours && parents[1] === theirs)?.[0];
  if (!verified || (receipt?.resultHead && receipt.resultHead !== verified)) return { included: true };
  return { included: true, resultHead: verified };
}

export function worktreeMergeIntent(preview: WorktreeMergePreview, direction: WorktreeMergeIntent["direction"]): WorktreeMergeIntent {
  return {
    id: randomUUID(), direction, startedAt: Date.now(),
    task: { identity: preview.source.state.identity, ref: preview.source.branchRef, head: preview.source.head },
    target: { ref: preview.target.branchRef, head: preview.target.head,
      ...(preview.target.state ? { identity: preview.target.state.identity } : {}) }
  };
}

export async function recheckWorktreeMerge(preview: WorktreeMergePreview, requireCleanTarget = false): Promise<void> {
  const [source, target] = await Promise.all([
    readGitWorktree(preview.source.state.identity),
    preview.target.state ? readGitWorktree(preview.target.state.identity) : undefined
  ]);
  if (requireCleanTarget) {
    const blocked = targetReason(target);
    if (blocked) throw new Error(blocked);
  }
  if (source.operations.length) throw new Error(`The source worktree "${source.identity.root}" has a Git operation in progress.`);
  if (!target && (await runWorktreeGit(source.identity.root, ["show-ref", "--verify", "--hash", preview.target.branchRef])).trim() !== preview.target.head) {
    throw new Error("The target branch changed after the preview. Refresh the preview and confirm again.");
  }
  const [sourceFingerprint, targetFingerprint] = await Promise.all([fingerprint(source), target && fingerprint(target)]);
  if (sourceFingerprint !== preview.source.fingerprint || targetFingerprint !== preview.target.fingerprint) {
    throw new Error("The merge preview has changed. Refresh the preview and confirm again.");
  }
}

/** The caller only invokes this after the user has confirmed the pinned preview. */
export async function deliverWorktreeMerge(preview: WorktreeMergePreview, host: WorktreeMergeHost): Promise<WorktreeMergeReceipt> {
  const target = preview.target.state?.identity;
  if (!target) throw new Error(preview.blocked ?? "Check out the target branch before merging.");
  return withGitWorktreeWrite(preview.source.state.identity, async () => {
    await recheckWorktreeMerge(preview, true);
    if (preview.kind === "up-to-date") throw new Error("The target branch already contains the source commit.");
    const intent = worktreeMergeIntent(preview, "delivery");
    await host.authorize(intent);
    await host.writeIntent(intent);
    await recheckWorktreeMerge(preview, true);
    await host.authorize(intent);
    let diagnostic: string | undefined;
    try {
      const fastForward = preview.kind === "fast-forward";
      await mergeWorktreeChecked(target.root, intent.target.head, intent.task.head,
        [fastForward ? "--ff-only" : "--ff"], fastForward ? preview.tree : undefined);
    } catch (error) {
      diagnostic = error instanceof Error ? error.message : String(error);
    }
    const state = await readGitWorktree(target);
    const heads = await gitWorktreeMergeHeads(target);
    const head = state.registration.head;
    const expectedRef = state.registration.branchRef === intent.target.ref;
    const conflict = expectedRef && head === intent.target.head && heads.length === 1 && heads[0] === intent.task.head;
    const merged = expectedRef && heads.length === 0 && head !== undefined && (preview.kind === "fast-forward"
      ? head === intent.task.head
      : (await runWorktreeGit(target.root, ["rev-list", "--parents", "-n", "1", head])).trim().split(" ").slice(1).join(" ")
        === `${intent.target.head} ${intent.task.head}`);
    const receipt: WorktreeMergeReceipt = {
      intent, status: merged ? "merged" : conflict ? "conflict" : "failed",
      ...(merged && head ? { resultHead: head } : {}),
      ...(diagnostic ? { diagnostic } : !merged ? { diagnostic: "Git did not leave a verified result on the selected target branch." } : {})
    };
    await host.writeReceipt(receipt);
    return receipt;
  }, [target]);
}
