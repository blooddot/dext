import { readFile, writeFile, mkdtemp, rm, access, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { readSidebarBody, startLab } from "./monaco-ref-lab/serve.mjs";

const candidates = [process.env.DEXT_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error("Set DEXT_BROWSER to a Chromium/Edge executable.");
const {server,url}=await startLab();
const profile = await mkdtemp(join(tmpdir(), "dext-resource-ui-"));
const browser = spawn(executable, ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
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
  const key = async (key, code) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}) }); await send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code }); };
  await send('Page.navigate',{url:`${url}/webview`});
  const ready = "location.pathname === '/webview' && document.readyState === 'complete'";
  for(let attempt=0;attempt<100;attempt++){if(await evaluate(ready))break;await new Promise(done=>setTimeout(done,100));}
  assert.equal(await evaluate(ready), true, "Webview fixture loads");
  await evaluate(`{const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}`);
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};window.sent=[];window.uiErrors=[];window.addEventListener('error', e=>uiErrors.push(e.message));window.acquireVsCodeApi=()=>({postMessage:m=>sent.push(m),getState:()=>({}),setState:()=>{}});window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  const font = (await readFile("dist/codicons/codicon.ttf")).toString("base64");
  const icons = (await readFile("dist/codicons/codicon.css", "utf8")).replace(/url\([^)]*\)/g, `url(data:font/ttf;base64,${font})`);
  const css = `${icons}\n${await readFile("dist/webview/main.css", "utf8")}\n${await readFile("media/appearance.css", "utf8")}`;
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);}`);
  await evaluate(await readFile("dist/webview/main.js", "utf8"));
  await evaluate(`window.selection={profileId:'codex',mode:'agent',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    window.state={methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection,resourceRoots:{project:'C:/project/.dext',global:'C:/Users/Example/Dext/global'}};
    host({type:'state',state});
    window.resource={type:'api',scope:'project'};
    window.sessions=[{id:'chat',title:'Conversation',updatedAt:1,turnCount:0,pinned:false,running:false},{id:'resource',title:'New resource',updatedAt:1,turnCount:0,pinned:false,running:false}];
    window.activate=(id)=>{
      const r=id==='resource'?resource:undefined;
      host({type:'conversations',sessions,activeId:id,selection:{...selection,mode:r?'ask':'agent'},planStatus:'new',resource:r,hostInitiated:true});
      host({type:'outputSession',session:{id,createdAt:1,updatedAt:1,turns:[]},hostInitiated:true});
    };activate('chat');`);
  assert.equal(await evaluate(`document.getElementById('resource-toolbar').hidden`), true);
  assert.equal(await evaluate(`document.getElementById('create-resource')===null`), true);
  await evaluate(`activate('resource')`);
  assert.equal(await evaluate(`document.getElementById('resource-toolbar').hidden`), true);
  assert.equal(await evaluate(`document.querySelector('dialog[open]')===null`), true);
  assert.equal(await evaluate(`document.getElementById('mode-control-value').textContent`), "API");
  assert.equal(await evaluate(`document.getElementById('permission-control-value').textContent`), "Project");
  assert.equal(await evaluate(`document.getElementById('resource-save').disabled`), true);
  await evaluate(`document.getElementById('mode-control').click()`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#mode-menu button span')).map(x=>x.textContent)`), ["API", "MCP", "Rule", "Skill"]);
  await key("Escape", 27);
  await evaluate(`resource={type:'api',scope:'project'};host({type:'resourceContext',sessionId:'resource',resource});`);
  await evaluate(`document.getElementById('permission-control').click()`);
  assert.equal(await evaluate(`document.getElementById('permission-menu').textContent.includes('C:/project/.dext/api')`), true);
  await key("Escape", 27);
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send("Input.insertText", { text: "Create a reusable API" });
  await new Promise(done => setTimeout(done, 100));
  assert.equal(await evaluate(`document.getElementById('run').disabled`), false);
  await evaluate(`document.getElementById('run').click()`);
  assert.deepEqual(await evaluate(`sent.filter(x=>x.type==='executeInput').at(-1)`), {type:"executeInput",mode:"ask",source:"Create a reusable API"});
  await evaluate(`host({type:'executing',sessionId:'resource',value:true,turnId:'one',source:'Create a reusable API',startedAt:Date.now(),mode:'ask'})`);
  assert.equal(await evaluate(`document.getElementById('mode-control').disabled`), true);
  await evaluate(`document.getElementById('run').click()`);
  assert.deepEqual(await evaluate(`sent.at(-1)`), {type:"stopExecution",turnId:"one"});
  await evaluate(`host({type:'executing',sessionId:'resource',value:false,turnId:'one'});resource={type:'rule',scope:'project',target:{name:'review',path:'review.md',content:'Review changes.'},draft:{name:'review',content:'# Review\\n\\nReview changes and run checks.'}};host({type:'resourceContext',sessionId:'resource',resource});`);
  assert.equal(await evaluate(`document.getElementById('mode-control-value').textContent`), "Rule");
  assert.equal(await evaluate(`document.getElementById('resource-save').textContent`), "Apply");
  assert.equal(await evaluate(`document.getElementById('resource-target-label').textContent`), "Diff · review");
  await evaluate(`document.getElementById('permission-control').click()`);
  assert.equal(await evaluate(`document.getElementById('permission-menu').textContent.includes('Save as · Global')`), true);
  await key("Escape", 27);
  const chooseResource = () => evaluate("document.getElementById('resource-choose').click()");
  const accept = () => evaluate("document.querySelector('dialog[open] .interaction-primary').click()");
  const choices = () => evaluate("sent.filter(m => m.type === 'chooseResource')");
  await chooseResource();
  await evaluate("document.querySelector('dialog[open] .interaction-cancel').click()");
  assert.deepEqual(await choices(), [], "cancel preserves the current draft");
  await chooseResource();
  await evaluate("activate('chat')");
  await accept();
  assert.deepEqual(await choices(), [], "confirmation cannot discard a different tab's draft");
  await evaluate("activate('resource')");
  await chooseResource();
  await accept();
  assert.deepEqual(await choices(), [{ type: "chooseResource", sessionId: "resource" }]);
  await evaluate("host({type:'resourceContext',sessionId:'resource',resource})");
  await evaluate(`document.getElementById('resource-target').click()`);
  assert.deepEqual(await evaluate(`sent.at(-1)`), {type:"openResource",sessionId:"resource"});
  await evaluate(`host({type:'resourceContext',sessionId:'resource',resource});document.getElementById('resource-save').click()`);
  assert.deepEqual(await evaluate(`sent.at(-1)`), {type:"saveResource",sessionId:"resource"});
  assert.equal(await evaluate(`document.getElementById('resource-save').disabled`), true);
  await evaluate(`activate('chat');host({type:'resourceContext',sessionId:'resource',resource:{...resource,saved:true}})`);
  assert.equal(await evaluate(`document.getElementById('resource-toolbar').hidden`), true);
  assert.equal(await evaluate(`document.getElementById('permission-control-value').textContent`), "Full access");
  await evaluate(`activate('resource')`);
  assert.equal(await evaluate(`document.getElementById('mode-control-value').textContent`), "Rule");
  assert.equal(await evaluate(`document.querySelector('.monaco-editor .editorPlaceholder')?.textContent`), "Describe changes to review…");
  await evaluate(`host({type:'error',sessionId:'resource',message:'Changed on disk'});`);
  assert.equal(await evaluate(`document.getElementById('resource-status').textContent`), "Changed on disk");
  assert.equal(await evaluate(`document.getElementById('resource-save').disabled`), false);
  await evaluate(`document.getElementById('resource-save').click();resource={type:'rule',scope:'project',target:{...resource.target,content:resource.draft.content},saved:true};host({type:'resourceContext',sessionId:'resource',resource});`);
  assert.equal(await evaluate(`document.getElementById('resource-status').textContent`), "Saved");
  assert.equal(await evaluate(`document.getElementById('input-error').hidden`), true);
  assert.equal(await evaluate(`document.getElementById('resource-save').disabled`), true);
  assert.equal(await evaluate(`document.querySelector('.conversation-tab.active').dataset.sessionId`), "resource");
  await evaluate(`window.createdApi={type:'api',scope:'project',target:{name:'docs.review',path:'docs/review.ts',content:'export function review() {}'},saved:true,created:true};
    host({type:'resourceContext',sessionId:'resource',resource:createdApi});`);
  assert.deepEqual(await evaluate(`['flow','undo','discard','save'].map(id => document.getElementById('resource-'+id).hidden)`), [false,false,true,true]);
  assert.deepEqual(await evaluate(`['flow','undo','discard','save'].map(id => document.getElementById('resource-'+id).checkVisibility())`),
    [true,true,false,false], 'only actions for a saved resource take up toolbar space');
  for (const [action, type] of [["flow","resourceFlow"],["undo","undoResource"]]) {
    await evaluate(`document.getElementById('resource-${action}').click();host({type:'resourceContext',sessionId:'resource',resource:createdApi});`);
    assert.equal(await evaluate("sent.at(-1).type"), type);
  }
  await evaluate(`host({type:'resourceContext',sessionId:'resource',resource:{...createdApi,draft:{name:'docs.review',content:'revised'}}});
    document.getElementById('resource-discard').click();host({type:'resourceContext',sessionId:'resource',resource});`);
  assert.equal(await evaluate("sent.at(-1).type"), "discardResource");
  const artifacts = resolve(".tmp-tb/resource-ui"); await mkdir(artifacts, { recursive: true });
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send("Input.insertText", { text: "Refine this resource" });
  const appearances = [["api", "symbol-method"], ["mcp", "plug"], ["rule", "law"], ["skill", "book"]];
  for (const [name, themeClass, background, foreground, accent] of [
    ["dark", "vscode-dark", "#181818", "#ddd", "#66aaff"],
    ["light", "vscode-light", "#fff", "#222", "#005fcc"],
    ["contrast", "vscode-high-contrast", "#000", "#fff", "#ff0"],
    ["contrast-light", "vscode-high-contrast-light", "#fff", "#000", "#005fcc"]
  ]) {
    await evaluate(`document.body.className=${JSON.stringify(themeClass)};document.documentElement.style.cssText=${JSON.stringify(`--vscode-font-family:Segoe UI,sans-serif;--vscode-font-size:13px;--vscode-editor-background:${background};--vscode-editor-foreground:${foreground};--vscode-sideBar-background:${background};--vscode-foreground:${foreground};--vscode-input-background:${background};--vscode-input-foreground:${foreground};--vscode-descriptionForeground:${foreground};--vscode-widget-border:${foreground};--vscode-menu-background:${background};--vscode-focusBorder:${accent};--vscode-button-background:${accent};--vscode-button-foreground:${background}`)}`);
    const colors = new Set();
    const disabledFills = new Set();
    for (const [type, icon] of appearances) {
      await send("Emulation.setDeviceMetricsOverride", { width: 760, height: 800, deviceScaleFactor: 1, mobile: false });
      await evaluate(`resource={type:${JSON.stringify(type)},scope:'project',target:{name:'example',path:'example.md',content:'Original'}};host({type:'resourceContext',sessionId:'resource',resource});`);
      disabledFills.add(await evaluate(`getComputedStyle(document.getElementById('resource-save')).backgroundColor`));
      await evaluate(`resource.draft={name:'example',content:'Revised'};host({type:'resourceContext',sessionId:'resource',resource});`);
      const appearance = await evaluate(`({
        label:getComputedStyle(document.getElementById('mode-control')).color,
        save:getComputedStyle(document.getElementById('resource-save')).backgroundColor,
        send:getComputedStyle(document.getElementById('run')).backgroundColor,
        target:getComputedStyle(document.getElementById('resource-target')).color,
        text:getComputedStyle(document.body).color,
        icon:document.getElementById('mode-control-icon').className,
        targetIcon:document.querySelector('#resource-target > i').className,
        mode:document.getElementById('input-section').dataset.mode
      })`);
      assert.equal(appearance.mode, "resource");
      assert.equal(appearance.icon, `codicon codicon-${icon}`);
      assert.equal(appearance.targetIcon, appearance.icon);
      assert.equal(appearance.save, appearance.send, `${name}/${type} action colors agree`);
      assert.equal(appearance.target, appearance.text, "Resource name stays neutral");
      if (!name.startsWith("contrast")) assert.equal(appearance.label, appearance.save);
      colors.add(appearance.label);
      await evaluate(`document.getElementById('mode-control').click()`);
      const items = await evaluate(`Array.from(document.querySelectorAll('#mode-menu button')).map(button=>({icon:button.querySelector('i').className,color:getComputedStyle(button).color,selected:button.getAttribute('aria-checked'),background:getComputedStyle(button).backgroundColor}))`);
      assert.deepEqual(items.map(item=>item.icon), appearances.map(([,glyph])=>`codicon codicon-${glyph}`));
      assert.equal(new Set(items.map(item=>item.color)).size, name.startsWith("contrast") ? 1 : appearances.length, `${name}: menu colors`);
      assert.equal(items.find(item=>item.selected==='true').color, appearance.label);
      await evaluate(`document.querySelector('#mode-menu button[data-resource-type="${type}"]').focus()`);
      assert.equal(await evaluate(`getComputedStyle(document.activeElement).color`), appearance.label);
      if (name.startsWith("contrast")) assert.equal(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), "solid");
      await new Promise(done => setTimeout(done, 80));
      const screenshot = await send("Page.captureScreenshot"); await writeFile(join(artifacts, `${name}-${type}.png`), Buffer.from(screenshot.data, "base64"));
      await key("Escape", 27);
      await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
      await new Promise(done => setTimeout(done, 80));
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, `${name}/${type} overflow`);
    }
    assert.equal(colors.size, name.startsWith("contrast") ? 1 : appearances.length, `${name}: resource palette`);
    assert.equal(disabledFills.size, 1, `${name}: disabled saves stay neutral`);
    const screenshot = await send("Page.captureScreenshot"); await writeFile(join(artifacts, `${name}.png`), Buffer.from(screenshot.data, "base64"));
  }
  // Skills tree, slash completion, Describe | Import, AI report and narrow layout.
  const skills = [
    { id: "demo", title: "Demo", description: "Example skill", packId: "demo", packName: "Demo tools", commandIds: ["demo-review"] },
    { id: "demo-review", title: "Review", description: "Review a change", packId: "demo", packName: "Demo tools", commandIds: [] }
  ];
  const skillCommands = [{ id: "demo-review", title: "Review", description: "Review a change", skillId: "demo", packId: "demo", packName: "Demo tools", syntax: "/demo-review" }];
  await evaluate(`state={...state,skills:${JSON.stringify(skills)},skillCommands:${JSON.stringify(skillCommands)},skillsEnabled:true};host({type:'state',state});activate('chat');`);
  assert.equal(await evaluate(`document.getElementById('skills-menu-shell').hidden`), false);
  assert.equal(await evaluate(`document.getElementById('skills-control-value').textContent`), "No skills");
  await evaluate(`document.getElementById('skills-control').click()`);
  assert.equal(await evaluate(`document.querySelector('#skills-menu .composer-skill-pack').getAttribute('aria-checked')`), "false");
  assert.equal(await evaluate(`document.querySelector('#skills-menu').textContent.includes('Review')`), true);
  await evaluate(`document.querySelector('#skills-menu .composer-skill-pack').click()`);
  assert.deepEqual(await evaluate(`sent.filter(x=>x.type==='agentSelection').at(-1).selection.skills`), ["demo", "demo-review"]);
  await evaluate(`host({type:'conversations',sessions,activeId:'chat',selection:{...selection,mode:'agent',skills:['demo']},planStatus:'new',hostInitiated:true})`);
  assert.equal(await evaluate(`document.querySelector('#skills-menu .composer-skill-pack').getAttribute('aria-checked')`), "mixed");
  // A lone skill reads as its own title; the pack name appears only for a multi-skill selection.
  assert.equal(await evaluate(`document.getElementById('skills-control-value').textContent`), "Demo");
  await evaluate(`Array.from(document.querySelectorAll('#skills-menu .composer-skill-option')).find(button=>button.textContent.includes('Review')).click()`);
  assert.deepEqual(await evaluate(`sent.filter(x=>x.type==='agentSelection').at(-1).selection.skills`), ["demo", "demo-review"]);
  await evaluate(`host({type:'conversations',sessions,activeId:'chat',selection:{...selection,mode:'agent',skills:['demo','demo-review']},planStatus:'new',hostInitiated:true});document.getElementById('skills-control').click()`);
  assert.equal(await evaluate(`document.querySelector('#skills-menu .composer-skill-pack').getAttribute('aria-checked')`), "true");

  // Slash completion only offers a command whose skill is selected.
  await evaluate(`document.body.click()`);
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await new Promise(done => setTimeout(done, 80));
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", windowsVirtualKeyCode: 8 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "/", code: "Slash", windowsVirtualKeyCode: 191, text: "/" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "/", code: "Slash", windowsVirtualKeyCode: 191 });
  await evaluate(`host({type:'triggerSuggest'})`);
  await new Promise(done => setTimeout(done, 350));
  const slashRows = await evaluate(`Array.from(document.querySelectorAll('.suggest-widget .monaco-list-row')).map(row=>row.textContent)`);
  assert.equal(slashRows.some((row) => row.includes("/demo-review")), true, `slash suggestions: ${JSON.stringify(slashRows)}`);
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", windowsVirtualKeyCode: 8 });

  // Describe | Import is available only for a pristine new Skill.
  await evaluate(`resource={type:'skill',scope:'project'};activate('resource');`);
  assert.equal(await evaluate(`document.getElementById('resource-source-toggle').hidden`), false);
  assert.deepEqual(await evaluate(`(() => {
    const group=document.getElementById('resource-source-toggle');
    return [group.getAttribute('role'),group.getAttribute('aria-label'),[...group.children].map(tab=>[tab.textContent,tab.getAttribute('role'),tab.getAttribute('aria-selected')])];
  })()`), ["tablist", "Skill creation mode", [["Describe", "tab", "true"], ["Import", "tab", "false"]]]);
  assert.equal(await evaluate(`document.getElementById('resource-source-describe').getAttribute('aria-selected')`), "true");
  // Earlier appearance checks intentionally leave text in this conversation.
  await evaluate(`new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))`);
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await key("Backspace", 8);
  // Monaco paints the placeholder on a later frame, so wait for the text instead of a fixed delay.
  const skillPlaceholder = `document.querySelector('.monaco-editor .editorPlaceholder')?.textContent`;
  for (let attempt = 0; attempt < 40 && await evaluate(skillPlaceholder) !== "Describe the Skill to create…"; attempt++) await new Promise(done => setTimeout(done, 50));
  assert.equal(await evaluate(skillPlaceholder), "Describe the Skill to create…");
  await evaluate(`document.getElementById('resource-source-import').focus()`);
  await key("Enter", 13);
  assert.equal(await evaluate(`document.activeElement.matches('#code-editor textarea')`), true);
  assert.equal(await evaluate(`document.getElementById('resource-source-import').getAttribute('aria-selected')`), "true");
  assert.equal(await evaluate(`document.getElementById('resource-source-describe').getAttribute('aria-selected')`), "false");
  assert.equal(await evaluate(`document.querySelector('.monaco-editor .editorPlaceholder')?.textContent`), "Paste a GitHub URL");
  assert.equal(await evaluate(`getComputedStyle(document.getElementById('attach-files')).display`), "none");
  assert.equal(await evaluate(`document.getElementById('run').disabled`), true);
  assert.equal(await evaluate(`document.querySelector('#code-editor textarea').focus() || true`), true);
  await send("Input.insertText", { text: "not a URL" });
  await new Promise(done => setTimeout(done, 80));
  assert.equal(await evaluate(`document.getElementById('run').disabled`), true);
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", windowsVirtualKeyCode: 8 });
  await send("Input.insertText", { text: "https://github.com/acme/demo" });
  await new Promise(done => setTimeout(done, 80));
  assert.equal(await evaluate(`document.getElementById('run').disabled`), false);
  assert.equal(await evaluate(`document.getElementById('run').title`), "Import");
  await evaluate(`document.getElementById('run').click()`);
  assert.deepEqual(await evaluate(`sent.filter(x=>x.type==='executeInput').at(-1)`), { type: "executeInput", mode: "ask", source: "https://github.com/acme/demo", resourceSource: "import" });

  // A draft hides the choice, and returning to a pristine Skill resets it to Describe.
  await evaluate(`host({type:'resourceContext',sessionId:'resource',resource:{type:'skill',scope:'project',draft:{name:'demo',content:'# Demo'}}})`);
  assert.equal(await evaluate(`document.getElementById('resource-source-toggle').hidden`), true);
  await evaluate(`host({type:'resourceContext',sessionId:'resource',resource:{type:'skill',scope:'project'}})`);
  assert.equal(await evaluate(`document.getElementById('resource-source-toggle').hidden`), false);
  assert.equal(await evaluate(`document.getElementById('resource-source-describe').getAttribute('aria-selected')`), "true");

  // The imported report is rendered before the Draft blocks.
  const report = "# demo skill pack\n\nDiscovery: AI-assisted selection\n\nDraft files:\n- skills/demo/SKILL.md";
  await evaluate(`host({type:'executing',sessionId:'resource',value:true,turnId:'import-ai',source:'https://github.com/acme/demo',startedAt:Date.now(),mode:'ask'})`);
  await evaluate(`host({type:'execution',sessionId:'resource',turnId:'import-ai',response:{kind:'workflow',executions:[{invocation:{kind:'invocation',method:'ask',arguments:[],source:'chat'},method:{id:'ask',title:'Ask',kind:'command',source:'builtin'},durationMs:1,result:{kind:'ask',text:${JSON.stringify(report)}}}]}})`);
  await new Promise(done => setTimeout(done, 120));
  assert.equal(await evaluate(`document.getElementById('result').textContent.includes('Discovery: AI-assisted selection')`), true);
  assert.equal(await evaluate(`document.getElementById('result').textContent.includes('Draft files:')`), true);
  await evaluate(`host({type:'executing',sessionId:'resource',value:false,turnId:'import-ai'})`);

  // Untrusted workspaces disable Skills with a reason; Code and Resource hide them.
  await evaluate(`host({type:'state',state:{...state,skillsEnabled:false,skillsDisabledReason:'Skills require a trusted local workspace.'}});activate('chat');`);
  assert.equal(await evaluate(`document.getElementById('skills-control').disabled`), true);
  assert.equal(await evaluate(`document.getElementById('skills-control').title.includes('trusted')`), true);
  await evaluate(`host({type:'conversations',sessions,activeId:'chat',selection:{...selection,mode:'code'},planStatus:'new',hostInitiated:true})`);
  assert.equal(await evaluate(`document.getElementById('skills-menu-shell').hidden`), true);
  await evaluate(`host({type:'conversations',sessions,activeId:'resource',selection:{...selection,mode:'ask'},planStatus:'new',resource:{type:'skill',scope:'project'},hostInitiated:true})`);
  assert.equal(await evaluate(`document.getElementById('skills-menu-shell').hidden`), true);

  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await new Promise(done => setTimeout(done, 120));
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, "320 skills/import layout");
  assert.equal(await evaluate(`(()=>{const r=document.getElementById('resource-source-toggle').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;})()`), true);

  // Use the bundled sidebar entry and message routing for the entire MCP dialog lifetime.
  await evaluate(`host({type:'mcpAssistant',scope:'global'});
    window.mcpDialog=document.querySelector('dialog.mcp-assistant-dialog');
    window.mcpSubmit=mcpDialog.querySelector('.interaction-primary');
    mcpDialog.querySelector('textarea').value='Connect docs';mcpSubmit.click();
    window.generation=sent.at(-1).requestId;`);
  assert.equal(await evaluate("sent.at(-1).type"), "generateMcp");
  await evaluate(`host({type:'executing',sessionId:'resource',turnId:generation,value:true});
    host({type:'mcpGenerated',requestId:generation,server:{name:'docs',transport:'http',url:'https://example.test'}});
    host({type:'executing',sessionId:'resource',turnId:generation,value:false});`);
  assert.equal(await evaluate("mcpSubmit.textContent.trim()"), "Discover tools");
  await evaluate("mcpSubmit.click()");
  assert.equal(await evaluate("sent.at(-1).type"), "prepareMcp");
  await evaluate(`host({type:'mcpToolsDiscovered',requestId:sent.at(-1).requestId,tools:[{name:'read'},{name:'write'}]});
    mcpDialog.querySelector('[value=write]').click();mcpSubmit.click();
    window.create=sent.at(-1);`);
  assert.equal(await evaluate("!!mcpDialog.querySelector('.interaction-code-editor .monaco-editor')"), true);
  assert.deepEqual(await evaluate("[create.type,create.scope,create.selectedTools]"), ["createMcp","global",["read"]]);
  await evaluate(`host({type:'error',mcpRequestId:create.requestId,message:'Please retry'});`);
  assert.equal(await evaluate("mcpDialog.textContent.includes('Please retry') && !mcpSubmit.disabled"), true);
  await evaluate(`mcpSubmit.click();host({type:'mcpCreated',requestId:sent.at(-1).requestId,name:'docs'})`);
  assert.equal(await evaluate("mcpDialog.open"), false);
  assert.equal(await evaluate(`Promise.race([
    Promise.allSettled(mcpDialog.getAnimations().map(animation => animation.finished)).then(() => !mcpDialog.isConnected),
    new Promise(resolve => setTimeout(() => resolve(false), 3000))
  ])`), true, "MCP dialog is removed after closing");
  assert.deepEqual(await evaluate(`uiErrors`), []);
  console.log("PASS: resource tab entry, resource types and palettes, save destinations, shared composer, stop, scoped diff/apply, tab isolation, save failure/retry, retained saved tab, synchronized action colors, neutral disabled actions, keyboard focus, pack tree with tri-state skills, selected-only slash completion, Describe/Import URL gating and resourceSource, AI report before Draft, hidden/disabled states, 320 px import layout, narrow dark/light/high-contrast themes. Screenshots: .tmp-tb/resource-ui");
} finally {
  server.close();
  try { await shutdown?.(); } catch {}
  socket?.close(); browser.kill();
  await new Promise((done) => setTimeout(done, 300));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => console.warn(`Temporary browser profile cleanup: ${error.message}`));
}
