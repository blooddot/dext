import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { beginWorktreeRepair, finishWorktreeConflict, readWorktreeConflict, stageWorktreeResolution, type WorktreeConflictScene } from "../src/platform/node/worktreeConflict.js";
import { identifyGitWorktree, runWorktreeGit, readGitWorktree } from "../src/platform/node/worktreeGit.js";
import { deliverWorktreeMerge, previewWorktreeMerge, recoverWorktreeMergeResult, type WorktreeMergeHost } from "../src/platform/node/worktreeMerge.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";
import { conversation, createConversationHarness } from "./conversationHarness.js";
import { BUILTIN_METHODS } from "../src/features/workflow/domain/builtins.js";
import { MethodRegistry } from "../src/features/workflow/domain/registry.js";
import { DextRuntime } from "../src/features/workflow/host/runtime.js";
import { ContextResolver } from "../src/features/workflow/host/contextResolver.js";
import type { AgentConversationRequest } from "../src/features/agents/host/agentRunner.js";
import { applyWorktreeRepair } from "../src/features/conversations/host/worktreeRepairPatch.js";
import type { ApplyResult, ExecutionMetadata, PatchResult } from "../src/shared/contracts/types.js";

function host() {
  return { authorize: vi.fn(async () => {}), writeIntent: vi.fn(async () => {}), writeReceipt: vi.fn(async () => {}) } satisfies WorktreeMergeHost;
}

describe("Git conflict scene", { tags: "worktree-integration" }, () => {
  it("reads actual stage modes and bytes in task orientation and identifies manual conflicts", async () => {
    const repo = await createWorktreeRepository();
    try {
      await writeFile(join(repo.root, "binary.bin"), Buffer.from([0, 1]));
      await writeFile(join(repo.root, "deleted.txt"), "base\n");
      await repo.git("add", "binary.bin", "deleted.txt");
      await repo.git("commit", "-m", "add fixtures");
      const root = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", root);
      await writeFile(join(root, "tracked.txt"), "ours\n");
      await writeFile(join(root, "binary.bin"), Buffer.from([0, 2]));
      await writeFile(join(root, "deleted.txt"), "our edited file\n");
      await runWorktreeGit(root, ["mv", "rename me.txt", "task move.txt"]);
      await runWorktreeGit(root, ["commit", "-am", "task edits"]);
      await writeFile(join(repo.root, "tracked.txt"), "theirs\n");
      await writeFile(join(repo.root, "binary.bin"), Buffer.from([0, 3]));
      await unlink(join(repo.root, "deleted.txt"));
      await repo.git("mv", "rename me.txt", "target move.txt");
      await repo.git("commit", "-am", "target edits");
      const identity = await identifyGitWorktree(repo.root, root);
      const delivery = host();
      await writeFile(join(root, "leftover.txt"), "keep\n");
      const dirty = await previewWorktreeMerge(identity, "refs/heads/main");
      await expect(beginWorktreeRepair(dirty, delivery)).rejects.toThrow("before repair");
      expect(delivery.writeIntent).not.toHaveBeenCalled();
      await unlink(join(root, "leftover.txt"));
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      const { receipt, scene } = await beginWorktreeRepair(preview, delivery);
      expect(receipt.status).toBe("conflict");
      expect(receipt.intent.task.head).toBe(preview.source.head);
      expect(receipt.intent.target.head).toBe(preview.target.head);
      const tracked = scene?.files.find((file) => file.path === "tracked.txt");
      expect(tracked?.stages.map((entry) => [entry.stage, entry.mode, entry.text])).toEqual([
        [1, "100644", "base\n"], [2, "100644", "ours\n"], [3, "100644", "theirs\n"]
      ]);
      expect(tracked?.stages.every(({ oid }) => /^[\da-f]{40}$/u.test(oid))).toBe(true);
      expect(scene?.files.find(({ path }) => path === "binary.bin")?.manualReason).toMatch(/binary/u);
      expect(scene?.files.find(({ path }) => path === "deleted.txt")?.stages.map(({ stage }) => stage)).toEqual([1, 2]);
      expect(scene?.files.some((file) => file.types.some((type) => type.includes("rename/rename")) && file.manualReason?.includes("rename"))).toBe(true);
      expect((await readWorktreeConflict(receipt.intent))?.state.identity).toEqual(identity);
      expect((await readGitWorktree(preview.target.state!.identity)).operations).toEqual([]);
    } finally {
      await repo.cleanup();
    }
  }, 120000);

  it("uses the actual pending merge when Git resolves a conflict predicted before a driver change", async () => {
    const repo = await createWorktreeRepository();
    try {
      await writeFile(join(repo.root, ".gitattributes"), "tracked.txt merge=fixture\n");
      await repo.git("add", ".gitattributes");
      await repo.git("commit", "-m", "attribute fixture");
      const root = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", root);
      await writeFile(join(root, "tracked.txt"), "ours\n");
      await runWorktreeGit(root, ["commit", "-am", "task edits"]);
      await writeFile(join(repo.root, "tracked.txt"), "theirs\n");
      await repo.git("commit", "-am", "target edits");
      const identity = await identifyGitWorktree(repo.root, root);
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(preview.conflicts).toHaveLength(1);
      await repo.git("config", "merge.fixture.driver", "true");
      const { receipt, scene } = await beginWorktreeRepair(preview, host());
      expect(receipt.status).toBe("pending");
      expect(scene?.files).toEqual([]);
      expect(scene?.state.operations).toEqual(["merge"]);
    } finally {
      await repo.cleanup();
    }
  }, 90000);
});

