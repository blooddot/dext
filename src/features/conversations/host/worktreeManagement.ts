import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { relative } from "node:path";
import { contentHash } from "../../../platform/node/hash.js";
import * as vscode from "vscode";
import { z } from "zod";
import { describeEditorTab, type EditorTabManager } from "../../../platform/editor-tabs/editorTabManager.js";
import { editorTabKey, EDITOR_TAB_VIEW_TYPES } from "../../../platform/editor-tabs/editorTabTypes.js";
import { gitWorktreeFile, gitWorktreeTreeFile, identifyGitWorktree, listGitWorktrees, readGitWorktree } from "../../../platform/node/worktreeGit.js";
import { commitWorktreeSelection, reviewGitWorktree, type WorktreeReview, type WorktreeReviewFile } from "../../../platform/node/worktreeDelivery.js";
import { deliverWorktreeMerge, gitCommitIncluded, localMergeBranches, previewWorktreeMerge, recoverWorktreeMergeResult, type LocalMergeBranch, type WorktreeMergePreview } from "../../../platform/node/worktreeMerge.js";
import { beginWorktreeRepair, finishWorktreeConflict, readWorktreeConflict, stageWorktreeResolution, worktreeMergeSite, type WorktreeConflictFile, type WorktreeConflictScene } from "../../../platform/node/worktreeConflict.js";
import { showMultiFileDiff, type DiffFile } from "../../../platform/vscode/multiFileDiff.js";
import type { GitWorktreeIdentity, WorktreeExecutionScope } from "../../../shared/contracts/worktree.js";
import type { DextHistorySummary } from "../contracts/history.js";
import { conversationTitle } from "../presentation/historyRender.js";
import { renderWorktreeManagement, type WorktreeManagementRow, type WorktreeReviewView } from "../presentation/worktreeManagement.js";
import type { WorktreeJournal } from "./worktreeJournal.js";
import type { WorktreeRepairProposal } from "./worktreeRepairAgent.js";
import { applyWorktreeRepair } from "./worktreeRepairPatch.js";
import { applyWorkspacePatch } from "../../../platform/vscode/patchHost.js";
import { deleteWorktreeBranch, removeGitWorktree, worktreeBranchDeletion, worktreeRemoval } from "../../../platform/node/worktreeCleanup.js";

export const WORKTREE_DIFF_SCHEME = "dext-worktree-diff";

const actionSchema = z.object({
  type: z.literal("worktreeAction"), revision: z.string().uuid(),
  action: z.enum(["refresh", "list", "folder", "resume", "changes", "review", "preview", "staged", "working", "selected", "commit", "mergeDiff", "merge", "repair", "resolve", "repairDiff", "conflictDiff", "mergeEditor", "stage", "continue", "abort", "remove", "delete"]),
  id: z.string().optional(), sessionId: z.string().min(1).max(128).optional(),
  target: z.string().optional(), files: z.array(z.string().regex(/^\d+$/u)).optional(), message: z.string().optional()
}).strict();

interface WorktreePage {
  anchor: WorktreeExecutionScope;
  revision: string;
  selected?: string | undefined;
  entries: Map<string, { identity: GitWorktreeIdentity | undefined; row: WorktreeManagementRow }>;
  target?: string | undefined;
  review?: WorktreeReview | undefined;
  preview?: WorktreeMergePreview | undefined;
  notice?: string | undefined;
  error?: string | undefined;
  repairSession?: string | undefined;
  scene?: WorktreeConflictScene | undefined;
  repairs?: { proposal: WorktreeRepairProposal; applied: Awaited<ReturnType<typeof applyWorktreeRepair>>; intentId: string } | undefined;
  deletionCandidates?: Map<string, { branchRef: string; targetRef: string }>;
  busy: boolean;
}

interface WorktreeManagementHost {
  validate(scope: WorktreeExecutionScope): Promise<void>;
  origin(identity: GitWorktreeIdentity): boolean;
  defaultTarget(identity: GitWorktreeIdentity): string | undefined;
  authorize(identity: GitWorktreeIdentity, options: { checkUnsaved: boolean; paths?: readonly string[] }): Promise<void>;
  authorizeRemoval(identity: GitWorktreeIdentity): Promise<void>;
  journal: WorktreeJournal;
  summaries(): readonly DextHistorySummary[];
  title(session: DextHistorySummary): string | undefined;
  resume(sessionId: string): Promise<void>;
  repair(sessionId: string, scene: WorktreeConflictScene): Promise<WorktreeRepairProposal>;
}

function sameIdentity(a: GitWorktreeIdentity | undefined, b: GitWorktreeIdentity): boolean {
  return Boolean(a && relative(a.root, b.root) === "" && relative(a.commonDir, b.commonDir) === ""
    && relative(a.gitDir, b.gitDir) === "" && a.gitDirFileId === b.gitDirFileId && a.rootFileId === b.rootFileId);
}

