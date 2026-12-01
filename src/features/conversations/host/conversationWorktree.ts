import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { relative } from "node:path";
import type { GitWorktreeIdentity, GitWorktreeOrigin } from "../../../shared/contracts/worktree.js";
import {
  createGitWorktree, identifyGitWorktree, listGitWorktrees, revalidateGitWorktree, runWorktreeGit, WorktreeCreationError,
  type WorktreeCreationRequest
} from "../../../platform/node/worktreeGit.js";
import { insideRoot } from "../../../platform/node/insideRoot.js";
import type { DextHistorySession } from "../contracts/history.js";
import { worktreeRoot } from "../../../shared/contracts/worktree.js";
import type { ComposerWorktreeStatus, ConversationWorktreeBinding } from "../contracts/worktree.js";

interface WorktreeOriginStorage {
  get<T>(key: string): T | undefined;
  update(key: string, value: GitWorktreeOrigin): PromiseLike<void>;
}

interface ConversationWorktreeHost {
  /** A current, trusted local workspace folder, set by the VS Code host. */
  workspaceRoot(): string | undefined;
  origins?: WorktreeOriginStorage | undefined;
  open(binding: ConversationWorktreeBinding): Promise<DextHistorySession>;
}

function originKey(identity: GitWorktreeIdentity): string {
  const hash = createHash("sha256").update(JSON.stringify([
    identity.commonDir, identity.gitDir, identity.root, identity.gitDirFileId
  ])).digest("hex");
  return `dext.worktree.origin:${hash}`;
}

export class ConversationWorktrees {
  constructor(private readonly host: ConversationWorktreeHost) {}

  origin(identity: GitWorktreeIdentity): GitWorktreeOrigin | undefined {
    return this.host.origins?.get<GitWorktreeOrigin>(originKey(identity));
  }

  async current(session: DextHistorySession): Promise<ConversationWorktreeBinding> {
    if (session.resource) throw new Error("Worktrees are available in regular conversations.");
    const binding = await this.resolve(session.worktree);
    if (!binding) throw new Error("No Git worktrees are available in the current trusted local workspace.");
    return binding;
  }

  async status(session: DextHistorySession): Promise<ComposerWorktreeStatus> {
    const locked = Boolean(session.worktree?.locked || session.turns.length || session.providerSessions || session.forkProviderSessions);
    try {
      const binding = await this.current(session);
      const registration = (await listGitWorktrees(binding.identity.root)).find((item) => relative(item.root, binding.identity.root) === "");
      const branch = registration?.branchRef?.replace(/^refs\/heads\//u, "") ?? (registration?.detached ? "Detached HEAD" : undefined);
      return { path: worktreeRoot(binding), ...(branch ? { branch } : {}), locked };
    } catch (error) {
      return { locked, ...(session.worktree ? { path: worktreeRoot(session.worktree) } : {}),
        unavailable: error instanceof Error ? error.message : String(error) };
    }
  }

  async select(candidate: string): Promise<ConversationWorktreeBinding> {
    const workspace = this.host.workspaceRoot();
    if (!workspace) throw new Error("Selecting a worktree requires a trusted local workspace.");
    const identity = await identifyGitWorktree(workspace, candidate);
    if (this.host.workspaceRoot() !== workspace) throw new Error("The workspace changed while selecting a worktree.");
    return { identity, locked: false };
  }

  async resolve(binding?: ConversationWorktreeBinding): Promise<ConversationWorktreeBinding | undefined> {
    const workspace = this.host.workspaceRoot();
    if (!workspace) {
      if (binding) throw new Error("This worktree requires a trusted local workspace.");
      return undefined;
    }
    if (!binding) {
      const inside = await runWorktreeGit(workspace, ["rev-parse", "--is-inside-work-tree"]).catch(() => "");
      if (inside.trim() !== "true") return undefined;
      const identity = await identifyGitWorktree(workspace);
      const scopeRoot = await realpath(workspace);
      if (this.host.workspaceRoot() !== workspace) throw new Error("The workspace changed while preparing this conversation.");
      return { identity, locked: true, ...(relative(identity.root, scopeRoot) ? { scopeRoot } : {}) };
    }
    try {
      const identity = await revalidateGitWorktree(binding.identity);
      await identifyGitWorktree(workspace, identity.root);
      if (binding.scopeRoot) {
        const scope = await realpath(binding.scopeRoot);
        if (relative(scope, binding.scopeRoot) || !insideRoot(identity.root, scope) || !(await stat(scope)).isDirectory()) {
          throw new Error(`The original workspace folder "${binding.scopeRoot}" has moved or been replaced.`);
        }
      }
      if (this.host.workspaceRoot() !== workspace) throw new Error("The workspace changed while preparing this conversation.");
      return { ...binding, identity, locked: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Conversation worktree "${binding.identity.root}" is unavailable. ${reason}`, { cause: error });
    }
  }

  async create(session: DextHistorySession, request: WorktreeCreationRequest): Promise<DextHistorySession> {
    const workspace = this.host.workspaceRoot();
    if (!workspace || session.resource) {
      throw new Error("Creating a worktree requires a regular conversation in a trusted local workspace.");
    }
    const source = session.worktree?.identity ?? await identifyGitWorktree(workspace);
    if (this.host.workspaceRoot() !== workspace) throw new Error("The workspace changed while preparing the new worktree.");
    const origin = await this.createInWorktree(source, request);
    try {
      return await this.host.open({ identity: origin.identity, locked: false });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new WorktreeCreationError(
        `Git created the worktree at "${origin.identity.root}", but Dext could not open its conversation: ${reason}`,
        origin, error
      );
    }
  }

  async createInWorktree(source: GitWorktreeIdentity, request: WorktreeCreationRequest): Promise<GitWorktreeOrigin> {
    const workspace = this.host.workspaceRoot();
    if (!workspace) throw new Error("Creating a worktree requires a trusted local workspace.");
    await revalidateGitWorktree(source);
    await identifyGitWorktree(workspace, source.root);
    const authorize = (): void => {
      if (this.host.workspaceRoot() !== workspace) {
        throw new Error("The workspace changed before Git could create the worktree.");
      }
    };
    let origin: GitWorktreeOrigin;
    try {
      origin = await createGitWorktree(source, request, authorize);
    } catch (error) {
      const available = error instanceof WorktreeCreationError ? error.available : undefined;
      if (available) {
        // Git owns the registration. Best-effort source metadata helps the
        // management page recover even though the original Tab stays active.
        await this.remember(available).catch(() => undefined);
      }
      throw error;
    }
    try {
      await this.remember(origin);
      return origin;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new WorktreeCreationError(
        `Git created the worktree at "${origin.identity.root}", but Dext could not save its origin: ${reason}`,
        origin, error
      );
    }
  }

  private async remember(origin: GitWorktreeOrigin): Promise<void> {
    await this.host.origins?.update(originKey(origin.identity), origin);
  }
}
