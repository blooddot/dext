import { it, expect, vi } from "vitest";
import { pathToFileURL } from "node:url";
import type { OperationCall } from "../src/app/codeOperations.js";
import { problems } from "../src/app/operations/problems/index.js";
import { review } from "../src/app/operations/review/index.js";

const diagnostics = vi.hoisted(() => ({ workspaceDiagnostics: vi.fn(), watchDiagnostics: vi.fn() }));
vi.mock("../src/platform/vscode/selectionActions.js", () => diagnostics);

const item = { id: "a", path: "package.json", line: 1, column: 1, message: "missing", source: "ts", code: "123", severity: "error" };
const uri = pathToFileURL(item.path).href;
function setup(action = "submit") {
  const agent = vi.fn().mockResolvedValue({ result: { patch: { changes: [{ uri, before: "a", after: "b" }] } } });
  const apply = vi.fn().mockResolvedValue({ result: { status: "applied", files: [{ uri }], summary: "Applied" } });
  const resolve = vi.fn((ids: string[]) => ids);
  const api = vi.fn(() => ({ agent, apply }));
  const snapshots = vi.fn(() => [{ ...item, text: "request", snapshot: "file" }]);
  const form = vi.fn(async ({ fields }: { fields: unknown[] }) => !fields.length && action === "cancel" ? { kind: "ui", type: "form", status: "cancelled", answers: {} } : ({ kind: "ui", type: "form", status: "submitted", action: fields.length ? "submit" : action,
    answers: fields.length ? { items: { type: "checkbox", selected: ["0"] } } : {} }));
  const context = { app: { requireTrustedRoot: () => process.cwd(), runtime: { api }, reviewComments: { snapshots, resolve } },
    call: { arguments: {}, metadata: { ui: { form } } } } as unknown as OperationCall;
  return { context, agent, api, apply, resolve, snapshots };
}

it("filters the workspace by path, source, severity and limit", async () => {
  diagnostics.workspaceDiagnostics.mockResolvedValue([item, { ...item, id: "b" }, { ...item, severity: "warning" }, { ...item, source: "other" }]);
  const { context } = setup();
  context.call.arguments = { path: item.path, source: "ts", severity: "error", limit: 1 };
  expect(await problems.list(context)).toMatchObject({ items: [item], total: 2, truncated: true });
});

it.each(["applied", "partial", "unverified"])("reports diagnostic feedback as %s", async status => {
  const { context, apply, api } = setup();
  diagnostics.workspaceDiagnostics.mockResolvedValue([item]);
  diagnostics.watchDiagnostics.mockImplementation(() => ({ dispose: vi.fn(), wait() {
    diagnostics.workspaceDiagnostics.mockResolvedValue(status === "partial" ? [item, { ...item, message: "new" }] : []);
    return new Set(status === "unverified" ? [item.path] : []);
  } }));
  const result = await problems.fix(context);
  expect(api).toHaveBeenCalledWith(expect.objectContaining({ deferPatch: true }));
  expect(apply).toHaveBeenCalledOnce();
  expect(result.status).toBe(status);
  expect(result.resolved).toEqual(status === "applied" ? ["a"] : []);
  expect(result.added).toHaveLength(status === "partial" ? 1 : 0);
});

it.each(["cancel", "stale", "apply", "conflict", "empty"])("handles review %s without consuming other comments", async scenario => {
  const { context, snapshots, apply, resolve, agent } = setup(scenario === "cancel" ? "cancel" : "submit");
  if (scenario === "stale") snapshots.mockReturnValueOnce(snapshots()).mockReturnValue([]);
  if (scenario === "empty") agent.mockResolvedValue({ result: {} });
  if (scenario === "conflict") apply.mockResolvedValue({ result: { status: "conflict", files: [], summary: "Changed" } });
  const result = await review.fix(context);
  expect(apply).toHaveBeenCalledTimes(["apply", "conflict"].includes(scenario) ? 1 : 0);
  expect(resolve).toHaveBeenCalledTimes(scenario === "apply" ? 1 : 0);
  expect(result.remaining).toEqual(scenario === "apply" ? [] : ["a"]);
});

it("does not apply anything after a model failure", async () => {
  const { context, agent, apply } = setup();
  agent.mockRejectedValue(new Error("offline"));
  await expect(review.fix(context)).rejects.toThrow("offline");
  expect(apply).not.toHaveBeenCalled();
});
