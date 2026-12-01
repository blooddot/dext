/** @module-tag worktree-integration */
import { mkdir, readFile, realpath, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  gitWorktreeFile, identifyGitWorktree, listGitWorktrees, readGitWorktree, revalidateGitWorktree, runWorktreeGit
} from "../src/platform/node/worktreeGit.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";
import { deleteWorktreeBranch, removeGitWorktree, worktreeBranchDeletion, worktreeRemoval } from "../src/platform/node/worktreeCleanup.js";

let repo: Awaited<ReturnType<typeof createWorktreeRepository>>;
beforeEach(async () => { repo = await createWorktreeRepository(); });
afterEach(async () => { await repo?.cleanup(); });

describe("Git worktree discovery", () => {
  it("reads the main and external worktree identities, full refs, and detached HEAD", async () => {
    const task = join(repo.directory, "任务 one");
    const detached = join(repo.directory, "detached");
    await repo.git("worktree", "add", "-b", "task", task, repo.head);
    await repo.git("worktree", "add", "--detach", detached, repo.head);
    await repo.git("worktree", "lock", "--reason", "off disk\n手动", detached);
    const list = await listGitWorktrees(repo.root);
    expect(list).toHaveLength(3);
    expect(list.find((entry) => entry.branchRef === "refs/heads/main"))
      .toMatchObject({ head: repo.head, detached: false, bare: false });
    expect(list.find((entry) => entry.detached))
      .toMatchObject({ head: repo.head, locked: "off disk\n手动" });
    expect(list.find((entry) => entry.branchRef === "refs/heads/task"))
      .toMatchObject({ head: repo.head, detached: false });
    const main = await identifyGitWorktree(repo.root);
    const linked = await identifyGitWorktree(repo.root, task);
    expect(main).toMatchObject({ root: await realpath(repo.root), gitDir: main.commonDir });
    expect(linked).toMatchObject({ root: await realpath(task), commonDir: main.commonDir });
    expect(linked.gitDir).not.toBe(main.gitDir);
    expect(await realpath((await readGitWorktree(linked)).indexPath)).toBe(join(linked.gitDir, "index"));
    expect((await identifyGitWorktree(repo.root, detached)).root).toBe(await realpath(detached));
  });

  it("rejects stale and reused registrations and copied Git links within the same repository", async () => {
    const task = join(repo.directory, "task");
    const other = join(repo.directory, "other");
    await repo.git("worktree", "add", "-b", "task", task, repo.head);
    await repo.git("worktree", "add", "-b", "other", other, repo.head);
    const original = await identifyGitWorktree(repo.root, task);
    const gitLink = join(task, ".git");
    const link = await readFile(gitLink);
    await unlink(gitLink);
    await writeFile(gitLink, await readFile(join(other, ".git")));
    await expect(identifyGitWorktree(repo.root, task)).rejects.toThrow("registration");
    await writeFile(gitLink, link);
    await rename(task, join(repo.directory, "moved"));
    expect((await listGitWorktrees(repo.root)).some((entry) => entry.prunable !== undefined)).toBe(true);
    await expect(revalidateGitWorktree(original)).rejects.toThrow();
    await mkdir(task);
    await writeFile(gitLink, link);
    await expect(revalidateGitWorktree(original)).rejects.toThrow("replaced");
  });

  it("refuses directory links outside the selected worktree, traversal and Git administration", async () => {
    const other = join(repo.directory, "other");
    await repo.git("worktree", "add", "-b", "other", other, repo.head);
    const identity = await identifyGitWorktree(repo.root);
    const mode = process.platform === "win32" ? "junction" : "dir";
    await symlink(other, join(repo.root, "outside"), mode);
    await symlink(identity.gitDir, join(repo.root, "admin"), mode);
    for (const candidate of ["outside/tracked.txt", "outside/new.txt", "../other/tracked.txt", ".git/HEAD", "admin/HEAD"]) {
      await expect(gitWorktreeFile(identity, candidate)).rejects.toThrow("outside");
    }
    expect(await gitWorktreeFile(identity, "tracked.txt")).toBe(join(identity.root, "tracked.txt"));
    expect(await gitWorktreeFile(identity, "new.txt")).toBe(join(identity.root, "new.txt"));
  });
});

