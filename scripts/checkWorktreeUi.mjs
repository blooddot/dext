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
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#worktree-menu [data-worktree-action]')].map(el => el.textContent)`),
    ["Select Existing Worktree", "Create Worktree", "Manage Worktrees"]);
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
    revision: "149f14af-c716-45df-b528-f0a90219ab9a", repository: "C:/workspace/main", comparisonBase: "main", rows: [
      { id: "0", path: "C:/workspace/main", branch: "main", source: "External", status: "Clean", conversations: [], changedFiles: 0, distance: { ahead: 0, behind: 0 },
        removalBlocked: "The main worktree cannot be removed." },
      { id: "1", path: "C:/worktrees/topic", branch: "topic", source: "Created by Dext", status: "Clean · Pending delivery to main",
        conversations: [{ id: "task", title: "Task with a long conversation title that used to wrap through several lines in the worktree list" }], changedFiles: 0, distance: { ahead: 1, behind: 2 } }
    ]
  };
  const editorStyle = (await readFile("media/editorTabs.css", "utf8")).replace('@import "./ui.css";', await readFile("media/ui.css", "utf8"));
  const iconFont = (await readFile("dist/codicons/codicon.ttf")).toString("base64");
  const iconStyle = (await readFile("dist/codicons/codicon.css", "utf8")).replace(/@font-face\s*\{[^}]*\}/u, "");
  async function showPage(data) {
    const html = renderWorktreeManagement(data);
    const script = /<script>([\s\S]+)<\/script>/u.exec(html)[1];
    await evaluate(`document.body.innerHTML=${JSON.stringify(html)};`);
    await evaluate(script);
  }
  const lastAction = () => evaluate("sent.findLast(m => m.type === 'worktreeAction')");
  const withImmediateTimers = (expression) => evaluate(`{ const original = window.setTimeout;
    window.setTimeout = callback => { callback(); return 0; };
    try { ${expression} } finally { window.setTimeout = original; }
  }`);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const tab = (id) => click("#worktree-tab-" + id);
  const button = (name) => click(`[data-worktree-action="${name}"]`);
  const complete = (revision = page.revision) => evaluate(`host({type:'worktreeActionComplete',revision:${JSON.stringify(revision)}})`);
  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot");
    await writeFile(join(artifacts, name), Buffer.from(data, "base64"));
  };
  await evaluate(`(async () => {
    const font = new FontFace('codicon', Uint8Array.from(atob(${JSON.stringify(iconFont)}), char => char.charCodeAt(0)));
    document.fonts.add(await font.load());
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(dark + iconStyle + editorStyle)};
    document.head.replaceChildren(style);
    window.saved = {};
  })()`);
  await evaluate(`{
    const worker = document.createElement('meta'); worker.name = 'dext-editor-worker';
    worker.content = '/assets/editor.worker.js'; document.head.append(worker);
    const nonce = document.createElement('meta'); nonce.name = 'dext-script-nonce'; document.head.append(nonce);
    const bundle = document.createElement('meta'); bundle.name = 'dext-worktree-diff';
    bundle.content = '/assets/worktreeDiff.js'; document.head.append(bundle);
    const css = document.createElement('link'); css.rel = 'stylesheet';
    css.href = '/assets/worktreeDiff.css'; document.head.append(css);
  }`);
  await send("Emulation.setDeviceMetricsOverride", { width: 1552, height: 780, deviceScaleFactor: 1, mobile: false });
  await showPage({ ...page, rows: [], initialLoad: "loading" });
  assert.match(await evaluate("document.querySelector('.worktree-initial-load[role=status]').textContent"), /Loading worktrees/u);
  assert.equal(await evaluate(`document.querySelector('[data-worktree-action="refresh"]').disabled`), true);
  assert.equal(await evaluate("Boolean(document.querySelector('.worktree-nav'))"), false);
  await showPage({ ...page, review: undefined, initialLoad: "loading" });
  assert.match(await evaluate("document.querySelector('.worktree-initial-load[role=status]').textContent"), /Loading worktree status/u);
  assert.equal(await evaluate("document.querySelectorAll('.worktree-select:disabled').length"), page.rows.length);
  assert.equal(await evaluate("Boolean(document.querySelector('.worktree-row-actions, .worktree-row-status'))"), false);
  await showPage({ ...page, rows: [], initialLoad: "failed", error: "Git repository could not be resolved." });
  assert.equal(await evaluate("document.getElementById('worktree-error').textContent"), "Git repository could not be resolved.");
  assert.equal(await evaluate(`document.querySelector('[data-worktree-action="refresh"]').textContent`), "Retry");
  await button("refresh");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "refresh", revision: page.revision });
  await showPage(page);
  assert.equal(await evaluate("document.querySelector('h1').textContent"), "Manage Worktrees");
  assert.equal(await evaluate(`document.querySelector('[data-worktree-row="1"] .worktree-row-details').textContent.includes('1 conversation')`), true);
  assert.equal(await evaluate(`document.querySelector('[data-worktree-row="1"] .worktree-row-details').textContent.includes('Task with a long')`), false);
  await click('[data-worktree-row="1"] summary');
  assert.equal(await evaluate('document.querySelector(\'[data-worktree-row="1"] details\').open'), true);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.worktree-row-actions[open] [data-worktree-action="folder"]')).borderTopWidth`), "0px");
  assert.equal(await evaluate(`document.querySelector('[data-worktree-row="0"] [data-worktree-action="changes"]').disabled`), false);
  assert.match(await evaluate(`document.querySelector('[data-worktree-row="0"] .worktree-menu-reason').textContent`), /main worktree cannot be removed/u);
  const removeButton = '.worktree-row-actions[open] [data-worktree-action="remove"]';
  const removeColor = () => evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(removeButton)})).color`);
  assert.equal(await removeColor(), "rgb(204, 204, 204)");
  const pointer = await evaluate(`{const rect = document.querySelector(${JSON.stringify(removeButton)}).getBoundingClientRect();
    ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  }`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pointer });
  assert.equal(await removeColor(), "rgb(244, 135, 113)");
  await click(removeButton);
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "remove", revision: page.revision, id: "1" });
  await complete();
  await evaluate("document.querySelector('[data-worktree-row=\"1\"] summary').focus()");
  await key("Escape", 27);
  assert.equal(await evaluate('document.querySelector(\'[data-worktree-row="1"] details\').open'), false);
  await evaluate(`document.querySelector('[data-worktree-id="1"][data-worktree-action="review"]').focus()`);
  assert.equal(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), "none");
  assert.equal(await evaluate(`getComputedStyle(document.activeElement.closest('.worktree-list-item')).outlineStyle`), "solid");
  await key("Enter", 13);
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "review", revision: page.revision, id: "1" });
  assert.equal(await evaluate("document.getElementById('worktree-action-status').textContent"), "Loading worktree…");
  await evaluate(`host({type:'worktreeError',revision:'previous',message:'An old error'})`);
  assert.equal(await evaluate("document.getElementById('worktree-error').hidden"), true);
  await evaluate(`host({type:'worktreeError',revision:${JSON.stringify(page.revision)},message:'This worktree is unavailable. Refresh the repository list.'})`);
  assert.match(await evaluate("document.getElementById('worktree-error').textContent"), /This worktree is unavailable/u);

  const commit = { oid: "d6f6372b8308918021737034aa3cbb4003b58e85", subject: "Add placeholder file" };
  const review = {
    source: { branch: "topic", path: "C:/worktrees/topic", head: "abc" },
    files: [
      { id: "0", key: "tracked.ts", label: "tracked.ts", index: "M", working: "M", kind: "tracked", canDiff: true },
      ...Array.from({ length: 22 }, (_, index) => ({
        id: String(index + 1), key: `src/new-${index}.ts`, label: `src/new-${index}.ts`, index: "?", working: "?", kind: "untracked", canDiff: true
      }))
    ],
    branches: [
      { ref: "refs/heads/main", label: "main", path: "C:/workspace/main" },
      { ref: "refs/heads/next", label: "next" }
    ],
    target: "refs/heads/main",
    comparison: { sourceOnly: [commit], targetOnly: [] },
    preview: {
      path: "C:/workspace/main", head: "def", kind: "Fast-forward", commits: [commit], changes: [{ path: "tracked.txt", status: "M" }],
      conflicts: [], targetChanges: 1, blocked: "The target worktree has local changes."
    }
  };
  await showPage({ ...page, selected: "1", review });
  assert.equal(await evaluate("document.querySelector('.worktree-nav').getBoundingClientRect().right <= document.getElementById('worktree-review').getBoundingClientRect().left"), true);
  assert.equal(await evaluate("document.querySelector('.worktree-nav').getBoundingClientRect().width <= 320"), true);
  const tabTop = () => evaluate("document.querySelector('.worktree-tabs').getBoundingClientRect().top");
  const changesTabTop = await tabTop();
  const targetVisible = () => evaluate("document.getElementById('worktree-target').getClientRects().length > 0");
  assert.equal(await targetVisible(), false);
  assert.equal(await evaluate(`{ const browser = document.querySelector('.worktree-change-browser').getBoundingClientRect();
    const commit = document.querySelector('.worktree-commit-form').getBoundingClientRect();
    commit.bottom <= browser.top && Math.abs(innerHeight - browser.bottom) < 2;
  }`), true);
  const stagedFile = '[data-change-group="staged"] [data-change-layout="tree"] [data-change-id="0"]';
  const unstagedFile = '[data-change-group="working"] [data-change-layout="tree"] [data-change-id="0"]';
  assert.equal(await evaluate("document.querySelectorAll('[data-review-file]').length"), 0);
  await click(unstagedFile);
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "fileDiff", revision: page.revision, id: "0", group: "working", requestId: 1 });
  assert.equal(await evaluate("document.getElementById('worktree-diff-progress').hidden"), false);
  await evaluate(`host(${JSON.stringify({
    type: "worktreeFileDiff", revision: page.revision, id: "0", group: "working", requestId: 1,
    before: "function readConfig() {\n  const file = 'config.json';\n  return load(file);\n}",
    after: "function readConfig() {\n  const file = 'settings.json';\n  return load(file);\n}"
  })})`);
  const waitForDiff = ({ syntax = false } = {}) => evaluate(`new Promise((resolve, reject) => {
    const container = document.getElementById('worktree-diff-editor');
    const ready = () => {
      if (container.hidden || !container.querySelector('.char-insert')) return false;
      if (!${syntax}) return true;
      const tokens = container.querySelectorAll('.modified .view-line span[class^="mtk"]');
      return new Set([...tokens].map(span => span.className.split(' ')[0])).size > 1;
    };
    if (ready()) return resolve();
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(document.getElementById('worktree-diff-note').textContent
        || (${syntax} ? 'Diff with syntax highlighting did not render' : 'Diff did not render')));
    }, 5000);
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve();
    });
    observer.observe(container, { childList: true, subtree: true, attributes: true });
  })`);
  await waitForDiff({ syntax: true });
  assert.match(await evaluate("document.querySelector('#worktree-diff-editor .original .view-lines').textContent"), /config\.json/u);
  assert.match(await evaluate("document.querySelector('#worktree-diff-editor .modified .view-lines').textContent"), /settings\.json/u);
  assert.equal(await evaluate("document.getElementById('worktree-diff-progress').hidden"), true);
  assert.equal(await evaluate(`document.querySelector('[data-worktree-action="openFileDiff"]').textContent`), "Open Native Diff");
  await button("openFileDiff");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "openFileDiff", revision: page.revision, view: "changes", id: "0", group: "working" });
  await complete();
  await shot("worktree-management.png");

  const appearance = await readFile("media/appearance.css", "utf8");
  await evaluate(`{
    const style = document.createElement('style');
    style.id = 'theme-diff-fixture';
    style.textContent = ${JSON.stringify(appearance)} + ${JSON.stringify(`
      :root {
        --vscode-textPreformat-foreground: #d4d4d4;
        --vscode-diffEditor-removedLineBackground: #310806;
        --vscode-diffEditor-insertedLineBackground: #1f2512;
      }
      :root:has(body.vscode-light) {
        --vscode-diffEditor-removedLineBackground: #fdd4d2;
        --vscode-diffEditor-insertedLineBackground: #ebf1de;
      }
      body.vscode-light { --vscode-editor-background: #fff; --vscode-editor-foreground: #3b3b3b; }
      body.vscode-dark { --vscode-editor-background: #000; }
      :root:has(body.vscode-high-contrast) {
        --vscode-diffEditor-removedLineBackground: transparent;
        --vscode-diffEditor-insertedLineBackground: transparent;
        --vscode-diffEditor-removedTextBorder: #ff008f;
        --vscode-diffEditor-insertedTextBorder: #33ff2e;
      }
      code { color: var(--vscode-textPreformat-foreground); }
    `)};
    document.head.append(style);
    document.body.classList.add('vscode-dark');
    document.body.dataset.dextTheme = 'light';
  }`);
  const diffColors = async () => {
    await settle();
    return evaluate(`['.line-delete', '.line-insert'].map(selector =>
      getComputedStyle(document.querySelector('#worktree-diff-editor ' + selector)).backgroundColor)`);
  };
  const defaultDiffBackgrounds = ["rgba(255, 0, 0, 0.2)", "rgba(155, 185, 85, 0.2)"];
  assert.deepEqual(await diffColors(), defaultDiffBackgrounds);
  await shot("worktree-management-light-diff.png");
  await evaluate("document.body.className = 'vscode-light'; document.body.dataset.dextTheme = 'auto';");
  assert.deepEqual(await diffColors(), ["rgb(253, 212, 210)", "rgb(235, 241, 222)"]);
  await evaluate("document.body.className = 'vscode-dark';");
  assert.deepEqual(await diffColors(), ["rgb(49, 8, 6)", "rgb(31, 37, 18)"]);
  await shot("worktree-management-dark-diff.png");
  await evaluate("document.body.className = 'vscode-light'; document.body.dataset.dextTheme = 'dark';");
  assert.deepEqual(await diffColors(), defaultDiffBackgrounds);
  await evaluate("document.body.className = 'vscode-high-contrast'; document.body.dataset.dextTheme = 'auto';");
  await settle();
  assert.deepEqual(await evaluate(`['.line-delete', '.line-insert'].map(selector =>
    getComputedStyle(document.querySelector('#worktree-diff-editor ' + selector)).borderTopColor)`),
    ["rgb(255, 0, 143)", "rgb(51, 255, 46)"]);
  await evaluate("document.getElementById('theme-diff-fixture').remove(); document.body.className = ''; delete document.body.dataset.dextTheme;");

  await evaluate("window.firstDiff = document.querySelector('#worktree-diff-editor .monaco-diff-editor')");
  await click(stagedFile);
  const stagedRequest = await lastAction();
  const reply = (request, result) => evaluate(`host(${JSON.stringify({ ...request, type: "worktreeFileDiff", ...result })})`);
  await reply({ revision: page.revision, requestId: 1 }, { note: "Stale response." });
  assert.equal(await evaluate("document.getElementById('worktree-diff-progress').hidden"), false);
  await reply(stagedRequest, { note: "Binary file changed." });
  assert.equal(await evaluate("document.querySelector('#worktree-diff-note:not([hidden])').textContent"), "Binary file changed.");
  await click(unstagedFile);
  await reply(await lastAction(), { before: "const setting = 'before';", after: "const setting = 'after';" });
  await waitForDiff();
  assert.equal(await evaluate("window.firstDiff === document.querySelector('#worktree-diff-editor .monaco-diff-editor')"), true);
  assert.match(await evaluate("document.querySelector('#worktree-diff-editor .modified .view-lines').textContent"), /after/u);

  await click('[data-layout-mode="list"]');
  assert.equal(await evaluate("document.querySelector('[data-change-layout=list]').hidden"), false);
  await click('[data-layout-mode="tree"]');
  const doubleClick = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await doubleClick(unstagedFile);
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "stageFiles", revision: page.revision, view: "changes", group: "working", files: ["0"] });
  await complete();
  await doubleClick(stagedFile);
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "unstageFiles", revision: page.revision, view: "changes", group: "staged", files: ["0"] });
  await complete();
  await doubleClick('[data-change-group="untracked"] summary');
  assert.deepEqual((await lastAction()).files, Array.from({ length: 22 }, (_, index) => String(index + 1)));
  await complete();
  await click('[data-change-group="working"] [data-index-action]');
  assert.equal(await evaluate(`document.querySelectorAll('[data-change-group="working"] [data-index-action] .codicon-chevron-down').length`), 2);
  assert.equal(await evaluate("document.getElementById('worktree-action-status').textContent"), "Staging changes…");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "stageFiles", revision: page.revision, view: "changes", group: "working" });
  await complete();
  await click('[data-change-group="staged"] [data-index-action]');
  assert.equal(await evaluate(`document.querySelectorAll('[data-change-group="staged"] [data-index-action] .codicon-chevron-up').length`), 2);
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "unstageFiles", revision: page.revision, view: "changes", group: "staged" });
  await complete();
  assert.equal(await evaluate(`document.querySelector('[data-worktree-action="commit"]').disabled`), true);
  await evaluate(`{const message = document.getElementById('worktree-commit-message'); message.value = 'task update'; message.dispatchEvent(new Event('input'));}`);
  await tab("commits");
  assert.equal(await tabTop(), changesTabTop);
  assert.equal(await targetVisible(), false);
  await shot("worktree-commits.png");
  await click(`#worktree-panel-commits [data-worktree-id="${commit.oid}"]`);
  assert.equal((await lastAction()).id, commit.oid);
  await complete();
  await evaluate(`document.getElementById('worktree-tab-commits').focus()`);
  await key("ArrowRight", 39);
  assert.equal(await evaluate("document.activeElement.id"), "worktree-tab-merge");
  assert.equal(await tabTop(), changesTabTop);
  assert.equal(await targetVisible(), true);
  assert.equal(await evaluate(`document.querySelector('.worktree-tabs').getBoundingClientRect().bottom
    <= document.getElementById('worktree-target').getBoundingClientRect().top`), true);
  assert.equal(await evaluate(`document.querySelector('[data-worktree-action="merge"]').disabled`), true);
  await button("targetChanges");
  assert.equal((await lastAction()).target, "refs/heads/main");
  await complete();
  await shot("worktree-merge.png");
  await showPage({ ...page, selected: "1", review: { ...review, preview: undefined } });
  await evaluate("sent.length = 0");
  await withImmediateTimers("document.getElementById('worktree-tab-merge').click();");
  assert.equal(await evaluate("sent.some(m => m.action === 'preview')"), false);
  await button("preview");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "preview", revision: page.revision, view: "merge", target: "refs/heads/main" });
  await showPage({ ...page, selected: "1", view: "merge", review });
  await evaluate("sent.length = 0");
  await withImmediateTimers(`const target = document.getElementById('worktree-target'); target.value = 'refs/heads/next'; target.dispatchEvent(new Event('change', {bubbles:true}));`);
  assert.equal(await evaluate("document.querySelector('.worktree-merge-result').hidden"), true);
  assert.equal(await evaluate("document.getElementById('worktree-target').selectedOptions[0].textContent"), "next · Not checked out");
  const previewRequest = { type: "worktreeAction", action: "preview", revision: page.revision, view: "merge", target: "refs/heads/next" };
  assert.equal(await evaluate("sent.some(m => m.action === 'preview')"), false);
  await button("preview");
  assert.deepEqual(await lastAction(), previewRequest);
  assert.equal(await evaluate("document.getElementById('worktree-action-status').hidden"), true);
  assert.deepEqual(await evaluate(`{const progress = document.getElementById('worktree-preview-progress');
    ({ text: progress.textContent, hidden: progress.hidden, animation: getComputedStyle(progress.querySelector('.codicon')).animationName });
  }`), { text: "Calculating merge preview…", hidden: false, animation: "codicon-spin" });
  await shot("worktree-preview-loading.png");
  await button("preview");
  assert.equal(await evaluate("sent.filter(m => m.type === 'worktreeAction' && m.action === 'preview').length"), 1);
  await evaluate(`host({type:'worktreeError',revision:${JSON.stringify(page.revision)},message:'Could not preview the selected target.'})`);
  assert.equal(await evaluate("document.getElementById('worktree-error').hidden"), false);
  assert.equal(await evaluate("document.getElementById('worktree-preview-progress').hidden"), true);
  await button("preview");
  assert.deepEqual(await lastAction(), previewRequest);

  await showPage({ ...page, selected: "1", view: "merge", review: {
    ...review, target: "refs/heads/next", previewFeedback: "Preview updated.",
    preview: { ...review.preview, path: undefined, blocked: "Check out the target branch before merging.", targetChanges: 0 }
  } });
  assert.match(await evaluate("document.querySelector('.worktree-merge-result').textContent"), /Preview updated\./u);
  assert.equal(await evaluate("document.activeElement.dataset.worktreeAction"), "preview");
  await tab("changes");
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(unstagedFile)}).getAttribute('aria-pressed')`), "true");
  await button("commit");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "commit", revision: page.revision, view: "changes", message: "task update" });
  await showPage({ ...page, selected: "1", review, committed: true });
  assert.equal(await evaluate("document.getElementById('worktree-commit-message').value"), "");
  await tab("merge");
  await evaluate(`{const target = document.getElementById('worktree-target'); target.value = ''; target.dispatchEvent(new Event('change', {bubbles:true}));}`);
  await tab("commits");
  assert.match(await evaluate("document.querySelector('#worktree-compare-no-target:not([hidden])').textContent"), /in Merge/u);
  await tab("merge");
  await evaluate(`{const target = document.getElementById('worktree-target'); target.value = 'refs/heads/next'; target.dispatchEvent(new Event('change', {bubbles:true}));}`);
  await tab("commits");
  await button("compare");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "compare", revision: page.revision, view: "commits", target: "refs/heads/next" });
  assert.equal(await evaluate("document.getElementById('worktree-action-status').textContent"), "Comparing branches…");
  await showPage({ ...page, selected: "1", view: "commits", review: { ...review, target: "refs/heads/next", preview: undefined } });
  assert.equal(await evaluate("document.getElementById('worktree-target').value"), "refs/heads/next");
  assert.equal(await evaluate("document.activeElement.id"), "worktree-tab-commits");
  await showPage({ ...page, selected: "1", review: {
    ...review, preview: undefined, activeRepair: true, conversations: [{ id: "one", title: "One" }, { id: "two", title: "Two" }],
    conflict: {
      path: "C:/worktrees/topic", ours: "refs/heads/topic (abc)", theirs: "refs/heads/main (def)", staged: 0,
      files: [{ id: "0", label: "tracked.txt", status: "UU", stages: "Base · Current · Incoming" }]
    }
  } });
  assert.match(await evaluate(`document.querySelector('[data-worktree-action="continue"]').getAttribute('aria-label')`), /Resolve and stage/u);
  await button("mergeEditor");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "mergeEditor", revision: page.revision, view: "merge", id: "0" });
  await complete();
  await button("resolve");
  assert.equal((await lastAction()).sessionId, undefined);
  await complete();
  await evaluate("document.getElementById('worktree-repair-session').value = 'two'");
  await button("resolve");
  assert.equal((await lastAction()).sessionId, "two");

  await showPage({ ...page, selected: "1", review: { ...review, preview: undefined,
    conflict: { path: "C:/worktrees/topic", ours: "topic", theirs: "main", staged: 2, files: [], newResolutionPaths: ["one.txt", "two.txt"] }
  } });
  await click('[data-resolution-path="1"]');
  await button("continue");
  assert.deepEqual((await lastAction()).files, ["1"]);
  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 650, deviceScaleFactor: 1, mobile: false });
  await showPage({ ...page, selected: "1", view: "merge", review });
  assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true);
  await shot("worktree-narrow.png");

  await showPage({ ...page, removedBranches: [{ id: "0", label: "old", target: "main" }] });
  await button("delete");
  assert.deepEqual(await lastAction(), { type: "worktreeAction", action: "delete", revision: page.revision, id: "0" });
});
