import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { skills } from "../src/app/operations/skills/index.js";
import type { OperationCall } from "../src/app/codeOperations.js";
import { inspectScript, runScript } from "../src/features/resources/host/skillPackOperations.js";

vi.mock("vscode", () => ({}));

function setup(cancel = false) {
  const commit = vi.fn().mockResolvedValueOnce({ updated: true }).mockRejectedValueOnce(new Error("dirty"));
  const app = {
    requireTrustedRoot: () => process.cwd(), skillUpgradeHost: () => ({}),
    operationPacks: async () => ["a", "b", "c"].map(id => ({ id, scope: "project", upgrade: true })),
    prepareSkillUpgrade: async (id: string) => ({ item: { id, scope: "project", status: "available", from: "1", to: "2", detail: "New release" }, commit })
  };
  const form = async () => ({ kind: "ui", type: "form", status: cancel ? "cancelled" : "submitted", ...(!cancel && { action: "submit" }), answers: {} });
  const context = { app, call: { arguments: { scope: "project", pack: ["a", "b", "c"] }, metadata: { ui: { form } } } } as unknown as OperationCall;
  return { context, commit };
}

it.each([true, false])("keeps checks read only and records serial updates, cancel=%s", async cancel => {
  const { context, commit } = setup(cancel);
  expect((await skills.check(context)).updateAvailable).toBe(true);
  expect(commit).not.toHaveBeenCalled();
  const result = await skills.upgrade(context);
  expect(result.status).toBe(cancel ? "cancelled" : "partial");
  expect(commit).toHaveBeenCalledTimes(cancel ? 0 : 2);
  if (!cancel) expect(result.items.map(item => item.status)).toEqual(["updated", "failed", "skipped"]);
});

it("runs only an installed script after approval and limits output", async () => {
  const root = await mkdtemp(join(tmpdir(), "pack test "));
  try {
    const folder = join(root, "skill-packs", "demo");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "install.mjs"), 'console.log("x".repeat(9000))');
    await expect(inspectScript(root, "../demo", "install")).rejects.toThrow("Invalid pack");
    const { file } = await inspectScript(root, "demo", "install");
    const { context } = setup(true);
    Object.assign(context.app, { operationPacks: async () => [{ id: "demo", scope: "project", install: true }], skillScriptDirectory: () => root });
    context.call.arguments = { scope: "project", pack: "demo" };
    expect((await skills.install(context)).status).toBe("cancelled");
    const result = await runScript(file, root);
    expect(result.status).toBe("succeeded");
    expect(result.output).toContain("[truncated]");
    await writeFile(file, "setInterval(() => {}, 1000)");
    const controller = new AbortController();
    const pending = runScript(file, root, controller.signal);
    controller.abort();
    expect((await pending).status).toBe("cancelled");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15000);
