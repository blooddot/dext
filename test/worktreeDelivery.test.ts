/** @module-tag worktree-integration */
import { chmod, copyFile, lstat, mkdir, readFile, readlink, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { removeGitWorktree, worktreeRemoval } from "../src/platform/node/worktreeCleanup.js";
import { changeWorktreeIndex, commitStagedWorktree, commitWorktreeSelection, reviewGitWorktree } from "../src/platform/node/worktreeDelivery.js";
import { createGitWorktree, identifyGitWorktree, readGitWorktree, runWorktreeGit } from "../src/platform/node/worktreeGit.js";
import { deliverWorktreeMerge, gitCommitIncluded, localMergeBranches, previewWorktreeMerge, recoverWorktreeMergeResult, sameWorktreeMergePreview } from "../src/platform/node/worktreeMerge.js";
import { WorktreeJournal } from "../src/features/conversations/host/worktreeJournal.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";

describe("worktree staging and staged commits", () => {
  it("stages exact paths, unstages a rename, and commits the index version while retaining newer edits", async () => {
    const repo = await createWorktreeRepository();
    try {
      const identity = await identifyGitWorktree(repo.root);
      const snapshot = () => reviewGitWorktree(identity, false);
      const tracked = join(repo.root, "tracked.txt");
      const authorize = vi.fn();
      await writeFile(tracked, "to stage\n");
      await mkdir(join(repo.root, "folder"));
      await writeFile(join(repo.root, "folder", "literal[1].txt"), "stage me\n");
      await writeFile(join(repo.root, "folder", "literal1.txt"), "do not stage\n");
      const binary = Buffer.from([0, 10, 255, 10, 0]);
      await writeFile(join(repo.root, "binary.bin"), binary);
      await repo.git("add", "binary.bin");
      await repo.git("mv", "rename me.txt", "moved.txt");
      const draft = await snapshot();
      expect(draft.files.find(({ change }) => change.path === "binary.bin")?.versions[0]?.index?.bytes).toEqual(binary);
      const unstaged = await changeWorktreeIndex(draft, draft.files.filter(({ change }) => change.path === "moved.txt"), "unstage", authorize);
      expect(await repo.git("diff", "--cached", "--name-only")).toBe("binary.bin\n");
      await repo.git("reset", "-q", "--", "binary.bin");
      const entries = unstaged.files.filter(({ change }) => ["tracked.txt", "folder/literal[1].txt"].includes(change.path));
      const files = await unstaged.loadFiles(entries, { indexOperation: "stage" });
      await changeWorktreeIndex({ state: unstaged.state, files }, files, "stage", authorize);
      const staged = await snapshot();
      await writeFile(tracked, "newer working copy\n");

      const commit = await commitStagedWorktree(staged, "staged versions only", authorize);

      expect((await repo.git("rev-parse", "HEAD")).trim()).toBe(commit);
      expect(await repo.git("show", "HEAD:tracked.txt")).toBe("to stage\n");
      expect(await readFile(tracked, "utf8")).toBe("newer working copy\n");
      expect(await repo.git("diff", "--cached", "--name-only")).toBe("");
      expect((await repo.git("show", "--format=", "--name-only", "HEAD")).trim().split("\n")).toEqual(["folder/literal[1].txt", "tracked.txt"]);
    } finally {
      await repo.cleanup();
    }
  });

  it("refuses a staged commit if Git's index changes after review", async () => {
    const repo = await createWorktreeRepository();
    try {
      const identity = await identifyGitWorktree(repo.root);
      const path = join(repo.root, "tracked.txt");
      await writeFile(path, "reviewed\n");
      const review = await reviewGitWorktree(identity, false);
      const installed = await changeWorktreeIndex(review, review.files, "stage", () => {});
      expect(installed.files.map(({ change }) => [change.path, change.index, change.worktree])).toEqual([["tracked.txt", "M", "."]]);
      await writeFile(path, "replaced staged copy\n");
      await repo.git("add", "tracked.txt");

      const files = await installed.loadFiles(installed.files);
      expect(files[0]?.versions[0]?.index?.bytes).toEqual(Buffer.from("reviewed\n"));
      await expect(commitStagedWorktree({ state: installed.state, files }, "stale", () => {})).rejects.toThrow("Staged changes changed after review.");

      expect((await repo.git("rev-parse", "HEAD")).trim()).toBe(repo.head);
      expect(await repo.git("show", ":tracked.txt")).toBe("replaced staged copy\n");
    } finally {
      await repo.cleanup();
    }
  });
});

describe("worktree file review and selected commit", () => {
  it("reviews index and working content and commits only confirmed additions, deletions and renames", async () => {
    const repo = await createWorktreeRepository();
    try {
      const file = (path: string) => join(repo.root, path);
      await writeFile(file("remove.txt"), "remove\n");
      await repo.git("add", "remove.txt");
      await repo.git("commit", "-m", "prepare deletion");
      await writeFile(file("tracked.txt"), "staged\n");
      await repo.git("add", "tracked.txt");
      await writeFile(file("tracked.txt"), "working\n");
      const untouchedIndex = await repo.git("ls-files", "--stage", "--", "tracked.txt");
      await repo.git("mv", "rename me.txt", "moved.txt");
      await unlink(file("remove.txt"));
      await writeFile(file("new space 文件.txt"), "added\n");
      const identity = await identifyGitWorktree(repo.root);
      const snapshot = await reviewGitWorktree(identity);
      const tracked = snapshot.files.find((item) => item.change.path === "tracked.txt");
      expect(tracked?.change).toMatchObject({ index: "M", worktree: "M" });
      expect(tracked?.versions.map(({ index, working }) => [Buffer.from(index!.bytes).toString(), Buffer.from(working!.bytes).toString()]))
        .toEqual([["staged\n", "working\n"]]);
      expect(snapshot.files.find((item) => item.change.path === "moved.txt")?.versions.map((version) => version.path))
        .toEqual(["rename me.txt", "moved.txt"]);
      const authorize = vi.fn(async () => {});
      const result = await commitWorktreeSelection(snapshot, ["moved.txt", "remove.txt", "new space 文件.txt"], "deliver selected files", authorize);
      expect(result.status).toBe("committed");
      expect(authorize).toHaveBeenLastCalledWith(identity, ["rename me.txt", "moved.txt", "remove.txt", "new space 文件.txt"]);
      expect((await repo.git("show", "--name-only", "--format=", "--no-renames", "-z", "HEAD")).split("\0").filter(Boolean).sort())
        .toEqual(["moved.txt", "new space 文件.txt", "remove.txt", "rename me.txt"].sort());
      expect(await repo.git("ls-files", "--stage", "--", "tracked.txt")).toBe(untouchedIndex);
      expect(result.review.files.map((item) => item.change.path)).toEqual(["tracked.txt"]);
    } finally {
      await repo.cleanup();
    }
  }, 35000);

  it.each([
    { symlinks: false, autocrlf: false, stagedCrlf: false, removeFromIndex: false, mode: "120000", committed: "missing\r\ntarget\r\n" },
    { symlinks: false, autocrlf: true, stagedCrlf: false, removeFromIndex: false, mode: "120000", committed: "missing\ntarget\n" },
    { symlinks: false, autocrlf: true, stagedCrlf: true, removeFromIndex: false, mode: "120000", committed: "missing\r\ntarget\r\n" },
    { symlinks: false, autocrlf: true, stagedCrlf: true, removeFromIndex: false, linked: true, mode: "120000", committed: "missing\r\ntarget\r\n" },
    { symlinks: false, autocrlf: true, stagedCrlf: false, removeFromIndex: true, mode: "100644", committed: "missing\ntarget\n" },
    { symlinks: true, autocrlf: true, stagedCrlf: false, removeFromIndex: false, mode: "100644", committed: "missing\ntarget\n" }
  ])("matches Git for a regular file replacing or acting as a symlink (symlinks=$symlinks, autocrlf=$autocrlf, stagedCrlf=$stagedCrlf, removeFromIndex=$removeFromIndex, linked=$linked)", async ({ symlinks, autocrlf, stagedCrlf, removeFromIndex, linked, mode, committed }) => {
    const repo = await createWorktreeRepository();
    try {
      const path = "link.txt";
      const root = linked ? join(repo.directory, "task") : repo.root;
      if (linked) await repo.git("worktree", "add", "-b", "task", root);
      const git = (...args: string[]) => runWorktreeGit(root, args);
      await git("config", "core.symlinks", "false");
      const oid = (await runWorktreeGit(root, ["hash-object", "-w", "--stdin"], "tracked.txt")).trim();
      await git("update-index", "--add", "--cacheinfo", `120000,${oid},${path}`);
      await git("commit", "-m", "record symlink");
      await git("checkout", "--", path);
      expect(await readFile(join(root, path), "utf8")).toBe("tracked.txt");
      if (stagedCrlf) {
        const stagedOid = (await runWorktreeGit(root, ["hash-object", "-w", "--no-filters", "--stdin"], "staged\r\ntarget\r\n")).trim();
        await git("update-index", "--cacheinfo", `120000,${stagedOid},${path}`);
      }
      await git("config", "core.symlinks", String(symlinks));
      await git("config", "core.autocrlf", String(autocrlf));
      if (removeFromIndex) await git("update-index", "--force-remove", "--", path);
      const contents = "missing\r\ntarget\r\n";
      await writeFile(join(root, path), contents);

      const originalEntry = await git("ls-files", "--stage", "--", path);
      const identity = await identifyGitWorktree(repo.root, root);
      const { indexPath } = await readGitWorktree(identity);
      const nativeIndex = join(repo.directory, "native-index");
      await copyFile(indexPath, nativeIndex);
      const nativeGit = (...args: string[]) => runWorktreeGit(root, args, undefined, nativeIndex);
      const hooks = join(repo.directory, "index-hooks");
      const marker = join(hooks, "index-changed");
      if (stagedCrlf) {
        await mkdir(hooks);
        const hook = join(hooks, "post-index-change");
        await writeFile(hook, '#!/bin/sh\nprintf "index changed\\n" >> "$(dirname "$0")/index-changed"\n');
        await chmod(hook, 0o755);
        await git("config", "core.hooksPath", hooks);
      }
      await nativeGit("add", "--", path);
      if (stagedCrlf) {
        expect(await readFile(marker, "utf8")).toContain("index changed");
        await unlink(marker);
      }
      const nativeEntry = await nativeGit("ls-files", "--stage", "--", path);
      const nativeOid = (await nativeGit("rev-parse", `:${path}`)).trim();
      expect(nativeEntry.startsWith(`${mode} `)).toBe(true);

      const review = await reviewGitWorktree(identity);
      if (stagedCrlf) await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
      const version = review.files.find((item) => item.change.path === path)?.versions[0];
      expect(version?.working).toEqual({ mode, bytes: Buffer.from(contents) });
      expect(version?.commit).toEqual({ mode, bytes: Buffer.from(committed) });
      expect(await git("ls-files", "--stage", "--", path)).toBe(originalEntry);
      const result = await commitWorktreeSelection(review, [path], "update symlink target", async () => {});
      expect(result.status).toBe("committed");
      expect(await git("ls-files", "--stage", "--", path)).toBe(nativeEntry);
      expect(await git("ls-tree", "HEAD", "--", path)).toBe(`${mode} blob ${nativeOid}\t${path}\n`);
      expect(await git("show", `HEAD:${path}`)).toBe(committed);
    } finally {
      await repo.cleanup();
    }
  }, 35000);

  it("commits on-disk symlink targets as raw bytes even when the path has a clean filter", async () => {
    const repo = await createWorktreeRepository();
    const path = "link.txt";
    const link = join(repo.root, path);
    try {
      await writeFile(join(repo.root, ".gitattributes"), `${path} filter=rewrite\n`);
      await repo.git("config", "filter.rewrite.clean", "git hash-object --stdin");
      await repo.git("config", "filter.rewrite.required", "true");
      const initialOid = (await repo.git("rev-parse", "HEAD:tracked.txt")).trim();
      await repo.git("update-index", "--add", "--cacheinfo", `120000,${initialOid},${path}`);
      await symlink(join(repo.root, "missing"), link, process.platform === "win32" ? "junction" : "dir");
      const bytes = await readlink(link, { encoding: "buffer" });
      const rawOid = (await runWorktreeGit(repo.root, ["hash-object", "--no-filters", "--stdin"], bytes)).trim();
      const filteredOid = (await runWorktreeGit(repo.root, ["hash-object", `--path=${path}`, "--stdin"], bytes)).trim();
      expect(rawOid).not.toBe(filteredOid);

      const review = await reviewGitWorktree(await identifyGitWorktree(repo.root));
      const version = review.files.find((item) => item.change.path === path)?.versions[0];
      expect(version?.working).toEqual({ mode: "120000", bytes });
      expect(version?.commitOid).toBe(rawOid);
      const result = await commitWorktreeSelection(review, [path], "record link target", async () => {});
      expect(result.status).toBe("committed");
      expect(await repo.git("ls-tree", "HEAD", "--", path)).toBe(`120000 blob ${rawOid}\t${path}\n`);
      expect(await repo.git("ls-files", "--stage", "--", path)).toBe(`120000 ${rawOid} 0\t${path}\n`);
    } finally {
      await unlink(link).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      await repo.cleanup();
    }
  }, 35000);

  it("rejects stale reviewed content and index entries before authorization", async () => {
    const repo = await createWorktreeRepository();
    try {
      const path = join(repo.root, "tracked.txt");
      const identity = await identifyGitWorktree(repo.root);
      const authorize = vi.fn();
      await writeFile(path, "first\n");
      const first = await reviewGitWorktree(identity);
      await writeFile(path, "later\n");
      await expect(commitWorktreeSelection(first, ["tracked.txt"], "stale", authorize)).rejects.toThrow("Refresh the review");
      const later = await reviewGitWorktree(identity);
      await repo.git("add", "tracked.txt");
      await expect(commitWorktreeSelection(later, ["tracked.txt"], "stale index", authorize)).rejects.toThrow("Refresh the review");
      expect(authorize).not.toHaveBeenCalled();
      expect((await repo.git("rev-parse", "HEAD")).trim()).toBe(repo.head);
    } finally {
      await repo.cleanup();
    }
  }, 35000);

  it("commits the reviewed bytes even if the working file is saved after validation", async () => {
    const repo = await createWorktreeRepository();
    try {
      const path = join(repo.root, "tracked.txt");
      await writeFile(path, "reviewed\n");
      const reviewed = await reviewGitWorktree(await identifyGitWorktree(repo.root));
      const result = await commitWorktreeSelection(reviewed, ["tracked.txt"], "reviewed change", async () => {
        await writeFile(path, "saved after review\n");
      });
      expect(result.status).toBe("committed");
      expect(await repo.git("show", "HEAD:tracked.txt")).toBe("reviewed\n");
      expect(await repo.git("show", ":tracked.txt")).toBe("reviewed\n");
      expect(await readFile(path, "utf8")).toBe("saved after review\n");
      expect(result.review.files.map(({ change }) => change.path)).toEqual(["tracked.txt"]);
    } finally {
      await repo.cleanup();
    }
  }, 35000);

  it("keeps an external HEAD update and leaves the real index untouched", async () => {
    const repo = await createWorktreeRepository();
    try {
      await writeFile(join(repo.root, "tracked.txt"), "reviewed\n");
      const reviewed = await reviewGitWorktree(await identifyGitWorktree(repo.root));
      const index = await repo.git("ls-files", "--stage");
      const authorize = vi.fn(async () => {});
      authorize.mockImplementationOnce(async () => {}).mockImplementationOnce(async () => {
        await repo.git("commit", "--allow-empty", "-m", "external update");
      });
      const result = await commitWorktreeSelection(reviewed, ["tracked.txt"], "Dext change", authorize);
      expect(result).toMatchObject({ status: "failed", error: expect.stringContaining("HEAD") });
      expect(await repo.git("log", "-1", "--format=%s")).toBe("external update\n");
      expect(await repo.git("show", "HEAD:tracked.txt")).toBe("base\n");
      expect(await repo.git("ls-files", "--stage")).toBe(index);
    } finally {
      await repo.cleanup();
    }
  }, 35000);

  it("returns the actual working and staged content after a commit hook fails", async () => {
    const repo = await createWorktreeRepository();
    try {
      const hooks = join(repo.directory, "hooks");
      await mkdir(hooks);
      const hook = join(hooks, "pre-commit");
      await writeFile(hook, "#!/bin/sh\nprintf 'review fixture rejected commit\\n' >&2\nexit 1\n");
      await chmod(hook, 0o755);
      await repo.git("config", "core.hooksPath", hooks);
      await writeFile(join(repo.root, "selected.txt"), "new content\n");
      await writeFile(join(repo.root, "tracked.txt"), "keep staged\n");
      await repo.git("add", "tracked.txt");
      const original = await repo.git("ls-files", "--stage", "--", "tracked.txt");
      const identity = await identifyGitWorktree(repo.root);
      const reviewed = await reviewGitWorktree(identity);
      const result = await commitWorktreeSelection(reviewed, ["selected.txt"], "rejected", () => {});
      expect(result.status).toBe("failed");
      if (result.status === "failed") expect(result.error).toContain("review fixture rejected commit");
      expect(result.review.state.registration.head).toBe(repo.head);
      expect(result.review.files.find(({ change }) => change.path === "selected.txt")?.change).toMatchObject({ kind: "untracked" });
      expect(await repo.git("ls-files", "--stage", "--", "tracked.txt")).toBe(original);
    } finally {
      await repo.cleanup();
    }
  }, 35000);
});

describe("worktree merge preview", () => {
  it("pins the branch commits and compares fast-forward and unchecked-out targets", async () => {
    const repo = await createWorktreeRepository();
    try {
      const directory = join(repo.directory, "task");
      await repo.git("branch", "not-checked-out");
      await repo.git("worktree", "add", "-b", "task", directory);
      await writeFile(join(directory, "tracked.txt"), "task\n");
      await runWorktreeGit(directory, ["commit", "-am", "task update"]);
      const identity = await identifyGitWorktree(repo.root, directory);
      const branches = await localMergeBranches(identity);
      expect(branches.find((branch) => branch.ref === "refs/heads/main")?.registration?.root.replaceAll("\\", "/")).toBe(repo.root.replaceAll("\\", "/"));
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(preview.kind).toBe("fast-forward");
      expect(preview.target.head).toBe(repo.head);
      expect(preview.commits).toEqual([{ oid: preview.source.head, subject: "task update" }]);
      expect(preview.files).toEqual([{ status: "M", path: "tracked.txt" }]);
      expect(preview.blocked).toBeUndefined();
      const unchecked = await previewWorktreeMerge(identity, "refs/heads/not-checked-out");
      expect(unchecked.target.state).toBeUndefined();
      expect(unchecked.blocked).toMatch(/Check out the target branch/u);
      expect(unchecked.files).toEqual(preview.files);
      await writeFile(join(directory, "leftover.txt"), "one\n");
      const once = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(sameWorktreeMergePreview(preview, once)).toBe(false);
      await writeFile(join(directory, "leftover.txt"), "two\n");
      const twice = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(sameWorktreeMergePreview(once, twice)).toBe(false);
      expect(twice.blocked).toBeUndefined();
    } finally {
      await repo.cleanup();
    }
  }, 45000);

  it("reports diverged conflict paths and leaves both indexes and working files unchanged", async () => {
    const repo = await createWorktreeRepository();
    try {
      const directory = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", directory);
      await writeFile(join(directory, "tracked.txt"), "task\n");
      await runWorktreeGit(directory, ["commit", "-am", "task edits"]);
      await writeFile(join(repo.root, "tracked.txt"), "target\n");
      await repo.git("commit", "-am", "target edits");
      const identity = await identifyGitWorktree(repo.root, directory);
      const target = await identifyGitWorktree(repo.root);
      await writeFile(join(directory, "remaining.txt"), "remain\n");
      const [sourceState, targetState] = await Promise.all([readGitWorktree(identity), readGitWorktree(target)]);
      const paths = [sourceState.indexPath, targetState.indexPath, join(directory, "tracked.txt"), join(repo.root, "tracked.txt"), join(directory, "remaining.txt")];
      const before = await Promise.all(paths.map((path) => readFile(path)));
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      expect(preview.kind).toBe("merge");
      expect(preview.conflicts).toEqual([{ path: "tracked.txt", types: ["CONFLICT (contents)"] }]);
      expect(preview.commits.map((commit) => commit.subject)).toEqual(["task edits"]);
      expect(preview.files.map((file) => file.path)).toContain("tracked.txt");
      expect(await Promise.all(paths.map((path) => readFile(path)))).toEqual(before);
      expect((await readGitWorktree(identity)).operations).toEqual([]);
      expect((await readGitWorktree(target)).operations).toEqual([]);
    } finally {
      await repo.cleanup();
    }
  }, 45000);
});

function mergeHost() {
  const saved = new Map<string, unknown>();
  const journal = new WorktreeJournal({
    get: <T>(key: string) => saved.get(key) as T | undefined,
    update: async (key, entries) => { saved.set(key, entries); }
  });
  const authorize = vi.fn(async () => {});
  return { authorize, journal, writeIntent: journal.writeIntent.bind(journal), writeReceipt: journal.writeReceipt.bind(journal) };
}

describe("confirmed worktree delivery", () => {
  it("creates, commits, delivers and removes a task worktree", { tags: "worktree-smoke", timeout: 90000 }, async () => {
    const repo = await createWorktreeRepository();
    try {
      const anchor = await identifyGitWorktree(repo.root);
      const directory = join(repo.directory, "task");
      const origin = await createGitWorktree(anchor, { branch: "task", directory, start: { kind: "head" } }, () => {});
      expect(origin.sourceHead).toBe(repo.head);

      const file = "tracked.txt";
      const content = "task worktree change\n";
      await writeFile(join(directory, file), content);
      const review = await reviewGitWorktree(origin.identity);
      expect(review.files.map(({ change }) => change.path)).toEqual([file]);
      const host = mergeHost();
      const commit = await commitWorktreeSelection(review, [file], "update task file", host.authorize);
      expect(commit.status).toBe("committed");

      const target = "refs/heads/main";
      const preview = await previewWorktreeMerge(origin.identity, target);
      expect(preview.kind).toBe("fast-forward");
      expect(await deliverWorktreeMerge(preview, host)).toMatchObject({ status: "merged", resultHead: preview.source.head });
      expect(await readFile(join(repo.root, file), "utf8")).toBe(content);

      const removal = await worktreeRemoval(anchor, origin.identity, target, host.authorize);
      await removeGitWorktree(anchor, removal, host.authorize);
      await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await repo.cleanup();
    }
  });

  it.each(["fast-forward", "merge"])("reports an ignored file that blocks %s delivery and preserves its contents", async (kind) => {
    const repo = await createWorktreeRepository();
    try {
      const task = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", task);
      await writeFile(join(task, "local.conf"), "tracked incoming\n");
      await runWorktreeGit(task, ["add", "local.conf"]);
      await runWorktreeGit(task, ["commit", "-m", "add configuration"]);
      if (kind === "merge") {
        await writeFile(join(repo.root, "tracked.txt"), "target update\n");
        await repo.git("commit", "-am", "target update");
      }
      await mkdir(join(repo.root, ".git", "info"));
      await writeFile(join(repo.root, ".git", "info", "exclude"), "local.conf\n");
      const local = join(repo.root, "local.conf");
      await writeFile(local, "ignored local\n");
      const preview = await previewWorktreeMerge(await identifyGitWorktree(repo.root, task), "refs/heads/main");
      expect(preview.kind).toBe(kind);
      expect(preview.blocked).toBeUndefined();
      const result = await deliverWorktreeMerge(preview, mergeHost());
      expect(result).toMatchObject({ status: "failed", diagnostic: expect.stringContaining("local.conf") });
      expect(await repo.git("rev-parse", "HEAD")).toBe(`${preview.target.head}\n`);
      expect(await readFile(local, "utf8")).toBe("ignored local\n");
    } finally {
      await repo.cleanup();
    }
  }, 45000);

  it("blocks local edits, unsaved files and stale confirmations, then fast-forwards once from concurrent requests", async () => {
    const repo = await createWorktreeRepository();
    try {
      const task = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", task);
      await writeFile(join(task, "tracked.txt"), "source version\n");
      await runWorktreeGit(task, ["commit", "-am", "task change"]);
      const source = await identifyGitWorktree(repo.root, task);
      const host = mergeHost();
      await writeFile(join(task, "keep.txt"), "source uncommitted\n");
      const preview = await previewWorktreeMerge(source, "refs/heads/main");
      await writeFile(join(repo.root, "target-untracked.txt"), "target uncommitted\n");
      await expect(deliverWorktreeMerge(preview, host)).rejects.toThrow("has local changes");
      await unlink(join(repo.root, "target-untracked.txt"));
      host.authorize.mockRejectedValueOnce(new Error("The target has unsaved editor changes."));
      await expect(deliverWorktreeMerge(preview, host)).rejects.toThrow("unsaved editor changes");
      await writeFile(join(task, "keep.txt"), "updated source uncommitted\n");
      await expect(deliverWorktreeMerge(preview, host)).rejects.toThrow("preview has changed");
      expect(host.journal.entries(source.commonDir)).toEqual([]);
      const fresh = await previewWorktreeMerge(source, "refs/heads/main");
      const results = await Promise.allSettled([deliverWorktreeMerge(fresh, host), deliverWorktreeMerge(fresh, host)]);
      expect(results[0]).toMatchObject({ status: "fulfilled", value: { status: "merged", resultHead: fresh.source.head } });
      expect(results[1]).toMatchObject({ status: "rejected" });
      expect(host.journal.entries(source.commonDir)).toHaveLength(1);
      expect(host.journal.entries(source.commonDir)[0]?.receipt?.resultHead).toBe(fresh.source.head);
      expect(await readFile(join(task, "keep.txt"), "utf8")).toBe("updated source uncommitted\n");
    } finally {
      await repo.cleanup();
    }
  }, 90000);

  it("records a normal merge and captures an actual target conflict without confusing both directories", async () => {
    const repo = await createWorktreeRepository();
    try {
      const task = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", task);
      const source = await identifyGitWorktree(repo.root, task);
      await writeFile(join(task, "rename me.txt"), "task version\n");
      await runWorktreeGit(task, ["commit", "-am", "task change"]);
      await writeFile(join(repo.root, "tracked.txt"), "main version\n");
      await repo.git("commit", "-am", "main change");
      const host = mergeHost();
      const first = await previewWorktreeMerge(source, "refs/heads/main");
      expect(await deliverWorktreeMerge(first, host)).toMatchObject({ status: "merged" });
      const parents = (await repo.git("rev-list", "--parents", "-1", "HEAD")).trim().split(" ").slice(1);
      expect(parents).toEqual([first.target.head, first.source.head]);
      await writeFile(join(task, "tracked.txt"), "another task version\n");
      await runWorktreeGit(task, ["commit", "-am", "another task change"]);
      const conflict = await previewWorktreeMerge(source, "refs/heads/main");
      const result = await deliverWorktreeMerge(conflict, host);
      expect(result.status).toBe("conflict");
      expect((await readGitWorktree(source)).operations).toEqual([]);
      expect((await readGitWorktree(conflict.target.state!.identity)).operations).toEqual(["merge"]);
      const blocked = await previewWorktreeMerge(source, "refs/heads/main");
      await expect(deliverWorktreeMerge(blocked, host)).rejects.toThrow("has a Git operation in progress");
      expect(host.journal.entries(source.commonDir).map((entry) => entry.receipt?.status)).toEqual(["merged", "conflict"]);
    } finally {
      await repo.cleanup();
    }
  }, 90000);
});

describe("recovering delivery from Git", () => {
  it("recovers a fast-forward with only the saved intent and invalidates the receipt when either branch moves", async () => {
    const repo = await createWorktreeRepository();
    try {
      const task = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", task);
      await writeFile(join(task, "tracked.txt"), "first change\n");
      await runWorktreeGit(task, ["commit", "-am", "source"]);
      const identity = await identifyGitWorktree(repo.root, task);
      const preview = await previewWorktreeMerge(identity, "refs/heads/main");
      const operation = mergeHost();
      await expect(deliverWorktreeMerge(preview, { ...operation,
        writeReceipt: async () => { throw new Error("simulated exit before receipt"); }
      })).rejects.toThrow("simulated exit");
      const intent = operation.journal.entries(identity.commonDir)[0]!.intent;
      const targetHead = (await repo.git("rev-parse", "HEAD")).trim();
      expect(await recoverWorktreeMergeResult(repo.root, intent, targetHead)).toEqual({ included: true, resultHead: preview.source.head });
      await writeFile(join(task, "tracked.txt"), "next change\n");
      await runWorktreeGit(task, ["commit", "-am", "new source commit"]);
      const sourceHead = (await runWorktreeGit(task, ["rev-parse", "HEAD"])).trim();
      expect(await gitCommitIncluded(repo.root, sourceHead, targetHead)).toBe(false);
      await repo.git("reset", "--hard", repo.head);
      expect(await recoverWorktreeMergeResult(repo.root, intent, (await repo.git("rev-parse", "HEAD")).trim(), {
        intent, status: "merged", resultHead: targetHead
      })).toEqual({ included: false });
    } finally {
      await repo.cleanup();
    }
  }, 90000);
});
