/** Physical identity captured by the host, independent of the current HEAD. */
export interface GitWorktreeIdentity {
  readonly root: string;
  readonly commonDir: string;
  readonly gitDir: string;
  readonly rootFileId?: string | undefined;
  readonly gitDirFileId?: string | undefined;
}

export interface WorktreeExecutionScope {
  readonly identity: GitWorktreeIdentity;
  /** Opening a subdirectory of the primary worktree keeps its existing scope. */
  readonly scopeRoot?: string;
}

export function worktreeRoot(scope: WorktreeExecutionScope): string {
  return scope.scopeRoot ?? scope.identity.root;
}

export interface GitWorktreeOrigin {
  readonly identity: GitWorktreeIdentity;
  readonly branchRef: string;
  readonly sourceHead: string;
  readonly sourceBranchRef?: string | undefined;
}

export interface WorktreeCommit {
  readonly oid: string;
  readonly subject: string;
}

export interface WorktreeFileDelta {
  readonly status: string;
  readonly path: string;
  readonly originalPath?: string;
}