export class WorktreeManagement implements vscode.TextDocumentContentProvider {
  private readonly pages = new Map<string, WorktreePage>();
  private readonly diffContent = new Map<string, Map<string, string>>();

  constructor(private readonly editors: EditorTabManager, private readonly host: WorktreeManagementHost) {}

  async open(anchor: WorktreeExecutionScope, reviewRoot?: string, repairSession?: string): Promise<void> {
    await this.host.validate(anchor);
    const key = editorTabKey("worktrees", { scope: anchor.identity.commonDir });
    const page: WorktreePage = {
      anchor, revision: randomUUID(), entries: new Map(), busy: false,
      selected: reviewRoot, repairSession
    };
    this.pages.set(key, page);
    await this.refresh(key, page);
  }

  private async refresh(key: string, page: WorktreePage): Promise<void> {
    await this.host.validate(page.anchor);
    const { root } = page.anchor.identity;
    const registrations = await listGitWorktrees(root);
    const summaries = this.host.summaries();
    const branches = await localMergeBranches(page.anchor.identity);
    const data = await Promise.all(registrations.filter((item) => !item.bare).map(async (registration, index) => {
      const row: WorktreeManagementRow = {
        id: String(index), path: registration.root, branch: registration.branchRef?.replace(/^refs\/heads\//u, "") ?? "Detached HEAD",
        source: "External", status: "Clean", conversations: [], changedFiles: 0
      };
      try {
        const identity = await identifyGitWorktree(root, registration.root);
        const state = await readGitWorktree(identity);
        const conflicts = state.changes.filter((change) => change.kind === "unmerged").length;
        row.changedFiles = state.changes.length;
        row.source = this.host.origin(identity) ? "Created by Dext" : "External";
        row.status = [state.changes.length ? `${state.changes.length} changed ${state.changes.length === 1 ? "file" : "files"}` : "Clean",
          ...(conflicts ? [`${conflicts} unresolved conflicts`] : []),
          ...(state.operations.length ? [`Git operation: ${state.operations.join(", ")}`] : []),
          ...(registration.locked !== undefined ? ["Locked by Git"] : [])].join(" · ");
        const delivery = await this.deliveryStatus(identity, state.registration.branchRef, state.registration.head, branches);
        if (delivery) row.status += ` · ${delivery}`;
        const removalBlocked = !relative(identity.gitDir, identity.commonDir) ? "The main worktree cannot be removed."
          : registration.locked !== undefined ? "The worktree is locked by Git."
            : state.operations.length ? "The worktree has a Git operation in progress."
              : state.changes.length ? "The worktree contains local changes." : undefined;
        if (removalBlocked) row.removalBlocked = removalBlocked;
        else {
          try { await this.host.authorizeRemoval(identity); } catch (error) { row.removalBlocked = error instanceof Error ? error.message : String(error); }
        }
        row.conversations = summaries.filter((summary) => sameIdentity(summary.worktree?.identity, identity))
          .map((summary) => ({ id: summary.id, title: this.host.title(summary) ?? conversationTitle(summary) }));
        return { row, identity };
      } catch (error) {
        row.unavailable = error instanceof Error ? error.message : String(error);
        return { row, identity: undefined };
      }
    }));
    if (this.pages.get(key) !== page) return;
    page.entries = new Map(data.map((entry) => [entry.row.id, entry]));
    page.revision = randomUUID();
    const active = data.find(({ row }) => page.selected && relative(row.path, page.selected) === "");
    const review = active?.identity && await this.loadReview(page, active.identity, active.row);
    const removedBranches = active ? [] : await this.removedBranches(page, branches);
    if (this.pages.get(key) !== page) return;
    const panel = this.editors.open(describeEditorTab("worktrees", key, EDITOR_TAB_VIEW_TYPES.worktrees)).panel;
    panel.setHtml?.(renderWorktreeManagement({ revision: page.revision, repository: root, rows: data.map(({ row }) => row),
      ...(active ? { selected: active.row.id } : {}), ...(review ? { review } : {}), removedBranches,
      ...(page.error ? { error: page.error } : {}), ...(!review && page.notice ? { notice: page.notice } : {}) }));
  }

  private async removedBranches(page: WorktreePage, branches: readonly LocalMergeBranch[]) {
    const { commonDir, root } = page.anchor.identity;
    const candidates = new Map<string, string>();
    for (const { intent } of this.host.journal.entries(commonDir)) {
      if (intent.direction === "delivery") candidates.set(intent.task.ref, intent.target.ref);
    }
    for (const removal of this.host.journal.removals(commonDir)) {
      if (removal.branchRef && removal.targetRef) candidates.set(removal.branchRef, removal.targetRef);
    }
    page.deletionCandidates = new Map();
    const rows: { id: string; label: string; target: string; blocked?: string }[] = [];
    for (const branch of branches) {
      const targetRef = candidates.get(branch.ref);
      if (branch.registration || !targetRef || targetRef === branch.ref) continue;
      const target = branches.find(({ ref }) => ref === targetRef);
      const id = String(rows.length);
      const label = branch.ref.slice("refs/heads/".length);
      const blocked = !target ? "The selected delivery target no longer exists."
        : !await gitCommitIncluded(root, branch.head, target.head) ? "The delivery target does not contain this branch's current commit." : undefined;
      page.deletionCandidates.set(id, { branchRef: branch.ref, targetRef });
      rows.push({ id, label, target: targetRef.slice("refs/heads/".length), ...(blocked ? { blocked } : {}) });
    }
    return rows;
  }

  private async deliveryStatus(identity: GitWorktreeIdentity, ref: string | undefined, head: string | undefined, branches: readonly LocalMergeBranch[]): Promise<string | undefined> {
    if (!ref || !head) return undefined;
    const journal = [...this.host.journal.entries(identity.commonDir)].reverse();
    const latest = journal.find(({ intent }) => intent.task.ref === ref && sameIdentity(intent.task.identity, identity));
    const targetRef = this.host.journal.target(identity) ?? latest?.intent.target.ref ?? this.host.defaultTarget(identity);
    if (!targetRef) return undefined;
    const target = branches.find((branch) => branch.ref === targetRef);
    const label = targetRef.slice("refs/heads/".length);
    if (!target) return branches.length ? `Delivery target ${label} is unavailable` : undefined;
    if (!await gitCommitIncluded(identity.root, head, target.head)) return `Pending delivery to ${label}`;
    const entry = journal.find(({ intent }) => intent.direction === "delivery" && intent.task.ref === ref && intent.task.head === head
      && intent.target.ref === targetRef && sameIdentity(intent.task.identity, identity));
    const result = entry && await recoverWorktreeMergeResult(identity.root, entry.intent, target.head, entry.receipt);
    return result?.resultHead ? `Delivered to ${label} at ${result.resultHead.slice(0, 12)}` : `Included in ${label}; result commit unavailable`;
  }

  private async loadReview(page: WorktreePage, identity: GitWorktreeIdentity, row: WorktreeManagementRow): Promise<WorktreeReviewView | undefined> {
    page.review = undefined;
    page.preview = undefined;
    page.scene = undefined;
    try {
      const [review, allBranches] = await Promise.all([reviewGitWorktree(identity), localMergeBranches(identity)]);
      page.review = review;
      if (review.state.operations.includes("merge")) {
        for (const entry of [...this.host.journal.entries(identity.commonDir)].reverse()) {
          if (!sameIdentity(worktreeMergeSite(entry.intent).ours.identity, identity)) continue;
          const scene = await readWorktreeConflict(entry.intent);
          if (scene) { page.scene = scene; break; }
        }
      }
      if (!page.scene && !page.notice) {
        const entry = [...this.host.journal.entries(identity.commonDir)].reverse().find(({ intent }) => sameIdentity(worktreeMergeSite(intent).ours.identity, identity));
        if (entry && review.state.registration.head && review.state.registration.branchRef === worktreeMergeSite(entry.intent).ours.ref) {
          const recovered = await recoverWorktreeMergeResult(identity.root, entry.intent, review.state.registration.head, entry.receipt);
          page.notice = recovered.resultHead ? `Verified merge result ${recovered.resultHead}.`
            : recovered.included ? "The branch contains the merged commit. Result commit unavailable."
              : entry.receipt?.status === "aborted" ? "The merge was aborted." : "The recorded merge is no longer in progress.";
        }
      }
      const registration = review.state.registration;
      const branches = allBranches.filter(({ ref }) => ref !== registration.branchRef)
        .map(({ ref, registration }) => ({ ref, label: `${ref.slice("refs/heads/".length)}${registration ? ` · ${registration.root}` : " · Not checked out"}` }));
      const preferred = page.target ?? this.host.journal.target(identity) ?? this.host.defaultTarget(identity);
      page.target = branches.find(({ ref }) => ref === preferred)?.ref;
      if (!page.scene && page.target && registration.branchRef && registration.head) {
        try { page.preview = await previewWorktreeMerge(identity, page.target); } catch (error) {
          page.error ??= error instanceof Error ? error.message : String(error);
        }
      }
      const preview = page.preview;
      return {
        source: { branch: row.branch, path: identity.root, ...(registration.head ? { head: registration.head } : {}) }, branches,
        conversations: row.conversations,
        ...(page.repairSession || row.conversations.length === 1 ? { repairSession: page.repairSession ?? row.conversations[0]!.id } : {}),
        ...(page.scene?.intent.direction === "repair" ? { activeRepair: true } : {}),
        ...(page.scene ? { conflict: this.conflictView(page.scene) } : {}),
        ...(page.repairs?.intentId === page.scene?.intent.id && page.repairs ? {
          repairChanges: page.repairs.applied.files.some(({ after, before }) => after !== undefined && before !== after),
          checks: [
            ...(page.repairs.proposal.executedChecks ?? []).map(({ command, output }) => ({ command, output })),
            ...(page.repairs.proposal.checks ?? []).filter((check) => !page.repairs?.proposal.executedChecks?.some(({ command }) => command === check))
              .map((command) => ({ command }))
          ]
        } : {}),
        files: review.files.map(({ change, unavailable }, index) => ({
          id: String(index), label: change.originalPath ? `${change.originalPath} → ${change.path}` : change.path,
          status: change.kind === "untracked" ? "Untracked" : [
            ...(change.index !== "." ? [`Staged (${change.index})`] : []),
            ...(change.worktree !== "." ? [`Working tree (${change.worktree})`] : [])
          ].join(" · "), ...(unavailable ? { unavailable } : {})
        })),
        ...(page.notice ? { notice: page.notice } : {}), ...(page.target ? { target: page.target } : {}),
        ...(preview ? { preview: {
          ...(preview.target.state ? { path: preview.target.state.identity.root } : {}), head: preview.target.head,
          kind: { "up-to-date": "Already merged", "fast-forward": "Fast-forward", merge: "Merge commit" }[preview.kind],
          changes: preview.files.length, commits: preview.commits.map((commit) => `${commit.oid.slice(0, 12)} ${commit.subject}`),
          conflicts: preview.conflicts.map(({ path, types }) => `${path} ${types.join(", ")}`.trim()),
          ...(preview.source.state.operations.length || preview.source.state.changes.length ? {
            repairBlocked: "Finish the Git operation or set aside local changes in the task worktree before starting repair."
          } : {}),
          ...this.previewBlock(preview)
        } } : {})
      };
    } catch (error) {
      page.error = error instanceof Error ? error.message : String(error);
      return undefined;
    }
  }

  private previewBlock(preview: WorktreeMergePreview): { blocked?: string } {
    const blocked = preview.blocked ?? (preview.kind === "up-to-date" ? "The target branch already contains the source commit." : undefined)
      ?? (preview.conflicts.length ? "Resolve conflicts in the source worktree before merging into the target." : undefined);
    return blocked ? { blocked } : {};
  }

  private conflictView(scene: WorktreeConflictScene): NonNullable<WorktreeReviewView["conflict"]> {
    const { ours, theirs } = worktreeMergeSite(scene.intent);
    return {
      path: scene.state.identity.root, ours: `${ours.ref} (${ours.head})`, theirs: `${theirs.ref} (${theirs.head})`,
      staged: scene.state.changes.filter((change) => change.kind !== "unmerged" && change.kind !== "untracked" && change.index !== ".").length,
      newResolutionPaths: scene.newResolutionPaths ?? [],
      files: scene.files.map((file, index) => ({
        id: String(index), label: file.path, status: [file.status, ...file.types].join(" · "),
        stages: file.stages.map((stage) => `${["", "Base", "Current", "Incoming"][stage.stage]} ${stage.mode} ${stage.oid.slice(0, 12)}`).join(" · "),
        ...(file.manualReason ? { manual: file.manualReason } : {})
      }))
    };
  }

  async handleMessage(key: string, raw: unknown): Promise<void> {
    const parsed = actionSchema.safeParse(raw);
    const page = this.pages.get(key);
    if (!parsed.success || !page || !this.editors.has(key) || page.busy || parsed.data.revision !== page.revision) return;
    const { action, id, sessionId } = parsed.data;
    page.busy = true;
    try {
      await this.host.validate(page.anchor);
      page.error = undefined;
      if (action === "refresh" || action === "list") {
        if (action === "list") {
          page.selected = undefined;
          page.target = undefined;
          page.notice = undefined;
        }
        await this.refresh(key, page);
        return;
      }
      if (action === "delete") {
        await this.deleteBranch(key, page, id);
        return;
      }
      if (action !== "folder" && action !== "resume" && action !== "changes" && action !== "review" && action !== "remove") {
        await this.reviewAction(key, page, parsed.data);
        return;
      }
      const entry = id && page.entries.get(id);
      if (!entry || !entry.identity) throw new Error("This worktree is unavailable. Refresh the repository list.");
      await this.host.validate({ identity: entry.identity });
      if (this.pages.get(key) !== page) return;
      if (action === "folder") {
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(entry.identity.root), { forceNewWindow: true });
      } else if (action === "resume") {
        if (!sessionId || !this.host.summaries().some((summary) => summary.id === sessionId && sameIdentity(summary.worktree?.identity, entry.identity!))) {
          throw new Error("This conversation is no longer associated with the worktree.");
        }
        await this.host.resume(sessionId);
      } else if (action === "changes") {
        await this.viewChanges(entry.identity);
      } else if (action === "remove") {
        await this.removeWorktree(key, page, entry.identity);
      } else {
        page.selected = entry.identity.root;
        page.target = undefined;
        page.notice = undefined;
        page.repairSession = undefined;
        page.repairs = undefined;
        await this.refresh(key, page);
      }
    } catch (error) {
      this.editors.post(key, { type: "worktreeError", message: error instanceof Error ? error.message : String(error) });
    } finally {
      page.busy = false;
    }
  }

