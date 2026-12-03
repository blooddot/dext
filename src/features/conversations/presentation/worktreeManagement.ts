import { htmlUiAdapter as ui } from "../../../shared/lib/ui/htmlUiAdapter.js";
import { Alert, Badge, Empty } from "../../../shared/lib/ui/feedback/feedbackComponents.js";
import { Input, NativeSelect } from "../../../shared/lib/ui/input/formComponents.js";
import { Button, Checkbox, Label } from "../../../shared/lib/ui/input/nativeControls.js";
import { Toolbar } from "../../../shared/lib/ui/layout/layoutComponents.js";
import type { HtmlFragment } from "../../../shared/lib/ui/htmlUiAdapter.js";
import type { WorktreeCommit, WorktreeFileDelta } from "../../../shared/contracts/worktree.js";
import { worktreeManagementScript } from "./worktreeManagementScript.js";

export interface WorktreeManagementRow {
  id: string;
  path: string;
  branch: string;
  source: string;
  status: string;
  conversations: readonly { id: string; title: string }[];
  unavailable?: string;
  changedFiles: number;
  distance?: { ahead: number; behind: number };
  removalBlocked?: string;
}

type ReviewTab = "changes" | "commits" | "merge";
type FileAction = "staged" | "working" | "untracked";
type WorktreeAction = (name: string, label: string, id?: string, disabled?: string, session?: string, title?: string) => HtmlFragment;

function worktreeProgress(id: string, text = "", hidden = true, className = ""): HtmlFragment {
  return ui.element("div", { id, class: `worktree-progress ${className}`.trim(), role: "status", hidden }, [
    ui.element("span", { class: "codicon codicon-loading codicon-modifier-spin", "aria-hidden": "true" }, []),
    ui.element("span", { "data-progress-label": true }, [text])
  ]);
}

export interface WorktreeReviewView {
  source: { branch: string; path: string; scope?: string; head?: string };
  files: readonly {
    id: string; key: string; label: string; kind: "tracked" | "renamed" | "unmerged" | "untracked";
    index: string; working: string; unavailable?: string;
  }[];
  branches: readonly { ref: string; label: string; path?: string }[];
  target?: string;
  comparison?: { sourceOnly: readonly WorktreeCommit[]; targetOnly: readonly WorktreeCommit[] };
  comparisonError?: string;
  indexBlocked?: string;
  commitBlocked?: string;
  previewError?: string;
  previewFeedback?: string;
  preview?: {
    path?: string; head: string; kind: string; commits: readonly WorktreeCommit[]; changes: readonly WorktreeFileDelta[];
    conflicts: readonly string[]; targetChanges: number; blocked?: string; repairBlocked?: string;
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

type ChangeFile = WorktreeReviewView["files"][number];
interface ChangeDirectory {
  folders: Map<string, ChangeDirectory>;
  files: ChangeFile[];
}

function changeFileButton(file: ChangeFile, group: FileAction, name: string): HtmlFragment {
  const status = group === "staged" ? file.index : group === "working" ? file.working : "?";
  return Button(ui, {
    class: "worktree-change-entry", "data-change-id": file.id, "data-change-path": file.key, "data-change-label": file.label,
    "data-index-eligible": String(!file.unavailable), "aria-pressed": "false",
    title: file.unavailable ?? `${file.label}\nDouble-click or press Shift+Enter to ${group === "staged" ? "unstage" : "stage"}`
  }, [ui.element("span", { class: "worktree-file-status", "data-status": status, "aria-hidden": "true" }, [status]),
    ui.element("span", {}, [name])]);
}

function renderChangeTree(files: readonly ChangeFile[], group: FileAction): HtmlFragment {
  const root: ChangeDirectory = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const name of file.key.split("/").slice(0, -1)) {
      let child = node.folders.get(name);
      if (!child) {
        child = { folders: new Map(), files: [] };
        node.folders.set(name, child);
      }
      node = child;
    }
    node.files.push(file);
  }
  const entries = (node: ChangeDirectory, prefix: string): HtmlFragment[] => [
    ...[...node.folders].map(([name, child]) => {
      const path = prefix + name;
      return ui.element("li", {}, [ui.element("details", {
        open: true, "data-change-directory": `${group}:${path}`
      }, [
        ui.element("summary", { title: `${path}\nDouble-click or press Shift+Enter to move changes in this folder` }, [
          ui.element("span", { class: "codicon codicon-folder", "aria-hidden": "true" }, []), name
        ]),
        ui.element("ul", {}, entries(child, path + "/"))
      ])]);
    }),
    ...node.files.map((file) => ui.element("li", {}, [changeFileButton(file, group, file.key.split("/").at(-1) ?? file.label)]))
  ];
  return ui.element("ul", { "data-change-layout": "tree" }, entries(root, ""));
}

