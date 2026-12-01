import { htmlUiAdapter as ui } from "../../../shared/lib/ui/htmlUiAdapter.js";
import { Alert, Badge, Empty } from "../../../shared/lib/ui/feedback/feedbackComponents.js";
import { Input, NativeSelect } from "../../../shared/lib/ui/input/formComponents.js";
import { Button, Checkbox, Label } from "../../../shared/lib/ui/input/nativeControls.js";
import { Stack, Toolbar } from "../../../shared/lib/ui/layout/layoutComponents.js";
import type { HtmlFragment } from "../../../shared/lib/ui/htmlUiAdapter.js";

export interface WorktreeManagementRow {
  id: string;
  path: string;
  branch: string;
  source: string;
  status: string;
  conversations: readonly { id: string; title: string }[];
  unavailable?: string;
  changedFiles: number;
  removalBlocked?: string;
}

export interface WorktreeReviewView {
  source: { branch: string; path: string; head?: string };
  files: readonly { id: string; label: string; status: string; unavailable?: string }[];
  branches: readonly { ref: string; label: string }[];
  target?: string;
  preview?: {
    path?: string; head: string; kind: string; commits: readonly string[]; changes: number; conflicts: readonly string[]; blocked?: string;
    repairBlocked?: string;
  };
  notice?: string;
  conversations?: readonly { id: string; title: string }[];
  repairSession?: string;
  activeRepair?: boolean;
  repairChanges?: boolean;
  checks?: readonly { command: string; output?: string }[];
  conflict?: {
    path: string; ours: string; theirs: string;
    files: readonly { id: string; label: string; status: string; stages: string; manual?: string }[];
    staged: number;
    newResolutionPaths?: readonly string[];
  };
}