  private async removeWorktree(key: string, page: WorktreePage, identity: GitWorktreeIdentity): Promise<void> {
    const target = this.host.journal.target(identity) ?? this.host.defaultTarget(identity)
      ?? [...this.host.journal.entries(identity.commonDir)].reverse().find(({ intent }) => sameIdentity(intent.task.identity, identity))?.intent.target.ref;
    const authorize = () => this.host.authorizeRemoval(identity);
    const reviewed = await worktreeRemoval(page.anchor.identity, identity, target, authorize);
    const branch = reviewed.branchRef?.slice("refs/heads/".length);
    const targetBranch = reviewed.targetRef?.slice("refs/heads/".length);
    const details = [
      `The working directory "${identity.root}" will be permanently removed.`,
      ...(branch && reviewed.head ? [`The local branch "${branch}" and its commits will be kept.`]
        : reviewed.head ? ["A local branch will retain the checked-out commit."] : []),
      ...(reviewed.deliveryWarning === "pending" ? [`There are commits pending delivery to "${targetBranch}".`]
        : reviewed.deliveryWarning === "target-unavailable" ? [`The delivery target "${targetBranch}" is unavailable.`] : [])
    ];
    const confirmed = await vscode.window.showWarningMessage("Remove Worktree?", {
      modal: true, detail: details.join("\n\n")
    }, "Remove Worktree");
    if (confirmed !== "Remove Worktree" || this.pages.get(key) !== page || !this.editors.has(key)) return;
    await this.refreshAfterWrite(key, page, async () => {
      await removeGitWorktree(page.anchor.identity, reviewed, authorize);
      await this.host.journal.rememberRemoval(reviewed);
      page.selected = undefined;
      page.notice = `Removed worktree ${identity.root}.`;
    });
  }