function repairFixture() {
  const identity = { root: "C:/task", commonDir: "C:/repo/.git", gitDir: "C:/repo/.git/worktrees/task" };
  const scene: WorktreeConflictScene = {
    intent: { id: "merge", direction: "repair", startedAt: 1,
      task: { identity, ref: "refs/heads/task", head: "ours" }, target: { ref: "refs/heads/main", head: "theirs" } },
    state: { identity, operations: ["merge"], indexPath: "index", changes: [],
      registration: { root: identity.root, detached: false, bare: false, head: "ours", branchRef: "refs/heads/task" } },
    index: "index",
    files: [{ path: "tracked.txt", status: "UU", types: [], workingText: "conflict marks", stages: [
      { stage: 1, path: "tracked.txt", mode: "100644", oid: "base", text: "base content" },
      { stage: 2, path: "tracked.txt", mode: "100644", oid: "ours", text: "task content" },
      { stage: 3, path: "tracked.txt", mode: "100644", oid: "theirs", text: "target content" }
    ] }]
  };
  const binding = { identity, locked: true };
  const stored = { ...conversation("task", [{ id: "prior", createdAt: 1, input: "Preserve the business behavior", process: [], output: "Previous result" }]), worktree: binding };
  const profile = { id: "repair-profile", provider: "codex" as const, label: "Repair Agent", command: "codex", models: ["repair-model"] };
  const runConversation = vi.fn<(request: AgentConversationRequest) => Promise<string>>();
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  const runtime = new DextRuntime(registry, new ContextResolver({
    selection: async () => undefined, activeFile: async () => undefined, file: async () => undefined,
    symbol: async () => undefined, dir: async (path) => ({ kind: "dirRef", uri: `file:///${path}`, path })
  }));
  runtime.setAgentProfiles([profile]);
  runtime.setAgentRunner({ runConversation, run: async () => undefined });
  runtime.setWorkspaceTrusted(true);
  const harness = createConversationHarness({
    profiles: [profile], selection: { profileId: profile.id, model: "repair-model" },
    worktrees: { resolve: async () => binding, select: async () => binding },
    executeConversation: async (mode, source, metadata, context) => ({ kind: "workflow", executions: [await runtime.executeConversation(mode, source, metadata, context)] })
  });
  return { scene, stored, harness, runConversation };
}

