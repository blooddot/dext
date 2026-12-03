import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { relative } from "node:path";
import { contentHash } from "../../../platform/node/hash.js";
import * as vscode from "vscode";
import { z } from "zod";
import { describeEditorTab, type EditorTabManager } from "../../../platform/editor-tabs/editorTabManager.js";
import { editorTabKey, EDITOR_TAB_VIEW_TYPES } from "../../../platform/editor-tabs/editorTabTypes.js";
import { gitWorktreeFile, gitWorktreeTreeFile, identifyGitWorktree, listGitWorktrees, readGitWorktree, WorktreeCreationError, type GitWorktreeRegistration, type GitWorktreeState } from "../../../platform/node/worktreeGit.js";
import { changeWorktreeIndex, commitStagedWorktree, isStagedWorktreeChange, reviewGitWorktree, type WorktreeIndexReview, type WorktreeReviewEntry } from "../../../platform/node/worktreeDelivery.js";
import { worktreeDiffSides, worktreeFileText } from "../../../platform/node/worktreeFileDiff.js";
import { deliverWorktreeMerge, gitCommitIncluded, localMergeBranches, previewWorktreeMerge, recoverWorktreeMergeResult, worktreeBranchCommits, worktreeBranchDistance, worktreeCommitDelta, type LocalMergeBranch, type WorktreeMergePreview } from "../../../platform/node/worktreeMerge.js";
import { beginWorktreeRepair, finishWorktreeConflict, readWorktreeConflict, stageWorktreeResolution, worktreeMergeSite, type WorktreeConflictFile, type WorktreeConflictScene } from "../../../platform/node/worktreeConflict.js";
import { showMultiFileDiff, type DiffFile } from "../../../platform/vscode/multiFileDiff.js";
import type { GitWorktreeIdentity, GitWorktreeOrigin, WorktreeExecutionScope, WorktreeFileDelta } from "../../../shared/contracts/worktree.js";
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
  action: z.enum(["refresh", "list", "create", "folder", "resume", "changes", "review", "compare", "preview", "staged", "fileDiff", "openFileDiff", "stageFiles", "unstageFiles", "commit", "commitDiff", "targetChanges", "mergeDiff", "merge", "repair", "resolve", "repairDiff", "conflictDiff", "mergeEditor", "stage", "continue", "abort", "remove", "delete"]),
  requestId: z.number().int().positive().optional(),
  id: z.string().optional(), sessionId: z.string().min(1).max(128).optional(),
  view: z.enum(["changes", "commits", "merge"]).optional(),
  group: z.enum(["staged", "working", "untracked"]).optional(),
  target: z.string().optional(), files: z.array(z.string().regex(/^\d+$/u)).optional(), message: z.string().optional()
}).strict();

type ChangeGroup = NonNullable<z.infer<typeof actionSchema>["group"]>;
const changeGroups = [["working", "Unstaged"], ["staged", "Staged"], ["untracked", "Untracked"]] as const;
type WorktreePageView = Omit<Parameters<typeof renderWorktreeManagement>[0], "revision">;

interface WorktreePage {
  anchor: WorktreeExecutionScope;
  revision: string;
  selected?: string | undefined;
  entries: Map<string, { identity: GitWorktreeIdentity | undefined; row: WorktreeManagementRow; delivery?: string | undefined }>;
  target?: string | undefined;
  review?: WorktreeIndexReview | undefined;
  preview?: WorktreeMergePreview | undefined;
  previewRequested?: boolean;
  previewFeedback?: string | undefined;
  comparison?: Awaited<ReturnType<typeof worktreeBranchCommits>> | undefined;
  view?: "changes" | "commits" | "merge";
  committed?: boolean;
  notice?: string | undefined;
  error?: string | undefined;
  repairSession?: string | undefined;
  scene?: WorktreeConflictScene | undefined;
  repairs?: { proposal: WorktreeRepairProposal; applied: Awaited<ReturnType<typeof applyWorktreeRepair>>; intentId: string } | undefined;
  deletionCandidates?: Map<string, { branchRef: string; targetRef: string }>;
  busy: boolean;
  presentation?: WorktreePageView;
}

