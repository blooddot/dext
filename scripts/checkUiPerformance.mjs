import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

import { messages } from './uiStreamFixture.mjs';

// Measure production bundles with the same host messages and viewport on every run.
// Timings include synchronous layout, excluding IPC and paint. Structural budgets
// catch regressions independently of CPU speed and browser scheduling.
const meta = JSON.parse(await readFile("dist/build-meta.json", "utf8")).metafiles.webview.outputs;
const bytes = name => meta["dist/webview/" + name]?.bytes ?? 0;
// Measure scripts loaded at startup, excluding the shared appearance switcher.
// Mermaid and the Diff editor are metadata URLs loaded only by relevant turns.
const provider = await readFile("src/features/conversations/host/historyEditorProvider.ts", "utf8");
const history = [...provider.matchAll(/const (\w+) = .*"dist", "webview", "([\w.-]+\.js)"/g)]
  .filter(([, variable]) => provider.includes('src="${' + variable + '.toString()}"'))
  .map(match => match[2]).filter(name => name !== "appearance.js");
assert.ok(history.includes("history.js"));
assert.ok(!history.includes("uiGallery.js"), "History must defer Monaco until a diff is displayed");
const sources = await Promise.all(history.map(name => readFile("dist/webview/" + name, "utf8")));
const modules = new Map();
let overlap = 0;
for (const name of history) {
  for (const [path, { bytesInOutput }] of Object.entries(meta["dist/webview/" + name].inputs)) {
    const largest = modules.get(path) ?? 0;
    overlap += Math.min(largest, bytesInOutput);
    modules.set(path, Math.max(largest, bytesInOutput));
  }
}

