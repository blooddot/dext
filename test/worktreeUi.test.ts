import { join } from "node:path";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { composerWorktreeOptions } from "../src/features/conversations/browser/composerWorktree.js";
import { WorktreeManagement } from "../src/features/conversations/host/worktreeManagement.js";
import { EditorTabManager } from "../src/platform/editor-tabs/editorTabManager.js";
import { editorTabKey } from "../src/platform/editor-tabs/editorTabTypes.js";
import { createGitWorktree, identifyGitWorktree, revalidateGitWorktree } from "../src/platform/node/worktreeGit.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";
import { DextSidebarProvider } from "../src/app/sidebarProvider.js";
import { WorktreeJournal } from "../src/features/conversations/host/worktreeJournal.js";
import { renderWorktreeManagement } from "../src/features/conversations/presentation/worktreeManagement.js";

const native = vi.hoisted(() => ({ executeCommand: vi.fn(), showInputBox: vi.fn(), showQuickPick: vi.fn(), showInformationMessage: vi.fn(), showWarningMessage: vi.fn() }));
vi.mock("vscode", () => ({
  Uri: { file: (fsPath: string) => ({ fsPath }), from: (parts: object) => parts },
  workspace: { getConfiguration: () => ({ get: () => true }) },
  commands: { executeCommand: native.executeCommand },
  window: { showInputBox: native.showInputBox, showQuickPick: native.showQuickPick, showInformationMessage: native.showInformationMessage, showWarningMessage: native.showWarningMessage }
}));

