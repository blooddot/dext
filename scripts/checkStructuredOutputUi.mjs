import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

// Run after npm run build. Production Conversation bundle and History renderer,
// with a mocked VS Code message bridge; this is not a VS Code host acceptance test.
const historyBundle = await build({ entryPoints: ['src/features/conversations/presentation/historyRender.ts'], bundle: true, write: false, platform: 'node', format: 'cjs' });
const historyModule = { exports: {} };
new Function('require', 'module', 'exports', historyBundle.outputFiles[0].text)(createRequire(import.meta.url), historyModule, historyModule.exports);
const { renderHistoryProcessBody, renderHistoryRecord, renderHistorySession, renderHistorySessionBody, renderHistoryTurnBody } = historyModule.exports;
// The shared Mermaid bundle is a separate Webview entry; loading it here is what a
// real page does when the first diagram appears.
const mermaidBundle = await build({ entryPoints: ['src/webview/mermaid.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022', minify: true, logLevel: 'silent' });
const diagramsBundle = await build({ entryPoints: ['src/webview/diagrams.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022', minify: true, logLevel: 'silent' });
const raw = ' \r\n' + JSON.stringify({ 中文: '第一行\n"引号" C:\\path **bold** `code` <img src=x>', nested: [{ long: 'x'.repeat(8000) }] }) + '\r\n ';
const command = 'powershell -NoProfile -EncodedCommand ' + Buffer.from('Write-Output "中文"', 'utf16le').toString('base64').repeat(500);
const execution = (result) => ({ invocation: { kind: 'invocation', method: result.kind, source: 'code', arguments: [] },
  method: { id: result.kind, title: result.kind, kind: 'command', source: 'builtin' }, result, durationMs: 1 });
const response = { kind: 'workflow', executions: [execution({ kind: 'ask', text: raw }), execution({ kind: 'terminal', command,
  cwd: 'C:\\' + 'long-path'.repeat(200), stdout: 'ok', stderr: '', status: 'succeeded', exit_code: 0, duration_ms: 1 }),
  execution({ kind: 'ask', text: '# Ordinary Markdown\n\n**still bold**\n\n```mermaid\nflowchart TD\n A[打开宠物] --> B[完成]\n```' }),
  execution({ kind: 'ask', text: '{invalid JSON}' })] };
const usageEvents = [{ phase: 'status', text: '', usage: { totalTokens: 900 } },
  { phase: 'status', text: '', usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 234 } }];
const instructionImage = '.dext-global/attachments/0123456789abcdef01234567.png';
const instruction = { phase: 'tool', toolKind: 'step', solo: true, title: 'User instruction',
  text: `@${instructionImage} verify(input): Promise<string>\n保留这三种签名`, done: true };
const commandEvent = { phase: 'tool', id: 'three', solo: true, toolKind: 'command',
  title: 'pwsh -NoProfile -Command "rg -n ' + 'long-pattern'.repeat(20) + ' src\ngit status --short"',
  text: '223:- matching text\n M src/error.ts\n' + command };
const timing = { agentMs: 18300, toolMs: 0, waitingMs: 0, localMs: 0 };
const compactedTiming = { ...timing, startupMs: 1000, compactions: { timed: 1, ms: 2300,
  completed: [{ before: 947, after: 112, window: 1000 }] } };
const startedAt = new Date(2026, 8, 15, 23, 59, 50).getTime();
const finalTiming = { ...compactedTiming, startedAt, endedAt: startedAt + timing.agentMs };
const record = { id: 't1', createdAt: 1, input: 'structured output', mode: 'code', process: [
  ...usageEvents, { phase: 'message', text: 'Historical trace' }, commandEvent
], output: JSON.stringify(response) };
const code = `const text = '${'x'.repeat(200)}';\n`;
const imagePath = 'C:/github/blooddot/dext/.tmp-tb/monaco-ref-lab/steer-preview.png';
const markdown = '```ts\n' + code + '```\n\n**More output**\n\n![Preview](' + imagePath + ') ![Missing](./missing.png)'
  + '\n\n## Git 历史\n\n| 日期 | 提交 | 作者 | 内容 |\n|---|---|---|---|\n'
  + '| 2025-02-07 | `89a7a6ff56b` | guohong | [装备排序](https://example.com/issue) |';
const markdownResponse = { kind: 'workflow', executions: [execution({ kind: 'ask', text: markdown })] };
const markdownRecord = { ...record, id: 'markdown', input: 'Markdown starting with code', mode: 'ask',
  process: [], output: JSON.stringify(markdownResponse) };

await runWebviewChecks(async ({ evaluate, settle, send, click, key }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.messages=[];
    window.richCopies=[];
    navigator.clipboard.write=async items=>{
      if(window.denyRichCopy)throw new DOMException('Denied','NotAllowedError');
      richCopies.push(...items);
    };
    window.acquireVsCodeApi=()=>({postMessage:m=>{messages.push(m);if(m.type==='clipboardWrite')queueMicrotask(()=>host({type:'clipboardWriteResult',requestId:m.requestId,success:true}));},getState:()=>({}),setState:()=>{}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  await evaluate(mermaidBundle.outputFiles[0].text);
  await evaluate(diagramsBundle.outputFiles[0].text);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/motion.js', 'utf8'));
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  const checkMarkdownImage = async section => {
    await evaluate(`document.querySelector('${section} dext-local-image').scrollIntoView({block:'center'})`);
    await settle();
    const loaded = await evaluate(`(async()=>{
      const [preview, missing]=document.querySelectorAll('${section} dext-local-image');
      const source=preview.dataset.source;
      if(!messages.some(m=>m.type==='resolveMarkdownImage' && m.source===source)) return 'no image request';
      host({type:'markdownImage',source:missing.dataset.source});
      const ready=new Promise(resolve=>{
        const timer=setTimeout(()=>{observer.disconnect();resolve(false)},3000);
        const observer=new MutationObserver(()=>{
          if(!preview.querySelector('img'))return;
          clearTimeout(timer);observer.disconnect();resolve(true);
        });
        observer.observe(preview,{childList:true,subtree:true});
      });
      host({type:'markdownImage',source,uri:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='});
      await ready;
      return [preview.querySelector('img')?.naturalWidth,preview.querySelector('a')?.getAttribute('href'),missing.querySelector('a')?.textContent];
    })()`);
    assert.deepEqual(loaded,[1,imagePath,'Missing'],section + ' resolves local images and keeps missing files clickable');
  };
  const checkMarkdownCopy = async (section, outputButton, messageType) => {
    await checkMarkdownImage(section);
    const output = `${section} ${outputButton}`;
    const block = `${section} .markdown-code-copy`;
    for (const width of [760, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await settle();
      assert.equal(await evaluate(`(() => {
        const output = document.querySelector(${JSON.stringify(output)}).getBoundingClientRect();
        const block = document.querySelector(${JSON.stringify(block)}).getBoundingClientRect();
        return output.height > 0 && block.height > 0 && ${messageType === 'copy' ? 'output.bottom <= block.top' : 'block.bottom <= output.top'};
      })()`), true, `Output and code copy occupy separate rows at ${width}px`);
    }
    await evaluate('messages.length=0; richCopies.length=0');
    await click(output);
    assert.equal(await evaluate('richCopies.length'), 1);
    assert.equal(await evaluate(`messages.some(m=>m.type===${JSON.stringify(messageType)})`), false, 'no second plain write');
    assert.equal(await evaluate("richCopies[0].getType('text/plain').then(blob=>blob.text())"), markdown);
    assert.deepEqual(await evaluate(`(async()=>{
      const html=await (await richCopies[0].getType('text/html')).text();
      const doc=new DOMParser().parseFromString(html,'text/html');
      return {
        heading:doc.querySelector('h2')?.textContent,
        rows:[...doc.querySelectorAll('tr')].map(row=>[...row.cells].map(cell=>cell.textContent)),
        href:doc.querySelector('td a')?.href, code:doc.querySelector('pre code')?.textContent,
        extras:doc.querySelectorAll('button,img,dext-local-image,.markdown-code-toolbar').length
      };
    })()`), { heading:'Git 历史', rows:[['日期','提交','作者','内容'],['2025-02-07','89a7a6ff56b','guohong','装备排序']],
      href:'https://example.com/issue', code, extras:0 });
    for (const [selector, label, expected] of [[output, 'Copy output', markdown], [block, 'Copy code', code]]) {
      assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-label')`), label);
      await evaluate(`messages.length = 0; window.denyRichCopy=${selector === output}`);
      await click(selector);
      assert.equal(await evaluate(`messages.findLast(m => m.type === ${JSON.stringify(messageType)})?.text`), expected);
    }
    assert.equal(await evaluate('richCopies.length'), 1, 'code copy stays text only');
  };
  const checkChangedFileActions = async (turn, sessionId, turnId, diffMessage, addMessage) => {
    // Let the turn's pending scroll and layout run before the click helper measures its targets.
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const summary = `${turn} [data-turn-section="changes"] > summary`;
    const tableVisible = () => evaluate(`document.querySelector('${turn} .output-turn-changes').getBoundingClientRect().height > 0`);
    assert.equal(await evaluate(`document.querySelector('${summary}').innerText.trim()`), 'Changed files · 1');
    assert.equal(await tableVisible(), false, 'the file table starts collapsed');
    await click(summary);
    assert.equal(await tableVisible(), true);
    const headers = await evaluate(`[...document.querySelectorAll('${turn} .output-turn-changes th')].map(cell=>cell.textContent)`);
    assert.deepEqual(headers, ['File', 'Change', 'Diff', '']);
    assert.equal(await evaluate(`document.querySelectorAll('${turn} .output-turn-changes thead button').length`), 0);
    const reference = { type: 'openFileReference', sessionId, turnId, reference: 'src/view.ts' };
    for (const [selector, expected] of [
      ['.output-turn-change-path a', [reference]],
      ['.turn-output-body .output-turn-change-link', [reference]],
      ['.output-turn-change-reason', []]
    ]) {
      await evaluate('messages.length = 0');
      await click(`${turn} ${selector}`);
      assert.deepEqual(await evaluate('messages'), expected, `${turn} ${selector}`);
    }
    const diff = `${turn} .output-turn-change-diff button`;
    await evaluate('messages.length = 0');
    await click(diff);
    assert.deepEqual(await evaluate('messages'), [diffMessage]);
    await evaluate(`messages.length = 0; document.querySelector('${diff}').focus()`);
    await key('Enter', 13);
    assert.deepEqual(await evaluate('messages'), [diffMessage]);
    await evaluate('messages.length = 0');
    await click(`${turn} .output-turn-change-add`);
    assert.deepEqual(await evaluate('messages'), [addMessage]);
    await evaluate(`document.querySelector('${summary}').focus()`);
    await key('Enter', 13);
    assert.equal(await tableVisible(), false, 'Enter collapses the file table');
  };
  await evaluate(`window.selection={profileId:'codex',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    window.sidebarFixture={methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection};
    host({type:'state',state:sidebarFixture});
    host({type:'conversations',sessions:[{id:'active',title:'JSON',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});
    host({type:'executing',value:true,sessionId:'active',turnId:'t1',source:'structured output',mode:'code',startedAt:${startedAt}});
    host({type:'turnTiming',sessionId:'active',turnId:'t1',timing:{...${JSON.stringify(timing)},agentMs:1000}});`);
  assert.equal(await evaluate(`document.querySelector('.turn-metrics > summary').textContent`), '1s');
  const checkTimestamps = async (finished) => {
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.output-turn-time, .turn-end-time')].map(el=>[el.textContent,el.title])`),
      [['23:59:50','Started 2026-09-15 23:59:50'], ...(finished ? [['09/16 00:00:08','Ended 2026-09-16 00:00:08']] : [])]);
  };
  await checkTimestamps(false);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.turn-output, .turn-footer')].map(el=>el.offsetHeight)`),
    [0, 0], 'No empty output divider or footer while running');
  await evaluate(`host({type:'agentEvents',sessionId:'active',events:[...${JSON.stringify(usageEvents)},{phase:'message',id:'partial',text:'{"partial":'}]});`);
  await settle();
  const processSummary = '[data-turn-section="process"] > summary';
  const checkUsage = async label => {
    const header = await evaluate(`document.querySelector(${JSON.stringify(processSummary)}).textContent`);
    assert.doesNotMatch(header, /tokens|context/i, label);
    assert.match(await evaluate(`document.querySelector('.turn-metrics > summary').textContent`), /1\.2k tokens/, label);
    return header;
  };
  assert.equal(await checkUsage('live usage'), 'Thinking');
  const progressLabel = `document.querySelector('${processSummary} .turn-section-meta')`;
  const progressAnimation = () => evaluate(`getComputedStyle(${progressLabel}).animationName`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await progressAnimation(), 'none', 'System reduced motion keeps Thinking static');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await evaluate("document.body.classList.add('vscode-reduce-motion')");
  assert.equal(await progressAnimation(), 'none', 'VS Code reduced motion keeps Thinking static');
  await evaluate("document.body.classList.remove('vscode-reduce-motion')");
  assert.equal(await progressAnimation(), 'dext-progress-shimmer');
  await evaluate(`window.progressShimmer = ${progressLabel}.getAnimations()[0]`);
  const hover = async (selector, offsetX) => {
    const rect = await evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
    await send('Input.dispatchMouseEvent', {type:'mouseMoved', x:rect.left+(offsetX ?? rect.width/2), y:rect.top+rect.height/2});
  };
  const liveActions = '.turn-activity .output-turn-actions';
  const hitActions = () => evaluate(`[...document.querySelectorAll('${liveActions} > button')].filter(button=>{
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.left+rect.width/2, rect.top+rect.height/2));
  }).map(button=>button.title)`);
  for (const width of [760, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await hover(`${processSummary} .turn-section-meta`);
    assert.deepEqual(await hitActions(), ['Edit input in Dext', 'Copy input only'], `Thinking reveals both actions at ${width}px`);
    await hover(liveActions, -10);
    assert.deepEqual(await hitActions(), ['Edit input in Dext', 'Copy input only'], `Crossing the row keeps both actions clickable at ${width}px`);
    const copy = `${liveActions} [title="Copy input only"]`;
    await evaluate('messages.length = 0');
    await hover(copy);
    await click(copy);
    assert.equal(await evaluate(`messages.findLast(m=>m.type==='clipboardWrite')?.text`), record.input);
    assert.equal(await evaluate(`document.querySelector('[data-turn-section="process"]').open`), false);
    await hover('.output-turn > summary');
    assert.deepEqual(await hitActions(), [], `Hovering the prompt leaves live actions hidden at ${width}px`);
  }
  console.log('PASS Thinking actions stay clickable across the running row');
  await evaluate(`{
    const summary=document.querySelector('.turn-metrics > summary');
    summary.click();
    summary.focus();
    host({type:'turnTiming',sessionId:'active',turnId:'t1',timing:${JSON.stringify(timing)}});
    host({type:'agentEvent',sessionId:'active',event:{phase:'status',text:'',usage:{contextTokens:200,contextWindowTokens:1000}}});
  }`);
  await settle();
  assert.equal(await evaluate(`document.activeElement.matches('.turn-metrics[open] > summary')`), true);
  assert.deepEqual(await evaluate(`[...document.activeElement.querySelectorAll('span')].map(item=>item.textContent)`),
    ['18.3s', '1.2k tokens', '20% context']);
  assert.equal(await checkUsage('live timing and context'), 'Thinking');
  const checkPanels = async (processOpen, metricsOpen) => {
    assert.deepEqual(await evaluate(`['[data-turn-section="process"] > .turn-section-body','.metric-panels'].map(selector=>
      document.querySelector(selector).getBoundingClientRect().height>0)`), [processOpen, metricsOpen]);
  };
  await checkPanels(false, true);
  await click(processSummary);
  await checkPanels(true, true);
  await hover('[data-turn-section="process"] > .turn-section-body');
  assert.deepEqual(await hitActions(), [], 'The open timeline does not reveal the live actions');
  for (const width of [760, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await settle();
    assert.ok(await evaluate(`{
      const box = selector=>document.querySelector(selector).getBoundingClientRect();
      const process = box('${processSummary}'), usage = box('.turn-metrics > summary');
      const panel = box('.metric-panels'), timeline = box('[data-turn-section="process"] > .turn-section-body');
      const spans = [...document.querySelectorAll('.turn-metrics > summary span')];
      ${width === 760 ? 'process.top===usage.top && process.right<usage.left' : 'usage.top>=process.bottom'} &&
        spans.every(el=>el.getBoundingClientRect().top===spans[0].getBoundingClientRect().top) &&
        usage.right<=innerWidth && panel.right<=innerWidth && timeline.right<=innerWidth &&
        panel.top>=usage.bottom && timeline.top>=panel.bottom
    }`), 'Independent summaries and metrics above the timeline at ' + width);
  }
  await click('.turn-metrics > summary span');
  await checkPanels(true, false);
  await evaluate(`document.querySelector('${processSummary}').focus()`);
  await key('Enter', 13);
  await checkPanels(false, false);
  await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log('PASS live timing, independent disclosures, panel order and narrow layout');
  assert.equal(await evaluate(`document.querySelectorAll('.json-output').length`), 0, 'incomplete streaming output is not JSON');
  assert.ok(await evaluate(`document.getElementById('result').textContent.includes('{"partial":')`), 'incomplete stream stays visible');
  assert.equal(await evaluate(`document.querySelectorAll('.agent-stream-item .markdown-diagram').length`), 0, 'a streaming row renders no diagram mid-fence');
  await evaluate(`host({type:'agentEvents',sessionId:'active',events:[{phase:'message',id:'final',text:${JSON.stringify('```mermaid\nflowchart TD\n A[过程] --> B[完成]\n```')},replace:true,done:true}]});`);
  await settle();
  assert.equal(await evaluate(`document.querySelectorAll('.agent-stream-item .markdown-diagram').length`), 0, 'a folded Process defers its finished diagram');
  await click(processSummary);
  assert.equal(await evaluate(`new Promise(resolve=>{const deadline=Date.now()+15000;const check=()=>{if(document.querySelector('.agent-stream-item [data-diagram-state=ready] svg'))resolve(true);else if(Date.now()>deadline)resolve(false);else setTimeout(check,50);};check();})`), true, 'opening a finished Process renders its latest diagram');
  assert.equal(await evaluate(`document.querySelector('.agent-stream-item [data-diagram-state=ready] svg').textContent.includes('过程')`), true);
  assert.equal(await evaluate(`document.querySelector('.process-filter')`), null, 'a text-only trace needs no filter');
  await evaluate(`host({type:'agentEvents',sessionId:'active',events:[
    {phase:'tool',id:'one',groupId:'tools',groupLabel:'Tools',title:'First',text:'start'},
    {phase:'tool',id:'two',groupId:'tools',title:'Second',text:'other'},
    {phase:'message',id:'one',text:'Following the group',done:true},
    ${JSON.stringify({ phase: 'tool', id: commandEvent.id, solo: true, text: command })}
  ]});`);
  await settle();
  const commandState = await evaluate(`(() => {
    document.querySelector('[data-turn-section="process"]').open=true;
    const group=document.querySelector('.agent-trace-tool');
    group.open=true;
    window.firstCommand=group.querySelector('.agent-trace-command');
    firstCommand.open=true;
    firstCommand.querySelector('summary').focus();
    return {title:group.querySelector('.agent-stream-summary-label').textContent,
      grouped:group.querySelectorAll('.agent-trace-command').length,
      standalone:document.querySelectorAll('.agent-stream-panel > .agent-trace-command').length};
  })()`);
  assert.deepEqual(commandState, { title: 'Tools', grouped: 2, standalone: 1 });
  const solo = '.agent-stream-panel > .agent-trace-command';
  const label = solo + ' .agent-trace-command-label';
  assert.equal(await evaluate(`document.querySelector('${label}').textContent`), command.slice(0, 180),
    'A titleless event uses a short preview of its output');
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:${JSON.stringify({ ...commandEvent, replace: true })}})`);
  assert.equal(await checkUsage('live commands'), 'Thinking · Ran 3 commands');
  assert.ok(await evaluate(`progressShimmer && progressShimmer === ${progressLabel}.getAnimations()[0]`),
    'Updating counts preserves the current progress shimmer');
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'compaction',id:'one',text:'Compacting context…',replace:true,done:false}})`);
  assert.equal(await evaluate(`document.querySelector('${processSummary}').textContent`), 'Compacting context… · Ran 3 commands');
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'compaction',id:'one',text:'Context compacted · 94.7% → 11.2%',replace:true,done:true}})`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.agent-trace-compaction')].map(row=>row.textContent)`), ['Context compacted · 94.7% → 11.2%']);
  const checkCompactions = async label => {
    const metrics = await evaluate(`Object.fromEntries([...document.querySelectorAll('.metric-panel .metric-row')]
      .map(row=>[row.querySelector('span').textContent,row.querySelector('strong').textContent]))`);
    assert.equal(metrics['Agent execution'], '15s', label);
    assert.equal(metrics['Context compaction (1)'], '2.3s', label);
    assert.equal(metrics.Compactions, '1', label);
    assert.equal(metrics['#1'], '94.7% → 11.2%', label);
  };
  await evaluate(`host({type:'turnTiming',sessionId:'active',turnId:'t1',timing:${JSON.stringify(compactedTiming)}})`);
  await checkCompactions('live');
  assert.match(await evaluate(`document.querySelector('.turn-metrics > summary').textContent`), /1\.2k tokens/);
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'status',text:'Thinking'}})`);
  await evaluate(`host({type:'agentEvents',sessionId:'active',events:[{phase:'tool',id:'one',groupId:'tools',text:' + more'}]});`);
  await settle();
  assert.deepEqual(await evaluate(`({
    same: document.querySelector('.agent-trace-tool .agent-trace-command')===firstCommand,
    groupLabel: firstCommand.closest('.agent-trace-tool').querySelector('.agent-stream-summary-label').textContent,
    open: firstCommand.open,
    focused: document.activeElement===firstCommand.querySelector('summary'),
    text: firstCommand.querySelector('code').textContent
  })`), { same: true, groupLabel: 'Tools', open: true, focused: true, text: 'start + more' });
  await click('.process-toolbar > [title="Copy process"]');
  assert.ok((await evaluate(`messages.findLast(m=>m.type==='clipboardWrite').text`))
    .includes('First\nstart + more\n\nSecond\nother\n\nFollowing the group'), 'Tool and message sharing an id both survive Process copy');
  const textView = '.process-filter [data-process-view="text"]';
  const allView = '.process-filter [data-process-view="all"]';
  await click(textView);
  assert.deepEqual(await evaluate("messages.findLast(m=>m.type==='setProcessFilter')"), {type:'setProcessFilter',textOnly:true});
  assert.deepEqual(await evaluate(`[document.querySelector('${textView}').ariaPressed,
    ...[...document.querySelectorAll('.agent-stream-panel > details')].map(row=>row.offsetHeight)]`), ['true',0,0]);
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'tool',id:'read',toolKind:'file',text:'Read one.ts'}})`);
  assert.equal(await checkUsage('read and repeated command output'), 'Thinking · Ran 3 commands');
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'tool',id:'two',groupId:'tools',text:' + late'}})`);
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'tool',id:'edit',toolKind:'file',files:['one.ts'],text:'Edit'}})`);
  assert.equal(await checkUsage('first edit'), 'Thinking · Edited 1 file · Ran 3 commands');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.agent-trace-tool')].map(group =>
    [...group.querySelectorAll('.agent-trace-command-label')].map(label => label.textContent))`),
    [['First', 'Second'], ['Read one.ts', 'Edit']], 'a late update preserves the following group');
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'tool',id:'edit',toolKind:'file',files:['one.ts','two.ts'],text:'Done',done:true}});
    host({type:'agentEvent',sessionId:'active',event:{phase:'status',text:'Checking'}})`);
  assert.equal(await checkUsage('status retains counts'), 'Checking · Edited 2 files · Ran 3 commands');
  assert.ok(await evaluate(`progressShimmer === ${progressLabel}.getAnimations()[0]`),
    'Changing status with edit and command counts keeps the same shimmer');
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:{phase:'reasoning',text:'Reviewing results'}})`);
  assert.equal(await checkUsage('thinking resumes'), 'Thinking · Edited 2 files · Ran 3 commands');
  assert.equal(await progressAnimation(), 'dext-progress-shimmer');
  await settle();
  assert.equal(await evaluate(`[...document.querySelectorAll('.agent-stream-panel > details')].every(row=>!row.offsetHeight)`), true);
  await evaluate(`host({type:'agentEvent',sessionId:'active',event:${JSON.stringify(instruction)}})`);
  await settle();
  const checkInstruction = async context => {
    const visibleInstructions = `[...document.querySelectorAll('.agent-stream-panel > details code')]
      .filter(code=>code.offsetHeight).map(code=>code.textContent)`;
    assert.deepEqual(await evaluate(visibleInstructions), [instruction.text.replace('@.dext-global/attachments/', '')]);
    await click('[data-user-instruction] .attachment-chip .attachment-open');
    assert.deepEqual(await evaluate("messages.findLast(m=>m.type==='openFileReference')"),
      { type: 'openFileReference', ...context, reference: instructionImage });
  };
  await checkInstruction({ sessionId: 'active', turnId: record.id });
  await click('.process-toolbar > [title="Copy process"]');
  const proseCopy = await evaluate(`messages.findLast(m=>m.type==='clipboardWrite').text`);
  assert.match(proseCopy, /Following the group[\s\S]*Reviewing results/);
  assert.ok(proseCopy.endsWith('Reviewing results\n\nUser instruction\n' + instruction.text));
  assert.doesNotMatch(proseCopy, /First|start|Second|other|EncodedCommand|one\.ts|EditDone/);
  const instructions = "document.querySelector('.turn-instructions')";
  assert.equal(await evaluate(`${instructions}.checkVisibility()`), false);
  await click(processSummary);
  assert.equal(await evaluate(`${instructions}.querySelector('.turn-instruction-label').innerText`), 'User instruction');
  await click('.turn-instructions .attachment-open');
  assert.deepEqual(await evaluate("messages.findLast(m=>m.type==='openFileReference')"),
    { type: 'openFileReference', sessionId: 'active', turnId: record.id, reference: instructionImage });
  const secondInstruction = { ...instruction, id: 'steer-2', text: '只传本次检查发现的问题，按文件分组。', replace: true };
  const appendInstruction = async event => {
    await evaluate(`host({type:'agentEvent',sessionId:'active',event:${JSON.stringify(event)}})`);
    await settle();
  };
  await appendInstruction(secondInstruction);
  assert.equal(await evaluate(`${instructions}.innerText.trim()`), 'User instructions · 2');
  assert.equal(await evaluate(`${instructions}.firstElementChild===document.activeElement`), true);
  await key('Enter', 13);
  await appendInstruction({ ...secondInstruction, id: 'steer-3' });
  await appendInstruction(secondInstruction);
  assert.deepEqual(await evaluate(`[
    ${instructions}.open, ${instructions}.firstElementChild===document.activeElement,
    ${instructions}.firstElementChild.innerText, [...${instructions}.querySelectorAll('.turn-instruction-text')].map(el=>el.textContent)
  ]`), [true, true, 'User instructions · 3', [
    instruction.text.replace('@.dext-global/attachments/', ''), secondInstruction.text, secondInstruction.text
  ]]);
  for (const width of [320, 480, 1000]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await settle();
    assert.equal(await evaluate(`[...${instructions}.querySelectorAll('.turn-instruction-text')].every(el=>
      el.checkVisibility() && el.scrollWidth<=el.clientWidth+1)`), true, 'Expanded instructions fit at ' + width);
  }
  await click(processSummary);
  assert.equal(await evaluate(`${instructions}.checkVisibility()`), false);
  await click(processSummary);
  assert.equal(await evaluate(`${instructions}.open && ${instructions}.checkVisibility()`), true);
  await click('.turn-instructions > summary');
  assert.equal(await evaluate(`${instructions}.innerText.trim()`), 'User instructions · 3');
  await click(processSummary);
  console.log('PASS live instructions group in arrival order, keep keyboard focus and hide all text when collapsed');
  await click(allView);
  assert.equal(await evaluate(`firstCommand.open && firstCommand.offsetHeight>0 && firstCommand===document.querySelector('.agent-trace-command')`), true);
  console.log('PASS Text filters grouped, standalone and incoming tools, preserves counts, copy scope and open commands');
  for (const width of [760, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.ok(await evaluate(`{
      const header = document.querySelector('${processSummary} .turn-section-meta');
      const usage = document.querySelector('.turn-metrics > summary').getBoundingClientRect();
      const process = header.parentElement.getBoundingClientRect();
      header.scrollWidth<=header.clientWidth+1 && header.scrollHeight<=header.clientHeight+1 &&
        ${width === 760 ? 'process.top===usage.top && process.right<usage.left' : 'usage.top>=process.bottom'}
    }`), 'Counts fit beside Thinking at ' + width);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log('PASS live trace grouping, streaming append, disclosure identity and keyboard focus');
  await evaluate(`host({type:'agentEvents',sessionId:'active',events:[{phase:'status',text:'Finishing'}]});
    host({type:'execution',sessionId:'active',turnId:'t1',response:${JSON.stringify(response)}});
    host({type:'executing',value:false,sessionId:'active',turnId:'t1',timing:${JSON.stringify(finalTiming)}});`);
  await settle();
  await checkTimestamps(true);
  assert.equal(await checkUsage('completed usage'), 'Worked · Edited 2 files · Ran 3 commands');
  assert.equal(await progressAnimation(), 'none');
  await checkCompactions('completed');
  assert.equal(await evaluate(`document.querySelector('[data-turn-section="input"]')`), null, 'no Input section');
  const checkTurnActions = async () => {
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.turn-section > summary button')].map(b=>b.title)`),
      ['Edit input in Dext','Copy input only']);
    assert.ok(await evaluate(`!!document.querySelector('.output-turn-actions .codicon-edit')`));
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.turn-footer-actions > button')].map(b=>b.title)`),
      ['Copy output','Retry this turn','Fork from this turn','Add this turn to Input as an @ reference','Copy turn as Markdown','Delete turn from Dext']);
    assert.equal(await evaluate(`[...document.querySelectorAll('.turn-footer-actions > button')].every(b=>
      !b.textContent && b.title===b.getAttribute('aria-label') && b.querySelector('.codicon') && b.getBoundingClientRect().width>0)`),
      true, 'Each footer action is a visible icon with an accessible label');
    assert.equal(await evaluate(`document.querySelector('.output-turn > summary button, .turn-output > .output-copy')`), null);
    const point = await evaluate(`{
      const title = document.querySelector('.output-turn > summary');
      title.scrollIntoView({block:'center'});
      const rect = title.getBoundingClientRect();
      ({x:rect.left+30,y:rect.top+8})
    }`);
    await send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
    await settle();
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.output-turn-actions')).opacity`), '1');
    await click('.output-turn-actions [title="Copy input only"]');
    assert.equal(await evaluate(`messages.findLast(m=>m.type==='clipboardWrite')?.text`), record.input);
    assert.equal(await evaluate(`document.querySelector('[data-turn-section="process"]').open`), false);
    const completed = await evaluate(`document.querySelector('${processSummary}').textContent`);
    await click(processSummary);
    await click('.process-toolbar > [title="Copy process"]');
    assert.ok((await evaluate(`messages.findLast(m=>m.type==='clipboardWrite')?.text`)).includes(commandEvent.title + '\n' + commandEvent.text));
    assert.equal(await evaluate(`document.querySelector('${processSummary}').textContent`), completed);
    await click(processSummary);
    await click('.turn-footer-actions [title="Copy turn as Markdown"]');
    assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='copyTurn')`), {type:'copyTurn',sessionId:'active',turnId:'t1'});
    await key('Tab',9);
    assert.equal(await evaluate('document.activeElement.title'), 'Delete turn from Dext');
    await key('Enter',13);
    assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='deleteTurn')`), {type:'deleteTurn',sessionId:'active',turnId:'t1'});
  };
  await checkTurnActions();
  const forkTrigger = '.turn-footer-actions [title="Fork from this turn"]';
  await click(forkTrigger);
  await click('.fork-menu:popover-open > button:nth-child(2)');
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='compactFork')`),
    {type:'compactFork',forkMode:'clean',sessionId:'active',turnId:'t1'});
  await click(forkTrigger);
  await click('.fork-menu:popover-open > button:nth-child(3)');
  assert.equal(await evaluate(`messages.at(-1).forkMode`), 'choose');
  await evaluate(`host({type:'forkChoices',sessionId:'active',turnId:'t1',turns:[
    {id:'a',input:'First',answer:'Alpha',chars:120}, {id:'b',input:'Second',answer:'Beta',chars:80},
    {id:'t1',input:'Third',answer:'Gamma',chars:30}]})`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('dialog[open] .interaction-primary').disabled`), true);
  await click('.fork-options label:nth-child(3)');
  await click('.fork-options label:first-child');
  assert.match(await evaluate(`document.querySelector('dialog[open] .interaction-feedback').textContent`), /2 \/ 3 selected.*150/);
  await click('dialog[open] .interaction-primary');
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='compactFork')`),
    {type:'compactFork',forkMode:'selective',sessionId:'active',turnId:'t1',selectedIds:['a','t1']});
  const displayed = await evaluate(`document.querySelector('pre.json-output-text > code').textContent`);
  assert.deepEqual(JSON.parse(displayed), JSON.parse(raw));
  assert.equal(await evaluate(`document.querySelectorAll('.json-output strong,.json-output img').length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll('.json-output').length`), 1);
  assert.ok(await evaluate(`Array.from(document.querySelectorAll('.markdown-body strong')).some(el=>el.textContent==='still bold')`));
  assert.equal(await evaluate(`new Promise(resolve=>{const deadline=Date.now()+15000;const check=()=>{if(document.querySelector('[data-diagram-state=ready] svg'))resolve(true);else if(Date.now()>deadline)resolve(false);else setTimeout(check,50);};check();})`), true, 'a Mermaid fence in Output renders a diagram');
  assert.equal(await evaluate(`document.querySelector('[data-diagram-state=ready] svg').textContent.includes('完成')`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.markdown-diagram-staging').length`), 0, 'diagram staging DOM is cleaned up');
  assert.ok(await evaluate(`document.getElementById('result').textContent.includes('{invalid JSON}')`));
  await click('.json-output .output-copy');
  assert.equal(await evaluate(`messages.findLast(m=>m.type==='clipboardWrite').text`), raw, 'live copy is byte-for-byte source');
  await click('.json-disclosure > summary');
  assert.equal(await evaluate(`document.querySelector('.json-disclosure').open`), false);
  await click('.json-disclosure > summary');
  assert.equal(await evaluate(`document.querySelector('[data-turn-section=output]').textContent.includes('EncodedCommand')`), false, 'terminal API results stay out of Output');
  await click(processSummary);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${label}')).whiteSpace`), 'nowrap');
  await click(`${solo} > summary`);
  assert.equal(await evaluate(`document.querySelector('${solo}').open`), true);
  const checkCommand = async () => {
    assert.equal(await evaluate(`document.querySelector('${label}').textContent`), commandEvent.title);
    assert.equal(await evaluate(`document.querySelector('${solo} code').textContent`), commandEvent.text);
    assert.deepEqual(await evaluate(`(() => {
      const code = document.querySelector('${solo} code');
      const colors = [code, ...code.querySelectorAll('span')].map(el=>getComputedStyle(el).color);
      return [[...code.querySelectorAll('span')].map(el=>el.textContent), new Set(colors).size];
    })()`), [['223', ' M'], 3]);
  };
  await checkCommand();

  const commandAppearance = () => evaluate(`(() => {
    const row = document.querySelector('${solo}');
    const summary = getComputedStyle(row.querySelector('summary'));
    const output = getComputedStyle(row.querySelector('pre'));
    return [summary.fontSize, summary.minHeight, output.maxHeight, output.overflowY, output.whiteSpace, output.borderTopWidth,
      output.padding, output.fontSize, output.lineHeight, output.color];
  })()`);
  const sidebarAppearance = await commandAppearance();
  assert.deepEqual(sidebarAppearance.slice(3, 6), ['auto', 'pre-wrap', '0px']);
  const checkWidths = async (selector) => {
    for (const width of [760, 480, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await settle();
      const sizes = await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).map(el=>({name:el.className||el.id,width:el.clientWidth,scroll:el.scrollWidth}))`);
      assert.ok(sizes.length > 0);
      assert.ok(sizes.every(s=>s.scroll<=s.width+1), `${width}px overflow: ${JSON.stringify(sizes)}`);
      assert.equal(await evaluate(`(() => {
        const el = document.querySelector('${label}');
        return el.clientHeight > parseFloat(getComputedStyle(el).lineHeight) &&
          el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
      })()`), true, 'Expanded command wraps without clipping at ' + width);
    }
  };
  await checkWidths('#result-body,.process-toolbar,.process-filter,.json-output,.agent-trace-command,.turn-footer,.turn-end-time');
  const footerSummary = '.turn-footer .turn-metrics > summary';
  assert.equal(await evaluate(`document.querySelector('${footerSummary} .codicon-chevron-down')`), null);
  await click(footerSummary);
  await checkPanels(true, true);
  await evaluate(`document.querySelector('.metric-category.agent').open=true`);
  await checkWidths('.metric-panel,.metric-details,.metric-row');
  await key('Enter', 13);
  await checkPanels(true, false);
  for (const width of [760, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`{
      const actions=document.querySelector('.turn-footer-actions').getBoundingClientRect();
      const usage=document.querySelector('.turn-metrics > summary').getBoundingClientRect();
      ${width === 760 ? 'usage.top===actions.top && usage.left>=actions.right' : 'usage.top>=actions.bottom'}
    }`), true, 'Action and usage alignment at ' + width);
  }
  console.log('PASS live JSON folding, literal strings, exact copy, full command and 760/480/320px layout');

  // Re-open the persisted workflow through Conversation's actual hydration path.
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:{id:'active',createdAt:1,updatedAt:2,turns:[${JSON.stringify({ ...record, timing: finalTiming, spillPath: "overflow.txt", spillLines: { 3: 17 } })}]}});`);
  await settle();
  await checkTimestamps(true);
  assert.equal(await checkUsage('reopened usage'), 'Worked');
  await checkCompactions('reopened');
  assert.match(await evaluate(`document.querySelector('.turn-metrics > summary').textContent`), /18\.3s/);
  await checkTurnActions();
  assert.equal(await evaluate(`document.querySelector('.turn-output .turn-spill')`), null);
  await click(processSummary);
  await evaluate("host({type:'processFilter',textOnly:true})");
  await click('.process-toolbar > [title="Copy process"]');
  assert.equal(await evaluate("messages.findLast(m=>m.type==='clipboardWrite').text"), 'Historical trace');
  await evaluate("host({type:'processFilter',textOnly:false})");
  await click('.agent-trace-command > summary');
  await checkCommand();
  await click('.agent-trace-command [title="Open command output"]');
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='openSpillFile')`),
    { type: 'openSpillFile', sessionId: 'active', turnId: 't1', line: 17 });
  await click(processSummary);
  console.log('PASS live and reopened input, process and six keyboard-accessible footer icons');
  assert.equal(await evaluate(`document.querySelector('.json-output-text').textContent`), displayed);
  await click('.json-output .output-copy');
  assert.equal(await evaluate(`messages.findLast(m=>m.type==='clipboardWrite').text`), raw);

  const cleanCopy = { ...record, id: 'clean-row', sourceTurnId: 't1', process: [] };
  const cleanSession = { id: 'active', createdAt: 1, updatedAt: 3, turns: [cleanCopy],
    forkSource: { mode: 'clean', sessionId: 'prior', turnId: 't1', recall: true } };
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:${JSON.stringify(cleanSession)}})`);
  await settle();
  assert.deepEqual(await evaluate("messages.findLast(m=>m.type==='loadStoredTurn')"),
    { type: 'loadStoredTurn', sessionId: 'active', turnId: 'clean-row' });
  await evaluate(`host({type:'storedTurn',sessionId:'active',turn:${JSON.stringify({ ...cleanCopy, process: [...record.process, instruction, secondInstruction], timing: finalTiming })}})`);
  await settle();
  assert.equal(await evaluate("document.querySelector('.json-output-text').textContent"), displayed);
  assert.equal(await evaluate("document.querySelector('[data-turn-section=process]').open"), false);
  assert.equal(await evaluate(`${instructions}.innerText.trim()`), 'User instructions · 2');
  assert.equal(await evaluate("document.querySelectorAll('.agent-stream-panel [data-user-instruction]').length"), 0);
  await click(processSummary);
  assert.equal(await evaluate(`${instructions}.checkVisibility()`), false);
  assert.equal(await evaluate("document.querySelectorAll('.agent-stream-panel [data-user-instruction]').length"), 2);
  assert.ok(await evaluate("document.querySelector('[data-turn-section=process]').textContent.includes('Historical trace')"));
  assert.ok(await evaluate("!!document.querySelector('.agent-trace-command')"));
  console.log('PASS Clean Fork loads saved Thinking for the opened row');

  const planPath = 'plans/build.plan.md';
  const acceptance = { id: 'accept-abc', text: '**Review** the output', checked: false };
  const permission = {
    sessionId: 'active', turnId: 'latest-plan', requestId: 'permission', status: 'submitted', action: 'confirm', answers: {},
    form: { title: 'Allow tool?', description: '**Write plan**', presentation: 'dialog', show_cancel: true, cancel_label: 'Deny',
      actions: [{ id: 'confirm', label: 'Allow once', primary: true, requires: [] }], fields: [] }
  };
  const plan = { ...record, id: 'latest-plan', mode: 'plan', executePlan: true, planPath,
    planOutcome: { status: 'completed', reason: 'fixture', rounds: 1 }, process: [
      { phase: 'todo', text: '', todos: [{ id: 'plan-1', status: 'completed', text: 'Implement' }] },
      { phase: 'input', text: '', uiInteraction: permission }
    ] };
  const planSession = { id: 'active', createdAt: 1, updatedAt: 3,
    turns: [{ ...plan, id: 'older-plan' }, plan], planProgress: { path: planPath, acceptance: [acceptance] } };
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:${JSON.stringify(planSession)}})`);
  await settle();
  const check = '[data-turn-id="latest-plan"] input[data-acceptance-id]';
  await evaluate(`window.acceptanceBefore = document.querySelector(${JSON.stringify(check)});`);
  await click('[data-turn-id="latest-plan"] label[for="acceptance-accept-abc"]');
  assert.deepEqual(await evaluate(`messages.filter(m=>m.type==='togglePlanAcceptance')`), [
    { type: 'togglePlanAcceptance', planPath, itemId: acceptance.id, checked: true }
  ]);
  await evaluate(`host({type:'planAcceptance',sessionId:'unrelated',planPath:${JSON.stringify(planPath)},items:[${JSON.stringify(acceptance)}]})`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(check)})===acceptanceBefore`), true);
  await evaluate(`host({type:'planAcceptance',sessionId:'active',planPath:${JSON.stringify(planPath)},items:[${JSON.stringify({ ...acceptance, checked: true })}]})`);
  assert.deepEqual(await evaluate(`(() => {
    const box=document.querySelector(${JSON.stringify(check)});
    return { changed:box!==acceptanceBefore, checked:box.checked, focused:document.activeElement===box,
      rows:document.querySelectorAll('input[data-acceptance-id]').length,
      progress:box.closest('.agent-acceptance').querySelector('.turn-section-meta').textContent };
  })()`), { changed: true, checked: true, focused: true, rows: 1, progress: '1/1 accepted' });
  const staticPlan = renderHistoryRecord(plan, 'active', [{ ...acceptance, checked: true }]);
  assert.deepEqual(await evaluate(`(() => {
    const historyDocument=document.implementation.createHTMLDocument();
    historyDocument.body.innerHTML=${JSON.stringify(staticPlan)};
    const box=historyDocument.querySelector('input[data-acceptance-id]');
    return { checked:box.checked, disabled:box.disabled, label:box.labels[0]?.textContent.trim() };
  })()`), { checked: true, disabled: true, label: 'Review the output' });
  assert.deepEqual(await evaluate(`(() => {
    const historyDocument=document.implementation.createHTMLDocument();
    historyDocument.body.innerHTML=${JSON.stringify(staticPlan)};
    const snapshot=(root)=>{
      const task=root.querySelector('.agent-todo-item');
      const badge=task.querySelector('span.agent-todo-status');
      return {status:task.dataset.status,badge:badge.dataset.ui,label:badge.textContent,
        tag:task.tagName, list:task.parentElement.tagName};
    };
    return [snapshot(document.querySelector('[data-turn-id="latest-plan"]')),snapshot(historyDocument)];
  })()`), Array.from({ length: 2 }, () => ({
    status: 'completed', badge: 'badge', label: 'Completed', tag: 'LI', list: 'UL'
  })));
  assert.deepEqual(await evaluate(`(() => {
    const historyDocument=document.implementation.createHTMLDocument();
    historyDocument.body.innerHTML=${JSON.stringify(staticPlan)};
    const snapshot=(root)=>{
      const card=root.querySelector('.agent-input-disclosure');
      return {tag:card.tagName,title:card.querySelector('summary strong').textContent,
        body:card.querySelector('.agent-input-disclosure-body strong').textContent,
        interactive:Boolean(card.closest('.agent-input-card').querySelector('dialog,form'))};
    };
    return [snapshot(document.querySelector('[data-turn-id="latest-plan"]')),snapshot(historyDocument)];
  })()`), Array.from({ length: 2 }, () => ({
    tag: 'DETAILS', title: 'Allow tool? — Submitted (Allow once)', body: 'Write plan', interactive: false
  })));
  console.log('PASS live acceptance delegation, host confirmation, focus and disabled History checkbox');

  const viewOne = execution({ kind: 'view', nodes: [
    { type: 'Stack', children: [
      { type: 'Section', title: 'Summary', children: [
        { type: 'Inline', children: [{ type: 'Text', text: 'src/view.ts' }, { type: 'Badge', text: 'Warning', tone: 'warning' }] },
        { type: 'Markdown', source: '**Display first** [link](https://example.com/path) `src/view.ts`\n\n```mermaid\ngraph TD; A-->B\n```' }
      ] },
      { type: 'Section', title: 'Details', children: [{ type: 'CodeBlock', code: 'src/view.ts' }] },
      { type: 'Section', title: 'Notes', children: [
        { type: 'Alert', text: 'Review the file', tone: 'info' },
        { type: 'Spinner', label: 'Checking' }
      ] }
    ] }
  ] });
  const viewTwo = execution({ kind: 'view', nodes: [{ type: 'Text', text: 'Display second' }] });
  const ordinary = execution({ kind: 'ask', text: 'Ordinary answer `src/view.ts`' });
  const viewResponse = { kind: 'workflow', executions: [viewOne, viewTwo, ordinary], steps: [
    { method: 'ui.render', state: 'success', response: viewOne },
    { method: 'stdout', state: 'success', stream: { channel: 'stdout', text: 'between displays' } },
    { method: 'ui.render', state: 'success', response: viewTwo },
    { method: 'ask', state: 'success', response: ordinary }
  ] };
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'display-view',source:'ui.render()',mode:'code',startedAt:Date.now()});`);
  for (let redraw = 0; redraw < 2; redraw++) {
    await evaluate(`host({type:'execution',sessionId:'active',turnId:'display-view',response:${JSON.stringify(viewResponse)}})`);
    await settle();
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-turn-id=display-view] .turn-output-body > .execution-result')].map(row=>({
      text:(row.querySelector('strong')??row.querySelector('.process-output,[data-script-view],p'))?.textContent.trim(),
      tree:row.querySelectorAll('[data-script-view]').length,
      copies:[...row.querySelectorAll('[data-script-view] button')].map(button=>button.disabled),
      links:row.querySelectorAll('[data-script-view] a,[data-script-view] img').length
    }))`), [
      { text: 'Display first', tree: 1, copies: [true], links: 0 },
      { text: 'between displays', tree: 0, copies: [], links: 0 },
      { text: 'Display second', tree: 1, copies: [], links: 0 },
      { text: 'Ordinary answer src/view.ts', tree: 0, copies: [], links: 0 }
    ]);
  }
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-turn-id=display-view] [data-ui=section] > h3')].map(node=>node.textContent)`),
    ['Summary', 'Details', 'Notes']);
  assert.equal(await evaluate(`document.querySelector('[data-turn-id=display-view] [data-script-view] .output-copyable > pre > code').textContent`), 'src/view.ts');
  const spinnerMotion = () => evaluate(`document.querySelector('[data-turn-id=display-view] [data-ui=spinner] .codicon')
    .getAnimations().map(animation => [animation.id, animation.effect.getTiming().duration])`);
  assert.deepEqual(await spinnerMotion(), [['dext-loading-spin', 900]], 'bundled spinner timing in milliseconds');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await settle();
  assert.deepEqual(await spinnerMotion(), []);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  assert.equal(await evaluate(`document.querySelector('[data-turn-id=display-view] [data-script-view] button:disabled').getClientRects().length`), 0);
  assert.equal(await evaluate(`document.querySelector('[data-turn-id=display-view] [data-turn-section=changes] > summary').getClientRects().length`), 0);
  await evaluate(`host({type:'executing',value:false,sessionId:'active',turnId:'display-view',
    changes:[{path:'src/view.ts',reason:'fixture change'}]});`);
  assert.deepEqual(await spinnerMotion(), [], 'recorded progress must stop moving once the turn settles');
  assert.deepEqual(await evaluate(`(() => {
    const turn = document.querySelector('[data-turn-id=display-view]');
    return {
      scriptLinks: turn.querySelectorAll('[data-script-view] a').length,
      answerLinks: [...turn.querySelectorAll('.turn-output-body .output-turn-change-link')].map(link=>link.textContent),
      changes: turn.querySelector('.output-turn-change-path a')?.textContent
    };
  })()`), { scriptLinks: 0, answerLinks: ['src/view.ts'], changes: 'src/view.ts' });
  console.log('PASS two read-only displays stay ordered and their code stays inert after Changes arrive');
  await checkChangedFileActions('[data-turn-id="display-view"]', 'active', 'display-view', {
    type: 'openTurnDiff', sessionId: 'active', turnId: 'display-view', path: 'src/view.ts'
  }, {
    type: 'addTurnChangeToInput', sessionId: 'active', turnId: 'display-view', path: 'src/view.ts'
  });
  console.log('PASS Conversation file links and Diff buttons send distinct requests');

  const report = execution({ kind: 'view', nodes: [{ type: 'Stack', motion: { enter: { effect: 'fade', durationMs: 360 } }, children: [
    { type: 'Disclosure', title: 'Details', motion: { expand: { effect: 'height', durationMs: 390 } }, children: [{type:'Text',text:'Ready'}] },
    { type: 'Tabs', label: 'Report', children: ['First','Second'].map(title => ({type:'Tab',title,children:[{type:'Text',text:title}]})) }
  ] }] });
  const finished = { kind:'workflow', executions:[report], steps:[{method:'ui.render',state:'success',response:report}] };
  const inspectReport = () => evaluate(`(async () => {
    const root = document.querySelector('[data-turn-id=report] [data-script-view]');
    const fold = root.querySelector('details');
    const has = id => root.getAnimations({subtree:true}).some(animation => animation.id === id && (id !== 'dext-disclosure' || animation.effect.getTiming().duration === 390));
    await new Promise((resolve,reject) => {
      const timeout = setTimeout(() => reject(new Error('Report details did not open')), 3000);
      fold.addEventListener('toggle', () => { clearTimeout(timeout); resolve(); }, {once:true});
      fold.querySelector('summary').click();
    });
    const second = root.querySelectorAll('[role=tab]')[1];
    second.click();
    return [fold.open, second.getAttribute('aria-selected'), has('dext-disclosure'), has('dext-tab')];
  })()`);
  assert.equal(await evaluate(`(async () => {
    host({type:'executing',value:true,sessionId:'active',turnId:'report',mode:'code',startedAt:Date.now()});
    host({type:'execution',sessionId:'active',turnId:'report',response:${JSON.stringify(finished)}});
    host({type:'executing',value:false,sessionId:'active',turnId:'report'});
    await new Promise(requestAnimationFrame);
    return !!document.querySelector('[data-turn-id=report] [data-entering]');
  })()`), true, 'a report that finishes in the same frame still enters once');
  assert.deepEqual(await inspectReport(), [true, 'true', true, true]);
  const restored = {id:'active',createdAt:1,updatedAt:13,turns:[{...record,id:'report',response:finished}]};
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:${JSON.stringify(restored)}})`);
  await settle();
  assert.deepEqual(await inspectReport(), [true, 'true', false, false], 'restored output stays interactive without replaying motion');

  const data = [
    { id: 'a', title: 'Alpha', detail: '**timeout** in handler', passed: false },
    { id: 'b', title: 'Beta', detail: 'Passed', passed: true },
    { id: 'c', title: 'Gamma', detail: 'Timeout on retry', passed: false }
  ];
  const browse = execution({kind:'view',nodes:[
    { type:'List', id:'items', searchable:true, searchFields:['title','detail'], pagination:{pageSize:1},
      filters:[{field:'passed',label:'Passed',options:[{label:'Yes',value:true},{label:'No',value:false}]}],
      rowKey:'id', dataSource:data, itemTemplate:{type:'Disclosure',title:{$field:'title'},
        children:[{type:'Markdown',source:{$field:'detail'}}]} },
    { type:'Table', label:'Report', rowKey:'id', dataSource:data, searchable:true, selectable:true,
      columns:[{key:'title',title:'Title',sortable:true}], pagination:{pageSize:1} }
  ]});
  const browseResponse = {kind:'workflow',executions:[browse],steps:[{method:'ui.render',state:'success',response:browse}]};
  const single = structuredClone(browseResponse.steps[0]);
  for (const node of single.response.result.nodes) node.pagination.pageSize = data.length;
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'single',mode:'code',startedAt:Date.now()});
    host({type:'display',sessionId:'active',turnId:'single',index:0,step:${JSON.stringify(single)}})`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-turn-id=single] dext-ui-data')]
    .map(el=>[el.querySelector('input[type=search]').checkVisibility(),el.querySelector('nav').checkVisibility()])`),
    [[true,false],[true,false]], 'explicit search remains available without a redundant single-page footer');
  await evaluate("host({type:'executing',value:false,sessionId:'active',turnId:'single'})");
  const loading = { ...browseResponse.steps[0], response: execution({kind:'view', nodes:[{type:'Text', id:'task', text:'Loading', motion:'shimmer'}]}) };
  const partial = structuredClone(browseResponse.steps[0]);
  partial.response.result.nodes[0].dataSource = data.slice(0,2);
  const reportRoot = '[data-turn-id="browse"] dext-ui-data';
  const visibleHints = () => evaluate(`[...document.querySelectorAll('${reportRoot} > [data-ui=empty]')]
    .map(hint => hint.checkVisibility() ? hint.innerText : null)`);
  const search = reportRoot + ' input[type=search]';
  const nextPage = reportRoot + ' [aria-label="Next page"]';
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'browse',mode:'code',startedAt:Date.now()});
    host({type:'display',sessionId:'active',turnId:'browse',index:0,step:${JSON.stringify(loading)}}) `);
  assert.equal(await evaluate(`document.querySelector('[data-turn-id="browse"] [data-script-view]').innerText.trim()`),'Loading');
  const changing = structuredClone(loading);
  changing.response.result.nodes[0].text = 'Reading items';
  assert.deepEqual(await evaluate(`{
    const label = document.querySelector('[data-turn-id=browse] [data-motion=shimmer]');
    const [running] = label.getAnimations();
    host({type:'display',sessionId:'active',turnId:'browse',index:0,componentId:'task',step:${JSON.stringify(changing)}});
    [running?.id, running === label.getAnimations()[0], label.textContent];
  }`), ['dext-progress-shimmer',true,'Reading items'], 'updating a label preserves the running animation');
  await evaluate(`host({type:'display',sessionId:'active',turnId:'browse',index:0,step:${JSON.stringify(partial)}})`);
  await click(search);
  await send('Input.insertText', {text:'timeout'});
  assert.equal(await evaluate(`document.querySelector('${reportRoot} nav span').textContent`),'1 of 2');
  assert.equal(await evaluate(`document.querySelector('${nextPage}').checkVisibility()`), false);
  assert.deepEqual(await visibleHints(), [null, null], 'the filtered List and populated Table both hide their empty hints');
  await evaluate(`window.browseInput=document.activeElement;
    host({type:'display',sessionId:'active',turnId:'browse',index:0,componentId:'items',step:${JSON.stringify(browseResponse.steps[0])}})`);
  assert.deepEqual(await evaluate(`[browseInput===document.activeElement,
    document.querySelectorAll('[data-turn-id="browse"] [data-script-view]').length,
    document.querySelector('${reportRoot} nav span').textContent]`), [true,1,'2 of 3 · 1 / 2']);
  await evaluate(`
    host({type:'execution',sessionId:'active',turnId:'browse',response:${JSON.stringify(browseResponse)}});
    host({type:'executing',value:false,sessionId:'active',turnId:'browse'})`);
  assert.deepEqual(await evaluate(`[browseInput===document.activeElement,browseInput.value,
    document.querySelectorAll('${reportRoot}').length,document.querySelector('${reportRoot} tbody').innerText]`),
    [true,'timeout',2,'Alpha']);
  await click(nextPage);
  await click(reportRoot + ' summary');
  assert.equal(await evaluate(`document.querySelector('${reportRoot} details[open] .markdown-body').innerText.trim()`),'Timeout on retry');
  await click(reportRoot + ' select');
  await key('ArrowDown',40); await key('Enter',13);
  assert.deepEqual(await visibleHints(), ['No matching results', null], 'only the List has no matching rows');
  await click(search); await key('Escape',27);
  assert.equal(await evaluate(`document.querySelector('${reportRoot} summary').innerText.trim()`),'Beta');
  assert.deepEqual(await visibleHints(), [null, null], 'clearing the query hides the empty hint again');
  console.log('PASS local search during execution, output identity, independent Table, paging, details and combined filter');

  const browseSession = {id:'active',createdAt:1,updatedAt:14,turns:[{...record,id:'browse',response:browseResponse}]};
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:${JSON.stringify(browseSession)}})`);
  await settle();
  await click(search);
  await send('Input.insertText',{text:'timeout'});
  await evaluate(`for (const session of [{id:'other',createdAt:1,updatedAt:1,turns:[]},${JSON.stringify(browseSession)}]) {
    host({type:'activeConversation',activeId:session.id,selection,planStatus:'new',hostInitiated:true});
    host({type:'outputSession',session,hostInitiated:true});
  }`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('${search}').value`),'timeout');
  await click(nextPage);
  assert.equal(await evaluate(`document.querySelector('${reportRoot} summary').innerText.trim()`),'Gamma');
  console.log('PASS switching away and back preserves the cached report query and working pagination');

  const patch = '--- a/index.ts\n+++ b/index.ts\n@@ -12 +13 @@\n-const count = 0;\n+const count = 1;';
  const viewDiff = execution({ kind: 'view', nodes: [{ type: 'Diff', label: 'index.ts', mode: 'side-by-side', patch }] });
  const diffResponse = { kind: 'workflow', executions: [viewDiff], steps: [{ method: 'ui.render', state: 'success', response: viewDiff }] };
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'view-diff',source:'ui.render()',mode:'code',startedAt:Date.now()});
    host({type:'execution',sessionId:'active',turnId:'view-diff',response:${JSON.stringify(diffResponse)}});
    host({type:'executing',value:false,sessionId:'active',turnId:'view-diff'});
    document.querySelector('[data-turn-id=view-diff] dext-ui-diff').scrollIntoView({block:'center'})`);
  await evaluate(`new Promise((resolve,reject)=>{
    const root=document.querySelector('[data-turn-id=view-diff] dext-ui-diff');
    const timeout=setTimeout(()=>{observer.disconnect();reject(new Error('Diff not rendered'))}, 5000);
    const check=()=>{if(root.querySelector('.side-by-side .char-insert')){
      observer.disconnect();clearTimeout(timeout);resolve(true);
    }};
    const observer=new MutationObserver(check);
    observer.observe(root,{childList:true,subtree:true});check();
  })`);
  await evaluate('richCopies.length=0');
  await click('[data-turn-id=view-diff] .turn-footer [title="Copy output"]');
  assert.equal(await evaluate("richCopies[0].getType('text/plain').then(blob=>blob.text())"), 'index.ts\n' + patch);
  console.log('PASS ui.Diff uses Monaco and Copy output keeps the full source patch');

  const partialView = { ...viewResponse, executions: [viewOne, viewTwo], steps: [viewResponse.steps[0], viewResponse.steps[2]] };
  const interruptedTurns = [
    { ...record, id: 'failed-view', output: '', response: partialView, error: 'Script failed.' },
    { ...record, id: 'cancelled-view', output: '', response: partialView, error: 'Execution was cancelled.' }
  ];
  const interruptedOutput = id => `[...document.querySelectorAll('[data-turn-id="${id}"] .turn-output-body > :is(.execution-result,.error-output)')]
    .map(row=>(row.querySelector('[data-script-view] strong') ?? row).textContent.trim())`;
  const expectedOutput = turn => ['Display first', 'Display second', turn.error];
  const checkInterruptedCopy = async turn => {
    await evaluate('richCopies.length=0');
    await click(`[data-turn-id="${turn.id}"] .turn-footer [title="Copy output"]`);
    const copied = await evaluate("richCopies[0].getType('text/plain').then(blob=>blob.text())");
    assert.ok(copied.includes('Display first') && copied.endsWith('Display second\n\n' + turn.error), turn.id);
  };
  for (const turn of interruptedTurns) {
    const id = JSON.stringify(turn.id);
    await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:${id},source:'ui.render()',mode:'code',startedAt:Date.now()});`);
    if (turn.id === 'cancelled-view') {
      await click('#run');
      assert.deepEqual(await evaluate(`messages.findLast(message=>message.type==='stopExecution')`), { type: 'stopExecution', turnId: turn.id });
    }
    await evaluate(`host({type:'executionFailed',sessionId:'active',turnId:${id},message:${JSON.stringify(turn.error)},response:${JSON.stringify(partialView)}});
      host({type:'executing',value:false,sessionId:'active',turnId:${id},timing:${JSON.stringify(timing)}});`);
    assert.deepEqual(await evaluate(interruptedOutput(turn.id)), expectedOutput(turn));
    await checkInterruptedCopy(turn);
    assert.ok(await evaluate(`document.querySelector('[data-turn-id="${turn.id}"] .turn-footer .turn-metrics > summary').offsetHeight>0`),
      'Restore footer after ' + turn.id);
  }
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:{id:'active',createdAt:1,updatedAt:2,turns:${JSON.stringify(interruptedTurns)}}});`);
  await evaluate(`document.querySelectorAll('details[data-turn-id]').forEach(turn=>turn.open=true)`);
  await settle();
  for (const turn of interruptedTurns) {
    assert.deepEqual(await evaluate(interruptedOutput(turn.id)), expectedOutput(turn));
    await checkInterruptedCopy(turn);
  }
  console.log('PASS failed and stopped turns keep their outputs in order during execution and when reopened');

  const liveMarkdown = '[data-turn-id="markdown"] [data-turn-section="output"]';
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'markdown',source:'Markdown starting with code',mode:'ask',startedAt:Date.now()});`);
  const footerCopy = '~ .turn-footer .output-copy';
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${liveMarkdown} ${footerCopy}')).display`), 'none');
  await evaluate(`host({type:'execution',sessionId:'active',turnId:'markdown',response:${JSON.stringify(markdownResponse)}});
    host({type:'executing',value:false,sessionId:'active',turnId:'markdown'});`);
  // Start with one color for both tokens, then give strings their own color.
  // Changing the stylesheet alone cannot split two spans sharing one token class.
  for (const [foreground, expected] of [['#52aadd', 'rgb(82, 170, 221)'], ['#ce9178', 'rgb(206, 145, 120)']]) {
    await evaluate(`host({type:'state',state:{...sidebarFixture,theme:{keyword:{foreground:'#52aadd'},string:{foreground:'${foreground}'}}}})`);
    assert.equal(await evaluate(`new Promise(resolve => {
      const deadline = Date.now() + 5000;
      const check = () => {
        const tokens = [...document.querySelectorAll('${liveMarkdown} code.language-ts span[class^="mtk"]')];
        const keyword = tokens.find(span => span.textContent === 'const');
        const string = tokens.find(span => span.textContent.includes('xxxx'));
        if (keyword && string && getComputedStyle(keyword).color === 'rgb(82, 170, 221)' && getComputedStyle(string).color === '${expected}') resolve(true);
        else if (Date.now() >= deadline) resolve({ keyword: keyword && getComputedStyle(keyword).color, string: string && getComputedStyle(string).color });
        else requestAnimationFrame(check);
      };
      check();
    })`), true, 'the existing Output fence uses the current editor string color');
  }
  await checkMarkdownCopy(liveMarkdown, footerCopy, 'clipboardWrite');
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:{id:'active',createdAt:1,updatedAt:2,turns:[${JSON.stringify(markdownRecord)}]}});`);
  await checkMarkdownCopy(liveMarkdown, footerCopy, 'clipboardWrite');

  await evaluate(`host({type:'setInput',source:''})`);
  const answer = liveMarkdown + ' strong';
  await click(answer);
  const selectionContext = await evaluate(`(()=>{
    const target=document.querySelector('${answer}');
    const selection=document.getSelection();
    selection.setBaseAndExtent(target.firstChild,5,target.firstChild,11);
    target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));
    return JSON.parse(target.closest('.turn-output-body').dataset.vscodeContext);
  })()`);
  assert.equal(selectionContext.dextOutputSelection, 'output');
  await key('c', 67, 2);
  await evaluate(`{const plain=document.createElement('textarea'); plain.id='plain-paste'; document.body.append(plain); plain.focus()}`);
  await key('v', 86, 2);
  assert.equal(await evaluate(`document.querySelector('#plain-paste').value`), 'output');
  await evaluate(`document.querySelector('#plain-paste').remove()`);
  await click('#code-editor');
  await key('v', 86, 2);
  const chip = "#code-editor .dext-ref-chip";
  assert.match(await evaluate(`document.querySelector('${chip}')?.textContent`), /Output\s+·\s+output/);
  await key('z', 90, 2);
  assert.equal(await evaluate(`document.querySelectorAll('${chip}').length`), 0);
  await evaluate(`host({type:'insertOutputSelection',text:${JSON.stringify(selectionContext.dextOutputSelection)}})`);
  await settle();
  assert.match(await evaluate(`document.querySelector('${chip}')?.textContent`), /Output\s+·\s+output/);
  assert.equal(await evaluate(`(()=>{
    const target=document.querySelector('${answer}');
    document.getSelection().removeAllRanges();
    target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));
    return target.closest('.turn-output-body').hasAttribute('data-vscode-context');
  })()`), false);
  await evaluate(`host({type:'setInput',source:''})`);
  console.log('PASS selected Output text becomes one undoable chip via Ctrl+C / Ctrl+V or Add to Dext');

  const longSession = { id: 'active', createdAt: 1, updatedAt: 400, turns: Array.from({length:400}, (_,i)=>({
    id:'t'+i, createdAt:i+1, input:'Question '+i, output:'answer '+i, process:[{phase:'message',text:'reasoning '+i}]
  })) };
  await evaluate(`host({type:'outputSession',hostInitiated:true,session:${JSON.stringify(longSession)}})`);
  await settle();
  const rowCounts = () => evaluate(`['.output-turn','.output-turn-body'].map(selector=>document.querySelectorAll(selector).length)`);
  assert.deepEqual(await rowCounts(), [48,1]);
  await evaluate(`document.getElementById('result-body').scrollTop=0`);
  await settle();
  assert.deepEqual(await rowCounts(), [96,1]);
  await evaluate(`document.querySelector('.stream-jump-top').click()`);
  assert.deepEqual(await rowCounts(), [400,1]);
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'live-lazy',source:'Running',mode:'agent',startedAt:Date.now()});
    document.querySelector('[data-turn-id=t0]').open=true`);
  await settle();
  assert.deepEqual(await evaluate(`[document.querySelectorAll('.output-turn-body').length,document.querySelector('[data-turn-id=t0] .turn-output-body').textContent.includes('answer 0')]`), [3,true]);
  const disabledActions = `['t0','t399','live-lazy'].map(id=>[...document.querySelectorAll('[data-turn-id='+id+'] .turn-footer [data-disable-while-running]')].map(b=>b.disabled))`;
  const enabled = Array(5).fill(false);
  assert.deepEqual(await evaluate(disabledActions), [enabled,enabled,Array(5).fill(true)]);
  await evaluate("host({type:'executing',value:false,sessionId:'active',turnId:'live-lazy'})");
  assert.deepEqual(await evaluate(disabledActions), [enabled,enabled,enabled]);

  // History's HTML adapter and the shipped delegated copy handler.
  const historyProvider = await readFile('src/features/conversations/host/historyEditorProvider.ts', 'utf8');
  const historyScriptStart = historyProvider.indexOf('<script nonce="${nonce}">') + '<script nonce="${nonce}">'.length;
  const historyScript = historyProvider.slice(historyScriptStart, historyProvider.indexOf('</script>', historyScriptStart));
  await evaluate(`document.body.innerHTML='<section class="history-view"><div class="history-content" id="history-fixture"></div></section>';`);
  await evaluate(await readFile('dist/webview/history.js', 'utf8'));
  assert.deepEqual(await evaluate(`(() => {
    const hits = Array.from({length:6}, (_,i)=>({number:i+1, turnId:'t'+i, snippet:'<img> Match '+i}));
    let selected;
    const list = window.dextHistoryMatches(hits, 'match', id=>selected=id);
    const count = () => list.querySelectorAll('.history-hit').length;
    const first = count();
    list.lastElementChild.click();
    list.lastElementChild.click();
    return [first,count(),list.querySelector('mark').textContent,!!list.querySelector('img'),selected];
  })()`), [5,6,'Match',false,'t5'], 'History search paginates and highlights literal snippets');
  await evaluate(`(()=>{${historyScript}})()`);
  const session = renderHistorySession({ id: 's1', createdAt: 1, updatedAt: 2, turns: [record] });
  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(session)}`);
  const sessionRow = '.history-session > summary';
  const turnRow = '.history-record > summary';
  for (const [row, actions] of [[sessionRow, '.history-session-actions'], [turnRow, '.history-turn-actions']]) {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const point = await evaluate(`{
      const rect=document.querySelector('${row}').getBoundingClientRect();
      ({x:rect.left+8, y:rect.top+rect.height/2})
    }`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    assert.deepEqual(await evaluate(`{
      const style=getComputedStyle(document.querySelector('${row} > ${actions}'));
      [style.opacity,style.transitionDuration,style.backgroundColor.startsWith('rgb(')]
    }`), ['1','0s',true], 'Opaque History actions on first hover '+row+' at '+JSON.stringify(point));
    await click(row + ' > .disclosure-chevron');
  }
  assert.equal(await evaluate(`!!document.querySelector('.history-record-body > .history-turn-actions')`), true);
  await click(turnRow + ' > .disclosure-chevron');
  assert.equal(await evaluate(`!!document.querySelector('${turnRow} > .history-turn-actions')`), true);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await evaluate(`document.querySelector('${turnRow}').focus()`);
  await key('Tab', 9);
  assert.equal(await evaluate(`document.activeElement.dataset.historyCommand`), 'dext.history.copyTurnInput');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.history-turn-actions')).opacity`), '1');
  await click('.history-turn-actions [data-history-command="dext.history.forkFromTurn"]');
  await click('.fork-menu:popover-open > button:first-child');
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='historyCommand')`),
    {type:'historyCommand',command:'dext.history.forkFromTurn',sessionId:'s1',turnId:record.id});
  await send('Input.dispatchMouseEvent', {type:'mouseMoved', ...await evaluate(`{
    const rect = document.querySelector('${sessionRow}').getBoundingClientRect();
    ({x:rect.left+8, y:rect.top+rect.height/2})
  }`)});
  await settle();
  await click('.history-session-actions [data-history-command="dext.history.forkConversation"]');
  await click('.fork-menu:popover-open > button:nth-child(2)');
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='compactFork')`),
    {type:'compactFork',forkMode:'clean',sessionId:'s1'});
  console.log('PASS History fork menu, hover, keyboard focus and turn expansion and collapse');
  for (const saved of [{ ...record, timing: finalTiming }, record, { ...record, output: raw }]) {
    const html = renderHistoryRecord(JSON.parse(JSON.stringify(saved)));
    await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(html)};
      document.querySelectorAll('details').forEach(el=>el.open=true);`);
    const header = await checkUsage('History usage including records without duration');
    assert.equal(await evaluate(`document.querySelector('.turn-end-time')?.textContent ?? ''`), saved.timing ? '09/16 00:00:08' : '');
    if (saved.timing) {
      assert.equal(header, 'Worked');
      await checkCompactions('History');
    }
    else if (saved === record) assert.equal(header, 'Worked 4ms');
    assert.ok(await evaluate(`document.querySelector('[data-turn-section="process"] > summary [data-copy]') !== null`), 'history process copy');
    assert.ok(await evaluate(`document.querySelector('[data-turn-section="output"] > [data-copy]') !== null`), 'history answer copy');
    assert.equal(await evaluate(`document.querySelector('pre.json-output-text > code').textContent`), displayed);
    await click('.json-output [data-copy]');
    assert.equal(await evaluate(`messages.findLast(m=>m.type==='copy').text`), raw, 'history HTML parsing preserves CRLF copy payload');
    await checkCommand();
    assert.deepEqual(await commandAppearance(), sidebarAppearance, 'History and Conversation use the same command styles');
    await click(textView);
    assert.equal(await evaluate(`document.querySelector('.agent-stream-panel > .agent-trace-command').offsetHeight`), 0);
    assert.ok((await evaluate(`getComputedStyle(document.querySelector('.history-record .agent-trace-message .agent-stream-text'),'::before').content`)).includes('\uea6b'),
      'history prose retains its comment icon when commands are hidden');
    await evaluate(`document.querySelector('[data-turn-section="process"] > summary [data-copy]').click()`);
    assert.equal(await evaluate(`messages.findLast(m=>m.type==='copy').text`), 'Historical trace');
    await click(allView);
    await checkWidths('.history-content,.json-output,.agent-stream-panel > .agent-trace-command');
  }
  console.log('PASS Conversation re-open and History replay including legacy raw JSON, exact CRLF copy and narrow layout');

  const steered = { ...record, process: [commandEvent, instruction] };
  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(renderHistoryRecord(steered))};
    document.querySelector('.history-record').open=true;
    document.querySelector('[data-turn-section="process"]').open=true;`);
  await click(textView);
  await checkInstruction({});
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.agent-stream-panel'),'::before').content`), 'none');
  await click('[data-turn-section="process"] > summary [data-copy]');
  assert.equal(await evaluate("messages.findLast(m=>m.type==='copy').text"), 'User instruction\n' + instruction.text);
  await click(allView);
  console.log('PASS Text shows and copies user instructions even with no agent prose');

  const failedSteer = { ...steered, output: '', error: 'Run interrupted', process: [instruction, secondInstruction] };
  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(renderHistoryRecord(failedSteer))};
    document.querySelector('.history-record').open=true;`);
  assert.equal(await evaluate(`${instructions}.innerText.trim()`), 'User instructions · 2');
  assert.match(await evaluate("document.querySelector('.turn-output').innerText"), /Run interrupted/);
  await evaluate('richCopies.length=0');
  await click('.turn-output > [data-copy]');
  assert.equal(await evaluate("richCopies[0].getType('text/plain').then(blob=>blob.text())"), 'Run interrupted');
  await click('.turn-instructions > summary');
  assert.deepEqual(await evaluate(`[...${instructions}.querySelectorAll('.turn-instruction-text')].map(el=>el.textContent)`),
    [instruction.text.replace('@.dext-global/attachments/', ''), secondInstruction.text]);
  await click(processSummary);
  assert.equal(await evaluate(`${instructions}.checkVisibility()`), false);
  console.log('PASS interrupted History keeps instructions together and its error visible');

  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(renderHistoryRecord(markdownRecord))};
    document.querySelector('.history-record').open=true;`);
  await checkMarkdownCopy('[data-turn-section="output"]', '> .copy-button', 'copy');
  console.log('PASS separate Output and code copy rows and payloads in Conversation, reopened Conversation and History');

  const savedView = { ...record, id: 'saved-view', output: JSON.stringify(viewResponse), changedFiles: ['src/view.ts'] };
  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(renderHistoryRecord(savedView, 's1'))};
    document.querySelector('.history-record').open=true;
    window.dextRenderDiagrams(document.getElementById('history-fixture'));`);
  assert.deepEqual(await evaluate(`({
    trees:document.querySelectorAll('[data-script-view]').length,
    inert:document.querySelectorAll('[data-script-view] a,[data-script-view] img,[data-script-view] .markdown-diagram').length,
    disabled:document.querySelector('[data-script-view] button').disabled,
    path:document.querySelector('[data-script-view] code').textContent
  })`), { trees: 2, inert: 0, disabled: true, path: 'src/view.ts' });
  await checkChangedFileActions('[data-turn-id="saved-view"]', 's1', 'saved-view', {
    type: 'historyCommand', command: 'dext.history.openTurnDiff', sessionId: 's1', turnId: 'saved-view', path: 'src/view.ts'
  }, {
    type: 'historyCommand', command: 'dext.history.addTurnChangeToDext', sessionId: 's1', turnId: 'saved-view', path: 'src/view.ts'
  });
  console.log('PASS History file links and Diff buttons send distinct requests');

  const savedReport = { ...record, id:'browse', response:JSON.parse(JSON.stringify(browseResponse)) };
  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(renderHistoryRecord(savedReport, 's1'))};
    document.querySelector('.history-record').open=true;messages.length=0`);
  await click(search);
  await send('Input.insertText',{text:'timeout'});
  await click(nextPage);
  await click(reportRoot + ' th button');
  await click(reportRoot + ' th button');
  assert.deepEqual(await visibleHints(), [null, null], 'replayed reports with matches hide their empty hints');
  assert.deepEqual(await evaluate(`[document.querySelector('${reportRoot} summary').innerText.trim(),
    document.querySelector('${reportRoot} tbody').innerText,!!document.querySelector('${reportRoot} input[type=checkbox]'),
    messages.filter(m=>/interaction|execution|agent|command|searchHistory/i.test(m.type))]`),['Gamma','Gamma',false,[]]);
  console.log('PASS History local data views after JSON reload with no action messages');

  const history = { ...longSession, id:'lazy', turns:[record,...longSession.turns.slice(2)] };
  const outline = renderHistorySessionBody(history, true);
  await evaluate(`document.getElementById('history-fixture').innerHTML=${JSON.stringify(renderHistorySession(history, {lazy:true}))};
    document.getElementById('history-fixture').insertAdjacentHTML('beforebegin','<input data-history-search value="Ordinary Markdown">');
    window.sessionRow=document.querySelector('.history-session');
    window.matches={type:'historySearchResults',query:'Ordinary Markdown',matches:{lazy:
      Array.from({length:6},(_,i)=>({turnId:'t'+(i+1),number:i+1,snippet:'Ordinary Markdown'}))}};
    host(matches);
    document.querySelector('.history-hits').lastElementChild.click();
    window.firstHit=document.querySelector('.history-hit');
    host(structuredClone(matches))`);
  assert.deepEqual(await evaluate(`[document.querySelector('.history-hit')===firstHit,document.querySelectorAll('.history-hit').length]`),
    [true,6], 'Identical search replies preserve expanded matches and their original nodes');
  await evaluate(`const updated=structuredClone(matches);updated.matches.lazy[0].snippet='Updated Ordinary Markdown';host(updated)`);
  assert.equal(await evaluate(`document.querySelector('.history-hit').textContent.includes('Updated')`),true);
  await evaluate(`document.querySelector('.history-hit').click()`);
  await settle();
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='loadHistorySession')`), {type:'loadHistorySession',sessionId:'lazy'});
  await evaluate(`host({type:'historySessionBody',sessionId:'lazy',html:${JSON.stringify(outline)}})`);
  assert.equal(await evaluate(`sessionRow.querySelectorAll('[data-turn-section=output]').length`), 0);
  await evaluate(`window.recordRow=sessionRow.querySelector('.history-record')`);
  await settle();
  assert.deepEqual(await evaluate(`messages.findLast(m=>m.type==='loadHistoryTurn')`), {type:'loadHistoryTurn',sessionId:'lazy',turnId:'t1'});
  await evaluate(`host({type:'historyTurnBody',sessionId:'lazy',turnId:'t1',html:${JSON.stringify(renderHistoryTurnBody(history, record))}})`);
  assert.equal(await evaluate(`new Promise(resolve=>{const deadline=Date.now()+15000;const check=()=>{if(recordRow.querySelector('[data-diagram-state=ready] svg'))resolve(true);else if(Date.now()>deadline)resolve(false);else setTimeout(check,50);};check();})`), true, 'History renders the requested turn and its Mermaid diagram');
  assert.equal(await evaluate(`sessionRow.querySelectorAll('[data-turn-section=output]').length`), 1);
  assert.equal(await evaluate(`document.activeElement===recordRow.querySelector('summary') && CSS.highlights.get('history-hit').size>0`), true, 'search reveals and highlights a reply after both lazy loads');
  await evaluate("window.traceRow=recordRow.querySelector('[data-turn-section=process]')");
  assert.equal(await evaluate("traceRow.innerHTML.includes('Historical trace')"), false);
  await evaluate("traceRow.querySelector('[data-copy-process]').click()");
  assert.deepEqual(await evaluate("messages.findLast(m=>m.type==='copyHistoryProcess')"), {type:'copyHistoryProcess',sessionId:'lazy',turnId:'t1'});
  assert.equal(await evaluate("traceRow.open || messages.some(m=>m.type==='loadHistoryProcess')"), false);
  await evaluate("host({type:'historyProcessCopied',sessionId:'lazy',turnId:'t1'});traceRow.open=true");
  await settle();
  assert.deepEqual(await evaluate("messages.findLast(m=>m.type==='loadHistoryProcess')"), {type:'loadHistoryProcess',sessionId:'lazy',turnId:'t1'});
  await evaluate("host({type:'historyProcessBody',sessionId:'lazy',turnId:'t1'})");
  assert.equal(await evaluate("traceRow.innerText.includes('Unable to load')"), true);
  await evaluate("traceRow.open=false");
  await settle();
  await evaluate("traceRow.open=true");
  await settle();
  assert.equal(await evaluate("messages.filter(m=>m.type==='loadHistoryProcess').length"), 2);
  await evaluate(`host({type:'processFilter',textOnly:true});
    host({type:'historyProcessBody',sessionId:'lazy',turnId:'t1',html:${JSON.stringify(renderHistoryProcessBody(record, history.id))}})`);
  assert.deepEqual(await evaluate(`[traceRow.querySelector('${textView}').ariaPressed,traceRow.querySelector('.agent-stream-panel > .agent-trace-command').offsetHeight]`), ['true',0]);
  await click(allView);
  assert.ok(await evaluate(`traceRow.querySelector('.agent-stream-panel > .agent-trace-command').offsetHeight`));
  assert.equal(await evaluate("traceRow.textContent.includes('Historical trace')"), true);
  assert.equal(await evaluate("traceRow.querySelector('.agent-stream-panel > .agent-trace-command .agent-trace-command-body').textContent"), commandEvent.text);
  await evaluate("traceRow.open=false");
  await settle();
  await evaluate("traceRow.open=true");
  await settle();
  assert.equal(await evaluate("messages.filter(m=>m.type==='loadHistoryProcess').length"), 2);
  const updatedIndex = renderHistorySession(history, { lazy: true, favorite: true });
  await evaluate(`window.searchControl=document.querySelector('[data-history-search]');searchControl.focus();
    host({type:'historyIndex', html:${JSON.stringify(updatedIndex)}, colors:''})`);
  await settle();
  assert.deepEqual(await evaluate(`[document.activeElement===searchControl,searchControl.value,
    document.querySelector('.history-session.favorite').open,recordRow.isConnected,recordRow.open,traceRow.isConnected,traceRow.open]`),
    [true,'Ordinary Markdown',true,true,true,true,true], 'refresh retains search, open turns and loaded content');
  const changedIndex = renderHistorySession({ ...history, updatedAt: history.updatedAt + 1 }, { lazy: true });
  await evaluate(`host({type:'historyIndex', html:${JSON.stringify(changedIndex)}, colors:''})`);
  await settle();
  assert.equal(await evaluate(`recordRow.isConnected`), false);
  assert.equal(await evaluate(`messages.filter(m=>m.type==='loadHistorySession').length`), 2, 'refresh reloads changed open sessions');
  console.log('PASS long conversations retain navigable summaries and mount only requested turn bodies');
});
