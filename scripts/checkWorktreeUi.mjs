import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { runWebviewChecks } from "./monaco-ref-lab/check.mjs";
import { readSidebarBody } from "./monaco-ref-lab/serve.mjs";

const { outputFiles } = await build({
  entryPoints: ["src/features/conversations/presentation/worktreeManagement.ts"],
  bundle: true, format: "esm", platform: "node", write: false
});
const { renderWorktreeManagement } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
const dark = `:root {
  --vscode-editor-background: #1f1f1f; --vscode-foreground: #cccccc; --vscode-descriptionForeground: #a0a0a0;
  --vscode-editorWidget-background: #252526; --vscode-menu-background: #252526; --vscode-menu-foreground: #cccccc;
  --vscode-widget-border: #3c3c3c; --vscode-panel-border: #3c3c3c; --vscode-focusBorder: #007fd4;
  --vscode-menu-selectionBackground: #04395e; --vscode-button-secondaryBackground: #333333;
  --vscode-editorError-foreground: #f48771; --vscode-editor-font-family: monospace;
}`;

await runWebviewChecks(async ({ evaluate, send, settle, key, artifacts }) => {
  const sidebar = await readSidebarBody();
  const sidebarStyle = await readFile("dist/webview/main.css", "utf8");
  await evaluate(`document.body.innerHTML=${JSON.stringify(sidebar)};
    const worker = document.createElement('meta'); worker.name = 'dext-editor-worker'; worker.content = '/assets/editor.worker.js'; document.head.append(worker);
    const style = document.createElement('style'); style.textContent = ${JSON.stringify(dark + sidebarStyle)}; document.head.append(style);
    window.sent = []; window.saved = {}; window.acquireVsCodeApi = () => ({postMessage: m => sent.push(m), getState: () => saved, setState: s => { saved = s; }});
    window.host = data => dispatchEvent(new MessageEvent('message', { data }));`);
  await evaluate(await readFile("dist/webview/main.js", "utf8"));
  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 650, deviceScaleFactor: 1, mobile: false });
  await evaluate(`window.selection = {profileId:'codex',mode:'agent',permission:'workspace-write',model:'test',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],agentProfiles:[],agentSelection:selection}});
    host({type:'conversations',activeId:'task',sessions:[{id:'task',title:'Task',updatedAt:1,turnCount:0,pinned:false,running:false}],selection});
    host({type:'composerWorktree',sessionId:'task',status:{branch:'topic',path:'C:/worktrees/topic',locked:false}});`);
  await settle();
  assert.equal(await evaluate(`document.getElementById('worktree-control').getAttribute('aria-label')`), "Worktree, topic — C:/worktrees/topic");
  assert.equal(await evaluate(`{const worktree = document.getElementById('worktree-control').getBoundingClientRect();
    worktree.width > 0 && worktree.right < document.getElementById('run').getBoundingClientRect().left;}`), true);
  await evaluate(`document.getElementById('worktree-control').focus()`);
  await key("Enter", 13);
  assert.equal(await evaluate(`document.activeElement.textContent`), "Select Existing Worktree");
  assert.equal(await evaluate(`{ const bounds = document.getElementById('worktree-menu').getBoundingClientRect(); bounds.left >= 0 && bounds.right <= innerWidth; }`), true);
  await key("ArrowDown", 40);
  assert.equal(await evaluate(`document.activeElement.textContent`), "Create Worktree");
  await key("Escape", 27);
  assert.equal(await evaluate(`document.activeElement.id`), "worktree-control");
  await key("Enter", 13);
  await key("End", 35);
  await key("Enter", 13);
  assert.deepEqual(await evaluate(`sent.findLast(m => m.type === 'conversationWorktree')`),
    { type: "conversationWorktree", sessionId: "task", action: "manage" });
  await evaluate(`host({type:'composerWorktree',sessionId:'task',status:{branch:'topic',path:'C:/worktrees/topic',locked:true}});
    document.getElementById('worktree-control').click();`);
  assert.equal(await evaluate(`document.querySelector('#worktree-menu [data-worktree-action="select"]').disabled`), true);
  assert.equal(await evaluate(`document.querySelector('#worktree-menu [data-worktree-action="select"]').title`), "Start a new conversation to change worktrees.");
  await evaluate(`host({type:'error',sessionId:'task',message:'Worktree destination is occupied.'});`);
  assert.match(await evaluate(`document.getElementById('input-error-message').textContent`), /Worktree destination is occupied/u);
  const composerShot = await send("Page.captureScreenshot");
  await writeFile(join(artifacts, "worktree-composer.png"), Buffer.from(composerShot.data, "base64"));

  const page = {
    revision: "149f14af-c716-45df-b528-f0a90219ab9a", repository: "C:/workspace/main", rows: [
      { id: "0", path: "C:/workspace/main", branch: "main", source: "External", status: "Clean", conversations: [], changedFiles: 0 },
      { id: "1", path: "C:/worktrees/topic", branch: "topic", source: "Created by Dext", status: "1 changed file", conversations: [{ id: "task", title: "Task" }], changedFiles: 1 }
    ]
  };
  const editorStyle = (await readFile("media/editorTabs.css", "utf8")).replace('@import "./ui.css";', await readFile("media/ui.css", "utf8"));
  async function showPage(data) {
    const html = renderWorktreeManagement(data);
    const script = /<script>([\s\S]+)<\/script>/u.exec(html)[1];
    await evaluate(`document.body.innerHTML=${JSON.stringify(html)};`);
    await evaluate(`(() => { ${script} })()`);
  }
  await evaluate(`{ const style = document.createElement('style'); style.textContent = ${JSON.stringify(dark + editorStyle)}; document.head.replaceChildren(style); }`);
  await showPage(page);
  assert.equal(await evaluate(`document.querySelector('h1').textContent`), "Manage Worktrees");
  assert.equal(await evaluate(`document.querySelector('[data-worktree-id="0"][data-worktree-action="resume"]').getAttribute('aria-label')`),
    "Resume Conversation. No associated conversation.");
  await evaluate(`document.querySelector('[data-worktree-id="1"][data-worktree-action="review"]').focus()`);
  await key("Enter", 13);
  assert.deepEqual(await evaluate(`sent.findLast(m => m.type === 'worktreeAction')`),
    { type: "worktreeAction", action: "review", revision: page.revision, id: "1" });
  await showPage({ ...page, selected: "1" });
  assert.equal(await evaluate(`document.querySelector('h1').textContent`), "Review and Merge");
  assert.equal(await evaluate(`document.activeElement.dataset.worktreeAction`), "refresh");
  await evaluate(`host({type:'worktreeError',message:'This worktree is unavailable. Refresh the repository list.'})`);
  assert.match(await evaluate(`document.querySelector('#worktree-error[role="alert"]').textContent`), /This worktree is unavailable/u);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
  const managerShot = await send("Page.captureScreenshot");
  await writeFile(join(artifacts, "worktree-management.png"), Buffer.from(managerShot.data, "base64"));
  const review = {
    source: { branch: "topic", path: "C:/worktrees/topic", head: "abc" },
    files: [{ id: "0", label: "tracked.txt", status: "Working tree (M)" }],
    branches: [{ ref: "refs/heads/main", label: "main · C:/workspace/main" }], target: "refs/heads/main",
    preview: { path: "C:/workspace/main", head: "def", kind: "Fast-forward", commits: ["abc task update"], changes: 1, conflicts: [], blocked: "The target worktree has local changes." }
  };
  await showPage({ ...page, selected: "1", review });
  await evaluate(`document.querySelector('[data-review-file="0"]').click();
    document.getElementById('worktree-commit-message').value = 'task update';
    document.querySelector('[data-worktree-action="commit"]').focus();`);
  await key("Enter", 13);
  assert.deepEqual(await evaluate(`sent.findLast(m => m.type === 'worktreeAction')`),
    { type: "worktreeAction", action: "commit", revision: page.revision, files: ["0"], message: "task update" });
  assert.equal(await evaluate(`document.querySelector('[data-worktree-action="merge"]').disabled`), true);
  assert.match(await evaluate(`document.querySelector('[data-worktree-action="merge"]').getAttribute('aria-label')`), /local changes/u);
  await showPage({ ...page, selected: "1", review: { ...review, preview: undefined, activeRepair: true, conflict: {
    path: "C:/worktrees/topic", ours: "refs/heads/topic (abc)", theirs: "refs/heads/main (def)", staged: 0,
    files: [{ id: "0", label: "tracked.txt", status: "UU", stages: "Base · Current · Incoming" }]
  } } });
  assert.match(await evaluate(`document.querySelector('[data-worktree-action="continue"]').getAttribute('aria-label')`), /Resolve and stage/u);
  await evaluate(`document.querySelector('[data-worktree-action="mergeEditor"]').focus()`);
  await key("Enter", 13);
  assert.deepEqual(await evaluate(`sent.findLast(m => m.type === 'worktreeAction')`),
    { type: "worktreeAction", action: "mergeEditor", revision: page.revision, id: "0" });
  await showPage({ ...page, removedBranches: [{ id: "0", label: "old", target: "main" }] });
  await evaluate(`document.querySelector('[data-worktree-action="delete"]').click()`);
  assert.deepEqual(await evaluate(`sent.findLast(m => m.type === 'worktreeAction')`),
    { type: "worktreeAction", action: "delete", revision: page.revision, id: "0" });
});