  private async deleteBranch(key: string, page: WorktreePage, id?: string): Promise<void> {
    const candidate = id && page.deletionCandidates?.get(id);
    if (!candidate || page.selected) throw new Error("Select an unoccupied branch from the current worktree list.");
    const checked = await worktreeBranchDeletion(page.anchor.identity, candidate.branchRef, candidate.targetRef);
    const confirmed = await vscode.window.showWarningMessage("Delete Branch?", {
      modal: true, detail: `${checked.branchRef} (${checked.head})\nDelivered to ${checked.targetRef}`
    }, "Delete Branch");
    if (confirmed !== "Delete Branch" || this.pages.get(key) !== page || !this.editors.has(key)) return;
    await this.refreshAfterWrite(key, page, async () => {
      await deleteWorktreeBranch(page.anchor.identity, checked, () => this.host.validate(page.anchor));
      page.notice = `Deleted branch ${checked.branchRef}.`;
    });
  }

  private async reviewAction(key: string, page: WorktreePage, request: z.infer<typeof actionSchema>): Promise<void> {
    const review = page.review;
    if (!review) throw new Error("Open a worktree review before using this action.");
    const identity = review.state.identity;
    await this.host.validate({ identity });
    if (this.pages.get(key) !== page) return;
    if (request.action === "repairDiff") {
      const changes = page.repairs;
      if (!changes || changes.intentId !== page.scene?.intent.id) throw new Error("No saved changes from this worktree repair are available.");
      await this.openDiff("Worktree Repair Changes", changes.applied.files.filter(({ after, before }) => after !== undefined && before !== after)
        .map(({ path, before, after }) => ({ path, before: Buffer.from(before), after: Buffer.from(after!) })));
      return;
    }
    if (request.action === "conflictDiff" || request.action === "mergeEditor" || request.action === "stage" || request.action === "continue" || request.action === "abort") {
      await this.conflictAction(key, page, request.action, request.id, request.files);
      return;
    }
    if (request.action === "preview") {
      const target = (await localMergeBranches(identity)).find(({ ref }) => ref === request.target);
      if (!target || target.ref === review.state.registration.branchRef) throw new Error("Select a different local target branch.");
      page.target = target.ref;
      await this.host.journal.selectTarget(identity, target.ref);
      await this.refresh(key, page);
      return;
    }
    if (request.action === "staged" || request.action === "working" || request.action === "selected" || request.action === "commit") {
      const selected = request.action === "selected" || request.action === "commit"
        ? this.reviewSelection(review, request.files ?? []) : review.files;
      if (request.action !== "commit") {
        await this.viewReviewDiff(selected, request.action);
        return;
      }
      if (!request.message?.trim()) throw new Error("Enter a commit message.");
      const paths = selected.map(({ change }) => change.path);
      const choice = await vscode.window.showWarningMessage("Commit selected files?", {
        modal: true, detail: [identity.root, request.message.trim(), ...paths].join("\n")
      }, "Commit Selected Files");
      if (choice !== "Commit Selected Files" || this.pages.get(key) !== page || !this.editors.has(key)) return;
      await this.refreshAfterWrite(key, page, async () => {
        const result = await commitWorktreeSelection(review, paths, request.message!,
          (worktree, files) => this.host.authorize(worktree, { checkUnsaved: true, paths: files }));
        if (result.status === "failed") throw new Error(result.error);
        page.notice = `Committed ${result.commit}. ${result.review.files.length} files still have changes.`;
      });
      return;
    }
    if (request.action === "resolve") {
      const sessionId = request.sessionId;
      if (!sessionId || !this.host.summaries().some((summary) => summary.id === sessionId && sameIdentity(summary.worktree?.identity, identity))) {
        throw new Error("Select a conversation bound to the task worktree.");
      }
      page.repairSession = sessionId;
      if (page.scene?.intent.direction === "repair") {
        const active = page.scene;
        await this.refreshAfterWrite(key, page, async () => {
          const fresh = await readWorktreeConflict(active.intent);
          if (!fresh) throw new Error("The task merge changed. Refresh the worktree review.");
          await this.runRepair(page, sessionId, fresh);
        });
        return;
      }
    }
    const preview = page.preview;
    if (!preview || request.target !== preview.target.branchRef) throw new Error("Preview the selected target branch first.");
    if (request.action === "mergeDiff") {
      await this.viewMergeDiff(preview);
      return;
    }
    if (request.action === "repair" || request.action === "resolve") {
      if (!preview.conflicts.length) throw new Error("The preview does not contain any merge conflicts.");
      const confirmed = await vscode.window.showWarningMessage("Start a merge in the task worktree?", {
        modal: true, detail: `${preview.target.branchRef} (${preview.target.head})\n→ ${preview.source.branchRef}\n${identity.root}`
      }, "Start Task Merge");
      if (confirmed !== "Start Task Merge" || this.pages.get(key) !== page || !this.editors.has(key)) return;
      await this.refreshAfterWrite(key, page, async () => {
        const result = await beginWorktreeRepair(preview, {
          authorize: (intent) => this.host.authorize(intent.task.identity, { checkUnsaved: true }),
          writeIntent: (intent) => this.host.journal.writeIntent(intent),
          writeReceipt: (receipt) => this.host.journal.writeReceipt(receipt)
        });
        if (!result.scene) throw new Error(result.receipt.diagnostic);
        page.notice = `Merge started in ${identity.root}. ${result.scene.files.length} conflicted files in the actual Git index.`;
        if (request.action === "resolve" && page.repairSession && result.scene.files.length) await this.runRepair(page, page.repairSession, result.scene);
      });
      return;
    }
    const blocked = this.previewBlock(preview).blocked;
    if (blocked || !preview.target.state) throw new Error(blocked ?? "The target worktree is unavailable.");
    const path = preview.target.state.identity.root;
    const choice = await vscode.window.showWarningMessage("Merge into the target worktree?", {
      modal: true, detail: `${preview.source.branchRef} (${preview.source.head})\n${identity.root}\n→ ${preview.target.branchRef} (${preview.target.head})\n${path}`
    }, "Merge into Target");
    if (choice !== "Merge into Target" || this.pages.get(key) !== page || !this.editors.has(key)) return;
    await this.refreshAfterWrite(key, page, async () => {
      const receipt = await deliverWorktreeMerge(preview, {
        authorize: async (intent) => {
          await this.host.authorize(intent.task.identity, { checkUnsaved: false });
          await this.host.authorize(intent.target.identity!, { checkUnsaved: true });
        },
        writeIntent: (intent) => this.host.journal.writeIntent(intent),
        writeReceipt: (receipt) => this.host.journal.writeReceipt(receipt)
      });
      if (receipt.status !== "merged") throw new Error(`${path}\n${receipt.diagnostic ?? "Inspect the Git merge in the target worktree."}`);
      page.notice = `Merged into ${path} at ${receipt.resultHead}.`;
    });
  }