function renderChangeGroup(name: string, group: FileAction, files: readonly ChangeFile[], blocked?: string): HtmlFragment {
  const toIndex = group !== "staged";
  const label = toIndex ? `Stage All ${name}` : "Unstage All";
  const disabled = blocked ?? (!files.some(({ unavailable }) => !unavailable) ? "No eligible files." : undefined);
  const chevron = group === "working" ? "chevron-down" : "chevron-up";
  return ui.element("section", { class: "worktree-change-group", "data-change-group": group, "aria-label": name }, [
    ui.element("header", {}, [
      ui.element("h3", {}, [`${name} (${files.length})`]),
      Button(ui, { class: "worktree-index-arrow", "data-index-action": toIndex ? "stageFiles" : "unstageFiles",
        "aria-label": label, title: disabled ?? label, disabled: Boolean(disabled) }, [
        ui.element("span", { class: "worktree-index-chevrons", "aria-hidden": "true" }, [
          ui.element("i", { class: `codicon codicon-${chevron}` }, []),
          ui.element("i", { class: `codicon codicon-${chevron}` }, [])
        ])
      ])
    ]),
    ...(files.length ? [
      renderChangeTree(files, group),
      ui.element("ul", { "data-change-layout": "list", hidden: true }, files.map((file) =>
        ui.element("li", {}, [changeFileButton(file, group, file.label)])))
    ] : [])
  ]);
}