describe("conversation Agent repair", () => {
  it("pins the provider, model, read-only cwd and three-way inputs while waiting for product decisions", async () => {
    const { scene, stored, harness, runConversation } = repairFixture();
    try {
      await harness.seed([stored]);
      runConversation.mockResolvedValueOnce(JSON.stringify({ kind: "question", question: "Which behavior?", options: ["Keep A", "Keep B"] }));
      const patch = { kind: "patch", summary: "Resolved", edits: [{ path: "tracked.txt", before: "conflict marks", after: "both" }] };
      runConversation.mockResolvedValueOnce(JSON.stringify(patch));
      const pending = harness.coordinator.resolveWorktreeConflict(harness.controller.active(), scene);
      const active = await vi.waitFor(() => {
        const execution = harness.coordinator.active(stored.id);
        expect(execution?.events.some((event) => event.userInput?.status === "waiting")).toBe(true);
        return execution!;
      });
      const request = active.events.find((event) => event.userInput?.status === "waiting")!.userInput!;
      const input = runConversation.mock.calls[0]![0];
      expect(input).toMatchObject({ mode: "ask", permission: "read-only", allowWorkspaceWrite: false,
        cwd: "C:/task", model: "repair-model", profile: { id: "repair-profile" } });
      expect(input.input).toContain("base content");
      expect(input.input).toContain("task content");
      expect(input.input).toContain("target content");
      expect(input.metadata.conversationContext).toContain("Preserve the business behavior");
      harness.interactions.respondAgent(stored.id, "another-turn", request.id, { "repair-decision": { answers: ["Keep B"] } });
      expect(runConversation).toHaveBeenCalledTimes(1);
      harness.interactions.respondAgent(stored.id, active.turnId, request.id, { "repair-decision": { answers: ["Keep A"] } });
      await expect(pending).resolves.toEqual(patch);
      expect(runConversation.mock.calls[1]?.[0].input).toContain("Keep A");
    } finally {
      harness.dispose();
    }
  });

  it("preserves the merge scene on provider failure, missing capability, unusable output and cancellation", async () => {
    const { scene, stored, harness, runConversation } = repairFixture();
    try {
      await harness.seed([stored]);
      const session = harness.controller.active();
      harness.controller.setSelection(session.id, { profileId: "missing" });
      await expect(harness.coordinator.resolveWorktreeConflict(session, scene)).rejects.toThrow("available Agent");
      harness.controller.setSelection(session.id, { profileId: "repair-profile", model: "repair-model" });
      runConversation.mockRejectedValueOnce(new Error("Provider failed"));
      await expect(harness.coordinator.resolveWorktreeConflict(session, scene)).rejects.toThrow("Provider failed");
      runConversation.mockResolvedValueOnce("Manual explanation.");
      await expect(harness.coordinator.resolveWorktreeConflict(session, scene)).rejects.toThrow("no usable structured");
      runConversation.mockImplementationOnce((request) => new Promise((_resolve, reject) =>
        request.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true })));
      const pending = harness.coordinator.resolveWorktreeConflict(session, scene);
      const rejected = expect(pending).rejects.toThrow("repair was stopped");
      await vi.waitFor(() => expect(runConversation).toHaveBeenCalledTimes(3));
      expect(harness.coordinator.abort(session.id)).toBe(true);
      await rejected;
      expect(harness.coordinator.running(session.id)).toBe(false);
      expect(scene.files[0]?.workingText).toBe("conflict marks");
    } finally {
      harness.dispose();
    }
  });
});

describe("host worktree repair patches", { tags: "worktree-integration" }, () => {
  it("validates the conflict paths, permission, preimages and index and reports only saved changes", async () => {
    const repo = await createWorktreeRepository();
    try {
      const root = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", root);
      const path = join(root, "tracked.txt");
      await writeFile(path, "ours\n");
      await runWorktreeGit(root, ["commit", "-am", "task edits"]);
      await writeFile(join(repo.root, "tracked.txt"), "theirs\n");
      await repo.git("commit", "-am", "target edits");
      const identity = await identifyGitWorktree(repo.root, root);
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      const { scene } = await beginWorktreeRepair(preview, host());
      const captured = scene!;
      const before = captured.files[0]!.workingText!;
      const edit = { path: "tracked.txt", before, after: "both behaviors\n" };
      const proposal = { kind: "patch" as const, summary: "Repair", edits: [edit] };
      const authorize = vi.fn(async () => {});
      const apply = vi.fn(async (patch: PatchResult, metadata: Readonly<ExecutionMetadata>): Promise<ApplyResult> => {
        expect(metadata.autoApplyPatch).toBe(false);
        await metadata.validateWorktree?.();
        expect(patch.changes[0]?.uri).toBe(path);
        await writeFile(path, patch.changes[0]!.after);
        return { kind: "apply", status: "applied", files: [], summary: "Applied" };
      });
      const operations = { authorize, apply, fileUri: (uri: string) => uri };
      await expect(applyWorktreeRepair(captured, { ...proposal, edits: [{ ...edit, path: "../main repo/tracked.txt" }] }, operations)).rejects.toThrow("outside");
      await expect(applyWorktreeRepair(captured, { ...proposal, edits: [{ ...edit, path: "rename me.txt" }] }, operations)).rejects.toThrow("does not match");
      await expect(applyWorktreeRepair(captured, { ...proposal, edits: [{ ...edit, before: "old" }] }, operations)).rejects.toThrow("does not match");
      await expect(applyWorktreeRepair(captured, { ...proposal, edits: [edit, edit] }, operations)).rejects.toThrow("same conflict file");
      authorize.mockRejectedValueOnce(new Error("Workspace permission changed"));
      await expect(applyWorktreeRepair(captured, proposal, operations)).rejects.toThrow("permission changed");
      await writeFile(path, "external edit\n");
      await expect(applyWorktreeRepair(captured, proposal, operations)).rejects.toThrow("changed while the Agent was running");
      await writeFile(path, before);
      await writeFile(join(root, "external.txt"), "staged out of band\n");
      await runWorktreeGit(root, ["add", "external.txt"]);
      await expect(applyWorktreeRepair(captured, proposal, operations)).rejects.toThrow("Git merge or index changed");
      await runWorktreeGit(root, ["reset", "HEAD", "--", "external.txt"]);
      expect(apply).not.toHaveBeenCalled();
      apply.mockImplementationOnce(async (patch) => {
        await writeFile(path, patch.changes[0]!.after);
        return { kind: "apply", status: "conflict", files: [], summary: "One editor could not save" };
      });
      const partial = await applyWorktreeRepair(captured, proposal, operations);
      expect(partial.application.status).toBe("conflict");
      expect(partial.files[0]?.after).toBe(edit.after);
      expect(partial.scene?.index).toBe(captured.index);
      await writeFile(path, before);
      const success = await applyWorktreeRepair(captured, proposal, operations);
      expect(success.application.status).toBe("applied");
      expect(success.scene?.index).toBe(captured.index);
    } finally {
      await repo.cleanup();
    }
  }, 120000);
});

