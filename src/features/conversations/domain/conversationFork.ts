import type { DextHistoryRecord, DextHistorySession } from "../contracts/history.js";
import { readHistoryResponse } from "./historyResponse.js";

export const HISTORY_CONTEXT_LIMIT = 120_000;

export function historyAnswer(turn: DextHistoryRecord): string {
  const response = readHistoryResponse(turn);
  const text = response?.executions.map(({ result }) =>
    "text" in result && typeof result.text === "string" ? result.text : JSON.stringify(result)
  ).filter(Boolean).join("\n") ?? turn.output;
  return [text, turn.error && `[error] ${turn.error}`].filter(Boolean).join("\n");
}

export function historySection(turn: DextHistoryRecord, answer = historyAnswer(turn)): string {
  return `User: ${turn.input}\nAssistant: ${answer}`;
}

/** A copied answer cannot run a plan, open a spill file, or point at a native thread. */
export function cleanForkTurn(turn: DextHistoryRecord): DextHistoryRecord {
  const text = historyAnswer(turn);
  return {
    id: turn.id, createdAt: turn.createdAt, input: turn.input, process: [], output: text,
    ...(turn.title ? { title: turn.title } : {}),
    ...(turn.mode ? { mode: turn.mode } : {}),
    response: { kind: "workflow", executions: [{
      invocation: { kind: "invocation", method: "agent", arguments: [], source: "chat" },
      method: { id: "agent", title: "Agent", kind: "command", source: "builtin" },
      result: { kind: "agent", text }, durationMs: 0
    }] }
  };
}

export function needsHistory(session: DextHistorySession, turns: readonly DextHistoryRecord[] = session.turns): boolean {
  return !!session.priorCompaction || !!session.forkSource?.recall || turns.some(turn =>
    turn.timing?.compactions?.completed.length || (!turn.timing &&
      turn.process.some(event => event.phase === "compaction" && event.done && event.compactionResult)));
}

export function removeHistoryRows(session: DextHistorySession, start: number, count: number): void {
  const removed = session.turns.splice(start, count);
  if (needsHistory(session, removed) && !session.forkSource?.recall) session.priorCompaction = true;
}

export function forkCandidates(session: DextHistorySession, turnId?: string): DextHistoryRecord[] {
  const end = turnId === undefined ? session.turns.length : session.turns.findIndex(turn => turn.id === turnId) + 1;
  if (!end) throw new Error("Conversation turn not found.");
  return session.turns.slice(0, end);
}

export function forkChoices(session: DextHistorySession, turnId?: string) {
  const turns = forkCandidates(session, turnId);
  return {
    type: "forkChoices" as const, sessionId: session.id, turnId: turns.at(-1)!.id,
    turns: turns.map(turn => {
      const answer = historyAnswer(turn);
      return {
        id: turn.id, input: (turn.title || turn.input).slice(0, 280), answer: answer.slice(0, 240),
        chars: historySection(turn, answer).length
      };
    })
  };
}