function renderChanges(review: WorktreeReviewView, action: WorktreeAction): HtmlFragment[] {
  const visible = review.files.filter(({ kind }) => kind !== "unmerged");
  const conflicts = review.files.length - visible.length;
  const staged = visible.filter(({ kind, index }) => kind !== "untracked" && index !== ".");
  const blocked = review.indexBlocked ?? review.commitBlocked ?? (staged.some(({ unavailable }) => unavailable)
    ? "Some staged files could not be reviewed." : undefined);
  return [
    ...(conflicts ? [Alert(ui, `${conflicts} unresolved ${conflicts === 1 ? "file" : "files"}. See Merge for the current Git operation.`)] : []),
    ui.element("section", { class: "worktree-commit-form", "data-staged-count": String(staged.length),
      "data-commit-blocked": String(Boolean(blocked)) }, [
      Label(ui, { class: "worktree-field", for: "worktree-commit-message" }, ["Commit Message"]),
      ui.element("div", { class: "worktree-toolbar" }, [
        Input(ui, { id: "worktree-commit-message" }),
        action("commit", "Commit", undefined, blocked ?? (!staged.length ? "Stage files before committing." : undefined))
      ])
    ]),
    ui.element("section", { class: "worktree-change-browser", "data-index-blocked": String(Boolean(review.indexBlocked)) }, [
      ui.element("div", { class: "worktree-change-sidebar" }, [
        Toolbar(ui, "Change layout", { class: "worktree-layout-picker worktree-toolbar" }, [
          Button(ui, { "data-layout-mode": "tree", "aria-pressed": "true" }, ["Tree"]),
          Button(ui, { "data-layout-mode": "list", "aria-pressed": "false" }, ["List"])
        ]),
        renderChangeGroup("Unstaged", "working", visible.filter(({ kind, working }) => kind !== "untracked" && working !== "."), review.indexBlocked),
        renderChangeGroup("Staged", "staged", staged, review.indexBlocked),
        renderChangeGroup("Untracked", "untracked", visible.filter(({ kind }) => kind === "untracked"), review.indexBlocked)
      ]),
      ui.element("section", { class: "worktree-inline-diff", "aria-label": "File changes" }, [
        ui.element("div", { class: "worktree-diff-heading" }, [
          ui.element("div", {}, [
            ui.element("strong", { id: "worktree-diff-path" }, [review.files.length ? "Select a file" : "No uncommitted files."]),
            ui.element("span", { id: "worktree-diff-group", class: "worktree-muted" }, [])
          ]),
          action("openFileDiff", "Open Native Diff")
        ]),
        ui.element("div", { id: "worktree-file-diff", class: "worktree-diff-body" }, [
          ui.element("div", { class: "worktree-diff-status" }, [
            worktreeProgress("worktree-diff-progress", "Loading diff…"),
            ui.element("div", { id: "worktree-diff-note", role: "status", hidden: true }, [])
          ]),
          ui.element("div", { id: "worktree-diff-editor", class: "worktree-diff-editor", hidden: true }, [])
        ])
      ])
    ])
  ];
}

function renderCommits(name: string, commits: readonly WorktreeCommit[], action: WorktreeAction): HtmlFragment {
  return ui.element("section", { class: "worktree-section" }, [
    ui.element("h3", {}, [`${name} (${commits.length})`]),
    ...(commits.length ? [ui.element("ul", { class: "worktree-file-list", "aria-label": name }, commits.map(({ oid, subject }) =>
      ui.element("li", {}, [
        ui.element("code", { title: oid }, [oid.slice(0, 8)]),
        action("commitDiff", subject || "No commit message", oid, undefined, undefined, `Open changes for ${oid.slice(0, 8)}`)
      ])))] : [ui.element("p", { class: "worktree-muted" }, ["No commits."])])
  ]);
}

function renderConflict(conflict: NonNullable<WorktreeReviewView["conflict"]>, action: WorktreeAction): HtmlFragment {
  return ui.element("section", { class: "worktree-section" }, [
    ui.element("h3", {}, ["Merge in Progress"]),
    ui.element("p", { class: "worktree-path" }, [conflict.path]),
    ui.element("p", { class: "worktree-path" }, [`${conflict.ours} ← ${conflict.theirs}`]),
    ui.element("p", {}, [`${conflict.files.length} unresolved · ${conflict.staged} staged`]),
    ui.element("ul", { class: "worktree-conflicts" }, conflict.files.map((file) => ui.element("li", {}, [
      ui.element("p", { class: "worktree-path" }, [file.label]),
      ui.element("small", { class: "worktree-muted" }, [`${file.status} · ${file.stages}`]),
      ...(file.manual ? [ui.element("p", {}, [file.manual])] : []),
      Toolbar(ui, `Actions for ${file.label}`, { class: "worktree-toolbar" }, [
        action("conflictDiff", "Review Resolution", file.id),
        action("mergeEditor", file.manual ? "Open for Manual Resolution" : "Open Merge Editor", file.id),
        action("stage", "Stage Resolution", file.id)
      ])
    ]))),
    ...(conflict.newResolutionPaths?.length ? [
      ui.element("p", {}, ["Review staged changes and select the new paths that resolve the rename conflicts. Unstage unrelated changes before continuing."]),
      ui.element("ul", { class: "worktree-options", "aria-label": "New rename resolution paths" }, conflict.newResolutionPaths.map((path, index) =>
        ui.element("li", {}, [Label(ui, {}, [Checkbox(ui, { "data-resolution-path": String(index) }), path])])))
    ] : []),
    Toolbar(ui, "Merge operation", { class: "worktree-toolbar" }, [
      action("staged", "View Staged Changes", undefined, conflict.staged ? undefined : "No files have been staged."),
      action("continue", "Continue Merge", undefined, conflict.files.length ? "Resolve and stage every conflict before continuing." : undefined),
      action("abort", "Abort Merge")
    ])
  ]);
}

