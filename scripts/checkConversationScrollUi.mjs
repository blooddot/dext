import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

// Regression coverage for the conversation scroll port. A streamed batch can
// grow #result-body in the same frame a reader drags its scrollbar, so the
// position has to be re-measured instead of remembering the end from an earlier
// frame, and no scroll event the app did not ask for may cancel that
// correction.
await runWebviewChecks(async ({ evaluate, settle, send, click, key, artifacts }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.acquireVsCodeApi=()=>({postMessage:()=>{},getState:()=>({}),setState:()=>{}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  await evaluate(`window.selection={profileId:'codex',mode:'plan',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'active',title:'Scroll',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});
    window.answer=(n)=>Array.from({length:4},(_,i)=>"Row "+n+"."+i+": the streamed answer keeps growing while the reader follows it.").join(" ");
    window.stream=(n)=>host({type:'agentEvents',sessionId:'active',events:[{phase:'reasoning',id:'m1',text:window.answer(n)}]});
    window.tool=(n)=>host({type:'agentEvents',sessionId:'active',events:[{phase:'tool',id:'c'+n,toolKind:'command',title:'pwsh',groupId:'g1',groupLabel:'Ran '+n+' commands',text:window.answer(n)}]});
    window.openTrace=()=>document.querySelectorAll('details.agent-trace-command,details.agent-trace-tool').forEach((d)=>d.open=true);
    window.state=()=>{const b=document.getElementById('result-body');const jump=document.querySelector('.stream-jump-latest');
      return {top:Math.round(b.scrollTop),max:Math.round(b.scrollHeight-b.clientHeight),
        gap:Math.round(b.scrollHeight-b.scrollTop-b.clientHeight),jumpHidden:jump.hidden,
        overflowAnchor:getComputedStyle(b).overflowAnchor};};
    window.track=()=>{const b=document.getElementById('result-body');const r=b.getBoundingClientRect();
      const bar=b.offsetWidth-b.clientWidth;const h=b.clientHeight;const thumb=Math.max(20,h*b.clientHeight/Math.max(1,b.scrollHeight));
      return {x:r.right-Math.max(1,bar/2),left:r.left,right:r.right,bottom:r.bottom,bar,h,
        thumbTop:r.top+(h-thumb)*b.scrollTop/Math.max(1,b.scrollHeight-b.clientHeight),thumbHeight:thumb};};`);
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  await settle();

  const state = () => evaluate('state()');
  // Keyboard and wheel scrolling is animated, so a single settle can measure a
  // position the host is still moving.
  const settleScroll = async () => {
    let previous = -1;
    for (let attempt = 0; attempt < 20; attempt++) {
      await settle();
      const top = await evaluate(`document.getElementById('result-body').scrollTop`);
      if (top === previous) return;
      previous = top;
    }
  };
  const drag = async (toTrackFraction) => {
    const geometry = await evaluate('track()');
    const grabY = geometry.thumbTop + geometry.thumbHeight / 2;
    const releaseY = geometry.bottom - geometry.h * toTrackFraction;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: geometry.x, y: grabY, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: geometry.x, y: releaseY, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: geometry.x, y: releaseY, button: 'left', clickCount: 1 });
    await settle();
    return geometry;
  };
  const wheel = async (deltaY) => {
    const geometry = await evaluate('track()');
    // The right side can be covered by the sibling jump control while parked.
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: geometry.left + 4, y: geometry.bottom - 40, deltaX: 0, deltaY });
    await settle();
    await settle();
  };
  const growBeyondViewport = async (from) => {
    let n = from;
    while (true) {
      await evaluate(`stream(${n})`);
      await settle();
      const current = await state();
      if (current.max > 400) return current;
      n += 1;
    }
  };

  // A live turn that owns a real scrollbar, with the reader following it.
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'t1',source:'Scroll check',startedAt:Date.now()})`);
  await settle();
  const processSelector = 'details.output-turn-section[data-turn-section="process"]';
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open`), false,
    'a new live turn starts with Process collapsed');
  // Following is a property of an opened timeline: the reader opts in to watch
  // the stream by expanding Process.
  await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open=true`);
  await settle();
  let current = await growBeyondViewport(1);
  await evaluate(`{
    const result=document.getElementById('result');
    const query=result.querySelectorAll.bind(result);
    window.fullTranscriptScans=0;
    result.querySelectorAll=selector=>{
      if(selector==='*')fullTranscriptScans++;
      return query(selector);
    };
  }`);
  for (let n = 20; n <= 24; n++) {
    await evaluate(`stream(${n})`);
    await settle();
    await settle();
    current = await state();
    assert.equal(current.gap, 0, `a following reader stays at the end of a streamed batch, got ${JSON.stringify(current)}`);
    assert.equal(current.jumpHidden, true, `the jump control stays hidden while following, got ${JSON.stringify(current)}`);
  }
  assert.equal(current.overflowAnchor, 'none', 'the scroll port disables browser scroll anchoring');
  assert.equal(await evaluate('fullTranscriptScans'), 0, 'following streamed output avoids full scroll diagnostics');
  await evaluate("delete document.getElementById('result').querySelectorAll");
  console.log('PASS a streamed batch keeps a following reader at the newest output');

  await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open=false`);
  await settle();
  const collapsedPosition = (await state()).top;
  // Keep a real scroll range outside Process so a mistaken automatic pin is
  // observable even though the hidden timeline no longer contributes height.
  await evaluate(`{const extra=document.createElement('div');extra.id='collapsed-process-layout';
    extra.style.height='1200px';document.getElementById('result').append(extra);}`);
  await settle();
  await evaluate(`stream(25)`);
  await settle();
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open`), false,
    'a collapsed Process stays collapsed while events arrive');
  current = await state();
  assert.ok(current.gap > 24, 'the collapsed Process check has room to detect an unwanted scroll');
  assert.equal(current.top, collapsedPosition, 'layout growth and streamed events do not scroll a collapsed Process');
  await evaluate(`document.getElementById('collapsed-process-layout').remove()`);
  await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open=true`);
  await settle();
  current = await state();
  assert.ok(current.gap <= 24, `opening Process resumes following at the live end, got ${JSON.stringify(current)}`);
  console.log('PASS a collapsed Process does not reopen or auto-follow until expanded');

  // Content can grow after the stream batch has already been pinned (for
  // example when Markdown/fonts finish laying out). The scroll port must use
  // the new scrollHeight instead of leaving the thumb at the old maximum.
  await evaluate(`{const late=document.createElement('div');late.style.height='260px';late.textContent='late layout';document.getElementById('result').append(late);}`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `a late content resize keeps the thumb and content at the end, got ${JSON.stringify(current)}`);
  console.log('PASS a late content resize re-syncs the scrollbar end');

  // Shrinking the viewport changes the maximum scrollTop without changing the
  // content. The body resize path must move the content with the thumb.
  await evaluate(`{const b=document.getElementById('result-body');b.style.flex='0 0 auto';b.style.height=Math.max(80,b.clientHeight-120)+'px';}`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `a viewport resize keeps the content at the scrollbar end, got ${JSON.stringify(current)}`);
  await evaluate(`{const b=document.getElementById('result-body');b.style.removeProperty('height');b.style.removeProperty('flex');}`);
  await settle();
  console.log('PASS a viewport resize re-syncs the scrollbar end');

  // Command output is the other half of a live turn: its panel caps its own
  // height, so expanding it while the reader follows must still land at the end.
  await evaluate(`tool(25)`);
  await settle();
  await evaluate(`openTrace()`);
  await settle();
  current = await state();
  assert.ok(current.gap <= 24, `expanding command output keeps a following reader at the end, got ${JSON.stringify(current)}`);
  await evaluate(`tool(26)`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `command output keeps following, got ${JSON.stringify(current)}`);
  console.log('PASS command panels keep a following reader at the newest output');

  // The reported bug: the batch of the frame the reader is dragging in makes
  // the drag stop short, and the correction that would fix it used to be
  // cancelled by the drag's own scroll event.
  const dragGeometry = await evaluate('track()');
  const grabY = dragGeometry.thumbTop + dragGeometry.thumbHeight / 2;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragGeometry.x, y: grabY, button: 'left', clickCount: 1 });
  const span = dragGeometry.bottom - 3 - grabY;
  for (let step = 1; step <= 6; step++) {
    const y = grabY + (span * step) / 6;
    await evaluate(`stream(${30 + step})`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragGeometry.x, y, button: 'left', buttons: 1 });
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragGeometry.x, y: dragGeometry.bottom - 3, button: 'left', clickCount: 1 });
  await settle();
  current = await state();
  assert.ok(current.gap <= 24, `a drag released at the track end lands on the live end, got ${JSON.stringify(current)}`);
  assert.equal(current.jumpHidden, true, `a drag released at the track end clears the jump control, got ${JSON.stringify(current)}`);
  await evaluate(`stream(40)`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `the batch after that drag still follows, got ${JSON.stringify(current)}`);
  console.log('PASS a scrollbar drag to the track end lands on the live end and keeps following');

  // Reading history must not be undone by the next batch.
  await evaluate(`{const b=document.getElementById('result-body');b.scrollTop=Math.max(0,Math.round(b.scrollHeight/3));}`);
  await settle();
  await evaluate(`stream(41)`);
  await settle();
  const parked = await state();
  assert.ok(parked.gap > 24, `reading earlier output parks the view above the end, got ${JSON.stringify(parked)}`);
  assert.equal(parked.jumpHidden, false, `the jump control appears once the reader scrolls away, got ${JSON.stringify(parked)}`);
  await evaluate(`stream(42)`);
  await settle();
  current = await state();
  assert.equal(current.top, parked.top, `a parked reader is not pulled by later batches, got ${JSON.stringify({ parked, current })}`);
  console.log('PASS earlier output stays put while the stream continues');

  // Wheeling up is a deliberate move into history.
  await wheel(-240);
  const wheeled = await state();
  assert.ok(wheeled.gap > 24, `wheeling up moves away from the end, got ${JSON.stringify(wheeled)}`);
  await evaluate(`stream(43)`);
  await settle();
  current = await state();
  assert.equal(current.top, wheeled.top, `wheeling up survives later batches, got ${JSON.stringify({ wheeled, current })}`);
  console.log('PASS wheeling up releases the follow');

  // The jump control is the way back, and following resumes there.
  // The rail waits for scrolling to settle before reclaiming the scrollbar
  // column, so give the idle reveal its full debounce window.
  await settle();
  await settle();
  await settle();
  await settle();
  await settle();
  await settle();
  await click('.stream-jump-latest');
  current = await state();
  assert.ok(current.gap <= 24, `the jump control reaches the newest output, got ${JSON.stringify(current)}`);
  assert.equal(current.jumpHidden, true, `the jump control hides itself at the end, got ${JSON.stringify(current)}`);
  await evaluate(`stream(44)`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `following resumes after the jump control, got ${JSON.stringify(current)}`);
  console.log('PASS the jump control returns to the end and resumes following');

  // A drag that stops in the middle keeps the position the reader chose.
  await drag(0.4);
  const midDrag = await state();
  assert.ok(midDrag.gap > 24, `a mid-track drag parks above the end, got ${JSON.stringify(midDrag)}`);
  await evaluate(`stream(45)`);
  await settle();
  current = await state();
  assert.equal(current.top, midDrag.top, `a mid-track drag is not pulled by later batches, got ${JSON.stringify({ midDrag, current })}`);
  console.log('PASS a mid-track drag keeps the chosen position');

  // Scrolling back to the end by hand resumes following.
  await wheel(1200);
  await wheel(1200);
  const returned = await state();
  assert.ok(returned.gap <= 24, `wheeling down reaches the end again, got ${JSON.stringify(returned)}`);
  await evaluate(`stream(46)`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `following resumes after wheeling back to the end, got ${JSON.stringify(current)}`);
  console.log('PASS wheeling back to the end resumes following');

  // The jump control hands the reader a keyboard scroller (#result-body), and
  // the same rules apply to the keys that move it.
  await wheel(-300);
  await settle();
  await settle();
  await settle();
  await settle();
  await settle();
  await settle();
  await click('.stream-jump-latest');
  const afterJump = await state();
  assert.ok(afterJump.gap <= 24, `the jump control focuses the reader at the end, got ${JSON.stringify(afterJump)}`);
  assert.equal(await evaluate(`document.activeElement?.id`), 'result-body',
    'the jump control focuses the conversation scroller so the keyboard can move it');
  await key('PageUp', 33);
  await settleScroll();
  const paged = await state();
  assert.ok(paged.gap > 24, `PageUp moves away from the end, got ${JSON.stringify(paged)}`);
  await evaluate(`stream(47)`);
  await settle();
  current = await state();
  assert.equal(current.top, paged.top, `PageUp survives later batches, got ${JSON.stringify({ paged, current })}`);
  await key('End', 35);
  await settleScroll();
  const ended = await state();
  assert.ok(ended.gap <= 24, `End returns to the newest output, got ${JSON.stringify(ended)}`);
  await evaluate(`stream(48)`);
  await settle();
  current = await state();
  assert.equal(current.gap, 0, `following resumes after End, got ${JSON.stringify(current)}`);
  console.log('PASS the keyboard scroller follows the same rules');

  // The scrollbar may only describe space the reader can see. Two things can
  // break that: a box inside a closed disclosure stays laid out (Chromium lays
  // a closed <details> out and merely stops painting it), or a descendant
  // escapes #result and lengthens the port behind the painted content. Both
  // left the reader dragging a thumb that could not reach the newest output.
  await evaluate(`window.range=()=>{
    const body=document.getElementById('result-body');
    const result=document.getElementById('result');
    const bodyRect=body.getBoundingClientRect();
    const contentBottom=Math.max(body.clientHeight,result.getBoundingClientRect().bottom-bodyRect.top+body.scrollTop);
    const closedBoxes=[...body.querySelectorAll('details:not([open]) > :not(summary)')]
      .filter((el)=>el.getBoundingClientRect().height>0||el.getBoundingClientRect().width>0).length;
    return {clientHeight:body.clientHeight,scrollHeight:Math.round(body.scrollHeight),
      contentBottom:Math.round(contentBottom),excess:Math.round(body.scrollHeight-contentBottom),closedBoxes};};`);
  await click('.stream-jump-latest');
  await settle();
  let range = await evaluate('range()');
  assert.equal(range.closedBoxes, 0,
    `a closed disclosure must not keep its content in the layout, got ${JSON.stringify(range)}`);
  assert.ok(range.excess <= 8,
    `the scroll range must end with the content it paints, got ${JSON.stringify(range)}`);
  console.log('PASS the scroll range matches the painted conversation');

  // Collapsing the Process timeline must remove its height from the range: it
  // is the reader's own control over how much of the transcript is in play.
  const processSelectorRange = 'details.output-turn-section[data-turn-section="process"]';
  const openRange = await evaluate('range()');
  await evaluate(`document.querySelector(${JSON.stringify(processSelectorRange)}).open=false`);
  await settle();
  const closedRange = await evaluate('range()');
  assert.ok(closedRange.scrollHeight < openRange.scrollHeight - 40,
    `a collapsed Process removes its height from the range, got ${JSON.stringify({ openRange, closedRange })}`);
  assert.equal(closedRange.closedBoxes, 0,
    `collapsing Process leaves no laid-out content behind, got ${JSON.stringify(closedRange)}`);
  assert.ok(closedRange.excess <= 8,
    `a collapsed Process still ends the range with the content it paints, got ${JSON.stringify(closedRange)}`);
  await evaluate(`document.querySelector(${JSON.stringify(processSelectorRange)}).open=true`);
  await settle();
  console.log('PASS a collapsed Process owns no scroll range');

  // A viewport-pinned overlay - the fullscreen interaction card - is not part of
  // the scroll flow. It paints over the port instead of being laid out after the
  // newest reply, so the diagnostic must not call it content the reader can
  // never scroll to.
  const beforeOverlay = await evaluate('dextScrollReport().content.paintedBottom');
  await evaluate(`{const overlay=document.createElement('section');overlay.id='probe-overlay';
    overlay.style.cssText='position:fixed;inset:0;background:#111';overlay.textContent='overlay';
    document.getElementById('result').append(overlay);}`);
  await settle();
  const overlayReport = await evaluate('dextScrollReport()');
  assert.equal(overlayReport.content.paintedBottom, beforeOverlay,
    `a fixed overlay adds no painted range, got ${JSON.stringify(overlayReport.content)}`);
  assert.equal(overlayReport.content.unreachable, 0,
    `a fixed overlay is never unreachable, got ${JSON.stringify(overlayReport.content)}`);
  assert.equal([...overlayReport.culprits, ...overlayReport.blankOwners, ...overlayReport.unpainted]
    .some((box) => box.position === 'fixed'), false,
    `no report section names the overlay, got ${JSON.stringify(overlayReport)}`);
  await evaluate(`document.getElementById('probe-overlay').remove()`);
  await settle();
  console.log('PASS a viewport-pinned overlay stays out of the scroll range');

  // The turn row is the only place its prompt is shown: one clipped line while
  // closed, the whole submission once opened. No separate Input section repeats it.
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'code-turn',mode:'code',
    source:'import { commit } from "dext/api/git/commit";\\ncommit()',startedAt:Date.now()})`);
  await settle();
  const turnRow = await evaluate(`(()=>{
    const rows=[...document.querySelectorAll('details.output-turn')];
    const row=rows.at(-1);
    if(!row)return 'no-row';
    return JSON.stringify({inputSection:Boolean(row.querySelector('[data-turn-section="input"]')),
      nameHidden:row.querySelector('.output-turn-title-name')?.hidden,
      prompt:row.querySelector('.output-turn-prompt')?.innerText});})()`);
  const codeTurn = JSON.parse(turnRow);
  assert.equal(codeTurn.inputSection, false, 'the turn repeats no Input section: ' + turnRow);
  assert.equal(codeTurn.nameHidden, true, 'the prompt itself is the row label: ' + turnRow);
  assert.equal(codeTurn.prompt.replace(/\u00a0/g, ' ').replace(/\n+$/, ''),
    'import { commit } from "dext/api/git/commit";\ncommit()',
    'the row holds the whole prompt once: ' + turnRow);
  // A Code prompt is source, so it keeps the composer's grammar and theme.
  const highlighted = await evaluate(`(async()=>{
    const el=[...document.querySelectorAll('details.output-turn .output-turn-prompt')].at(-1);
    if(!el)return 'no-prompt';
    for(let i=0;i<40&&!el.querySelector('span[class^="mtk"]');i++)await new Promise(r=>setTimeout(r,50));
    return JSON.stringify({spans:el.querySelectorAll('span[class^="mtk"]').length,text:el.innerText});})()`);
  const codePrompt = JSON.parse(highlighted);
  assert.ok(codePrompt.spans > 0, 'a Code prompt is highlighted: ' + highlighted);
  assert.equal(codePrompt.text.replace(/\u00a0/g, ' ').replace(/\n+$/, ''),
    'import { commit } from "dext/api/git/commit";\ncommit()',
    'highlighting keeps the authored source: ' + JSON.stringify(codePrompt.text));
  console.log('PASS a turn row carries its prompt without an Input section');

  // Expanding a multi-line prompt must leave its first line and its metadata
  // in place. Measure relative to the row so scrolling cannot affect the check.
  const positions = await evaluate(`(()=>{
    const row=document.querySelector('[data-turn-id="code-turn"]');
    const summary=row.querySelector('summary');
    const prompt=summary.querySelector('.output-turn-prompt');
    const time=summary.querySelector('.output-turn-time');
    const spinner=summary.querySelector('.turn-running');
    const measure=()=>{
      const top=summary.getBoundingClientRect().top;
      const range=document.createRange();
      range.selectNodeContents(prompt);
      return {
        text:range.getClientRects()[0].top-top,
        time:time.getBoundingClientRect().top-top,
        spinner:spinner.offsetTop+spinner.offsetHeight/2
      };
    };
    row.open=false;
    const collapsed=measure();
    row.open=true;
    return {collapsed,expanded:measure()};
  })()`);
  for (const key of ['text', 'time', 'spinner']) {
    assert.ok(Math.abs(positions.collapsed[key] - positions.expanded[key]) <= 0.25,
      `the ${key} stays on the first line: ${JSON.stringify(positions)}`);
  }
  console.log('PASS the turn first line stays in place when expanded');

  const shot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'conversation-scroll.png'), Buffer.from(shot.data, 'base64'));
});
