import * as vscode from "vscode";
import type { ConversationHistoryStore, DextHistoryRecord, DextHistorySession } from "../contracts/history.js";
import type { CompactForkRequest, ForkChoices } from "../contracts/protocol.js";
import { forkChoices } from "../domain/conversationFork.js";

/** Resolve saved Thinking only for an opened row. Never mutate the session used
 * by the coordinator or copy the source's interactive cards into the fork. */
export class CleanForkDisplay {
  private readonly parents = new WeakMap<DextHistorySession, { version: string; read: Promise<DextHistorySession | undefined> }>();

  async turn(history: ConversationHistoryStore, session: DextHistorySession, record: DextHistoryRecord): Promise<DextHistoryRecord> {
    const seen = new Set<string>([session.id]);
    let branch = session;
    let id = record.sourceTurnId;
    while (branch.forkSource?.mode === "clean" && id && !seen.has(branch.forkSource.sessionId)) {
      seen.add(branch.forkSource.sessionId);
      const parent = await this.parent(history, branch, branch.forkSource.sessionId);
      const original = parent?.turns.find(turn => turn.id === id);
      if (!parent || !original) break;
      if (original.process.length || original.timing) {
        return {
          ...record, process: original.process.filter(event => event.phase !== "todo" && event.phase !== "input"),
          ...(original.timing && { timing: original.timing })
        };
      }
      branch = parent;
      id = original.sourceTurnId;
    }
    return record;
  }

  // A source file contains every turn. Share its read while the branch is open.
  private parent(history: ConversationHistoryStore, branch: DextHistorySession, id: string): Promise<DextHistorySession | undefined> | undefined {
    const summary = history.summaries(true).find(item => item.id === id);
    if (!summary) {
      this.parents.delete(branch);
      return undefined;
    }
    const version = summary.contentVersion ?? `${summary.updatedAt}:${summary.turnCount}`;
    const cached = this.parents.get(branch);
    if (cached?.version === version) return cached.read;
    const read = history.session(id).catch(() => {
      if (this.parents.get(branch)?.read === read) this.parents.delete(branch);
      return undefined;
    });
    this.parents.set(branch, { version, read });
    return read;
  }
}

export async function handleCompactFork(history: ConversationHistoryStore, request: CompactForkRequest, post: (result: ForkChoices) => void): Promise<void> {
  if (request.forkMode === "choose") {
    const session = await history.session(request.sessionId);
    if (!session) throw new Error("Conversation not found in Dext history.");
    post(forkChoices(session, request.turnId));
    return;
  }
  if (request.forkMode === "selective" && (!request.turnId || !request.selectedIds?.length)) {
    throw new Error("Choose at least one turn to fork.");
  }
  await vscode.commands.executeCommand(request.turnId ? "dext.history.forkFromTurn" : "dext.history.forkConversation", request);
}