function renderReview(review: WorktreeReviewView, action: (name: string, label: string, id?: string, disabled?: string) => HtmlFragment): HtmlFragment {
  const { source, preview } = review;
  const paths = review.files.map((file) => ui.element("li", {}, [
    Label(ui, { class: "worktree-file" }, [Checkbox(ui, { "data-review-file": file.id, disabled: Boolean(file.unavailable) }),
      ui.element("span", {}, [file.label]), ui.element("small", {}, [file.status]), ...(file.unavailable ? [ui.element("small", {}, [file.unavailable])] : [])])
  ]));
  return ui.element("section", { class: "worktree-review", "aria-label": "Review and Merge" }, [
    ui.element("h2", {}, ["Source Worktree"]),
    ui.element("p", { class: "worktree-path" }, [`${source.branch} · ${source.path}${source.head ? ` · ${source.head}` : ""}`]),
    ...(review.notice ? [ui.element("p", { role: "status" }, [review.notice])] : []),
    ...(review.repairChanges ? [action("repairDiff", "View Repair Changes")] : []),
    ...(review.checks ? [ui.element("h2", {}, ["Repair Checks"]), ...(review.checks.length ? review.checks.map(({ command, output }) =>
      output !== undefined ? ui.element("details", {}, [ui.element("summary", {}, [command]), ui.element("pre", {}, [output])])
        : ui.element("p", {}, [`Not run: ${command}`])) : [Empty(ui, "No checks were reported by the Agent.")])] : []),
    ...(review.conflict ? [
      ui.element("h2", {}, ["Merge in Progress"]),
      ui.element("p", { class: "worktree-path" }, [`${review.conflict.path} · ${review.conflict.ours} ← ${review.conflict.theirs}`]),
      ui.element("p", {}, [`${review.conflict.files.length} unresolved · ${review.conflict.staged} staged`]),
      ui.element("ul", { class: "worktree-files" }, review.conflict.files.map((file) => ui.element("li", { class: "worktree-row" }, [
        ui.element("p", { class: "worktree-path" }, [file.label]), ui.element("p", {}, [`${file.status} · ${file.stages}`]),
        ...(file.manual ? [ui.element("p", {}, [file.manual])] : []),
        Toolbar(ui, `Actions for ${file.label}`, { class: "worktree-toolbar" }, [
          action("conflictDiff", "Review Resolution", file.id), action("mergeEditor", file.manual ? "Open for Manual Resolution" : "Open Merge Editor", file.id),
          action("stage", "Stage Resolution", file.id)
        ])
      ]))),
      ...(review.conflict.newResolutionPaths?.length ? [
        ui.element("p", {}, ["Review staged changes and select the new paths that resolve the rename conflicts. Unstage unrelated changes before continuing."]),
        ui.element("ul", { class: "worktree-files", "aria-label": "New rename resolution paths" }, review.conflict.newResolutionPaths.map((path, index) =>
          ui.element("li", {}, [Label(ui, { class: "worktree-file" }, [Checkbox(ui, { "data-resolution-path": String(index) }), path])])))
      ] : []),
      Toolbar(ui, "Merge operation", { class: "worktree-toolbar" }, [
        action("staged", "View Staged Changes", undefined, review.conflict.staged ? undefined : "No files have been staged."),
        action("continue", "Continue Merge", undefined, review.conflict.files.length ? "Resolve and stage every conflict before continuing." : undefined),
        action("abort", "Abort Merge")
      ])
    ] : [ui.element("h2", {}, ["Select Files to Commit"]), ...(paths.length ? [ui.element("ul", { class: "worktree-files" }, paths),
      Toolbar(ui, "Review source files", { class: "worktree-toolbar" }, [
        action("staged", "View Staged Changes"), action("working", "View Working Tree Changes"), action("selected", "View Selected Commit Changes")
      ]),
      Label(ui, { class: "worktree-field", for: "worktree-commit-message" }, ["Commit Message"]),
      Input(ui, { id: "worktree-commit-message" }), action("commit", "Commit Selected Files")]
      : [Empty(ui, "No uncommitted files.")])]),
    ui.element("h2", {}, ["Merge Target"]),
    Label(ui, { class: "worktree-field", for: "worktree-target" }, ["Target Branch"]),
    NativeSelect(ui, { id: "worktree-target" }, [
      ui.element("option", { value: "" }, ["Select a local branch"]),
      ...review.branches.map((branch) => ui.element("option", { value: branch.ref, selected: review.target === branch.ref }, [branch.label]))
    ]),
    action("preview", "Preview Merge"),
    ...(review.activeRepair || preview?.conflicts.length ? [
      Label(ui, { class: "worktree-field", for: "worktree-repair-session" }, ["Task Conversation"]),
      NativeSelect(ui, { id: "worktree-repair-session" }, [
        ui.element("option", { value: "" }, ["Select a task conversation"]),
        ...(review.conversations ?? []).map((session) => ui.element("option", { value: session.id, selected: session.id === review.repairSession }, [session.title]))
      ]),
      action("resolve", "Resolve with AI", undefined, !review.conversations?.length ? "Open a conversation bound to the task worktree first."
        : review.activeRepair ? undefined : preview?.repairBlocked)
    ] : []),
    ...(preview ? [
      ui.element("p", { class: "worktree-path" }, [`${preview.path ?? "Target branch is not checked out"} · ${preview.head}`]),
      ui.element("p", {}, [`${preview.kind} · ${preview.changes} changed ${preview.changes === 1 ? "file" : "files"}`]),
      ...(preview.blocked ? [Alert(ui, preview.blocked)] : []),
      ...(preview.commits.length ? [ui.element("ul", { "aria-label": "Incoming commits" }, preview.commits.map((commit) => ui.element("li", {}, [commit])))] : []),
      ...(preview.conflicts.length ? [ui.element("ul", { "aria-label": "Merge conflicts" }, preview.conflicts.map((conflict) => ui.element("li", {}, [conflict])))] : []),
      Toolbar(ui, "Merge preview actions", { class: "worktree-toolbar" }, [
        action("mergeDiff", "View Merge Changes", undefined, preview.changes ? undefined : "There are no merge changes."),
        action("merge", "Merge into Target", undefined, preview.blocked),
        ...(preview.conflicts.length ? [action("repair", "Repair in Task Worktree", undefined, preview.repairBlocked)] : [])
      ])
    ] : [])
  ]);
}

