import type { ConversationHistoryStore, DextHistorySession } from "../contracts/history.js";
import { conversationTitle } from "../presentation/historyRender.js";
import { turnChanges } from "../domain/turnDiff.js";
import type { OperationItem } from "../../../shared/contracts/operationResults.js";

export interface HistoryOperations {
  store: Pick<ConversationHistoryStore, "summaries" | "session">;
  title(id: string): string | undefined;
  hasSnapshots(sessionId: string, turnId: string, path: string): Promise<boolean>;
  save(markdown: string, signal?: AbortSignal): Promise<string | undefined>;
}

export function summaries(host: HistoryOperations): OperationItem<"HistorySummary">[] {
  return host.store.summaries(true).map(item => ({
    id: item.id, title: host.title(item.id) ?? conversationTitle(item), updatedAt: item.updatedAt,
    turnCount: item.turnCount, archived: item.archivedAt !== undefined
  })).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export async function changesFor(host: HistoryOperations, session: DextHistorySession, turnId?: string) {
  const items: OperationItem<"HistoryChange">[] = [];
  for (const record of session.turns) {
    if (turnId && record.id !== turnId) continue;
    for (const { path, reason } of turnChanges(record)) {
      const available = await host.hasSnapshots(session.id, record.id, path).catch(() => false);
      items.push({ sessionId: session.id, turnId: record.id, path, reason, available });
    }
  }
  return items;
}