function renderRepair(review: WorktreeReviewView, action: WorktreeAction): HtmlFragment {
  return ui.element("section", { class: "worktree-section", ...(review.conflict ? {} : { "data-target-result": true }) }, [
    ui.element("h3", {}, ["Conflict Resolution"]),
    ...(review.repairChanges ? [action("repairDiff", "View Repair Changes")] : []),
    ...(review.checks ? [ui.element("h4", {}, ["Repair Checks"]), ...(review.checks.length ? review.checks.map(({ command, output }) =>
      output !== undefined ? ui.element("details", {}, [ui.element("summary", {}, [command]), ui.element("pre", {}, [output])])
        : ui.element("p", {}, [`Not run: ${command}`])) : [Empty(ui, "No checks were reported by the Agent.")])] : []),
    ...(review.preview?.conflicts.length && !review.conflict ? [action("repair", "Start Manual Resolution", undefined, review.preview.repairBlocked)] : []),
    ...(review.activeRepair || review.preview?.conflicts.length ? [
      Label(ui, { class: "worktree-field", for: "worktree-repair-session" }, ["Task Conversation"]),
      NativeSelect(ui, { id: "worktree-repair-session" }, [
        ui.element("option", { value: "" }, ["Select a task conversation"]),
        ...(review.conversations ?? []).map((session) => ui.element("option", { value: session.id, selected: session.id === review.repairSession }, [session.title]))
      ]),
      action("resolve", "Resolve with AI", undefined, !review.conversations?.length ? "Open a conversation bound to the task worktree first."
        : review.activeRepair ? undefined : review.preview?.repairBlocked)
    ] : [])
  ]);
}