export function renderWorktreeManagement(input: {
  revision: string; repository: string; rows: readonly WorktreeManagementRow[]; selected?: string; error?: string; review?: WorktreeReviewView;
  notice?: string;
  removedBranches?: readonly { id: string; label: string; target: string; blocked?: string }[];
}): string {
  const action = (name: string, label: string, id?: string, disabled?: string, session?: string) => Button(ui, {
    "data-worktree-action": name, ...(id ? { "data-worktree-id": id } : {}), ...(session ? { "data-session-id": session } : {}),
    ...(disabled ? { disabled: true, title: disabled, "aria-label": `${label}. ${disabled}` } : {})
  }, [label]);
  const selected = input.rows.find((row) => row.id === input.selected);
  const rows = (selected ? [selected] : input.rows).map((row) => Stack(ui, [
    ui.element("h2", {}, [row.branch]),
    ui.element("p", { class: "worktree-path" }, [row.path]),
    Badge(ui, row.source),
    row.unavailable ? Alert(ui, row.unavailable) : ui.element("p", {}, [row.status]),
    Toolbar(ui, "Worktree actions", { class: "worktree-toolbar" }, [
      action("folder", "Open Folder", row.id, row.unavailable),
      action("changes", "View Changes", row.id, row.unavailable ?? (row.changedFiles ? undefined : "No uncommitted changes.")),
      ...(selected ? [] : [action("review", "Review and Merge", row.id, row.unavailable)]),
      action("remove", "Remove Worktree", row.id, row.unavailable ?? row.removalBlocked),
      ...(!row.conversations.length
        ? [action("resume", "Resume Conversation", row.id, "No associated conversation.")]
        : row.conversations.map((session) => action("resume", `Resume Conversation · ${session.title}`, row.id, undefined, session.id)))
    ])
  ], { tag: "section", attributes: { class: "worktree-row", "data-worktree-row": row.id, "aria-label": row.branch } }));
  return ui.element("main", { id: "worktree-page", class: "worktree-page", "data-revision": input.revision }, [
    ui.element("h1", {}, [selected ? "Review and Merge" : "Manage Worktrees"]),
    ui.element("p", { class: "worktree-path" }, [input.repository]),
    Toolbar(ui, "Worktree management", { class: "worktree-toolbar" }, [action("refresh", "Refresh"), ...(selected ? [action("list", "Manage Worktrees")] : [])]),
    ...(input.error ? [Alert(ui, input.error, { role: "alert" })] : []),
    ...(input.notice ? [ui.element("p", { role: "status" }, [input.notice])] : []),
    ...(input.review ? [renderReview(input.review, action)] : rows.length ? rows : [Empty(ui, "This repository has no worktrees.")]),
    ...(!selected && input.removedBranches?.length ? [ui.element("section", { class: "worktree-review", "aria-label": "Branches without a worktree" }, [
      ui.element("h2", {}, ["Branches Without a Worktree"]),
      ...input.removedBranches.map((branch) => ui.element("p", { class: "worktree-toolbar" }, [
        ui.element("span", {}, [`${branch.label} → ${branch.target}`]), action("delete", "Delete Branch", branch.id, branch.blocked)
      ]))
    ])] : []),
    { html: `<script>
      const vscode = acquireVsCodeApi();
      const page = document.getElementById('worktree-page');
      if (vscode.getState()?.restoreFocus) {
        page.querySelector('[data-worktree-action="refresh"]')?.focus();
        vscode.setState({});
      }
      page.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-worktree-action]');
        if (!button || button.disabled) return;
        const action = button.dataset.worktreeAction;
        if (['refresh', 'review', 'list', 'preview', 'commit', 'merge', 'repair', 'resolve', 'stage', 'continue', 'abort', 'remove', 'delete'].includes(action)) vscode.setState({ restoreFocus: true });
        vscode.postMessage({ type: 'worktreeAction', action, revision: page.dataset.revision,
          id: button.dataset.worktreeId, sessionId: action === 'resolve' ? document.getElementById('worktree-repair-session').value || undefined : button.dataset.sessionId,
          ...(['preview', 'merge', 'mergeDiff', 'repair', 'resolve'].includes(action) ? { target: document.getElementById('worktree-target').value } : {}),
          ...(action === 'commit' || action === 'selected' ? { files: [...document.querySelectorAll('[data-review-file]:checked')].map(file => file.dataset.reviewFile) } : {}),
          ...(action === 'continue' ? { files: [...document.querySelectorAll('[data-resolution-path]:checked')].map(file => file.dataset.resolutionPath) } : {}),
          ...(action === 'commit' ? { message: document.getElementById('worktree-commit-message').value } : {}) });
      });
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'worktreeError') {
          let message = document.getElementById('worktree-error');
          if (!message) {
            message = document.createElement('p'); message.id = 'worktree-error';
            message.setAttribute('role', 'alert'); page.prepend(message);
          }
          message.textContent = event.data.message;
        }
      });
    </script>` }
  ]).html;
}
