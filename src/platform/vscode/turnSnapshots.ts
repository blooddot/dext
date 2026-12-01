import { join, relative } from "node:path";
import * as vscode from "vscode";
import { gitWorktreeTreeFile } from "../node/worktreeGit.js";
import { worktreeRoot, type WorktreeExecutionScope } from "../../shared/contracts/worktree.js";
import { workspaceFileUri, worktreeUriAllowed } from "./contextHost.js";
import { readWorktreeSnapshot, type DirtyBaseline } from "./gitChanges.js";

/** How many turns of one conversation keep their file copies. They are content,
 * not history: enough to keep recent per-turn diffs readable, bounded on disk. */
const KEEP_TURNS = 100;

/** Copies the files each turn changed, so a turn can be compared with its own
 * starting point instead of the last commit. */
export class TurnSnapshots {
  private readonly root: string;
  private readonly startRoot: string;

  constructor(storage: vscode.Uri) {
    this.root = join(storage.fsPath, "turn-changes");
    this.startRoot = join(storage.fsPath, "turn-starts");
  }

  /** `path` is workspace-relative, which is also a valid relative path below the
   * turn's own directory. */
  private file(sessionId: string, turnId: string, path: string, root = this.root): vscode.Uri {
    return vscode.Uri.joinPath(vscode.Uri.file(join(root, sessionId, turnId)), ...path.split("/"));
  }

  /** The turn's own directory. It doubles as the stable id of the turn's diff
   * tab, so clicking another file of the same turn reuses that tab. */
  turnDirectory(sessionId: string, turnId: string): vscode.Uri {
    return vscode.Uri.file(join(this.root, sessionId, turnId));
  }

  async save(sessionId: string, turnId: string, paths: readonly string[], worktree?: WorktreeExecutionScope, baseline?: DirtyBaseline): Promise<void> {
    for (const path of paths) {
      const source = workspaceFileUri(path, worktree && worktreeRoot(worktree))?.uri;
      if (!source || (worktree && !await worktreeUriAllowed(worktree, source))) continue;
      if (worktree && baseline) {
        try {
          let before = baseline.contents.get(path);
          if (!baseline.contents.has(path) && baseline.head) {
            const gitPath = relative(worktree.identity.root, source.fsPath).replaceAll("\\", "/");
            before = await gitWorktreeTreeFile(worktree.identity.root, baseline.head, gitPath);
          }
          if (before) {
            await vscode.workspace.fs.createDirectory(vscode.Uri.file(join(this.startRoot, sessionId, turnId)));
            await vscode.workspace.fs.writeFile(this.file(sessionId, turnId, path, this.startRoot), before);
          }
        } catch {
          // Base content or snapshot storage can be unavailable at the end of a turn.
        }
      }
      try {
        const after = worktree
          ? (await readWorktreeSnapshot(source.fsPath))?.bytes ?? (baseline ? new Uint8Array() : undefined)
          : await vscode.workspace.fs.readFile(source);
        if (!after) continue;
        await vscode.workspace.fs.createDirectory(this.turnDirectory(sessionId, turnId));
        await vscode.workspace.fs.writeFile(this.file(sessionId, turnId, path), after);
      } catch {
        // The live file may be unreadable.
      }
    }
    await Promise.all([this.prune(this.root, sessionId), this.prune(this.startRoot, sessionId)]);
  }

  async find(sessionId: string, turnId: string, path: string, side: "start" | "end" = "end"): Promise<vscode.Uri | undefined> {
    const uri = this.file(sessionId, turnId, path, side === "start" ? this.startRoot : this.root);
    try {
      await vscode.workspace.fs.stat(uri);
      return uri;
    } catch {
      return undefined;
    }
  }

  /** What a turn's diff shows on its right: the project file itself when it still
   * holds exactly the turn's last content, so VS Code's own "open file" opens the
   * real file; once the file changed since, only the copy is that turn's content. */
  async end(sessionId: string, turnId: string, path: string, worktree?: WorktreeExecutionScope | null): Promise<vscode.Uri | undefined> {
    const copy = await this.find(sessionId, turnId, path);
    if (worktree === null) return copy;
    try {
      const live = workspaceFileUri(path, worktree ? worktreeRoot(worktree) : undefined)?.uri;
      if (!live || (worktree && !await worktreeUriAllowed(worktree, live))) return copy;
      if (!copy) return live;
      const current = worktree ? await readWorktreeSnapshot(live.fsPath) : undefined;
      // A live link opens its target in the editor. Use the saved link text for the diff.
      if (worktree && (!current || current.isSymbolicLink)) return copy;
      const bytes = current?.bytes ?? await vscode.workspace.fs.readFile(live);
      const same = Buffer.compare(bytes, await vscode.workspace.fs.readFile(copy)) === 0;
      return same ? live : copy;
    } catch {
      return copy;
    }
  }

  /** shortcut: pruned by turn count, not by history retention, so a deleted
   * conversation keeps its copies until newer turns push them out. */
  private async prune(root: string, sessionId: string): Promise<void> {
    try {
      const directory = vscode.Uri.file(join(root, sessionId));
      const turns = await vscode.workspace.fs.readDirectory(directory);
      if (turns.length <= KEEP_TURNS) return;
      const dated: { uri: vscode.Uri; mtime: number }[] = [];
      for (const [name] of turns) {
        const uri = vscode.Uri.joinPath(directory, name);
        dated.push({ uri, mtime: (await vscode.workspace.fs.stat(uri)).mtime });
      }
      dated.sort((a, b) => a.mtime - b.mtime);
      for (const entry of dated.slice(0, dated.length - KEEP_TURNS)) {
        await vscode.workspace.fs.delete(entry.uri, { recursive: true, useTrash: false });
      }
    } catch {
      // Cleanup is maintenance: never fail a turn over it.
    }
  }
}
