import { jsonCandidates } from "../../../../../shared/protocol/resultBoundary.js";
import type { AgentTokenUsage } from "../../../../../shared/contracts/types.js";

const MAX_PROCESS_OUTPUT_CHARS = 8 * 1024 * 1024;

/** Cap an accumulated CLI stream: one long turn must not grow the extension host without bound.
 * shortcut: only the tail is kept, switch to head+tail if an early frame field becomes required. */
export function boundedTail(current: string, chunk: string, limit = MAX_PROCESS_OUTPUT_CHARS): string {
  const next = current + chunk;
  return next.length > limit ? next.slice(-limit) : next;
}

/** First JSON candidate from one CLI JSONL line (or a fenced/embedded
 * payload). This is the low-level JSONL helper; final Agent messages are parsed
 * by the runtime through the shared result boundary instead. */
export function extractJson(value: string): unknown {
  // Fast path: a JSONL line is normally one complete object, and the tolerant scan would
  // parse every balanced object inside it before returning that same one.
  const trimmed = value.trim();
  if (trimmed) {
    try { return JSON.parse(trimmed); } catch { /* fall through to the tolerant scan */ }
  }
  const candidate = jsonCandidates(value)[0];
  if (candidate === undefined) return undefined;
  try { return JSON.parse(candidate); } catch { return undefined; }
}

export function isStructuredAgentResult(text: string): boolean {
  const parsed = extractJson(text);
  return typeof parsed === "object" && parsed !== null && typeof (parsed as { kind?: unknown }).kind === "string";
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Normalizes the fields emitted by Codex and Claude's JSON CLIs. Unknown
 * provider payloads intentionally yield no usage rather than an estimate. */
export function agentTokenUsage(value: unknown): AgentTokenUsage | undefined {
  const usage = record(value);
  if (!usage) return undefined;
  // Claude reports cache read/write beside a bare `input_tokens`, while Codex's
  // `cached_input_tokens` is already counted inside its `input_tokens`.
  const cacheRead = tokenCount(usage.cache_read_input_tokens);
  const cacheWrite = tokenCount(usage.cache_creation_input_tokens);
  const reportedInput = tokenCount(usage.input_tokens ?? usage.inputTokens);
  const inputTokens = reportedInput === undefined && cacheRead === undefined && cacheWrite === undefined
    ? undefined : (reportedInput ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const cachedInputTokens = tokenCount(usage.cached_input_tokens ?? usage.cachedInputTokens) ?? cacheRead;
  const outputTokens = tokenCount(usage.output_tokens ?? usage.outputTokens);
  const totalTokens = tokenCount(usage.total_tokens ?? usage.totalTokens);
  if (inputTokens === undefined && cachedInputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens })
  };
}