  private async conflictAction(
    key: string, page: WorktreePage, action: "conflictDiff" | "mergeEditor" | "stage" | "continue" | "abort",
    id?: string, files: readonly string[] = []
  ): Promise<void> {
    const scene = page.scene;
    if (!scene) throw new Error("The worktree does not have a verified Git merge in progress.");
    const identity = scene.state.identity;
    const file = id !== undefined && /^\d+$/u.test(id) ? scene.files[Number(id)] : undefined;
    if (action === "conflictDiff" || action === "mergeEditor" || action === "stage") {
      if (!file) throw new Error("Select a file from the current merge.");
      if (action === "conflictDiff") {
        const good = await readWorktreeConflict(scene.intent);
        const current = good?.files.find(({ path }) => path === file.path);
        if (!good || !current) throw new Error("This conflict changed. Refresh the review.");
        const ours = current.stages.find((stage) => stage.stage === 2);
        await this.openDiff("Conflict Resolution", [{
          path: file.path, before: ours ? this.conflictBytes(ours) : undefined, after: current.working?.bytes
        }]);
        if (good.index === scene.index) page.scene = good;
        return;
      }
      if (action === "mergeEditor") {
        const good = await readWorktreeConflict(scene.intent);
        const current = good?.files.find(({ path }) => path === file.path);
        if (!current) throw new Error("This conflict changed. Refresh the review.");
        await this.openMergeEditor(identity, current);
        return;
      }
      const approved = await vscode.window.showWarningMessage("Stage the reviewed conflict resolution?", {
        modal: true, detail: `${identity.root}\n${file.path}`
      }, "Stage Resolution");
      if (approved !== "Stage Resolution" || this.pages.get(key) !== page || !this.editors.has(key)) return;
      await this.refreshAfterWrite(key, page, async () => {
        await stageWorktreeResolution(scene, file.path, (paths) => this.host.authorize(identity, { checkUnsaved: true, paths }));
        page.notice = `Staged ${file.path}.`;
      });
      return;
    }
    if (action === "continue" && scene.files.length) throw new Error(`Resolve and stage the remaining conflicts: ${scene.files.map(({ path }) => path).join(", ")}.`);
    const resolutionPaths = action === "continue" ? [...new Set(files)].map((id) => {
      const path = scene.newResolutionPaths?.[Number(id)];
      if (path === undefined) throw new Error("Select a new resolution path from the current merge.");
      return path;
    }) : [];
    const label = action === "continue" ? "Continue Merge" : "Abort Merge";
    const approved = await vscode.window.showWarningMessage(`${label}?`, {
      modal: true, detail: [identity.root, ...resolutionPaths].join("\n")
    }, label);
    if (approved !== label || this.pages.get(key) !== page || !this.editors.has(key)) return;
    await this.refreshAfterWrite(key, page, async () => {
      const receipt = await finishWorktreeConflict(scene, action, {
        authorize: () => this.host.authorize(identity, { checkUnsaved: true }),
        writeReceipt: (value) => this.host.journal.writeReceipt(value)
      }, resolutionPaths);
      page.repairs = undefined;
      page.notice = action === "abort" ? `Aborted the merge in ${identity.root}.`
        : scene.intent.direction === "repair" ? `Created task merge commit ${receipt.resultHead}. Review the new target preview before merging.`
          : `Merged into ${identity.root} at ${receipt.resultHead}.`;
    });
  }

