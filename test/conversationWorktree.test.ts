/** @module-tag worktree-integration */
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationWorktrees } from "../src/features/conversations/host/conversationWorktree.js";
import { DextHistoryStore } from "../src/features/conversations/host/historyStore.js";
import { HistoryFiles } from "../src/features/conversations/host/historyFileState.js";
import type { ExecutionMetadata, InputExecutionResponse } from "../src/shared/contracts/types.js";
import {
  identifyGitWorktree, listGitWorktrees, runWorktreeGit, WorktreeCreationError
} from "../src/platform/node/worktreeGit.js";
import { conversation, createConversationHarness, type ConversationHarnessOptions } from "./conversationHarness.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";

let repo: Awaited<ReturnType<typeof createWorktreeRepository>>;
beforeEach(async () => { repo = await createWorktreeRepository(); });
afterEach(async () => { await repo?.cleanup(); });

async function setup(options: ConversationHarnessOptions = {}, workspaceRoot = () => repo.root) {
  const worktrees = new ConversationWorktrees({
    workspaceRoot,
    origins: { get: <T>(key: string) => h.state.get<T | undefined>(key, undefined), update: (key, value) => h.state.update(key, value) },
    open: (binding) => h.controller.start(false, undefined, binding)
  });
  const h = createConversationHarness({ ...options, worktrees });
  await h.seed(options.sessions ?? []);
  return { ...h, worktrees };
}

describe("conversation worktree creation", () => {
  it("creates from the current Tab's HEAD, opens a bound Tab and preserves the source checkout", async () => {
    const h = await setup();
    const sourceRoot = join(repo.directory, "source branch");
    await repo.git("worktree", "add", "-b", "source", sourceRoot, repo.head);
    const source = await identifyGitWorktree(repo.root, sourceRoot);
    const tab = await h.controller.start(false, undefined, { identity: source, locked: true });
    const git = (...args: string[]) => runWorktreeGit(sourceRoot, args);
    await writeFile(join(sourceRoot, "tracked.txt"), "source commit\n");
    await git("commit", "-am", "source commit");
    const sourceHead = (await git("rev-parse", "HEAD")).trim();
    await writeFile(join(sourceRoot, "tracked.txt"), "staged\n");
    await git("add", "tracked.txt");
    await writeFile(join(sourceRoot, "tracked.txt"), "working\n");
    const index = await readFile(join(source.gitDir, "index"));
    const directory = join(repo.directory, "新任务");
    const created = await h.worktrees.create(tab, { branch: "task", directory, start: { kind: "head" } });
    expect(h.controller.active().id).toBe(created.id);
    expect(h.controller.ordered()).toContain(tab.id);
    expect(created.worktree).toMatchObject({ identity: { root: await realpath(directory) }, locked: false });
    expect(await h.history.session(created.id)).toMatchObject({ worktree: created.worktree, turns: [] });
    expect(h.worktrees.origin(created.worktree!.identity)).toMatchObject({
      branchRef: "refs/heads/task", sourceBranchRef: "refs/heads/source", sourceHead
    });
    expect(await readFile(join(directory, "tracked.txt"), "utf8")).toBe("source commit\n");
    expect(await readFile(join(sourceRoot, "tracked.txt"), "utf8")).toBe("working\n");
    expect(await readFile(join(source.gitDir, "index"))).toEqual(index);
  }, 15_000);

  it("records an explicit local branch or fixed commit as separate start points", async () => {
    const h = await setup();
    const tab = h.controller.active();
    await repo.git("branch", "other");
    await writeFile(join(repo.root, "tracked.txt"), "new head\n");
    await repo.git("commit", "-am", "new head");
    const branch = await h.worktrees.create(tab, {
      branch: "branch-task", directory: join(repo.directory, "from branch"), start: { kind: "branch", ref: "other" }
    });
    const commit = await h.worktrees.create(tab, {
      branch: "commit-task", directory: join(repo.directory, "from commit"), start: { kind: "commit", revision: repo.head }
    });
    expect(h.worktrees.origin(branch.worktree!.identity)).toMatchObject({ sourceHead: repo.head, sourceBranchRef: "refs/heads/other" });
    expect(h.worktrees.origin(commit.worktree!.identity)).toMatchObject({ sourceHead: repo.head, sourceBranchRef: undefined });
  }, 15_000);

  it("preserves the original Tab and draft when a branch or destination is occupied", async () => {
    const h = await setup();
    const tab = h.controller.active();
    const draft = { source: "unfinished input", attachments: [] };
    await h.preferences.setComposerDraft(tab.id, draft);
    await repo.git("branch", "taken");
    const directory = join(repo.directory, "occupied");
    await mkdir(directory);
    await writeFile(join(directory, "untouched.txt"), "keep");
    await expect(h.worktrees.create(tab, {
      branch: "taken", directory: join(repo.directory, "available"), start: { kind: "head" }
    })).rejects.toThrow(/already exists/i);
    await expect(h.worktrees.create(tab, { branch: "new-task", directory, start: { kind: "head" } }))
      .rejects.toThrow(/already exists|not an empty directory/i);
    expect(h.controller.active().id).toBe(tab.id);
    expect(h.preferences.composerDrafts()[tab.id]).toEqual(draft);
    expect(await readFile(join(directory, "untouched.txt"), "utf8")).toBe("keep");
    expect(await listGitWorktrees(repo.root)).toHaveLength(1);
  }, 15_000);

  it("refreshes actual registration after a failing post-checkout hook and leaves the draft in place", async () => {
    const h = await setup();
    const tab = h.controller.active();
    await h.preferences.setComposerDraft(tab.id, { source: "retry me", attachments: [] });
    const hooks = join(repo.directory, "hooks");
    await mkdir(hooks);
    await writeFile(join(hooks, "post-checkout"), "#!/bin/sh\nexit 23\n", { mode: 0o755 });
    await repo.git("config", "core.hooksPath", hooks);
    const directory = join(repo.directory, "partial");
    await expect(h.worktrees.create(tab, { branch: "partial", directory, start: { kind: "head" } }))
      .rejects.toMatchObject({ available: { branchRef: "refs/heads/partial", sourceHead: repo.head } });
    expect(h.controller.active().id).toBe(tab.id);
    expect(h.preferences.composerDrafts()[tab.id]?.source).toBe("retry me");
    const recovered = await identifyGitWorktree(repo.root, directory);
    expect(h.worktrees.origin(recovered)).toMatchObject({ sourceHead: repo.head, sourceBranchRef: "refs/heads/main" });
  }, 15_000);

  it("reports the real worktree after Git succeeds and new Tab setup fails", async () => {
    const h = await setup();
    const tab = h.controller.active();
    const open = vi.fn(async () => { throw new Error("Could not store the Tab"); });
    const worktrees = new ConversationWorktrees({ workspaceRoot: () => repo.root, open });
    const directory = join(repo.directory, "recoverable");
    await expect(worktrees.create(tab, { branch: "recoverable", directory, start: { kind: "head" } }))
      .rejects.toBeInstanceOf(WorktreeCreationError);
    expect(open).toHaveBeenCalledOnce();
    expect(await identifyGitWorktree(repo.root, directory)).toMatchObject({ root: await realpath(directory) });
    expect(h.controller.active().id).toBe(tab.id);
  }, 15_000);
});

