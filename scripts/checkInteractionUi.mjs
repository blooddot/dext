import { build } from "esbuild";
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
  const key = async (key, code, modifiers = 0) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode: code, modifiers, ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}) }); await send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code, modifiers }); };
  /** Replaces a field's answer through real keyboard input: the chip surface is a
   * Monaco editor, so assigning `.value` no longer means anything. */
  const fillField = async (target, text, lineBreak = false) => {
    await evaluate(`${target}.focus()`);
    await key("a", 65, 2); await key("Delete", 46);
    if (text) await send("Input.insertText", { text });
    if (lineBreak) await key("Enter", 13);
    await evaluate("new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  };
  const artifacts = resolve(".tmp-tb/interaction-ui"); await mkdir(artifacts, { recursive: true });
  const bundle = await build({ stdin: { contents: 'export { openLiveRequest } from "./src/shared/ui/rendering/liveUiRequest.ts"; export { editAgentSettings } from "./src/webview/agentSettings.ts"; export { registerEditor } from "./src/platform/browser/ui/interactionControls.ts"; export { registerMarkdownImages } from "./src/platform/browser/markdownImages.ts"; export { patchUiFields, resetUiFields } from "./src/shared/ui/rendering/liveFields.ts"; export { ui } from "./src/shared/ui/api/uiComponents.ts"; export { composeUiForm } from "./src/shared/ui/contracts/uiComposition.ts"; export { AgentInputView } from "./src/features/conversations/browser/agentInputView.ts"; export { InteractionForm } from "./src/platform/browser/ui/interactionForm.ts"; export { McpAssistantView } from "./src/webview/mcpAssistantView.ts"; export { dialogUi } from "./src/platform/browser/ui/dialogUi.ts"; export { InteractionDialog } from "./src/platform/browser/ui/interactionDialog.ts"; export { uiCallForm, parseUiForm } from "./src/shared/ui/contracts/uiForm.ts";', resolveDir: process.cwd() }, bundle: true, write: false, format: "iife", globalName: "InteractionUI" });
  const motionBundle = await build({ entryPoints: ["src/webview/motion.ts"], bundle: true, write: false, format: "iife" });
  await evaluate(motionBundle.outputFiles[0].text);
  await evaluate(bundle.outputFiles[0].text);
  // Mermaid is a separate lazy bundle. This harness has no server, so evaluate it
  // once and let `markdownDiagrams.ts` use the renderer it installs on globalThis;
  // the CSP below then applies to the SVG that renderer produces.
  const mermaidBundle = await build({ entryPoints: ["src/webview/mermaid.ts"], bundle: true, write: false, platform: "browser", format: "iife", target: "es2022", minify: true, logLevel: "silent" });
  await evaluate(mermaidBundle.outputFiles[0].text);
  // A form answer is the Composer's chip surface, so the check needs the real
  // editor and the styles Monaco ships with it.
  const referenceBundle = await build({ stdin: { contents: 'export { createMonacoField } from "./src/webview/codeEditorField.ts"; export { monaco } from "./src/webview/monacoEnvironment.ts"; export { ReferenceField } from "./src/webview/referenceField.ts";', resolveDir: process.cwd() }, bundle: true, write: false, outdir: "dist/webview-check", platform: "browser", format: "iife", globalName: "ReferenceUI", target: "es2022", minify: true, logLevel: "silent", loader: { ".ttf": "file" }, assetNames: "assets/[name]-[hash]" });
  const referenceScript = referenceBundle.outputFiles.find((file) => file.path.endsWith(".js"));
  await evaluate(referenceScript.text);
  await evaluate(`document.body.innerHTML='<button id="previous">Previous focus</button><main id="turn"></main><details id="process"><summary>Process</summary></details>'; window.replies=[];window.saved={};
    // A chip that wraps at a line break is painted as two spans, only the first one
    // naming its reference, so count references rather than spans.
    window.chips=(root)=>new Set([...root.querySelectorAll('.dext-ref-chip')].map(chip=>(chip.className.match(/ref-open-([0-9]+)/)??[])[1]).filter((index)=>index!==undefined)).size;
    window.waitChips=(root,expected)=>new Promise((done)=>{const deadline=Date.now()+5000;const check=()=>{const count=chips(root);if(count===expected||Date.now()>deadline)done(count);else setTimeout(check,25);};check();});
    window.clipboardStub={read:async()=>undefined,write:async text=>{window.copied=text;return true;}};
    window.createField=options=>new ReferenceUI.ReferenceField({
      clipboard:clipboardStub,resolveDroppedFiles:async paths=>paths.map(path=>'@'+path.split('/').pop()),
      attach:async()=>({relativePath:'.dext-global/attachments/p.png',name:'p.png',webviewUri:'data:,'}),
      onError:error=>{throw error;}
    },options);
    window.createView=()=>{const view=new InteractionUI.AgentInputView((id,answers)=>replies.push({id,answers}),(state,result)=>replies.push({id:state.requestId,result}),'test',{get:key=>saved[key],set:(key,draft)=>{saved[key]=draft}},createField);document.getElementById('turn').append(view.element);view.setRunning(true);return view;};
    window.view=createView();window.state=(id,form)=>({sessionId:'session',turnId:'turn',requestId:id,status:'waiting',form});`);
  const pageCss = await readFile("dist/webview/main.css", "utf8");
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(pageCss)};document.head.append(style);const theme=document.createElement('style');theme.id='theme';document.head.append(theme);}`);
  // The sidebar links the codicon stylesheet, so the window buttons must show real
  // glyphs; inline the ttf it points at because this harness has no server.
  const codiconFont = (await readFile("dist/codicons/codicon.ttf")).toString("base64");
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify((await readFile("dist/codicons/codicon.css", "utf8")).replace(/url\("[^"]+"\)/, `url("data:font/ttf;base64,${codiconFont}")`))};document.head.append(style);}`);
  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: false });
  const theme = async (background, foreground, accent) => evaluate(`document.getElementById('theme').textContent=${JSON.stringify(`:root{--vscode-font-family:Segoe UI,sans-serif;--vscode-font-size:13px;--vscode-editor-background:${background};--vscode-sideBar-background:${background};--vscode-foreground:${foreground};--vscode-input-background:${background};--vscode-input-foreground:${foreground};--vscode-descriptionForeground:${foreground};--vscode-widget-border:${foreground};--vscode-focusBorder:${accent};--vscode-button-background:${accent};--vscode-button-foreground:${background};--vscode-list-inactiveSelectionBackground:${background};--vscode-errorForeground:${foreground}} body{background:${background};color:${foreground};padding:8px} main{min-width:0}`)}`);
  await theme("#181818", "#dddddd", "#66aaff");
  // Script surfaces and built-in dialogs use the same slots, including the settled card.
  await evaluate(`{
    const {ui, composeUiForm} = InteractionUI;
    const form = composeUiForm(ui.Dialog({ title:"Check project", children:[
      ui.Section({title:"Settings", children:[
        ui.Select({name:"scope", label:"Scope", options:["Project","Global"], searchable:true, defaultValue:"Project"})
      ]}),
      ui.Alert({text:"Choose at least one check."}),
      ui.CheckboxGroup({name:"checks", label:"Checks", options:["Build"], required:false})
    ], footer:[
      ui.Button({action:"cancel", label:"Cancel"}), ui.Button({action:"draft", label:"Draft", variant:"outline"}),
      ui.Button({action:"submit", label:"Submit", variant:"primary", requires:["checks"]})
    ]}));
    window.composed=createView();
    composed.updateUi(state("composed", form));
    window.task=composed.element.querySelector("form");
  }`);
  assert.equal(await evaluate(`document.activeElement===task.querySelector('section [aria-haspopup=listbox]')`), true);
  assert.deepEqual(await evaluate(`Array.from(task.querySelectorAll('.interaction-actions button'), b=>[b.textContent,b.disabled])`),
    [["Cancel",false],["Draft",false],["Submit",true]]);
  await evaluate(`task.querySelector('[aria-haspopup=listbox]').click()`);
  assert.equal(await evaluate(`task.querySelector('input[type=search]').getBoundingClientRect().width>0`), true);
  await key("Escape", 27);
  await evaluate(`task.querySelector('[value=Build]').click();task.querySelector('button[type=submit]').click()`);
  assert.equal(await evaluate(`replies.at(-1).result.action`), "submit");
  assert.equal(await evaluate(`composed.element.querySelector('[data-ui=section]').textContent.includes("Project")
    && composed.element.querySelector('[data-ui=alert]').textContent.includes("Choose")
    && !composed.element.querySelector("input,form,dialog")`), true);
  await evaluate(`composed.element.remove();replies.length=0;`);
  for (const editor of ["native", "monaco"]) {
    await evaluate(`{
      const { ui, composeUiForm, openLiveRequest, AgentInputView } = InteractionUI;
      const form = composeUiForm(ui.Form({ title: "Type", children: [
        ui.Textarea({ name: "note", label: "Note", required: false }),
        ui.Button({ action: "preview", label: "Preview" })
      ], footer: [
        ui.Button({ action: "save", label: "Save", variant: "primary" }),
        ui.Button({ action: "send", label: "Send", requires: ["note"] })
      ] }), true);
      window.edits = [];
      window.typing = new AgentInputView(() => {}, (state, response) =>
        queueMicrotask(() => typingRequest.respond(response, state.revision)), "", undefined,
        ${editor === "monaco" ? "createField" : "undefined"});
      document.body.prepend(typing.element);
      typing.setRunning(true);
      window.typingRequest = openLiveRequest({ form, status: "waiting" }, {
        onEvent(event) { if (event.type === "change") edits.push(event.value ?? ""); }
      }, undefined, update => typing.updateUi(structuredClone({ ...state("typing", form), ...update })), () => {});
      typingRequest.start();
      window.typingInput = typing.element.querySelector("textarea");
      window.mutations = [];
      window.watcher = new MutationObserver(entries => mutations.push(...entries.map(e => e.target.textContent)));
      for (const button of typing.element.querySelectorAll("form button")) {
        watcher.observe(button, { attributes: true, attributeFilter: ["disabled"] });
      }
      typingInput.focus();
    }`);
    await send("Input.insertText", { text: "a" });
    await send("Input.insertText", { text: "b" });
    await send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
    assert.deepEqual(await evaluate("edits"), ["a", "ab"], editor);
    await send("Input.insertText", { text: "中" });
    assert.deepEqual(await evaluate("[edits,mutations]"), [["a", "ab", "ab中"], ["Send"]], editor);
    await key("a", 65, 2);
    await key("Delete", 46);
    assert.deepEqual(await evaluate("[edits.at(-1),mutations]"), ["", ["Send", "Send"]], editor);
    await evaluate("watcher.disconnect();typingRequest.handle.close();typing.dispose();typing.element.remove()");
  }
  console.log("PASS native and Monaco IME commit, stable actions and requires transitions");
  for (const outcome of ["submit", "disabled", "loading", "error", "empty"]) {
    const result = await evaluate(`(${checkImmediateSubmit.toString()})(${JSON.stringify(outcome)})`);
    assert.deepEqual(result.changes, ["a", "abc"], outcome);
    assert.deepEqual(result.locks, [false, true, false, true], outcome);
    assert.equal(result.lockedAfterClick, true, outcome);
    assert.deepEqual(result.actions, outcome === "submit" ? [["save", "abc"]] : [], outcome);
    assert.equal(result.disabled, true, outcome);
    assert.equal(result.loading, outcome === "loading", outcome);
    assert.equal(result.invalid, outcome === "error", outcome);
  }
  console.log("PASS live changes before immediate submission, validation, requires, loading and duplicate clicks");
  assert.deepEqual(await evaluate(`(async () => {
    const ui = InteractionUI.dialogUi;
    const events = [];
    const view = ui.open(ui.Dialog({ title: "Draft", children: [
      ui.Textarea({ name: "note", label: "Note" }),
      ui.Button({ action: "preview", label: "Preview" })
    ] }), {
      onEvent(event) {
        events.push(event.value ?? event.action);
        if (event.type === "click") view.close();
      }
    });
    const timeout = setTimeout(() => view.close(), 3000);
    try {
      const input = view.element.querySelector("textarea");
      for (const value of ["a", "ab"]) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      Array.from(input.form.querySelectorAll("button")).find(button => button.textContent === "Preview").click();
      await view.closed;
      return events;
    } finally { clearTimeout(timeout); view.close(); }
  })()`), ["a", "ab", "preview"], "local action buttons follow queued field edits");
  for (const presentation of ["inline", "dialog"]) {
    await evaluate(`{
      window.liveReplies=[];
      window.liveView=new InteractionUI.AgentInputView(()=>{}, (card,result)=>liveReplies.push([card.revision,result.action]));
      document.getElementById("turn").append(liveView.element);liveView.setRunning(true);
      window.liveForm=InteractionUI.parseUiForm({title:"Live",presentation:"${presentation}",fields:[
        {id:"note",type:"input",label:"Note",default:"initial"},
        {id:"detail",type:"input",label:"Detail",required:false}
      ]});
      window.publishLive=(revision,label,busy=false,fieldErrors)=>liveView.updateUi({
        ...state('live',{...liveForm,actions:[{...liveForm.actions[0],label}]}),revision,busy,fieldErrors,feedback:'<b>'+label+'</b>'
      });
      publishLive(0,'Preview');
      window.liveInput=liveView.element.querySelector('input');
      window.liveAction=liveView.element.querySelector('button[type=submit]');
    }`);
    await evaluate(`liveInput.focus();liveInput.value='edited';liveInput.dispatchEvent(new Event('input',{bubbles:true}));
      liveInput.setSelectionRange(1,4);liveAction.click();liveAction.click();
      publishLive(1,'Working',true);publishLive(3,'Save');publishLive(2,'Stale');`);
    assert.deepEqual(await evaluate("liveReplies"), [[0,"submit"]]);
    assert.deepEqual(await evaluate(`[liveInput===document.activeElement,liveInput.value,liveInput.selectionStart,
      liveInput.selectionEnd,liveAction.textContent,liveView.element.querySelector('.interaction-feedback').innerHTML]`),
      [true,"edited",1,4,"Save","&lt;b&gt;Save&lt;/b&gt;"]);
    await evaluate("liveAction.click()");
    assert.deepEqual(await evaluate("liveReplies"), [[0,"submit"],[3,"submit"]]);
    await evaluate(`window.invalidNote={revision:5,messages:{note:'<b>Already used</b>'}};
      publishLive(4,'Checking',true);publishLive(5,'Checking',true,invalidNote);publishLive(6,'Save',false,invalidNote);
      liveInput.form.requestSubmit();`);
    assert.deepEqual(await evaluate(`[liveInput.getAttribute('aria-invalid'),
      document.getElementById(liveInput.getAttribute('aria-errormessage')).innerHTML,liveAction.disabled,liveReplies.length]`),
      ["true","&lt;b&gt;Already used&lt;/b&gt;",true,2]);
    await evaluate(`liveInput.value='corrected';liveInput.dispatchEvent(new Event('input',{bubbles:true}));
      publishLive(7,'Retry',false,invalidNote);`);
    assert.equal(await evaluate(`!liveInput.hasAttribute('aria-errormessage') && !liveInput.hasAttribute('aria-invalid')
      && !liveAction.disabled && liveInput.value==='corrected'`), true, "status changes cannot restore a corrected error");
    await evaluate(`liveAction.click();publishLive(8,'Checking',true);
      liveInput.value='newer';liveInput.dispatchEvent(new Event('input',{bubbles:true}));
      publishLive(9,'Checking',true,{...invalidNote,revision:9});publishLive(10,'Save',false,{...invalidNote,revision:9});`);
    assert.equal(await evaluate(`!liveInput.hasAttribute('aria-invalid') && !liveAction.disabled && liveInput.value==='newer'`),
      true, "late validation does not flag a newer draft");
    await evaluate(`publishLive(11,'Save',false,{revision:11,messages:{note:'Taken',detail:'Check detail'}});
      liveInput.value='corrected again';liveInput.dispatchEvent(new Event('input',{bubbles:true}));`);
    assert.deepEqual(await evaluate(`[...liveInput.form.querySelectorAll('.interaction-field-error')].map(el=>el.textContent)`),
      ["","Check detail"], "editing one field leaves the other errors in place");
    assert.deepEqual(await evaluate(`(() => {
      const layout = document.createElement('style');
      layout.textContent = '@layer dext-pages { #turn .interaction-form .interaction-field-error { display: flex } }';
      document.head.append(layout);
      try {
        return [...liveInput.form.querySelectorAll('.interaction-field-error')].map(error => error.checkVisibility());
      } finally { layout.remove(); }
    })()`), [false, true], "late page layout keeps corrected errors hidden and outstanding errors visible");
    assert.equal(await evaluate("liveAction.disabled"), true);
    await evaluate(`publishLive(12,'Save',false,{revision:12,messages:{}})`);
    assert.equal(await evaluate(`!liveAction.disabled && !liveInput.form.querySelector('[aria-invalid=true]')`), true);
    await evaluate(`liveView.updateUi({...state('live',liveForm),revision:13,status:'closed'});publishLive(1,'Late')`);
    assert.equal(await evaluate("!!liveView.element.querySelector('form,dialog')"), false);
    await evaluate("liveView.element.remove()");
  }
  for (const presentation of ["inline", "dialog"]) {
    await evaluate(`{
      const ui=InteractionUI.ui;
      window.linkedEvents=[];
      window.linked=new InteractionUI.AgentInputView(()=>{},(state,response)=>linkedEvents.push({revision:state.revision,response}));
      document.getElementById("turn").append(linked.element);linked.setRunning(true);
      window.original=InteractionUI.composeUiForm(ui.${presentation==="dialog"?"Dialog":"Form"}({
        title:"配置检查环境",children:[
          ui.RadioGroup({name:"mode",label:"运行方式",options:["本地","远程"],defaultValue:"本地"}),
          ui.Select({name:"target",label:"目标",options:["当前项目","全部项目"],defaultValue:"当前项目"}),
          ui.Input({name:"branch",label:"分支",hidden:true}),
          ui.CheckboxGroup({name:"checks",label:"附加检查",options:["测试","构建"],required:false})
        ], footer:[ui.Button({action:"cancel",label:"取消",variant:"ghost"}),ui.Button({action:"run",label:"确认",variant:"primary"})]
      }));
      window.currentSnapshot={...state("linked",original),watchChanges:true,revision:0};
      window.publish=(patch)=>{currentSnapshot={...currentSnapshot,...patch,revision:currentSnapshot.revision+1};linked.updateUi(currentSnapshot)};
      linked.updateUi(currentSnapshot);
      window.fieldAt=i=>linked.element.querySelectorAll("fieldset")[i];
      window.targetButton=()=>fieldAt(1).querySelector("button");
      window.branchInput=fieldAt(2).querySelector("input");
      window.confirmLinked=linked.element.querySelector("button[type=submit]");
    }`);
    assert.equal(await evaluate("fieldAt(2).hidden && !confirmLinked.disabled"),true);
    const point = await evaluate(`{
      const radio=fieldAt(0).querySelector('input[value="远程"]');
      radio.scrollIntoView({block:"nearest"});
      const rect=radio.getBoundingClientRect();
      ({x:rect.x+rect.width/2,y:rect.y+rect.height/2})
    }`);
    for (const type of ["mousePressed","mouseReleased"]) await send("Input.dispatchMouseEvent", {type,...point,button:"left",clickCount:1});
    assert.deepEqual(await evaluate("linkedEvents.map(e=>[e.revision,e.response.status,e.response.name])"),[[0,"changed","mode"]]);
    assert.equal(await evaluate("confirmLinked.disabled"),false);
    await evaluate(`publish({busy:"change"});publish(InteractionUI.patchUiFields(currentSnapshot,{
        target:{options:["测试环境","预发布环境"],value:"测试环境"},branch:{hidden:false,value:"main"},checks:{disabled:true}
      },2));publish({busy:false})`);
    assert.deepEqual(await evaluate("[targetButton().textContent,branchInput.value,fieldAt(2).hidden,fieldAt(3).disabled,linkedEvents.length]"),
      ["测试环境","main",false,true,1]);
    if (presentation==="dialog") await writeFile(join(artifacts,"linked-fields.png"),Buffer.from((await send("Page.captureScreenshot")).data,"base64"));
    await evaluate(`branchInput.focus();window.editBranch=value=>{branchInput.value=value;branchInput.dispatchEvent(new Event("input",{bubbles:true}));};
      editBranch("f");publish({busy:"change"});editBranch("fo");editBranch("foo");
      publish(InteractionUI.patchUiFields(currentSnapshot,{branch:{value:"stale"},target:{options:["其他环境"]}},5));
      publish({busy:false});`);
    assert.deepEqual(await evaluate("linkedEvents.slice(1).map(e=>[e.revision,e.response.answers.branch.value])"),[[3,"f"],[6,"foo"]]);
    assert.equal(await evaluate("document.activeElement===branchInput && branchInput.value==='foo' && !targetButton().textContent.includes('测试环境')"),true);
    await evaluate(`publish({busy:"change"});publish({busy:false});`);
    assert.equal(await evaluate("confirmLinked.disabled"),true,"a removed required option must be selected again");
    await evaluate(`publish(InteractionUI.resetUiFields(original,9));confirmLinked.click()`);
    assert.deepEqual(await evaluate("[fieldAt(2).hidden,fieldAt(3).disabled,targetButton().textContent,linkedEvents.length]"),[true,false,"当前项目",4]);
    assert.deepEqual(await evaluate("linkedEvents.at(-1).response.answers"),{mode:{type:"radio",selected:["本地"]},target:{type:"select",selected:["当前项目"]}});
    await evaluate(`publish({status:"closed"});linked.element.remove();`);
  }
  // A collection can span multiple groups. Filtering changes visibility only.
  await evaluate(`window.reviewView=createView();
    reviewView.updateUi(state('import', {
      ...InteractionUI.parseUiForm({title:'Choose Skills to import',submit_label:'Continue import',fields:[
        {id:'skills0',label:'Skills 1–10',type:'checkbox',required:false,default:['tool0'],
          options:Array.from({length:10},(_,i)=>({value:'tool'+i,label:'Tool '+i,description:'Public Skill.\\nDraw charts.\\ntool'+i+'/SKILL.md'}))},
        {id:'skills1',label:'Skills 11–11',type:'checkbox',required:false,default:['extra'],options:['extra']}
      ]}),selectionReview:{skipped:['private · Internal Skill (metadata.internal: true).']}
    }));
    window.reviewCard=reviewView.element.querySelector('form');
    window.reviewFilter=reviewCard.querySelector('input[type=search]');`);
  assert.equal(await evaluate(`reviewCard.closest('dialog')===null && reviewCard.querySelector('details').open===false`), true);
  assert.equal(await evaluate(`reviewCard.querySelector('.interaction-review-count').textContent`), "2/11 selected");
  assert.equal(await evaluate(`{
    const toggle = reviewView.element.querySelector('.interaction-fullscreen-toggle');
    const list = reviewCard.querySelector('.interaction-review');
    const height = list.clientHeight;
    toggle.click();
    const expanded = list.clientHeight > height && list.scrollHeight > list.clientHeight &&
      reviewCard.querySelector('.interaction-actions').getBoundingClientRect().bottom <= innerHeight;
    toggle.click();
    expanded && list.clientHeight === height;
  }`), true, "fullscreen expands the review list and keeps actions visible");
  await evaluate(`reviewCard.querySelector('summary').click();reviewCard.querySelector('[value=extra]').click();reviewFilter.focus()`);
  assert.equal(await evaluate(`reviewCard.querySelector('details[open]').textContent.includes('private')`), true);
  await send("Input.insertText", { text: "tool0/" });
  await key("Enter", 13);
  assert.equal(await evaluate(`[...reviewCard.querySelectorAll('.interaction-option')].filter(row => row.checkVisibility()).length`), 1);
  assert.equal(await evaluate(`reviewCard.querySelector('.interaction-review-count').textContent`), "1/11 selected");
  await evaluate(`reviewCard.querySelector('[value=tool0]').click()`);
  assert.equal(await evaluate(`reviewCard.querySelector('button[type=submit]').disabled`), true);
  await evaluate(`reviewCard.querySelector('[value=tool0]').click();reviewCard.requestSubmit()`);
  assert.deepEqual(await evaluate(`replies.pop().result.answers`), { skills0: { type: "checkbox", selected: ["tool0"] } });
  await evaluate(`reviewView.element.remove()`);
  console.log("PASS: inline Skill review, defaults, skipped sources, filter, selection count and submitted ids");
  await evaluate(`window.mixed=InteractionUI.parseUiForm({title:'Settings',fields:[{id:'env',type:'select',label:'Environment',options:[{value:'dev',label:'Development',description:'Local environment'},'Production']},{id:'run',type:'radio',label:'Run checks?',options:['yes','no']},{id:'checks',type:'checkbox',label:'Checks',options:['types','tests'],allow_custom:true,required:false},{id:'text',type:'input',label:'Details',multiline:true,required:false}]}); view.updateUi(state('mixed',mixed));`);
  await evaluate(`window.mixedSubmit=view.element.querySelector('button[type=submit]');`);
  assert.equal(await evaluate(`view.element.querySelector('button[type=submit]').disabled`), true);
  await evaluate(`view.element.querySelector('.interaction-select > button').click()`);
  assert.equal(await evaluate(`document.querySelectorAll(':popover-open').length`), 1);
  await key("ArrowDown", 40); await key("Enter", 13);
  assert.equal(await evaluate(`document.querySelectorAll(':popover-open').length`), 0);
  await evaluate(`view.element.querySelector('input[type=radio]').focus()`); await key("ArrowRight", 39);
  await evaluate(`view.element.querySelector('input[type=checkbox]').focus()`); await key(" ", 32);
  await fillField(`view.element.querySelector('.interaction-reference-field:not(.interaction-reference-line) textarea')`, "  notes", true);
  assert.equal(await evaluate(`view.element.querySelector('button[type=submit]').disabled`), false);
  assert.equal(await evaluate(`view.element.querySelector('button[type=submit]')===mixedSubmit`), true, "validation refresh retains the original action button");
  await evaluate(`view.element.querySelector('.interaction-select > button').click();view.suspend();`);
  assert.equal(await evaluate(`document.querySelectorAll(':popover-open').length`), 0);
  await evaluate(`view.element.remove();view=createView();view.updateUi(state('mixed',mixed));`);
  assert.equal(await evaluate(`saved['test:ui:mixed'].text.value`), "  notes\n");
  assert.equal(await evaluate(`view.element.querySelectorAll('input[type=checkbox]:checked').length`), 1);
  for (const [name, background, foreground, accent] of [["dark", "#181818", "#ddd", "#66aaff"], ["light", "#fff", "#222", "#005fcc"], ["contrast", "#000", "#fff", "#ff0"]]) {
    await theme(background, foreground, accent);
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, `${name} overflow`);
    const layout = await evaluate(`{
      const fixture=document.createElement('div');
      fixture.style.cssText='width:120px;--dext-ui-warning:rgb(255,120,0)';
      fixture.innerHTML='<div data-ui="stack" data-gap="md"><div data-ui="inline" data-gap="sm" data-wrap="true"><span style="width:100px">Summary</span><span style="width:100px" data-ui-tone="warning">Warning</span></div></div>';
      document.body.classList.toggle('vscode-high-contrast',${name === "contrast"});
      document.body.append(fixture);
      const stack=fixture.firstElementChild, inline=stack.firstElementChild, badge=inline.lastElementChild;
      const result={direction:getComputedStyle(stack).flexDirection,gap:getComputedStyle(inline).gap,
        wrapped:badge.offsetTop>inline.firstElementChild.offsetTop,
        foreground:getComputedStyle(document.body).color,tone:getComputedStyle(badge).color};
      fixture.remove();
      document.body.classList.remove('vscode-high-contrast');
      result;
    }`);
    assert.equal(layout.direction, "column");
    assert.equal(layout.gap, "4px");
    assert.equal(layout.wrapped, true);
    assert.equal(layout.tone, name === "contrast" ? layout.foreground : "rgb(255, 120, 0)");
    const screenshot = await send("Page.captureScreenshot"); await writeFile(join(artifacts, `${name}.png`), Buffer.from(screenshot.data, "base64"));
  }
  await evaluate(`{const form=view.element.querySelector('form');form.requestSubmit();form.requestSubmit();}view.setRunning(false);view.setRunning(true);view.updateUi(state('mixed',mixed));`);
  assert.equal(await evaluate(`view.element.querySelectorAll('form').length`), 0, "local submission remains terminal before host acknowledgement");
  assert.equal(await evaluate(`replies.length`), 1);
  assert.equal(await evaluate(`replies[0].result.answers.run.selected[0]`), "no");
  assert.equal(await evaluate(`replies[0].result.answers.text.value`), "  notes\n");
  await evaluate(`view.updateUi({...state('mixed',mixed),status:'submitted',answers:replies[0].result.answers});`);
  await evaluate(`view.updateUi(state('mixed',mixed));`);
  assert.equal(await evaluate(`view.element.querySelectorAll('form').length`), 0, "replayed waiting state cannot revive a submitted form");
  assert.equal(await evaluate(`view.element.textContent.includes('Submitted')`), true);
  await evaluate(`document.getElementById('previous').focus();window.dropdown=InteractionUI.uiCallForm('select',{label:'Targets',options:['one','two'],multiple:true});view.updateUi(state('dropdown',dropdown));`);
  await evaluate(`window.modal=document.querySelector('dialog[open]');document.getElementById('previous').focus();`);
  assert.equal(await evaluate(`document.activeElement===modal.querySelector('[aria-haspopup=listbox]')`), true, "a dialog opens on the first field");
  assert.equal(await evaluate(`modal.contains(document.activeElement)`), true, "native modality prevents focusing the background");
  for (const modifiers of [0, 8]) {
    for (let i = 0; i < 7; i++) {
      await key("Tab", 9, modifiers);
      assert.equal(await evaluate(`document.activeElement===document.body || modal.contains(document.activeElement)`), true,
        "Tab and Shift+Tab leave background controls inert");
    }
  }
  await evaluate(`document.querySelector('dialog[open] .interaction-select > button').click()`);
  await key(" ", 32); await key("ArrowDown", 40);
  assert.deepEqual(await evaluate(`Array.from(modal.querySelectorAll('[role=option]'), item => [
    item.ariaSelected, item.matches(':focus-visible'), getComputedStyle(item).outlineStyle
  ])`), [["true", false, "none"], ["false", true, "solid"]], "the outline follows keyboard focus independently of the check");
  await key(" ", 32);
  assert.equal(await evaluate(`document.querySelectorAll('[role=option][aria-selected=true]').length`), 2);
  const bounds = await evaluate(`{const r=document.querySelector(':popover-open').getBoundingClientRect();JSON.stringify({left:r.left,right:r.right,top:r.top,bottom:r.bottom})}`);
  const box = JSON.parse(bounds); assert.ok(box.left >= 0 && box.right <= 320 && box.top >= 0 && box.bottom <= 640);
  await key("Escape", 27);
  assert.equal(await evaluate(`document.querySelectorAll('dialog[open]').length`), 1);
  assert.equal(await evaluate(`document.activeElement===modal.querySelector('.interaction-select > button')&&document.activeElement.getAttribute('aria-expanded')==='false'`), true);
  await evaluate(`modal.querySelector('.interaction-fullscreen-toggle').click();modal.querySelector('.interaction-select > button').click();`);
  const beforeEscape = await evaluate(`replies.length`);
  await key("Escape", 27);
  assert.equal(await evaluate(`modal.open&&modal.classList.contains('interaction-fullscreen')&&!modal.querySelector(':popover-open')`), true, "Select dismisses before fullscreen");
  await key("Escape", 27);
  assert.equal(await evaluate(`modal.open&&!modal.classList.contains('interaction-fullscreen')`), true, "fullscreen dismisses before the modal");
  assert.equal(await evaluate(`replies.length`), beforeEscape);
  await key("Escape", 27);
  assert.equal(await evaluate(`replies.at(-1).result.status`), "cancelled");
  assert.equal(await evaluate(`document.activeElement.id`), "previous");
  for (const [name, selector] of [["close", '[aria-label="Close interaction"]'], ["cancel", '.interaction-cancel']]) {
    const count = await evaluate(`replies.length`);
    await evaluate(`{
      const request = state('report-${name}', InteractionUI.parseUiForm({title:'确认修复计划', fields:[]}));
      view.updateUi(request);
      const button = view.element.querySelector(${JSON.stringify(selector)});
      button.click();
      button.click();
      view.updateUi({...request, status:'cancelled'});
    }`);
    assert.equal(await evaluate(`replies.length`), count + 1);
    assert.deepEqual(await evaluate(`replies.at(-1).result`), {kind:"ui", type:"form", status:"cancelled", answers:{}});
  }
  await evaluate(`window.inputState=state('input',InteractionUI.uiCallForm('input',{label:'Text',placeholder:'Type here',presentation:'inline'}));view.updateUi(inputState);`);
  await evaluate(`window.lineField=view.element.querySelector('.interaction-reference-field')`);
  assert.equal(await evaluate(`lineField.querySelector('.editorPlaceholder').textContent`), "Type here");
  assert.equal(await evaluate(`view.focusRequest('ui','input')`), true);
  assert.equal(await evaluate(`document.activeElement === lineField.querySelector('textarea')`), true, "notification focuses the requested input");
  await key("Tab", 9);
  assert.equal(await evaluate(`lineField.contains(document.activeElement)`), false, "Tab leaves a single-line answer");
  await evaluate(`lineField.querySelector('textarea').focus()`);
  await evaluate(`{const data=new DataTransfer();data.setData('text/uri-list','file:///repo/a.ts');const target=lineField.querySelector('textarea');
    target.dispatchEvent(new DragEvent('dragover',{dataTransfer:data,bubbles:true,cancelable:true}));
    target.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`waitChips(lineField,1)`), 1, "a single-line answer renders the chip too");
  assert.equal(await evaluate(`lineField.getBoundingClientRect().height <= 40`), true, "a single-line answer keeps the input height");
  const lineScreenshot = await send("Page.captureScreenshot");
  await writeFile(join(artifacts, "reference-line.png"), Buffer.from(lineScreenshot.data, "base64"));
  await fillField(`lineField.querySelector('textarea')`, "two" + String.fromCharCode(10) + "lines");
  assert.equal(await evaluate(`lineField.querySelectorAll('.view-line').length`), 1, "a multi-line paste keeps one line");
  await key("Enter", 13);
  assert.equal(await evaluate(`replies.at(-1).result.answers.answer.value`), "two lines", "Enter submits a single-line answer");
  assert.equal(await evaluate(`view.focusRequest('ui','input')`), false, "answered requests cannot be focused again");
  await evaluate(`view.updateUi({...inputState,status:'submitted',answers:replies.at(-1).result.answers});
    window.radioState=state('custom-radio',InteractionUI.uiCallForm('radio',{label:'Radio',options:['a','b'],allow_custom:true,presentation:'inline'}));view.updateUi(radioState);
    window.customRadio=view.element.querySelector('.interaction-options .interaction-reference-field textarea');`);
  await fillField("customRadio", "discard this");
  await evaluate(`customRadio.closest('form').querySelector('input[type=radio]').click()`);
  assert.equal(await evaluate(`customRadio.closest('form').querySelector('input[type=radio]').checked`), true);
  assert.equal(await evaluate(`saved['test:ui:custom-radio'].answer.custom`), undefined);
  await fillField("customRadio", "  custom  ");
  await evaluate(`customRadio.closest('form').requestSubmit()`);
  assert.deepEqual(await evaluate(`replies.at(-1).result.answers.answer`), { type: "radio", selected: [], custom: "  custom  " });
  await evaluate(`view.updateUi({...radioState,status:'submitted',answers:replies.at(-1).result.answers});
    window.checkState=state('custom-checkbox',InteractionUI.uiCallForm('checkbox',{label:'Checks',options:['a','b'],allow_custom:true,presentation:'inline'}));view.updateUi(checkState);
    window.customCheck=view.element.querySelector('.interaction-options .interaction-reference-field textarea');`);
  await fillField("customCheck", "extra");
  await evaluate(`customCheck.closest('form').querySelector('input[type=checkbox]').click();customCheck.closest('form').requestSubmit()`);
  assert.deepEqual(await evaluate(`replies.at(-1).result.answers.answer`), { type: "checkbox", selected: ["a"], custom: "extra" });
  await evaluate(`view.updateUi({...checkState,status:'submitted',answers:replies.at(-1).result.answers});`);
  for (const presentation of ["inline", "dialog"]) {
    const count = await evaluate(`replies.length`);
    await evaluate(`window.reviewState=state('review-${presentation}',InteractionUI.parseUiForm({title:'确认根因分析',presentation:'${presentation}',fields:[{id:'feedback',type:'input',label:'补充说明',required:false,multiline:true}],actions:[{id:'revise',label:'补充说明，重新分析',requires:['feedback']},{id:'approve',label:'确认，继续分析修复方案',primary:true}]}));view.updateUi(reviewState);`);
    await evaluate(`window.reviewForm=[...document.querySelectorAll('form')].find(form=>form.querySelector('.interaction-reference-field'));window.revise=[...reviewForm.querySelectorAll('button')].find(button=>button.textContent==='补充说明，重新分析');window.approve=reviewForm.querySelector('button[type=submit]');`);
    assert.equal(await evaluate(`revise.disabled`), true, `${presentation}: empty feedback disables revise`);
    assert.equal(await evaluate(`approve.disabled`), false, `${presentation}: approval needs no feedback`);
    assert.equal(await evaluate(`reviewForm.querySelector('.interaction-error').textContent`), "");
    await evaluate(`revise.click()`);
    assert.equal(await evaluate(`replies.length`), count);
    await fillField(`reviewForm.querySelector('.interaction-reference-field textarea')`, " ", true);
    assert.equal(await evaluate(`revise.disabled`), true, `${presentation}: whitespace is not feedback`);
    await fillField(`reviewForm.querySelector('.interaction-reference-field textarea')`, "补充线索");
    assert.equal(await evaluate(`revise.disabled`), false);
    await key("Enter", 13);
    assert.equal(await evaluate(`replies.length`), count, "multiline Enter does not submit approval");
    await evaluate(`revise.click()`);
    assert.equal(await evaluate(`replies.length`), count + 1);
    assert.equal(await evaluate(`replies.at(-1).result.action`), "revise");
    assert.equal(await evaluate(`view.element.textContent.includes('Submitted (补充说明，重新分析)')`), true);
    assert.deepEqual(await evaluate(`(() => {
      const history = view.element.querySelector('.agent-input-history');
      const card = history.querySelector('.agent-input-card:last-child details');
      history.open = card.open = true;
      const footer = card.querySelector('[role=radiogroup]');
      const options = Array.from(footer.querySelectorAll('[role=radio]'));
      options[0].click();
      const rows = options.map(row => [row.textContent, row.ariaChecked]);
      const fits = footer.scrollWidth <= footer.clientWidth;
      const wrapped = options[2].offsetTop > options[0].offsetTop;
      footer.style.width = '640px';
      const horizontal = options.every(option => option.offsetTop === options[0].offsetTop);
      footer.style.removeProperty('width');
      history.open = card.open = false;
      return { rows, fits, wrapped, horizontal };
    })()`), { rows: [["Cancel", "false"], ["补充说明，重新分析", "true"], ["确认，继续分析修复方案", "false"]],
      fits: true, wrapped: true, horizontal: true });
    assert.equal(await evaluate(`replies.at(-1).result.answers.feedback.value.trim()`), "补充线索");
    await evaluate(`view.updateUi({...reviewState,status:'submitted',answers:replies.at(-1).result.answers});reviewState={...reviewState,requestId:'approve-${presentation}'};view.updateUi(reviewState);`);
    await evaluate(`[...document.querySelectorAll('form')].find(form=>form.querySelector('.interaction-reference-field')).querySelector('button[type=submit]').click()`);
    assert.deepEqual(await evaluate(`replies.at(-1).result`), { kind: "ui", type: "form", status: "submitted", action: "approve", answers: {} });
    await evaluate(`view.updateUi({...reviewState,status:'submitted',answers:{}});reviewState={...reviewState,requestId:'primary-revise-${presentation}',form:InteractionUI.parseUiForm({...reviewState.form,actions:[{id:'revise',label:'Revise',requires:['feedback'],primary:true},{id:'approve',label:'Approve'}]})};view.updateUi(reviewState);window.reviewForm=[...document.querySelectorAll('form')].find(form=>form.querySelector('.interaction-reference-field'));reviewForm.requestSubmit();`);
    assert.equal(await evaluate(`replies.length`), count + 2, "programmatic submission cannot bypass requires");
    assert.match(await evaluate(`reviewForm.querySelector('.interaction-error').textContent`), /enter a value/);
    await fillField(`reviewForm.querySelector('.interaction-reference-field textarea')`, "More context");
    assert.equal(await evaluate(`reviewForm.querySelector('button[type=submit]').disabled`), false);
    await fillField(`reviewForm.querySelector('.interaction-reference-field textarea')`, "");
    assert.equal(await evaluate(`reviewForm.querySelector('button[type=submit]').disabled`), true, "clearing feedback disables the action again");
    await evaluate(`view.updateUi({...reviewState,status:'cancelled'});`);
    // The closed form releases its editor, so there is no field left to type into.
    assert.equal(await evaluate(`reviewForm.querySelectorAll('.interaction-reference-field textarea').length`), 0);
    await evaluate(`reviewForm.requestSubmit();`);
    assert.equal(await evaluate(`replies.length`), count + 2, "closed controls cannot send a stale response");
    assert.equal(await evaluate(`reviewForm.querySelector('button[type=submit]').disabled`), true);
  }
  // Use the actual sidebar policy and intercepted HTTPS responses so a renderer
  // that creates <img> but cannot load it under Webview CSP fails this check.
  const sidebarSource = await readFile("src/app/sidebarProvider.ts", "utf8");
  const policy = sidebarSource.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  assert.ok(policy);
  await evaluate(`{const meta=document.createElement('meta');meta.httpEquiv='Content-Security-Policy';meta.content=${JSON.stringify(policy.replaceAll('${webview.cspSource}', 'https://webview.test').replaceAll('${nonce}', 'test'))};document.head.append(meta);
    const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/markdown/github-markdown.css', 'utf8'))};document.head.append(style);document.body.classList.add('vscode-dark');}`);
  const imageRequests = [];
  let intercepting = false;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (!intercepting || message.method !== "Fetch.requestPaused") return;
    const { requestId, request } = message.params;
    imageRequests.push(request.url);
    const failed = request.url.includes("expired");
    void send("Fetch.fulfillRequest", { requestId, responseCode: failed ? 403 : 200,
      responseHeaders: [{ name: "Content-Type", value: "image/svg+xml" }],
      body: Buffer.from(failed ? "Expired" : '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="500"><rect width="1200" height="500" fill="#4466aa"/></svg>').toString("base64") }).catch(() => undefined);
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://attachments.test/*" }] });
  intercepting = true;
  const signedImage = "https://attachments.test/screenshot.svg?Signature=abc%2Bdef%3D&Expires=9999999999";
  await theme("#181818", "#dddddd", "#66aaff");
  const command = "Get-Content -LiteralPath " + "a".repeat(96) + ".txt";
  const approval = ["This call can exceed Ask's read-only access and may change files.", "**Command**", "    " + command,
    "**Directory**", "    C:\\project", "**Reason**", "    Inspect the file", "**Environment**", "    local"].join("\n\n");
  await evaluate(`view.updateUi(state('command',InteractionUI.uiCallForm('confirm',{presentation:'inline',label:'Codex · Approve command',
    message:${JSON.stringify(approval)},confirm_label:'Allow once',cancel_label:'Deny'})))`);
  for (const status of ["waiting", "submitted"]) {
    const layout = await evaluate(`{
      const card=view.element.lastElementChild;
      const [shell,directory]=card.querySelectorAll('pre');
      const label=directory.previousElementSibling;
      ({command:shell.textContent.trim(),wraps:shell.scrollWidth<=shell.clientWidth,
        inline:label.getBoundingClientRect().right<=directory.getBoundingClientRect().left,
        scrolls:directory.parentElement.scrollHeight>directory.parentElement.clientHeight});
    }`);
    assert.deepEqual(layout, {command, wraps:true, inline:true, scrolls:false}, `${status}: the narrow approval fits its details and wraps the full command`);
    if (status === "waiting") {
      await evaluate(`view.element.lastElementChild.querySelector('button[type=submit]').click();
        view.element.lastElementChild.querySelector('summary').click()`);
      assert.equal(await evaluate("replies.at(-1).result.status"), "submitted");
    }
  }
  await evaluate("view.element.lastElementChild.remove()");
  const report = '## 根因\n\n**升级请求重复**\n\n- TouchStart\n- TouchEnd\n\n```js\nconst pending = true;\n```\n\n| 项目 | 结果 |\n| --- | --- |\n| 请求 | 重复 |\n\n![截图](' + signedImage + ')\n\n![已过期](https://attachments.test/expired.png)\n\n<script>window.markdownInjected=true</script>\n\n[unsafe](javascript:alert(1))';
  for (const presentation of ["inline", "dialog"]) {
    await evaluate(`window.markdownState=state('markdown-${presentation}',InteractionUI.parseUiForm({title:'任务详情',presentation:'${presentation}',description:${JSON.stringify(report)},fields:[]}));view.updateUi(markdownState);window.description=view.element.lastElementChild.querySelector('.interaction-description');`);
    assert.equal(await evaluate(`description.querySelector('h2').textContent`), "根因");
    assert.equal(await evaluate(`description.querySelector('strong').textContent`), "升级请求重复");
    assert.equal(await evaluate(`description.querySelectorAll('li').length`), 2);
    assert.equal(await evaluate(`description.querySelectorAll('pre code, table').length`), 2);
    assert.equal(await evaluate(`description.querySelectorAll('script, a[href^="javascript:"]').length`), 0);
    assert.equal(await evaluate(`window.markdownInjected===undefined`), true);
    assert.equal(await evaluate(`getComputedStyle(description).whiteSpace`), "normal");
    assert.equal(await evaluate(`getComputedStyle(description).fontSize`), "13px", "form typography wins over Markdown defaults");
    assert.equal(await evaluate(`parseFloat(getComputedStyle(description.querySelector('p')).marginBottom)>0`), true, "Markdown paragraph spacing survives form styles");
    await evaluate(`description.querySelector('img').scrollIntoView();`);
    assert.equal(await evaluate(`new Promise(resolve=>{const img=description.querySelector('img');if(img.complete)resolve(img.naturalWidth>0);else{img.addEventListener('load',()=>resolve(true),{once:true});img.addEventListener('error',()=>resolve(false),{once:true});setTimeout(()=>resolve(false),5000);}})`), true, `${presentation}: HTTPS image loads under CSP`);
    assert.equal(await evaluate(`description.querySelector('img').closest('a').getAttribute('href')`), signedImage);
    assert.equal(await evaluate(`description.querySelector('img').referrerPolicy`), "no-referrer");
    assert.equal(await evaluate(`description.querySelector('img').getBoundingClientRect().width<=description.clientWidth`), true);
    await evaluate(`description.querySelector('img[src*="expired"]')?.scrollIntoView()`);
    assert.equal(await evaluate(`new Promise(resolve=>{const check=()=>{if(description.querySelector('.interaction-image-error'))resolve(true);else setTimeout(check,50);};check();setTimeout(()=>resolve(false),5000);})`), true);
    assert.equal(await evaluate(`description.querySelector('.interaction-image-error').closest('a').href`), "https://attachments.test/expired.png");
    assert.equal(await evaluate(`document.documentElement.scrollWidth<=innerWidth`), true);
    if (presentation === "dialog") assert.equal(await evaluate(`{const r=document.querySelector('dialog[open]').getBoundingClientRect();r.top>=0 && r.bottom<=innerHeight}`), true, "scrolling to images keeps the dialog within the viewport");
    await evaluate(`description.scrollTop=0;description.closest('form').scrollTop=0;description.closest('form').scrollIntoView({block:'center'});new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    const screenshot = await send("Page.captureScreenshot"); await writeFile(join(artifacts, `markdown-${presentation}.png`), Buffer.from(screenshot.data, "base64"));
    await evaluate(`view.updateUi({...markdownState,status:'cancelled'});`);
  }
  assert.ok(imageRequests.includes(signedImage), "signed image query reaches the server unchanged");
  intercepting = false;
  await send("Fetch.disable");
  const diagrams = [
    '```mermaid\nflowchart TD\n A[打开宠物] --> B{数据有效?}\n B -->|是| C[刷新属性]\n B -->|否| D[忽略]\n click A "javascript:alert(1)"\n```',
    '```mermaid\nflowchart TD\n A[unfinished\n```',
    '```mermaid\nclassDiagram\n class PetData {\n +int petId\n +Refresh() void\n }\n PetData <|-- PetDetail\n```',
    '```ts\nconst untouched = "flowchart TD";\n```',
  ].join('\n\n');
  for (const [presentation, themeClass] of [["inline", "vscode-dark"], ["dialog", "vscode-light"]]) {
    await theme(themeClass === 'vscode-light' ? '#ffffff' : '#181818', themeClass === 'vscode-light' ? '#222222' : '#dddddd', '#4488cc');
    await evaluate(`document.body.className='${themeClass}';window.diagramState=state('diagrams-${presentation}',InteractionUI.parseUiForm({title:'流程图与类图',presentation:'${presentation}',description:${JSON.stringify(diagrams)},fields:[]}));view.updateUi(diagramState);window.description=view.element.lastElementChild.querySelector('.interaction-description');`);
    assert.equal(await evaluate(`new Promise(resolve=>{const deadline=Date.now()+15000;const check=()=>{if(description.querySelectorAll('[data-diagram-state]').length===3)resolve(true);else if(Date.now()>deadline)resolve(false);else setTimeout(check,50);};check();})`), true, `${presentation}: all diagrams finish under Webview CSP`);
    assert.equal(await evaluate(`description.querySelectorAll('[data-diagram-state=ready] svg').length`), 2, `${presentation}: flowchart and class diagram render despite invalid sibling`);
    assert.equal(await evaluate(`description.querySelector('[data-diagram-state=ready] svg').textContent.includes('刷新属性')`), true);
    assert.equal(await evaluate(`description.querySelectorAll('[data-diagram-state=ready] svg')[1].textContent.includes('PetData')`), true);
    assert.equal(await evaluate(`description.querySelectorAll('[data-diagram-state=ready] details:not([open])').length`), 2);
    assert.equal(await evaluate(`description.querySelector('[data-diagram-state=error] details').open`), true);
    assert.equal(await evaluate(`description.querySelector('[data-diagram-state=error] code').textContent`), 'flowchart TD\n A[unfinished\n');
    assert.equal(await evaluate(`description.querySelector('code.language-ts').textContent`), 'const untouched = "flowchart TD";\n');
    assert.equal(await evaluate(`document.querySelectorAll('.markdown-diagram-staging').length`), 0, "rendering scratch DOM is cleaned up on success and error");
    assert.equal(await evaluate(`description.querySelectorAll('svg script, svg a[href^="javascript:"], svg [onclick]').length`), 0);
    assert.equal(await evaluate(`Array.from(description.querySelectorAll('svg')).every(svg=>svg.getBoundingClientRect().height>20)`), true);
    assert.equal(await evaluate(`document.documentElement.scrollWidth<=innerWidth`), true, "diagrams do not widen a narrow viewport");
    await evaluate(`description.scrollTop=0;description.querySelector('summary').click();`);
    assert.equal(await evaluate(`description.querySelector('details').open`), true, "diagram source can be expanded");
    await evaluate(`description.querySelector('summary').click();`);
    const screenshot = await send("Page.captureScreenshot"); await writeFile(join(artifacts, `diagrams-${presentation}.png`), Buffer.from(screenshot.data, "base64"));
    await evaluate(`view.updateUi({...diagramState,status:'cancelled'});`);
  }
  await evaluate(`window.optionalRadio=state('optional-radio',InteractionUI.parseUiForm({title:'Optional choice',fields:[{id:'pick',type:'radio',label:'Optional',required:false,options:['a','b']}]}));view.updateUi(optionalRadio);view.element.querySelector('input[type=radio]').click();view.element.querySelector('button[aria-label="Clear Optional"]').click();view.element.querySelector('form').requestSubmit();`);
  assert.deepEqual(await evaluate(`replies.at(-1).result.answers`), {}, "optional radio can return to unanswered");
  // Both surfaces carry the same whole-view toggle: its icon and label name the
  // size it switches to, and Escape restores that size before it would cancel.
  for (const presentation of ["inline", "dialog"]) {
    const count = await evaluate(`replies.length`);
    const surface = presentation === "dialog" ? "document.querySelector('dialog[open]')" : "[...view.element.querySelectorAll('.agent-input-card')].at(-1)";
    await evaluate(`window.sizeState=state('size-${presentation}',InteractionUI.parseUiForm({title:'Sizing',presentation:'${presentation}',description:'Long request text. '.repeat(200),fields:[{id:'note',type:'input',label:'Note',required:false}]}));view.updateUi(sizeState);`);
    await evaluate(`new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))`);
    await evaluate(`window.sizeSurface=${surface};window.sizeToggle=sizeSurface.querySelector('.interaction-fullscreen-toggle');sizeToggle.focus();`);
    const box = async () => JSON.parse(await evaluate(`{const r=sizeSurface.getBoundingClientRect();JSON.stringify({width:Math.round(r.width),height:Math.round(r.height),left:Math.round(r.left),top:Math.round(r.top)})}`));
    assert.equal(await evaluate(`sizeToggle.querySelector('.codicon').classList.contains('codicon-chrome-maximize')`), true, `${presentation}: starts maximizable`);
    assert.equal(await evaluate(`getComputedStyle(sizeToggle.querySelector('.codicon'),'::before').content`), '"\ueab9"', `${presentation}: maximize glyph comes from the linked codicon stylesheet`);
    assert.equal(await evaluate(`sizeToggle.getAttribute('aria-label')`), "Fullscreen interaction");
    const small = await box(); assert.ok(small.width < 320 && small.height < 640, `${presentation}: starts at its own size`);
    await evaluate(`sizeToggle.click()`);
    assert.deepEqual(await box(), { width: 288, height: 640, left: 16, top: 0 }, `${presentation}: fullscreen spans the height inside a 16px side gutter`);
    // A wide panel keeps the app shell's 1200px reading column instead of stretching the form edge to edge.
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 640, deviceScaleFactor: 1, mobile: false });
    await evaluate(`new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))`);
    assert.deepEqual(await box(), { width: 1200, height: 640, left: 100, top: 0 }, `${presentation}: fullscreen centers on the 1200px column`);
    await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: false });
    await evaluate(`new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))`);
    assert.equal(await evaluate(`sizeSurface.classList.contains('interaction-fullscreen')`), true);
    assert.equal(await evaluate(`sizeToggle.querySelector('.codicon').classList.contains('codicon-chrome-restore')`), true);
    assert.equal(await evaluate(`getComputedStyle(sizeToggle.querySelector('.codicon'),'::before').content`), '"\ueabb"', `${presentation}: the restore glyph replaces the maximize glyph`);
    assert.equal(await evaluate(`sizeToggle.getAttribute('aria-label')`), "Restore interaction size");
    assert.equal(await evaluate(`{const close=sizeSurface.querySelector('.interaction-close:not(.interaction-fullscreen-toggle)').getBoundingClientRect();const toggle=sizeToggle.getBoundingClientRect();close.left>=toggle.right && close.right<=innerWidth}`), true, `${presentation}: close stays beside the toggle`);
    // The answers sit on the bottom edge and the request's text scrolls in the height
    // above them, so the buttons never fall below the fold whatever the text length.
    const geometry = JSON.parse(await evaluate(`{const rect=(selector)=>sizeSurface.querySelector(selector).getBoundingClientRect();const description=sizeSurface.querySelector('.interaction-description');const actions=rect('.interaction-actions');JSON.stringify({actionsTop:Math.round(actions.top),actionsBottom:Math.round(actions.bottom),fieldBottom:Math.round(rect('.interaction-field').bottom),formBottom:Math.round(rect('.interaction-form').bottom),textHeight:Math.round(description.getBoundingClientRect().height),textScrolls:description.scrollHeight>description.clientHeight})}`));
    assert.ok(geometry.actionsBottom >= 640 - 40 && geometry.formBottom <= 640, `${presentation}: the answers end on the bottom edge`);
    assert.ok(geometry.fieldBottom <= geometry.actionsTop, `${presentation}: the fields stay above the actions`);
    assert.ok(geometry.textHeight >= 320 && geometry.textScrolls, `${presentation}: the request's text takes the height above the answers`);
    const filled = await send("Page.captureScreenshot"); await writeFile(join(artifacts, `fullscreen-${presentation}.png`), Buffer.from(filled.data, "base64"));
    await key("Escape", 27);
    assert.equal(await evaluate(`sizeSurface.classList.contains('interaction-fullscreen')`), false, `${presentation}: Escape restores the size`);
    assert.equal(await evaluate(`replies.length`), count, `${presentation}: Escape in fullscreen does not cancel`);
    await evaluate(`sizeToggle.click();sizeToggle.click()`);
    assert.equal(await evaluate(`sizeSurface.classList.contains('interaction-fullscreen')`), false, `${presentation}: the second press restores`);
    assert.equal(await evaluate(`sizeToggle.querySelector('.codicon').classList.contains('codicon-chrome-maximize')`), true);
    await evaluate(`view.updateUi({...sizeState,status:'cancelled'});`);
  }
  await evaluate(`window.notice=state('notice',InteractionUI.uiCallForm('alert',{message:'Read this'}));view.updateUi(notice);`);
  assert.equal(await evaluate(`document.querySelectorAll('dialog[open] .interaction-actions button').length`), 1);
  assert.equal(await evaluate(`document.activeElement===document.querySelector('dialog[open]')`), true, "a notice does not initially focus a window or submit button");
  await evaluate(`view.focusRequest('ui','notice')`);
  assert.equal(await evaluate(`document.activeElement===document.querySelector('dialog[open]')`), true, "revealing the same notice keeps the action unfocused");
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1, y: 1, button: "left", clickCount: 1 });
  assert.equal(await evaluate(`document.querySelectorAll('dialog[open]').length`), 1);
  await key("Escape", 27);
  assert.equal(await evaluate(`replies.at(-1).result.status`), "cancelled");
  await evaluate(`view.updateUi({...notice,status:'cancelled'});view.updateUi({...notice,requestId:'acknowledge'});`);
  await evaluate(`document.querySelector('dialog[open] button[type=submit]').click();`);
  assert.equal(await evaluate(`replies.at(-1).result.status`), "submitted");
  await evaluate(`window.agent=createView();agent.update({id:'native',blocking:false,status:'waiting',questions:[{id:'secret',question:'Secret',header:'',options:[],isSecret:true},{id:'pick',question:'Pick',header:'',options:[{label:'a',description:'Option A'}]}]});
    window.secretInput=agent.element.querySelector('input[type=password]');secretInput.value='private-value';secretInput.dispatchEvent(new Event('input'));
    agent.element.querySelector('input[type=radio]').click();`);
  assert.equal(await evaluate(`agent.element.querySelector('button[type=submit]').disabled`), false);
  await evaluate(`agent.suspend();agent.resume();`);
  assert.equal(await evaluate(`secretInput.value`), "");
  assert.equal(await evaluate(`agent.element.querySelector('button[type=submit]').disabled`), true, "clearing secrets on suspension refreshes validation");
  await evaluate(`secretInput.value='private-value';secretInput.dispatchEvent(new Event('input'));agent.element.querySelector('form').requestSubmit();`);
  assert.equal(await evaluate(`JSON.stringify(saved).includes('private-value')`), false);
  assert.equal(await evaluate(`secretInput.value`), "");
  assert.deepEqual(await evaluate(`replies.at(-1).answers`), { secret: { answers: ["private-value"] }, pick: { answers: ["a"] } });
  await evaluate(`agent.update({id:'native',blocking:false,status:'answered',questions:[{id:'secret',question:'Secret',header:'',options:[],isSecret:true}],answers:{secret:{answers:['private-value']}}});`);
  assert.equal(await evaluate(`agent.element.textContent.includes('private-value')`), false);
  await evaluate(`view.setRunning(false);agent.setRunning(false);`);
  assert.equal(await evaluate(`document.querySelectorAll('input,textarea,dialog[open]').length`), 0);
  await evaluate(`document.getElementById('previous').focus();window.focusDialog=new InteractionUI.InteractionDialog(new InteractionUI.InteractionForm(InteractionUI.uiCallForm('confirm',{message:'Focus check'}),()=>{}));document.body.append(focusDialog.element);focusDialog.open();focusDialog.close();window.nextFocus=document.createElement('button');document.body.append(nextFocus);nextFocus.focus();focusDialog.close();`);
  assert.equal(await evaluate(`document.activeElement===nextFocus`), true, "closing an already closed dialog does not steal focus");
  await evaluate(`focusDialog.element.remove();nextFocus.remove();`);
  // Local dialogs use the same browser controls under the sidebar CSP, with no conversation reply.
  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    document.getElementById('previous').focus();
    window.localReplies = replies.length;
    window.localResult = ui.show(ui.Dialog({ title: 'Confirm', children: [
      ui.Text({ text: 'Discard <img src=x> [draft](https://example.org)?' }),
      ui.Input({ name: 'reason', label: 'Reason' })
    ] }));
    const dialog = document.querySelector('dialog.interaction-dialog[open]');
    window.literalTitle = dialog.textContent.includes('<img src=x>') && !dialog.querySelector('img, a');
  }`);
  assert.equal(await evaluate('literalTitle'), true);
  await send("Input.insertText", { text: "reviewed" });
  await evaluate("document.querySelector('dialog[open] .interaction-primary').click()");
  assert.deepEqual(await evaluate("Promise.race([localResult, new Promise(done => setTimeout(() => done('dialog timeout'), 3000))])"), {
    kind: "ui", type: "show", status: "submitted", action: "submit", values: { reason: "reviewed" }
  });
  assert.equal(await evaluate("document.activeElement.id"), "previous");
  const waitForDialogExit = async () => {
    assert.equal(await evaluate(`Promise.race([
      Promise.allSettled([...document.querySelectorAll('dialog.interaction-dialog:not([open])')]
        .flatMap(el => el.getAnimations().map(a => a.finished))).then(() => !document.querySelector('dialog.interaction-dialog:not([open])')),
      new Promise(resolve => setTimeout(() => resolve(false), 3000))
    ])`), true, "closing dialog releases its DOM");
  };
  await waitForDialogExit();
  assert.equal(await evaluate("replies.length === localReplies"), true);
  // Exercise nested fields through the same local form and real keyboard handlers.
  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    window.preferences = ui.open(ui.Dialog({ title: 'Preferences', children: [
      ui.Tabs({label:'Settings', children:[
        ui.Tab({title:'Build',children:[
          ui.Flex({gap:8,justify:'space-between',align:'center',children:[
            ui.FlexItem({grow:1,basis:0,children:[ui.Text({text:'One'})]}),
            ui.FlexItem({grow:2,basis:0,children:[ui.Text({text:'Two'})]})
          ]}),
          ui.Switch({name:'fast',label:'Fast'}),
          ui.Toolbar({label:'Target',children:[ui.Menu({name:'mode',label:'Mode',options:['Debug','Release']})]})
        ]}),
        ui.Tab({title:'Details',children:[
          ui.Disclosure({title:'Speed',children:[ui.Slider({name:'speed',label:'Speed',min:1,max:5,defaultValue:2})]}),
          ui.Progress({label:'Progress',value:20}), ui.Tooltip({label:'Why',text:'Help text'}),
          ui.Table({label:'Checks',columns:['Name','Pass'],rows:[['TypeScript',true]]})
        ]})
      ]})
    ]}));
    window.prefs = preferences.element;
    window.tabs = Array.from(prefs.querySelectorAll('[role=tab]'));
    window.menu = prefs.querySelector('[aria-haspopup=menu]');
  }`);
  assert.equal(await evaluate(`prefs.querySelectorAll('[role=menuitemradio]').length`), 0);
  assert.equal(await evaluate(`{const [a,b]=prefs.querySelectorAll('[data-ui=flex-item]');Math.abs(b.offsetWidth-2*a.offsetWidth)<=2 && a.offsetWidth>0}`), true);
  await evaluate(`prefs.querySelector('[role=switch]').click(); menu.focus()`);
  await key("ArrowDown", 40);
  assert.equal(await evaluate(`prefs.querySelectorAll('[role=menuitemradio]').length`), 2);
  await key("ArrowDown", 40); await key("Enter", 13);
  assert.equal(await evaluate("menu.textContent"), "Release");
  await evaluate("tabs[0].focus()");
  await key("ArrowRight", 39);
  assert.equal(await evaluate("tabs[1]===document.activeElement && !document.getElementById(tabs[1].getAttribute('aria-controls')).hidden"), true);
  await evaluate(`prefs.querySelector('summary').click(); prefs.querySelector('input[type=range]').focus()`);
  await key("ArrowRight", 39);
  assert.equal(await evaluate("prefs.querySelector('output').textContent"), "3");
  await evaluate("prefs.querySelector('dext-ui-tooltip').focus()");
  assert.equal(await evaluate("!!prefs.querySelector('[role=tooltip]:popover-open')"), true);
  await key("Escape", 27);
  assert.equal(await evaluate("prefs.open && !prefs.querySelector(':popover-open')"), true);
  await evaluate("preferences.setValues({fast:false,speed:5});tabs[0].click();preferences.setErrors({speed:'Check speed'})");
  assert.equal(await evaluate(`prefs.querySelector('input[type=range]').getClientRects().length>0 && prefs.querySelector('output').textContent==='5'`), true);
  await evaluate(`preferences.setErrors({});prefs.querySelector('.interaction-primary').click()`);
  assert.deepEqual(await evaluate(`Promise.race([preferences.closed.then(result=>result?.values),new Promise(done=>setTimeout(()=>done("timeout"),3000))])`),
    {fast:false,speed:5,mode:"Release"});
  console.log("PASS Flex proportions, lazy menu, roving tabs, scalar controls, live updates and hidden-panel validation");

  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    window.progressView = ui.open(ui.Dialog({title:"Progress",children:[
      ui.Progress({label:"Waiting",motion:"none"}),
      ui.Progress({label:"Review",value:2,max:5,motion:"none"})
    ]}));
  }`);
  for (const width of [1080, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: false });
    const bars = await evaluate(`[...progressView.element.querySelectorAll("progress")].map(bar => {
      const track = bar.nextElementSibling;
      const fill = getComputedStyle(track, "::after");
      const transform = new DOMMatrix(fill.transform);
      const trackWidth = track.getBoundingClientRect().width;
      const ratio = parseFloat(fill.width) * transform.a / trackWidth;
      return { position: bar.position, solid: fill.backgroundImage === "none" && fill.backgroundColor !== "rgba(0, 0, 0, 0)",
        start: Number((transform.e / trackWidth).toFixed(3)),
        ratio: Number(ratio.toFixed(2)), animation: fill.animationName };
    })`);
    assert.deepEqual(bars[0], { position: -1, solid: true, start: 0.375, ratio: 0.25, animation: "none" });
    assert.deepEqual(bars[1], { position: 0.4, solid: true, start: 0, ratio: 0.4, animation: "none" });
  }
  await evaluate("progressView.close()");
  console.log("PASS static progress shows a centered waiting segment or the supplied fraction at both widths");

  await evaluate(`{
    const ui=InteractionUI.dialogUi;
    const quiet=ui.open(ui.Dialog({title:"No motion",motion:"none",children:[
      ui.Toast({text:"Saved"}),ui.Text({text:"Busy",motion:"shimmer"})
    ]}));
    window.quietMotion=quiet.element.getAnimations({subtree:true}).map(a=>a.transitionProperty||a.animationName);
    quiet.close();
    window.edits=[];
    window.grouped=ui.open(ui.Dialog({title:"Grid",children:[
      ui.Grid({minColumnWidth:185,children:[
        ui.Card({title:"Profile",children:[ui.SearchInput({name:"term",label:"Filter",required:false})]}),
        ui.Box({padding:"sm",children:[ui.PasswordInput({name:"key",label:"Key",motion:{focus:{effect:"ring",durationMs:360,delayMs:20,repeat:1}}})]})
      ]}),
      ui.Pagination({label:"Details",pageSize:1,children:[
        ui.Popover({label:"Help",children:[ui.Text({text:"Hello"})]}),
        ui.Drawer({label:"Options",children:[ui.NumberInput({name:"count",label:"Count",step:0.5,min:0,max:2,defaultValue:1})]})
      ]}),
      ui.Toast({text:"Ready"})
    ]}),{onChange:e=>{edits.push(e)}});
    window.group=grouped.element;
    window.grid=group.querySelector('[data-ui=grid]');
    window.help=group.querySelector('dext-ui-overlay > button');
    window.drawer=group.querySelector('[data-drawer] > button');
    window.nextPage=group.querySelector('[aria-label="Next page"]');
  }`);
  assert.deepEqual(await evaluate("quietMotion"),[], "surface preference disables dialog and child motion");
  assert.equal(await evaluate("grid.children[1].offsetTop>grid.children[0].offsetTop && grid.scrollWidth<=grid.clientWidth"),true);
  await send("Emulation.setDeviceMetricsOverride", { width: 880, height: 640, deviceScaleFactor: 1, mobile: false });
  assert.equal(await evaluate("grid.children[1].offsetTop===grid.children[0].offsetTop"),true);
  const timing = await evaluate(`{
    const field = group.querySelector('input[type=password]');
    field.focus();
    const effect = field.closest('fieldset').getAnimations().find(a=>a.id==='dext-interact')?.effect.getTiming();
    [document.activeElement === field, effect?.duration, effect?.delay, effect?.iterations];
  }`);
  assert.deepEqual(timing, [true,360,20,2]);
  await fillField("group.querySelector('input[type=password]')","sensitive");
  await fillField("group.querySelector('input[type=search]')","filter");
  assert.equal(await evaluate("edits.length>0 && !JSON.stringify(edits).includes('sensitive')"),true);
  await evaluate("help.focus()");
  await key("Enter", 13);
  assert.equal(await evaluate("group.querySelector(':popover-open')?.getBoundingClientRect().height>20"),true);
  await key("Escape", 27);
  assert.equal(await evaluate("group.open && !group.querySelector(':popover-open')"),true);
  await evaluate("nextPage.click();drawer.click()");
  await fillField("group.querySelector('input[type=number]')","0.5");
  await key("Escape", 27);
  await evaluate(`group.querySelector('[aria-label="Previous page"]').click();grouped.setErrors({count:"Check number"})`);
  assert.equal(await evaluate(`group.querySelector('[data-drawer] > :popover-open input')?.value`),"0.5");
  await evaluate(`grouped.setErrors({});grouped.setValues({count:0});group.querySelector('[data-drawer] header button').click();
    group.querySelector('dext-ui-toast button').click()`);
  assert.equal(await evaluate("group.querySelector('dext-ui-toast').hidden"),true);
  await evaluate("group.querySelector('.interaction-primary').click()");
  assert.deepEqual(await evaluate(`Promise.race([grouped.closed.then(result=>result?.values),new Promise(done=>setTimeout(()=>done("timeout"),3000))])`),
    {term:"filter",key:"sensitive",count:0});
  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: false });
  console.log("PASS responsive Grid, page and overlay keyboard navigation, validation, numeric updates and password isolation");

  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    window.eventsSeen = [];
    window.panel = ui.open(ui.Dialog({title:"Components",children:[
      ui.Toolbar({label:"Actions",children:[ui.Button({id:"run",action:"build",label:"Run",icon:"play"})]}),
      ui.Input({name:"name",id:"entry",label:"Name"}),
      ui.Progress({id:"bar",label:"Progress",value:0}),
      ui.Tabs({id:"tabs",label:"Mode",value:"a",children:[
        ui.Tab({title:"A",value:"a",children:[]}), ui.Tab({title:"B",value:"b",children:[]})
      ]}),
      ui.Pagination({id:"pages",label:"Pages",pageSize:1,defaultValue:2,children:[ui.Text({text:"First"}),ui.Text({text:"Second"})]}),
      ui.Button({id:"commit",intent:"submit",action:"save",label:"Save"})
    ]}),{
      onOpen(view){eventsSeen.push("open");view.updateComponent("bar",{value:10})},
      onEvent(event,view){
        eventsSeen.push([event.id,event.value ?? event.action]);
        if(event.id==="run") view.updateComponent("bar",{value:50});
      },
      onClose(result){eventsSeen.push(result.status)}
    });
    window.surface=panel.element;
    window.runButton=surface.querySelector('[data-ui=toolbar] button');
    window.commitButton=surface.querySelector('[type=submit]');
    window.editorInput=surface.querySelector('input');
    window.navTabs=surface.querySelectorAll('[role=tab]');
  }`);
  assert.deepEqual(await evaluate("[runButton.disabled,commitButton.disabled,surface.querySelector('progress').value]"),[false,true,10]);
  await evaluate("runButton.focus()");
  await key("Enter",13);
  assert.deepEqual(await evaluate("[surface.open,surface.querySelector('progress').value,eventsSeen]"),[true,50,["open",["run","build"]]]);
  await evaluate("panel.updateComponent('run',{icon:'debug-stop',label:'Stop'})");
  assert.deepEqual(await evaluate("[document.activeElement===runButton,runButton.textContent,runButton.firstElementChild.className]"),
    [true,"Stop","codicon codicon-debug-stop"]);
  await fillField("editorInput","draft");
  await evaluate(`editorInput.setSelectionRange(1,4);panel.updateComponent("bar",{value:80});panel.updateComponent("run",{loading:true})`);
  assert.deepEqual(await evaluate("[document.activeElement===editorInput,editorInput.value,editorInput.selectionStart,editorInput.selectionEnd,runButton.disabled,runButton.getAttribute('aria-busy')]"),
    [true,"draft",1,4,true,"true"]);
  await evaluate("navTabs[1].click()");
  assert.deepEqual(await evaluate("[eventsSeen.at(-1),navTabs[0].getAttribute('aria-selected')]"),[["tabs","b"],"true"]);
  await evaluate("panel.updateComponent('tabs',{value:'b'});surface.querySelector('[aria-label=\"Previous page\"]').click()");
  assert.deepEqual(await evaluate("[eventsSeen.at(-1),navTabs[1].getAttribute('aria-selected'),surface.querySelector('[data-ui-page]').hidden]"),[["pages",1],"true",false]);
  await evaluate("panel.reset()");
  assert.deepEqual(await evaluate("[editorInput.value,runButton.disabled,navTabs[0].getAttribute('aria-selected'),surface.querySelector('[data-ui-page]').hidden]"),["",false,"true",true]);
  await evaluate("panel.updateComponent('entry',{value:'ready'});commitButton.click()");
  assert.equal(await evaluate("Promise.race([panel.closed.then(result=>result.action),new Promise(done=>setTimeout(()=>done('timeout'),3000))])"),"save");
  assert.deepEqual(await evaluate("eventsSeen.slice(-2)"),[["commit","save"],"submitted"]);
  console.log("PASS body actions, focus and selection retention, controlled tabs, local pagination, reset and lifecycle");

  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    window.review = ui.open(ui.Dialog({ title: "Review", children: [
      ui.Pagination({ id: "review", label: "Review", total: 3, pageSize: 1, value: 1,
        children: [ui.Text({ text: "First" })] })
    ] }), { onEvent(event, view) {
      if (event.component === "Pagination") {
        window.deliverReviewPage = () => view.updateComponent(event.id, {
          value: event.value, children: [ui.Text({ text: "Page " + event.value })]
        });
      }
    } });
    window.reviewPage = review.element.querySelector("[data-ui-page]");
    window.reviewNav = review.element.querySelector("nav");
  }`);
  for (const [button, page] of [[1, 2], [1, 3], [0, 2]]) {
    const waiting = await evaluate(`{
      for (const a of reviewPage.getAnimations()) a.finish();
      const previous=reviewPage.textContent;
      reviewNav.querySelectorAll("button")[${button}].click();
      [reviewPage.textContent===previous,reviewPage.getAnimations().some(a=>a.id==='dext-page' && a.playState==='running')];
    }`);
    assert.deepEqual(waiting,[true,false],'the current page stays readable while waiting for data');
    assert.equal(await evaluate("deliverReviewPage();reviewPage.getAnimations().some(a=>a.id==='dext-page')"),true);
    assert.deepEqual(await evaluate("[reviewPage.textContent,reviewNav.querySelector('span').textContent]"),
      ["Page " + page, page + " / 3"]);
  }
  await evaluate("review.updateComponent('review', {value:1,total:1,children:[]})");
  assert.equal(await evaluate("reviewNav.hidden"), true);
  await evaluate("review.updateComponent('review', {value:1,total:5,children:[]})");
  assert.deepEqual(await evaluate("[reviewNav.hidden,reviewNav.querySelector('span').textContent]"), [false,"1 / 5"]);
  await evaluate("review.reset()");
  assert.deepEqual(await evaluate("[reviewPage.textContent,reviewNav.querySelector('span').textContent]"), ["First", "1 / 3"]);
  await evaluate("review.close()");
  console.log("PASS on-demand pagination, forward and back requests and reset");

  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    window.remoteEvents = [];
    window.pageData = [{id: 1, name: "One"}, {id: 2, name: "Two"}];
    const pagination = {pageSize: 1, total: 2, value: 1};
    window.remoteView = ui.open(ui.Dialog({title: "Remote data", children: [
      ui.Table({id:"remoteTable", label:"Results", rowKey:"id", columns:[{key:"name",title:"Name",sortable:true}],
        pagination, dataSource: [pageData[0]], selectable:true, searchable:true}),
      ui.List({id:"remoteList", pagination, dataSource:["First"]})
    ]}), {onEvent(event, view) {
      remoteEvents.push([event.type, event.value]);
      if (event.type === "queryChange") {
        const {page, search} = event.value;
        const changes = {pagination: {...pagination, value:page}};
        view.updateComponent(event.id, {...changes, dataSource: event.id === "remoteList" ?
          ["List " + page] : [pageData[page - 1]]});
      }
    }});
    window.remote = selector => remoteView.element.querySelector(selector);
    window.remoteNext = () => remote('[aria-label="Next page"]').click();
    window.remoteBack = () => remote('[aria-label="Previous page"]').click();
    window.rowSelection = () => remote('tbody input[type=checkbox]');
  }`);
  await evaluate("rowSelection().click()");
  await evaluate("remoteNext()");
  assert.equal(await evaluate("remote('tbody').textContent.includes('Two')"), true);
  await evaluate("rowSelection().click()");
  await evaluate("remoteBack()");
  assert.equal(await evaluate("rowSelection().checked"), true);
  await evaluate("rowSelection().click()");
  assert.deepEqual(await evaluate("remoteEvents.filter(entry => entry[0] === 'selectionChange').map(entry=>entry[1])"),
    [[1],[1,2],[2]]);
  await evaluate("remote('thead button').click()");
  assert.equal(await evaluate("remoteEvents.at(-1)[0]"), "queryChange");
  await evaluate("remote('input[type=search]').value='remote';remote('input[type=search]').dispatchEvent(new Event('input',{bubbles:true}))");
  assert.equal(await evaluate("remoteEvents.at(-1)[1].search"), "remote");
  assert.equal(await evaluate("remote('tbody').textContent.includes('One')"), true);
  await evaluate("remoteView.element.querySelectorAll('[aria-label=\"Next page\"]')[1].click()");
  assert.equal(await evaluate("remoteView.element.textContent.includes('List 2')"), true);
  await evaluate("remoteView.updateComponent('remoteTable', {selectedRowKeys: []})");
  assert.equal(await evaluate("rowSelection().checked"), false);
  await evaluate("remoteView.close()");
  console.log("PASS on-demand List and Table, cross-page selection, navigation and query controls");

  for (const identified of [false, true]) {
    const { initial, edited, restored, explicit, afterTitle } = await evaluate(`(${checkReset.toString()})(${identified})`);
    assert.deepEqual(initial, ["First", false, false, false, "Z", true]);
    assert.deepEqual(edited, ["Second", true, true, true, "A", false]);
    if (identified) {
      assert.equal(afterTitle, true, "renaming a disclosure preserves the user's open state");
      assert.deepEqual(explicit, [false, false], "explicit close wins even when the declaration already said false");
    }
    assert.deepEqual(restored, initial, "reset restores local state with and without public IDs");
  }
  for (const action of ["replace", "reuse", "unrelated", "reset", "cancel"]) {
    const result = await evaluate(`(${checkQueuedRows.toString()})(${JSON.stringify(action)})`);
    assert.deepEqual(result.events, action === "unrelated" ? ["click", "rowClick"] : ["click"], action);
    assert.deepEqual(result.disabled, action === "cancel" ? [] : [false, false], action);
  }
  console.log("PASS anonymous reset, explicit close, stale and retained row events, cancellation and unlock");

  await evaluate(`{
    const { ui, composeUiForm, openLiveRequest, AgentInputView } = InteractionUI;
    window.localMessages=[];
    window.localCards=new AgentInputView(()=>{},(state,response)=>localMessages.push(response));
    localCards.setRunning(true);
    document.body.prepend(localCards.element);
    window.localRows=[{id:1,title:"Alpha",body:"一号"}, {id:2,title:"Beta",body:"二号"}];
    const form=composeUiForm(ui.Form({title:"Running report",children:[
      ui.Table({label:"Metadata",columns:["Label"],rows:[["Snapshot"]]}),
      ui.List({id:"report",rowKey:"id",dataSource:localRows,searchable:true,pagination:{pageSize:1},
        itemTemplate:ui.Disclosure({title:ui.field("title"),children:[ui.Markdown({source:ui.field("body")})]})}),
      ui.Table({id:"grid",label:"Rows",rowKey:"id",columns:[{key:"title",title:"Name",sortable:true}],
        dataSource:localRows,searchable:true,pagination:{pageSize:1},selectable:true})
    ]}),true);
    window.localRequest=openLiveRequest({form,status:"waiting"},{onEvent(){},onChange(){}},undefined,
      update=>localCards.updateUi(structuredClone({...update,requestId:"report",sessionId:"s",turnId:"t"})),()=>{});
    localRequest.start();
    window.reportElement=selector=>localCards.element.querySelector('dext-ui-data '+selector);
    window.reportSearch=reportElement('input[type=search]');
  }`);
  const clickReport = async selector => {
    const point = await evaluate(`{const el=reportElement(${JSON.stringify(selector)});el.scrollIntoView({block:'center'});
      const r=el.getBoundingClientRect();({x:r.left+r.width/2,y:r.top+r.height/2})}`);
    for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  };
  await clickReport('input[type=search]');
  await send('Input.insertText',{text:'二号'});
  await key('Enter',13);
  await clickReport('summary');
  await clickReport('input[type=search]');
  await evaluate(`localRows[1]={...localRows[1],title:'Updated'};
    localRequest.handle.updateComponent('report',{dataSource:[...localRows].reverse()});
    localRequest.handle.updateComponent('grid',{dataSource:[...localRows].reverse()})`);
  assert.deepEqual(await evaluate(`[document.activeElement===reportSearch,reportSearch.value,reportElement('details').open,
    reportElement('summary').textContent,reportElement('tbody td:last-child').textContent,localMessages.length]`),
    [true,'二号',true,'Updated','Updated',0]);
  assert.equal(await evaluate(`reportElement('[data-ui=empty]').checkVisibility()`), false, 'live updates keep the matched list free of empty hints');
  await evaluate(`localRequest.handle.close();localCards.element.querySelector('details').open=true;
    localCards.element.querySelectorAll('details:not(dext-ui-data details)').forEach(d=>d.open=true)`);
  assert.deepEqual(await evaluate(`[reportElement('input').value,reportElement('details').open,
    reportElement('summary').textContent,!!reportElement('input[type=checkbox]')]`),['二号',true,'Updated',false]);
  await clickReport('input[type=search]'); await key('Escape',27);
  await clickReport('[aria-label="Next page"]');
  await clickReport('th button');
  assert.deepEqual(await evaluate(`[reportElement('summary').textContent,localMessages.length]`),['Alpha',0]);
  await evaluate('localCards.dispose();localCards.element.remove()');
  console.log('PASS live data updates preserve search focus and expansion, then close into local browsing without form events');

  // Local and hosted views share submission, cancellation and busy rules.
  await evaluate(`{
    const ui=InteractionUI.dialogUi;
    window.confirmView=ui.Dialog({title:"Confirm",children:[ui.Text({text:"Continue?"})]});
    window.awaitClosed=handle=>Promise.race([handle.closed,new Promise((_,fail)=>setTimeout(()=>fail(new Error("Dialog did not close")),3000))]);
    window.actions=0;
    window.liveDialog=ui.open(confirmView,{onAction:async()=>{actions++;await new Promise(done=>window.releaseAction=done);return "submit";}});
    window.submitLocal=liveDialog.element.querySelector(".interaction-primary");
    submitLocal.click();submitLocal.click();
  }`);
  assert.deepEqual(await evaluate("[actions,submitLocal.disabled,liveDialog.element.open]"),[1,true,true]);
  assert.equal(await evaluate("releaseAction();awaitClosed(liveDialog).then(result=>result.status)"),"submitted");
  assert.equal(await evaluate(`{
    window.cancelled=false;
    const handle=InteractionUI.dialogUi.open(confirmView,{onCancel:async()=>{await Promise.resolve();cancelled=true;}});
    handle.element.querySelector('[aria-label="Close interaction"]').click();
    awaitClosed(handle).then(result=>cancelled && result.status==="cancelled");
  }`),true);
  assert.equal(await evaluate(`{
    const handle=InteractionUI.dialogUi.open(confirmView,{onCancel:()=>{throw new Error("unexpected cancellation")}});
    handle.close();awaitClosed(handle).then(result=>result===undefined);
  }`),true);
  await evaluate(`{
    window.profiles=[{id:"native",label:"Native",command:"native",models:"default"},
      {id:"discovered",label:"Discover",command:"discover"}];
    window.settingsResult=InteractionUI.editAgentSettings(profiles);
    window.settingsDialog=document.querySelector("dialog[open]");
    window.setting=name=>settingsDialog.querySelector('input[aria-label="'+name+'"]');
    window.selectAgent=index=>{
      settingsDialog.querySelector(".interaction-select > button").click();
      settingsDialog.querySelectorAll("[role=option]")[index].click();
    };
  }`);
  await fillField('setting("CLI command")',"local-draft");
  await evaluate("selectAgent(1)");
  assert.deepEqual(await evaluate(`[setting("CLI command").value,setting("Supported models").closest("fieldset").hidden]`),["discover",true]);
  await evaluate("selectAgent(0)");
  assert.deepEqual(await evaluate(`[setting("CLI command").value,setting("Supported models").value]`),["local-draft","default"]);
  await writeFile(join(artifacts, "agent-settings.png"), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  await fillField('setting("Supported models")',", ,");
  await evaluate("settingsDialog.querySelector('.interaction-primary').click()");
  assert.equal(await evaluate(`settingsDialog.open && setting("Supported models").getAttribute("aria-invalid")==="true"`),true);
  await fillField('setting("Supported models")',"one, two");
  await evaluate("settingsDialog.querySelector('.interaction-primary').click()");
  assert.deepEqual(await evaluate("settingsResult"),{id:"native",command:"local-draft",models:"one, two"});
  const reopenSettings = () => evaluate(`{
    window.settingsResult=InteractionUI.editAgentSettings(profiles);
    window.settingsDialog=document.querySelector("dialog[open]");
    void 0;
  }`);
  await reopenSettings();
  await fillField('setting("Supported models")',"");
  await evaluate("settingsDialog.querySelector('.interaction-primary').click()");
  assert.deepEqual(await evaluate("settingsResult"),{id:"native",command:"native",models:""});
  await reopenSettings();
  await evaluate("selectAgent(1);settingsDialog.querySelector('.interaction-primary').click()");
  assert.deepEqual(await evaluate("settingsResult"),{id:"discovered",command:"discover"});
  await reopenSettings();
  await key("Escape",27);
  assert.equal(await evaluate("settingsResult.then(value=>value===undefined)"),true);
  console.log("PASS Agent settings profile drafts, discovery, validation, submit and cancel");

  // Exercise the same managed dialog as the sidebar, with deterministic host replies.
  await evaluate(`window.mcpPosts=[];window.mcp=new InteractionUI.McpAssistantView({
    post:message=>mcpPosts.push(message),beforeOpen:()=>{}
  });mcp.open();window.assistant=document.querySelector('.mcp-assistant-dialog');
    window.act=()=>assistant.querySelector('.interaction-primary').click();
    window.docInput=assistant.querySelector('textarea');`);
  assert.equal(await evaluate(`document.activeElement===docInput && docInput.maxLength===80000 && !assistant.querySelector('form form')`), true);
  assert.equal(await evaluate(`{const r=assistant.getBoundingClientRect();r.left>=0 && r.right<=innerWidth}`), true);
  await writeFile(join(artifacts, "mcp-start.png"), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  await evaluate(`docInput.value='x'.repeat(80000);act();window.firstId=mcpPosts[0].requestId`);
  await key("Escape",27);
  assert.equal(await evaluate("mcpPosts[0].document.length"), 80000);
  await evaluate("docInput.value='Example'");
  await evaluate(`mcp.updateExecution(firstId,true);act()`);
  assert.deepEqual(await evaluate("mcpPosts.map(x=>x.type)"), ["generateMcp", "stopExecution"]);
  assert.deepEqual(await evaluate("[assistant.open, mcpPosts[1].turnId===firstId, assistant.isConnected]"), [true,true,true]);
  await evaluate(`mcp.updateExecution(firstId,false);act();window.req=mcpPosts.at(-1).requestId;
    window.draftServer={name:'docs',transport:'http',url:'https://example.test'};
    mcp.generated(firstId,draftServer);
    mcp.progress(req,{phase:'status',text:'Reading documentation'});`);
  assert.equal(await evaluate(`assistant.textContent.includes('Reading documentation') && assistant.querySelectorAll('fieldset:not([hidden])').length===1`), true);
  await evaluate(`mcp.generated(req,draftServer);
    mcp.updateExecution(req,false);
    assistant.querySelector('input[value=global]').click();`);
  assert.equal(await evaluate(`{const process=assistant.querySelector('.mcp-assistant-process summary span:first-child');
    const submit=assistant.querySelector('.interaction-primary').getBoundingClientRect();
    process.getBoundingClientRect().height<30 && submit.top>=0 && submit.bottom<=innerHeight}`), true, "review action and process heading fit a narrow viewport");
  await writeFile(join(artifacts, "mcp-review.png"), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  await evaluate(`
    window.manifest=assistant.querySelector('textarea[aria-label="Review configuration"]');
    manifest.focus();manifest.value=JSON.stringify({...draftServer,url:''});
    manifest.dispatchEvent(new Event('input',{bubbles:true}));act();`);
  assert.equal(await evaluate("mcpPosts.at(-1).type"), "generateMcp", "invalid edited configuration stays local");
  assert.equal(await evaluate(`manifest.getAttribute('aria-invalid')==='true'
    && document.getElementById(manifest.getAttribute('aria-errormessage')).textContent.includes("Check url")
    && assistant.querySelector('.interaction-primary').disabled`), true);
  await evaluate(`manifest.value='{';manifest.dispatchEvent(new Event('input',{bubbles:true}));act();`);
  assert.equal(await evaluate(`document.getElementById(manifest.getAttribute('aria-errormessage')).textContent`),
    "Configuration must be valid JSON.");
  assert.equal(await evaluate(`{
    const error=document.getElementById(manifest.getAttribute('aria-errormessage')).getBoundingClientRect();
    const actions=assistant.querySelector('.interaction-actions').getBoundingClientRect();
    error.height>0 && error.top>=assistant.getBoundingClientRect().top && error.bottom<=actions.top && document.activeElement===manifest
  }`), true, "field errors stay visible above the sticky actions without moving focus");
  await writeFile(join(artifacts, "mcp-validation.png"), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  await evaluate(`manifest.value=JSON.stringify({...draftServer,url:'https://another.test',timeoutMs:8000});
    manifest.dispatchEvent(new Event('input',{bubbles:true}));act();window.discovery=mcpPosts.at(-1).requestId;
    mcp.toolsDiscovered(req,[{name:'stale'}]);`);
  assert.equal(await evaluate("manifest.hasAttribute('aria-invalid')"), false);
  assert.equal(await evaluate("mcpPosts.at(-1).type"), "prepareMcp");
  assert.equal(await evaluate("mcpPosts.at(-1).server.timeoutMs"), 8000);
  assert.equal(await evaluate(`document.activeElement===manifest && assistant.querySelector('.interaction-primary').disabled`), true);
  await evaluate(`mcp.toolsDiscovered(discovery,[{name:'read'},{name:'edit',description:'Modify files'}]);
    assistant.querySelector('input[value=edit]').click();act();act();`);
  assert.deepEqual(await evaluate(`mcpPosts.filter(x=>x.type==='createMcp').map(x=>[x.scope,x.selectedTools,x.server.url])`),
    [["global", ["read"], "https://another.test"]]);
  await evaluate(`window.saveId=mcpPosts.at(-1).requestId;mcp.fail(saveId,'Write failed');act();mcp.created(saveId)`);
  assert.equal(await evaluate("assistant.open && mcpPosts.at(-1).requestId!==saveId"), true);
  await evaluate(`mcp.created(mcpPosts.at(-1).requestId);mcp.open()`);
  await waitForDialogExit();
  assert.equal(await evaluate(`!assistant.isConnected && document.querySelector('.mcp-assistant-dialog textarea').value===''`), true);
  await evaluate(`{
    const next=document.querySelector('.mcp-assistant-dialog');
    next.querySelector('textarea').value='Large tool list';
    next.querySelector('.interaction-primary').click();
    const id=mcpPosts.at(-1).requestId;
    mcp.generated(id,draftServer);
    mcp.updateExecution(id,false);
  }`);
  await evaluate("document.querySelector('.mcp-assistant-dialog .interaction-primary').click()");
  assert.equal(await evaluate("mcpPosts.at(-1).type"), "prepareMcp");
  await evaluate(`{
    mcp.toolsDiscovered(mcpPosts.at(-1).requestId,Array.from({length:1000},(_,i)=>({name:'tool-'+i})));
  }`);
  assert.equal(await evaluate(`document.querySelectorAll('.mcp-assistant-tools input:checked').length`),1000);
  await key("Escape", 27);
  await waitForDialogExit();
  assert.equal(await evaluate(`!document.querySelector('.mcp-assistant-dialog')`), true);
  // A field answer is text, so dropped files and pasted images both arrive as
  // `@path` at the caret the reader left behind.
  await evaluate(`window.fileForm=new InteractionUI.InteractionForm(InteractionUI.parseUiForm({title:'Files',fields:[{id:'note',type:'input',label:'Note',multiline:true}]}),()=>{},{},draft=>{window.fileDraft=draft;},createField);
    document.body.append(fileForm.element);window.noteField=fileForm.element.querySelector('textarea');noteField.focus();`);
  await evaluate(`{const data=new DataTransfer();data.setData('text/uri-list','file:///repo/a.ts');
    noteField.dispatchEvent(new DragEvent('dragover',{dataTransfer:data,bubbles:true,cancelable:true}));
    noteField.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`waitChips(fileForm.element,1)`),1);
  assert.equal(await evaluate(`fileDraft.note.value`), "@a.ts ");
  await evaluate(`{const data=new DataTransfer();data.items.add(new File(['x'],'p.png',{type:'image/png'}));
    noteField.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`waitChips(fileForm.element,2)`),2);
  const expectedSource = "@a.ts @.dext-global/attachments/p.png ";
  assert.equal(await evaluate(`fileDraft.note.value`), expectedSource);
  assert.equal(await evaluate(`!!fileForm.element.querySelector('.file-drop-active')`), false);
  await key("a",65,2);
  await evaluate(`noteField.dispatchEvent(new ClipboardEvent('copy',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))`);
  assert.equal(await evaluate(`window.copied`),expectedSource,"copy decodes the complete references instead of exposing Monaco tokens");
  await evaluate(`fileForm.disable();fileForm.element.remove()`);
  const attachment = ".dext-global/attachments/6ba0ee58244ae270b77dd205.png";
  const codeReference = "src/review.ts#L3,1-L4,2";
  const feedback = `除了要滚动到对应天赋树节点外，还要打开那个节点的气泡说明 @${attachment} ，代码见 @${codeReference}`;
  await evaluate(`window.chipForm=new InteractionUI.InteractionForm(InteractionUI.parseUiForm({title:'Review',presentation:'dialog',fields:[{id:'feedback',type:'input',label:'补充说明',required:false,multiline:true}],actions:[{id:'revise',label:'补充说明，重新制定方案',requires:['feedback'],primary:true}]}),(result)=>{window.chipReply=result;},{feedback:{type:'input',value:${JSON.stringify(feedback)}}},()=>{},createField);
    window.chipDialog=new InteractionUI.InteractionDialog(chipForm);document.body.append(chipDialog.element);chipDialog.open();window.chipEditor=chipForm.element.querySelector('.interaction-reference-field');`);
  assert.equal(await evaluate(`chipEditor.contains(document.activeElement)`), true, "opening the dialog focuses its first Monaco field");
  assert.equal(await evaluate(`waitChips(chipEditor,2)`), 2, "attachment and code references each render one chip");
  assert.equal(await evaluate(`[...chipEditor.querySelectorAll('.dext-ref-chip')].some(chip=>chip.textContent.includes('review.ts 3-4'))`), true, "a code reference shows its compact label");
  assert.equal(await evaluate(`chipEditor.querySelector('.dext-ref-chip').textContent.includes('…')`), true, "a narrow field elides the chip label");
  const referenceScreenshot = await send("Page.captureScreenshot");
  await writeFile(join(artifacts, "reference-field.png"), Buffer.from(referenceScreenshot.data, "base64"));
  await evaluate(`{const data=new DataTransfer();data.items.add(new File(['x'],'p.png',{type:'image/png'}));
    chipEditor.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`waitChips(chipEditor,3)`), 3, "a pasted image becomes a chip");
  await evaluate(`{const data=new DataTransfer();data.setData('text/uri-list','file:///repo/a.ts');const target=chipEditor.querySelector('textarea');
    target.dispatchEvent(new DragEvent('dragover',{dataTransfer:data,bubbles:true,cancelable:true}));
    target.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`waitChips(chipEditor,4)`), 4, "a dropped file becomes a chip");
  const chipBox = JSON.parse(await evaluate(`{const chip=[...chipEditor.querySelectorAll('.dext-ref-chip')].find(chip=>chip.textContent.includes('p.png'));const range=document.createRange();const close=chip.textContent.lastIndexOf('×');range.setStart(chip.firstChild,close);range.setEnd(chip.firstChild,close+1);const box=range.getBoundingClientRect();JSON.stringify({x:box.left+box.width/2,y:box.top+box.height/2})}`));
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: chipBox.x, y: chipBox.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: chipBox.x, y: chipBox.y, button: "left", clickCount: 1 });
  assert.equal(await evaluate(`waitChips(chipEditor,3)`), 3, "× removes just that reference");
  // A copy from a VS Code editor arrives as its `@path`, not as the code itself.
  const pastedCode = "export interface AgentProfile {\n  id: string;\n}";
  await evaluate(`window.clipboardStub.read=async()=>({text:'@src/review.ts#L5,1-L6,2',contextAttached:false,codeReference:{expression:'@src/review.ts#L5,1-L6,2',payload:'src/review.ts#L5,1-L6,2'}});
    {const data=new DataTransfer();data.setData('text/plain',${JSON.stringify(pastedCode)});
    chipEditor.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`waitChips(chipEditor,4)`), 4, "pasted editor code becomes a reference chip");
  assert.equal(await evaluate(`chipEditor.querySelector('textarea').value.includes('AgentProfile')`), false, "the copied file content never lands in the answer");
  // Ctrl/Cmd+Shift+V keeps the copied text itself, exactly as the Composer's own
  // shortcut does, so a form answer can still hold literal code.
  await evaluate(`window.clipboardStub.read=async(purpose)=>purpose==='text'
    ? {text:${JSON.stringify(pastedCode)},contextAttached:false}
    : {text:'@src/review.ts#L7,1-L8,2',contextAttached:false,codeReference:{expression:'@src/review.ts#L7,1-L8,2',payload:'src/review.ts#L7,1-L8,2'}};
    chipEditor.querySelector('textarea').focus();`);
  await key("v", 86, 10);
  assert.equal(await evaluate(`new Promise(done=>setTimeout(()=>done(chipEditor.querySelector('textarea').value.includes('AgentProfile')),50))`), true, "Ctrl+Shift+V pastes literal text");
  // The pasted lines can push other chips out of Monaco's rendered lines, so the
  // raw paste is judged by the answer the form submits.
  assert.equal(await evaluate(`chipEditor.querySelector('textarea').value.includes('src/review.ts#L7')`), false, "the raw paste inserts no reference");
  await evaluate(`window.clipboardStub.read=async()=>undefined;
    {const data=new DataTransfer();data.setData('text/plain',' notes');
    chipEditor.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}`);
  assert.equal(await evaluate(`new Promise(done=>setTimeout(()=>done(chipEditor.querySelector('textarea').value.includes('notes')),50))`), true, "an ordinary paste keeps its text");
  await evaluate(`chipForm.element.querySelector('button[type=submit]').click()`);
  const chipAnswer = await evaluate(`chipReply.answers.feedback.value`);
  assert.equal(chipAnswer.includes(attachment), true, "an untouched path stays whole in the answer");
  assert.equal(chipAnswer.includes("attachments/p.png"), false, "the removed path is gone from the answer");
  assert.equal(chipAnswer.includes("@a.ts"), true, "a dropped file reaches the answer as @path");
  assert.equal(chipAnswer.includes(`@${codeReference}`), true, "a code reference keeps its range in the answer");
  assert.equal(chipAnswer.includes("@src/review.ts#L5,1-L6,2"), true, "a pasted code reference reaches the answer");
  assert.equal(chipAnswer.includes("AgentProfile"), true, "Ctrl+Shift+V keeps the copied text instead of turning it into a reference");
  await evaluate(`chipDialog.element.remove()`);
  // A composed plain-text answer must not paint Monaco's clipped 1px IME textarea
  // across the line: only a reference draft needs that workaround, prose does not.
  await evaluate(`window.plainForm=new InteractionUI.InteractionForm(InteractionUI.parseUiForm({title:'Plain',fields:[{id:'note',type:'input',label:'补充说明',multiline:true}]}),()=>{},{},()=>{},createField);
    document.body.append(plainForm.element);window.plainEditor=plainForm.element.querySelector('.interaction-reference-field');`);
  await evaluate("new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  await evaluate(`plainEditor.querySelector('textarea').focus()`);
  await send("Input.insertText", { text: "只想小改一点" });
  await send("Input.imeSetComposition", { text: "hou", selectionStart: 3, selectionEnd: 3 });
  await evaluate("new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done)))");
  const ime = JSON.parse(await evaluate(`{const ta=plainEditor.querySelector('textarea.ime-input'),cursor=plainEditor.querySelector('.cursors-layer > .cursor');
    JSON.stringify({focused:document.activeElement===ta,opacity:getComputedStyle(ta).opacity,cursor:getComputedStyle(cursor).visibility,visibleText:plainEditor.querySelector('.view-lines').textContent})}`));
  assert.equal(ime.focused, true, "native IME keeps focus on a form answer");
  assert.equal(ime.opacity, "0", "the clipped IME textarea never paints a stripe across the answer");
  assert.equal(ime.cursor, "visible", "the answer keeps its caret while composing");
  assert.ok(ime.visibleText.includes("hou"), "composition text stays visible in the editor");
  await send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  await evaluate(`new Promise((done)=>requestAnimationFrame(()=>requestAnimationFrame(done))).then(()=>plainForm.element.remove())`);
  await evaluate(`{
    const ui = InteractionUI.dialogUi;
    InteractionUI.registerMarkdownImages({postMessage({source,video}){
      if (!video) window.postMessage({type:"markdownImage",source,uri:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="},"*");
    }});
    InteractionUI.registerEditor(ReferenceUI.createMonacoField);
    window.observed=[];
    window.imageEntry = new Promise((resolve, reject) => {
      const timer=setTimeout(()=>reject(new Error("Image motion did not load")),4000);
      const observe=event=>{
        const img=event.target;
        if (!(img instanceof HTMLImageElement) || img.alt!=="Preview") return;
        document.removeEventListener("load",observe,true);
        clearTimeout(timer);
        resolve([img.alt,img.getAnimations().find(a=>a.id==="dext-image")?.effect.getTiming().duration]);
      };
      document.addEventListener("load",observe,true);
    });
    window.dataView=ui.open(ui.Dialog({title:"Release",children:[
      ui.Input({name:"name",label:"Name",defaultValue:"main",rules:[{minLength:3,message:"Too short"}]}),
      ui.PasswordInput({name:"password",label:"Secret"}),
      ui.Menu({id:"tools",label:"Tools",items:[{action:"save",group:"File",submenu:"Export",label:"Save",icon:"save",checked:"mixed",description:"<all>"}]}),
      ui.Table({id:"rows",label:"Builds",columns:[{key:"age",title:"Age",sortable:true}],rowKey:"id",
        dataSource:[{id:"a",age:11},{id:"b",age:2}],selectable:true,pagination:{pageSize:1}}),
      ui.Tree({id:"branch",title:"Root",selectable:true,children:[]}),
      ui.FileTree({id:"files",label:"Files",paths:["src/index.ts"],selectable:true}),
      ui.Image({id:"image",src:"preview.png",alt:"Preview",preview:true,motion:{enter:{effect:"reveal",durationMs:420}}}),
      ui.Video({id:"clip",src:"clip.mp4",label:"Clip"}),
      ui.Editor({mode:"code",name:"code",label:"Code",height:128,lineNumbers:false,wordWrap:false,tabSize:3,required:false})
    ]}),{onEvent(event){observed.push([event.type,event.value ?? event.action ?? event.id]);}});
    window.dataRoot=dataView.element;
    window.pick=selector=>dataRoot.querySelector(selector);
    window.nameInput=dataView.field("name").querySelector("input");
    window.secretInput=pick("input[type=password]");
    nameInput.value="ab";secretInput.value="private";
  }`);
  assert.deepEqual(await evaluate("(async()=>[await dataView.validate(),await dataView.validateField('name'),await dataView.getValues()])()"),[false,false,{name:"ab"}]);
  assert.deepEqual(await evaluate("imageEntry"),["Preview",420]);
  assert.equal(await evaluate("dataRoot.innerText.includes('Too short')"),true);
  assert.equal(await evaluate("dataView.focus('name').then(()=>document.activeElement===nameInput)"),true);
  assert.deepEqual(await evaluate("dataView.resetFields(['name']);[nameInput.value,secretInput.value]"),["main","private"]);
  assert.equal(await evaluate("dataView.validate()"),true);
  assert.deepEqual(await evaluate(`(async()=>{
    await dataView.focus("code");
    const editor = ReferenceUI.monaco.editor.getEditors().find(editor=>dataRoot.contains(editor.getDomNode()));
    const options = ReferenceUI.monaco.editor.EditorOption;
    return [editor.hasTextFocus(),editor.getOption(options.lineNumbers).renderType,
      editor.getOption(options.wordWrap),editor.getModel().getOptions().tabSize,pick(".interaction-code-editor").style.height];
  })()`),[true,0,"off",3,"128px"]);
  await evaluate("pick('th button').click()");
  assert.deepEqual(await evaluate("[pick('tbody').innerText.trim(),observed.at(-1)]"),["2",["sort","age"]]);
  await evaluate("pick('tbody input').click()");
  await evaluate(`pick('nav [aria-label="Next page"]').click()`);
  await evaluate("pick('tbody input').click()");
  assert.deepEqual(await evaluate("observed.slice(-3)"),[["selectionChange",["b"]],["pageChange",2],["selectionChange",["b","a"]]]);
  await evaluate("dataView.updateComponent('rows',{dataSource:[{id:'new',age:5}]});pick('tbody tr').focus()");
  await key("Enter",13);
  assert.deepEqual(await evaluate("observed.at(-1)"),["rowClick","new"]);
  await evaluate("pick('dext-ui-overlay > button').click();pick('[popover] summary').click()");
  assert.deepEqual(await evaluate("[pick('[data-menu-action]').getAttribute('aria-pressed'),pick('[data-menu-action] small').textContent]"),
    ["mixed","<all>"]);
  await evaluate("pick('[data-menu-action] .codicon-save').click()");
  assert.deepEqual(await evaluate("observed.at(-1)"),["action","save"]);
  await evaluate("pick('[data-file]').click()");
  assert.deepEqual(await evaluate("observed.at(-1)"),["select","src/index.ts"]);
  await evaluate(`[...dataRoot.querySelectorAll("summary")].find(s=>s.textContent==="Root").click()`);
  assert.equal(await evaluate(`new Promise(done=>{const check=()=>observed.some(([name])=>name==="expand")?done(true):requestAnimationFrame(check);check();setTimeout(()=>done(false),3000)})`),true);
  assert.deepEqual(await evaluate("observed.slice(-2)"),[["select","Root"],["expand",true]]);
  await evaluate(`{const clip=document.createElement('video');pick('[data-kind=Video]').append(clip);clip.dispatchEvent(new Event("play"));pick('[data-preview]').scrollIntoView()}`);
  assert.deepEqual(await evaluate("observed.at(-1)"),["play","clip"]);
  assert.equal(await evaluate(`new Promise(done=>{const check=()=>pick("[data-preview] img[role=button]")?done(true):requestAnimationFrame(check);check();setTimeout(()=>done(false),3000)})`),true);
  await evaluate("pick('[data-preview] img').focus()");
  await key("Enter",13);
  assert.deepEqual(await evaluate("[!!document.querySelector('.ui-image-preview[open]'),observed.at(-1)]"),[true,["preview","image"]]);
  await evaluate("dataView.close()");
  assert.equal(await evaluate("!!document.querySelector('.ui-image-preview')"),false);
  console.log("PASS live queries, scoped reset and focus, menu actions, keyed table sorting, selection, paging and replacement, tree events and image preview");

  for (const height of [900, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { width: 1000, height, deviceScaleFactor: 1, mobile: false });
    for (const type of ["Form", "Dialog"]) {
      const cases = height === 320 ? ["tabs"] : ["title", "input", "markdown", "scroll", "tabs", "multiple", "nested"];
      for (const layout of cases) {
        const { normal, full, restored, alternate } = await evaluate(`(${checkFullscreen.toString()})("${type}", "${layout}")`);
        const label = `${type} ${layout} ${height}px`;
        assert.deepEqual(restored, normal, label + " restores the original layout");
        assert.equal(full.head, normal.head, label + " keeps the title at its natural height");
        if (layout !== "title") assert.equal(full.gap, 16, label + " keeps the natural title gap");
        assert.ok(full.bottom >= 0 && full.bottom <= 40, label + " keeps the actions in reach");
        assert.deepEqual(full.controls, normal.controls, label + " preserves control heights");
        if (layout === "tabs") {
          assert.equal(full.editor, 160);
          assert.equal(alternate.gap, 16);
          assert.ok(alternate.reports.length === 1 && alternate.scrolls, label + " scrolls the active panel");
          assert.ok(!full.wrapperScrolls && !alternate.wrapperScrolls, label + " avoids extra scrollbars around reports");
        }
        if (layout === "title" || layout === "input") continue;
        if (layout !== "markdown") assert.equal(normal.reports[0], 360, label);
        if (layout === "nested") assert.equal(full.reports[1], 96, label + " preserves the inner cap");
        assert.equal(full.reports.length, ["multiple", "nested"].includes(layout) ? 2 : 1);
        assert.ok(full.scrolls, label + " scrolls each report independently");
        if (height === 900) {
          assert.ok(full.reports[0] > 360, label + " gives reports the remaining height");
          if (layout === "multiple") assert.ok(full.reports[1] > 360, label);
          assert.equal(full.overflow, 0, label + " needs no outer scrolling");
        } else {
          assert.ok(full.reports[0] > 0 && full.overflow > 0 && full.lastFieldVisible,
            label + " allows scrolling to fixed-height fields");
        }
        console.log("PASS", label, "report heights", normal.reports, "->", full.reports, "->", restored.reports);
      }
    }
  }

  console.log("PASS: shared fields, dropdown keyboard and bounds, radio/checkbox keyboard, forms, action requirements in inline/dialog forms, fullscreen/restore toggle in inline/dialog forms, dropped files and pasted images in a form field, IME composition in a form answer, reference chips and Ctrl+Shift+V literal paste in single- and multiline answers, Markdown reports and HTTPS images under CSP, Mermaid flowcharts/classes and error recovery under CSP, duplicate submission, draft reconstruction, modal Escape/focus, native answers/secrets, 320px dark/light/contrast, MCP dialog. Screenshots: .tmp-tb/interaction-ui");
} finally {
  try { await shutdown?.(); } catch {}
  socket?.close(); browser.kill();
  await new Promise((done) => setTimeout(done, 300));
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => console.warn(`Temporary browser profile cleanup: ${error.message}`));
}

async function checkFullscreen(type, layout) {
  const { ui, composeUiForm } = InteractionUI;
  const report = () => ui.Markdown({ source: "Report line\n\n".repeat(100) });
  const area = label => ui.ScrollArea({ label, maxHeight: 360, children: [report()] });
  const note = ui.Input({ name: "note", label: "Note", required: false });
  const children = {
    title: [], input: [note], markdown: [report(), note], scroll: [area("Report"), note],
    multiple: [ui.Stack({ children: [area("First"), area("Second")] })],
    nested: [ui.ScrollArea({ label: "Outer", maxHeight: 360, children: [
      ui.ScrollArea({ label: "Inner", maxHeight: 96, children: [report()] }), report()
    ] })],
    tabs: [
      ui.Tabs({ label: "Preview", children: [
        ui.Tab({ title: "Results", children: [area("Report")] }),
        ui.Tab({ title: "Details", children: [ui.Box({ children: [report()] })] })
      ] }),
      ui.Editor({ name: "code", mode: "code", label: "Code", height: 160 }),
      ui.Select({ name: "scope", label: "Scope", options: ["All", "Some"] })
    ]
  }[layout];
  const cards = createView();
  try {
    cards.updateUi(state("layout", composeUiForm(ui[type]({ title: "Preview", children }))));
    await Promise.resolve(); // Dialog opens in a microtask.
    const toggle = cards.element.querySelector(".interaction-fullscreen-toggle");
    const form = cards.element.querySelector("form");
    const body = form.querySelector("[data-ui-body]");
    const actions = form.querySelector(".interaction-actions");
    const rect = element => element.getBoundingClientRect();
    function measure() {
      const reports = [...form.querySelectorAll("[data-scroll-area], .markdown-body:not([data-scroll-area] *)")]
        .filter(element => element.checkVisibility());
      const scrolls = reports.every(element => {
        element.scrollTop = 50;
        const moved = element.scrollTop === 50 && getComputedStyle(element).overflowY === "auto";
        element.scrollTop = 0;
        return moved;
      });
      const measurements = {
        head: rect(form.querySelector(".interaction-head")).height,
        gap: body && rect(body).top - rect(form.querySelector("h3")).bottom,
        controls: [...form.querySelectorAll(".interaction-field")].map(field => rect(field).height),
        editor: form.querySelector(".interaction-code-editor")?.offsetHeight,
        reports: reports.map(element => element.clientHeight), scrolls,
        wrapperScrolls: [...form.querySelectorAll("dext-ui-tabs, [role=tabpanel], [data-ui=stack]:not([data-scroll-area])")]
          .some(element => element.scrollHeight > element.clientHeight),
        bottom: innerHeight - rect(actions).bottom,
        overflow: form.scrollHeight - form.clientHeight + (body ? body.scrollHeight - body.clientHeight : 0)
      };
      if (body && body.scrollHeight > body.clientHeight && layout === "tabs") {
        body.scrollTop = body.scrollHeight;
        const select = rect(form.querySelector(".interaction-select"));
        measurements.lastFieldVisible = select.top >= rect(body).top && select.bottom <= rect(actions).top;
        body.scrollTop = 0;
      }
      return measurements;
    }
    const normal = measure();
    toggle.click();
    const full = measure();
    let alternate;
    if (layout === "tabs") {
      const tabs = form.querySelectorAll("[role=tab]");
      tabs[1].click();
      alternate = measure();
      tabs[0].click();
    }
    toggle.click();
    return { normal, full, restored: measure(), alternate };
  } finally {
    cards.dispose();
    cards.element.remove();
  }
}

async function checkReset(identified) {
  const ui = InteractionUI.dialogUi;
  const id = name => identified ? { id: name } : {};
  const view = ui.open(ui.Dialog({ title: "Reset", children: [
    ui.Tabs({ ...id("tab"), label: "Tab", children: ["First", "Second"].map(title => ui.Tab({ title, children: [] })) }),
    ui.Disclosure({ ...id("details"), title: "Details", open: false, children: [ui.Text({ text: "Text" })] }),
    ui.Tree({ ...id("tree"), title: "Tree", open: false, children: [ui.Text({ text: "Node" })] }),
    ui.Pagination({ ...id("pages"), label: "Pages", pageSize: 1, defaultValue: 2,
      children: [ui.Text({ text: "One" }), ui.Text({ text: "Two" })] }),
    ui.Toast({ ...id("notice"), text: "Done" }),
    ui.Table({ ...id("items"), label: "List", rowKey: "name", columns: [{key:"name",title:"Name",sortable:true}],
      dataSource: [{name:"Z"}, {name:"A"}] })
  ] }), { onEvent() {} });
  const root = view.element;
  const open = () => [...root.querySelectorAll("details")].map(item => item.open);
  const state = () => [root.querySelector("[role=tab][aria-selected=true]").textContent, ...open(),
    root.querySelector("dext-ui-toast").hidden, root.querySelector("tbody td").textContent,
    root.querySelector("[data-ui-page]").hidden];
  try {
    const initial = state();
    root.querySelectorAll("[role=tab]")[1].click();
    for (const details of root.querySelectorAll("details")) details.open = true;
    root.querySelector('[aria-label="Previous page"]').click();
    root.querySelector("dext-ui-toast button").click();
    root.querySelector("th button").click();
    const edited = state();
    if (identified) view.updateComponent("details", { title: "Renamed" });
    const afterTitle = open()[0];
    if (identified) {
      view.updateComponent("details", { open: false });
      view.updateComponent("tree", { open: false });
    }
    const explicit = open();
    view.reset();
    const restored = state();
    view.reset();
    return { initial, edited, explicit, afterTitle, restored };
  } finally { view.close(); await view.closed; }
}

async function checkImmediateSubmit(outcome) {
  const { ui, composeUiForm, openLiveRequest, AgentInputView } = InteractionUI;
  const form = composeUiForm(ui.Form({ title: "Edit", children: [
    ui.Textarea({ name: "note", label: "Note", required: false })
  ], footer: [
    ui.Button({ action: "other", label: "Other" }),
    ui.Button({ action: "save", label: "Save", requires: ["note"], variant: "primary" })
  ] }), true);
  const changes = [], actions = [];
  const gate = Promise.withResolvers(), complete = Promise.withResolvers();
  const cards = new AgentInputView(() => {}, (state, response) => queueMicrotask(() => {
    try {
      if (!request.respond(response, state.revision)) complete.reject(new Error("Stale " + response.status));
    } catch (error) { complete.reject(error); }
  }));
  cards.setRunning(true);
  document.body.append(cards.element);
  const request = openLiveRequest({ form, status: "waiting" }, {
    async onEvent(event, view) {
      if (event.type !== "change") return;
      changes.push(event.value);
      if (event.value === "a") {
        await gate.promise;
        view.setErrors({ note: "Stale" });
        view.setValues({ note: "stale" });
      } else if (outcome === "error") view.setErrors({ note: "Rejected" });
      else if (outcome === "empty") view.setValues({ note: "" });
      else if (outcome !== "submit") view.update("save", { [outcome]: true });
    },
    onAction(result) {
      actions.push([result.action, result.values.note]);
      complete.resolve();
      return gate.promise;
    }
  }, undefined, state => {
    cards.updateUi(structuredClone({ ...state, requestId: "request", turnId: "turn", sessionId: "session" }));
    if (state.busy === false && changes.length === 2 && outcome !== "submit") complete.resolve();
  }, () => {});
  const timeout = setTimeout(() => complete.reject(new Error("Submit did not settle: " + outcome)), 3000);
  try {
    request.start();
    const input = cards.element.querySelector("textarea");
    const save = cards.element.querySelector("button[type=submit]");
    const other = cards.element.querySelector(".interaction-actions button");
    const locks = [other.disabled, save.disabled];
    for (const value of ["a", "ab", "abc"]) {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    locks.push(other.disabled || save.disabled);
    save.click();
    save.click();
    other.click();
    input.form.requestSubmit();
    locks.push(other.disabled);
    const lockedAfterClick = save.disabled;
    gate.resolve();
    await complete.promise;
    return { changes, locks, lockedAfterClick, actions, disabled: save.disabled,
      loading: save.getAttribute("aria-busy") === "true", invalid: input.getAttribute("aria-invalid") === "true" };
  } finally {
    clearTimeout(timeout);
    gate.resolve();
    request.handle.close();
    await request.handle.closed;
    cards.dispose();
    cards.element.remove();
  }
}

async function checkQueuedRows(action) {
  const { ui, composeUiForm, openLiveRequest, AgentInputView } = InteractionUI;
  const form = composeUiForm(ui.Form({ title: "Results", children: [
    ui.Button({ action: "refresh", label: "Refresh" }),
    ui.Progress({ id: "progress", value: 0, label: "Progress" }),
    ui.Table({ id: "rows", label: "Rows", columns: [{ key: "name", title: "Name" }],
      rowKey: "id", dataSource: [{ id: "old", name: "Old" }] })
  ], footer: [ui.Button({ action: "save", label: "Save" })] }), true);
  const events = [];
  const gate = Promise.withResolvers();
  const complete = Promise.withResolvers();
  const cards = new AgentInputView(() => {}, (state, response) => {
    queueMicrotask(() => {
      try {
        if (!request.respond(response, state.revision)) complete.reject(new Error("Rejected stale row"));
      } catch (error) { complete.reject(error); }
    });
  });
  cards.setRunning(true);
  document.body.append(cards.element);
  const request = openLiveRequest({ form, status: "waiting" }, {
    async onEvent(event, view) {
      events.push(event.type);
      if (event.type !== "click") return;
      await gate.promise;
      if (action === "reset") view.reset();
      else if (action === "unrelated") view.updateComponent("progress", { value: 100 });
      else if (action !== "cancel") view.updateComponent("rows", { dataSource: [{ id: action === "reuse" ? "old" : "new", name: "New" }] });
    }
  }, undefined, state => {
    cards.updateUi(structuredClone({ ...state, requestId: "request", turnId: "turn", sessionId: "session" }));
    if (state.status !== "waiting" || (state.busy === false && (action !== "unrelated" || events.length === 2))) complete.resolve();
  }, () => {});
  const timeout = setTimeout(() => complete.reject(new Error("Queued event did not settle: " + action)), 3000);
  try {
    request.start();
    cards.element.querySelector("form button").click();
    cards.element.querySelector("tbody td").click();
    if (action === "cancel") cards.element.querySelector('[aria-label="Close interaction"]').click();
    gate.resolve();
    await complete.promise;
    return { events, disabled: [...cards.element.querySelectorAll("form button")].map(b => b.disabled) };
  } finally {
    clearTimeout(timeout);
    gate.resolve();
    request.handle.close();
    await request.handle.closed;
    cards.dispose();
    cards.element.remove();
  }
}
