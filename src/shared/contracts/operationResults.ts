import { z } from "zod";
import { flowFunction, resourceResults } from "./resourceResults.js";

const text = z.string();
const strings = z.array(text);
const scope = z.enum(["project", "global"]);
const count = z.int().nonnegative();
const problem = z.strictObject({
  id: text, path: text, line: count, column: count, endLine: count, endColumn: count,
  severity: z.enum(["error", "warning"]), code: text, message: text, source: text
});
const comment = z.strictObject({ id: text, path: text, lines: text, side: text, text, snapshot: text });
const pack = z.strictObject({
  id: text, scope, name: text, version: text, upgrade: z.boolean(), install: z.boolean(), update: z.boolean()
});
const change = z.strictObject({
  sessionId: text, turnId: text, path: text, reason: text, available: z.boolean()
});
const summary = z.strictObject({
  id: text, title: text, updatedAt: count, turnCount: count, archived: z.boolean()
});
const upgrade = z.strictObject({
  id: text, scope, from: text, to: text, commitFrom: text.optional(), commitTo: text.optional(),
  status: z.enum(["available", "updated", "unchanged", "refreshed", "failed", "skipped"]),
  detail: text
});

export const operationItems = {
  FlowFunction: flowFunction, ProblemItem: problem, ReviewItem: comment, InstalledPack: pack,
  HistoryChange: change, HistorySummary: summary, PackChange: upgrade
};

const repair = {
  status: z.enum(["applied", "unchanged", "conflict", "cancelled", "partial", "unverified", "failed"]),
  selected: strings, files: strings, remaining: strings, message: text
};
const batch = {
  status: z.enum(["completed", "unchanged", "cancelled", "failed", "partial"]),
  items: z.array(upgrade), updateAvailable: z.boolean()
};
const script = {
  status: z.enum(["succeeded", "failed", "cancelled", "timeout", "unverified"]),
  pack: text, scope, output: text
};
const history = { sessionId: text, turnId: text.optional(), status: z.enum(["completed", "cancelled"]) };
export const operationResults = {
  ...resourceResults,
  apiVerify: z.strictObject({ kind: z.literal("apiVerify"), type: z.literal("mcp"), target: text,
    status: z.enum(["passed", "failed", "unavailable", "cancelled"]), durationMs: count, diagnostics: text.optional() }),
  problemsList: z.strictObject({ kind: z.literal("problemsList"), items: z.array(problem), total: count, truncated: z.boolean() }),
  problemsFix: z.strictObject({ kind: z.literal("problemsFix"), ...repair, resolved: strings, added: strings, unverified: strings }),
  reviewCollect: z.strictObject({ kind: z.literal("reviewCollect"), items: z.array(comment), status: history.status }),
  reviewFix: z.strictObject({ kind: z.literal("reviewFix"), ...repair }),
  skillsList: z.strictObject({ kind: z.literal("skillsList"), items: z.array(pack) }),
  skillsCheck: z.strictObject({ kind: z.literal("skillsCheck"), ...batch }),
  skillsUpgrade: z.strictObject({ kind: z.literal("skillsUpgrade"), ...batch }),
  skillsInstall: z.strictObject({ kind: z.literal("skillsInstall"), ...script }),
  skillsUpdate: z.strictObject({ kind: z.literal("skillsUpdate"), ...script }),
  historyList: z.strictObject({ kind: z.literal("historyList"), items: z.array(summary), total: count, offset: count }),
  historyChanges: z.strictObject({ kind: z.literal("historyChanges"), ...history, items: z.array(change) }),
  historyExport: z.strictObject({ kind: z.literal("historyExport"), ...history, markdown: text, path: text.optional() }),
  historySummarize: z.strictObject({ kind: z.literal("historySummarize"), ...history, text, truncated: z.boolean() })
};

export type OperationKind = keyof typeof operationResults;
export type OperationResult<K extends OperationKind = OperationKind> = z.infer<typeof operationResults[K]>;
export type OperationItem<K extends keyof typeof operationItems> = z.infer<typeof operationItems[K]>;
