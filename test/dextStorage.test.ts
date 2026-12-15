import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { identifyGitWorktree } from "../src/platform/node/worktreeGit.js";
import { openDextFileReference } from "../src/platform/vscode/contextHost.js";
import { DextStorage, referencedAttachmentNames } from "../src/platform/vscode/dextStorage.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";

const storageState = vi.hoisted(() => ({
  attachments: new Map<string, number>(), deleted: [] as string[], workspaceRoot: "",
  executeCommand: vi.fn<(command: string, uri: { fsPath: string }) => void>(),
  openTextDocument: vi.fn(), showTextDocument: vi.fn()
}));

vi.mock("vscode", () => ({
  FileType: { File: 1, Directory: 2 },
  commands: { executeCommand: storageState.executeCommand },
  FileSystemError: class extends Error { code = ""; },
  Uri: {
    file: (fsPath: string) => ({ scheme: "file", fsPath }),
    parse: (value: string) => ({ scheme: value.split(":")[0] }),
    joinPath: (base: { fsPath: string; scheme?: string }, ...parts: string[]) => {
      const fsPath = [base.fsPath, ...parts].join("/");
      const scheme = base.scheme ?? "file";
      return { scheme, fsPath, path: fsPath, toString: () => `${scheme}://${fsPath}` };
    }
  },
  window: { tabGroups: { all: [] }, showTextDocument: storageState.showTextDocument },
  ViewColumn: { Active: 1 },
  workspace: {
    get workspaceFolders() {
      return storageState.workspaceRoot ? [{ uri: { fsPath: storageState.workspaceRoot } }] : undefined;
    },
    openTextDocument: storageState.openTextDocument,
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
  storageState.openTextDocument.mockReset();
  storageState.showTextDocument.mockReset();
  storageState.attachments.clear();
  storageState.deleted.length = 0;
});
const transcript = `conversation-${"a".repeat(24)}.md`;

describe("Dext storage Plan links", () => {
  it.each([
    { linkedOutside: false, outcome: "opens the plan in the text editor" },
    { linkedOutside: true, outcome: "rejects a link that resolves outside Dext storage" }
  ])("$outcome for a user-data reference in a bound conversation", async ({ linkedOutside }) => {
    const root = await mkdtemp(join(tmpdir(), "dext-plan-link-"));
    try {
      const global = join(root, "global");
      const plans = join(global, "plans");
      const target = join(plans, "saved");
      const directory = linkedOutside ? join(root, "outside") : target;
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "task.plan.md"), "# Task\n");
      if (linkedOutside) {
        await mkdir(plans, { recursive: true });
        await symlink(directory, target, "junction");
      }
      const scopedStorage = new DextStorage({ scheme: "vscode-userdata", fsPath: global } as never);
      const worktreeRoot = join(root, "task");
      const gitDir = join(worktreeRoot, ".git");
      const worktree = { identity: { root: worktreeRoot, commonDir: gitDir, gitDir } };
      const reference = scopedStorage.reference("plans", "saved/task.plan.md", "global");
      const document = { getText: () => "# Task\n" };
      storageState.openTextDocument.mockResolvedValue(document);

      const opening = openDextFileReference(reference, scopedStorage, worktree);

      if (linkedOutside) {
        await expect(opening).rejects.toThrow("This file is outside the conversation worktree or Dext storage.");
        expect(storageState.openTextDocument).not.toHaveBeenCalled();
      } else {
        await opening;
        expect(storageState.openTextDocument).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          scheme: "vscode-userdata", fsPath: expect.stringMatching(/[/\\]saved[/\\]task\.plan\.md$/)
        }));
        expect(storageState.showTextDocument).toHaveBeenCalledExactlyOnceWith(document, { preview: false, viewColumn: 1 });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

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

  it("separates explicit image attachments from video paths and external references", () => {
    const images: string[] = [];
    const clip = "a".repeat(24) + ".mp4";
    const still = "d".repeat(24) + ".png";
    const input = "@.dext-global/attachments/" + still + " @.dext-global/attachments/" + clip + " @file:///outside.png";
    const prompt = storage.attachmentPrompt(input, images);
    expect(images).toEqual(["/store/attachments/" + still]);
    expect(prompt).toContain("dext_video_frames");
    expect(prompt).not.toContain("- /store/attachments/" + still);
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