describe("Composer worktree menu", () => {
  it("keeps creation and review available when the current binding is locked", () => {
    const model = composerWorktreeOptions({ path: "C:/task", branch: "task", locked: true }, false);
    expect(model.label).toBe("task");
    expect(model.reason).toBe("Worktree locked for this conversation.");
    expect(model.items.map(({ label, reason }) => [label, Boolean(reason)])).toEqual([
      ["Select Existing Worktree", true], ["Create Worktree", false], ["Manage Worktrees", false]
    ]);
  });

  it("exposes the unavailable reason in a local workspace without Git", () => {
    const reason = "No Git worktrees are available in the current trusted local workspace.";
    const model = composerWorktreeOptions({ locked: false, unavailable: reason }, false);
    expect(model.label).toBe("Current Workspace");
    expect(model.items.every((item) => item.reason === reason)).toBe(true);
  });

  it("connects scoped actions and the shared keyboard menu to the Composer trigger", async () => {
    const sidebar = await readFile("src/app/sidebarProvider.ts", "utf8");
    const browser = await readFile("src/webview/main.ts", "utf8");
    expect(sidebar).toMatch(/composerMenu\("skills"[\s\S]*?composerMenu\("worktree"/u);
    expect(sidebar).toMatch(/case "conversationWorktree":\s+await this\.worktreeAction\(request\.sessionId, request\.action\)/u);
    expect(sidebar).toContain("this.worktreeDrafts.set(key, draft)");
    expect(browser).toContain("{ control: elements.worktreeControl, menu: elements.worktreeMenu }");
    expect(browser).toContain("bindMenuKeys(item.menu");
  });

  it("keeps the creation draft and reports the actual Git error when creation fails", async () => {
    const session = { id: "session" };
    const post = vi.fn(async () => {});
    const create = vi.fn(async () => { throw new Error("Worktree destination is occupied."); });
    const directory = process.cwd();
    const sidebar = Object.create(DextSidebarProvider.prototype) as { receive(raw: unknown): Promise<void> };
    Object.assign(sidebar, {
      conversation: { controller: { active: () => session } }, worktreeDrafts: new Map(),
      conversationWorktree: async () => ({ identity: { root: directory } }), createConversationWorktree: create,
      postComposerWorktree: vi.fn(async () => {}), post
    });
    native.showInputBox.mockResolvedValueOnce("task").mockResolvedValueOnce(directory).mockResolvedValueOnce(undefined);
    native.showQuickPick.mockResolvedValueOnce({ startKind: "head" });
    native.showInformationMessage.mockResolvedValueOnce("Create Worktree");
    const request = { type: "conversationWorktree", sessionId: "session", action: "create" };
    await sidebar.receive(request);
    expect(native.showInformationMessage).toHaveBeenCalledWith("Create Worktree?", { modal: true, detail: `task\n${directory}` }, "Create Worktree");
    expect(create).toHaveBeenCalledExactlyOnceWith("session", { branch: "task", directory, start: { kind: "head" } });
    expect(post).toHaveBeenCalledWith({ type: "error", sessionId: "session", message: "Worktree destination is occupied." });
    await sidebar.receive(request);
    expect(native.showInputBox).toHaveBeenLastCalledWith(expect.objectContaining({ value: "task" }));
  });

  it("opens Manage Worktrees with the active conversation from the Composer menu", async () => {
    const sidebar = Object.create(DextSidebarProvider.prototype) as { receive(raw: unknown): Promise<void> };
    Object.assign(sidebar, {
      conversation: { controller: { active: () => ({ id: "task-session" }) } },
      postComposerWorktree: vi.fn(async () => {})
    });

    await sidebar.receive({ type: "conversationWorktree", sessionId: "task-session", action: "manage" });

    expect(native.executeCommand).toHaveBeenLastCalledWith("dext.manageWorktrees", "task-session");
  });
});

describe("Manage Worktrees host", () => {
  it("opens the Merge view and renders the selectable paths from the actual conflict", () => {
    const html = renderWorktreeManagement({
      revision: "revision", repository: "repo", rows: [],
      review: {
        source: { branch: "task", path: "task" }, files: [], branches: [],
        activeRepair: true, conversations: [{ id: "first", title: "First" }, { id: "second", title: "Second" }],
        conflict: { path: "task", ours: "task", theirs: "main", staged: 2, files: [], newResolutionPaths: ["resolution.txt", "other.txt"] }
      }
    });
    expect(html).toContain('data-resolution-path="0"');
    expect(html).toContain("resolution.txt");
    expect(html).toContain('data-view="merge"');
    expect(html).toContain("Resolve with AI");
  });

  it("refreshes live repository state and resolves actions inside the rendered repository", {
    tags: "worktree-integration", timeout: 180000
  }, async () => {
    const repo = await createWorktreeRepository();
    try {
      const directory = join(repo.directory, "task");
      await repo.git("worktree", "add", "-b", "task", directory);
      const anchor = await identifyGitWorktree(repo.root);
      const task = await identifyGitWorktree(repo.root, directory);
      const key = editorTabKey("worktrees", { scope: anchor.root });
      await writeFile(join(directory, "tracked.txt"), "worktree content\n");
      const setHtml = vi.fn();
      const postMessage = vi.fn();
      const createPanel = vi.fn(() => ({ setHtml, postMessage, reveal: vi.fn(), dispose: vi.fn() }));
      const resume = vi.fn(async () => {});
      const origin = vi.fn((identity: typeof task) => identity.root === task.root);
      const state = new Map<string, unknown>();
      let taskOpen = true;
      const editors = new EditorTabManager({ createPanel });
      const manager = new WorktreeManagement(editors, {
        validate: async ({ identity }) => { await revalidateGitWorktree(identity); },
        origin,
        defaultTarget: () => undefined,
        authorize: async ({ root }) => { expect([anchor.root, task.root]).toContain(root); },
        authorizeRemoval: async ({ root }) => {
          if (root === task.root && taskOpen) throw new Error("Close the conversations using this worktree before removing it.");
        },
        create: (identity) => createGitWorktree(identity, {
          branch: "created", directory: join(repo.directory, "created"), start: { kind: "head" }
        }, () => {}),
        journal: new WorktreeJournal({ get: (key) => state.get(key) as never, update: async (key, value) => { state.set(key, value); } }),
        summaries: () => [{ id: "session", createdAt: 1, updatedAt: 1, turnCount: 0, worktree: { identity: task, locked: true } }],
        title: () => "Task conversation",
        resume,
        repair: async () => { throw new Error("No Agent in this fixture."); }
      });
      const html = () => String(setHtml.mock.lastCall?.[0]);
      const revision = () => /data-revision="([^"]+)"/u.exec(html())?.[1];
      const send = (action: string, other = {}) => manager.handleMessage(key, { type: "worktreeAction", revision: revision(), action, ...other });
      let failResolution!: (error: Error) => void;
      const firstResolution = new Promise<{ anchor: { identity: typeof anchor } }>((_resolve, reject) => { failResolution = reject; });
      const resolve = vi.fn(async () => ({ anchor: { identity: anchor } })).mockImplementationOnce(() => firstResolution);

      const opening = manager.open(anchor.root, resolve);
      expect(editors.has(key)).toBe(true);
      expect(html()).toContain("Loading worktrees…");
      await manager.open(anchor.root, resolve);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(createPanel).toHaveBeenCalledTimes(1);

      failResolution(new Error("Git repository could not be resolved."));
      await opening;
      expect(html()).toContain("Git repository could not be resolved.");
      expect(html()).toContain(">Retry</button>");
      const retry = send("refresh");
      expect(html()).toContain("Loading worktrees…");
      await retry;

      const provisional = setHtml.mock.calls.map(([markup]) => String(markup))
        .find((markup) => markup.includes("Loading worktree status…"));
      expect(provisional).toContain('data-worktree-row="1"');
      expect(provisional).toContain('>task</strong>');
      expect(provisional).not.toContain(">Remove Worktree</button>");
      expect(html()).not.toContain("Loading worktrees…");
      expect(html()).toContain("Created by Dext");
      expect(html()).toContain("External");
      expect(html()).toContain("1 changed file");
      expect(html()).toContain("No associated conversation.");
      await send("resume", { id: "1", sessionId: "session" });
      expect(resume).toHaveBeenCalledExactlyOnceWith("session");
      await send("resume", { id: "0", sessionId: "session" });
      expect(resume).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith({ type: "worktreeError", revision: revision(), message: "This conversation is no longer associated with the worktree." });
      await manager.open(anchor.root, async () => ({ anchor: { identity: anchor }, sourceRoot: task.root }), "session");
      expect(html()).toContain("<h1>Manage Worktrees</h1>");
      expect(html()).toContain('id="worktree-review"');
      expect(html()).toContain('data-worktree-row="1" data-selected="true"');
      expect(html()).toMatch(/id="worktree-page"[^>]*data-view="changes"/u);
      await send("resolve");
      expect(postMessage).toHaveBeenCalledWith({ type: "worktreeError", revision: revision(), message: "Select a conversation bound to the task worktree." });
      expect(createPanel).toHaveBeenCalledTimes(1);
      expect(html()).toContain("Unstaged (1)");
      await send("fileDiff", { id: "0", requestId: 1, group: "working" });
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "worktreeFileDiff", id: "0", requestId: 1, group: "working", after: expect.stringContaining("worktree content")
      }));
      await send("openFileDiff", { id: "0", group: "working" });
      expect(createPanel).toHaveBeenCalledTimes(1);
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({
        title: "Worktree Changes · task · Unstaged",
        reveal: { modifiedUri: expect.objectContaining({ path: "/Unstaged/tracked.txt" }) }
      }));
      await send("commit", { message: "task update" });
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "worktreeError", message: "Stage files before committing." }));
      await send("stageFiles", { files: ["0"], group: "working" });
      expect(html()).toContain("Staged (1)");

      const tracked = join(directory, "tracked.txt");
      const untracked = join(directory, "new.txt");
      await writeFile(tracked, "working version\n");
      await writeFile(untracked, "new file\n");
      await send("refresh");
      await send("openFileDiff", { id: "0", group: "staged" });
      type DiffUri = Parameters<WorktreeManagement["provideTextDocumentContent"]>[0];
      const [, nativeDiff] = native.executeCommand.mock.calls.filter(([command]) => command === "_workbench.openMultiDiffEditor").at(-1) as
        [string, { resources: { originalUri: DiffUri; modifiedUri: DiffUri }[]; reveal: { modifiedUri: DiffUri } }];
      expect(nativeDiff.reveal.modifiedUri.path).toBe("/Staged/tracked.txt");
      expect(nativeDiff.resources.map(({ originalUri, modifiedUri }) => [
        modifiedUri.path, manager.provideTextDocumentContent(originalUri), manager.provideTextDocumentContent(modifiedUri)
      ])).toEqual([
        ["/Unstaged/tracked.txt", "worktree content\n", "working version\n"],
        ["/Staged/tracked.txt", "base\n", "worktree content\n"],
        ["/Untracked/new.txt", "", "new file\n"]
      ]);
      await writeFile(tracked, "worktree content\n");
      await unlink(untracked);
      await send("refresh");
      native.showWarningMessage.mockResolvedValueOnce(undefined);
      await send("commit", { message: "task update" });
      expect(native.showWarningMessage).toHaveBeenCalledWith("Commit staged files?", expect.objectContaining({ modal: true }), "Commit");
      expect(await repo.git("rev-parse", "refs/heads/task")).toBe(`${repo.head}\n`);
      await send("unstageFiles", { group: "staged" });
      expect(html()).toContain("Unstaged (1)");
      await send("changes", { id: "1" });
      expect(html()).toContain("Unstaged (1)");
      origin.mockClear();
      await send("stageFiles", { group: "working" });
      expect(origin).not.toHaveBeenCalled();
      expect(html()).toContain("Staged (1)");
      await send("fileDiff", { id: "0", requestId: 1, group: "staged" });
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "worktreeFileDiff", id: "0", requestId: 1, group: "staged", after: expect.stringContaining("worktree content")
      }));
      native.showWarningMessage.mockResolvedValueOnce("Commit");
      await send("commit", { message: "task update" });
      expect(html()).toContain("Committed ");
      await repo.git("branch", "comparison", repo.head);
      await send("compare", { target: "refs/heads/comparison", view: "commits" });
      expect(html()).toContain("Source-only Commits (1)");
      expect(html()).toMatch(/id="worktree-page"[^>]*data-view="commits"/u);
      expect(html()).not.toContain('class="worktree-merge-result"');
      await send("preview", { target: "refs/heads/main" });
      expect(html()).toContain("Fast-forward");
      expect(html()).toContain("Preview updated.");
      expect(html()).toContain("task update");
      expect(html()).toContain("1 ahead · ↓ 0 behind");
      expect(html()).toContain("Pending delivery to main");
      const taskCommit = (await repo.git("rev-parse", "refs/heads/task")).trim();
      taskOpen = false;
      await send("refresh");
      const removeButton = /<button[^>]*data-worktree-action="remove" data-worktree-id="1"[^>]*>/u.exec(html())?.[0];
      expect(removeButton).toBeDefined();
      expect(removeButton).not.toContain("disabled");
      native.showWarningMessage.mockResolvedValueOnce(undefined);
      await send("remove", { id: "1" });
      expect(native.showWarningMessage).toHaveBeenLastCalledWith("Remove Worktree?", {
        modal: true,
        detail: `The working directory "${task.root}" will be permanently removed.\n\nThe local branch "task" and its commits will be kept.\n\nThere are commits pending delivery to "main".`
      }, "Remove Worktree");
      await expect(revalidateGitWorktree(task)).resolves.toEqual(task);
      expect((await repo.git("rev-parse", "refs/heads/task")).trim()).toBe(taskCommit);
      taskOpen = true;
      await send("commitDiff", { id: taskCommit });
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({ title: expect.stringContaining("task update") }));
      await send("mergeDiff", { target: "refs/heads/main", id: "0" });
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({ title: "Merge Changes" }));
      const dirty = join(repo.root, "unsaved-on-disk.txt");
      native.showWarningMessage.mockImplementationOnce(async () => {
        await writeFile(dirty, "external edit\n");
        return "Merge into Target";
      });
      await send("merge", { target: "refs/heads/main" });
      expect(html()).toMatch(/target worktree .* has local changes/u);
      await send("targetChanges", { target: "refs/heads/main" });
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({
        title: "Target Worktree Changes", resources: expect.arrayContaining([expect.objectContaining({
          modifiedUri: expect.objectContaining({ path: "/after/unsaved-on-disk.txt" })
        })])
      }));
      expect((await repo.git("rev-parse", "HEAD")).trim()).toBe(repo.head);
      await unlink(dirty);
      await send("preview", { target: "refs/heads/main" });
      native.showWarningMessage.mockResolvedValueOnce("Merge into Target");
      await send("merge", { target: "refs/heads/main" });
      expect(html()).toContain("Merged into ");
      expect(await readFile(join(repo.root, "tracked.txt"), "utf8")).toBe("worktree content\n");
      await repo.git("commit", "--allow-empty", "-m", "target only");
      await send("refresh");
      expect(html()).toContain("Target-only Commits (1)");
      expect(html()).toContain("target only");
      await send("list");
      expect(html()).toContain("Close the conversations using this worktree before removing it.");
      await send("changes", { id: "1" });
      expect(html()).toContain("No uncommitted files.");
      taskOpen = false;
      await send("refresh");
      native.showWarningMessage.mockResolvedValueOnce("Remove Worktree");
      await send("remove", { id: "1" });
      expect(html()).toContain("Removed worktree");
      await expect(revalidateGitWorktree(task)).rejects.toThrow();
      expect((await repo.git("rev-parse", "refs/heads/task")).trim()).toBe(taskCommit);
      native.showWarningMessage.mockResolvedValueOnce("Delete Branch");
      await send("delete", { id: "0" });
      expect(html()).toContain("Deleted branch refs/heads/task");
      expect(await repo.git("branch", "--list", "task")).toBe("");
      await send("create");
      expect(html()).toContain("Created worktree");
      expect((await identifyGitWorktree(repo.root, join(repo.directory, "created"))).root)
        .toBe(join(repo.directory, "created"));

      editors.close(key);
      const pending = manager.open(anchor.root, resolve);
      expect(html()).toContain("Loading worktrees…");
      editors.close(key);
      await pending;
      expect(editors.has(key)).toBe(false);
    } finally {
      await repo.cleanup();
    }
  });
});
