import { readFile, writeFile, mkdtemp, rm, access, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readSidebarBody, startLab } from "./monaco-ref-lab/serve.mjs";

const candidates = [process.env.DEXT_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].filter(Boolean);
let executable;
for (const candidate of candidates) { try { await access(candidate); executable = candidate; break; } catch {} }
if (!executable) throw new Error("Set DEXT_BROWSER to a Chromium/Edge executable.");
const {server,url}=await startLab();
const profile = await mkdtemp(join(tmpdir(), "dext-resource-ui-"));
const browser = spawn(executable, ["--headless=new", "--disable-extensions", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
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
    window.resource={type:'api',scope:'project',target:{name:'review',path:'review.ts',content:'export function review() {}'}};
    window.sessions=[{id:'chat',title:'Conversation',updatedAt:1,turnCount:0,pinned:false,running:false},{id:'resource',title:'New resource',updatedAt:1,turnCount:0,pinned:false,running:false}];
    window.activate=(id)=>{
      const r=id==='resource'?resource:undefined;
      host({type:'conversations',sessions,activeId:id,selection:{...selection,mode:r?'ask':'agent'},planStatus:'new',resource:r,hostInitiated:true});
      host({type:'outputSession',session:{id,createdAt:1,updatedAt:1,turns:[]},hostInitiated:true});
    };activate('chat');`);
  assert.equal(await evaluate(`document.getElementById('resource-toolbar').hidden`), true);
  assert.equal(await evaluate(`document.getElementById('create-resource')===null`), true);
  await evaluate(`activate('resource')`);
  assert.equal(await evaluate(`document.getElementById('resource-toolbar').hidden`), false);
  assert.equal(await evaluate(`document.querySelector('dialog[open]')===null`), true);
  assert.equal(await evaluate(`document.getElementById('mode-control-value').textContent`), "API");
  assert.equal(await evaluate(`document.getElementById('permission-control-value').textContent`), "Project");
  assert.equal(await evaluate(`document.getElementById('resource-save').disabled`), true);
  await evaluate(`document.getElementById('mode-control').click()`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#mode-menu button span')).map(x=>x.textContent)`), ["API", "MCP", "Rule", "Skill"]);
  await key("Escape", 27);
  await evaluate(`resource={type:'api',scope:'project',target:{name:'review',path:'review.ts',content:'export function review() {}'}};host({type:'resourceContext',sessionId:'resource',resource});`);
  await evaluate(`document.getElementById('permission-control').click()`);
  assert.equal(await evaluate(`document.getElementById('permission-menu').textContent.includes('C:/project/.dext/api')`), true);
  await key("Escape", 27);
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send("Input.insertText", { text: "Revise the existing API" });
  await new Promise(done => setTimeout(done, 100));
  assert.equal(await evaluate(`document.getElementById('run').disabled`), false);
  await evaluate(`document.getElementById('run').click()`);
  assert.deepEqual(await evaluate(`sent.filter(x=>x.type==='executeInput').at(-1)`), {type:"executeInput",mode:"ask",source:"Revise the existing API"});
  await evaluate(`host({type:'executing',sessionId:'resource',value:true,turnId:'one',source:'Revise the existing API',startedAt:Date.now(),mode:'ask'})`);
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
  const themes = [
    ["dark", "vscode-dark", "#181818", "#ddd", "#66aaff"],
    ["light", "vscode-light", "#fff", "#222", "#005fcc"],
    ["contrast", "vscode-high-contrast", "#000", "#fff", "#ff0"],
    ["contrast-light", "vscode-high-contrast-light", "#fff", "#000", "#005fcc"]
  ];
  async function setTheme([, themeClass, background, foreground, accent]) {
    await evaluate(`document.body.className=${JSON.stringify(themeClass)};document.documentElement.style.cssText=${JSON.stringify(`--vscode-font-family:Segoe UI,sans-serif;--vscode-font-size:13px;--vscode-editor-background:${background};--vscode-editor-foreground:${foreground};--vscode-sideBar-background:${background};--vscode-foreground:${foreground};--vscode-input-background:${background};--vscode-input-foreground:${foreground};--vscode-descriptionForeground:${foreground};--vscode-widget-border:${foreground};--vscode-menu-background:${background};--vscode-focusBorder:${accent};--vscode-button-background:${accent};--vscode-button-foreground:${background}`)}`);
  }
  async function settleActionColors() {
    await evaluate(`(async () => {
      const effects = ["resource-save","run","mode-control"].flatMap(id => {
        const control = document.getElementById(id);
        getComputedStyle(control).backgroundColor;
        return control.getAnimations();
      });
      let timeout;
      try {
        await Promise.race([Promise.allSettled(effects.map(effect => effect.finished)),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Action colors did not settle")), 1500); })]);
      } finally { clearTimeout(timeout); }
    })()`);
  }
  for (const theme of themes) {
    const [name] = theme;
    await setTheme(theme);
    const colors = new Set();
    const disabledFills = new Set();
    for (const [type, icon] of appearances) {
      await send("Emulation.setDeviceMetricsOverride", { width: 760, height: 800, deviceScaleFactor: 1, mobile: false });
      await evaluate(`resource={type:${JSON.stringify(type)},scope:'project',target:{name:'example',path:'example.md',content:'Original'}};host({type:'resourceContext',sessionId:'resource',resource});`);
      await settleActionColors();
      disabledFills.add(await evaluate(`getComputedStyle(document.getElementById('resource-save')).backgroundColor`));
      await evaluate(`resource.draft={name:'example',content:'Revised'};host({type:'resourceContext',sessionId:'resource',resource});`);
      await settleActionColors();
      const feedback = await evaluate(`(() => {
        const apply = document.getElementById('resource-save');
        const undo = document.getElementById('resource-undo');
        // A detached clone can be mounted and activated without dispatching a real save.
        const probe = apply.cloneNode(true);
        probe.removeAttribute("id");
        apply.after(probe);
        let activations = 0;
        probe.onclick = () => activations++;
        probe.click();
        const result = [apply.dataset.feedback, undo.dataset.feedback, activations,
          probe.getAnimations({subtree:true}).filter(a => a.id === "dext-ripple").length];
        probe.remove();
        return result;
      })()`);
      assert.deepEqual(feedback, ["action","compact",1,name.startsWith("contrast") ? 0 : 1], "dynamic resource actions use shared feedback");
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
  // Skills tree, slash completion, creation form, AI report and narrow layout.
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

  // Exercise the built-in form and its real change/action handlers without running a workflow.
  const formPreview = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { requestResourceCreation } from "./src/features/resources/presentation/resourceCreateForm.ts";
      import { openLiveRequest } from "./src/shared/ui/rendering/liveUiRequest.ts";
      import { createResourceCode } from "./src/features/resources/contracts/resourceSession.ts";
      window.createSource = input => createResourceCode("skill", "project", input);
      import { requestApiRefactor } from "./src/features/resources/presentation/resourceRefactorForm.ts";
      import { renderResourceDraftProgress } from "./src/features/resources/presentation/resourceDraftProgress.ts";
      const requests = new Map();
      window.replyResource = m => requests.get(m.requestId)?.respond(m.response, m.revision);
      const formHost = { open(form, handlers, signal) {
        const turnId = window.actionTurn ?? (form.title === "Create resource" ? "create" : "refactor");
        const requestId = "resource-form-" + requests.size;
        const request = openLiveRequest({ form, status: "waiting" }, handlers, signal, state => {
          const uiInteraction = { sessionId: "creating", turnId, requestId, ...state };
          queueMicrotask(() => host({ type: "agentEvent", sessionId: "creating", event: { phase: "input", text: "", uiInteraction } }));
        }, () => {});
        requests.set(requestId, request);
        request.start();
        return request.handle;
      } };
      import { editResourceForm, deleteResourceForm, sharedFormatForm } from "./src/features/resources/presentation/resourceActionForms.ts";
      import { showUi } from "./src/shared/ui/api/interactionUi.ts";
      import { chooseMany, chooseOne, exportPreview, patchForm } from "./src/features/conversations/presentation/operationForms.ts";
      import { scriptForm, upgradeForm } from "./src/features/resources/presentation/skillPackForms.ts";
      window.startAction = action => {
        const metadata = { ui: formHost };
        if (action === "server") return chooseOne(metadata, "Verify MCP server", "Server",
          [{ value:"docs",label:"docs" },{ value:"workspace",label:"workspace" }]);
        if (action === "select") return chooseMany(metadata, "Select fixes", [
          { label:"Cannot find name 'readScope'.",description:"src/features/conversations/presentation/operationResults.ts:42:8" },
          { label:"Parameter is unused.",description:"src/app/operations/history/export.ts:13:4" }
        ], item => item, "Generate patch");
        return showUi(formHost, ({
          patch: patchForm([{uri:"file:///workspace/src/features/conversations/presentation/operationResults.ts",before:"const limit = 0;",after:"const limit = 50;"}], uri => uri.slice("file:///workspace/".length)),
          upgrade: upgradeForm([{id:"demo",scope:"project",from:"1.0",to:"1.1",commitFrom:"abc123",commitTo:"def456",
            detail:"Added Skills: review.\\n+ skills/review/SKILL.md\\n~ skills/demo/SKILL.md\\nLocal edits inside these directories are replaced.\\n\\nMoved to Trash:\\n/workspace/.dext/skills/demo"}]),
          install: scriptForm("demo · project", "/workspace/project with spaces/.dext/skill-packs/demo/install.mjs", "/workspace/project with spaces"),
          preview: exportPreview("Review changes · 1 turn", "## Changes\\n\\n**Updated** the preview.\\n\\n- Review the patch\\n- Check the tests"),
          edit: editResourceForm({ scope:"project", type:"rule", path:"review.md" }, "Check the public API."),
          remove: deleteResourceForm("Skill pack demo", "global", ["skills/demo", "skills/review", "skill-packs/demo"], ["demo", "review"]),
          format: sharedFormatForm("project", ["dev/cases.ts"], ["dev/shared/review/formatDiagnosticLocations.ts"], ["dev/cases.ts","dev/review.ts"])
        })[action]);
      };
      window.cancelAction = () => requests.get("resource-form-" + (requests.size - 1)).respond({kind:"ui", type:"form", status:"cancelled", answers:{}}, 0);
      import { withProgress } from "./src/features/conversations/presentation/operationProgress.ts";
      window.startProgress = (resource, turnId) => {
        const publish = node => {
          const response = { invocation: {kind:"invocation",method:"ui.render",arguments:[],source:"code"},
            method:{id:"ui.render",title:"Render UI",kind:"command",source:"builtin"}, result:{kind:"view",nodes:[node]}, durationMs:0 };
          window.lastDisplay = response;
          host({type:"display",sessionId:"creating",turnId,index:0,step:{method:"ui.render",state:"success",response}});
        };
        if (resource.repair || resource.summary) {
          let advance, finish;
          const title = resource.summary ? "Conversation summary" : "Fix diagnostics";
          const stages = resource.summary ? ["Summarize"] : ["Select", "Generate", "Review", "Recheck"];
          const closed = withProgress({ renderDisplay(node) { publish(node); return publish; } },
            title, stages,
            step => new Promise(done => { advance = step; finish = status => done({ status }); }));
          return { advance, finish, closed };
        }
        return renderResourceDraftProgress(node => { publish(node); return publish; }, resource, resource.refactor ? "Read API scope" : "Read resource guidance");
      };
      window.startCreateForm = input => requestResourceCreation(formHost, { type: "skill", scope: "project", input }, true);
      window.startRefactor = () => requestApiRefactor(formHost, { path: "dev/cases.ts", range: "namespace" }, true, undefined,
        async scope => {
          if (scope.path !== "dev/cases.ts") throw new Error("Select an existing API or module.");
          return { target: { path: scope.path, files: [{ path: "api/dev/cases/prepare.ts" }], selection: {
            readOnly: ["dev/shared/format.ts"], entries: [scope.path] } }, structure: { findings: [
              { path: "api/dev/cases/prepare.ts", issue: { function: "prepareTask", message: "89 lines.", suggestion: "Separate independent steps, keeping orchestration readable.", severity: "warning", rule: "long-function", line: 26 } },
              { path: "api/dev/cases.ts", issue: { function: "casePages", message: "6 parameters.", suggestion: "Group related inputs where it clarifies their purpose.", severity: "warning", rule: "many-parameters", line: 117 } }
            ] } };
        });
    ` }, bundle: true, write: false, format: "iife"
  });
  await evaluate(formPreview.outputFiles[0].text);
  await evaluate(`sessions.push({id:'creating',title:'Create',updatedAt:2,turnCount:0,pinned:false,running:false});
    host({type:'conversations',sessions,activeId:'creating',selection:{...selection,mode:'code'},planStatus:'new',hostInitiated:true});
    host({type:'outputSession',session:{id:'creating',createdAt:2,updatedAt:2,turns:[]},hostInitiated:true});
    host({type:'executing',sessionId:'creating',value:true,turnId:'create',mode:'code',source:createSource(),startedAt:Date.now()});
    window.createResult=startCreateForm();
    const push=sent.push.bind(sent);
    sent.push=(m)=>{if(m.type==='uiResponse') replyResource(m);return push(m);};
    window.createForm=()=>document.querySelector('form[aria-label="Create resource"]');`);
  const settle = async () => evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))");
  await settle();
  assert.equal(await evaluate("document.getElementById('mode-control-value').textContent"), "Code");
  assert.equal(await evaluate("createForm().textContent.includes('Description') && !!createForm().querySelector('textarea')"), true);
  assert.equal(await evaluate("createForm().querySelector('[type=submit]').disabled"), true);
  const selectType = "createForm().querySelector('[aria-label=\"Resource type\"][aria-haspopup=listbox]')";
  async function captureCreate(name, width) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 950, deviceScaleFactor: 1, mobile: false });
    await settle();
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth && createForm().scrollWidth<=createForm().clientWidth+1"), true, name);
    const { data } = await send("Page.captureScreenshot");
    await writeFile(join(artifacts, `create-${width}-${name}.png`), Buffer.from(data, "base64"));
  }
  await evaluate(`document.body.className='vscode-light';
    for (const [key,value] of Object.entries({foreground:'#282828',descriptionForeground:'#555',widgetBorder:'#d0d0d0',focusBorder:'#005fb8','button-background':'#005fb8','button-foreground':'#fff','input-background':'#f6f6f6','widget-border':'#ccc'}))
      document.documentElement.style.setProperty('--vscode-'+key,value);`);
  for (const width of [320, 1000]) await captureCreate("form", width);
  const fullscreen = "createForm().parentElement.querySelector('.interaction-fullscreen-toggle')";
  await evaluate(fullscreen + ".click()");
  for (const width of [320, 1000]) await captureCreate("expanded", width);
  await evaluate(fullscreen + ".click()");
  await evaluate(selectType + ".click()");
  for (const width of [320, 1000]) await captureCreate("options", width);
  await evaluate(`createForm().querySelector('.interaction-select-popup:popover-open [value=import]').click()`);
  await settle();
  assert.equal(await evaluate("createForm().querySelector('[type=submit]').textContent.trim()"), "Review import");
  await evaluate(`[...createForm().querySelectorAll('.interaction-field')].find(field=>field.textContent.includes('GitHub URL')).querySelector('textarea,input:not([type=hidden])').focus()`);
  await send("Input.insertText", { text: "example.test" });
  await settle();
  await evaluate("createForm().requestSubmit()");
  await settle();
  assert.ok(await evaluate("[...createForm().querySelectorAll('.interaction-field-error')].some(field=>field.textContent.trim())"));
  for (const width of [320, 1000]) await captureCreate("invalid-url", width);
  await key("Home", 36);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
  await send("Input.insertText", { text: "https://github.com/example/demo" });
  await settle();
  await evaluate("createForm().requestSubmit()");
  assert.deepEqual(await evaluate("Promise.race([createResult,new Promise(resolve=>setTimeout(()=>resolve('Form still open'),3000))])"), {
    type: "skill", scope: "project", input: "https://github.com/example/demo", importing: true
  });
  await evaluate(`host({type:'executing',sessionId:'creating',value:false,turnId:'create'});
    host({type:'outputSession',session:{id:'creating',createdAt:2,updatedAt:2,turns:[]},hostInitiated:true});
    const url = 'https://github.com/example/demo';
    host({type:'executing',sessionId:'creating',value:true,turnId:'create',mode:'code',source:createSource(url),startedAt:Date.now()});
    window.createResult=startCreateForm(url);void 0`);
  await settle();
  assert.equal(await evaluate("createForm().querySelector('[type=submit]').textContent.trim()"), "Review import");
  assert.equal(await evaluate("createForm().querySelector('[type=submit]').disabled"), false);
  for (const [width, theme] of [[320, 0], [520, 2], [1000, 1]]) {
    await setTheme(themes[theme]);
    await captureCreate("import-prefilled", width);
  }
  await evaluate("createForm().requestSubmit()");
  assert.deepEqual(await evaluate("Promise.race([createResult,new Promise(resolve=>setTimeout(()=>resolve('Form still open'),3000))])"), {
    type: "skill", scope: "project", input: "https://github.com/example/demo", importing: true
  });
  await captureProgress("create", "creating-skill", { type: "skill", scope: "project" }, "Generate draft", 0, "Creating Skill");
  await evaluate(`progress.advance("Check draft", 0); progress.finish("completed")`);
  await settle();
  assert.ok(await evaluate("document.querySelector('[data-turn-id=create] [data-card]').textContent.includes('Skill draft ready')"));
  await evaluate(`host({type:'executing',sessionId:'creating',value:false,turnId:'create'});
    host({type:'executing',sessionId:'creating',value:true,turnId:'refactor',mode:'code',source:'import { api } from "dext";\\nawait api.refactor({ path: "dev/cases.ts", range: "namespace" });',startedAt:Date.now()});
    window.refactorResult=startRefactor();window.refactorForm=title=>document.querySelector('form[aria-label="'+title+'"]');`);
  await settle();
  const scopeForm = "refactorForm('Refactor API')";
  const reviewForm = "refactorForm('Review refactor')";
  async function captureResourceState(name, selector, verify) {
    const layouts = name.startsWith("action-") ? [320,520,1000].flatMap(width => [0,1,2].map(theme => [width,theme]))
      : [[320, 0], [1000, 0], [520, 2], [1000, 1]];
    for (const [width, theme] of layouts) {
      await setTheme(themes[theme]);
      await evaluate(`document.body.dataset.dextTheme=${JSON.stringify(theme === 2 ? "auto" : themes[theme][0])}`);
      await send("Emulation.setDeviceMetricsOverride", { width, height: 960, deviceScaleFactor: 1, mobile: false });
      await settle();
      await evaluate(selector + ".scrollIntoView({block:'center'})");
      const dimensions = await evaluate(`(()=>{const el=${selector};const box=el.getBoundingClientRect();return [box.width,el.scrollWidth,el.clientWidth,document.documentElement.scrollWidth]})()`);
      assert.ok(dimensions[0] > 0 && dimensions[1] <= dimensions[2] + 1 && dimensions[3] <= width, name + " " + width + " " + dimensions);
      if (verify) await verify(theme);
      await writeFile(join(artifacts, `${name}-${width}${theme === 1 ? "-light" : theme === 2 ? "-hc" : ""}.png`), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
    }
  }
  await captureResourceState("refactor-scope", scopeForm);
  const pathInput = "[..." + scopeForm + ".querySelectorAll('.interaction-field')].find(field=>field.textContent.includes('Module path')).querySelector('textarea,input:not([type=hidden])')";
  async function submitPath(value) {
    await evaluate(pathInput + ".focus();" + pathInput + ".select()");
    await send("Input.insertText", { text: value });
    await settle();
    await evaluate(scopeForm + ".requestSubmit()");
    await settle();
  }
  await submitPath("missing.ts");
  await settle();
  assert.ok(await evaluate(scopeForm + ".textContent.includes('Select an existing API or module.')"));
  await captureResourceState("refactor-invalid-path", scopeForm);
  await submitPath("dev/cases.ts");
  await settle();
  assert.ok(await evaluate(reviewForm + ".textContent.includes('api/dev/cases/prepare.ts:L26')"));
  await captureResourceState("refactor-review", reviewForm);
  await evaluate(reviewForm + ".querySelector('details summary').click()");
  await captureResourceState("refactor-files-expanded", reviewForm);
  await evaluate(reviewForm + ".querySelector('input[type=checkbox]').click();" + reviewForm + ".requestSubmit()");
  const selectionResult = await evaluate("Promise.race([refactorResult,new Promise(resolve=>setTimeout(()=>resolve(null),3000))])");
  assert.ok(selectionResult?.input.includes("casePages") && !selectionResult.input.includes("prepareTask"), "Only selected findings enter the draft request");

  async function captureProgress(turnId, name, resource, stage, attempt, heading) {
    await evaluate(`document.querySelector('#code-editor textarea').focus();
      window.progressFocus=document.activeElement;
      window.progress=startProgress(${JSON.stringify(resource)}, ${JSON.stringify(turnId)}); progress.advance(${JSON.stringify(stage)},${attempt})`);
    await settle();
    const panel = `document.querySelector('[data-turn-id=${turnId}] [data-card]')`;
    assert.ok(await evaluate(panel + ".textContent.includes(" + JSON.stringify(heading) + ")"));
    assert.ok(await evaluate("document.activeElement === progressFocus"), "read-only progress preserves input focus");
    assert.equal(await evaluate(`document.querySelector('form[aria-label="${heading}"]') === null`), true);
    const colors = async theme => {
      const actual = await evaluate(`(()=>{
        const panel=${panel}, active=panel.querySelector('li[data-status=in_progress] .step-marker');
        const color=selector=>getComputedStyle(panel.querySelector(selector)).color;
        const probe=document.createElement('span');
        panel.append(probe);
        const token=name=>{probe.style.color='var(--dext-ui-'+name+')';return getComputedStyle(probe).color};
        const info=token('info'),success=token('success');
        probe.remove();
        return { info, success, active:getComputedStyle(active).backgroundColor, badge:color('[data-ui=badge]'),
          done:color('li[data-status=completed] .step-marker'), pending:color('li[data-status=pending] .step-marker') };
      })()`);
      assert.equal(actual.active, actual.info, "current marker uses the theme info color");
      assert.equal(actual.badge, actual.info, "current task badge uses the theme info color");
      assert.equal(actual.done, actual.success, "completed marker uses the theme success color");
      if (theme !== 2) assert.equal(new Set([actual.active, actual.done, actual.pending]).size, 3, "active, complete and pending are distinct");
    };
    await captureResourceState(name, panel, colors);
  }
  const refactorResource = { type: "api", scope: "project", refactor: "single", target: { path: "dev/cases.ts" } };
  await captureProgress("refactor", "refactor-repair", refactorResource, "Generate draft", 1, "Refactoring API");
  await evaluate(`{
    progress.advance("Check draft", 2);
    progress.finish("failed", "api/dev/cases.ts · The public entry signature changed.");
  }`);
  await settle();
  const failureCard = "document.querySelector('[data-turn-id=refactor] [data-card]')";
  assert.ok(await evaluate(failureCard + ".textContent.includes('The public entry signature changed.')"));
  await captureResourceState("refactor-failed", failureCard);
  await evaluate(`host({type:'executing',sessionId:'creating',value:false,turnId:'refactor'})`);

  await evaluate("host({type:'executing',sessionId:'creating',value:true,turnId:'repair',mode:'code',source:'await problems.fix({echo:true})',startedAt:Date.now()})");
  await captureProgress("repair", "action-progress", { repair:true }, 1, false, "Fix diagnostics");
  await evaluate("progress.advance(3);progress.finish('partial');progress.closed");
  const finished = "document.querySelector('[data-turn-id=repair] [data-card]')";
  await captureResourceState("action-progress-partial", finished, async () => {
    assert.equal(await evaluate(finished + ".querySelector('[data-ui=badge][data-status=blocked]')?.textContent"), "Partially completed");
    assert.equal(await evaluate(finished + ".querySelector('[data-status=in_progress]') === null"), true);
  });
  await evaluate("host({type:'executing',sessionId:'creating',value:false,turnId:'repair'})");
  const operations = { remove: "api.delete", server: "api.verify", select: "problems.fix", patch: "review.fix", upgrade: "skills.upgrade", install: "skills.install",
    partial: "problems.fix", diagnostics: "problems.list", review: "review.collect", preview: "history.export",
    changes: "history.changes", history: "history.list", packs: "skills.upgrade", script: "skills.update",
    installed: "skills.list", conflict: "review.fix", saved: "history.export", resources: "api.list", checked: "skills.check" };
  for (const action of ["edit", "remove", "format", "server", "select", "patch", "upgrade", "install", "preview"]) {
    await evaluate(`host({type:'executing',sessionId:'creating',value:true,turnId:'${action}',mode:'code',source:'await ${operations[action] ?? "api." + action}({...})',startedAt:Date.now()});
      window.actionTurn='${action}'; window.actionResult=startAction(actionTurn);void 0`);
    await settle();
    const form = `document.querySelector('[data-turn-id=${action}] form[aria-label]')`;
    if (action === "format") await evaluate(form + ".querySelector('details summary').click()");
    if (action === "preview") assert.equal(await evaluate(form + ".querySelector('.markdown-body strong').textContent"), "Updated");
    await captureResourceState("action-" + action, form, async () => {
      if (action !== "patch") return;
      const path = form + ".querySelector('.diff-header strong')";
      assert.equal(await evaluate(path + ".textContent"), "src/features/conversations/presentation/operationResults.ts");
      assert.ok(await evaluate(path + ".scrollWidth <= " + path + ".clientWidth + 1"), "Diff path wraps without clipping");
    });
    assert.ok(await evaluate(form + ".querySelector('button:not([disabled])').tabIndex >= 0"));
    await evaluate("cancelAction()");
    await settle();
    const outcome = await evaluate("Promise.race([actionResult.then(value=>value?.status ?? 'no selection'),new Promise(done=>setTimeout(()=>done(null),3000))])");
    assert.equal(outcome, action === "server" || action === "select" ? "no selection" : "cancelled");
    await evaluate(`host({type:'executing',sessionId:'creating',value:false,turnId:'${action}'})`);
  }
  const issues = Array.from({length:11}, (_, i) => ({path:"dev/cases.ts", line:i+26, rule:"long-function", severity:"warning",
    function:"prepareTask" + i, message:"89 lines.", suggestion:"Separate independent steps, keeping orchestration readable."}));
  const longPath = "src/features/conversations/presentation/operationResults.ts";
  const diagnostics = issues.map((issue, i) => ({ id: String(i), path: longPath, line: issue.line, column: 5,
    endLine: issue.line, endColumn: 20, severity: i === 10 ? "error" : "warning", source: "ts", code: "2304",
    message: "Cannot find name '" + issue.function + "'." }));
  for (const [method, result] of [
    ["check", {kind:"apiCheck",scope:"project",checked:["dev/cases.ts"],unavailable:["dev/unreadable.ts"],issues}],
    ["verify", {kind:"apiVerify",type:"mcp",target:"docs",status:"failed",durationMs:803,diagnostics:"timeout · Check server availability."}],
    ["partial", {kind:"problemsFix",status:"partial",selected:["a","b"],files:[longPath],remaining:["a"],
      message:"Applied 1 change to 1 file.",added:[],resolved:["b"],unverified:[]}],
    ["diagnostics", {kind:"problemsList",items:diagnostics,total:11,truncated:false}],
    ["review", {kind:"reviewCollect",status:"completed",items:[{id:"1",path:longPath,lines:"23–27",side:"modified",text:"Keep the selected result visible after refreshing.",snapshot:"private snapshot"}]}],
    ["packs", {kind:"skillsUpgrade",status:"partial",updateAvailable:false,items:[
      {id:"tools",scope:"global",from:"v1",to:"v2",status:"updated",detail:"Added one Skill."},
      {id:"review",scope:"project",from:"v1",to:"",status:"failed",detail:"No GitHub source."},
      {id:"docs",scope:"project",from:"v2",to:"v3",status:"skipped",detail:"Local changes will be replaced."}
    ]}],
    ["script", {kind:"skillsUpdate",status:"unverified",pack:"review",scope:"project",output:""}],
    ["history", {kind:"historyList",total:27,offset:10,items:["Review changes","Summarize API diagnostics"].map((title,i) =>
      ({id:"session-"+i,title,archived:false,turnCount:i+2,updatedAt:1800000000000}))}],
    ["changes", {kind:"historyChanges",sessionId:"session-1",status:"completed",items:[true,false].map((available,i) =>
      ({sessionId:"session-1",turnId:"turn-"+i,available,path:longPath,reason:i ? "Refine the file labels." : "Group diagnostic counts."}))}],
    ["flow", {kind:"apiFlow",scope:"project",entry:"check",path:"demo/check.ts",status:"available",functions:[
      {name:"check",line:8,exported:true,calls:["read","validate"],apiCalls:["ask L12"]},
      {name:"read",line:15,exported:false,calls:[],apiCalls:[]}
    ]}],
    ["conflict", {kind:"reviewFix",status:"conflict",message:"Selection changed after preview.",selected:["1"],remaining:["1"],files:[]}],
    ["installed", {kind:"skillsList",items:[
      {id:"tools",name:"tools",version:"1.1",scope:"global",upgrade:true,install:true,update:true},
      {id:"preview",name:"Review assistant",version:"0.2",scope:"project",upgrade:false,install:false,update:false}
    ]}],
    ["checked", {kind:"skillsCheck",status:"completed",updateAvailable:true,items:[
      {id:"demo",scope:"project",from:"v1",to:"v1",commitFrom:"abc123",commitTo:"def456",status:"available",
        detail:"Version v1 is unchanged, but the source content differs.\n+ skills/review/SKILL.md\n- skills/old/SKILL.md"}
    ]}],
    ["saved", {kind:"historyExport",sessionId:"session-1",status:"completed",path:"/workspace/exports/review.md",markdown:"private body"}],
    ["references", {kind:"apiReferences",scope:"project",path:"dev/check.ts",callers:[
      {path:"dev/shared/read.ts",direct:true,public:false},{path:"dev/cases.ts",direct:false,public:true}
    ]}],
    ["resources", {kind:"apiList",items:[{name:"cases",path:"dev/cases.ts",type:"api",scope:"project",public:true}]}],
    ["list", {kind:"apiList",items:[]}]
  ]) {
    await evaluate("host({type:'outputSession',session:{id:'creating',createdAt:2,updatedAt:2,turns:[]},hostInitiated:true})");
    await evaluate(`host({type:'executing',sessionId:'creating',value:true,turnId:'${method}',source:'await ${operations[method] ?? "api." + method}({ echo: true });',startedAt:Date.now(),mode:'code'});
      host({type:'execution',sessionId:'creating',turnId:'${method}',response:{kind:'workflow',executions:[{invocation:{kind:'invocation',method:'${operations[method] ?? "api." + method}',arguments:[],source:'code'},method:{id:'${operations[method] ?? "api." + method}',title:'${method}',kind:'command',source:'builtin'},durationMs:1,result:${JSON.stringify(result)}}]}})`);
    await evaluate(`host({type:'executing',sessionId:'creating',value:false,turnId:'${method}'})`);
    await settle();
    const view = `document.querySelector('[data-turn-id=${method}] [data-script-view]')`;
    if (method === "history") {
      await evaluate(view + ".querySelector('summary').focus()");
      await key("Enter", 13);
      await settle();
      assert.ok(await evaluate(view + ".innerText.includes('session-0')"));
    }
    if (method === "packs") assert.equal(await evaluate(view + ".querySelectorAll('details[open]').length"), 2);
    if (method === "installed") {
      const positions = await evaluate(`Array.from(${view}.querySelectorAll('li [data-ui=code]'), el => el.getBoundingClientRect().left)`);
      assert.equal(positions.length, 2);
      assert.equal(positions[0], positions[1], "Pack ids align with or without a display name");
    }
    if (method === "review") assert.equal(await evaluate(view + ".innerText.includes('private snapshot')"), false);
    if (method === "saved") assert.equal(await evaluate(view + ".innerText.includes('private body')"), false);
    if (method === "checked") assert.ok(await evaluate(view + ".innerText.includes('+ skills/review/SKILL.md')"));
    await captureResourceState("action-" + method, view);
    if (method === "diagnostics") {
      assert.ok(await evaluate(view + ".innerText.includes('prepareTask10')"), "errors appear on the first page");
      await evaluate(view + ".querySelector('[aria-label=\"Next page\"]').click()");
      await settle();
      assert.ok(await evaluate(view + ".innerText.includes('prepareTask9')"));
      await evaluate(view + ".querySelector('input').focus()");
      await send("Input.insertText", { text: "prepareTask3" });
      await settle();
      assert.equal(await evaluate(view + ".querySelectorAll('li').length"), 1);
      await key("Escape", 27);
      await settle();
      assert.equal(await evaluate(view + ".querySelector('input').value"), "");
    }
    if (method === "check") {
      await evaluate(`[...${view}.querySelectorAll('details summary')].find(el=>el.textContent.includes('prepareTask0')).click()`);
      await settle();
      assert.ok(await evaluate(view + ".innerText.includes('dev/cases.ts:26')"));
      await captureResourceState("action-expanded", view);
    }
  }
  const summaryText = [
    "**目标**　收起 Thinking 后，仍能阅读正在生成的答复。",
    "### 已完成",
    "- 将答复直接显示在 Output。\n- 在 `User instructions` 中保留追加指令。",
    "### 验证",
    "已检查宽屏和窄栏布局。真实模型的流式输出仍待验证。"
  ].join("\n\n");
  const summary = { kind: "historySummarize", sessionId: "fixture", text: summaryText, status: "completed", truncated: false };
  const summaryCode = 'import { history } from "dext";\n\nawait history.summarize({\n  sessionId: "fixture",\n  echo: true\n});';
  await setTheme(themes[0]);
  // Runtime.evaluate has no document.currentScript for the Webview's lazy motion loader.
  await evaluate(await readFile("dist/webview/motion.js", "utf8"));
  await evaluate(`host({type:"outputSession",session:{id:"creating",createdAt:2,updatedAt:2,turns:[]},hostInitiated:true});
    host({type:"executing",sessionId:"creating",value:true,turnId:"summary",mode:"code",
    source:${JSON.stringify(summaryCode)},startedAt:Date.now()});
    window.progress = startProgress({summary:true}, "summary"); void 0`);
  await settle();
  const summaryOutput = "document.querySelector('[data-turn-id=summary] .turn-output-body')";
  assert.equal(await evaluate(summaryOutput + ".querySelector('dext-ui-steps, [data-card]')"), null);
  const badge = summaryOutput + ".querySelector('[data-ui=inline] [data-ui=badge]')";
  const pulses = () => evaluate(badge + ".getAnimations({subtree:true}).filter(a=>a.id==='dext-badge-pulse').length");
  await evaluate(summaryOutput + ".scrollIntoView({block:'center'})");
  assert.equal(await evaluate(badge + ".dataset.status"), "in_progress");
  assert.equal(await pulses(), 1);
  assert.ok(await evaluate(`(async () => {
    const el = ${badge}, dot = getComputedStyle(el, "::before");
    const initial = dot.transform, width = el.offsetWidth, end = performance.now() + 3000;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      if (dot.content !== "none" && dot.transform !== initial && Number(dot.opacity) > .9)
        return el.offsetWidth === width && getComputedStyle(el).transform === "none";
    }
    return false;
  })()`), "The status dot pulses without moving the label");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await settle();
  assert.equal(await pulses(), 0);
  assert.equal(await evaluate(badge + ".textContent"), "In progress");
  await send("Emulation.setEmulatedMedia", { features: [] });
  await captureResourceState("action-summary-running", summaryOutput, async theme => assert.equal(await pulses(), theme === 2 ? 0 : 1));
  await evaluate("progress.finish('completed');progress.closed");
  await settle();
  const invocation = { kind: "invocation", method: "history.summarize", arguments: [], source: "code" };
  const method = { id: "history.summarize", title: "Summarize", kind: "command", source: "builtin" };
  const execution = { invocation, method, durationMs: 1, result: summary };
  await evaluate(`host({type:"execution",sessionId:"creating",turnId:"summary",response:{kind:"workflow",executions:[lastDisplay,${JSON.stringify(execution)}]}});
    host({type:"executing",sessionId:"creating",value:false,turnId:"summary"})`);
  await settle();
  assert.equal(await evaluate(summaryOutput + ".querySelectorAll('[data-ui=badge][data-status=completed]').length"), 1);
  assert.equal(await pulses(), 0);
  assert.equal(await evaluate(`getComputedStyle(${badge}, "::before").content`), "none");
  assert.equal(await evaluate(summaryOutput + ".querySelectorAll('.markdown-body li').length"), 2);
  assert.equal(await evaluate(summaryOutput + ".querySelector('strong').textContent"), "目标");
  assert.equal(await evaluate(summaryOutput + ".querySelector('.markdown-body code').textContent"), "User instructions");
  await captureResourceState("action-summary", summaryOutput);
  const saved = { id: "saved", createdAt: 1, mode: "code", input: summaryCode, process: [],
    output: JSON.stringify({ kind: "workflow", executions: [
      await evaluate("lastDisplay"), { ...execution, result: { ...summary, truncated: true } }
    ] }) };
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await evaluate(`host({type:"outputSession",session:{id:"creating",createdAt:1,updatedAt:2,turns:[${JSON.stringify(saved)}]},hostInitiated:true})`);
  await settle();
  const restored = "document.querySelector('[data-turn-id=saved] .turn-output-body')";
  assert.ok(await evaluate(restored + ".querySelector('[data-ui=alert]') !== null"));
  assert.equal(await evaluate(restored + ".querySelectorAll('.markdown-body li').length"), 2);
  await captureResourceState("action-summary-truncated", restored, async () => {
    const gap = await evaluate(`${restored}.querySelector('.markdown-body').getBoundingClientRect().top -
      ${restored}.querySelector('[data-ui=alert]').getBoundingClientRect().bottom`);
    assert.ok(gap >= 8, "truncation warning is separated from the summary");
  });
  await send("Emulation.setEmulatedMedia", { features: [] });
  await evaluate("activate('resource')");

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
  await evaluate(`host({type:'conversations',sessions,activeId:'resource',selection:{...selection,mode:'ask'},planStatus:'new',resource:{type:'skill',scope:'project',target:{name:'demo',path:'demo/SKILL.md',content:'# Demo'}},hostInitiated:true})`);
  assert.equal(await evaluate(`document.getElementById('skills-menu-shell').hidden`), true);

  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
  await new Promise(done => setTimeout(done, 120));
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, "320 skills/import layout");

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
  console.log("PASS: resource tabs, palettes, save/retry, shared composer, scoped diff/apply, keyboard focus, pack tree, slash completion, Code creation, refactor, edit, delete, shared format, findings, partial and empty results, diagnostic selection and pagination, review, Skill packs, MCP verification, history, Markdown, single and multi-stage progress, expanded details and errors at 320/520/1000 px in dark/light/high-contrast themes. Screenshots: .tmp-tb/resource-ui");
} finally {
  server.close();
  try { await shutdown?.(); } catch {}
  socket?.close(); browser.kill();
  await new Promise((done) => setTimeout(done, 300));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => console.warn(`Temporary browser profile cleanup: ${error.message}`));
}