function renderMerge(review: WorktreeReviewView, action: WorktreeAction): HtmlFragment[] {
  const { preview, source } = review;
  const target = review.branches.find(({ ref }) => ref === review.target);
  const disabled = !review.source.head || review.source.branch === "Detached HEAD"
    ? "Check out a source branch with a commit before previewing a merge." : undefined;
  const previewButton = Button(ui, {
    "data-worktree-action": "preview", ...(disabled ? { "data-unavailable": "true", title: disabled } : {}),
    class: "worktree-action-button", disabled: !review.target || Boolean(disabled)
  }, [preview ? "Refresh Preview" : "Preview Merge"]);
  return [
    Toolbar(ui, "Merge branches", { class: "worktree-toolbar worktree-preview-toolbar" }, [
      ui.element("div", { class: "worktree-merge-field" }, [
        ui.element("span", { class: "worktree-field" }, ["Source Branch"]),
        ui.element("code", { class: "worktree-merge-source", title: [source.path, source.head].filter(Boolean).join(" · ") }, [source.branch])
      ]),
      ui.element("span", { class: "worktree-merge-direction", "aria-hidden": "true" }, ["→"]),
      ui.element("div", { class: "worktree-merge-field worktree-target-picker" }, [
        Label(ui, { class: "worktree-field", for: "worktree-target" }, ["Target Branch"]),
        NativeSelect(ui, { id: "worktree-target", disabled: Boolean(review.conflict), title: target?.path ?? "" }, [
          ui.element("option", { value: "" }, ["Select a local branch"]),
          ...review.branches.map((branch) => ui.element("option", {
            value: branch.ref, selected: review.target === branch.ref, ...(branch.path ? { "data-path": branch.path } : {})
          }, [`${branch.label}${branch.path ? "" : " · Not checked out"}`]))
        ])
      ]),
      ...(review.conflict ? [] : [previewButton, worktreeProgress("worktree-preview-progress")])
    ]),
    ...(review.conflict ? [renderConflict(review.conflict, action)] : [
      ui.element("p", { "data-target-stale": true, hidden: true, class: "worktree-muted" }, ["Preview the selected target to update the merge results."]),
      ...(review.previewError ? [ui.element("div", { "data-target-result": true }, [Alert(ui, review.previewError, { role: "alert" })])] : []),
      ...(preview ? [ui.element("div", { "data-target-result": true, class: "worktree-merge-result" }, [
        ...(review.previewFeedback ? [ui.element("p", { role: "status", class: "worktree-preview-feedback" }, [review.previewFeedback])] : []),
        ui.element("div", { class: "worktree-merge-summary" }, [
          Badge(ui, preview.kind),
          ui.element("span", {}, [`${preview.changes.length} changed ${preview.changes.length === 1 ? "file" : "files"}`]),
          ui.element("code", { title: preview.head }, [preview.head.slice(0, 8)])
        ]),
        ...(preview.blocked ? [ui.element("div", { class: "worktree-blocked" }, [
          Alert(ui, preview.blocked), ...(preview.targetChanges ? [action("targetChanges", "View Target Changes")] : [])
        ])] : []),
        ...(preview.conflicts.length ? [ui.element("section", { class: "worktree-section" }, [
          ui.element("h3", {}, [`Conflicts (${preview.conflicts.length})`]),
          ui.element("ul", { class: "worktree-options", "aria-label": "Merge conflicts" }, preview.conflicts.map((conflict) => ui.element("li", {}, [conflict])))
        ])] : []),
        renderCommits("Incoming Commits", preview.commits, action),
        ui.element("section", { class: "worktree-section" }, [
          ui.element("h3", {}, ["Merge Changes"]),
          ...(preview.changes.length ? [ui.element("ul", { class: "worktree-file-list" }, preview.changes.map(({ path, originalPath, status }, index) =>
            ui.element("li", {}, [
              ui.element("span", { class: "worktree-file-status", "aria-label": "Git file status" }, [status]),
              action("mergeDiff", originalPath ? `${originalPath} → ${path}` : path, String(index))
            ])))] : [ui.element("p", { class: "worktree-muted" }, ["No files."])])
        ]),
        Toolbar(ui, "Merge actions", { class: "worktree-toolbar" }, [
          action("mergeDiff", "View Merge Changes", undefined, preview.changes.length ? undefined : "There are no merge changes."),
          action("merge", "Merge into Target", undefined, preview.blocked)
        ])
      ])] : [])
    ]),
    ...(review.activeRepair || review.repairChanges || review.checks || preview?.conflicts.length ? [renderRepair(review, action)] : [])
  ];
}

const selectComparisonTarget = "Select a target branch in Merge to compare commits.";

const reviewTabs = [["changes", "Changes"], ["commits", "Commits"], ["merge", "Merge"]] as const;

