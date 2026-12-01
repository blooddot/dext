import { readlink, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { identifyGitWorktree } from "../src/platform/node/worktreeGit.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TurnSnapshots } from "../src/platform/vscode/turnSnapshots.js";
import { changedWorkspaceFiles, dirtyBaseline } from "../src/platform/vscode/gitChanges.js";

/** In-memory stand-in for `vscode.workspace.fs`: files hold text, directories
 * hold the modification time pruning sorts by. Keys are slash-normalised so the
 * assertions do not depend on the platform separator. */
const mocks = vi.hoisted(() => {
  const slash = (path: string): string => path.replaceAll("\\", "/");
  const files = new Map<string, string>();
  const dirs = new Map<string, number>();
  const parents = (path: string): string[] => {
    const parts = path.split("/");
    return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
  };
  const fs = {
    readFile: async (uri: { fsPath: string }) => {
      const content = files.get(slash(uri.fsPath));
      if (content === undefined) throw new Error("FileNotFound");
      return new TextEncoder().encode(content);
    },
    writeFile: async (uri: { fsPath: string }, content: Uint8Array) => {
      const path = slash(uri.fsPath);
      for (const dir of parents(path)) if (!dirs.has(dir)) dirs.set(dir, 0);
      files.set(path, new TextDecoder().decode(content));
    },
    createDirectory: async (uri: { fsPath: string }) => {
      dirs.set(slash(uri.fsPath), 0);
    },
    stat: async (uri: { fsPath: string }) => {
      const path = slash(uri.fsPath);
      if (files.has(path)) return { mtime: 0, type: 1 };
      const mtime = dirs.get(path);
      if (mtime === undefined) throw new Error("FileNotFound");
      return { mtime, type: 2 };
    },
    readDirectory: async (uri: { fsPath: string }) => {
      const prefix = `${slash(uri.fsPath)}/`;
      return [...dirs.keys(), ...files.keys()]
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
        .map((path) => [path.slice(prefix.length), 2] as [string, number]);
    },
    delete: async (uri: { fsPath: string }) => {
      const path = slash(uri.fsPath);
      for (const key of [...dirs.keys()]) if (key === path || key.startsWith(`${path}/`)) dirs.delete(key);
      for (const key of [...files.keys()]) if (key.startsWith(`${path}/`)) files.delete(key);
    }
  };
  return { files, dirs, fs, slash };
});

vi.mock("vscode", () => ({
  FileType: { File: 1, Directory: 2 },
  Uri: {
    file: (fsPath: string) => ({ fsPath, scheme: "file" }),
    joinPath: (base: { fsPath: string }, ...segments: string[]) => ({ fsPath: [base.fsPath, ...segments].join("/"), scheme: "file" })
  },
  workspace: { fs: mocks.fs, workspaceFolders: [{ uri: { fsPath: "/w" } }] }
}));

const storage = { fsPath: "/s" };
const snapshot = (...parts: string[]) => ["/s", "turn-changes", ...parts].join("/");
const workspaceFile = (...parts: string[]) => ["/w", ...parts].join("/");

beforeEach(() => {
  mocks.files.clear();
  mocks.dirs.clear();
  mocks.files.set(workspaceFile("src", "a.ts"), "one");
  mocks.files.set(workspaceFile("src", "b.ts"), "two");
});

describe("TurnSnapshots", () => {
  it("copies the files a turn changed and finds them again", async () => {
    const snapshots = new TurnSnapshots(storage as never);
    await snapshots.save("s1", "t1", ["src/a.ts"]);
    expect(mocks.files.get(snapshot("s1", "t1", "src", "a.ts"))).toBe("one");
    expect(mocks.slash((await snapshots.find("s1", "t1", "src/a.ts"))!.fsPath)).toBe(snapshot("s1", "t1", "src", "a.ts"));
    expect(await snapshots.find("s1", "t1", "src/b.ts")).toBeUndefined();
    expect(await snapshots.find("s1", "t2", "src/a.ts")).toBeUndefined();
  });

  it("skips a path it cannot read instead of failing the turn", async () => {
    const snapshots = new TurnSnapshots(storage as never);
    await snapshots.save("s1", "t1", ["src/missing.ts", "src/a.ts"]);
    expect(await snapshots.find("s1", "t1", "src/missing.ts")).toBeUndefined();
    expect(await snapshots.find("s1", "t1", "src/a.ts")).toBeDefined();
  });

  it("diffs against the project file until that file differs from the turn", async () => {
    const snapshots = new TurnSnapshots(storage as never);
    await snapshots.save("s1", "t1", ["src/a.ts"]);
    expect(mocks.slash((await snapshots.end("s1", "t1", "src/a.ts"))!.fsPath)).toBe(workspaceFile("src", "a.ts"));
    mocks.files.set(workspaceFile("src", "a.ts"), "one, later");
    expect(mocks.slash((await snapshots.end("s1", "t1", "src/a.ts"))!.fsPath)).toBe(snapshot("s1", "t1", "src", "a.ts"));
    mocks.files.delete(workspaceFile("src", "a.ts"));
    expect(mocks.slash((await snapshots.end("s1", "t1", "src/a.ts"))!.fsPath)).toBe(snapshot("s1", "t1", "src", "a.ts"));
  });

  it("uses the captured worktree and its stored snapshot after removal", { tags: "worktree-integration" }, async () => {
    const repo = await createWorktreeRepository();
    const root = join(repo.directory, "task");
    try {
      await repo.git("worktree", "add", "-b", "task", root);
      const identity = await identifyGitWorktree(repo.root, root);
      mocks.files.set(workspaceFile("tracked.txt"), "window");
      const snapshots = new TurnSnapshots(storage as never);
      const baseline = await dirtyBaseline({ identity });
      await writeFile(join(identity.root, "tracked.txt"), "task");
      await snapshots.save("s1", "t1", ["tracked.txt"], { identity }, baseline);
      expect(mocks.files.get(snapshot("s1", "t1", "tracked.txt"))).toBe("task");
      expect(mocks.slash((await snapshots.end("s1", "t1", "tracked.txt", { identity }))!.fsPath)).toBe(mocks.slash(join(identity.root, "tracked.txt")));
      await repo.git("worktree", "remove", "--force", "--", root);
      expect(mocks.slash((await snapshots.end("s1", "t1", "tracked.txt", null))!.fsPath)).toBe(snapshot("s1", "t1", "tracked.txt"));
      const start = await snapshots.find("s1", "t1", "tracked.txt", "start");
      expect(mocks.files.get(mocks.slash(start!.fsPath))).toBe("base\n");
    } finally {
      await repo.cleanup();
    }
  });

  it("uses the worktree contents at the start of each turn for already dirty files", { tags: "worktree-integration" }, async () => {
    const repo = await createWorktreeRepository();
    const root = join(repo.directory, "task");
    try {
      await repo.git("worktree", "add", "-b", "task", root);
      const identity = await identifyGitWorktree(repo.root, root);
      const worktree = { identity };
      const snapshots = new TurnSnapshots(storage as never);
      const write = (path: string, content: string) => writeFile(join(identity.root, path), content);
      const paths = ["tracked.txt", "new.txt", "rename me.txt"];
      const first = await dirtyBaseline(worktree);
      await write("tracked.txt", "first turn\n");
      await write("new.txt", "untracked from first turn\n");
      await unlink(join(identity.root, "rename me.txt"));
      await snapshots.save("s1", "t1", paths, worktree, first);

      await write("tracked.txt", "edited between turns\n");
      const second = await dirtyBaseline(worktree);
      await write("tracked.txt", "second turn\n");
      await write("new.txt", "updated untracked file\n");
      await write("rename me.txt", "recreated in second turn\n");
      await snapshots.save("s1", "t2", paths, worktree, second);

      const start = async (turnId: string, path: string) => {
        const uri = await snapshots.find("s1", turnId, path, "start");
        return uri && mocks.files.get(mocks.slash(uri.fsPath));
      };
      expect(await start("t1", "tracked.txt")).toBe("base\n");
      expect(await start("t2", "tracked.txt")).toBe("edited between turns\n");
      expect(await start("t2", "new.txt")).toBe("untracked from first turn\n");
      expect(await start("t2", "rename me.txt")).toBe("");
    } finally {
      await repo.cleanup();
    }
  });

  it("captures a dangling link as link text and shows its deletion in the next turn", { tags: "worktree-integration" }, async () => {
    const repo = await createWorktreeRepository();
    try {
      const path = "link.txt";
      const file = join(repo.root, path);
      const target = join(repo.root, "missing");
      const worktree = { identity: await identifyGitWorktree(repo.root) };
      const snapshots = new TurnSnapshots(storage as never);
      const start = await dirtyBaseline(worktree);
      // Windows junctions exercise lstat/readlink without requiring file symlink privileges.
      await symlink(target, file, process.platform === "win32" ? "junction" : "dir");
      const linkText = await readlink(file);
      await snapshots.save("s1", "t1", [path], worktree, start);
      expect(mocks.slash((await snapshots.end("s1", "t1", path, worktree))!.fsPath)).toBe(snapshot("s1", "t1", path));
      expect(mocks.files.get(snapshot("s1", "t1", path))).toBe(linkText);

      const oid = (await repo.git("rev-parse", "HEAD:tracked.txt")).trim();
      await repo.git("update-index", "--add", "--cacheinfo", `120000,${oid},${path}`);
      const beforeDeletion = await dirtyBaseline(worktree);
      await unlink(file);
      expect(await changedWorkspaceFiles(0, [], beforeDeletion, worktree)).toEqual([path]);
      await snapshots.save("s1", "t2", [path], worktree, beforeDeletion);

      const before = await snapshots.find("s1", "t2", path, "start");
      const after = await snapshots.end("s1", "t2", path, worktree);
      expect(before && mocks.files.get(mocks.slash(before.fsPath))).toBe(linkText);
      expect(after && mocks.files.get(mocks.slash(after.fsPath))).toBe("");
    } finally {
      await repo.cleanup();
    }
  });

  it("keeps the newest 100 turns per conversation", async () => {
    const snapshots = new TurnSnapshots(storage as never);
    for (let index = 0; index < 101; index++) mocks.dirs.set(snapshot("s1", `t${index}`), index);
    await snapshots.save("s1", "t-new", ["src/a.ts"]);
    expect(mocks.dirs.has(snapshot("s1", "t0"))).toBe(false);
    expect(mocks.dirs.has(snapshot("s1", "t1"))).toBe(true);
    expect(mocks.dirs.has(snapshot("s1", "t100"))).toBe(true);
  });
});
