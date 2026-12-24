import type { AgentTokenUsage, DextResult } from "../../../shared/contracts/types.js";

/** Call accounting surfaced through the existing agent status event. */
export interface ResultRepairEvent {
  /** Number of one-shot CLI calls the predictor made (`1 + maxRetries` at most). */
  calls: number;
  durationMs: number;
  /** Sum of every CLI call's provider-reported token usage. */
  usage?: AgentTokenUsage;
  /** CLI subscriptions have no per-token price; kept explicit for the UI. */
  estimatedCost: number;
}

/** `undefined` result plus diagnostics is the failure shape: ax error types stay
 * inside this module and never leak to the runtime. */
export interface ResultRepairOutcome {
  result?: DextResult;
  diagnostics?: string;
}