function renderReview(review: WorktreeReviewView, action: WorktreeAction, view: ReviewTab): HtmlFragment {
  const { source, comparison } = review;
  const content = {
    changes: renderChanges(review, action),
    commits: [
      ui.element("div", { "data-target-stale": true, hidden: true, class: "worktree-toolbar" }, [
        action("compare", "Compare Branches", undefined, source.head ? undefined : "The source worktree has no commits.")
      ]),
      ...(source.head ? [ui.element("p", { id: "worktree-compare-no-target", class: "worktree-muted", hidden: true }, [selectComparisonTarget])] : []),
      ui.element("div", { "data-target-result": true }, [
        ...(comparison ? [renderCommits("Source-only Commits", comparison.sourceOnly, action), renderCommits("Target-only Commits", comparison.targetOnly, action)]
          : review.comparisonError ? [Alert(ui, review.comparisonError, { role: "alert" }), action("compare", "Compare Branches")]
            : [Empty(ui, source.head ? selectComparisonTarget : "The source worktree has no commits.")])
      ])
    ],
    merge: renderMerge(review, action)
  };
  return ui.element("section", { class: "worktree-review", id: "worktree-review", "aria-label": "Worktree review", "data-view": view }, [
    ui.element("div", { role: "tablist", "aria-label": "Worktree review", class: "worktree-tabs" }, reviewTabs.map(([id, label]) =>
      Button(ui, { id: `worktree-tab-${id}`, role: "tab", "data-view": id, "aria-controls": `worktree-panel-${id}`, "aria-selected": String(view === id), tabindex: view === id ? "0" : "-1" }, [label]))),
    ...(review.notice ? [ui.element("p", { role: "status", class: "worktree-notice" }, [review.notice])] : []),
    ...reviewTabs.map(([id]) => ui.element("section", {
      id: `worktree-panel-${id}`, role: "tabpanel", "data-view": id, "aria-labelledby": `worktree-tab-${id}`, hidden: view !== id,
      class: "worktree-tab-panel"
    }, content[id]))
  ]);
}

