import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

import { AgentEventStream, messages, wireCharacters, log, prose, tool } from './uiStreamFixture.mjs';

await runWebviewChecks(async ({ evaluate, settle, click, send }) => {
  const checkFirstLineIcon = async selector => {
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { node } = await send('DOM.describeNode', { nodeId });
    const icon = node.pseudoElements?.find(element => element.pseudoType === 'before');
    assert.ok(icon, 'rendered prose has a timeline icon');
    const { model } = await send('DOM.getBoxModel', { backendNodeId: icon.backendNodeId });
    const iconY = (model.border[1] + model.border[5]) / 2;
    const line = await evaluate(`(() => {
      const body = document.querySelector(${JSON.stringify(selector)});
      const range = document.createRange();
      range.selectNodeContents(body.querySelector('p,h2'));
      const {left, top, height} = range.getClientRects()[0];
      const section = body.closest('.turn-section-body');
      const dividerEnd = section.getBoundingClientRect().left + section.clientLeft;
      const arrow = section.parentElement.querySelector(':scope > summary > .disclosure-chevron').getBoundingClientRect();
      return {left, middle: top + height / 2, dividerEnd,
        dividerCenter: dividerEnd - section.clientLeft / 2, arrowCenter: arrow.left + arrow.width / 2};
    })()`);
    assert.ok(Math.abs(iconY - line.middle) <= 3, `icon at ${iconY} aligns with first line at ${line.middle}`);
    assert.ok(Math.abs(line.dividerCenter - line.arrowCenter) <= 1, 'divider follows the disclosure chevron');
    assert.ok(model.border[0] - line.dividerEnd >= 8, 'divider stays clear of the icon');
    assert.ok(line.left - model.border[2] >= 7.5, 'prose stays clear of the icon');
  };
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.messages=[]; window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));
    window.acquireVsCodeApi=()=>({postMessage:m=>{messages.push(m);if(m.type==='clipboardWrite')queueMicrotask(()=>host({type:'clipboardWriteResult',requestId:m.requestId,success:true}));},getState:()=>({}),setState:()=>{}});`);
  const styles = await Promise.all(['dist/markdown/github-markdown.css', 'dist/webview/main.css'].map(path => readFile(path, 'utf8')));
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(styles.join('\n'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  await evaluate(`window.selection={profileId:'pi',mode:'agent',permission:'full-access',model:'test',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'pi',provider:'pi',label:'Pi',command:'pi',models:['test']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'active',title:'Stream',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});
    host({type:'executing',value:true,sessionId:'active',turnId:'turn',source:'stream stress',mode:'agent',startedAt:Date.now()});
    for(const message of ${JSON.stringify(messages)})host(message);`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('[data-turn-id="turn"] [data-turn-section="process"] > summary').textContent`),
    'Thinking · Ran 1 command', 'Repeated tool output and usage updates count the command once');
  const verify = async () => {
    const row = '[data-turn-id="turn"]';
    await evaluate(`messages.length=0;document.querySelector('${row} [data-turn-section="process"]').open=true`);
    await settle();
    assert.equal(await evaluate(`document.querySelectorAll('${row} .agent-trace-message').length`), 1);
    assert.equal(await evaluate(`document.querySelectorAll('${row} .agent-trace-command').length`), 1);
    await click(`${row} .process-toolbar > .output-copy`);
    assert.equal(await evaluate(`messages.findLast(m=>m.type==='clipboardWrite').text`), `${prose}\n\nRun\n${tool}`);
    await evaluate(`document.querySelector('${row} .agent-trace-tool').open=true;
      document.querySelector('${row} .agent-trace-command').open=true`);
    await settle();
    assert.equal(await evaluate(`document.querySelector('${row} .agent-trace-command-body').textContent`), tool);
  };
  await verify();
  await evaluate(`host({type:'executing',value:false,sessionId:'active',turnId:'turn'});
    host({type:'executing',value:true,sessionId:'active',turnId:'second',source:'follow up',mode:'agent',startedAt:Date.now()});
    host({type:'agentEvent',sessionId:'active',event:{phase:'message',id:'m',text:'Another turn',done:true}});
    document.querySelector('[data-turn-id="turn"]').open=true;`);
  await verify();
  await evaluate(`host({type:'executing',value:false,sessionId:'active',turnId:'second'});
    host({type:'outputSession',hostInitiated:true,session:{id:'active',createdAt:1,updatedAt:2,turns:[{id:'turn',createdAt:1,input:'stream stress',mode:'agent',output:'',process:${JSON.stringify(log)}}]}});`);
  await settle();
  await verify();
  console.log(`PASS 4,500 interleaved events: ${log.length} retained rows, ${wireCharacters} wire text characters; live, previous and reopened Process copy exact`);
  for (const width of [360, 1024]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    const turnId = 'answer-' + width;
    await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'${turnId}',mode:'agent'});
      window.answerTurn=document.querySelector('[data-turn-id="${turnId}"]');
      window.answerOutput=answerTurn.querySelector('.turn-output-body');
      window.answerEvent=event=>host({type:'agentEvent',sessionId:'active',event:{phase:'message',id:'answer',...event}});
      answerEvent({id:'progress',text:'Checking files',done:true});
      answerEvent({answerDisplay:'stream',text:'## Result',replace:true});`);
    await settle();
    assert.deepEqual(await evaluate(`[answerTurn.querySelector('[data-turn-section=process]').open,
      answerOutput.querySelector('h2')?.textContent,answerOutput.offsetHeight>0]`), [false, 'Result', true]);
    await evaluate(`window.answerHeading=answerOutput.querySelector('h2');
      answerEvent({answerDisplay:'stream',text:'\\n\\nPartial'});
      answerTurn.querySelector('[data-turn-section=process]').open=true;`);
    await settle();
    assert.deepEqual(await evaluate(`[answerOutput.querySelector('p')?.textContent,
      answerHeading===answerOutput.querySelector('h2'),answerTurn.querySelector('.agent-stream-panel').textContent.trim()]`),
      ['Partial', true, 'Checking files']);
    await evaluate(`{const finalStep={method:{id:'agent'},durationMs:1,result:{kind:'agent',text:'## Result\\n\\nVerified'}};
      host({type:'agentEvents',sessionId:'active',events:[{id:'answer',phase:'message',answerDisplay:'stream',text:'Old snapshot',replace:true}]});
      host({type:'execution',sessionId:'active',turnId:'${turnId}',response:{kind:'workflow',executions:[finalStep]}});
      host({type:'executing',value:false,sessionId:'active',turnId:'${turnId}'});}`);
    await settle();
    assert.deepEqual(await evaluate(`[answerOutput.querySelectorAll('.execution-result').length,
      answerOutput.querySelector('p')?.textContent,answerHeading===answerOutput.querySelector('h2')]`), [1, 'Verified', true]);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'interrupted',mode:'ask'});
    window.interrupted=document.querySelector('[data-turn-id="interrupted"]');
    answerEvent({text:'Unclassified'});
    answerEvent({text:'Late answer',answerDisplay:'onCompletion',replace:true,done:true});`);
  assert.deepEqual(await evaluate(`[interrupted.querySelector('.turn-output-body').textContent,
    interrupted.querySelectorAll('.agent-trace-message').length]`), ['', 0]);
  await evaluate(`answerEvent({id:'next',text:'Draft',answerDisplay:'stream'});
    answerEvent({id:'next',text:'Draft',replace:true,done:true});
    host({type:'executionFailed',sessionId:'active',turnId:'interrupted',message:'Stopped by user'});
    host({type:'executing',value:false,sessionId:'active',turnId:'interrupted'});
    interrupted.querySelector('[data-turn-section=process]').open=true;`);
  await settle();
  assert.equal(await evaluate("interrupted.querySelector('.turn-output-body').textContent"), 'Stopped by user');
  assert.equal(await evaluate("interrupted.querySelector('.agent-stream-panel').textContent.trim()"), 'Draft');
  console.log('PASS streamed Markdown, folded and expanded Thinking, canonical result, late classification and interruption');
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'terminal',source:'terminal stream',mode:'agent',startedAt:Date.now()});
    window.terminalEvent=(text,replace=false)=>host({type:'agentEvent',sessionId:'active',event:{phase:'tool',id:'terminal',solo:true,title:'Shell',text,replace}});
    terminalEvent('passed\\n10%\\r');
    window.terminalTurn=document.querySelector('[data-turn-id="terminal"]');
    window.traceText=(text,replace=false)=>host({type:'agentEvent',sessionId:'active',event:{phase:'reasoning',id:'progress',text,replace}});
    traceText('  ');
    window.terminalCode=terminalTurn.querySelector('.agent-trace-command-body code');
    terminalTurn.querySelector('[data-turn-section=process]').open=true`);
  await settle();
  assert.equal(await evaluate('terminalCode.textContent'), '', 'folded command defers its body inside an open Process');
  await click('[data-turn-id="terminal"] [data-process-view="text"]');
  assert.deepEqual(await evaluate(`[
    terminalTurn.querySelector('.agent-trace-command').offsetHeight,
    terminalTurn.querySelector('.process-toolbar > .output-copy').offsetHeight,
    getComputedStyle(terminalTurn.querySelector('.agent-stream-panel'), '::before').content,
    document.querySelector('[data-turn-id="turn"] [data-process-view="text"]').ariaPressed
  ]`), [0, 0, '"No text to show"', 'true'], 'a tools-only turn offers a way back to All and no empty copy');
  assert.equal(await evaluate(`terminalTurn.querySelector('[data-process-view="text"]').textContent`), 'Text');
  assert.equal(await evaluate(`terminalTurn.querySelector('.agent-trace-message').offsetHeight`), 0);
  const traceBody = '[data-turn-id="terminal"] [data-phase="reasoning"] > .agent-stream-text';
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${traceBody}'),'::before').content`), 'none');
  await evaluate("traceText('[ref]: https://example.com', true)");
  await settle();
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${traceBody}'),'::before').content`), 'none',
    'Markdown without visible content has no timeline icon');
  await evaluate(`traceText(${JSON.stringify('正在核对记录。\n\n- 第一项\n- 第二项')}, true)`);
  await settle();
  assert.equal(await evaluate(`terminalTurn.querySelector('.agent-trace-message p').textContent`), '正在核对记录。');
  assert.equal(await evaluate(`getComputedStyle(terminalTurn.querySelector('.markdown-body li'),'::marker').color`), 'rgb(55, 148, 255)');
  assert.ok(await evaluate(`terminalTurn.querySelector('.agent-trace-message').offsetHeight`) > 0);
  await checkFirstLineIcon(traceBody);
  await click('[data-turn-id="terminal"] [data-process-view="all"]');
  await evaluate(`traceText('## ' + 'Progress '.repeat(30), true)`);
  await settle();
  await checkFirstLineIcon(traceBody);
  await evaluate("traceText('',true)");
  assert.equal(await evaluate(`terminalTurn.querySelector('.agent-trace-message').offsetHeight`), 0);
  await evaluate("terminalTurn.querySelector('.agent-trace-command').open=true");
  await settle();
  assert.equal(await evaluate('terminalCode.textContent'), 'passed\n');
  await evaluate("window.firstLine=terminalCode.firstChild;terminalEvent('20%\\r')");
  await settle();
  await evaluate("terminalEvent('\\nerror')");
  await settle();
  assert.deepEqual(await evaluate(`[terminalCode.firstChild===firstLine,terminalCode.textContent,terminalCode.lastChild.className]`),
    [true, 'passed\n20%\nerror', 'ansi-red'], 'completed line is reused and CR followed by LF across chunks preserves progress');
  await evaluate("terminalEvent('\\x1b[3')");
  await settle();
  await evaluate("terminalEvent('1mred\\ncontinued\\x1b[0m')");
  await settle();
  assert.deepEqual(await evaluate(`[...terminalCode.querySelectorAll('span')].map(span=>[span.className,span.textContent])`),
    [['ansi-red', 'red\ncontinued']], 'split ANSI sequence applies across lines and supersedes fallback coloring');
  await evaluate("terminalEvent('ok\\nfixed',true)");
  await settle();
  assert.deepEqual(await evaluate('[terminalCode.textContent,terminalCode.firstChild.className]'), ['ok\nfixed','ansi-green']);
  console.log('PASS incremental terminal lines, CRLF, split ANSI colors and full replacement');
  const linked = await evaluate(`(async () => {
    const emit=text=>host({type:'agentEvent',sessionId:'active',event:{phase:'message',id:'long',text}});
    emit('[guide][ref]\\n\\n' + 'ordinary prose '.repeat(400));
    const message=terminalTurn.querySelector('[data-phase="message"] .agent-stream-text');
    const until=predicate=>new Promise(resolve=>{
      const deadline=performance.now()+3000;
      const poll=()=>predicate()?resolve(true):performance.now()>=deadline?resolve(false):requestAnimationFrame(poll);
      poll();
    });
    if (!await until(()=>message.textContent.includes('ordinary prose'))) return false;
    emit('\\n\\n[ref]: https://example.com/guide');
    return until(()=>message.querySelector('a')?.textContent==='guide');
  })()`);
  assert.equal(linked, true, 'a trailing chunk resolves an earlier Markdown reference without a final event');
  await click('[data-turn-id="terminal"] [data-process-view="text"]');
  const streamed = await evaluate(`(async () => {
    const emit=(text,options={})=>host({type:'agentEvent',sessionId:'active',
      event:{phase:'message',id:'preview',text,...options}});
    const until=async predicate=>{
      const deadline=performance.now()+3000;
      while(!predicate()){
        if(performance.now()>=deadline)throw new Error('Timed out waiting for '+predicate);
        await new Promise(requestAnimationFrame);
      }
    };
    const source='./preview.png';
    const requests=()=>messages.filter(m=>m.type==='resolveMarkdownImage' && m.source===source).length;
    emit('## Result');
    const body=terminalTurn.querySelector('.agent-trace-message:last-child .agent-stream-text');
    await until(()=>body.querySelector('h2'));
    const heading=body.querySelector('h2');
    emit('\\n\\n![Preview]('+source+')');
    await until(()=>body.querySelector('dext-local-image'));
    body.scrollIntoView({block:'center'});
    await until(()=>requests()>0);
    emit('\\n\\n| Key | Value |\\n|---|---|\\n| a | 1 |');
    await until(()=>body.querySelector('table'));
    host({type:'markdownImage',source,uri:document.createElement('canvas').toDataURL()});
    await until(()=>body.querySelector('img')?.naturalWidth);
    const image=body.querySelector('img'), row=body.querySelector('tbody tr');
    const top=()=>body.querySelector('table').getBoundingClientRect().top-body.getBoundingClientRect().top;
    const start=top();
    const offsets=[];
    for(const [text,done] of [['\\n| b | 2 |',false],['\\n\\nMore',false],[' output',true]]){
      emit(text,{done});
      await until(()=>!body.hasAttribute('data-trace-pending'));
      offsets.push(top()-start);
    }
    const result={requests:requests(),offsets,image:image.isConnected,heading:heading.isConnected,row:row.isConnected,
      rows:body.querySelectorAll('tbody tr').length,tail:body.lastElementChild.lastElementChild.textContent};
    emit('## Result\\n\\n![Preview](./other.png)',{replace:true,done:true});
    await until(()=>body.querySelector('dext-local-image')?.dataset.source==='./other.png');
    return {...result,replaced:!image.isConnected && !body.querySelector('table')};
  })()`);
  assert.deepEqual(streamed,{requests:1,offsets:[0,0,0],image:true,heading:true,row:true,rows:2,tail:'More output',replaced:true},
    'Thinking keeps the decoded preview and existing text in place while the table and prose stream through completion');
  console.log('PASS streamed Markdown preserves pending and loaded images, table position and existing rows');
  await click('[data-turn-id="terminal"] [data-process-view="all"]');
  const wire = [], rollingLog = [];
  const rolling = new AgentEventStream({ activeSessionId: () => 'active', disposed: () => false,
    maxTextLength: () => 128, post: message => wire.push(message), schedule: () => 0, cancelSchedule: () => {} });
  for (const text of ['start\n'.repeat(21), '12345', '67890']) {
    rolling.append('active', rollingLog, { phase: 'tool', id: 'rolling', title: 'Rolling', solo: true, text });
    rolling.flush();
  }
  assert.equal(wire[2].event.text, '67890');
  await evaluate(`host({type:'agentEvents',sessionId:'active',events:[${JSON.stringify(wire[0].event)}]});host(${JSON.stringify(wire[1])});
    window.rollingCommand=Array.from(terminalTurn.querySelectorAll('.agent-trace-command')).at(-1);
    rollingCommand.open=true;window.rollingCode=rollingCommand.querySelector('code')`);
  await settle();
  await evaluate(`window.stableHead=rollingCode.firstChild;host(${JSON.stringify(wire[2])})`);
  await settle();
  assert.deepEqual(await evaluate('[rollingCode.textContent,rollingCode.firstChild===stableHead]'), [rollingLog[0].text, true]);
  await click('[data-turn-id="terminal"] .process-toolbar > .output-copy');
  assert.ok((await evaluate("messages.findLast(m=>m.type==='clipboardWrite').text")).endsWith(rollingLog[0].text));
  console.log('PASS rolling preview keeps the displayed head and copies the same text as history');
  await evaluate(`host({type:'executing',value:false,sessionId:'active',turnId:'terminal'});
    window.archive={id:'archive',createdAt:1,updatedAt:2,turns:[{id:'saved',createdAt:2,input:'saved',output:'',process:[]}]};
    window.showTabs=(ids,activeId)=>host({type:'conversations',sessions:ids.map(id=>({id,title:id,updatedAt:2,
      turnCount:id==='archive'?1:0,pinned:false,running:false})),activeId,hostInitiated:true,selection});
    showTabs(['archive','other'],'archive');host({type:'outputSession',session:archive,hostInitiated:true})`);
  await settle();
  assert.equal(await evaluate("Boolean(document.querySelector('[data-turn-id=saved]'))"), true);
  await evaluate(`showTabs(['other'],'other');
    host({type:'outputSession',session:{id:'other',createdAt:1,updatedAt:1,turns:[]},hostInitiated:true});
    showTabs(['other','archive'],'archive');
    host({type:'outputSessionRef',sessionId:'archive',signature:'2:1:saved:0',hostInitiated:true})`);
  assert.equal(await evaluate("messages.findLast(m=>m.type==='outputSessionRefMiss')?.sessionId"), 'archive');
  console.log('PASS reopening a closed tab requests its body after the rendered view is released');
});
