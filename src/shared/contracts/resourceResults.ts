import { z } from "zod";

const scope = z.enum(["project", "global"]);
const type = z.enum(["api", "rule", "skill", "mcp"]);
const path = z.string();
const target = { scope, type, path };

export const resourceItem = z.strictObject({
  ...target, name: z.string(), public: z.boolean().optional(), namespace: z.string().optional()
});
export const resourceIssue = z.strictObject({
  path, line: z.number(), function: z.string(), rule: z.string(), severity: z.enum(["error", "warning"]),
  message: z.string(), suggestion: z.string()
});
export const resourceCaller = z.strictObject({ path, direct: z.boolean(), public: z.boolean() });

/** Shared by runtime validation, history and generated Code signatures. */
export const flowFunction = z.strictObject({
  name: path, line: z.number(), exported: z.boolean(), calls: z.array(path), apiCalls: z.array(path)
});

export const resourceResults = {
  apiFlow: z.strictObject({ kind: z.literal("apiFlow"), scope, path, status: z.enum(["available", "unavailable"]),
    entry: path.optional(), functions: z.array(flowFunction), reason: path.optional() }),
  apiList: z.strictObject({ kind: z.literal("apiList"), items: z.array(resourceItem) }),
  apiCheck: z.strictObject({
    kind: z.literal("apiCheck"), scope, checked: z.array(path), unavailable: z.array(path), issues: z.array(resourceIssue)
  }),
  apiReferences: z.strictObject({ kind: z.literal("apiReferences"), scope, path, callers: z.array(resourceCaller) }),
  apiFormat: z.strictObject({
    kind: z.literal("apiFormat"), scope, status: z.enum(["formatted", "unchanged", "cancelled"]),
    changed: z.array(path), skipped: z.array(path)
  }),
  apiDelete: z.strictObject({ kind: z.literal("apiDelete"), ...target, status: z.enum(["deleted", "cancelled"]), targets: z.array(path) }),
  apiEdit: z.strictObject({ kind: z.literal("apiEdit"), ...target, status: z.enum(["draft", "cancelled"]), text: z.string() })
};

export type ResourceResult = z.infer<typeof resourceResults[keyof typeof resourceResults]>;
export type ApiEditResult = z.infer<typeof resourceResults.apiEdit>;