await runWebviewChecks(async ({ evaluate, send }) => {
  await send("Emulation.setDeviceMetricsOverride", { width: 480, height: 900, deviceScaleFactor: 1, mobile: false });
  const historyInit = [];
  const url = await evaluate("location.href");
  for (let index = 0; index < 11; index++) {
    const duration = await evaluate(`(() => {
      const start = performance.now();
      ${sources.join("\n")}
      if (!window.dextHistoryMatches || !window.dextRegisterMarkdownImages) throw new Error("History did not initialize");
      return performance.now() - start;
    })()`);
    if (index >= 2) historyInit.push(duration);
    await evaluate("window.benchmarkPage = true");
    await send("Page.navigate", { url });
    const deadline = Date.now() + 5000;
    const ready = "!window.benchmarkPage && document.readyState === 'complete'";
    while (Date.now() < deadline) {
      if (await evaluate(ready).catch(() => false)) break;
    }
    assert.equal(await evaluate(ready), true);
  }
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.messages=[]; window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));
    window.acquireVsCodeApi=()=>({postMessage:m=>{messages.push(m);if(m.type==='clipboardWrite')queueMicrotask(()=>host({type:'clipboardWriteResult',requestId:m.requestId,success:true}));},getState:()=>window.savedState ?? {},setState:state=>{window.savedState=structuredClone(state)}});`);
  const styles = await Promise.all(['dist/markdown/github-markdown.css', 'dist/webview/main.css'].map(path => readFile(path, 'utf8')));
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(styles.join('\n'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  assert.equal(await evaluate("!!window.dextMotion"), false, "main bundle does not load Anime.js");
  // This CDP fixture evaluates bundles without a script URL. Exercise live interactions with the production engine loaded.
  await evaluate(await readFile('dist/webview/motion.js', 'utf8'));
  await evaluate(`window.selection={profileId:'pi',mode:'agent',permission:'full-access',model:'test',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'pi',provider:'pi',label:'Pi',command:'pi',models:['test']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'active',title:'Stream',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});
  `);

  const report = await evaluate(`(${measure.toString()})(${JSON.stringify(messages)},${JSON.stringify(historyInit)})`);
  await send("HeapProfiler.collectGarbage");
  const heap = (await send("Runtime.getHeapUsage")).usedSize;
  // Measure from native beforeinput to the microtask after Monaco handles input.
  // Mount after sampling the transcript heap so the historical budget stays comparable.
  const point = await evaluate("(()=>{const r=document.getElementById('code-editor').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { ...point, type, button:"left", clickCount:1 });
  }
  await evaluate(`{
    window.inputTimes=[];
    window.inputTarget=document.activeElement;
    window.sendControl=document.getElementById("run");
    let start;
    inputTarget.addEventListener("beforeinput", () => { start=performance.now(); });
    inputTarget.addEventListener("input", () => {
      queueMicrotask(() => {
        sendControl.getBoundingClientRect();
        inputTimes.push(performance.now()-start);
      });
    });
  }`);
  assert.equal(await evaluate('document.getElementById("code-editor").contains(inputTarget)'), true, await evaluate('inputTarget.outerHTML.slice(0,180)'));
  for (let i = 0; i < 15; i++) await send("Input.insertText", { text: "x" });
  // A running turn must leave the draft and the active editor in place.
  const editorState = () => evaluate(`new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Composer render timeout")), 4000);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve({draft:document.querySelector("#code-editor .view-lines").textContent, icon:sendControl.querySelector("i")?.className});
    }));
  })`);
  const inputState = await editorState();
  assert.equal(inputState.draft, "x".repeat(15));
  await evaluate(`{
    host({type:"executing",value:true,sessionId:"active",turnId:"during-input",source:"Review",mode:"agent",startedAt:Date.now()});
    for (const message of ${JSON.stringify(messages)}) host(message);
  }`);
  assert.equal(await evaluate('sendControl.getAttribute("aria-label")'), "Stop");
  assert.equal(await evaluate('sendControl.querySelector("i").classList.contains("codicon-debug-stop")'), true);
  await evaluate(`host({type:"executing",value:false,sessionId:"active",turnId:"during-input"})`);
  assert.deepEqual(await editorState(), inputState);
  const input = await evaluate(`({
    samples:inputTimes.slice(3).sort((a,b)=>a-b), focused:document.activeElement===inputTarget,
    enabled:!sendControl.disabled && sendControl===document.getElementById("run")
  })`);
  assert.equal(input.focused && input.enabled, true);
  assert.equal(input.samples.length, 12);
  assert.ok(input.samples.every(Number.isFinite));
  const inputMs = { medianMs: +input.samples[6].toFixed(2), maxMs: +input.samples.at(-1).toFixed(2) };
  const results = { browser: (await send("Browser.getVersion")).product, mainBytes: bytes("main.js"), historyBytes: history.reduce((sum, name) => sum + bytes(name), 0),
    overlap, inputMs, heapMiB: +(heap / 1048576).toFixed(2), ...report };
  // Measure retained nodes, not a heap delta that also includes browser caches and JIT code.
  await evaluate(`(${switchWaitingEditors.toString()})()`);
  await send("HeapProfiler.collectGarbage");
  await send("HeapProfiler.collectGarbage");
  assert.equal(await evaluate("Array.from(window.dextPlayingMotion?.keys() ?? []).filter(element=>!element.isConnected).length"), 0, "detached motion owners after session switches");
  // Repeated live configuration changes and large groups must not retain discarded owners.
  const peakMotion = await evaluate(`(async () => {
    const initial = window.dextPlayingMotion?.size ?? 0;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const form = document.createElement("form");
    form.className = "interaction-form";
    form.dataset.uiLive = "";
    const label = document.createElement("span");
    label.textContent = "Checking";
    label.dataset.motion = "shimmer";
    const group = document.createElement("dext-ui-motion");
    group.dataset.motionConfig = JSON.stringify({enter:{effect:"fade"}});
    group.append(...Array.from({length:81}, () => document.createElement("span")));
    form.append(label, group);
    document.body.append(form);
    await frame();
    let peak = 0;
    for (let i = 0; i < 100; i++) {
      label.dataset.motionConfig = JSON.stringify({active:{effect:"shimmer",durationMs:500+i}});
      await Promise.resolve();
      peak = Math.max(peak, window.dextPlayingMotion?.get(label)?.size ?? 0);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.feedback = "action";
    button.dataset.motion = "ripple";
    form.append(button);
    for (let i = 0; i < 80; i++) button.click();
    if (button.getAnimations({subtree:true}).filter(a => a.id === "dext-ripple").length !== 1) throw new Error("Rapid clicks must replace the previous ripple");
    const groupPlaying = !!group.querySelector("[data-entering]");
    form.remove();
    await frame();
    return [peak,groupPlaying,Math.max(0,window.dextPlayingMotion.size-initial)];
  })()`);
  assert.deepEqual(peakMotion, [1,false,0], "one live task, static bulk updates and no retained motion");
  const retained = await evaluate("waitingRefs.filter(ref => ref.deref()).length");
  assert.equal(retained, 0, "Discarded form editors must be collectible after switching tabs");
  // Exercise the same request across a real Monaco edit, tab switch and submission.
  for (const text of ["before", "after"]) {
    await evaluate("openWaiting()");
    const editor = await evaluate(`(() => {
      const rect = document.querySelector('dialog[open] .interaction-code-editor .view-lines').getBoundingClientRect();
      return { x: rect.left + 90, y: rect.top + 5 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { ...editor, type, button: "left", clickCount: 1 });
    }
    await send("Input.insertText", { text });
    if (text === "before") await evaluate("leaveWaiting()");
  }
  const replies = await evaluate(`(() => {
    document.querySelector('dialog[open] .interaction-primary').click();
    return messages.filter(m => m.type === "uiResponse" && m.requestId === "editing").map(m => m.response);
  })()`);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].status, "submitted");
  assert.equal(replies[0].answers.code.value, "beforeafter");
  console.log(JSON.stringify({ ...results, retained, peakMotion }, null, 2));
  assert.ok(inputMs.medianMs < 12, "Monaco input exceeded its 12 ms budget");
  assert.equal(report.turns, 48);
  assert.equal(report.bodies, 1);
  assert.equal(report.initialOptions, 0);
  assert.ok(bytes("main.js") > 0 && bytes("main.js") < 5000000);
  assert.ok(bytes("history.js") > 0 && results.historyBytes < 650000 && !overlap);
  assert.ok(heap < 35 * 1048576);
  for (const [name, limit] of Object.entries({ session: 10, dialog: 12, dropdown: 10, stream: 100, historyInit: 50 })) {
    assert.ok(report[name].medianMs < limit, name + " exceeded its local regression budget");
  }
});

