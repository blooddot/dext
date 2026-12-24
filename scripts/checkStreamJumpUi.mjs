import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

await runWebviewChecks(async ({ evaluate, settle, send, artifacts }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    document.head.insertAdjacentHTML('afterbegin', '<style>body {padding: 0 20px}</style>');
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.acquireVsCodeApi=()=>({postMessage:()=>{},getState:()=>({}),setState:()=>{}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  await evaluate(`window.selection={profileId:'codex',mode:'plan',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'active',title:'Jump',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});`);
  await settle();

  // The two endpoints have double chevrons, while a single chevron moves one turn.
  assert.deepEqual(await evaluate(`["top","prev-turn","next-turn","latest"].map(name=>{
    const button=document.querySelector(".stream-jump-"+name);
    return [button.getAttribute("aria-label"), ...Array.from(button.querySelectorAll("i[aria-hidden=true]"),icon=>icon.className)];
  })`), [
    ["Jump to top", "codicon codicon-chevron-up", "codicon codicon-chevron-up"],
    ["Jump to previous turn", "codicon codicon-chevron-up"],
    ["Jump to next turn", "codicon codicon-chevron-down"],
    ["Jump to latest output", "codicon codicon-chevron-down", "codicon codicon-chevron-down"]
  ]);

  // A long answer, so #result-body owns a real vertical scrollbar.
  await evaluate(`document.getElementById('result').innerHTML='<div class="output-turn-body"><div class="turn-output" style="height:1400px">tall output</div></div>'`);
  await settle();

  // The jump rail intentionally shares the scrollbar's visual column. The
  // controller hides it while a scroll is active, so the native track remains
  // available during movement.
  const box = () => evaluate(`{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const body=document.getElementById('result-body');
    const section=document.getElementById('result-section');
    const button=document.querySelector('.stream-jump-latest');
    const bar=body.offsetWidth-body.clientWidth;
    const bodyRect=rect('#result-body');
    const buttonRect=button.getBoundingClientRect();
    const trackLeft=bodyRect.right-bar;
    ({bar,bodyRight:bodyRect.right,bodyBottom:bodyRect.bottom,buttonLeft:buttonRect.left,buttonRight:buttonRect.right,buttonBottom:buttonRect.bottom,
      textRight:rect('#result').right,answerRight:rect('.turn-output').right,inputRight:rect('#input-section').right,tabsRight:rect('#conversation-tabs').right,
      sectionBottom:section.getBoundingClientRect().bottom,trackLeft,
      sectionRight:section.getBoundingClientRect().right})
  }`);

  const check = async (label) => {
    await settle();
    const geometry = await box();
    assert.ok(geometry.buttonLeft < geometry.trackLeft, `${label}: the rail overlaps the scrollbar column: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.buttonRight <= geometry.bodyRight, `${label}: the rail stays inside the scroll port`);
    assert.ok(geometry.buttonBottom <= geometry.sectionBottom, `${label}: the control stays inside the result section`);
    return geometry;
  };

  for (const width of [360, 900, 1199, 1200, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 680, deviceScaleFactor: 1, mobile: false });
    const geometry = await check(`${width}px viewport`);
    if (width < 1200) {
      assert.equal(geometry.bodyRight, width, 'the scrollbar reaches the sidebar edge');
      assert.equal(geometry.buttonRight, width - 3, 'the buttons leave a narrow gap at the sidebar edge');
      assert.equal(geometry.textRight, width - 20 - geometry.bar, 'the transcript retains its inset');
      assert.equal(geometry.inputRight, width - 20, 'the composer retains its inset');
      assert.equal(geometry.tabsRight, width - 20, 'the tabs retain their inset');
    } else {
      assert.equal(geometry.buttonRight, geometry.sectionRight - 24, 'wide panels retain their inner gutter');
    }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 680, deviceScaleFactor: 1, mobile: false });

  // Finish with VS Code's 10px track for the screenshot and pointer checks.
  for (const width of [26, 20, 14, 10]) {
    await evaluate(`(()=>{document.getElementById('jump-gutter')?.remove();const style=document.createElement('style');style.id='jump-gutter';
      style.textContent='#result-body::-webkit-scrollbar{width:${width}px}';document.head.append(style)})()`);
    const geometry = await check(`${width}px scrollbar`);
    assert.equal(geometry.bar, width, `${width}px scrollbar: the host width is in effect, got ${geometry.bar}`);
    if (width === 10) {
      assert.equal(geometry.buttonLeft - geometry.answerRight, geometry.bodyRight - geometry.buttonRight,
        'the buttons have equal gaps to the answer and sidebar edge with the VS Code scrollbar');
    }
    console.log(`PASS ${width}px scrollbar aligns the jump rail with the track`);
  }

  const shot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'stream-jump-scrollbar.png'), Buffer.from(shot.data, 'base64'));
  console.log('PASS jump rail aligns with the conversation scrollbar');

  // Centre the thumb away from the buttons. Sample only the track so a
  // change in button visibility cannot masquerade as a change in thumb paint.
  const { x, y, width } = await evaluate(`{
    const port = document.getElementById('result-body');
    port.scrollTop = (port.scrollHeight - port.clientHeight) / 2;
    const rect = port.getBoundingClientRect();
    ({ x: rect.right - (port.offsetWidth - port.clientWidth) / 2,
       y: rect.top + port.clientHeight / 2, width: port.clientWidth })
  }`);
  const thumb = async () => (await send('Page.captureScreenshot', {
    clip: { x: x - 2, y: y - 2, width: 4, height: 4, scale: 1 }
  })).data;
  const visibleButtons = () => evaluate(`[...document.querySelectorAll('#result-section > button[class^="stream-jump-"]')]
    .filter(button => button.checkVisibility({ visibilityProperty: true })).length`);
  const idle = await thumb();
  assert.equal(await visibleButtons(), 4);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  assert.equal(await visibleButtons(), 4, 'moving over the track keeps the jump buttons available');
  assert.equal(await thumb(), idle, 'hover alone does not reveal the native thumb');

  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 50, y: y + 30, button: 'left', buttons: 1 });
  assert.equal(await visibleButtons(), 0, 'dragging outside the track keeps the buttons hidden');
  assert.notEqual(await thumb(), idle, 'dragging reveals the native thumb');
  assert.equal(await evaluate("document.getElementById('result-body').clientWidth"), width);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y + 30, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y + 30, button: 'left', clickCount: 1 });
  for (let attempt = 0; attempt < 20 && await visibleButtons() !== 4; attempt++) await settle();
  assert.equal(await visibleButtons(), 4, 'the buttons return even with the pointer still on the track');
  assert.equal(await thumb(), idle, 'the thumb is hidden when idle');

  // Approach the button along the track, without moving back over the text.
  const topY = await evaluate(`{
    const rect = document.querySelector('.stream-jump-top').getBoundingClientRect();
    rect.top + rect.height / 2
  }`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: topY });
  assert.ok(await evaluate("document.getElementById('result-body').scrollTop > 0"));
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y: topY, button: 'left', clickCount: 1 });
  }
  assert.equal(await evaluate("document.getElementById('result-body').scrollTop"), 0,
    'the first click from the track reaches Jump to top');
  assert.equal(await visibleButtons(), 4, 'all four buttons remain visible at the top');
  await evaluate("document.querySelector('.stream-jump-latest').click()");
  await settle();
  assert.equal(await evaluate("(() => { const b = document.getElementById('result-body'); return b.scrollHeight - b.clientHeight - b.scrollTop; })()"), 0);
  assert.equal(await visibleButtons(), 4, 'all four buttons remain visible at the bottom');
  console.log('PASS the scrollbar and jump buttons take turns without resizing the transcript');
});