describe("conversation worktree binding", () => {
  it("persists a selection before the first turn and restores it when the Tab is closed and reopened", async () => {
    const h = await setup();
    const tab = h.controller.active();
    const root = join(repo.directory, "task");
    await repo.git("worktree", "add", "-b", "task", root, repo.head);
    await h.controller.selectWorktree(tab.id, root);
    const summary = h.history.summaries().find((item) => item.id === tab.id);
    expect(summary).toMatchObject({ turnCount: 0, worktree: { locked: false } });
    const stored = (await h.history.session(tab.id))!;
    await h.controller.close(tab.id);
    await h.controller.open(stored);
    expect(h.controller.active().worktree).toEqual(summary?.worktree);
    expect(h.controller.summarize(tab.id)?.worktree).toEqual({ root: await realpath(root), locked: false });
    const disk = join(repo.directory, "history");
    const durable = new DextHistoryStore(await HistoryFiles.open(disk));
    await durable.updateWorktree(stored, stored.worktree!);
    const restarted = new DextHistoryStore(await HistoryFiles.open(disk));
    expect(await restarted.session(tab.id)).toMatchObject({ worktree: stored.worktree, turns: [] });
  }, 15_000);

  it("locks before backend launch and remembers the captured identity even on failure", async () => {
    const backend = vi.fn(() => Promise.reject(new Error("Backend rejected the turn.")));
    const h = await setup({ executeConversation: backend });
    const tab = h.controller.active();
    const root = join(repo.directory, "failed turn");
    await repo.git("worktree", "add", "-b", "task", root, repo.head);
    await h.controller.selectWorktree(tab.id, root);
    backend.mockImplementation(async () => {
      expect((await h.history.session(tab.id))?.worktree?.locked).toBe(true);
      throw new Error("Backend rejected the turn.");
    });
    await h.coordinator.execute(tab, "agent", "run in the selected folder");
    expect(tab.worktree?.locked).toBe(true);
    expect((await h.history.session(tab.id))?.turns[0]).toMatchObject({
      worktree: { identity: { root: await realpath(root) }, locked: true }, error: "Backend rejected the turn."
    });
    await expect(h.controller.selectWorktree(tab.id, repo.root)).rejects.toThrow("locked");
    expect(backend).toHaveBeenCalledOnce();
  }, 15_000);

  it("supports a fork with the original identity and blocks dispatch after Git removes its worktree", async () => {
    const h = await setup();
    const directory = join(repo.directory, "fork source");
    const source = await h.worktrees.create(h.controller.active(), { branch: "task", directory, start: { kind: "head" } });
    await h.coordinator.execute(source, "ask", "source turn");
    const child = await h.history.fork(source.turns, undefined, undefined, undefined, source.worktree);
    await h.controller.open(child);
    expect(child.worktree).toEqual(source.worktree);
    expect(child.turns[0]?.worktree).toEqual(source.turns[0]?.worktree);
    await repo.git("worktree", "remove", "--", directory);
    await expect(h.coordinator.execute(child, "agent", "do not use another directory")).rejects.toThrow("is unavailable");
    expect(h.executeConversation).toHaveBeenCalledOnce();
    expect((await h.history.session(child.id))?.turns.map((turn) => turn.input)).toEqual(["source turn"]);
  }, 15_000);

  it("retains the legacy execution path for old sessions or a workspace outside Git", async () => {
    const legacy = conversation("old", [{ id: "prior", input: "prior turn", output: "ok", createdAt: 1, process: [] }]);
    const withGit = await setup({ sessions: [legacy] });
    const old = withGit.controller.active();
    expect(old.id).toBe(legacy.id);
    await withGit.coordinator.execute(old, "ask", "old history");
    expect(old.worktree).toBeUndefined();
    const nonGit = join(repo.directory, "without Git");
    // The fixture sits below the Dext checkout, so stop ancestor discovery
    // at the fixture boundary while testing a directory without its own Git.
    await mkdir(nonGit);
    vi.stubEnv("GIT_CEILING_DIRECTORIES", repo.directory);
    try {
      const withoutGit = await setup({}, () => nonGit);
      const fresh = withoutGit.controller.active();
      await withoutGit.coordinator.execute(fresh, "ask", "non-Git workspace");
      expect(fresh.worktree).toBeUndefined();
      expect(withoutGit.executeConversation).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 15_000);
});

describe("captured worktree execution", () => {
  it("stops Build when the same tab selects a different worktree during the Plan read", async () => {
    let resolvePlan!: (content: string) => void;
    const plan = new Promise<string>((resolve) => { resolvePlan = resolve; });
    const readPlan = vi.fn(() => plan);
    const h = await setup({ readPlan });
    try {
      const session = h.controller.active();
      const second = join(repo.directory, "second");
      await repo.git("worktree", "add", "-b", "second", second);
      await h.controller.selectWorktree(session.id, repo.root);
      const original = session.worktree;
      const originalPlanStatus = session.planStatus;
      const building = h.plans.build(".dext/plans/a.plan.md");
      const rejected = expect(building).rejects.toThrow("conversation worktree changed");
      await h.controller.selectWorktree(session.id, second);
      resolvePlan("# Plan from the original worktree\n\n## Tasks\n\n- [ ] Original task");
      await rejected;
      expect(readPlan).toHaveBeenCalledExactlyOnceWith(".dext/plans/a.plan.md", original);
      expect(h.executeConversation).not.toHaveBeenCalled();
      expect(session.worktree?.identity.root).toBe(await realpath(second));
      expect(session.planStatus).toBe(originalPlanStatus);
      expect(session.activePlanPath).toBeUndefined();
    } finally {
      h.dispose();
    }
  }, 35000);

  it("preserves the new worktree's selected Plan when the old Build stops during publication", async () => {
    const h = await setup({ readPlan: async () => "# Plan\n\n## Tasks\n\n- [ ] Original task" });
    let releasePublication!: () => void;
    const publication = new Promise<void>((resolve) => { releasePublication = resolve; });
    try {
      const session = h.controller.active();
      const second = join(repo.directory, "second");
      const oldPath = ".dext/plans/old.plan.md";
      const newPath = ".dext/plans/new.plan.md";
      await repo.git("worktree", "add", "-b", "second", second);
      await h.controller.selectWorktree(session.id, repo.root);
      await h.plans.setActivePlan(oldPath);
      const post = vi.spyOn(h.controller, "postPlanContext").mockImplementationOnce(() => publication);
      const rejected = expect(h.plans.build(oldPath)).rejects.toThrow("conversation worktree changed");
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
      await h.controller.selectWorktree(session.id, second);
      await h.plans.setActivePlan(newPath);
      releasePublication();
      await rejected;

      expect(h.executeConversation).not.toHaveBeenCalled();
      const selected = { activePlanPath: newPath, planStatus: "active" };
      expect(session).toMatchObject(selected);
      expect(await h.history.session(session.id)).toMatchObject(selected);
    } finally {
      releasePublication();
      h.dispose();
    }
  }, 35000);

  it("keeps simultaneous Ask and Agent turns separate across a Tab switch and cancellation", async () => {
    const entered = new Map<string, Readonly<ExecutionMetadata>>();
    const releases = new Map<string, (value: InputExecutionResponse) => void>();
    const h = await setup({ executeConversation: (_mode, input, metadata) => {
      entered.set(input, metadata);
      return new Promise((resolve) => releases.set(input, resolve));
    } });
    const a = h.controller.active();
    const b = await h.worktrees.create(a, { branch: "other", directory: join(repo.directory, "other dir"), start: { kind: "head" } });
    const first = h.coordinator.execute(a, "ask", "a");
    const second = h.coordinator.execute(b, "agent", "b");
    await vi.waitFor(() => expect(entered.size).toBe(2), { timeout: 10000 });
    h.controller.activate(a);
    expect(entered.get("a")?.worktree?.identity.root).toBe(await realpath(repo.root));
    expect(entered.get("b")?.worktree).toEqual(b.worktree);
    expect(h.coordinator.active(b.id)?.worktree).toEqual(b.worktree);
    h.coordinator.abort(b.id);
    expect(entered.get("a")?.signal?.aborted).toBe(false);
    expect(entered.get("b")?.signal?.aborted).toBe(true);
    for (const release of releases.values()) release({ kind: "workflow", executions: [] });
    await Promise.all([first, second]);
    expect((await h.history.session(a.id))?.turns[0]?.worktree).toEqual(a.worktree);
    expect((await h.history.session(b.id))?.turns[0]?.worktree).toEqual(b.worktree);
  }, 20_000);

  it("uses the captured Code scope for queued Build and verifies a provider wake against its own Tab", async () => {
    const path = ".dext/plans/task.plan.md";
    const text = "## Tasks\n1. [ ] Check the task";
    const planHash = createHash("sha256").update(text).digest("hex");
    const readPlan = vi.fn(() => Promise.resolve(text));
    let wake: ExecutionMetadata["onAgentWake"];
    let validate: ExecutionMetadata["validateWorktree"];
    const h = await setup({
      readPlan,
      executeInput: () => Promise.resolve({ kind: "workflow", executions: [{
        invocation: { kind: "invocation", method: "executePlan", source: "code", arguments: [{ name: "planHash", value: planHash }] },
        method: { id: "executePlan", title: "Execute Plan", kind: "command", source: "builtin" },
        result: { kind: "plan", text: "Queued", planPath: path },
        durationMs: 0
      }] }),
      executeConversation: (mode, _source, metadata) => {
        expect(mode).toBe("plan");
        wake = metadata.onAgentWake;
        validate = metadata.validateWorktree;
        metadata.planTodo?.({ updates: [{ id: "plan-1", status: "completed" }], verification: "passed" });
        return Promise.resolve({ kind: "workflow", executions: [] });
      }
    });
    const main = h.controller.active();
    const root = join(repo.directory, "queued");
    const tab = await h.worktrees.create(main, { branch: "queued", directory: root, start: { kind: "head" } });
    h.controller.activate(main);
    await h.coordinator.execute(tab, "code", "code");
    expect(readPlan).toHaveBeenCalledWith(path, tab.worktree);
    expect(h.executeInput.mock.calls[0]?.[1].worktree).toEqual(tab.worktree);
    expect(h.executeConversation.mock.calls[0]?.[2].worktree).toEqual(tab.worktree);
    await expect(validate?.()).resolves.toBeUndefined();
    wake?.({ state: "notice", text: "Background continuation" });
    wake?.({ state: "end", text: "Worktree follow-up completed" });
    await vi.waitFor(async () => expect((await h.history.session(tab.id))?.turns.at(-1)?.input).toBe("Background continuation"));
    expect((await h.history.session(tab.id))?.turns.at(-1)?.worktree).toEqual(tab.worktree);
    await repo.git("worktree", "remove", "--", root);
    await expect(validate?.()).rejects.toThrow(/is unavailable/);
  }, 25_000);
});