export function renderWorktreeManagement(input: {
  revision: string; repository: string; rows: readonly WorktreeManagementRow[]; selected?: string; error?: string; review?: WorktreeReviewView;
  notice?: string; comparisonBase?: string; view?: ReviewTab; committed?: boolean;
  initialLoad?: "loading" | "failed";
  removedBranches?: readonly { id: string; label: string; target: string; blocked?: string }[];
}): string {
  const action: WorktreeAction = (name, label, id, disabled, session, title) => {
    const tooltip = disabled ?? title;
    return Button(ui, {
      "data-worktree-action": name, ...(id ? { "data-worktree-id": id } : {}), ...(session ? { "data-session-id": session } : {}),
      ...(tooltip ? { title: tooltip } : {}),
      class: name === "create" || name === "commit" || name === "merge" ? "worktree-action-button worktree-primary" : "worktree-action-button",
      disabled: Boolean(disabled), ...(disabled ? { "aria-label": `${label}. ${disabled}` } : {})
    }, [label]);
  };
  const view = input.review?.conflict ? "merge" : input.view ?? "changes";
  const loading = input.initialLoad === "loading";
  const rows = input.rows.map((row) => ui.element("li", {
    class: "worktree-list-item", "data-worktree-row": row.id, "data-selected": String(row.id === input.selected)
  }, [
    Button(ui, {
      class: "worktree-select", "data-worktree-action": "review", "data-worktree-id": row.id, "aria-pressed": String(row.id === input.selected),
      disabled: loading || Boolean(row.unavailable), ...(row.unavailable ? { title: row.unavailable } : {})
    }, [
      ui.element("strong", { title: row.branch }, [row.branch]),
      ui.element("span", { class: "worktree-path", title: row.path }, [row.path]),
      ...(loading || row.unavailable ? [] : [ui.element("span", { class: "worktree-row-status", title: row.status }, [row.status])])
    ]),
    ...(loading ? [] : [ui.element("details", { class: "worktree-row-actions" }, [
      ui.element("summary", { title: `Actions for ${row.branch}`, "aria-label": `Actions for ${row.branch}` }, ["⋯"]),
      ui.element("div", { class: "worktree-menu" }, [
        action("folder", "Open Folder", row.id, row.unavailable),
        action("changes", "View Changes", row.id, row.unavailable),
        ...(!row.conversations.length ? [action("resume", "Resume Conversation", row.id, "No associated conversation.")]
          : row.conversations.map((session) => action("resume", `Resume Conversation · ${session.title}`, row.id, undefined, session.id, session.title))),
        action("remove", "Remove Worktree", row.id, row.unavailable ?? row.removalBlocked),
        ...((row.unavailable ?? row.removalBlocked) ? [
          ui.element("p", { class: "worktree-menu-reason" }, [row.unavailable ?? row.removalBlocked ?? ""])
        ] : [])
      ])
    ]),
    ui.element("div", { class: "worktree-row-details" }, [
      ...(row.unavailable ? [Alert(ui, row.unavailable)] : []),
      ...(row.distance ? [ui.element("span", { "data-target-result": true }, [`↑ ${row.distance.ahead} ahead · ↓ ${row.distance.behind} behind`])] : []),
      ...(row.source === "Created by Dext" ? [Badge(ui, row.source)] : [ui.element("span", {}, [row.source])]),
      ...(row.conversations.length ? [ui.element("span", {}, [`${row.conversations.length} ${row.conversations.length === 1 ? "conversation" : "conversations"}`])] : [])
    ])])
  ]));
  const scope = input.review?.source.scope ?? input.review?.source.path;
  return ui.element("main", {
    id: "worktree-page", class: "worktree-page", "data-revision": input.revision, "data-view": view,
    ...(scope ? { "data-scope": scope } : {}), "data-committed": String(Boolean(input.committed))
  }, [
    ui.element("header", { class: "worktree-page-header" }, [
      ui.element("div", {}, [
        ui.element("h1", {}, ["Manage Worktrees"]),
        ...(input.repository ? [ui.element("div", { class: "worktree-path worktree-muted" }, [input.repository])] : [])
      ]),
      Toolbar(ui, "Worktree management", { class: "worktree-toolbar" }, [
        ...(input.initialLoad ? [] : [action("create", "New Worktree")]),
        action("refresh", input.initialLoad === "failed" ? "Retry" : "Refresh",
          undefined, input.initialLoad === "loading" ? "Worktrees are loading." : undefined)
      ])
    ]),
    worktreeProgress("worktree-action-status"),
    ui.element("div", { id: "worktree-error", role: "alert", hidden: !input.error }, input.error ? [input.error] : []),
    ...(input.notice ? [ui.element("p", { role: "status", class: "worktree-notice" }, [input.notice])] : []),
    ...(loading ? [worktreeProgress("worktree-initial-load", rows.length ? "Loading worktree status…" : "Loading worktrees…", false, "worktree-initial-load")] : []),
    ...(!input.initialLoad || (loading && rows.length) ? [ui.element("div", { class: "worktree-layout" }, [
      ui.element("nav", { class: "worktree-nav", "aria-label": "Worktrees" }, [
        ui.element("h2", {}, ["Worktrees"]),
        ...(input.comparisonBase ? [ui.element("p", { class: "worktree-muted", "data-target-result": true }, [`Compared with ${input.comparisonBase}`])] : []),
        ui.element("p", { class: "worktree-muted", "data-target-stale": true, hidden: true }, ["Comparison needs a refresh."]),
        ...(rows.length ? [ui.element("ul", { class: "worktree-list" }, rows)] : [Empty(ui, "This repository has no worktrees.")]),
        ...(input.removedBranches?.length ? [ui.element("details", { class: "worktree-removed" }, [
          ui.element("summary", {}, ["Branches Without a Worktree"]),
          ...input.removedBranches.map((branch) => ui.element("div", { class: "worktree-branch-cleanup" }, [
            ui.element("code", {}, [`${branch.label} → ${branch.target}`]), action("delete", "Delete Branch", branch.id, branch.blocked)
          ]))
        ])] : [])
      ]),
      input.review ? renderReview(input.review, action, view)
        : ui.element("section", { class: "worktree-review worktree-start" }, loading ? [] : [Empty(ui, "Select a worktree to review its changes.")])
    ])] : []),
    { html: `<script>${worktreeManagementScript}</script>` }
  ]).html;
}
