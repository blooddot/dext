import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile, writeFile, mkdtemp, rm, access, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const candidates = [process.env.DEXT_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error("Set DEXT_BROWSER to a Chromium/Edge executable.");
const profile = await mkdtemp(join(tmpdir(), "dext-interaction-"));
const browser = spawn(executable, ["--headless=new", "--disable-extensions", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
let server;
let socket;
let shutdown;
try {
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; break; } catch { await new Promise((done) => setTimeout(done, 100)); }
  }
  if (!port) throw new Error("Browser debugging port did not start.");
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((done, reject) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let nextId = 0; const pending = new Map();
  socket.addEventListener("message", ({ data }) => { const message = JSON.parse(data); const request = pending.get(message.id); if (request) { pending.delete(message.id); message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result); } });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  shutdown = () => send("Browser.close");
  const evaluate = async (expression) => { const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const key = async (key, code, modifiers = 0) => {
    const params = { key, windowsVirtualKeyCode: code, modifiers };
    await send("Input.dispatchKeyEvent", { ...params, type: "keyDown", ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}) });
    await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
  };
  const waitFor = async (expression, label) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (await evaluate(expression)) return;
      await new Promise(done => setTimeout(done, 50));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };

  const bundle = await build({ stdin: { contents: `
    export { renderEditorTabHtml } from "./src/platform/editor-tabs/editorTabHtml.ts";
    export { EditorTabManager } from "./src/platform/editor-tabs/editorTabManager.ts";
    export { EditorTabRestorer } from "./src/platform/editor-tabs/editorTabSerializer.ts";
    export { ResourceBrowserProvider } from "./src/features/resources/host/resourceBrowserProvider.ts";
    export { createApiDataSource } from "./src/features/resources/host/resourceEditorProvider.ts";
    export { BUILTIN_METHODS } from "./src/features/dextApi/domain/builtins.ts";
    export { buildResourceList, renderResourceDefinition, buildResourceDefinition } from "./src/features/resources/presentation/resourceDocuments.ts";
    export { renderApiList } from "./src/features/resources/presentation/apiPanel.ts";
    export { galleryExample, galleryGroups, parseGalleryCode } from "./src/features/resources/presentation/uiGallery.ts";
    export { renderUiView } from "./src/shared/ui/rendering/uiViewPresentation.ts";
    export { htmlUiAdapter } from "./src/shared/ui/rendering/htmlUiAdapter.ts";
    export { renderGlobalResources } from "./src/features/resources/presentation/globalResourcesPanel.ts";
    `, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm" });
  const ui = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
  // Build the real Webview entries so the API detail fixture renders Mermaid under
  // the page CSP. Mermaid is a separate lazy bundle now; both files are served from
  // the same origin so the nonce-authorized script tag can load it.
  const [apiFlowBundle, mermaidBundle] = await Promise.all([
    build({ entryPoints: ["src/features/resources/browser/apiFlow.ts"], bundle: true, write: false, platform: "browser", format: "iife", target: "es2022", minify: true, logLevel: "silent" }),
    build({ entryPoints: ["src/webview/mermaid.ts"], bundle: true, write: false, platform: "browser", format: "iife", target: "es2022", minify: true, logLevel: "silent" })
  ]);
  const motionScript = await readFile("dist/webview/motion.js", "utf8");
  const galleryScript = await readFile("dist/webview/uiGallery.js", "utf8");
  const historyScript = await readFile("dist/webview/history.js", "utf8");
  const galleryCss = await readFile("dist/webview/uiGallery.css", "utf8");
  const editorWorker = await readFile("dist/webview/editor.worker.js");
  const fontPath = galleryCss.match(/assets\/codicon-[\w-]+\.ttf/)[0];
  const editorFont = await readFile(join("dist/webview", fontPath));
  const apiFlowScript = apiFlowBundle.outputFiles[0].text;
  const mermaidScript = mermaidBundle.outputFiles[0].text;
  const css = (await readFile('media/editorTabs.css', 'utf8')) + '\n' + (await readFile('media/appearance.css', 'utf8'));
  const foundationCss = await readFile('media/ui.css', 'utf8');
  const iconCss = await readFile('dist/codicons/codicon.css', 'utf8');
  const iconFont = await readFile('dist/codicons/codicon.ttf');
  let pageHtml = '', themeCss = '', themeClass = '';
  server = createServer((request, response) => {
    const url = request.url ?? '';
    if (url === '/motion.js') return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(motionScript);
    if (url === '/history.js') return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(historyScript);
    if (url === '/uiGallery.css') return response.writeHead(200, { 'Content-Type': 'text/css' }).end(galleryCss);
    if (url === '/editor.worker.js') return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(editorWorker);
    if (url === '/' + fontPath) return response.writeHead(200, { 'Content-Type': 'font/ttf' }).end(editorFont);
    if (url === '/codicon.css') return response.writeHead(200, { 'Content-Type': 'text/css' }).end(iconCss);
    if (url.startsWith('/codicon.ttf')) return response.writeHead(200, { 'Content-Type': 'font/ttf' }).end(iconFont);
    const contentType = url === '/style.css' || url === '/ui.css' ? 'text/css' : url === '/apiFlow.js' || url === '/uiGallery.js' || url === '/mermaid.js' ? 'text/javascript' : 'text/html';
    response.setHeader('Content-Type', contentType);
    response.end(url === '/style.css' ? css.replace('@import "./ui.css";', () => '@import "./ui.css";\n' + themeCss)
      : url === '/uiGallery.js' ? galleryScript : url === '/ui.css' ? foundationCss : url === '/apiFlow.js' ? apiFlowScript : url === '/mermaid.js' ? mermaidScript : pageHtml);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const entries = [
    { kind: 'api', scope: 'global', name: 'agent', path: 'agent.ts', group: '.', description: 'Run an agent task', source: { kind: 'directory', label: 'builtin' } },
    { kind: 'api', scope: 'project', name: 'dev.readFile', path: 'dev/readFile.ts', group: 'dev', description: 'Read a file through the project API', source: { kind: 'project', label: 'project' } }
  ];
  entries.forEach(entry => { entry.id = `${entry.kind}:${entry.scope}:${entry.path}`; });
  // Signatures are TypeScript now: the detail page's tokens are the ones a `.ts` API has.
  entries[0].api = {
    signature: 'agent(options: { input: string; apply?: boolean; cli?: "codex" | "claude" }): Promise<AgentResult>',
    parameters: [
      { name: 'options', type: '{ input: string; apply?: boolean; cli?: "codex" | "claude" }', required: true }
    ], returnType: 'Promise<AgentResult>'
  };
  entries[1].api = { signature: 'main(input?: string): Promise<AskResult>', parameters: [{ name: 'input', type: 'string', required: false }], returnType: 'Promise<AskResult>' };
  const artifacts = resolve('.tmp-tb/editor-tabs-ui'); await mkdir(artifacts, { recursive: true });
  async function load(body, options = {}, bootstrap = '') {
    pageHtml = ui.renderEditorTabHtml('<script>' + bootstrap
      + 'window.messages=[];window.acquireVsCodeApi=()=>({postMessage:message=>messages.push(message),setState:state=>{window.tabState=state;}});</script>'
      + body, `${origin}/style.css`, origin, { codiconStylesheetUri: `${origin}/codicon.css`, mermaidUri: `${origin}/mermaid.js`, scriptUri: `${origin}/apiFlow.js`, ...options });
    await send('Page.navigate', { url: `${origin}/?${Date.now()}` });
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`document.readyState === 'complete' && !!document.querySelector('.editor-tab') && !!window.messages`)) {
        await evaluate(`document.body.classList.add(${JSON.stringify(themeClass)})`);
        assert.ok(await evaluate(`getComputedStyle(document.body).getPropertyValue('--dext-ui-fg').trim()`),
          'The local foundation stylesheet must load under the editor tab CSP');
        return;
      }
      await new Promise(done => setTimeout(done, 30));
    }
    throw new Error('Page did not load');
  }
  let galleryTheme;
  for (const [themeName, background, foreground, input, accent] of [['dark', '#1e1e1e', '#ccc', '#313131', '#007acc'], ['light', '#fff', '#333', '#eee', '#005fb8'], ['contrast', '#000', '#fff', '#000', '#ffff00']]) {
    themeClass = themeName === 'contrast' ? 'vscode-high-contrast' : `vscode-${themeName}`;
    themeCss = `:root{--vscode-font-family:Segoe UI,sans-serif;--vscode-font-size:13px;--vscode-editor-background:${background};--vscode-foreground:${foreground};--vscode-descriptionForeground:${foreground};--vscode-input-background:${input};--vscode-input-foreground:${foreground};--vscode-input-placeholderForeground:${foreground};--vscode-input-border:${foreground};--vscode-focusBorder:${accent};--vscode-button-secondaryBackground:${input};--vscode-button-secondaryForeground:${foreground};--vscode-panel-border:${input};--vscode-widget-border:${input};--vscode-badge-background:${input};--vscode-badge-foreground:${foreground};--vscode-list-hoverBackground:${input};--vscode-editorWarning-foreground:#cca700}`;
    if (themeName === 'dark') galleryTheme = themeCss + ':root{--vscode-button-background:#007acc;--vscode-button-foreground:#fff;--vscode-editor-font-family:Consolas,monospace;--vscode-progressBar-background:#0e90e6}';
    // Simulate VS Code's default inline-code background so the regression is visible here.
    themeCss += 'code{background:#383838;padding:2px 4px;border-radius:3px;}';
    for (const width of [320, 1000]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await load(ui.renderApiList(ui.buildResourceList({ kind: 'api', scope: 'project', entries })));
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-toolbar')).display`), 'flex');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-group ul')).listStyleType`), 'none');
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
      assert.equal(await evaluate(`document.querySelectorAll('[data-resource-toggle-all]').length`), 1);
      await evaluate(`document.querySelector('[data-resource-toggle-all] [data-resource-icon]:not([hidden]) .codicon').click()`);
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-resource-node]')).every(node=>!node.open)`), true);
      assert.equal(await evaluate(`document.querySelector('[data-resource-toggle-all]').getAttribute('aria-label')`), 'Expand all');
      await evaluate(`document.querySelector('[data-resource-toggle-all]').focus()`);
      await key('Enter', 13);
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-resource-node]')).every(node=>node.open)`), true);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-entry-signature')).backgroundColor`), 'rgba(0, 0, 0, 0)');
      assert.equal(await evaluate(`new Set(['.tok-function','.tok-propertyName','.tok-typeName','.tok-string'].map(selector=>getComputedStyle(document.querySelector('.resource-entry-signature '+selector)).color)).size`), 4);
      assert.equal(await evaluate(`document.querySelector('.resource-toolbar [data-resource-command]').textContent.trim()`), '');
      await evaluate(`window.search=document.querySelector('input');search.focus();search.value='read';search.dispatchEvent(new Event('input',{bubbles:true}));`);
      assert.equal(await evaluate(`document.activeElement === search`), true, 'search retains focus');
      assert.equal(await evaluate(`document.querySelectorAll('.resource-entry:not([hidden])').length`), 1);
      assert.equal(await evaluate(`document.querySelector('[data-resource-no-results]').checkVisibility()`), false);
      await evaluate(`search.value='missing';search.dispatchEvent(new Event('input',{bubbles:true}));`);
      assert.equal(await evaluate(`document.querySelector('[data-resource-no-results]').checkVisibility()`), true);
      await evaluate(`search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-resource-open]').click();`);
      assert.equal(await evaluate(`messages.length`), 1);
      assert.equal(await evaluate(`messages[0].type`), 'resourceOpen');
      await writeFile(join(artifacts, `apis-${themeName}-${width}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      await load(ui.renderResourceDefinition(ui.buildResourceDefinition(entries[0], 'export async function run(input: string): Promise<AgentResult> {\n  return await agent({ input });\n}')));
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-api-signature code')).backgroundColor`), 'rgba(0, 0, 0, 0)');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-api-docs td .tok-propertyName')).color !== getComputedStyle(document.querySelector('.resource-api-docs td .tok-typeName')).color`), true);
      await writeFile(join(artifacts, `api-detail-${themeName}-${width}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      // Execution flow: the real apiFlow.js Webview entry renders Mermaid inside the page CSP.
      const flowFixture = {
        functions: [
          { name: 'commit', line: 2, exported: true, calls: ['prepare', 'runAgent'], apiCalls: [], unused: false },
          { name: 'runAgent', line: 8, exported: false, calls: [], apiCalls: [{ tag: 'agent', line: 9, callee: 'agent' }], unused: false }
        ],
        edges: [{ from: 'commit', to: 'runAgent', line: 4 }],
        structure: { lines: 10, entryLines: 5 },
        issues: [{ rule: 'namespace-export', severity: 'warning', function: 'commit', line: 2, message: 'Missing namespace export.', suggestion: 'Check api/git/index.ts.' }],
        // A long vertical chain: the top-to-bottom layout has to fit 320px.
        entry: {
          name: 'commit', line: 2,
          steps: [
            { id: 0, kind: 'entry', label: 'commit L2' },
            { id: 1, kind: 'step', label: 'prepare L3' },
            { id: 2, kind: 'decision', label: '!plan' },
            { id: 3, kind: 'end', label: '结束' },
            { id: 4, kind: 'step', label: 'runAgent L6', tag: 'agent' },
            { id: 5, kind: 'loop', label: 'attempt < 3' },
            { id: 6, kind: 'step', label: 'retry L9' },
            { id: 7, kind: 'end', label: '结束' }
          ],
          edges: [
            { from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 3, label: 'yes' },
            { from: 2, to: 4, label: 'no' }, { from: 4, to: 5 }, { from: 5, to: 6 },
            { from: 6, to: 5, label: 'yes' }, { from: 5, to: 7, label: 'no' }
          ]
        }
      };
      const flowSource = 'import { agent } from "dext";\nexport function commit() { return agent({}); }';
      await load(ui.renderResourceDefinition(ui.buildResourceDefinition({ ...entries[1], name: 'git.commit', id: 'api:project:git/commit.ts',
        source: { kind: 'project', path: 'git/commit.ts' }, apiFlow: flowFixture }, flowSource)),
        { scriptUri: `${origin}/apiFlow.js` }, `document.body.classList.add(${JSON.stringify(themeClass)});`);
      await waitFor(`document.querySelector('[data-api-flow]')?.dataset.apiFlowState === 'ready'`, 'API flow');
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.resource-toolbar button'), button => button.textContent.trim())`),
        ['Open source', 'Edit in Dext', 'Refactor', 'Flow in Code']);
      await evaluate(`document.querySelector('[data-resource-command="dext.apiFlow"]').click()`);
      assert.deepEqual(await evaluate(`[messages.at(-1).command, messages.at(-1).id]`),
        ['dext.apiFlow', 'api:project:git/commit.ts']);
      await evaluate(`document.querySelector('.resource-api-signature [aria-label="Insert reference"]').click();
        document.querySelector('.resource-structure-heading [aria-label="Check API again"]').click()`);
      assert.deepEqual(await evaluate(`messages.slice(-2).map(({ command, id }) => [command, id])`),
        [['dext.insertResourceReference', 'api:project:git/commit.ts'], ['dext.checkApi', 'api:project:git/commit.ts']]);
      await evaluate(`document.querySelector('[data-resource-line="2"]').click()`);
      assert.deepEqual(await evaluate(`[messages.at(-1).command, messages.at(-1).id, messages.at(-1).line]`),
        ['dext.openApiLine', 'api:project:git/commit.ts', 2]);
      assert.equal(await evaluate(`!!document.querySelector('[data-api-flow-preview] svg')`), true, 'Mermaid renders a real SVG');
      assert.equal(await evaluate(`document.querySelector('[data-api-flow-preview]').textContent.includes('agent')`), true, 'the agent tag is visible');
      assert.equal(await evaluate(`document.querySelector('[data-api-flow-source-details]').open`), false, 'source stays collapsed');
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'execution flow fits the page');
      await writeFile(join(artifacts, `api-flow-${themeName}-${width}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      if (width === 320) {
        // A broken source must surface as an error and open the source instead of leaving a blank canvas.
        await load('<figure class="resource-api-flow" data-api-flow data-api-flow-state="loading"><p class="resource-api-flow-status" data-api-flow-status role="status">Rendering execution flow…</p><div class="resource-api-flow-preview" data-api-flow-preview></div><details data-api-flow-source-details><summary>Mermaid source</summary><pre><code data-api-flow-source>flowchart LR\n  n0 --></code></pre></details></figure>',
          { scriptUri: `${origin}/apiFlow.js` }, `document.body.classList.add(${JSON.stringify(themeClass)});`);
        await waitFor(`document.querySelector('[data-api-flow]')?.dataset.apiFlowState === 'error'`, 'API flow error state');
        assert.equal(await evaluate(`document.querySelector('[data-api-flow-source-details]').open`), true, 'failure opens the Mermaid source');
        assert.match(await evaluate(`document.querySelector('[data-api-flow-status]').textContent`), /Unable to render execution flow/);
        await writeFile(join(artifacts, `api-flow-error-${themeName}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      }
      // The Resources page must file MCP tools under MCP and nest every category the way the API
      // page does: `dev` holds `feat`, and the tool server holds its own tools.
      const resourceEntries = [
        { kind: 'api', scope: 'project', name: 'dev.feat', path: 'dev/feat.ts', group: 'dev', description: 'Plan a feature', source: { kind: 'project', label: 'project' } },
        { kind: 'api', scope: 'project', name: 'dev.fix', path: 'dev/fix.ts', group: 'dev', description: 'Fix a defect', source: { kind: 'project', label: 'project' } },
        { kind: 'api', scope: 'project', name: 'mcp.files.readFile', path: 'mcp/files/readFile.ts', group: 'mcp.files', description: 'Read a file', source: { kind: 'project', label: 'project' } },
        { kind: 'skill', scope: 'project', name: 'review', path: 'review/SKILL.md', group: '.', description: 'Review changes using the current Agent version.', source: { kind: 'project', label: 'project' } }
      ];
      resourceEntries.forEach(entry => { entry.id = `${entry.kind}:${entry.scope}:${entry.path}`; entry.source.path = `C:/project/.dext/${entry.kind === 'skill' ? 'skills' : 'api'}/${entry.path}`; });
      await load(ui.renderGlobalResources(ui.buildResourceList({ kind: 'api', scope: 'project', entries: resourceEntries, groupBy: 'kind' }), { title: 'Resources', createKinds: ['api','mcp','rule','skill'], openResourceDirectory: true }));
      assert.equal(await evaluate(`document.querySelectorAll('.resource-group:not(.resource-api-node)').length`), 4);
      assert.equal(await evaluate(`document.querySelectorAll('.resource-group:not(.resource-api-node) > summary .resource-group-chevron .codicon').length`), 4);
      assert.equal(await evaluate(`document.querySelectorAll('[data-resource-toggle-all]').length`), 0);
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="API.dev"] .resource-name').textContent`), 'feat');
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="API"]').querySelectorAll('.resource-entry').length`), 2);
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="MCP.files"] .resource-name').textContent`), 'readFile');
      assert.equal(await evaluate(`!!document.querySelector('[data-resource-node="API"]').querySelector('[data-resource-id="api:project:mcp/files/readFile.ts"]')`), false);
      assert.equal(await evaluate(`!!document.querySelector('[data-resource-node="MCP"]').querySelector('[data-resource-id="api:project:mcp/files/readFile.ts"]')`), true);
      if (themeName !== 'contrast') await waitFor(`!!window.dextMotion`, 'resource group motion engine');
      await evaluate(`window.apiArrow = document.querySelector('[data-resource-node="API"] > summary .resource-group-chevron')`);
      assert.deepEqual(await evaluate(`(async () => {
        apiArrow.querySelector('.codicon').click();
        await Promise.resolve();
        return apiArrow.getAnimations().map(animation => animation.id);
      })()`), themeName === 'contrast' ? [] : ['dext-control-transform']);
      await waitFor(`!apiArrow.getAnimations().length && new DOMMatrix(getComputedStyle(apiArrow).transform).b === -1`, 'collapsed arrow');
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="API"]').open`), false);
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="MCP"]').open`), true);
      await evaluate(`document.querySelector('[data-resource-node="API"] > summary').focus()`);
      await key('Enter', 13);
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="API"]').open`), true);
      await waitFor(`!apiArrow.getAnimations().length && getComputedStyle(apiArrow).transform === 'none'`, 'expanded arrow');
      if (themeName === 'dark') {
        await evaluate(`document.body.classList.add('vscode-reduce-motion'); apiArrow.click()`);
        assert.deepEqual(await evaluate(`[apiArrow.getAnimations().length, new DOMMatrix(getComputedStyle(apiArrow).transform).b]`),
          [0, -1], 'Reduce Motion immediately points the arrow at the collapsed state');
        await evaluate(`apiArrow.click(); document.body.classList.remove('vscode-reduce-motion')`);
      }
      await evaluate(`document.querySelector('.resource-toolbar [data-resource-command] .codicon').click()`);
      assert.equal(await evaluate(`messages[0].command`), 'dext.reloadMethods');
      await evaluate(`messages=[]`);
      assert.equal(await evaluate(`document.querySelector('.resource-toolbar [data-resource-command="dext.openResourceDirectory"]').title`), 'Open project resources folder');
      await evaluate(`document.querySelector('.resource-toolbar [data-resource-command="dext.openResourceDirectory"]').click()`);
      assert.equal(await evaluate(`messages[0].command`), 'dext.openResourceDirectory');
      await evaluate(`messages=[];window.createButton=document.querySelector('.resource-create > button');
        window.createMenu=createButton.popoverTargetElement;createButton.focus()`);
      assert.equal(await evaluate(`createButton.textContent==='' && createButton.ariaLabel==='New resource'
        && getComputedStyle(createButton.querySelector('.codicon-add'),'::before').content!=='none'`), true);
      await key('Enter',13);
      await waitFor(`createButton.ariaExpanded==='true' && createMenu.matches(':popover-open')`, 'open resource menu');
      assert.deepEqual(await evaluate(`Array.from(createMenu.children, item=>[item.role,item.textContent])`),
        ['New API','New MCP','New Rule','New Skill'].map(label=>['menuitem',label]));
      await waitFor(`Array.from(createMenu.children).every(item => {
        const group=document.querySelector('.resource-group[data-resource-type="'+item.dataset.resourceKind+'"] > summary');
        return getComputedStyle(item).color===getComputedStyle(group).color;
      })`, 'menu colours match their resource groups after the theme transition');
      assert.equal(await evaluate(`new Set(Array.from(createMenu.children, item=>getComputedStyle(item).color)).size`), 4);
      assert.equal(await evaluate(`document.activeElement.dataset.resourceKind`),'api');
      assert.equal(await evaluate(`(() => {
        const menu=createMenu.getBoundingClientRect(), trigger=createButton.getBoundingClientRect();
        return menu.top>=trigger.bottom && Math.abs(menu.right-trigger.right)<1 && menu.left>=0 && menu.height<=120;
      })()`),true);
      await key('Escape',27);
      await waitFor(`createButton.ariaExpanded==='false' && document.activeElement===createButton`, 'dismiss resource menu');
      await key('Enter',13);
      await key('ArrowUp',38);
      assert.equal(await evaluate(`document.activeElement.dataset.resourceKind`),'skill');
      await key('Enter',13);
      assert.deepEqual(await evaluate(`[messages.length,messages[0].command,messages[0].kind,createMenu.matches(":popover-open")]`),
        [1,'dext.newResource','skill',false]);
      await evaluate(`messages=[]`);
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
      const addPoint = await evaluate(`(() => { const r=createButton.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2} })()`);
      for (const point of [addPoint, {x:2, y:2}]) {
        await send('Input.dispatchMouseEvent', { type:'mousePressed', ...point, button:'left', clickCount:1 });
        await send('Input.dispatchMouseEvent', { type:'mouseReleased', ...point, button:'left', clickCount:1 });
        assert.equal(await evaluate(`createMenu.matches(':popover-open')`), point===addPoint);
      }
      assert.equal(await evaluate(`messages.length`),0);
      await evaluate(`messages=[]; document.querySelector('.resource-entry').scrollIntoView({block:'center'}); document.activeElement.blur()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-entry-actions')).opacity`), await evaluate(`matchMedia('(hover:none)').matches ? '1' : '0'`), 'actions stay hidden until hover/focus on pointer devices');
      const row = await evaluate(`(() => { const r = document.querySelector('.resource-entry').getBoundingClientRect(); return { x:r.x+4, y:r.y+4 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...row });
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-entry-actions')).opacity`), '1', 'hover reveals the resource toolbar');
      if (width === 320) assert.equal(await evaluate(`document.querySelector('.resource-entry-actions').getBoundingClientRect().top >=
        document.querySelector('.resource-entry .resource-name').getBoundingClientRect().bottom`), true, 'API actions leave the resource name visible');
      const fileButton = await evaluate(`(() => { const r = document.querySelector('.resource-entry-actions button').getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...fileButton, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...fileButton, button: 'left', clickCount: 1 });
      await evaluate(`Array.from(document.querySelector('.resource-entry-actions').querySelectorAll('button .codicon')).slice(1).forEach(icon => icon.click())`);
      const commands = ['openResourceSource', 'editResourceDocument', 'refactorApi', 'apiFlow', 'checkApi', 'openResourceFolder', 'deleteResource'];
      assert.deepEqual(await evaluate(`messages.map(message=>({type:message.type,command:message.command,id:message.id}))`),
        commands.map(command=>({type:'resourceCommand',command:`dext.${command}`,id:resourceEntries[0].id})),
        'API hover actions start in detail toolbar order and target the same resource');
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
      await evaluate(`document.querySelector('.resource-entry-actions button').focus()`);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-entry-actions')).opacity`), '1', 'keyboard focus reveals the resource toolbar');
      assert.equal(await evaluate(`document.querySelector('[data-resource-node="Skill"] .resource-entry-actions').children.length`), 4);
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'resource actions fit the viewport');
      await writeFile(join(artifacts, `resources-${themeName}-${width}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      // File API signatures and details must use the same component and token palette on both pages.
      const commit = { id: 'api:project:git/commit.ts', kind: 'api', scope: 'project', name: 'git.commit', path: 'git/commit.ts', group: 'git',
        description: 'Split changes into Conventional Commits.', source: { kind: 'project', label: 'Project', path: '/project/.dext/api/git/commit.ts' },
        api: { signature: 'git.commit(input?: string): Promise<AgentResult>', parameters: [{ name: 'input', type: 'string', required: false, defaultValue: '""' }], returnType: 'Promise<AgentResult>' }
      };
      const managed = [{ ...commit, apiModule: { namespace: 'git', public: true } },
        { ...commit, id: 'api:project:git/internal/helper.ts', name: 'git.internal.helper', path: 'git/internal/helper.ts',
          api: undefined, description: undefined, apiModule: { namespace: 'git', public: false } }];
      await load(ui.renderGlobalResources(ui.buildResourceList({ kind: 'api', scope: 'project', entries: managed, groupBy: 'kind' }), { createKinds: ['api'] }));
      assert.deepEqual(await evaluate(`[document.querySelector('[data-api-modules]').open, ...Array.from(document.querySelectorAll('.resource-count'), n => n.textContent)]`), [false, '1', '1']);
      await evaluate(`document.querySelector('[data-resource-command="dext.refactorNamespace"]').click();
        document.querySelector('[data-api-modules] > summary').click();
        document.querySelector('[data-api-modules] details > summary').click();
        document.querySelector('[data-resource-command="dext.refactorDirectory"]').click();
        document.querySelector('[data-resource-command="dext.apiReferences"]').click()`);
      assert.deepEqual(await evaluate(`messages.map(m => [m.command, m.id])`), [
        ['dext.refactorNamespace', commit.id], ['dext.refactorDirectory', managed[1].id], ['dext.apiReferences', managed[1].id]
      ]);
      assert.deepEqual(await evaluate(`[messages[1].path, document.querySelector('[data-api-modules] details').open]`), ['git/internal', true]);
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'module controls fit the viewport');
      await evaluate(`const filter = document.querySelector('[data-resource-search]'); filter.value = 'helper'; filter.dispatchEvent(new Event('input', {bubbles:true}))`);
      assert.equal(await evaluate(`document.querySelector('[data-resource-no-results]').hidden`), false, 'helpers are outside public search');
      const fileList = ui.buildResourceList({ kind: 'api', scope: 'project', entries: [commit], groupBy: 'kind' });
      let signature;
      for (const page of ['Resources', 'APIs']) {
        await load(page === 'Resources' ? ui.renderGlobalResources(fileList, { title: page, createKinds: ['api'] }) : ui.renderApiList(fileList));
        const rendered = await evaluate(`document.querySelector('.resource-entry-signature').innerHTML`);
        if (signature) assert.equal(rendered, signature, 'both pages render identical file signatures');
        signature = rendered;
        assert.equal(await evaluate(`new Set(['.tok-function','.tok-propertyName','.tok-typeName','.tok-string'].map(selector=>getComputedStyle(document.querySelector('.resource-entry-signature '+selector)).color)).size`), 4);
        await evaluate(`document.querySelector('[data-resource-open]').click()`);
        assert.equal(await evaluate(`messages[0].id`), commit.id);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
        await writeFile(join(artifacts, `file-api-${page}-${themeName}-${width}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
        const source = 'import { agent, type AgentResult } from "dext";\nexport function commit(input = ""): Promise<AgentResult> {\n  return agent({ input });\n}';
        await load(ui.renderResourceDefinition(ui.buildResourceDefinition(commit, source), { title: page }));
        assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.resource-api-docs h3')).map(node=>node.textContent)`), ['Parameters', 'Returns']);
        assert.equal(await evaluate(`document.querySelector('.resource-content code').textContent`), source, 'highlighting preserves the exact source');
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('.resource-content .tok-keyword')).color !== getComputedStyle(document.querySelector('.resource-content .tok-string')).color`), true);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
        await writeFile(join(artifacts, `file-api-detail-${page}-${themeName}-${width}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
      }

    }
  }
  let providerBody;
  const updates = [];
  const manager = new ui.EditorTabManager({
    createPanel: () => ({
      setHtml(html) { assert.equal(providerBody, undefined, 'only the initial navigation sets HTML'); providerBody = html; },
      postMessage(message) { updates.push(message); }, reveal() {}, dispose() {}
    })
  });
  async function navigate(message) {
    await provider.handleMessage(provider.listTabKey, message);
    assert.equal(updates.length, 1);
    const update = updates.pop();
    assert.equal(update.type, 'resourcePage');
    assert.doesNotMatch(update.html, /<script|<html/i);
    await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(update)}}))`);
  }
  const reference = JSON.parse(await readFile('dist/api-reference.json', 'utf8'));
  let copied;
  let guideOpened = false;
  const provider = new ui.ResourceBrowserProvider({
    openUiGuide: () => { guideOpened = true; },
    copyText: code => { copied = code; },
    manager, restorer: new ui.EditorTabRestorer(manager), scope: 'project',
    dataSource: { list: async () => [], definition: async () => undefined },
    builtinDataSource: ui.createApiDataSource({
      methods: () => ui.BUILTIN_METHODS.map((method) => ({ ...method, source: 'builtin' })), reference: async () => reference
    })
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await provider.showList();
  themeClass = 'vscode-dark';
  themeCss = galleryTheme;
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*/motion.js'] });
  await load(providerBody, { galleryUri: `${origin}/uiGallery.js`, editorTokenTheme: { string: { foreground: "#ea936a" } } }, `window.violations = [];
    window.MonacoEnvironment = {globalAPI: true};
    addEventListener("securitypolicyviolation", e => violations.push(e.violatedDirective));
    addEventListener("error", e => violations.push(e.message));`);
  await evaluate(`window.originalDocument=document; window.search=document.querySelector('[data-resource-search]');
    search.value='not here';search.dispatchEvent(new Event('input',{bubbles:true}));`);
  const selectDext = await evaluate(`document.querySelector('button[data-resource-scope="builtin"]').click(); messages.at(-1)`);
  assert.equal(selectDext.type, 'resourceScope');
  await navigate(selectDext);
  await waitFor(`!window.dextMotionLoading`, 'optional motion bundle failure on the resource list');
  await evaluate(`window.staticArrow = document.querySelector('.resource-group[open] > summary .resource-group-chevron'); staticArrow.click()`);
  assert.deepEqual(await evaluate(`[!!window.dextMotion, staticArrow.closest('details').open, new DOMMatrix(getComputedStyle(staticArrow).transform).b]`),
    [false, false, -1], 'resource groups still collapse when the optional engine is unavailable');
  await evaluate(`staticArrow.click()`);
  assert.equal(await evaluate(`getComputedStyle(staticArrow).transform`), 'none');
  assert.equal(await evaluate(`document.querySelector('[data-resource-search]').value`), '');
  await navigate(await evaluate(`document.querySelector('[data-resource-navigate="back"]').click();messages.at(-1)`));
  assert.equal(await evaluate(`document.querySelector('[data-resource-search]').value`), 'not here');
  await navigate(await evaluate(`document.querySelector('[data-resource-navigate="forward"]').click();messages.at(-1)`));
  assert.equal(await evaluate(`messages.length`), 3, 'one message per navigation');
  assert.equal(await evaluate(`window.originalDocument===document && window.tabState.page==='list'`), true);
  const openRender = await evaluate(`document.querySelector('[data-resource-open="api:global:ui/render.ts"]').click(); messages.at(-1)`);
  assert.equal(openRender.type, 'resourceOpen');
  await navigate(openRender);
  assert.equal(await evaluate(`window.tabState.resourceId`), openRender.id);
  assert.equal(await evaluate(`document.querySelector('button[data-resource-scope]')`), null);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-ui="section"] > h3'), heading => heading.textContent)`), ['Types', 'Example']);
  assert.match(await evaluate(`document.querySelector('pre.resource-api-example > code').textContent`), /await ui\.render\([\s\S]*package\.json/);
  const typeLinks = await evaluate(`Array.from(document.querySelectorAll('.resource-api-type-index a'), link => link.hash)`);
  assert.equal(new Set(typeLinks).size, 114);
  assert.match(await evaluate(`document.getElementById('ui-type-UiRenderView').textContent`), /updateContent/);
  assert.match(await evaluate(`document.getElementById('ui-type-UiView').textContent`), /updateComponent/);
  for (const name of ['UiView', 'UiRenderView', 'UiDataList', 'UiItemTemplate', 'UiFieldReference', 'UiDataFilter', 'UiFilterOption', 'UiDataSort',
    'UiLoading', 'UiBox', 'UiGrid', 'UiCard', 'UiCardMotion', 'UiGroupMotion', 'UiMotion', 'UiMotionOptions', 'UiMotionEffect', 'UiMotionFrame', 'UiCardMotionConfig', 'UiScrollArea', 'UiTree', 'UiList', 'UiKeyValue', 'UiPagination',
    'UiPopover', 'UiDrawer', 'UiSkeleton', 'UiToast', 'UiFileTree', 'UiDiff', 'UiTerminalOutput', 'UiFlex', 'UiFlexItem', 'UiToolbar', 'UiDisclosure', 'UiTabs', 'UiTab', 'UiTable', 'UiTableColumn', 'UiTablePage', 'UiProgress', 'UiSteps', 'UiStepItem', 'UiTooltip',
    'UiImage', 'UiVideo', 'UiCanvas', 'UiCanvasShape', 'UiCanvasRect', 'UiCanvasCircle', 'UiCanvasLine', 'UiCanvasText']) {
    assert.ok(typeLinks.includes('#ui-type-' + name), name + ' is reachable from the type index');
  }
  const [width, viewport] = await evaluate(`[document.documentElement.scrollWidth, innerWidth]`);
  assert.ok(width <= viewport, `the ui.render detail is ${width}px wide in a ${viewport}px editor tab`);
  await evaluate(`document.querySelector('a[href="#ui-type-UiInline"]').focus()`);
  await key('Enter', 13);
  await waitFor(`location.hash === '#ui-type-UiInline'`, 'UiInline type link');
  assert.match(await evaluate(`document.getElementById('ui-type-UiInline').textContent`), /Defaults to true/);
  await writeFile(join(artifacts, 'ui-render-types.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`document.querySelector('pre.resource-api-example').closest('section').scrollIntoView()`);
  await writeFile(join(artifacts, 'ui-render-example.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1352, height: 826, deviceScaleFactor: 1, mobile: false });
  await navigate(await evaluate(`document.querySelector('[data-resource-navigate="back"]').click();messages.at(-1)`));
  const positions = [];
  for (const scope of ['global', 'builtin', 'project']) {
    const request = await evaluate(`{
      const button=document.querySelector('button[data-resource-scope="${scope}"]');
      window.clickedScope = button;
      button.focus(); button.click(); messages.at(-1)
    }`);
    await navigate(request);
    assert.equal(await evaluate(`document.activeElement.dataset.resourceScope`), scope);
    assert.equal(await evaluate(`document.activeElement===window.clickedScope && clickedScope.ariaPressed==='true'`), true);
    assert.equal(await evaluate(`!!clickedScope.closest('.resource-toolbar') && !clickedScope.closest('.resource-navigation')`), true);
    positions.push(await evaluate(`JSON.stringify(['.resource-navigation','.resource-scope-switch'].map(selector=>{
      const {x,y}=document.querySelector(selector).getBoundingClientRect();return [x,y];
    }))`));
  }
  assert.equal(new Set(positions).size, 1, 'short and long lists keep the navigation at the same position');
  assert.equal(await evaluate("!!window.dextMountUiGallery"), false);
  const pageButtons = `Array.from(document.querySelectorAll('.resource-pages button'), button => {
    const { x, y, width } = button.getBoundingClientRect();
    return [button.textContent, x, y, width];
  })`;
  const currentPage = `document.querySelector('.resource-pages [aria-current="page"]').textContent`;
  const listButtons = await evaluate(pageButtons);
  assert.equal(await evaluate(currentPage), 'Resources');
  assert.equal(await evaluate(`document.querySelector('.resource-panel h1')`), null);
  assert.equal(await evaluate(`document.querySelector('.resource-scope-switch').getBoundingClientRect().right <
    document.querySelector('[data-resource-search]').getBoundingClientRect().left`), true);
  await evaluate(`document.querySelector('[data-resource-search]').value='task'`);
  await navigate(await evaluate(`document.querySelector('[data-resource-open="ui:gallery"]').click(); messages.at(-1)`));
  await waitFor(`document.querySelector('.gallery-code .view-lines')?.textContent.includes('ui.Progress')`, 'UI Kit');
  const galleryString = `[...document.querySelectorAll('.gallery-code .view-line span')].find(span => !span.childElementCount && span.textContent.includes('dext'))`;
  await waitFor(`getComputedStyle(${galleryString}).color === 'rgb(234, 147, 106)'`, 'initial workbench string color');
  await evaluate(`dispatchEvent(new MessageEvent('message', {data:{type:'editorTokenTheme', theme:{string:{foreground:'#52aadd'}}}}))`);
  await waitFor(`getComputedStyle(${galleryString}).color === 'rgb(82, 170, 221)'`, 'updated workbench string color');
  await evaluate(`dispatchEvent(new MessageEvent('message', {data:{type:'editorTokenTheme', theme:{string:{foreground:'#ce9178'}}}}))`);
  assert.equal(await evaluate(`document.querySelector('button[data-resource-scope]') === null`), true);
  assert.equal(await evaluate(currentPage), 'UI Kit');
  assert.deepEqual(await evaluate(pageButtons), listButtons, 'switching pages keeps both destinations in place');
  await evaluate(`window.pick=name=>Array.from(document.querySelectorAll('.gallery-list button')).find(b=>b.textContent===name).click();
    window.edit=(selector,value)=>{const field=document.querySelector(selector);field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));};
    window.act=action=>document.querySelector('[data-gallery-action='+action+']').click();`);
  assert.equal(await evaluate(`document.querySelectorAll('.gallery-list button:not([data-surface])').length`), 62);
  assert.equal(await evaluate(`document.querySelectorAll('.gallery-list button[data-surface]').length`), Object.keys(ui.galleryGroups).length);
  const focusEditor = () => evaluate(`document.querySelector('.gallery-code textarea.inputarea').focus()`);
  const ctrl = process.platform === 'darwin' ? 4 : 2;
  async function editExample(text) {
    await focusEditor();
    await key('a', 65, ctrl);
    await send('Input.insertText', { text });
  }
  const numbers = `Array.from(document.querySelectorAll('.gallery-code .margin-view-overlays .line-numbers'), n => Number(n.textContent))`;
  assert.deepEqual((await evaluate(numbers)).slice(0,3), [1, 2, 3]);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.gallery-code .view-line')).lineHeight`), '24px');
  const original = ui.galleryExample("Progress");
  const edited = original.replace('64', '82');
  await editExample(edited);
  assert.match(await evaluate(`document.querySelector('.gallery-preview').textContent`), /82/);
  await evaluate("act('tokens');document.body.dataset.dextTheme='dark'");
  const swatch = `getComputedStyle(document.querySelector('.gallery-tokens [data-samples=Colors] span')).backgroundColor`;
  const dark = await evaluate(swatch);
  assert.equal(await evaluate(`!document.querySelector('.gallery-preview').checkVisibility()
    && [...document.querySelectorAll('.gallery-tokens dt')].every(dt => getComputedStyle(dt).getPropertyValue(dt.textContent).trim())`), true);
  await writeFile(join(artifacts, 'gallery-tokens.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate("document.body.dataset.dextTheme='light'");
  assert.notEqual(await evaluate(swatch), dark, 'swatches follow a theme change while open');
  await evaluate("act('tokens');delete document.body.dataset.dextTheme");
  assert.equal(await evaluate(`document.querySelector('.gallery-preview').checkVisibility()`), true);
  const copyRequest = await evaluate(`act('copy');messages.at(-1)`);
  await provider.handleMessage(provider.listTabKey, copyRequest);
  assert.equal(copied, await evaluate("monaco.editor.getModels().find(m=>m.getValue().includes('Build progress')).getValue()"));
  assert.equal(ui.parseGalleryCode(copied).definition.layout[0].value, 82);
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(updates.pop())}}))`);
  assert.equal(await evaluate(`document.querySelector('.gallery-row [role=status]').textContent`), 'Copied');
  await writeFile(join(artifacts, 'gallery.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await navigate(await evaluate(`document.querySelector('[data-resource-navigate="home"]').click();messages.at(-1)`));
  assert.equal(await evaluate(`document.querySelector('[data-resource-search]').value`), 'task');
  await navigate(await evaluate(`document.querySelector('button[data-resource-scope="global"]').click();messages.at(-1)`));
  await navigate(await evaluate(`document.querySelector('[data-resource-open="ui:gallery"]').click();messages.at(-1)`));
  await waitFor(`document.querySelector('.gallery-preview')?.textContent.includes('82')`, 'edited example after changing resource scope');
  await waitFor(`document.querySelector('.gallery-code .view-lines')?.textContent.includes('82')`, 'edited source');
  for (const invalid of ['-1', '']) {
    await editExample(original.replace('64', invalid));
    assert.equal(await evaluate(`!!document.querySelector('.gallery-error').textContent &&
      document.querySelector('[data-gallery-action=copy]').disabled && document.querySelector('[data-gallery-action=insert]').disabled`), true);
    assert.match(await evaluate(`document.querySelector('.gallery-preview').textContent`), /82/);
  }
  const guideRequest = await evaluate("act('guide');messages.at(-1)");
  assert.equal(guideRequest.action, 'guide');
  assert.equal('code' in guideRequest, false);
  await provider.handleMessage(provider.listTabKey, guideRequest);
  assert.equal(guideOpened, true, 'guide works with invalid editor content');
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:` + JSON.stringify(updates.pop()) + '}))');
  assert.equal(await evaluate("document.querySelector('[data-gallery-action=copy]').disabled"), true);
  assert.equal(await evaluate(`act('reset'); act('copy'); messages.at(-1).code`), original);
  assert.equal(await evaluate(`document.querySelector('.gallery-error').textContent`), '');
  assert.match(await evaluate(`document.querySelector('.gallery-preview').textContent`), /64/);
  await evaluate("document.body.dataset.dextTheme='dark';pick('Form');document.querySelector('.gallery-list [aria-pressed=true]').scrollIntoView({block:'center'});window.scrollTo(0,0)");
  await waitFor("document.querySelector('.gallery-preview input[role=switch]')?.checkVisibility()", "Form controls");
  await writeFile(join(artifacts, 'gallery-form.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate("pick('Stagger in');window.coldGroup=document.querySelector('.gallery-preview dext-ui-motion');new Promise(requestAnimationFrame)");
  await waitFor(`!window.dextMotionLoading && !coldGroup.querySelector('[data-entering]')`, 'motion loading failure');
  assert.equal(await evaluate("!window.dextMotion && Array.from(coldGroup.children).every(x=>getComputedStyle(x).opacity==='1')"), true, 'unavailable library leaves items visible');
  await evaluate("pick('Drag drawer');act('replay')");
  await waitFor("document.querySelector('.gallery-preview [popover]:popover-open')?.checkVisibility()", 'drawer without drag support');
  await key('Escape', 27);
  await waitFor("!document.querySelector('.gallery-preview :popover-open')", 'native dismissal without a library');
  await waitFor('!window.dextMotionLoading', 'blocked drawer request settled');
  assert.deepEqual(await evaluate(`pick("Button");{
    const button = document.querySelector(".gallery-preview [data-ui-body] button");
    button.click();
    [!!window.dextMotion, button.getAnimations({subtree:true}).filter(a => a.id === "dext-ripple").length];
  }`), [false, 1], "default action feedback works before Anime loads");
  await send('Network.setBlockedURLs', { urls: [] });
  await send('Network.disable');
  await evaluate("pick('Spin')");
  await waitFor("document.documentElement.hasAttribute('data-ui-motion-ready') && !!window.dextMotion", "local Anime.js under CSP");
  const preview = '.gallery-preview';
  await evaluate("pick('Progress')");
  await editExample(edited);
  const progressTiming = `document.querySelector('.gallery-preview progress').parentElement.getAnimations({subtree:true})
    .filter(a=>a.id==='dext-progress-advance').map(a=>a.effect.getTiming().duration)`;
  assert.equal(await evaluate("document.querySelector('[data-gallery-action=motion]')"), null);
  await evaluate("act('replay')");
  assert.deepEqual(await evaluate(progressTiming), [800], "Replay uses the current progress source");
  const progressSource = original;
  const tuned = progressSource.replace('800','1250').replace('64','78');
  await editExample(tuned.trim().split("\n").map(line=>line.trimStart()).join("\n"));
  await evaluate("act('replay');act('replay')");
  assert.deepEqual(await evaluate(progressTiming), [1250], "replay uses the edited duration");
  assert.equal(await evaluate("document.querySelector('.gallery-preview progress').value"), 78);
  const insertedMotion = await evaluate("act('insert');messages.at(-1).code");
  assert.equal(insertedMotion.replaceAll(/\s/g,''), tuned.replaceAll(/\s/g,''));
  assert.equal(ui.parseGalleryCode(insertedMotion).definition.layout[0].value,78);
  await editExample(tuned.replace('78','120'));
  assert.match(await evaluate("document.querySelector('.gallery-error').textContent"), /exceeds max/);
  assert.equal(await evaluate("document.querySelector('[data-gallery-action=replay]').disabled"), true);
  await evaluate("act('reset')");
  assert.equal(await evaluate("act('copy');messages.at(-1).code"), progressSource);
  await evaluate("pick('Alert')");
  const alertTones = `Array.from(document.querySelectorAll('.gallery-preview [data-ui=alert]'), el=>el.dataset.uiTone)`;
  for (const action of ['replay','narrow','narrow']) {
    await evaluate(`act('${action}')`);
    assert.deepEqual(await evaluate(alertTones), ['info','success','warning','error']);
    assert.equal(await evaluate("document.querySelector('.gallery-mode').textContent"), "ui.render()");
    assert.equal(await evaluate("act('copy');messages.at(-1).code"), ui.galleryExample("Alert"));
  }
  const alertEffects = await evaluate(`act('replay');Promise.resolve().then(()=>document.querySelector('.gallery-preview')
    .getAnimations({subtree:true}).map(a=>a.id))`);
  assert.ok(alertEffects.includes('dext-check') && alertEffects.includes('dext-shake'));
  await waitFor("document.querySelector('.gallery-preview').getAnimations({subtree:true}).every(a=>!['dext-check','dext-shake'].includes(a.id))", 'alert icons settled');
  await writeFile(join(artifacts,'gallery-alert.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
  const editedAlert = ui.galleryExample("Alert").replace('"check"', '{ success: { effect: "check", durationMs: 900 } }').replace('"shake"', '"none"');
  await editExample(editedAlert);
  assert.equal(await evaluate("document.querySelector('[data-gallery-action=replay]').checkVisibility()"), true);
  const duration = await evaluate(`act('replay');Promise.resolve().then(()=>document.querySelector('.gallery-preview')
    .getAnimations({subtree:true}).find(a=>a.id==='dext-check')?.effect.getTiming().duration)`);
  assert.equal(duration, 900);
  await evaluate("document.body.classList.add('vscode-reduce-motion');act('replay')");
  assert.deepEqual(await evaluate(alertTones), ['info','success','warning','error']);
  assert.equal(await evaluate("document.querySelector('.gallery-preview').getAnimations({subtree:true}).length"), 0);
  await evaluate("document.body.classList.remove('vscode-reduce-motion');pick('Markdown')");
  assert.equal(await evaluate("document.querySelector('[data-gallery-action=replay]').checkVisibility()"), false);
  await evaluate("pick('Progress advance');act('static');act('replay')");
  assert.deepEqual(await evaluate(progressTiming), [], 'static comparison never animates the progress example');
  for (const [name, ms] of [['Spring card',520],['Text reveal',460],['Custom frames',420],['Draw check',440]]) {
    const timing = await evaluate(`{
      pick('${name}');
      Promise.resolve().then(()=>document.querySelector('.gallery-preview form').getAnimations({subtree:true})
        .map(a=>[a.id,a.effect.getTiming().duration,a.effect.getTiming().easing]));
    }`);
    assert.ok(timing.some(([,t])=>t===ms), name + ' timing ' + JSON.stringify(timing));
    if (name==='Spring card') assert.ok(timing.some(([, , ease])=>ease.startsWith('linear(')), 'spring curve');
    if (name==='Draw check') await waitFor("!!document.querySelector('.gallery-preview svg path')", 'drawn check');
    await evaluate("act('static')");
    assert.deepEqual(await evaluate("document.querySelector('.gallery-preview form').getAnimations({subtree:true}).map(a=>a.id)"), [], name+' static');
  }
  for (const name of ['Grid wave', 'Timed stages']) {
    await evaluate(`pick('${name}');window.groupTest=document.querySelector('.gallery-preview dext-ui-motion');void 0`);
    await waitFor("groupTest.getAnimations({subtree:true}).some(a=>a.id==='dext-group')", name + ' started');
    await waitFor("!groupTest.querySelector('[data-entering]') && !groupTest.getAnimations({subtree:true}).length", name + ' settled');
  }
  for (const count of [80,81]) {
    const result = await evaluate(`(async () => {
      pick("Stagger in");
      const group = document.querySelector(".gallery-preview dext-ui-motion");
      group.replaceChildren(...Array.from({length:${count}}, () => document.createElement("button")));
      group.dataset.motionConfig = JSON.stringify({enter:{effect:"fade",durationMs:900}});
      group.lastChild.dataset.enter = "fade";
      await new Promise(requestAnimationFrame);
      const playing = group.querySelectorAll("[data-entering]").length;
      group.firstChild.focus();
      return [playing, group.querySelectorAll("[data-entering]").length, group.getAnimations({subtree:true}).filter(a=>a.id==="dext-group").length];
    })()`);
    assert.deepEqual(result, [count === 80 ? 79 : 0, 0, 0], 'group size, child priority and focus cancellation');
  }
  await evaluate("pick('Count up');act('advance');act('advance')");
  assert.equal(await evaluate("document.querySelector('.gallery-preview dd').textContent"), '96');
  await waitFor("!document.querySelector('.gallery-preview [data-count]')", 'interrupted count settles');

  // Sample the actual effects at the interaction, before a short transition can finish.
  const feedback = async (name, selector, trigger) => evaluate(`{
    pick('${name}');
    const root=document.querySelector('.gallery-preview');
    const target=root.querySelector('${selector}');
    getComputedStyle(target).opacity;
    ${trigger};
    Promise.resolve().then(()=>target.getAnimations({subtree:true}).map(a=>a.id));
  }`);
  for (const reduce of [false,true]) {
    await evaluate(`document.body.classList.toggle('vscode-reduce-motion',${reduce})`);
    for (const [name,selector,trigger,effect] of [
      ['Select','.interaction-select-popup',"root.querySelector('[aria-haspopup=listbox]').click()", 'dext-popup'],
      ['MultiSelect','.interaction-select-popup',"root.querySelector('[aria-haspopup=listbox]').click()", 'dext-popup'],
      ['Tooltip','[role=tooltip]',"target.parentElement.focus()", 'dext-popup'],
      ['Input','.interaction-field-error',"edit('.gallery-preview input','a')", 'dext-error-enter'],
      ['Pagination','dext-ui-pages',"target.querySelector('[aria-label=\"Next page\"]').click()", 'dext-page']
    ]) {
      const effects = await feedback(name,selector,trigger);
      assert.equal(effects.includes(effect), !reduce, name + ' ' + effect + ' reduced=' + reduce + ' ' + effects);
    }
    for (const [name, selector] of [['Tree', 'details'], ['FileTree', 'details details']]) {
      await evaluate(`pick('${name}');window.branch=document.querySelector('.gallery-preview ${selector}')`);

      await evaluate("branch.querySelector('summary').click()");
      if (!reduce) await waitFor("branch.getAnimations({subtree:true}).some(a=>a.id==='dext-disclosure')", name + ' collapse motion');
      else assert.equal(await evaluate("branch.getAnimations({subtree:true}).some(a=>a.id==='dext-disclosure')"), false);
      await waitFor("!branch.open && !branch.querySelector('[data-ui=branches]').checkVisibility({visibilityProperty:true})", name + ' closed');
      await evaluate("branch.querySelector('summary').click()");
      await waitFor("branch.open && branch.querySelector('[data-ui=branches]').checkVisibility({visibilityProperty:true})", name + ' opened');
    }
  }
  await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  await evaluate(`pick("Input");edit('.gallery-preview input', 'a')`);
  assert.equal(await evaluate(`document.querySelector('.gallery-preview input').ariaInvalid`), 'true');
  assert.equal(await evaluate(`document.querySelector('.gallery-preview .interaction-field-error').textContent`), 'Use three or more characters.');
  await writeFile(join(artifacts, 'gallery-validation.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`edit('.gallery-preview input', 'valid')`);
  assert.equal(await evaluate(`document.querySelector('.gallery-preview input').ariaInvalid`), null);
  await evaluate("pick('Field states')");
  await waitFor(`document.querySelector('.gallery-preview .interaction-code-editor[data-readonly] .view-lines')?.textContent.includes('npm')`, "Read-only command");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.gallery-preview .interaction-code-editor')).borderStyle"), "dashed");
  await writeFile(join(artifacts, 'gallery-field-states.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  for (const [name, selector] of [['Input','input'],['SearchInput','input'],['NumberInput','input'],['PasswordInput','input'],
    ['Select','[aria-haspopup]'],['MultiSelect','[aria-haspopup]'],['RadioGroup','.interaction-option'],
    ['CheckboxGroup','.interaction-option'],['Slider','[data-ui=scalar]'],['Switch','[data-ui=scalar]'],['Textarea','textarea']]) {
    await evaluate(`pick("${name}")`);
    const fields = await evaluate(`Array.from(document.querySelectorAll('${preview} fieldset'), field => {
      const el = field.querySelector('${selector}'), s = getComputedStyle(el);
      return { height: el.offsetHeight, radius: s.borderRadius, opacity: Number(s.opacity), disabled: field.disabled };
    })`);
    assert.deepEqual(fields.map(f => [f.disabled, f.opacity]), [[false,1],[true,0.55]], name);
    assert.equal(fields[0].height, fields[1].height, name);
    if (!['RadioGroup','CheckboxGroup','Textarea'].includes(name)) assert.equal(fields[0].height, 32, name);
    if (!['Slider','Switch'].includes(name)) assert.equal(fields[0].radius, '6px', name);
  }
  await evaluate(`pick('Table')`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.gallery-preview .data-tools input, [data-ui-gallery] > aside input'),
    el => [el.offsetHeight, getComputedStyle(el).borderRadius])`), [[32,'6px'], [32,'6px']]);
  await evaluate(`pick('Alert')`);
  await writeFile(join(artifacts, 'gallery-feedback.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  for (const narrow of [false, true]) {
    await evaluate("pick('FlexItem')");
    assert.equal(await evaluate(`{
      const row = document.querySelector('.gallery-preview [data-ui=flex]');
      const box = row.querySelector('[data-ui=flex-item]').getBoundingClientRect();
      const badge = row.querySelector('[data-ui=badge]').getBoundingClientRect();
      Math.abs((box.top + box.bottom - badge.top - badge.bottom) / 2) <= 0.5
    }`), true, 'Ready is vertically centered in the ' + (narrow ? 'narrow' : 'wide') + ' preview');
    await evaluate("act('narrow')");
  }
  for (const narrow of [false, true]) {
    await evaluate("pick('Repair report')");
    const dimensions = await evaluate(`{
      const root = document.querySelector('.gallery-preview [data-script-view]');
      const row = root.querySelector('li');
      row.querySelector('summary').click();
      const [analysis, cases] = row.querySelectorAll('details details');
      analysis.querySelector('summary').click();
      const separate = analysis.open && !cases.open && !row.innerText.includes('test_export_keeps_explicit_limit');
      cases.querySelector('summary').click();
      const values = [...root.querySelectorAll('[data-ui=section] > [data-ui=inline] dd')];
      const columns = analysis.querySelector('[data-ui=flex]');
      const [title, meta] = row.querySelector('summary').children;
      const targets = [root, row, columns, ...row.querySelectorAll('.disclosure-body')];
      [values.map(el => el.innerText), new Set(values.map(el => el.offsetTop)).size,
        getComputedStyle(row).listStyleType, separate, row.querySelectorAll('details[open]').length,
        columns.children[0].offsetTop === columns.children[1].offsetTop,
        meta.getBoundingClientRect().left <= title.getBoundingClientRect().right + 12,
        targets.every(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1),
        !!root.querySelector('input[type=search],nav'), root.innerText.includes('test_export_keeps_explicit_limit')];
    }`);
    assert.deepEqual(dimensions, [['4','5','0'],1,'none',true,3,!narrow,true,true,false,true], 'expanded repair report at ' + (narrow ? '320px' : 'full width'));
    await evaluate("pick('List');act('narrow')");
  }
  await evaluate("pick('Steps')");
  assert.equal(await evaluate("document.querySelector('.gallery-preview').dataset.mode"), "render");
  assert.equal(await evaluate("document.querySelector('.gallery-preview dext-ui-steps').childElementCount"), 1);
  await waitFor("document.querySelector('.gallery-preview dext-ui-steps:not([data-vertical])')?.checkVisibility()", "Wide steps");
  await evaluate("act('narrow')");
  await waitFor("document.querySelector('.gallery-preview dext-ui-steps[data-vertical]')?.checkVisibility()", "Narrow steps");
  assert.equal(await evaluate(`{
    pick('Workflow progress');
    const head = document.querySelector('.gallery-preview h3');
    const help = head.querySelector('.interaction-help').getBoundingClientRect();
    help.right === head.getBoundingClientRect().right && help.top === head.getBoundingClientRect().top
  }`), true, 'standalone help fits the title row without reserving space for window controls');
  await evaluate("pick('Separator')");
  assert.equal(await evaluate(`{
    const rule = document.querySelector('.gallery-preview hr');
    rule.offsetWidth > 0 && rule.offsetWidth === rule.parentElement.clientWidth
  }`), true, 'the separator spans its content column');
  await evaluate("act('narrow');delete document.body.dataset.dextTheme");
  const motion = selector => evaluate(`document.querySelector('.gallery-preview ${selector}').getAnimations({subtree:true})
    .map(animation => animation.animationName || animation.transitionProperty || animation.id)`);
  for (const [name, selector, animation] of [
    ['Shimmer', '[data-motion=shimmer]', 'dext-progress-shimmer'],
    ['Pulse', '[data-motion=pulse]', 'dext-badge-pulse'],
    ['Sweep', '[data-ui=progress]', 'dext-progress-sweep'],
    ['Spin', '[data-ui=spinner]', 'dext-loading-spin']
  ]) {
    await evaluate(`pick('${name}')`);
    assert.deepEqual(await motion(selector), [animation], name);
    await evaluate("document.body.classList.add('vscode-reduce-motion')");
    assert.deepEqual(await motion(selector), [], name);
    await evaluate("document.body.classList.remove('vscode-reduce-motion')");
    if (name !== 'Spin') {
      await evaluate("act('advance')");
      assert.deepEqual(await motion('form'), [], name + ' stops on update');
    }
    await evaluate("act('replay')");
    assert.deepEqual(await motion(selector), [animation], name + ' replay');
  }
  for (const [name, selector] of [
    ['Dialog entry', 'dialog'], ['Toast message', 'dext-ui-toast'],
    ['Popover reveal', 'dext-ui-overlay > [popover]'], ['Drawer slide', 'dext-ui-overlay > [popover]']
  ]) {
    const replayMotion = `{
      act('replay');
      const surface = document.querySelector('.gallery-preview ${selector}');
      Promise.resolve().then(()=>surface.getAnimations().map(a => a.id));
    }`;
    await evaluate(`pick('${name}')`);
    const enter = await evaluate(replayMotion);
    if (selector === 'dialog') assert.ok(enter.includes('dext-dialog-enter'), name + ' entry: ' + enter);
    else assert.ok(enter.includes('dext-surface'), name + ' entry: ' + enter);
    await waitFor(`!document.querySelector('.gallery-preview ${selector}').getAnimations().length`, name + ' entered');
    if (selector === 'dialog') {
      assert.equal(await evaluate(`{
        const dialog = document.querySelector('.gallery-preview dialog:modal');
        dialog.querySelector('[aria-label="Close interaction"]').click();
        !dialog.open && getComputedStyle(dialog).pointerEvents === 'none' &&
          dialog.getAnimations().some(a => a.id === 'dext-dialog-enter');
      }`), true, 'dialog releases focus scope before exit');
      await waitFor("!document.querySelector('.gallery-preview dialog').checkVisibility()", 'dialog exit');
    } else {
      const exit = await evaluate(`{
        const surface = document.querySelector('.gallery-preview ${selector}');
        surface.querySelector('button').click();
        if (getComputedStyle(surface).pointerEvents !== 'none') throw new Error('Closing surface intercepts clicks');
        Promise.resolve().then(()=>surface.getAnimations().map(a => a.id));
      }`);
      assert.ok(exit.includes('dext-surface'), name + ' exit: ' + exit);
      await waitFor(`!document.querySelector('.gallery-preview ${selector}').checkVisibility()`, name + ' dismissed');
    }
    await evaluate("document.body.classList.add('vscode-reduce-motion')");
    assert.deepEqual(await evaluate(replayMotion), [], name + ' reduced motion');
    if (selector === 'dialog') await key('Escape', 27);
    await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  }
  for (const [name, effect, trigger = ''] of [
    ['Success check', 'dext-check'], ['Error shake', 'dext-shake'], ['Skeleton sweep', 'dext-skeleton'],
    ['Ripple button', 'dext-ripple', "preview.querySelector('[data-motion=ripple]').click()"],
    ['Tab switch', 'dext-tab', "preview.querySelectorAll('[role=tab]')[1].click()"]
  ]) {
    const sample = `(()=>{pick('${name}');const preview=document.querySelector('.gallery-preview');${trigger};
      return Promise.resolve().then(()=>preview.getAnimations({subtree:true}).some(a=>a.id==='${effect}'))})()`;
    assert.equal(await evaluate(sample), true, name);
    await evaluate("document.body.classList.add('vscode-reduce-motion')");
    assert.equal(await evaluate(sample), false, name + ' reduced motion');
    await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  }
  assert.equal(await evaluate("!!window.dextMotion"), true, 'controls use the local motion bundle');
  const [rx,ry] = await evaluate(`pick('Ripple button');window.rippleTarget=document.querySelector('.gallery-preview [data-motion=ripple]');
    rippleTarget.scrollIntoView({block:'center'});(r=>[r.x+12,r.y+12])(rippleTarget.getBoundingClientRect())`);
  await send('Input.dispatchMouseEvent', {type:'mouseMoved',x:rx,y:ry});
  await waitFor("rippleTarget.matches(':hover')", 'button hover');
  await send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',x:rx,y:ry,buttons:1,clickCount:1});
  assert.equal(await evaluate("rippleTarget.matches(':active') && getComputedStyle(rippleTarget).scale==='none'"), true, 'press feedback keeps the label at native scale');
  await send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',x:rx,y:ry,buttons:0,clickCount:1});
  await waitFor("rippleTarget.getAnimations({subtree:true}).some(a=>a.id==='dext-ripple')", 'release plays the ripple on the button overlay');
  const pointerCircle = await evaluate("rippleTarget.getAnimations({subtree:true}).find(a=>a.id==='dext-ripple').effect.getKeyframes()[1].clipPath");
  const edge = pointerCircle.match(/circle\(([\d.]+)px at ([\d.]+)px ([\d.]+)px\)/);
  assert.ok(edge && Number(edge[1]) > 12 && Math.abs(edge[2]-12) < 1 && Math.abs(edge[3]-12) < 1, "edge ripple starts at the press location");
  await waitFor("!rippleTarget.getAnimations({subtree:true}).some(a=>a.id==='dext-ripple')", 'pointer feedback settled');
  await evaluate("window.validClicks=0; rippleTarget.addEventListener('click',()=>validClicks++)");
  await send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',x:rx,y:ry,buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseMoved',x:rx,y:ry+65,buttons:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',x:rx,y:ry+65,buttons:0,clickCount:1});
  assert.deepEqual(await evaluate("[validClicks,rippleTarget.getAnimations({subtree:true}).filter(a=>a.id==='dext-ripple').length]"), [0,0]);
  await evaluate("rippleTarget.focus()");
  await key('Tab',9);
  await key('Tab',9,8);
  assert.equal(await evaluate("rippleTarget.matches(':focus-visible') && getComputedStyle(rippleTarget).outlineStyle!=='none'"), true, "keyboard focus remains visible");
  await key('Enter',13);
  const keyboardRipple = await evaluate(`{
    const effect = rippleTarget.getAnimations({subtree:true}).find(a => a.id === "dext-ripple")?.effect;
    const rect = rippleTarget.getBoundingClientRect();
    [effect?.getTiming().duration, effect?.getKeyframes()[0].clipPath, rect.width/2, rect.height/2];
  }`);
  assert.equal(keyboardRipple[0], 180);
  assert.equal(await evaluate("validClicks"), 1);
  const center = keyboardRipple[1].match(/at ([\d.]+)px ([\d.]+)px/);
  assert.ok(center && Math.abs(center[1]-keyboardRipple[2]) < .1 && Math.abs(center[2]-keyboardRipple[3]) < .1, "keyboard ripple is centered");
  assert.deepEqual(await evaluate(`(async () => {
    pick("Switch");
    const input = document.querySelector(".gallery-preview input[role=switch]:enabled");
    const animation = () => input.getAnimations({subtree:true}).find(a=>a.id==="dext-control-::beforetransform");
    const original = input.checked;
    await new Promise(requestAnimationFrame);
    input.click();
    await Promise.resolve();
    const first = animation();
    first.pause();
    first.currentTime = 60;
    const position = getComputedStyle(input,"::before").transform;
    input.click();
    await Promise.resolve();
    const reverse = animation();
    return [input.checked === original, reverse.effect.getTiming().duration,
      reverse.effect.getKeyframes()[0].transform === position, input.dataset.motion === "ripple"];
  })()`), [true,120,true,false], "switch reversal starts at the visible thumb position");
  for (const theme of ["vscode-dark", "vscode-high-contrast", "vscode-reduce-motion"]) {
    assert.deepEqual(await evaluate(`{
      document.body.classList.add("${theme}");
      pick("Button");
      const row = document.querySelector(".gallery-preview [data-ui=toolbar]");
      const result = Array.from(row.querySelectorAll("button"), b => {
        b.click(); b.click();
        const effects = b.getAnimations({subtree:true}).filter(a => a.id === "dext-ripple");
        return effects.map(a => a.effect.getKeyframes()[0].opacity);
      });
      document.body.classList.remove("${theme}");
      result;
    }`), theme === "vscode-dark" ? [["0.16"],["0.1"],["0.1"],["0.12"],[]] : [[],[],[],[],[]], theme);
  }
  assert.deepEqual(await evaluate(`{
    pick("Button feedback");
    act("static");
    const target = document.querySelector(".gallery-preview [data-ui-body] button");
    target.click();
    const reset = document.querySelector("[data-gallery-action=reset]");
    reset.click();
    [target.getAnimations().length, reset.getAnimations({subtree:true}).filter(a => a.id === "dext-ripple").length];
  }`), [0,1], "Static is scoped to the preview");
  for (const name of ['Timeline', 'Stagger in', 'Parallel entry']) {
    const group = `pick('${name}');window.entryGroup=document.querySelector('.gallery-preview dext-ui-motion');
      new Promise(done=>requestAnimationFrame(()=>done(Array.from(entryGroup.children, x=>getComputedStyle(x).opacity))))`;
    const start = await evaluate(group);
    if (name === 'Timeline') await waitFor("!!window.dextMotion", 'local motion library under CSP');
    assert.ok(start.length >= 2 && start.every(value => value === '0'), name + ' hides waiting items');
    await waitFor("!entryGroup.querySelector('[data-entering]') && Array.from(entryGroup.children).every(x=>getComputedStyle(x).opacity==='1' && !x.style.transform)", name + ' restores contents');
    await evaluate("document.body.classList.add('vscode-reduce-motion')");
    assert.ok((await evaluate(group)).every(value => value === '1'), name + ' reduced motion');
    await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  }
  const shared = `pick('Shared card');window.sharedTabs=document.querySelector('.gallery-preview dext-ui-tabs');
    window.selectTab=i=>sharedTabs.querySelectorAll('[role=tab]')[i].click();selectTab(1);
    sharedTabs.classList.contains('is-animated')`;
  assert.equal(await evaluate(shared), true, 'matching cards share the layout transition');
  const settled = `!sharedTabs.classList.contains('is-animated') && !sharedTabs.querySelector('[data-layout-id]')
    && [...sharedTabs.querySelectorAll('[data-shared]')].every(el=>!el.style.visibility&&!el.style.transition)`;
  await waitFor(settled + " && sharedTabs.innerText.includes('All passed')", 'shared card in details');
  await evaluate("selectTab(0);selectTab(1);selectTab(0)");
  await waitFor(settled + " && !sharedTabs.innerText.includes('All passed') && sharedTabs.innerText.includes('128 tests')", 'interrupted layout returns to overview');
  await evaluate("document.body.classList.add('vscode-reduce-motion')");
  assert.equal(await evaluate(shared), false, 'shared layout disabled');
  await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  await evaluate("pick('Drag drawer');act('replay'); window.drawer=document.querySelector('.gallery-preview dext-ui-overlay > [popover]'); window.handleGrip=drawer.querySelector('[data-drag-handle]');void 0");
  await waitFor("drawer.matches(':popover-open') && !drawer.getAnimations().length && handleGrip.style.touchAction", "draggable drawer");
  const dragBy = async fraction => {
    const [left,x,y,width] = await evaluate("(()=>{const p=drawer.getBoundingClientRect(),g=handleGrip.getBoundingClientRect();return [p.left,g.left+10,g.top+g.height/2,p.width]})()");
    const pointer = (type, offset, buttons) => send("Input.dispatchMouseEvent", {type, x:x+offset, y, button:"left", buttons, clickCount:1});
    await pointer("mousePressed",0,1);
    await pointer("mouseMoved",10,1);
    await pointer("mouseMoved",width*fraction,1);
    await waitFor(`drawer.getBoundingClientRect().left > ${left+width*fraction*.7}`, 'drawer follows pointer');
    await pointer("mouseReleased",width*fraction,0);
  };
  const drawerLeft = await evaluate("drawer.getBoundingClientRect().left");
  await dragBy(.15);
  await waitFor(`drawer.matches(':popover-open') && Math.abs(drawer.getBoundingClientRect().left-${drawerLeft})<1`, "drawer snapped back");
  await dragBy(.6);
  await waitFor("!drawer.matches(':popover-open')", "drag dismissal");
  await evaluate("pick('Toast queue')");
  const floating = ".gallery-preview dext-ui-toast:popover-open";
  await waitFor(`document.querySelectorAll('${floating}').length === 3`, 'toast limit');
  assert.equal(await evaluate(`{
    const messages = [...document.querySelectorAll('${floating}')];
    messages.every((m,i) => !i || m.getBoundingClientRect().top >= messages[i-1].getBoundingClientRect().bottom);
  }`), true, 'floating toasts do not overlap');
  await evaluate(`document.querySelector('${floating} button').click()`);
  await waitFor(`[...document.querySelectorAll('${floating}')].at(-1)?.textContent.includes("Link copied")`, 'queue advances');
  for (const [name, action, effect] of [
    ['Number roll', "act('advance')", 'dext-roll-in'],
    ['List changes', "act('advance')", 'dext-row-exit'],
    ['Table sort', "document.querySelector('.gallery-preview th button').click()", 'dext-row']
  ]) {
    await evaluate(`pick('${name}')`);
    const update = `{
      const form = document.querySelector('.gallery-preview form');
      form.getBoundingClientRect();
      ${action};
      form.getAnimations({subtree:true}).map(a => a.id || a.transitionProperty);
    }`;
    const effects = await evaluate(update);
    assert.ok(effects.includes(effect), name + ' effect: ' + effects);
    await waitFor("!document.querySelector('.gallery-preview form').getAnimations({subtree:true}).length", name + " finished");
    if (name === 'Number roll') assert.equal(await evaluate("document.querySelector('.gallery-preview dd').textContent"), '122');
    if (name === 'List changes') assert.deepEqual(await evaluate("[...document.querySelectorAll('.gallery-preview li')].map(e=>e.textContent)"), ['macOS', 'Linux', 'Web']);
    await evaluate("document.body.classList.add('vscode-reduce-motion');act('replay')");
    assert.ok(!(await evaluate(update)).includes(effect), name + ' reduced motion');
    await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  }
  await evaluate("pick('Expand details');window.fold=document.querySelector('.gallery-preview details')");
  const foldStyle = "getComputedStyle(fold,'::details-content')";
  assert.equal(await evaluate(`${foldStyle}.blockSize`), '0px');
  await evaluate("fold.querySelector('summary').click()");
  await waitFor(`${foldStyle}.opacity === '1' && parseFloat(${foldStyle}.blockSize)>0`, 'expanded details');
  await evaluate("fold.querySelector('summary').click()");
  await waitFor(`${foldStyle}.blockSize === '0px'`, 'collapsed details');
  await evaluate("document.body.classList.add('vscode-reduce-motion')");
  await evaluate("fold.querySelector('summary').click()");
  assert.equal(await evaluate("fold.getAnimations({subtree:true}).some(a=>a.id==='dext-disclosure')"), false);
  await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  await evaluate("pick('Fade up & highlight')");
  await evaluate("document.querySelector('.gallery-list [aria-pressed=true]').scrollIntoView({block:'center'});window.scrollTo(0,0)");
  await waitFor("!document.querySelector('.gallery-preview [data-card]').getAnimations().length", "Motion preview entry");
  await writeFile(join(artifacts, 'gallery-motion.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  const transition = await evaluate(`(async () => {
    act('replay');
    const card = document.querySelector('.gallery-preview [data-card]');
    const progress = card.querySelector('progress');
    await Promise.resolve();
    const enter = card.getAnimations().map(a=>a.id);
    act('advance');
    await Promise.resolve();
    return [enter.includes('dext-card-enter'), progress === card.querySelector('progress'), progress.value,
      card.getAnimations({subtree:true}).some(a => a.id === 'dext-card-highlight'),
      card.getAnimations({subtree:true}).some(a => a.id === 'dext-progress-advance')];
  })()`);
  assert.deepEqual(transition, [true,true,8,true,true], 'entry, one child patch and bar transition');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await evaluate("act('replay');act('advance')");
  assert.deepEqual(await motion('[data-card]'), [], 'no entry, highlight or progress transition');
  await send('Emulation.setEmulatedMedia', { features: [] });
  assert.deepEqual(await evaluate(`{
    pick('Step transition');
    const stages = document.querySelector('.gallery-preview dext-ui-steps');
    const marker = stages.querySelector('[aria-current] .step-marker');
    act('advance');
    [marker.isConnected, stages.querySelector('[aria-current] .step-label').textContent];
  }`), [true, 'Ship']);
  await evaluate("pick('Loading')");
  assert.equal(await evaluate(`document.querySelector('.gallery-preview [data-ui="loading"][role="status"]').textContent`), 'Loading conversations…');
  const variants = ['primary', 'secondary', 'outline', 'danger', 'ghost'];
  const actions = ['Run build', 'Save', 'Retry', 'Stop', 'Details'];
  for (const [example, labels] of [['Button', [...actions, ...actions]], ['Toolbar', ['Refresh', 'Save']]]) {
    await evaluate(`pick(${JSON.stringify(example)})`);
    const buttons = await evaluate(`Array.from(document.querySelectorAll('.gallery-preview [data-ui-body] button'), button => {
      const box = button.getBoundingClientRect();
      const icon = button.querySelector('.codicon').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button.lastChild);
      const label = range.getBoundingClientRect();
      return { text: button.textContent, variant: button.dataset.variant, disabled: button.disabled,
        height: box.height, iconSize: [icon.width, icon.height], gap: label.left - icon.right,
        offsetY: icon.top + icon.height / 2 - (box.top + box.height / 2),
        offsetX: (icon.left + label.right - box.left - box.right) / 2 };
    })`);
    assert.deepEqual(buttons.map(button => button.text), labels);
    if (example === 'Button') {
      assert.deepEqual(buttons.map(b => b.variant), [...variants, ...variants]);
      assert.deepEqual(buttons.map(b => b.disabled), labels.map((_, i) => i >= variants.length));
    }
    for (const button of buttons) {
      assert.equal(button.height, 32);
      assert.deepEqual(button.iconSize, [16, 16]);
      assert.ok(Math.abs(button.offsetY) <= 1, `${button.text} icon vertical offset: ${button.offsetY}px`);
      assert.ok(Math.abs(button.offsetX) <= 1, `${button.text} content horizontal offset: ${button.offsetX}px`);
      assert.equal(button.gap, 4, `${button.text} icon and label gap`);
    }
  }
  await evaluate(`pick('TerminalOutput')`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.gallery-preview [data-ui="transcript"] pre span'),
    part => [part.textContent, getComputedStyle(part).color])`), [
    ['$ npm test', 'rgb(17, 168, 205)'], ['✓ 12 tests passed', 'rgb(13, 188, 121)']
  ]);
  await writeFile(join(artifacts, 'gallery-terminal.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`pick('Diff')`);
  const diff = "document.querySelector('.gallery-preview dext-ui-diff')";
  await evaluate(`${diff}.scrollIntoView({block:"center"})`);
  await waitFor(`${diff}.querySelector('.monaco-diff-editor .char-insert')`, 'inline character highlights');
  const patch = ["diff --git a/src/a.ts b/src/a.ts", "index a1..b2 100644", "--- a/src/a.ts", "+++ b/src/a.ts",
    "@@ -100,3 +102,3 @@", " const config = {", "-  workers: 2,", "+  workers: 4,", " };",
    "@@ -300 +302 @@", "-const n = 1;", "+const n = 2;"].join("\n");
  await editExample(ui.galleryExample('Diff').replace('mode: "inline"', 'mode: "side-by-side"')
    .replace(/patch: "(?:\\.|[^"\\])*"/, 'patch: ' + JSON.stringify(patch)));
  await evaluate(`${diff}.scrollIntoView({block:"center"})`);
  await waitFor(`${diff}.querySelectorAll('.monaco-diff-editor .char-insert').length >= 2`, 'split Diff editors');
  const sideNumbers = side => `Array.from(${diff}.querySelector('.monaco-diff-editor .${side}').querySelectorAll('.margin-view-overlays .line-numbers'), n => n.textContent).sort()`;
  assert.deepEqual(await evaluate(sideNumbers('original')), ['100', '101', '102']);
  assert.deepEqual(await evaluate(sideNumbers('modified')), ['102', '103', '104']);
  await waitFor(`new Set([...${diff}.querySelectorAll('.modified .view-line span[class^=mtk]')].map(s => getComputedStyle(s).color)).size > 1`, 'TypeScript syntax highlighting');
  assert.equal(await evaluate(`${diff}.querySelector('.diff-gap').textContent`), '197 lines omitted');
  assert.equal(await evaluate(`${diff}.textContent.includes("diff --git")`), false);
  assert.equal(await evaluate(`monaco.editor.getDiffEditors().every(editor =>
    editor.getModifiedEditor().getOption(monaco.editor.EditorOption.readOnly) &&
    editor.getModel().modified.getLanguageId() !== 'typescript')`), true);
  await writeFile(join(artifacts, 'gallery-diff.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`${diff}.querySelector('button[aria-label="Next change"]').click()`);
  assert.equal(await evaluate(`${diff}.querySelector('[aria-live]').textContent`), '2/2');
  await waitFor(`${diff}.querySelector('.diff-hunk:last-child .diff-current')`, 'next change in second hunk');
  await evaluate(`${diff}.querySelector('button[aria-label="Previous change"]').click()`);
  await waitFor(`${diff}.querySelector('.diff-hunk .diff-current') && !${diff}.querySelector('.diff-hunk:last-child .diff-current')`, 'previous change in first hunk');
  await evaluate(`${diff}.querySelector('button[aria-label="Side by side"]').click()`);
  await waitFor(`!${diff}.querySelector('.monaco-diff-editor.side-by-side')`, 'switch to inline Diff');

  await evaluate(`window.layout=()=>document.querySelector('.gallery-list details');
    layout().querySelector('summary').click()`);
  assert.equal(await evaluate(`layout().querySelector('button').checkVisibility()`), false);
  await evaluate(`edit('[data-ui-gallery] aside input','grid')`);
  assert.equal(await evaluate(`layout().open && layout().querySelector('button').textContent==='Grid'`), true);
  await evaluate(`edit('[data-ui-gallery] aside input','')`);
  assert.equal(await evaluate(`layout().open`), false);
  await evaluate(`layout().querySelector('summary').focus()`);
  await key('Enter', 13);
  assert.equal(await evaluate(`layout().open`), true);
  await evaluate(`pick('Stack');document.querySelector('.gallery-list').scrollTop=0;window.scrollTo(0,0)`);
  await waitFor(`${numbers}.includes(${ui.galleryExample('Stack').split('\n').length})`, 'Stack line numbers');
  await focusEditor();
  await writeFile(join(artifacts, 'gallery-stack.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`pick('Grid')`);
  const grid = ui.galleryExample('Grid');
  await editExample(grid.replace('Windows','Edited'));
  assert.match(await evaluate(`document.querySelector('.gallery-preview').textContent`), /Edited/);
  await evaluate(`act('reset');document.activeElement.blur();document.querySelector('.gallery-list').scrollTop=0;
    document.querySelector('.gallery-list details:nth-child(2) summary').click()`);
  await waitFor(`document.querySelector('.gallery-code .view-lines').textContent.includes('Windows')`, 'reset Grid');
  await writeFile(join(artifacts, 'gallery-grid.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await focusEditor();
  await key('End', 35, ctrl);
  await waitFor(`${numbers}.includes(${grid.split('\n').length}) && !${numbers}.includes(1)`, 'line numbers after scrolling');
  await evaluate(`pick("Editor")`);
  await waitFor(`document.querySelector('.gallery-preview .monaco-editor .view-lines')?.textContent.includes('cache')`, 'Editor preview');
  const previewNumbers = `document.querySelector('.gallery-preview .margin-view-overlays .line-numbers')`;
  await waitFor(`${previewNumbers}?.textContent === "1"`, 'numbered code editor');
  await evaluate(`window.previewModels=0;window.tracker=monaco.editor.onDidCreateModel(()=>previewModels++);void 0`);
  await editExample(ui.galleryExample('Editor').replace('mode: "code"', 'mode: "text"'));
  await waitFor(`document.querySelector('.gallery-preview .view-lines')?.textContent.includes('cache') &&
    !${previewNumbers} && !document.querySelector('.gallery-error').textContent`, 'plain text editor without line numbers');
  assert.deepEqual(await evaluate(`tracker.dispose();[previewModels,monaco.editor.getModels().length]`), [1,2],
    'one source edit replaces the preview editor once');
  await evaluate(`act('reset')`);
  await waitFor(`${previewNumbers}?.textContent === "1"`, 'reset to code mode');
  await evaluate(`edit('[data-ui-gallery] aside input','password')`);
  assert.equal(await evaluate(`document.querySelectorAll('.gallery-list button').length`), 1);
  await evaluate(`pick("PasswordInput");edit('.gallery-preview input[type=password]','dummy-secret');act('copy')`);
  assert.equal(await evaluate(`monaco.editor.getModels().length`), 1, 'switching examples releases the preview model');
  assert.equal(await evaluate(`messages.at(-1).code`), ui.galleryExample('PasswordInput'));
  assert.doesNotMatch(await evaluate(`JSON.stringify(messages.at(-1))`), /dummy-secret/);
  await evaluate(`edit('[data-ui-gallery] aside input',''); pick('Dialog');act('open')`);
  assert.equal(await evaluate(`!!document.querySelector('.gallery-preview dialog:modal')`), true);
  assert.equal(await evaluate(`{
    const dialog = document.querySelector('.gallery-preview dialog:modal');
    const title = dialog.querySelector('h3').getBoundingClientRect();
    [...dialog.querySelectorAll('.interaction-close')].every(button => {
      const rect = button.getBoundingClientRect();
      return rect.height === 24 && rect.top === title.top;
    })
  }`), true, 'the editor toolbar button height does not affect dialog controls');
  await key('Escape', 27);
  await waitFor(`!document.querySelector('dialog:modal')`, 'dialog dismissal');
  await evaluate(`{
    pick('Image');
    const input = document.querySelector('.gallery-preview input[type=file]');
    const files = new DataTransfer();
    files.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"></svg>'],'local.svg',{type:'image/svg+xml'}));
    input.files = files.files; input.dispatchEvent(new Event('change'));
  }`);
  await waitFor(`document.querySelector('.gallery-preview img')?.naturalWidth===8`,'local image preview');
  assert.equal(await evaluate(`act("copy");messages.at(-1).code`), ui.galleryExample('Image'));
  await evaluate(`document.querySelector('.gallery-preview img').click()`);
  await waitFor(`!!document.querySelector('.ui-image-preview:modal')`,'enlarged image');
  await key('Escape', 27);
  await waitFor(`!document.querySelector('dialog:modal')`,'image dismissal');
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await evaluate("act('tokens')");
  assert.equal(await evaluate("document.querySelector('.gallery-tokens').checkVisibility() && document.documentElement.scrollWidth <= innerWidth"), true);
  await writeFile(join(artifacts, 'gallery-tokens-narrow.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`pick('Progress');document.querySelector('.gallery-list').scrollLeft=0;window.scrollTo(0,0)`);
  await waitFor(`document.querySelector('.gallery-code .monaco-editor').offsetWidth < 320`, 'narrow editor');
  // A long valid example line should scroll inside Monaco at sidebar width.
  await editExample(original.replace("Build progress", "Build progress".repeat(12)));
  const model = `monaco.editor.getEditors().find(editor => editor.getDomNode()?.closest('.gallery-code'))`;
  const longLine = await evaluate(`${model}.getValue().split("\\n").findIndex(line => line.includes("Build progress")) + 1`);
  await evaluate(`${model}.setPosition({lineNumber:${longLine},column:1})`);
  await key('End',35);
  await waitFor(`${model}.getScrollLeft() > 0`, 'horizontal scroll');
  await key('Home',36,ctrl);
  await waitFor(`${model}.getScrollLeft() === 0`, 'horizontal scroll reset');
  await evaluate("act('reset')");
  assert.equal(await evaluate(`{
    const guide = document.querySelector('[data-gallery-action=guide]').getBoundingClientRect();
    const heading = document.querySelector('.gallery-detail h1').getBoundingClientRect();
    guide.left >= heading.right && guide.top < heading.bottom && guide.right <= innerWidth
  }`), true, 'the UI Guide stays beside the heading at 320px');
  await writeFile(join(artifacts, 'gallery-narrow.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await evaluate("pick('Alert');window.scrollTo(0,0)");
  assert.equal(await evaluate(`document.documentElement.scrollWidth<=innerWidth && document.querySelector('[data-gallery-action=replay]').getBoundingClientRect().right<=innerWidth`),true);
  await waitFor("document.querySelector('.gallery-preview').getAnimations({subtree:true}).every(a=>!['dext-check','dext-shake'].includes(a.id))", 'alert icons settled');
  await writeFile(join(artifacts,'gallery-alert-narrow.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
  await evaluate("pick('Progress')");
  await editExample(progressSource.replace('value: 64','value: 120').split("\n").map(line=>line.trimStart()).join("\n"));
  assert.match(await evaluate("document.querySelector('.gallery-error').textContent"), /exceeds max/);
  await evaluate("document.querySelector('.gallery-error').scrollIntoView({block:'end'})");
  await writeFile(join(artifacts,'gallery-motion-error-narrow.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
  await evaluate("pick('Disclosure');window.scrollTo(0,0)");
  await waitFor("document.querySelector('.gallery-preview details[open]:not([data-folding])')", 'expanded narrow preview');
  assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"), true);
  await writeFile(join(artifacts,'gallery-motion-expanded-narrow.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.gallery-list button')).flatMap(button=>{
    button.click();act('copy');
    const error=document.querySelector('.gallery-error').textContent;
    const overflow=document.documentElement.scrollWidth > innerWidth;
    return error || overflow || !messages.at(-1).code.includes("ui."+(button.dataset.surface ?? button.textContent)+"(")
      ? [[button.textContent,error,overflow]] : [];
  })`), []);
  await evaluate(`pick('Button');document.querySelector('.gallery-preview [data-ui-body] button').click()`);
  await waitFor(`!!document.querySelector('.gallery-event').textContent`, 'Button action');
  const request = await evaluate(`act('insert');messages.at(-1)`);
  assert.deepEqual([request.type, request.action], ['resourceGalleryAction','insert']);
  assert.match(request.code, /ui\.Button\(/);
  await provider.handleMessage(provider.listTabKey, request);
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(updates.pop())}}))`);
  assert.match(await evaluate(`document.querySelector('.gallery-row [role=status]').textContent`), /Failed/);
  const narrowButtons = await evaluate(pageButtons);
  assert.equal(narrowButtons[0][2], narrowButtons[1][2], 'both pages share a row in a narrow editor');
  await navigate(await evaluate(`document.querySelector('[data-resource-navigate="back"]').click();messages.at(-1)`));
  assert.equal(await evaluate(`document.querySelector('[data-ui-gallery]')===null`), true);
  assert.equal(await evaluate(`monaco.editor.getModels().length`), 0, 'leaving UI Kit releases the source model');
  assert.equal(await evaluate(currentPage), 'Resources');
  assert.deepEqual(await evaluate(pageButtons), narrowButtons);
  assert.equal(await evaluate(`document.querySelector('.resource-scope-switch .is-active').dataset.resourceScope`), 'global');
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
  assert.deepEqual(await evaluate('violations'), []);
  // History starts without Monaco. Its HTML adapter upgrades existing patches
  // after the shared editor bundle loads, including previously registered controls.
  const context = Array.from({ length: 24 }, (_, i) => ' line ' + i);
  const saved = ui.renderUiView(ui.htmlUiAdapter, { kind: "view", nodes: [{ type: 'Diff', label: 'Changes', patch: [
    '--- a/a.ts', '+++ b/a.ts', '@@ -1,26 +1,26 @@', '-const a = 1;', '+const a = 2;', ...context, '-a', '+b',
    '--- /dev/null', '+++ b/new.py', '@@ -0,0 +1 @@', '+print(123)',
    '--- a/removed.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone'
  ].join('\n') },
    { type: "Text", text: "Stopped", motion: "shimmer" },
    { type: "Badge", text: "Last status", status: "in_progress", motion: "pulse" },
    { type: "Progress", label: "Unknown total" },
    { type: "Toast", text: "Saved" }, { type: "Loading", label: "Recorded" }
  ] }).html;
  await load(saved, { scriptUri: origin + '/history.js', galleryUri: origin + '/uiGallery.js' },
    `window.violations=[];window.MonacoEnvironment={globalAPI:true};
     addEventListener('error', e => violations.push(e.message));
     addEventListener('securitypolicyviolation', e => violations.push(e.violatedDirective));`);
  assert.equal(await evaluate(`document.querySelector('[data-script-view]').getAnimations({subtree:true}).length`), 0,
    'history cannot replay live motion');
  assert.equal(await evaluate(`!!customElements.get('dext-ui-diff')`), false);
  await evaluate(`dextRegisterMarkdownImages(acquireVsCodeApi());dextLoadDiffEditors(document.body)`);
  await waitFor(`document.querySelector('.diff-hunk .fold-unchanged') || document.querySelector('.diff-hunk .diff-hidden-lines')`, 'folded context in History');
  await waitFor(`monaco.editor.getDiffEditors().length === 3`, 'History multi-file diffs');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.diff-path'), e => e.textContent)`), ['a.ts','new.py','removed.js']);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'Diff fits a narrow page');
  await evaluate(`document.querySelector('dext-ui-diff').style.display='none'`);
  await waitFor(`monaco.editor.getModels().length === 0`, 'hidden Diff releases its models');
  await evaluate(`document.querySelector('dext-ui-diff').style.removeProperty('display')`);
  await waitFor(`monaco.editor.getDiffEditors().length === 3 && document.querySelector('.diff-hidden-lines')`, 'restored History Diff');
  assert.equal(await evaluate(`document.querySelectorAll('.monaco-diff-editor').length`), 3);
  await evaluate(`document.querySelector('dext-ui-diff').remove()`);
  assert.deepEqual(await evaluate(`[monaco.editor.getDiffEditors().length, monaco.editor.getModels().length, violations]`), [0,0,[]]);
  console.log('PASS: editor styles, ui.render detail and navigation under CSP. Screenshots: .tmp-tb/editor-tabs-ui');
} finally {
  server?.close();
  try { await shutdown?.(); } catch {}
  socket?.close(); browser.kill();
  await new Promise((done) => setTimeout(done, 300));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => console.warn(`Temporary browser profile cleanup: ${error.message}`));
}
