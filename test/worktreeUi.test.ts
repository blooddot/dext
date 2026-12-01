import { join } from "node:path";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { composerWorktreeOptions } from "../src/features/conversations/browser/composerWorktree.js";
import { WorktreeManagement } from "../src/features/conversations/host/worktreeManagement.js";
import { EditorTabManager } from "../src/platform/editor-tabs/editorTabManager.js";
import { editorTabKey } from "../src/platform/editor-tabs/editorTabTypes.js";
import { identifyGitWorktree, revalidateGitWorktree } from "../src/platform/node/worktreeGit.js";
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
      ["Select Existing Worktree", true], ["Create Worktree", false], ["Review and Merge", false], ["Manage Worktrees", false]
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
    expect(sidebar).toContain("this.worktreeDrafts.set(sessionId, draft)");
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
});

describe("Manage Worktrees host", () => {
  it("omits an unselected task conversation and sends only checked rename resolution paths", () => {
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
    const script = /<script>([\s\S]+)<\/script>/u.exec(html)![1]!;
    const postMessage = vi.fn();
    const task = { value: "" };
    const page = {
      dataset: { revision: "revision" },
      addEventListener: vi.fn<(type: string, listener: (event: { target: { closest: () => { dataset: { worktreeAction: string } } } }) => void) => void>()
    };
    runInNewContext(script, {
      acquireVsCodeApi: () => ({ getState: () => undefined, setState: vi.fn(), postMessage }),
      document: {
        getElementById: (id: string) => id === "worktree-page" ? page : id === "worktree-repair-session" ? task : { value: "refs/heads/main" },
        querySelectorAll: (selector: string) => selector === "[data-resolution-path]:checked" ? [{ dataset: { resolutionPath: "0" } }] : []
      },
      window: { addEventListener: vi.fn() }
    });
    const click = (worktreeAction: string) => page.addEventListener.mock.calls[0]![1]({
      target: { closest: () => ({ dataset: { worktreeAction } }) }
    });
    click("resolve");
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ action: "resolve", sessionId: undefined }));
    task.value = "second";
    click("resolve");
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ action: "resolve", sessionId: "second" }));
    click("continue");
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ action: "continue", files: ["0"] }));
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
      const key = editorTabKey("worktrees", { scope: anchor.commonDir });
      await writeFile(join(directory, "tracked.txt"), "worktree content\n");
      const setHtml = vi.fn();
      const postMessage = vi.fn();
      const createPanel = vi.fn(() => ({ setHtml, postMessage, reveal: vi.fn(), dispose: vi.fn() }));
      const resume = vi.fn(async () => {});
      const state = new Map<string, unknown>();
      let taskOpen = true;
      const manager = new WorktreeManagement(new EditorTabManager({ createPanel }), {
        validate: async ({ identity }) => { await revalidateGitWorktree(identity); },
        origin: (identity) => identity.root === task.root,
        defaultTarget: () => undefined,
        authorize: async ({ root }) => { expect([anchor.root, task.root]).toContain(root); },
        authorizeRemoval: async ({ root }) => {
          if (root === task.root && taskOpen) throw new Error("Close the conversations using this worktree before removing it.");
        },
        journal: new WorktreeJournal({ get: (key) => state.get(key) as never, update: async (key, value) => { state.set(key, value); } }),
        summaries: () => [{ id: "session", createdAt: 1, updatedAt: 1, turnCount: 0, worktree: { identity: task, locked: true } }],
        title: () => "Task conversation",
        resume,
        repair: async () => { throw new Error("No Agent in this fixture."); }
      });
      await manager.open({ identity: anchor });
      const html = () => String(setHtml.mock.lastCall?.[0]);
      const revision = () => /data-revision="([^"]+)"/u.exec(html())?.[1];
      const send = (action: string, other = {}) => manager.handleMessage(key, { type: "worktreeAction", revision: revision(), action, ...other });
      expect(html()).toContain("Created by Dext");
      expect(html()).toContain("External");
      expect(html()).toContain("1 changed file");
      expect(html()).toContain("No associated conversation.");
      await send("resume", { id: "1", sessionId: "session" });
      expect(resume).toHaveBeenCalledExactlyOnceWith("session");
      await send("resume", { id: "0", sessionId: "session" });
      expect(resume).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith({ type: "worktreeError", message: "This conversation is no longer associated with the worktree." });
      await send("review", { id: "1" });
      expect(html()).toContain("<h1>Review and Merge</h1>");
      await send("resolve");
      expect(postMessage).toHaveBeenCalledWith({ type: "worktreeError", message: "Select a conversation bound to the task worktree." });
      expect(createPanel).toHaveBeenCalledTimes(1);
      expect(html()).toContain("Select Files to Commit");
      await send("selected", { files: ["0"] });
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({ title: "Selected Commit Changes" }));
      native.showWarningMessage.mockResolvedValueOnce(undefined);
      await send("commit", { message: "task update", files: ["0"] });
      expect(native.showWarningMessage).toHaveBeenCalledWith("Commit selected files?", expect.objectContaining({ modal: true }), "Commit Selected Files");
      expect(await repo.git("rev-parse", "refs/heads/task")).toBe(`${repo.head}\n`);
      await send("changes", { id: "1" });
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({ title: "Worktree Changes" }));
      native.showWarningMessage.mockResolvedValueOnce("Commit Selected Files");
      await send("commit", { message: "task update", files: ["0"] });
      expect(html()).toContain("Committed ");
      await send("preview", { target: "refs/heads/main" });
      expect(html()).toContain("Fast-forward");
      expect(html()).toContain("task update");
      await send("mergeDiff", { target: "refs/heads/main" });
      expect(native.executeCommand).toHaveBeenCalledWith("_workbench.openMultiDiffEditor", expect.objectContaining({ title: "Merge Changes" }));
      const dirty = join(repo.root, "unsaved-on-disk.txt");
      native.showWarningMessage.mockImplementationOnce(async () => {
        await writeFile(dirty, "external edit\n");
        return "Merge into Target";
      });
      await send("merge", { target: "refs/heads/main" });
      expect(html()).toMatch(/target worktree .* has local changes/u);
      expect((await repo.git("rev-parse", "HEAD")).trim()).toBe(repo.head);
      await unlink(dirty);
      await send("preview", { target: "refs/heads/main" });
      native.showWarningMessage.mockResolvedValueOnce("Merge into Target");
      await send("merge", { target: "refs/heads/main" });
      expect(html()).toContain("Merged into ");
      expect(await readFile(join(repo.root, "tracked.txt"), "utf8")).toBe("worktree content\n");
      await send("list");
      expect(html()).toContain("No uncommitted changes.");
      expect(html()).toContain("Close the conversations using this worktree before removing it.");
      taskOpen = false;
      await send("refresh");
      native.showWarningMessage.mockResolvedValueOnce("Remove Worktree");
      await send("remove", { id: "1" });
      expect(html()).toContain("Removed worktree");
      await expect(revalidateGitWorktree(task)).rejects.toThrow();
      expect((await repo.git("rev-parse", "refs/heads/task")).trim()).toBe((await repo.git("rev-parse", "HEAD")).trim());
      native.showWarningMessage.mockResolvedValueOnce("Delete Branch");
      await send("delete", { id: "0" });
      expect(html()).toContain("Deleted branch refs/heads/task");
      expect(await repo.git("branch", "--list", "task")).toBe("");
    } finally {
      await repo.cleanup();
    }
  });
});
