import { contentHash } from "../../../platform/node/hash.js";
import type { WorktreeMergeIntent, WorktreeMergeReceipt } from "../../../platform/node/worktreeMerge.js";
import type { GitWorktreeIdentity } from "../../../shared/contracts/worktree.js";
import type { WorktreeRemoval } from "../../../platform/node/worktreeCleanup.js";

export interface WorktreeJournalEntry {
  readonly intent: WorktreeMergeIntent;
  readonly receipt?: WorktreeMergeReceipt;
}

interface WorktreeJournalStorage {
  get<T>(key: string): T | undefined;
  update(key: string, value: readonly WorktreeJournalEntry[] | readonly WorktreeRemoval[] | string): PromiseLike<void>;
}

export class WorktreeJournal {
  constructor(private readonly storage: WorktreeJournalStorage) {}

  entries(commonDir: string): readonly WorktreeJournalEntry[] {
    return this.storage.get<WorktreeJournalEntry[]>(this.key(commonDir)) ?? [];
  }

  async writeIntent(intent: WorktreeMergeIntent): Promise<void> {
    const { commonDir } = intent.task.identity;
    await this.storage.update(this.key(commonDir), [...this.entries(commonDir), { intent }]);
  }

  async writeReceipt(receipt: WorktreeMergeReceipt): Promise<void> {
    const { commonDir } = receipt.intent.task.identity;
    const entries = this.entries(commonDir);
    if (!entries.some((entry) => entry.intent.id === receipt.intent.id)) throw new Error("The worktree merge intent is missing.");
    await this.storage.update(this.key(commonDir), entries.map((entry) => entry.intent.id === receipt.intent.id ? { ...entry, receipt } : entry));
  }

  target(identity: GitWorktreeIdentity): string | undefined {
    return this.storage.get<string>(this.targetKey(identity));
  }

  async selectTarget(identity: GitWorktreeIdentity, ref: string): Promise<void> {
    await this.storage.update(this.targetKey(identity), ref);
  }

  removals(commonDir: string): readonly WorktreeRemoval[] {
    return this.storage.get<WorktreeRemoval[]>(`dext.worktree.removals:${contentHash(commonDir)}`) ?? [];
  }

  async rememberRemoval(removal: WorktreeRemoval): Promise<void> {
    const { commonDir } = removal.identity;
    const previous = this.removals(commonDir).filter((item) => item.branchRef !== removal.branchRef);
    await this.storage.update(`dext.worktree.removals:${contentHash(commonDir)}`, [...previous, removal]);
  }

  private targetKey(identity: GitWorktreeIdentity): string {
    return `dext.worktree.target:${contentHash(JSON.stringify([identity.commonDir, identity.gitDir, identity.gitDirFileId]))}`;
  }

  private key(commonDir: string): string {
    return `dext.worktree.merges:${contentHash(commonDir)}`;
  }
}