describe("manual conflict lifecycle", { tags: "worktree-integration" }, () => {
  it("protects ignored local files in the task worktree when beginning repair", async () => {
    const repo = await createWorktreeRepository();
    try {
      const root = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", root);
      await writeFile(join(root, "tracked.txt"), "task\n");
      await runWorktreeGit(root, ["commit", "-am", "task"]);
      await writeFile(join(repo.root, "tracked.txt"), "target\n");
      await writeFile(join(repo.root, "local.conf"), "tracked incoming\n");
      await repo.git("add", "local.conf");
      await repo.git("commit", "-am", "target");
      await mkdir(join(repo.root, ".git", "info"));
      await writeFile(join(repo.root, ".git", "info", "exclude"), "local.conf\n");
      const local = join(root, "local.conf");
      await writeFile(local, "ignored local\n");
      const identity = await identifyGitWorktree(repo.root, root);
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(preview.conflicts.map(({ path }) => path)).toEqual(["tracked.txt"]);
      const result = await beginWorktreeRepair(preview, host());
      expect(result.receipt).toMatchObject({ status: "failed", diagnostic: expect.stringContaining("local.conf") });
      expect((await readGitWorktree(identity)).operations).toEqual([]);
      expect(await readFile(local, "utf8")).toBe("ignored local\n");
    } finally {
      await repo.cleanup();
    }
  }, 45000);

  it("allows an approved rename resolution at a third path and blocks unrelated staging", async () => {
    const repo = await createWorktreeRepository();
    try {
      const root = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", root);
      const git = (...args: string[]) => runWorktreeGit(root, args);
      await git("mv", "rename me.txt", "task name.txt");
      await git("commit", "-m", "task rename");
      await repo.git("mv", "rename me.txt", "target name.txt");
      await repo.git("commit", "-m", "target rename");
      const identity = await identifyGitWorktree(repo.root, root);
      const operation = host();
      const { receipt } = await beginWorktreeRepair(await previewWorktreeMerge(identity, "refs/heads/main"), operation);
      await git("rm", "-f", "rename me.txt", "task name.txt", "target name.txt");
      await writeFile(join(root, "resolved name.txt"), "rename\n");
      await writeFile(join(root, "unrelated.txt"), "unrelated\n");
      await git("add", "resolved name.txt", "unrelated.txt");
      const withExtra = (await readWorktreeConflict(receipt.intent))!;
      expect(withExtra.files).toEqual([]);
      await expect(finishWorktreeConflict(withExtra, "continue", operation, ["resolved name.txt"])).rejects.toThrow("unrelated.txt");
      await git("reset", "HEAD", "--", "unrelated.txt");
      await writeFile(join(root, "tracked.txt"), "unrelated modification\n");
      await git("add", "tracked.txt");
      const withModification = (await readWorktreeConflict(receipt.intent))!;
      await expect(finishWorktreeConflict(withModification, "continue", operation, ["resolved name.txt", "tracked.txt"]))
        .rejects.toThrow("confirmed rename resolution paths changed");
      await git("reset", "HEAD", "--", "tracked.txt");
      const ready = (await readWorktreeConflict(receipt.intent))!;
      expect(ready.newResolutionPaths).toEqual(["resolved name.txt"]);
      await expect(finishWorktreeConflict(ready, "continue", operation)).rejects.toThrow("Review and select the new resolution path");
      expect((await finishWorktreeConflict(ready, "continue", operation, ["resolved name.txt"])).status).toBe("merged");
      expect(await git("ls-tree", "--name-only", "HEAD")).toBe("resolved name.txt\ntracked.txt\n");
      expect(await readFile(join(root, "unrelated.txt"), "utf8")).toBe("unrelated\n");
    } finally {
      await repo.cleanup();
    }
  }, 90000);

  it("reloads the exact merge site, stages reviewed bytes, and requires a new delivery confirmation", async () => {
    const repo = await createWorktreeRepository();
    try {
      const root = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", root);
      const path = join(root, "tracked.txt");
      await writeFile(path, "task business change\n");
      await runWorktreeGit(root, ["commit", "-am", "task edits"]);
      await writeFile(join(repo.root, "tracked.txt"), "target business change\n");
      await writeFile(join(repo.root, "target-added.txt"), "auto stage during task repair\n");
      await repo.git("add", "target-added.txt");
      await repo.git("commit", "-am", "target edits");
      const identity = await identifyGitWorktree(repo.root, root);
      const operation = host();
      const original = await previewWorktreeMerge(identity, "refs/heads/main");
      const targetConflict = await deliverWorktreeMerge(original, operation);
      expect(targetConflict.status).toBe("conflict");
      const targetScene = await readWorktreeConflict(targetConflict.intent);
      expect(targetScene?.state.identity.root).toBe(original.target.state?.identity.root);
      expect((await finishWorktreeConflict(targetScene!, "abort", operation)).status).toBe("aborted");
      const fresh = await previewWorktreeMerge(identity, "refs/heads/main");
      const started = await beginWorktreeRepair(fresh, operation);
      const restored = await readWorktreeConflict(started.receipt.intent);
      expect(restored?.state.identity.root).toBe(identity.root);
      await expect(finishWorktreeConflict(restored!, "continue", operation)).rejects.toThrow("Unresolved Git conflicts");
      await writeFile(path, "task business change\ntarget business change\n");
      await expect(stageWorktreeResolution(restored!, "tracked.txt", async () => {})).rejects.toThrow("has changed");
      const staged = await stageWorktreeResolution((await readWorktreeConflict(started.receipt.intent))!, "tracked.txt", async () => {});
      expect(staged.files).toEqual([]);
      expect(staged.state.changes.some((change) => change.path === "target-added.txt" && change.index === "A")).toBe(true);
      const repair = await finishWorktreeConflict(staged, "continue", operation);
      expect(repair.status).toBe("merged");
      expect((await repo.git("rev-parse", "HEAD")).trim()).toBe(fresh.target.head);
      const deliver = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(deliver.source.head).toBe(repair.resultHead);
      expect(deliver.conflicts).toEqual([]);
      await expect(deliverWorktreeMerge(original, operation)).rejects.toThrow("preview has changed");
      expect((await deliverWorktreeMerge(deliver, operation)).status).toBe("merged");
      expect(await readFile(join(repo.root, "tracked.txt"), "utf8")).toBe("task business change\ntarget business change\n");
    } finally {
      await repo.cleanup();
    }
  }, 120000);

  it("detects an externally aborted merge and recovers an externally continued merge from the parents", async () => {
    const repo = await createWorktreeRepository();
    try {
      const root = join(repo.directory, "task");
      const file = join(root, "tracked.txt");
      await repo.git("worktree", "add", "-b", "task", root);
      await writeFile(file, "task change\n");
      await runWorktreeGit(root, ["commit", "-am", "task"]);
      await writeFile(join(repo.root, "tracked.txt"), "target change\n");
      await repo.git("commit", "-am", "target");
      const identity = await identifyGitWorktree(repo.root, root);
      const first = await beginWorktreeRepair(await previewWorktreeMerge(identity, "refs/heads/main"), host());
      await runWorktreeGit(root, ["merge", "--abort"]);
      expect(await readWorktreeConflict(first.receipt.intent)).toBeUndefined();
      expect(await recoverWorktreeMergeResult(root, first.receipt.intent, first.receipt.intent.task.head)).toEqual({ included: false });
      const second = await beginWorktreeRepair(await previewWorktreeMerge(identity, "refs/heads/main"), host());
      await writeFile(file, "both changes\n");
      await runWorktreeGit(root, ["add", "tracked.txt"]);
      await runWorktreeGit(root, ["commit", "--no-edit"]);
      expect(await readWorktreeConflict(second.receipt.intent)).toBeUndefined();
      const resultHead = (await runWorktreeGit(root, ["rev-parse", "HEAD"])).trim();
      expect(await recoverWorktreeMergeResult(root, second.receipt.intent, resultHead, second.receipt)).toEqual({ included: true, resultHead });
    } finally {
      await repo.cleanup();
    }
  }, 90000);
});
