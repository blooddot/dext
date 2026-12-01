import { contentHash } from "../../../platform/node/hash.js";
import { readWorktreeConflict, worktreeMergeSite, type WorktreeConflictScene } from "../../../platform/node/worktreeConflict.js";
import { workingVersion } from "../../../platform/node/worktreeDelivery.js";
import { gitWorktreeFile, gitWorktreeMergeHeads, readGitWorktree, runWorktreeGit, withGitWorktreeWrite } from "../../../platform/node/worktreeGit.js";
import type { ApplyResult, ExecutionMetadata, PatchResult } from "../../../shared/contracts/types.js";
import type { WorktreeRepairProposal } from "./worktreeRepairAgent.js";

interface WorktreePatchHost {
  authorize(paths: readonly string[]): Promise<void>;
  fileUri(path: string): string;
  apply(patch: PatchResult, metadata: Readonly<ExecutionMetadata>): Promise<ApplyResult>;
}

export async function applyWorktreeRepair(scene: WorktreeConflictScene, proposal: WorktreeRepairProposal, host: WorktreePatchHost) {
  const identity = scene.state.identity;
  return withGitWorktreeWrite(identity, async () => {
    const paths = proposal.edits.map((edit) => edit.path);
    if (new Set(paths).size !== paths.length) throw new Error("The repair proposed more than one edit for the same conflict file.");
    const changes = [];
    for (const edit of proposal.edits) {
      const file = await gitWorktreeFile(identity, edit.path);
      const before = scene.files.find((entry) => entry.path === edit.path);
      if (!before || before.manualReason || before.workingText !== edit.before) throw new Error(`The repair does not match the reviewed conflict file "${edit.path}".`);
      if (edit.before !== edit.after) changes.push({ uri: host.fileUri(file), before: edit.before, after: edit.after, contentHash: contentHash(edit.before) });
    }
    if (!changes.length) throw new Error("The Agent proposed no changes to the conflict files.");
    const validateWorktree = async () => {
      await host.authorize(paths);
      const { ours, theirs } = worktreeMergeSite(scene.intent);
      const [current, heads, index] = await Promise.all([readGitWorktree(identity), gitWorktreeMergeHeads(identity),
        runWorktreeGit(identity.root, ["ls-files", "--stage", "-z"])]);
      if (current.registration.branchRef !== ours.ref || current.registration.head !== ours.head
        || heads.length !== 1 || heads[0] !== theirs.head || index !== scene.index) {
        throw new Error("The Git merge or index changed while the Agent was running. Review the current merge.");
      }
      for (const edit of proposal.edits) {
        const before = scene.files.find((entry) => entry.path === edit.path)?.working;
        const after = await workingVersion(identity, edit.path);
        if (!before || !after || before.mode !== after.mode || Buffer.compare(before.bytes, after.bytes)) {
          throw new Error(`Worktree file "${edit.path}" changed while the Agent was running. Review the current merge.`);
        }
      }
    };
    await validateWorktree();
    const application = await host.apply({ kind: "patch", title: "Worktree Conflict Repair", changes }, {
      worktree: { identity }, validateWorktree, autoApplyPatch: false
    });
    const actual = await readWorktreeConflict(scene.intent);
    const files = proposal.edits.map((edit) => ({ path: edit.path, before: edit.before,
      after: actual?.files.find((file) => file.path === edit.path)?.workingText
    }));
    return { application, files, scene: actual };
  });
}