async function measure(events, historyInit) {
  const frames = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Frame timeout")), 4000);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
  });
  const samples = { session: [], dialog: [], dropdown: [], stream: [], historyInit };
  const record = (key, run, start) => {
    document.getElementById("result-body").getBoundingClientRect();
    if (run >= 2) samples[key].push(performance.now() - start);
  };
  const session = (index, length) => ({ type: "outputSession", hostInitiated: true,
    session: { id: "active", createdAt: 1, updatedAt: index + 1,
      turns: Array.from({ length }, (_, i) => ({ id: "r"+index+"t"+i, createdAt: i+1, input: "Question "+i,
        output: "answer "+i, process: [{ phase: "message", text: "reasoning "+i }] })) } });
  const options = Array.from({length:51}, (_,i) => ({value:"v"+i, label:"Item "+i}));
  let initialOptions;
  await frames();
  for (let run = 0; run < 11; run++) {
    const turnId = "bench"+run;
    host(session(run, 0));
    host({type:"executing",value:true,sessionId:"active",turnId,source:"Review",mode:"agent",startedAt:Date.now()});
    await frames();
    let start = performance.now();
    for (const message of events) host(message);
    record("stream", run, start);
    await frames();
    if (!document.querySelector('[data-turn-section="process"] > summary')?.textContent.includes("Ran 1 command")) throw new Error("Missing stream");
    const request = { sessionId:"active", turnId, requestId:"test"+run, status:"waiting",
      form:{title:"Review", presentation:"dialog", show_cancel:true, cancel_label:"Cancel",
        actions:[{id:"submit",label:"Confirm",primary:true,requires:[]}],
        fields:[{id:"pick",type:"select",label:"Pick",required:true,options},
          {id:"extra",type:"select",label:"Extra",required:false,multiple:true,options}]} };
    const form = uiInteraction => host({type:"agentEvent",sessionId:"active",event:{phase:"input",text:"",uiInteraction}});
    start = performance.now();
    form(request);
    const modal = document.querySelector("dialog[open]");
    modal.getBoundingClientRect();
    record("dialog", run, start);
    initialOptions = Math.max(initialOptions ?? 0, modal.querySelectorAll('[role=option]').length);
    await frames();
    const trigger = modal.querySelector('[aria-haspopup=listbox]');
    start = performance.now();
    trigger.click();
    const rows = trigger.closest(".interaction-select").querySelectorAll("[role=option]");
    if (rows.length !== 51 || !rows[0].getBoundingClientRect().width) throw new Error("Dropdown failed");
    record("dropdown", run, start);
    form({...request,status:"cancelled",action:"cancel",answers:{}});
    host({type:"executing",value:false,sessionId:"active",turnId});
    await frames();
    const payload = session(run+100, 400);
    start = performance.now();
    host(payload);
    record("session", run, start);
    await frames();
    if (!document.querySelector('[data-turn-id=r'+(run+100)+'t399]')) throw new Error("Session did not refresh");
  }
  const results = { initialOptions, turns: document.querySelectorAll(".output-turn").length,
    bodies: document.querySelectorAll(".output-turn-body").length };
  for (const [key, times] of Object.entries(samples)) {
    times.sort((a,b) => a-b);
    results[key] = { medianMs: +times[Math.floor(times.length / 2)].toFixed(2), maxMs: +times.at(-1).toFixed(2) };
  }
  return results;
}

