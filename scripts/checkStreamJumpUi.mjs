import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

await runWebviewChecks(async ({ evaluate, settle, send, artifacts }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.acquireVsCodeApi=()=>({postMessage:()=>{},getState:()=>({}),setState:()=>{}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  await evaluate(`window.selection={profileId:'codex',mode:'plan',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'active',title:'Jump',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});`);
  await settle();

  // A long answer, so #result-body owns a real vertical scrollbar.
  await evaluate(`document.getElementById('result').innerHTML='<div style="height:1400px">tall output</div>'`);
  await settle();

  // The jump rail intentionally shares the scrollbar's visual column. The
  // controller hides it while a scroll is active, so the native track remains
  // available during movement.
  const box = () => evaluate(`{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const body=document.getElementById('result-body');
    const section=document.getElementById('result-section');
    const button=document.querySelector('.stream-jump-latest');
    if(button.hidden){button.hidden=false}
    const bar=body.offsetWidth-body.clientWidth;
    const bodyRect=rect('#result-body');
    const buttonRect=button.getBoundingClientRect();
    const trackLeft=bodyRect.right-bar;
    ({bar,bodyRight:bodyRect.right,bodyBottom:bodyRect.bottom,buttonLeft:buttonRect.left,buttonRight:buttonRect.right,buttonBottom:buttonRect.bottom,
      sectionBottom:section.getBoundingClientRect().bottom,trackLeft,
      sectionRight:section.getBoundingClientRect().right})
  }`);

  const check = async (label) => {
    await settle();
    const geometry = await box();
    assert.ok(geometry.buttonLeft < geometry.trackLeft, `${label}: the rail overlaps the scrollbar column: ${JSON.stringify(geometry)}`);
    assert.ok(Math.abs(geometry.buttonRight - geometry.bodyRight) <= 1, `${label}: the rail is flush with the scrollbar edge`);
    assert.ok(geometry.buttonBottom <= geometry.sectionBottom, `${label}: the control stays inside the result section`);
    return geometry;
  };

  for (const width of [10, 14, 20, 26]) {
    await evaluate(`(()=>{document.getElementById('jump-gutter')?.remove();const style=document.createElement('style');style.id='jump-gutter';
      style.textContent='#result-body::-webkit-scrollbar{width:${width}px}';document.head.append(style)})()`);
    const geometry = await check(`${width}px scrollbar`);
    assert.equal(geometry.bar, width, `${width}px scrollbar: the host width is in effect, got ${geometry.bar}`);
    console.log(`PASS ${width}px scrollbar aligns the jump rail with the track`);
  }

  const shot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'stream-jump-scrollbar.png'), Buffer.from(shot.data, 'base64'));
  console.log('PASS jump rail aligns with the conversation scrollbar');
});
