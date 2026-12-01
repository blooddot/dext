import { mkdir, writeFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { identifyGitWorktree } from "../src/platform/node/worktreeGit.js";
import { openDextFileReference } from "../src/platform/vscode/contextHost.js";
import { DextStorage, referencedAttachmentNames } from "../src/platform/vscode/dextStorage.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";

const storageState = vi.hoisted(() => ({
  attachments: new Map<string, number>(), deleted: [] as string[], workspaceRoot: "",
  executeCommand: vi.fn<(command: string, uri: { fsPath: string }) => void>()
}));

vi.mock("vscode", () => ({
  FileType: { File: 1, Directory: 2 },
  commands: { executeCommand: storageState.executeCommand },
  FileSystemError: class extends Error { code = ""; },
  Uri: {
    file: (fsPath: string) => ({ scheme: "file", fsPath }),
    parse: (value: string) => ({ scheme: value.split(":")[0] }),
    joinPath: (base: { fsPath: string }, ...parts: string[]) => {
      const fsPath = [base.fsPath, ...parts].join("/");
      return { scheme: "file", fsPath, path: fsPath, toString: () => `file://${fsPath}` };
    }
  },
  workspace: {
    get workspaceFolders() {
      return storageState.workspaceRoot ? [{ uri: { fsPath: storageState.workspaceRoot } }] : undefined;
    },
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
    fs: {
      readDirectory: async () => [...storageState.attachments.keys()].map((fsPath) => [fsPath.split("/").at(-1), 1]),
      stat: async (uri: { fsPath: string }) => ({ type: 1, mtime: storageState.attachments.get(uri.fsPath) ?? 0, ctime: 0, size: 0 }),
      delete: async (uri: { fsPath: string }) => {
        storageState.attachments.delete(uri.fsPath);
        storageState.deleted.push(uri.fsPath);
      }
    }
  }
}));

const storage = new DextStorage({ fsPath: "/store" } as never);

beforeEach(() => {
  storageState.workspaceRoot = "";
  storageState.executeCommand.mockClear();
  storageState.attachments.clear();
  storageState.deleted.length = 0;
});
const transcript = `conversation-${"a".repeat(24)}.md`;

describe("Dext storage attachments", () => {
  it("opens legacy workspace and global attachment references from their saved locations in a bound conversation", {
    tags: "worktree-integration", timeout: 35000
  }, async () => {
    const repo = await createWorktreeRepository();
    try {
      storageState.workspaceRoot = repo.root;
      const task = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", task);
      const worktree = { identity: await identifyGitWorktree(repo.root, task), locked: true };
      const image = `${"a".repeat(24)}.png`;
      const scopedStorage = new DextStorage({ fsPath: join(repo.directory, "global") } as never);
      const windowPath = join(scopedStorage.directory("attachments", "workspace").fsPath, image);
      const taskDir = join(task, ".dext", "attachments");
      const globalPath = join(scopedStorage.directory("attachments", "global").fsPath, image);
      for (const directory of [scopedStorage.directory("attachments", "workspace").fsPath, taskDir, scopedStorage.directory("attachments", "global").fsPath]) {
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, image), directory);
      }
      for (const [location, path] of [["workspace", windowPath], ["global", globalPath]] as const) {
        const reference = scopedStorage.reference("attachments", image, location);
        await openDextFileReference(`@${reference}`, scopedStorage, worktree);
        const [command, uri] = storageState.executeCommand.mock.lastCall ?? [];
        expect(command).toBe("vscode.open");
        expect(normalize(uri!.fsPath)).toBe(path);
      }
    } finally {
      await repo.cleanup();
    }
  });

  it("hands an agent the path of a History transcript saved as an attachment", () => {
    expect(storage.attachmentPrompt(`Explain @.dext-global/attachments/${transcript}`))
      .toContain(`- /store/attachments/${transcript}`);
  });

  it("leaves a file name Dext never writes as ordinary text", () => {
    expect(storage.attachmentPrompt("@.dext-global/attachments/notes.md")).not.toContain("Dext attachment files");
  });

  it("hands an agent the path of a pasted video attachment", () => {
    const clip = `${"b".repeat(24)}.mp4`;
    expect(storage.attachmentPrompt(`What goes wrong in @.dext-global/attachments/${clip}?`))
      .toContain(`- /store/attachments/${clip}`);
  });

  it("tells an agent which tool decodes a video, and only for a video", () => {
    const clip = `${"c".repeat(24)}.mp4`;
    const still = `${"d".repeat(24)}.png`;
    expect(storage.attachmentPrompt(`@.dext-global/attachments/${clip}`)).toContain("dext_video_frames");
    expect(storage.attachmentPrompt(`@.dext-global/attachments/${still}`)).not.toContain("dext_video_frames");
  });
});

describe("Dext attachment pruning", () => {
  it("keeps an old attachment that saved history still references", async () => {
    const oldest = `${"1".repeat(24)}.png`;
    const middle = `${"2".repeat(24)}.png`;
    const newest = `${"3".repeat(24)}.png`;
    storageState.attachments.set(`/store/attachments/${oldest}`, 1);
    storageState.attachments.set(`/store/attachments/${middle}`, 2);
    storageState.attachments.set(`/store/attachments/${newest}`, 3);

    await storage.pruneAttachments(2, undefined, () => referencedAttachmentNames(`![shot](@.dext-global/attachments/${oldest})`));

    expect(storageState.deleted).toEqual([`/store/attachments/${middle}`]);
    expect([...storageState.attachments.keys()]).toEqual([`/store/attachments/${oldest}`, `/store/attachments/${newest}`]);
  });

  it("deletes the oldest attachment when nothing references it", async () => {
    const oldest = `terminal-${"4".repeat(24)}.log`;
    const newest = `terminal-${"5".repeat(24)}.log`;
    storageState.attachments.set(`/store/attachments/${oldest}`, 1);
    storageState.attachments.set(`/store/attachments/${newest}`, 2);

    await storage.pruneAttachments(1);

    expect(storageState.deleted).toEqual([`/store/attachments/${oldest}`]);
  });
});
