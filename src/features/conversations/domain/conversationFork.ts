import type { InputExecutionResponse, RuntimeResponse, WorkflowStepResponse } from "../../../shared/contracts/types.js";
import type { DextHistoryRecord, DextHistorySession } from "../contracts/history.js";
import { resultCopyText, turnOutputCopyText, turnSteps } from "../presentation/turnPresentation.js";
import { readHistoryResponse } from "./historyResponse.js";

export const HISTORY_CONTEXT_LIMIT = 120_000;

function outputText(turn: DextHistoryRecord, response: InputExecutionResponse | undefined): string {
  return response ? turnOutputCopyText(turnSteps(response)) : turn.output;
}

export function historyAnswer(turn: DextHistoryRecord): string {
  const text = outputText(turn, readHistoryResponse(turn));
  return [text, turn.error && `[error] ${turn.error}`].filter(Boolean).join("\n");
}

export function historySection(turn: DextHistoryRecord, answer = historyAnswer(turn)): string {
  return `User: ${turn.input}\nAssistant: ${answer}`;
}

function textAnswer(text: string): RuntimeResponse {
  return {
    invocation: { kind: "invocation", method: "agent", arguments: [], source: "chat" },
    method: { id: "agent", title: "Agent", kind: "command", source: "builtin" },
    result: { kind: "agent", text }, durationMs: 0
  };
}

/** Preserve the read-only layout, never the call arguments, instructions or plan actions. */
function codeAnswer(response: InputExecutionResponse): InputExecutionResponse {
  const steps: WorkflowStepResponse[] = [];
  const executions: RuntimeResponse[] = [];
  for (const step of turnSteps(response)) {
    if (step.quiet) continue;
    if (!step.response) {
      steps.push(step);
      continue;
    }
    const { result, patchApplication, method } = step.response;
    let answer: RuntimeResponse;
    if (result.kind === "view") {
      answer = {
        invocation: { kind: "invocation", method: method.id, arguments: [], source: "code" },
        method, result, durationMs: 0
      };
    } else {
      const text = resultCopyText(result, patchApplication);
      if (!text) continue;
      answer = textAnswer(text);
    }
    executions.push(answer);
    steps.push({ ...step, response: answer });
  }
  return { kind: "workflow", executions, steps };
}

export function cleanForkAnswer(turn: DextHistoryRecord) {
  const workflow = readHistoryResponse(turn);
  const output = outputText(turn, workflow);
  const response: InputExecutionResponse = turn.mode === "code" && workflow
    ? codeAnswer(workflow)
    : { kind: "workflow", executions: output ? [textAnswer(output)] : [] };
  if (turn.mode === "code" && !workflow) response.steps = turnSteps(response);
  return { output, response, ...(turn.error ? { error: turn.error } : {}) };
}

/** A copied answer cannot run a plan, open a spill file, or point at a native thread. */
export function cleanForkTurn(turn: DextHistoryRecord): DextHistoryRecord {
  return {
    id: turn.id, createdAt: turn.createdAt, input: turn.input, process: [],
    ...(turn.title ? { title: turn.title } : {}),
    ...(turn.mode ? { mode: turn.mode } : {}),
    ...cleanForkAnswer(turn)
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