describe("Git status within a worktree", () => {
  it("distinguishes staged, unstaged, untracked and renamed paths without refreshing the index", async () => {
    const identity = await identifyGitWorktree(repo.root);
    await repo.git("mv", "rename me.txt", "  renamed 名字.txt");
    await writeFile(join(repo.root, "tracked.txt"), "staged\n");
    await repo.git("add", "tracked.txt");
    await writeFile(join(repo.root, "tracked.txt"), "unstaged\n");
    await writeFile(join(repo.root, "new 文件.txt"), "untracked\n");
    const before = await readFile(join(identity.gitDir, "index"));
    const state = await readGitWorktree(identity);
    expect(state).toMatchObject({ registration: { head: repo.head, branchRef: "refs/heads/main" }, operations: [] });
    expect(state.changes).toHaveLength(3);
    expect(state.changes.find((entry) => entry.path === "  renamed 名字.txt"))
      .toMatchObject({ kind: "renamed", originalPath: "rename me.txt", index: "R", worktree: "." });
    expect(state.changes.find((entry) => entry.path === "tracked.txt"))
      .toMatchObject({ kind: "tracked", index: "M", worktree: "M" });
    expect(state.changes.find((entry) => entry.path === "new 文件.txt"))
      .toMatchObject({ kind: "untracked" });
    expect(await readFile(state.indexPath)).toEqual(before);
  });

  it("takes operation markers and unmerged status from the relevant linked index", async () => {
    const task = join(repo.directory, "task");
    await repo.git("worktree", "add", "-b", "task", task, repo.head);
    const identity = await identifyGitWorktree(repo.root, task);
    await writeFile(join(repo.root, "tracked.txt"), "main\n");
    await repo.git("commit", "-am", "main change");
    await writeFile(join(task, "tracked.txt"), "task\n");
    await runWorktreeGit(task, ["commit", "-am", "task change"]);
    await expect(runWorktreeGit(task, ["merge", "--no-edit", "main"])).rejects.toMatchObject({ code: 1 });
    const state = await readGitWorktree(identity);
    expect(dirname(await realpath(state.indexPath))).toBe(identity.gitDir);
    expect(basename(state.indexPath)).toBe("index");
    expect(state.operations).toEqual(["merge"]);
    expect(state.changes).toMatchObject([{ kind: "unmerged", path: "tracked.txt", index: "U", worktree: "U" }]);
    const anchor = await identifyGitWorktree(repo.root);
    expect((await readGitWorktree(anchor)).operations).toEqual([]);
    await expect(worktreeRemoval(anchor, identity, "refs/heads/main", async () => {})).rejects.toThrow("Git operation in progress");
  });
});

describe("protected worktree cleanup", () => {
  it("protects dirty, locked, and in-use worktrees and preserves undelivered commits on removal", async () => {
    const root = join(repo.directory, "task");
    const anchor = await identifyGitWorktree(repo.root);
    await repo.git("worktree", "add", "-b", "task", root, repo.head);
    const identity = await identifyGitWorktree(repo.root, root);
    const targetRef = "refs/heads/main";
    const canWrite = async () => {};
    await expect(worktreeRemoval(anchor, anchor, undefined, canWrite)).rejects.toThrow("main worktree");
    await expect(worktreeRemoval(anchor, identity, targetRef, async () => { throw new Error("Worktree is open in the active workspace"); })).rejects.toThrow("open in the active workspace");
    await writeFile(join(root, "tracked.txt"), "local change\n");
    await expect(worktreeRemoval(anchor, identity, targetRef, canWrite)).rejects.toThrow("local changes");
    await runWorktreeGit(root, ["commit", "-am", "task change"]);
    await repo.git("worktree", "lock", "--", root);
    await expect(worktreeRemoval(anchor, identity, targetRef, canWrite)).rejects.toThrow("locked by Git");
    await repo.git("worktree", "unlock", "--", root);
    await expect(worktreeBranchDeletion(anchor, "refs/heads/task", targetRef)).rejects.toThrow("still checked out");
    const taskHead = (await repo.git("rev-parse", "refs/heads/task")).trim();
    const removal = await worktreeRemoval(anchor, identity, targetRef, canWrite);
    expect(removal).toMatchObject({ branchRef: "refs/heads/task", head: taskHead, deliveryWarning: "pending" });

    await removeGitWorktree(anchor, removal, canWrite);

    await expect(revalidateGitWorktree(identity)).rejects.toThrow();
    expect((await repo.git("rev-parse", "refs/heads/task")).trim()).toBe(taskHead);
    expect((await repo.git("rev-parse", targetRef)).trim()).toBe(repo.head);
    await expect(worktreeBranchDeletion(anchor, "refs/heads/task", targetRef)).rejects.toThrow("does not contain the branch's current commit");

    await repo.git("merge", "--ff-only", "task");
    const deletion = await worktreeBranchDeletion(anchor, "refs/heads/task", targetRef);
    await writeFile(join(repo.root, "tracked.txt"), "target moved\n");
    await repo.git("commit", "-am", "target moved");
    await expect(deleteWorktreeBranch(anchor, deletion, canWrite)).rejects.toThrow("Confirm deletion again");
    await deleteWorktreeBranch(anchor, await worktreeBranchDeletion(anchor, "refs/heads/task", targetRef), canWrite);
    expect(await repo.git("branch", "--list", "task")).toBe("");
  }, 90000);
});