interface WorktreeOpening {
  workspace: string;
  revision: string;
  resolve: () => Promise<{ anchor: WorktreeExecutionScope; sourceRoot?: string | undefined }>;
  repairSession?: string | undefined;
  visible: boolean;
  failed?: boolean;
}

interface WorktreeManagementHost {
  validate(scope: WorktreeExecutionScope): Promise<void>;
  origin(identity: GitWorktreeIdentity): boolean;
  defaultTarget(identity: GitWorktreeIdentity): string | undefined;
  authorize(identity: GitWorktreeIdentity, options: { checkUnsaved: boolean; paths?: readonly string[] }): Promise<void>;
  authorizeRemoval(identity: GitWorktreeIdentity): Promise<void>;
  create(identity: GitWorktreeIdentity): Promise<GitWorktreeOrigin | undefined>;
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

function worktreeRegistrationRow(registration: GitWorktreeRegistration, index: number): WorktreeManagementRow {
  return {
    id: String(index), path: registration.root, branch: registration.branchRef?.replace(/^refs\/heads\//u, "") ?? "Detached HEAD",
    source: "External", status: "Clean", conversations: [], changedFiles: 0
  };
}

function worktreeRowStatus(state: GitWorktreeState, delivery: string | undefined): string {
  const count = state.changes.length;
  const conflicts = state.changes.filter(({ kind }) => kind === "unmerged").length;
  return [
    count ? `${count} changed ${count === 1 ? "file" : "files"}` : "Clean",
    ...(conflicts ? [`${conflicts} unresolved conflicts`] : []),
    ...(state.operations.length ? [`Git operation: ${state.operations.join(", ")}`] : []),
    ...(state.registration.locked !== undefined ? ["Locked by Git"] : []),
    ...(delivery ? [delivery] : [])
  ].join(" · ");
}

function removalBlock(state: GitWorktreeState): string | undefined {
  return !relative(state.identity.gitDir, state.identity.commonDir) ? "The main worktree cannot be removed."
    : state.registration.locked !== undefined ? "The worktree is locked by Git."
      : state.operations.length ? "The worktree has a Git operation in progress."
        : state.changes.length ? "The worktree contains local changes." : undefined;
}

export class WorktreeManagement implements vscode.TextDocumentContentProvider {
  private readonly pages = new Map<string, WorktreePage>();
  private readonly openings = new Map<string, WorktreeOpening>();
  private readonly diffContent = new Map<string, Map<string, string>>();

  constructor(private readonly editors: EditorTabManager, private readonly host: WorktreeManagementHost) {}

  async open(workspace: string, resolve: WorktreeOpening["resolve"], repairSession?: string): Promise<void> {
    const key = editorTabKey("worktrees", { scope: workspace });
    const existing = this.editors.has(key);
    const previous = existing ? this.openings.get(key) : undefined;
    const current = existing && !previous?.visible ? this.pages.get(key) : undefined;
    const panel = this.editors.open(describeEditorTab("worktrees", key, EDITOR_TAB_VIEW_TYPES.worktrees)).panel;
    if (current?.busy || (previous && !previous.failed && previous.repairSession === repairSession)) return;

    const opening: WorktreeOpening = { workspace, revision: randomUUID(), resolve, repairSession, visible: false };
    this.openings.set(key, opening);
    const isCurrent = () => this.openings.get(key) === opening && this.editors.has(key);
    const renderOpening = (rows: readonly WorktreeManagementRow[] = [], error?: string) => {
      opening.visible = true;
      panel.setHtml?.(renderWorktreeManagement({
        revision: opening.revision, repository: workspace, rows,
        initialLoad: error === undefined ? "loading" : "failed", ...(error !== undefined ? { error } : {})
      }));
    };
    if (!current) {
      this.pages.delete(key);
      renderOpening();
    }
    let page: WorktreePage | undefined;
    try {
      const { anchor, sourceRoot } = await resolve();
      if (!isCurrent() || current?.busy) return;
      const sameScope = current && sameIdentity(current.anchor.identity, anchor.identity)
        && (!sourceRoot || (current.selected && relative(sourceRoot, current.selected) === ""));
      if (sameScope && (!repairSession || repairSession === current.repairSession)) return;
      if (!opening.visible) renderOpening();
      page = sameScope ? { ...current, anchor, repairSession, busy: true } : {
        anchor, revision: randomUUID(), entries: new Map(), busy: true,
        selected: sourceRoot ?? anchor.identity.root, repairSession, view: "changes"
      };
      this.pages.set(key, page);
      await this.refresh(key, page, false, (rows) => {
        if (isCurrent() && !opening.failed && rows.length) renderOpening(rows);
      });
    } catch (error) {
      if (!isCurrent() || current?.busy) return;
      opening.failed = true;
      this.pages.delete(key);
      renderOpening([], this.errorMessage(error));
    } finally {
      if (page) page.busy = false;
      if (!opening.failed && this.openings.get(key) === opening) this.openings.delete(key);
    }
  }

  private refreshOtherPages(sourceKey: string, identity: GitWorktreeIdentity): void {
    for (const [key, page] of this.pages) {
      if (key === sourceKey || page.busy || !this.editors.has(key) || relative(identity.commonDir, page.anchor.identity.commonDir)) continue;
      page.busy = true;
      page.previewRequested = false;
      void this.refresh(key, page, false).catch((error: unknown) => {
        this.editors.post(key, { type: "worktreeError", revision: page.revision, message: this.errorMessage(error) });
      }).finally(() => { page.busy = false; });
    }
  }

  private async refresh(
    key: string, page: WorktreePage, reveal = true, showRegistrations?: (rows: readonly WorktreeManagementRow[]) => void
  ): Promise<void> {
    await this.host.validate(page.anchor);
    const { root } = page.anchor.identity;
    const summaries = this.host.summaries();
    const [registrations, branches] = await Promise.all([
      listGitWorktrees(root).then((items) => {
        showRegistrations?.(items.filter((item) => !item.bare).map(worktreeRegistrationRow));
        return items;
      }),
      localMergeBranches(page.anchor.identity)
    ]);
    const anchorBranch = registrations.find((registration) => relative(registration.root, root) === "")?.branchRef;
    const data = await Promise.all(registrations.filter((item) => !item.bare).map(async (registration, index) => {
      const row = worktreeRegistrationRow(registration, index);
      try {
        const identity = await identifyGitWorktree(root, registration.root);
        const state = await readGitWorktree(identity);
        row.changedFiles = state.changes.length;
        row.source = this.host.origin(identity) ? "Created by Dext" : "External";
        const delivery = await this.deliveryStatus(identity, state.registration.branchRef, state.registration.head, branches);
        row.status = worktreeRowStatus(state, delivery);
        const removalBlocked = removalBlock(state);
        if (removalBlocked) row.removalBlocked = removalBlocked;
        else {
          try { await this.host.authorizeRemoval(identity); } catch (error) { row.removalBlocked = error instanceof Error ? error.message : String(error); }
        }
        row.conversations = summaries.filter((summary) => sameIdentity(summary.worktree?.identity, identity))
          .map((summary) => ({ id: summary.id, title: this.host.title(summary) ?? conversationTitle(summary) }));
        return { row, identity, delivery };
      } catch (error) {
        row.unavailable = error instanceof Error ? error.message : String(error);
        return { row, identity: undefined };
      }
    }));
    if (this.pages.get(key) !== page || (!reveal && !this.editors.has(key))) return;
    const active = data.find(({ row }) => page.selected && relative(row.path, page.selected) === "");
    if (!active?.identity) {
      page.review = undefined;
      page.comparison = undefined;
      page.preview = undefined;
      page.scene = undefined;
      page.target = undefined;
      page.previewRequested = false;
    }
    const [review, removedBranches] = await Promise.all([
      active?.identity && this.loadReview(page, active.identity, active.row, branches, anchorBranch),
      this.removedBranches(page, branches).catch((error: unknown) => {
        page.error ??= this.errorMessage(error);
        return [];
      })
    ]);
    const base = branches.find(({ ref }) => ref === (page.target ?? anchorBranch));
    const distances = new Map<string, ReturnType<typeof worktreeBranchDistance>>();
    if (base) await Promise.all(data.map(async ({ row, identity }) => {
      const head = registrations.find(({ root }) => root === row.path)?.head;
      if (!head || !identity) return;
      let distance = distances.get(head);
      if (!distance) {
        distance = worktreeBranchDistance(root, head, base.head);
        distances.set(head, distance);
      }
      try { row.distance = await distance; } catch { /* One unavailable ref does not prevent the list from opening. */ }
    }));
    if (this.pages.get(key) !== page || (!reveal && !this.editors.has(key))) return;
    page.entries = new Map(data.map((entry) => [entry.row.id, entry]));
    this.renderPage(key, page, { repository: root, rows: data.map(({ row }) => row),
      ...(active ? { selected: active.row.id } : {}), ...(review ? { review } : {}), removedBranches,
      ...(base ? { comparisonBase: base.ref.slice("refs/heads/".length) } : {}),
      ...(page.view ? { view: page.view } : {}), ...(page.committed ? { committed: true } : {}),
      ...(page.error ? { error: page.error } : {}), ...(!review && page.notice ? { notice: page.notice } : {}) }, reveal);
  }

  private renderPage(key: string, page: WorktreePage, presentation: WorktreePageView, reveal: boolean): void {
    if (this.pages.get(key) !== page || (!reveal && !this.editors.has(key))) return;
    page.presentation = presentation;
    page.revision = randomUUID();
    const descriptor = describeEditorTab("worktrees", key, EDITOR_TAB_VIEW_TYPES.worktrees);
    this.editors.open(descriptor, reveal).panel.setHtml?.(renderWorktreeManagement({ ...presentation, revision: page.revision }));
    page.committed = false;
  }

  private async refreshIndexReview(key: string, page: WorktreePage, review: WorktreeIndexReview): Promise<void> {
    const presentation = page.presentation;
    if (this.pages.get(key) !== page || !this.editors.has(key)) return;
    const selected = presentation?.selected !== undefined ? page.entries.get(presentation.selected) : undefined;
    const removalBlocked = removalBlock(review.state);
    // A newly clean linked worktree needs the removal checks from the full refresh.
    if (!presentation?.review || presentation.review.notice || !selected || !removalBlocked) {
      await this.refresh(key, page, false);
      return;
    }
    page.review = review;
    const next = { ...presentation, review: { ...presentation.review, files: this.reviewFiles(review) } };
    selected.row = { ...selected.row, changedFiles: review.files.length, status: worktreeRowStatus(review.state, selected.delivery), removalBlocked };
    next.rows = presentation.rows.map((row) => row.id === selected.row.id ? selected.row : row);
    delete next.review.preview;
    delete next.review.previewError;
    delete next.review.previewFeedback;
    delete next.error;
    delete next.committed;
    if (page.view) next.view = page.view;
    this.renderPage(key, page, next, false);
  }

  private reviewFiles(review: Pick<WorktreeIndexReview, "files">): WorktreeReviewView["files"] {
    return review.files.map(({ change, unavailable }, index) => ({
      id: String(index), label: change.originalPath ? `${change.originalPath} → ${change.path}` : change.path,
      key: change.path, kind: change.kind, index: change.index, working: change.worktree,
      ...(unavailable ? { unavailable } : {})
    }));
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

  private async loadReview(
    page: WorktreePage, identity: GitWorktreeIdentity, row: Pick<WorktreeManagementRow, "branch" | "conversations">,
    allBranches: readonly LocalMergeBranch[], anchorBranch: string | undefined
  ): Promise<WorktreeReviewView | undefined> {
    page.review = undefined;
    page.preview = undefined;
    page.comparison = undefined;
    page.scene = undefined;
    try {
      const review = await reviewGitWorktree(identity, false);
      const files = new Map(review.files.map((file) => [file.change, file]));
      page.review = { ...review, loadFiles: (entries) => Promise.resolve(entries.map(({ change }) => files.get(change)!)) };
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
      const targets = allBranches.filter(({ ref }) => ref !== registration.branchRef);
      const preferred = [page.target, this.host.journal.target(identity), this.host.defaultTarget(identity), anchorBranch];
      const selected = preferred.map((candidate) => targets.find(({ ref }) => ref === candidate)).find(Boolean);
      let previewError: string | undefined;
      if (page.target && page.target !== selected?.ref) {
        page.previewRequested = false;
        previewError = "The previous target branch is unavailable. Select a branch and preview it again.";
      }
      page.target = selected?.ref;
      const branches = targets.map(({ ref, registration }) => ({
        ref, label: ref.slice("refs/heads/".length), ...(registration ? { path: registration.root } : {})
      }));
      let comparisonError: string | undefined;
      if (selected && registration.head) {
        const [comparison, preview] = await Promise.allSettled([
          worktreeBranchCommits(identity.root, registration.head, selected.head),
          !page.scene && page.previewRequested && registration.branchRef ? previewWorktreeMerge(identity, selected.ref) : undefined
        ]);
        if (comparison.status === "fulfilled") page.comparison = comparison.value;
        else comparisonError = this.errorMessage(comparison.reason);
        if (preview.status === "rejected") previewError = this.errorMessage(preview.reason);
        else if (preview.value && (preview.value.source.head !== registration.head || preview.value.target.head !== selected.head)) {
          previewError = "A branch changed during the comparison. Preview the selected target again.";
        } else page.preview = preview.value;
      }
      const preview = page.preview;
      return {
        source: { branch: registration.branchRef?.slice("refs/heads/".length) ?? row.branch, path: identity.root,
          scope: `${identity.root}:${identity.gitDirFileId}`, ...(registration.head ? { head: registration.head } : {}) }, branches,
        ...(page.comparison ? { comparison: page.comparison } : {}),
        ...(comparisonError ? { comparisonError } : {}),
        ...(previewError ? { previewError } : {}),
        ...(preview && page.previewFeedback ? { previewFeedback: page.previewFeedback } : {}),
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
        files: this.reviewFiles(review),
        ...(page.notice ? { notice: page.notice } : {}), ...(page.target ? { target: page.target } : {}),
        ...(review.state.operations.length || review.files.some(({ change }) => change.kind === "unmerged")
          ? { indexBlocked: "Finish the current Git operation before changing the index." } : {}),
        ...(!registration.branchRef ? { commitBlocked: "Check out a local branch before committing." } : {}),
        ...(preview ? { preview: {
          ...(preview.target.state ? { path: preview.target.state.identity.root } : {}), head: preview.target.head,
          kind: { "up-to-date": "Already merged", "fast-forward": "Fast-forward", merge: "Merge commit" }[preview.kind],
          changes: preview.files, commits: preview.commits,
          targetChanges: preview.target.state?.changes.length ?? 0,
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

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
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
    if (!parsed.success || !this.editors.has(key)) return;
    const opening = this.openings.get(key);
    if (opening?.visible && parsed.data.revision === opening.revision) {
      if (opening.failed && parsed.data.action === "refresh") await this.open(opening.workspace, opening.resolve, opening.repairSession);
      return;
    }
    const page = this.pages.get(key);
    if (!page) return;
    const { action, id, sessionId, revision, view } = parsed.data;
    if (action === "fileDiff") {
      if (revision === page.revision) await this.showWorktreeFileDiff(key, page, parsed.data);
      return;
    }
    if (page.busy) {
      this.editors.post(key, { type: "worktreeError", revision, message: "This view is updating. Try again shortly." });
      return;
    }
    if (revision !== page.revision) {
      this.editors.post(key, { type: "worktreeError", revision, message: "This view changed. Refresh before retrying." });
      return;
    }
    page.busy = true;
    try {
      // The write authorizes the same identity when the anchor has no narrower folder scope.
      if ((action !== "stageFiles" && action !== "unstageFiles") || page.anchor.scopeRoot
        || !sameIdentity(page.review?.state.identity, page.anchor.identity)) await this.host.validate(page.anchor);
      page.error = undefined;
      page.previewFeedback = undefined;
      if (view) page.view = view;
      if (view && view !== "merge") page.previewRequested = false;
      if (action === "refresh" || action === "list") {
        if (action === "list") {
          page.selected = undefined;
          page.target = undefined;
          page.notice = undefined;
          page.previewRequested = false;
        }
        await this.refresh(key, page);
        return;
      }
      if (action === "delete") {
        await this.deleteBranch(key, page, id);
        return;
      }
      if (action === "create") {
        const source = page.review?.state.identity ?? page.anchor.identity;
        await this.refreshAfterWrite(key, page, async () => {
          try {
            const created = await this.host.create(source);
            if (!created) return;
            this.selectWorktree(page, created.identity.root);
            page.notice = `Created worktree ${created.identity.root}.`;
          } catch (error) {
            if (error instanceof WorktreeCreationError && error.available) this.selectWorktree(page, error.available.identity.root);
            throw error;
          }
        });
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
      } else if (action === "remove") {
        await this.removeWorktree(key, page, entry.identity);
      } else {
        this.selectWorktree(page, entry.identity.root);
        await this.refresh(key, page);
      }
    } catch (error) {
      this.editors.post(key, { type: "worktreeError", revision, message: this.errorMessage(error) });
    } finally {
      page.busy = false;
      if (this.pages.get(key) === page && revision === page.revision) this.editors.post(key, { type: "worktreeActionComplete", revision });
    }
  }

  private selectWorktree(page: WorktreePage, root: string) {
    page.selected = root;
    page.view = "changes";
    page.target = undefined;
    page.previewRequested = false;
    page.notice = undefined;
    page.repairSession = undefined;
    page.repairs = undefined;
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
      if (page.selected && relative(page.selected, identity.root) === "") {
        page.selected = undefined;
        page.target = undefined;
        page.previewRequested = false;
      }
      page.notice = `Removed worktree ${identity.root}.`;
    });
  }

  private async deleteBranch(key: string, page: WorktreePage, id?: string): Promise<void> {
    const candidate = id && page.deletionCandidates?.get(id);
    if (!candidate) throw new Error("Select an unoccupied branch from the current worktree list.");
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
    const changesIndex = request.action === "stageFiles" || request.action === "unstageFiles";
    // Index writes already authorize and revalidate this identity before entering Git.
    if (!changesIndex) await this.host.validate({ identity });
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
    if (request.action === "compare" || request.action === "preview") {
      const target = (await localMergeBranches(identity)).find(({ ref }) => ref === request.target);
      if (!target || target.ref === review.state.registration.branchRef) throw new Error("Select a different local target branch.");
      await this.host.journal.selectTarget(identity, target.ref);
      page.target = target.ref;
      page.previewRequested = request.action === "preview";
      if (page.previewRequested) page.previewFeedback = "Preview updated.";
      await this.refresh(key, page);
      return;
    }
    if (request.action === "commitDiff") {
      const commit = [...(page.comparison?.sourceOnly ?? []), ...(page.comparison?.targetOnly ?? []), ...(page.preview?.commits ?? [])]
        .find(({ oid }) => oid === request.id);
      if (!commit) throw new Error("Select a commit from the current comparison.");
      const { parent, files } = await worktreeCommitDelta(identity.root, commit.oid);
      if (!files.length) throw new Error("This commit has no file changes.");
      await this.viewTreeDiff(identity.root, `Commit ${commit.oid.slice(0, 12)} · ${commit.subject}`, parent, commit.oid, files);
      return;
    }
    if (request.action === "staged") {
      const files = await review.loadFiles(review.files.filter(({ change }) => isStagedWorktreeChange(change)));
      await this.openDiff("Staged Changes", files
        .flatMap(({ versions }) => versions.map(({ path, head, index }) => ({ path, before: head?.bytes, after: index?.bytes }))));
      return;
    }
    if (request.action === "openFileDiff") {
      const { id, group } = request;
      const entry = id !== undefined && /^\d+$/u.test(id) ? review.files[Number(id)] : undefined;
      if (!entry || !group || !this.inGroup(entry, group)) throw new Error("Select a comparable file.");
      await this.openWorktreeDiff(review, entry, group);
      return;
    }
    if (changesIndex) {
      const { group } = request;
      const direction = request.action === "stageFiles" ? "stage" : "unstage";
      if (!group || (group === "staged") !== (direction === "unstage")) throw new Error("Select files from the correct change section.");
      const entries = request.files === undefined ? review.files.filter((file) => !file.unavailable && this.inGroup(file, group))
        : [...new Set(request.files)].map((id) => {
          const file = review.files[Number(id)];
          if (!file || !this.inGroup(file, group)) throw new Error("A file is no longer in this change section.");
          return file;
        });
      page.notice = undefined;
      page.preview = undefined;
      page.previewRequested = false;
      let next: WorktreeIndexReview;
      try {
        const loaded = await review.loadFiles(entries, { indexOperation: direction, validate: () => this.host.validate({ identity }) });
        const files = request.files === undefined ? loaded.filter((file) => !file.unavailable) : loaded;
        next = await changeWorktreeIndex({ state: review.state, files }, files, direction,
          (worktree, paths) => this.host.authorize(worktree, { checkUnsaved: direction === "stage", paths }));
      } catch (error) {
        page.error = this.errorMessage(error);
        await this.refresh(key, page, false);
        return;
      }
      try {
        await this.refreshIndexReview(key, page, next);
      } finally {
        this.refreshOtherPages(key, identity);
      }
      return;
    }
    if (request.action === "commit") {
      if (!request.message?.trim()) throw new Error("Enter a commit message.");
      const staged = review.files.filter(({ change }) => isStagedWorktreeChange(change));
      const paths = staged.map(({ change }) => change.path);
      if (!paths.length) throw new Error("Stage files before committing.");
      const choice = await vscode.window.showWarningMessage("Commit staged files?", {
        modal: true, detail: [identity.root, request.message.trim(), ...paths].join("\n")
      }, "Commit");
      if (choice !== "Commit" || this.pages.get(key) !== page || !this.editors.has(key)) return;
      await this.refreshAfterWrite(key, page, async () => {
        const files = await review.loadFiles(staged, { validate: () => this.host.validate({ identity }) });
        const commit = await commitStagedWorktree({ state: review.state, files }, request.message!,
          (worktree) => this.host.authorize(worktree, { checkUnsaved: false }));
        page.committed = true;
        page.notice = `Committed ${commit}.`;
        this.refreshOtherPages(key, identity);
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
    if (request.action === "targetChanges") {
      if (!preview.target.state) throw new Error("The target worktree is unavailable.");
      await this.host.validate({ identity: preview.target.state.identity });
      await this.viewChanges(preview.target.state.identity, "Target Worktree Changes");
      return;
    }
    if (request.action === "mergeDiff") {
      const file = request.id === undefined ? undefined : preview.files[Number(request.id)];
      if (request.id !== undefined && (!/^\d+$/u.test(request.id) || !file)) throw new Error("Select a file from the current merge preview.");
      await this.viewTreeDiff(identity.root, "Merge Changes", preview.target.head, preview.tree, file ? [file] : preview.files);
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
      if (receipt.status !== "merged") {
        if (receipt.status === "conflict") {
          this.selectWorktree(page, path);
          page.view = "merge";
        }
        throw new Error(`${path}\n${receipt.diagnostic ?? "Inspect the Git merge in the target worktree."}`);
      }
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

  private inGroup({ change }: WorktreeReviewEntry, group: "staged" | "working" | "untracked"): boolean {
    if (group === "staged") return isStagedWorktreeChange(change);
    if (group === "untracked") return change.kind === "untracked";
    return change.kind !== "unmerged" && change.kind !== "untracked" && change.worktree !== ".";
  }

  private async showWorktreeFileDiff(key: string, page: WorktreePage, request: z.infer<typeof actionSchema>): Promise<void> {
    const { group, id, revision, requestId } = request;
    const review = page.review;
    const entry = id !== undefined && /^\d+$/u.test(id) ? review?.files[Number(id)] : undefined;
    if (!review || !group || !entry || !this.inGroup(entry, group)) return;
    const respond = (result: ReturnType<typeof worktreeFileText>) => {
      if (this.pages.get(key) === page && revision === page.revision) this.editors.post(key, { type: "worktreeFileDiff", revision, id, group, requestId, ...result });
    };
    try {
      await this.host.validate({ identity: review.state.identity });
      const [file] = await review.loadFiles([entry]);
      if (!file?.versions.length) return respond({ note: file?.unavailable ?? "No diff is available." });
      const { before, after } = worktreeDiffSides(file, group);
      respond(worktreeFileText(before, after));
    } catch (error) {
      respond({ note: this.errorMessage(error) });
    }
  }

  private async refreshAfterWrite(key: string, page: WorktreePage, write: () => Promise<void>): Promise<void> {
    page.notice = undefined;
    try { await write(); } catch (error) {
      page.error = error instanceof Error ? error.message : String(error);
    }
    await this.refresh(key, page);
  }

  private async viewTreeDiff(root: string, title: string, before: string | undefined, after: string, files: readonly WorktreeFileDelta[]): Promise<void> {
    const comparisons = await Promise.all(files.map(async ({ path, originalPath }) => ({ path,
      before: before ? await gitWorktreeTreeFile(root, before, originalPath ?? path) : undefined,
      after: await gitWorktreeTreeFile(root, after, path)
    })));
    await this.openDiff(title, comparisons);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const content = this.diffContent.get(uri.authority)?.get((uri.query ?? "") + uri.path);
    if (content === undefined) throw new Error("This worktree comparison has expired. Open View Changes again.");
    return content;
  }

  private async openWorktreeDiff(review: WorktreeIndexReview, selected: WorktreeReviewEntry, selectedGroup: ChangeGroup): Promise<void> {
    const entries = review.files.filter((entry) => changeGroups.some(([group]) => this.inGroup(entry, group)));
    const files = await review.loadFiles(entries);
    const comparisons: { path: string; beforePath?: string; before?: Uint8Array | undefined; after?: Uint8Array | undefined }[] = [];
    const groups = new Set<string>();
    let reveal: string | undefined;
    for (const [group, label] of changeGroups) {
      for (const file of files) {
        if (!file.versions.length || !this.inGroup(file, group)) continue;
        const { before, after } = worktreeDiffSides(file, group);
        if (!before && !after) continue;
        const path = label + "/" + file.change.path;
        const renamed = (group === "staged" ? file.change.index : file.change.worktree) === "R" && file.change.originalPath;
        comparisons.push({ path, before: before?.bytes, after: after?.bytes, ...(renamed ? { beforePath: label + "/" + renamed } : {}) });
        groups.add(label);
        if (group === selectedGroup && file.change === selected.change) reveal = path;
      }
    }
    if (!reveal) throw new Error("Select a comparable file.");
    const branch = review.state.registration.branchRef?.slice("refs/heads/".length) ?? "Detached HEAD";
    const title = ["Worktree Changes", branch, ...(groups.size === 1 ? groups : [])].join(" · ");
    await this.openDiff(title, comparisons, reveal);
  }

  private async viewChanges(identity: GitWorktreeIdentity, title = "Worktree Changes"): Promise<void> {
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
    await this.openDiff(title, files);
  }

  private async openDiff(
    title: string, comparisons: readonly { path: string; beforePath?: string; before?: Uint8Array | undefined; after?: Uint8Array | undefined }[],
    reveal?: string
  ): Promise<void> {
    const id = randomUUID();
    const content = new Map<string, string>();
    const files: DiffFile[] = comparisons.filter(({ before, after }) => before || after).map((change) => {
      const uri = (side: "before" | "after", bytes: Uint8Array = new Uint8Array()) => {
        // The native file tree groups by URI path. Keep the side in the query for grouped changes.
        const query = reveal ? side : "";
        const path = reveal ? "/" + (side === "before" ? change.beforePath ?? change.path : change.path) : `/${side}/${change.path}`;
        content.set(query + path, bytes.includes(0) ? `Binary file (${bytes.length} bytes)\nSHA-256: ${contentHash(bytes)}` : Buffer.from(bytes).toString("utf8"));
        return vscode.Uri.from({ scheme: WORKTREE_DIFF_SCHEME, authority: id, path, query });
      };
      return { path: change.path, before: uri("before", change.before), after: uri("after", change.after) };
    });
    if (!files.length) throw new Error("No comparable changed files are available in this worktree.");
    this.rememberDiff(id, content);
    await showMultiFileDiff(title, vscode.Uri.from({ scheme: WORKTREE_DIFF_SCHEME, authority: id, path: "/changes" }), files, reveal);
  }

  private rememberDiff(id: string, content: Map<string, string>): void {
    this.diffContent.set(id, content);
    if (this.diffContent.size > 24) this.diffContent.delete(this.diffContent.keys().next().value!);
  }
}
