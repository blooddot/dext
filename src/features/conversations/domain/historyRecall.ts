import type { ConversationHistoryStore, DextHistorySession } from "../contracts/history.js";
import { historySection } from "./conversationFork.js";
import { turnSearchText } from "./historyResponse.js";

const PAGE_SIZE = 20;
const READ_CHARS = 12_000;

export const HISTORY_TOOLS = [
  { name: "list_history", description: "List earlier turns, newest first, including the available parent history.", fields: {} },
  { name: "search_history", description: "Find prior decisions, plans or progress by keyword. Search before asking the user to repeat context.", fields: { query: { type: "string" } } },
  { name: "read_history", description: "Read a turn by id returned by list_history or search_history. Set tools to read saved tool output instead.", fields: { id: { type: "string" }, tools: { type: "boolean" } } }
].map(({ name, description, fields }) => ({
  name, description, annotations: { readOnlyHint: true },
  inputSchema: { type: "object", properties: { ...fields, offset: { type: "integer", minimum: 0 } },
    required: Object.keys(fields).filter(key => key !== "tools"), additionalProperties: false }
}));

export type HistoryLookup = (name: string, args: unknown) => Promise<string>;

/** Resolve a branch from the host's own metadata. Callers can never choose a session ID. */
export function historyLookup(history: ConversationHistoryStore, current: DextHistorySession): HistoryLookup {
  return async (name, args) => {
    if (!HISTORY_TOOLS.some(tool => tool.name === name)) throw new Error("Unknown history tool.");
    const params = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const offset = params.offset ?? 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid history offset.");
    const query = typeof params.query === "string" ? params.query.trim().toLowerCase() : "";
    if (name === "search_history" && !query) throw new Error("A history search query is required.");
    const read = name === "read_history";
    const matches: { id: string; excerpt: string }[] = [];
    let skipped = 0;
    let target = params.id;
    let alreadyListed = new Set<string>();
    const seen = new Set<string>();
    let session = current;
    let end = session.turns.length;
    while (!seen.has(session.id)) {
      seen.add(session.id);
      const copied = new Set<string>();
      for (let i = end - 1; i >= 0; i--) {
        const turn = session.turns[i]!;
        const id = `${seen.size - 1}:${turn.id}`;
        if (read) {
          if (target !== id) continue;
          // Selective copies can follow the row to its original tool output.
          if (params.tools === true && !turn.process.length && turn.sourceTurnId) {
            target = `${seen.size}:${turn.sourceTurnId}`;
            break;
          }
          const text = params.tools === true
            ? turn.process.filter(event => event.phase === "tool").map(event => [event.title, event.text].filter(Boolean).join("\n")).join("\n")
            : historySection(turn);
          return JSON.stringify({ id: params.id, text: text.slice(offset, offset + READ_CHARS),
            ...(offset + READ_CHARS < text.length ? { nextOffset: offset + READ_CHARS } : {}) });
        }
        if (turn.sourceTurnId) copied.add(turn.sourceTurnId);
        if (alreadyListed.has(turn.id)) continue;
        const content = name === "search_history" ? turnSearchText(turn) : turn.input;
        const hit = content.toLowerCase().indexOf(query);
        if (hit < 0 || skipped++ < offset) continue;
        if (matches.length === PAGE_SIZE) return JSON.stringify({ matches, nextOffset: offset + PAGE_SIZE });
        const start = Math.max(0, hit - 75);
        matches.push({ id, excerpt: content.slice(start, start + 280) });
      }
      alreadyListed = copied;
      const source = session.forkSource;
      if (!source || seen.has(source.sessionId)) break;
      // Stop both copied-row lookups and explicit ancestor IDs at a Clean Fork.
      if (read && params.tools === true && source.mode === "clean") {
        throw new Error("Tool output from before a Clean Fork is only available in the UI.");
      }
      // A fork of an earlier copied row must not regain the parent's later turns.
      const cut = session === current ? source.turnId : session.turns[end - 1]?.sourceTurnId ?? source.turnId;
      const parent = await history.session(source.sessionId);
      if (!parent) break;
      end = parent.turns.findIndex(turn => turn.id === cut) + 1;
      if (!end) break;
      session = parent;
    }
    if (read) throw new Error("History turn not found in this conversation or its available ancestors.");
    return JSON.stringify({ matches });
  };
}
