import type { WorktreeExecutionScope } from "../../../shared/contracts/worktree.js";

export interface ConversationWorktreeBinding extends WorktreeExecutionScope {
  readonly locked: boolean;
}

export interface ConversationWorktreeView {
  readonly root: string;
  readonly locked: boolean;
}

export interface ComposerWorktreeStatus {
  readonly path?: string;
  readonly branch?: string;
  readonly locked: boolean;
  readonly unavailable?: string;
}