async function switchWaitingEditors() {
  const frame = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Editor render timeout")), 4000);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
  });
  const switchTo = id => {
    host({ type: "conversations", activeId: id, selection, planStatus: "new", hostInitiated: true,
      sessions: ["active", "other"].map(key => ({ id: key, title: key, updatedAt: 1, turnCount: 0, pinned: false, running: key === "active" })) });
    host({ type: "outputSession", session: { id, createdAt: 1, updatedAt: 1, turns: [] }, hostInitiated: true });
  };
  const sessionId = "active", turnId = "editing";
  const form = { title: "Edit", presentation: "dialog", show_cancel: true, cancel_label: "Cancel",
    actions: [{ id: "send", label: "Send", primary: true, requires: [] }],
    fields: [
      { id: "code", type: "input", label: "Code", required: false, multiline: true, editor: { language: "plaintext", readOnly: false } },
      { id: "notes", type: "input", label: "Notes", required: false, multiline: true },
      { id: "password", type: "input", label: "Token", required: false, secret: true }
    ] };
  window.waitingRefs = [];
  const start = messages.length;
  window.openWaiting = async () => {
    switchTo(sessionId);
    host({ type: "executing", value: true, sessionId, turnId, source: "Test", mode: "agent", startedAt: Date.now() });
    host({ type: "agentEvent", sessionId, event: { phase: "input", text: "",
      uiInteraction: { sessionId, turnId, requestId: "editing", form, status: "waiting", revision: 0 } } });
    await frame();
  };
  window.leaveWaiting = async () => { switchTo("other"); await frame(); };
  for (let i = 0; i < 10; i++) {
    await openWaiting();
    const dialog = document.querySelector("dialog[open]");
    const editors = dialog.querySelectorAll(".monaco-editor");
    if (editors.length !== 2) throw new Error("Expected both Monaco and reference controls");
    for (const editor of editors) waitingRefs.push(new WeakRef(editor));
    const password = dialog.querySelector("input[type=password]");
    if (password.value) throw new Error("Password restored after switch");
    password.value = "dummy";
    await leaveWaiting();
    if (password.value || dialog.isConnected) throw new Error("Waiting form not released");
  }
  if (messages.slice(start).some(m => m.type === "uiResponse")) throw new Error("Switching tabs answered a request");
}