  private conflictBytes(stage: WorktreeConflictFile["stages"][number]): Uint8Array {
    if (stage.text !== undefined) return Buffer.from(stage.text);
    return Buffer.from(`Git index stage ${stage.stage} · mode ${stage.mode} · object ${stage.oid}${stage.size === undefined ? "" : ` · ${stage.size} bytes`}`);
  }

  private async openMergeEditor(identity: GitWorktreeIdentity, file: WorktreeConflictFile): Promise<void> {
    const output = vscode.Uri.file(await gitWorktreeFile(identity, file.path));
    if (!file.working) {
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(identity.root), { forceNewWindow: true });
      return;
    }
    if (file.manualReason) {
      await vscode.commands.executeCommand("vscode.open", output);
      return;
    }
    const id = randomUUID();
    const content = new Map<string, string>();
    const version = (index: 1 | 2 | 3) => {
      const path = `/stage-${index}/${file.path}`;
      content.set(path, file.stages.find((stage) => stage.stage === index)?.text ?? "");
      return vscode.Uri.from({ scheme: WORKTREE_DIFF_SCHEME, authority: id, path });
    };
    const base = version(1);
    const input1 = { uri: version(2), title: "Current" };
    const input2 = { uri: version(3), title: "Incoming" };
    this.rememberDiff(id, content);
    try { await vscode.commands.executeCommand("_open.mergeEditor", { base, input1, input2, output }); } catch {
      await vscode.commands.executeCommand("vscode.open", output);
    }
  }

  private async runRepair(page: WorktreePage, sessionId: string, scene: WorktreeConflictScene): Promise<void> {
    page.repairs = undefined;
    await this.host.authorize(scene.state.identity, { checkUnsaved: true });
    const proposal = await this.host.repair(sessionId, scene);
    const applied = await applyWorktreeRepair(scene, proposal, {
      authorize: (paths) => this.host.authorize(scene.state.identity, { checkUnsaved: true, paths }),
      fileUri: (path) => vscode.Uri.file(path).toString(),
      apply: (patch, metadata) => applyWorkspacePatch(patch, metadata)
    });
    page.repairs = { proposal, applied, intentId: scene.intent.id };
    if (applied.application.status !== "applied") throw new Error(applied.application.summary);
    page.notice = `${proposal.summary} ${applied.application.summary} Review the saved changes before staging.`;
  }

  private reviewSelection(review: WorktreeReview, ids: readonly string[]): WorktreeReviewFile[] {
    if (!ids.length) throw new Error("Select at least one file to review or commit.");
    return [...new Set(ids)].map((id) => {
      const entry = review.files[Number(id)];
      if (!entry || entry.unavailable) throw new Error("A selected file is unavailable. Refresh the review.");
      return entry;
    });
  }

  private async refreshAfterWrite(key: string, page: WorktreePage, write: () => Promise<void>): Promise<void> {
    page.notice = undefined;
    try { await write(); } catch (error) {
      page.error = error instanceof Error ? error.message : String(error);
    }
    await this.refresh(key, page);
  }

  private async viewReviewDiff(files: readonly WorktreeReviewFile[], kind: "staged" | "working" | "selected"): Promise<void> {
    const comparisons = files.flatMap(({ change, versions }) => {
      if (kind === "staged" && (change.index === "." || change.kind === "untracked")) return [];
      if (kind === "working" && change.worktree === ".") return [];
      return versions.map((version) => ({ path: version.path,
        before: kind === "working" ? version.index?.bytes : version.head?.bytes,
        after: kind === "working" ? version.working?.bytes : kind === "staged" ? version.index?.bytes : version.commit?.bytes
      }));
    });
    await this.openDiff({ staged: "Staged Changes", working: "Working Tree Changes", selected: "Selected Commit Changes" }[kind], comparisons);
  }

  private async viewMergeDiff(preview: WorktreeMergePreview): Promise<void> {
    const root = preview.source.state.identity.root;
    const comparisons = await Promise.all(preview.files.map(async ({ path, originalPath }) => ({ path,
      before: await gitWorktreeTreeFile(root, preview.target.head, originalPath ?? path),
      after: await gitWorktreeTreeFile(root, preview.tree, path)
    })));
    await this.openDiff("Merge Changes", comparisons);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const content = this.diffContent.get(uri.authority)?.get(uri.path);
    if (content === undefined) throw new Error("This worktree comparison has expired. Open View Changes again.");
    return content;
  }

  private async viewChanges(identity: GitWorktreeIdentity): Promise<void> {
    const state = await readGitWorktree(identity);
    const { root } = identity;
    const files: { path: string; before: Uint8Array; after: Uint8Array }[] = [];
    for (const change of state.changes) {
      const path = await gitWorktreeFile(identity, change.path).catch(() => undefined);
      if (!path) continue;
      const mode = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (mode && !mode.isFile()) continue;
      const before = state.registration.head
        ? await gitWorktreeTreeFile(root, state.registration.head, change.originalPath ?? change.path) : new Uint8Array();
      if (!before) continue;
      const after = mode ? await readFile(path) : new Uint8Array();
      files.push({ path: change.path, before, after });
    }
    await this.openDiff("Worktree Changes", files);
  }

  private async openDiff(title: string, comparisons: readonly { path: string; before?: Uint8Array | undefined; after?: Uint8Array | undefined }[]): Promise<void> {
    const id = randomUUID();
    const content = new Map<string, string>();
    const files: DiffFile[] = comparisons.filter(({ before, after }) => before || after).map((change) => {
      const uri = (side: string, bytes: Uint8Array = new Uint8Array()) => {
        const path = `/${side}/${change.path}`;
        content.set(path, bytes.includes(0) ? `Binary file (${bytes.length} bytes)\nSHA-256: ${contentHash(bytes)}` : Buffer.from(bytes).toString("utf8"));
        return vscode.Uri.from({ scheme: WORKTREE_DIFF_SCHEME, authority: id, path });
      };
      return { path: change.path, before: uri("before", change.before), after: uri("after", change.after) };
    });
    if (!files.length) throw new Error("No comparable changed files are available in this worktree.");
    this.rememberDiff(id, content);
    await showMultiFileDiff(title, vscode.Uri.from({ scheme: WORKTREE_DIFF_SCHEME, authority: id, path: "/changes" }), files);
  }

  private rememberDiff(id: string, content: Map<string, string>): void {
    this.diffContent.set(id, content);
    if (this.diffContent.size > 24) this.diffContent.delete(this.diffContent.keys().next().value!);
  }
}
