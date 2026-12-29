import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

// A question parks the turn, so it has to reach the reader. The card renders
// above the Process timeline, and a live turn can grow that timeline far past
// the viewport once the reader opens it and follows the newest output - which
// left a published question thousands of pixels off screen and the turn waiting
// for an answer nobody could see. This check drives the real Webview bundle: the
// question must be revealed, the follow must be released so the next batch cannot
// push it back out, and a question the agent answers in parallel must not move the
// reader at all.
await runWebviewChecks(async ({ evaluate, settle, click, key, send }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.sent=[];
    window.acquireVsCodeApi=()=>({postMessage:message=>sent.push(message),getState:()=>({}),setState:()=>{}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  const question = {
    id: "dext-question-1", blocking: true, status: "waiting", questions: [{
      id: "test", header: "test 目录", question: "本次 test/ 测试目录生成到什么程度？", options: [
        { label: "只生成 test/README.md 占位说明（推荐）", description: "目录与约定先立起来。" },
        { label: "按任务生成 TC 用例骨架 md", description: "现在就从验收标准派生 TC-<功能>-NN-*.md。" },
        { label: "本次不建 test 目录", description: "只做 task/ 拆分。" }
      ]
    }]
  };
  await evaluate(`window.selection={profileId:'deepseek-harness',mode:'agent',permission:'full-access',model:'m',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'deepseek-harness',provider:'deepseek-harness',label:'Harness',command:'dsh',models:['m']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'active',title:'Question',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});
    window.row=(n)=>'Row '+n+': the streamed answer keeps growing while the reader follows it. '+'x'.repeat(120);
    window.stream=(count)=>{const events=[];for(let n=1;n<=count;n++){
      events.push({phase:'reasoning',id:'r'+n,text:window.row(n)});
      events.push({phase:'tool',id:'c'+n,toolKind:'command',title:'pwsh',text:window.row(n)});
      events.push({phase:'message',id:'m'+n,text:'Let me ask. '+window.row(n),group:'work-log'});}
      host({type:'agentEvents',sessionId:'active',events});};
    window.ask=(userInput)=>host({type:'agentEvent',sessionId:'active',event:{phase:'input',text:'',userInput}});
    window.form=(uiInteraction)=>host({type:'agentEvent',sessionId:'active',event:{phase:'input',text:'',uiInteraction}});
    window.box=()=>{const b=document.getElementById('result-body');const cards=[...document.querySelectorAll('.agent-input-card')];const card=cards.at(-1);const view=b.getBoundingClientRect();
      const r=card?card.getBoundingClientRect():null;
      return {scrollTop:Math.round(b.scrollTop),max:Math.round(b.scrollHeight-b.clientHeight),
        gap:Math.round(b.scrollHeight-b.scrollTop-b.clientHeight),
        cards:cards.length,forms:document.querySelectorAll('.agent-input-card form').length,
        visible:Boolean(r)&&r.bottom>view.top&&r.top<view.bottom,
        fullyVisible:Boolean(r)&&r.top>=view.top&&r.bottom<=view.bottom,
        panel:r?Math.round(r.top-view.top):null,view:Math.round(view.height)};};`);
  await settle();
  await evaluate(`host({type:'executing',value:true,sessionId:'active',turnId:'t1',source:'Long turn',startedAt:Date.now()})`);
  await settle();
  const processSelector = 'details.output-turn-section[data-turn-section="process"]';
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open`), false,
    'a new live turn starts with Process collapsed');
  // The long-turn scenario needs the reader to have opened the timeline; that
  // opt-in is what lets streamed rows grow the scroll range.
  await evaluate(`document.querySelector(${JSON.stringify(processSelector)}).open=true`);
  await settle();
  await evaluate('stream(60)');
  await settle();
  await settle();
  const following = await evaluate('box()');
  assert.equal(following.gap, 0, `the reader follows the long live turn, got ${JSON.stringify(following)}`);
  assert.ok(following.max > following.view, `the turn is longer than the viewport, got ${JSON.stringify(following)}`);

  await evaluate(`ask(${JSON.stringify(question)})`);
  await settle();
  await settle();
  let current = await evaluate('box()');
  assert.equal(current.cards, 1, `the published question renders a card, got ${JSON.stringify(current)}`);
  assert.equal(current.forms, 1, `the card is answerable, got ${JSON.stringify(current)}`);
  assert.equal(await evaluate(`document.querySelector('.agent-input-history')`), null, 'a waiting question has no empty history');
  assert.equal(current.visible, true, `the question is brought into view, got ${JSON.stringify(current)}`);
  assert.equal(current.fullyVisible, true, `the whole form fits the conversation viewport, got ${JSON.stringify(current)}`);
  assert.ok(current.gap > 24, `revealing the question releases the follow, got ${JSON.stringify(current)}`);
  console.log('PASS a blocking question in a long live turn is revealed and the follow is released');

  // The turn is parked on the question: later output must not sweep the card
  // back out of the viewport the moment it is visible.
  await evaluate('stream(61)');
  await settle();
  await settle();
  current = await evaluate('box()');
  assert.equal(current.visible, true, `the card stays in view while the turn is parked, got ${JSON.stringify(current)}`);
  console.log('PASS the parked question stays in view');

  // A reader who moved away keeps their position: only a state that newly puts
  // a card on screen may move the view.
  await evaluate(`{const b=document.getElementById('result-body');b.scrollTop=0;}`);
  await settle();
  const parked = await evaluate('box()');
  await evaluate(`ask(${JSON.stringify(question)})`);
  await settle();
  await settle();
  current = await evaluate('box()');
  assert.equal(current.scrollTop, parked.scrollTop, `a repeated waiting state does not reclaim the view, got ${JSON.stringify({ parked, current })}`);
  console.log('PASS a repeated waiting state leaves the reader where they moved');

  await evaluate(`ask(${JSON.stringify({ ...question, id: 'dext-question-2', status: 'dismissed' })})`);
  await settle();

  // A question the agent keeps working through does not park the turn, so it
  // must not pull the reader out of the stream.
  await evaluate(`{const b=document.getElementById('result-body');b.scrollTop=b.scrollHeight-b.clientHeight;}`);
  await settle();
  await evaluate(`ask(${JSON.stringify({ ...question, id: 'dext-question-3', blocking: false })})`);
  await settle();
  await settle();
  current = await evaluate('box()');
  assert.equal(current.visible, false, `a parallel question does not move the reader, got ${JSON.stringify(current)}`);
  assert.equal(current.gap, 0, `a parallel question keeps the follow, got ${JSON.stringify(current)}`);
  console.log('PASS a question the agent answers in parallel does not move the reader');

  // API forms park a workflow the same way, and land in the same card area.
  await evaluate(`form({sessionId:'active',turnId:'t1',requestId:'call',status:'waiting',form:{title:'Confirm',presentation:'inline',show_cancel:true,cancel_label:'Cancel',
    actions:[{id:'submit',label:'Continue',primary:true,requires:[]}],
    fields:[{id:'scope',type:'radio',label:'Scope',required:true,options:[{value:'files',label:'Selected files'}]}]}})`);
  await settle();
  await settle();
  current = await evaluate('box()');
  assert.equal(current.visible, true, `a waiting API form is revealed too, got ${JSON.stringify(current)}`);
  await evaluate(`{
    const form=[...document.querySelectorAll('.agent-input-card form')].at(-1);
    form.querySelector('input[type=radio]').click();
    form.requestSubmit();
    form.requestSubmit();
  }`);
  assert.deepEqual(await evaluate(`sent.filter(message=>message.type==='uiResponse')`), [{
    type: 'uiResponse', sessionId: 'active', turnId: 't1', requestId: 'call',
    response: { kind: 'ui', type: 'form', status: 'submitted', action: 'submit', answers: { scope: { type: 'radio', selected: ['files'] } } }
  }]);
  console.log('PASS a waiting API form is revealed and replies once using its request identifiers');

  // A settled card has to keep the choices the question offered, not just the
  // answer: reopening a conversation is the only way to see what was on the
  // table, and the picked row has to be the marked one.
  const choices = () => evaluate(`(function(){const card=[...document.querySelectorAll('.agent-input-history .agent-input-card')].at(-1);
    return [...card.querySelectorAll('.agent-input-choice')].map(row=>({selected:row.classList.contains('selected'),
      custom:row.classList.contains('custom'),label:row.querySelector('span').textContent.trim()}));})()`);
  await evaluate(`ask(${JSON.stringify({ ...question, id: 'dext-question-4', status: 'answered',
    answers: { test: { answers: ['按任务生成 TC 用例骨架 md'] } } })})`);
  await settle();
  let rows = await choices();
  assert.deepEqual(rows.map(row => [row.selected, row.custom]), [[false, false], [true, false], [false, false]],
    `the picked option is the only marked row, got ${JSON.stringify(rows)}`);
  assert.ok(rows[1].label.startsWith('按任务生成 TC 用例骨架 md'), `every option keeps its label, got ${JSON.stringify(rows)}`);
  assert.ok(rows[0].label.includes('只生成 test/README.md 占位说明（推荐）'), `every option is rendered, got ${JSON.stringify(rows)}`);
  assert.equal(await evaluate(`document.querySelector('.agent-input-history .agent-input-card:last-child .interaction-description')`), null,
    'a submitted question has no waiting prompt');
  console.log('PASS a settled question keeps its options and marks the answer');

  // A reply that names no option is shown as its own choice, so it cannot be
  // mistaken for one of the offered rows.
  await evaluate(`ask(${JSON.stringify({ ...question, id: 'dext-question-5', status: 'answered',
    answers: { test: { answers: ['自己算出来'] } } })})`);
  await settle();
  rows = await choices();
  assert.deepEqual(rows.map(row => [row.selected, row.custom]), [[false, false], [false, false], [false, false], [true, true]],
    `a typed answer is its own marked row, got ${JSON.stringify(rows)}`);
  console.log('PASS a typed answer joins the options as its own choice');

  // API forms settle into the same card, so their options survive the same way.
  await evaluate(`form({sessionId:'active',turnId:'t1',requestId:'call-2',status:'submitted',action:'submit',answers:{pick:{type:'radio',selected:['files']}},
    form:{title:'Where?',presentation:'inline',show_cancel:true,cancel_label:'Cancel',actions:[{id:'submit',label:'Continue',primary:true,requires:[]}],
      fields:[{id:'pick',type:'radio',label:'Where?',required:true,options:[{value:'index',label:'Index only'},{value:'files',label:'Files'}]}]}})`);
  await settle();
  rows = await choices();
  assert.deepEqual(rows.map(row => [row.selected, row.custom]), [[false, false], [true, false]],
    `a settled API form keeps its options, got ${JSON.stringify(rows)}`);
  console.log('PASS a settled API form keeps its options');

  const group = '.agent-input-history';
  assert.deepEqual(await evaluate(`(() => {
    const history = document.querySelector('${group}');
    return [history.open, history.querySelector('summary').textContent, history.offsetHeight,
      history.querySelectorAll('form').length, history.querySelector('.agent-input-card').offsetHeight,
      document.querySelectorAll('.agent-inputs > .agent-input-card form').length];
  })()`), [false, 'Interactions · 5', 26, 0, 0, 2]);
  await click(group + ' > summary');
  await click(group + ' .agent-input-card:last-child summary');
  assert.equal(await evaluate(`document.querySelector('${group} .agent-input-disclosure[open] .agent-input-choice.selected').innerText`), 'Files');
  await evaluate(`ask(${JSON.stringify({ ...question, status: 'dismissed' })})`);
  await settle();
  assert.deepEqual(await evaluate(`(() => {
    const history = document.querySelector('${group}');
    return [history.open, history.querySelector('summary').textContent, history.querySelector('.agent-input-disclosure[open] summary').textContent,
      history.querySelector('.agent-input-card summary').textContent, document.querySelectorAll('.agent-inputs > .agent-input-card form').length];
  })()`), [true, 'Interactions · 6', 'Where? — Submitted (Continue)', 'Question — Closed', 1]);
  await click(group + ' > summary');
  console.log('PASS one compact history preserves expanded answers while parallel questions remain actionable');

  for (const presentation of ['inline', 'dialog']) {
    await checkSelectForm({ evaluate, click, key, settle, send }, presentation);
  }
  await checkFormLayoutAndValidation({ evaluate, click, key, settle, send });

  await evaluate(`host({type:'inputNotifications',ids:['first','second']})`);
  await click('.input-notification button[aria-label="Dismiss notification"]');
  assert.equal(await evaluate("document.querySelectorAll('.input-notification').length"), 1);
  await click('.input-notification-open');
  assert.equal(await evaluate("document.querySelectorAll('.input-notification').length"), 0);
  assert.deepEqual(await evaluate("sent.filter(m=>m.type==='inputNotificationAction')"), [
    {type:'inputNotificationAction',id:'first',open:false},
    {type:'inputNotificationAction',id:'second',open:true}
  ]);
  await evaluate(`host({type:'inputNotifications',ids:[]})`);
  console.log('PASS dismissing and opening each remove only the clicked question notification');

  await evaluate(`{
    const sessionId='background';
    const turnId='notification-turn';
    const userInput=${JSON.stringify({ ...question, id: 'notification-question', blocking: false })};
    host({type:'activeConversation',activeId:sessionId,selection,planStatus:'new',hostInitiated:true});
    host({type:'outputSession',session:{id:sessionId,updatedAt:1,turns:[]},hostInitiated:true});
    host({type:'executing',value:true,sessionId,turnId,source:'Background turn',startedAt:Date.now()});
    host({type:'agentEvents',sessionId,events:[{phase:'input',text:'',userInput}]});
    host({type:'focusAgentInput',sessionId,turnId,requestId:userInput.id,kind:'agent'});
  }`);
  // Both composer restoration and card focus are frame callbacks. Check the
  // actual focus after consecutive paints, including under parallel test load.
  assert.equal(await evaluate(`new Promise(resolve=>{
    let frame;
    const timeout=setTimeout(()=>{cancelAnimationFrame(frame);resolve(false);},3000);
    let frames=0;
    function check() {
      frames=document.activeElement.matches('.agent-input-card input[type=radio]') ? frames+1 : 0;
      if(frames===3) {clearTimeout(timeout);resolve(true);}
      else frame=requestAnimationFrame(check);
    }
    frame=requestAnimationFrame(check);
  })`), true,
    'opening a background question leaves focus on its card after the composer draft is restored');
  console.log('PASS a notification keeps focus on the background question after a tab switch');
});

async function checkSelectForm({ evaluate, click, key, settle, send }, presentation) {
  const requestId = `select-${presentation}`;
  const options = Array.from({ length: 51 }, (_, i) => ({ value: `v${i + 1}`, label: `Item ${i + 1}` }));
  options[9].label = 'v51'; // Another option's label is the submitted value.
  const request = {
    sessionId: 'active', turnId: 't1', requestId, status: 'waiting',
    form: {
      title: requestId, presentation, show_cancel: true, cancel_label: 'Cancel',
      actions: [{ id: 'submit', label: 'Confirm', primary: true, requires: [] }],
      fields: [
        { id: 'pick', type: 'select', label: 'Pick', required: true, options },
        { id: 'extra', type: 'select', label: 'Extra', required: false, multiple: true, options }
      ]
    }
  };
  await evaluate(`form(${JSON.stringify(request)})`);
  await settle();
  const root = `form[aria-label="${requestId}"]`;
  const trigger = `${root} [aria-haspopup=listbox][aria-label=Pick]`;
  const submit = `${root} button[type=submit]`;
  const popup = `${root} .interaction-select-popup:popover-open`;
  const pick = n => click(`${popup} [value=v${n}]`);
  const state = () => evaluate(`({
    label: document.querySelector('${trigger}').textContent,
    open: Boolean(document.querySelector('${popup}')),
    disabled: document.querySelector('${submit}').disabled
  })`);
  const empty = { label: 'Select…', open: false, disabled: true };
  assert.equal(await evaluate(`Boolean(document.querySelector('${root}').closest('dialog[open]'))`), presentation === 'dialog');
  assert.deepEqual(await state(), empty);

  await click(trigger);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();
  assert.equal(await evaluate(`{
    const anchor=document.querySelector('${trigger}').getBoundingClientRect();
    const list=document.querySelector('${popup}').getBoundingClientRect();
    list.left>=0 && list.right<=innerWidth && list.top>=0 && list.bottom<=innerHeight &&
      (Math.abs(list.bottom-anchor.top)<1 || Math.abs(list.top-anchor.bottom)<1)
  }`), true, 'the open popup stays aligned inside the resized viewport');
  await click(trigger);
  assert.deepEqual(await state(), empty, 'a second mouse click closes the popup');
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();

  // CDP presses and releases at the same coordinates. A premature close sends
  // mouseup and click outside the option, even though mousedown reached it.
  await click(trigger);
  await evaluate(`{
    const list = document.querySelector('${popup}');
    window.optionEvents = [];
    for (const type of ['mousedown', 'focusout', 'focusin', 'mouseup', 'click']) {
      list.addEventListener(type, event => {
        if (event.isTrusted) optionEvents.push([type, event.target.value, event.relatedTarget?.value ?? null]);
      }, { capture: true, once: true });
    }
  }`);
  await pick(3);
  assert.deepEqual(await evaluate('optionEvents'), [
    ['mousedown', 'v3', null], ['focusout', 'v1', 'v3'], ['focusin', 'v3', 'v1'],
    ['mouseup', 'v3', null], ['click', 'v3', null]
  ]);
  assert.deepEqual(await state(), { label: 'Item 3', open: false, disabled: false });
  assert.equal(await evaluate(`document.activeElement.matches('${trigger}')`), true);

  assert.equal(await evaluate(`document.querySelector('${root} [aria-label="Clear Pick"]') === null`), true);
  for (const [name, code] of [['Escape', 27], ['Tab', 9]]) {
    await click(trigger);
    await key(name, code);
    assert.deepEqual(await state(), { label: 'Item 3', open: false, disabled: false }, name);
  }
  await click(trigger);
  await key('ArrowUp', 38);
  await key('Enter', 13);
  assert.deepEqual(await state(), { label: 'Item 2', open: false, disabled: false });
  for (const n of [1, 26, 51]) {
    await click(trigger);
    await pick(n);
    assert.deepEqual(await state(), { label: `Item ${n}`, open: false, disabled: false });
  }

  const search = `${popup} input[type=search]`;
  await click(trigger);
  await click(search);
  await send('Input.insertText', { text: 'missing' });
  await key('Enter', 13);
  assert.equal(await evaluate(`document.querySelector('${popup} [role=status]').innerText`), 'No matching options');
  assert.equal(await evaluate(`document.querySelector('${popup} [role=status]').checkVisibility()`), true);
  assert.deepEqual(await state(), { label: 'Item 51', open: true, disabled: false });
  await key('a', 65, 2);
  await send('Input.insertText', { text: 'ITEM 5' });
  assert.deepEqual(await evaluate(`['[role=status]', '[value=v1]', '[value=v5]'].map(selector =>
    document.querySelector('${popup} ' + selector).checkVisibility())`), [false, false, true],
    'matching options replace the empty hint and filtered buttons leave the layout');
  await key('ArrowDown', 40);
  await key('ArrowDown', 40);
  assert.equal(await evaluate('document.activeElement.value'), 'v50', 'navigation skips hidden options');
  await key('Enter', 13);
  assert.deepEqual(await state(), { label: 'Item 50', open: false, disabled: false });
  await click(trigger);
  assert.equal(await evaluate(`document.querySelector('${search}').value`), '');
  await click(search);
  await send('Input.insertText', { text: '51' });
  await pick(51);

  const extra = `${root} [aria-haspopup=listbox][aria-label=Extra]`;
  await click(extra);
  await pick(2);
  await click(`${root} [aria-label="Clear Extra"]`);
  assert.equal(await evaluate(`document.querySelector('${extra}').textContent`), 'Select…');
  await click(extra);
  const height = await evaluate(`document.querySelector('${extra}').offsetHeight`);
  for (const [n, selected] of [[3, ['v3']], [26, ['v3', 'v26']], [3, ['v26']]]) {
    await pick(n);
    if (n === 26) assert.ok(await evaluate(`document.querySelector('${popup} [role=listbox]').scrollTop > 0`), 'the list scrolled to the middle option');
    if (selected.length === 2) {
      assert.deepEqual(await evaluate(`{const trigger=document.querySelector('${extra}');[trigger.textContent,trigger.title,trigger.offsetHeight]}`),
        ['2 selected', 'Item 3, Item 26', height]);
      await click(search);
      await send('Input.insertText', { text: 'Item 3' });
    }
    assert.deepEqual(await evaluate(`[...document.querySelector('${popup}').querySelectorAll('[aria-selected=true]')].map(el => el.value)`), selected);
  }
  await key('Escape', 27);
  await click(submit);
  assert.deepEqual(await evaluate(`sent.filter(m => m.type === 'uiResponse' && m.requestId === '${requestId}')`), [{
    type: 'uiResponse', sessionId: 'active', turnId: 't1', requestId,
    response: { kind: 'ui', type: 'form', status: 'submitted', action: 'submit',
      answers: { pick: { type: 'select', selected: ['v51'] }, extra: { type: 'select', selected: ['v26'] } } }
  }]);
  assert.deepEqual(await evaluate(`{
    const field=[...document.querySelectorAll('.agent-input-history .agent-input-card')].at(-1).querySelector('.agent-input-field');
    [...field.querySelectorAll('.agent-input-choice.selected')].map(row=>row.textContent)
  }`), ['Item 51']);
  console.log(`PASS ${presentation} select focus, scroll, search, keyboard, summary and submission`);
}

async function checkFormLayoutAndValidation({ evaluate, click, key, settle, send }) {
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 620, deviceScaleFactor: 1, mobile: false });
  const request = (requestId, presentation, fields) => evaluate(`form(${JSON.stringify({
    sessionId: 'active', turnId: 't1', requestId, status: 'waiting',
    form: { title: '确认是否继续处理当前项目中所有未提交的代码变更并生成报告', presentation, fields,
      show_cancel: true, cancel_label: 'Cancel', actions: [{ id: 'submit', label: 'Submit', primary: true, requires: [] }] }
  })})`);
  await evaluate(`window.liveCard={
    sessionId:'active',turnId:'t1',requestId:'live-review',status:'waiting',revision:0,
    form:{title:'Review selection',presentation:'inline',show_cancel:true,cancel_label:'Cancel',
      fields:[{id:'skills0',label:'Skills',type:'checkbox',required:false,options:[{value:'docs',label:'Docs'}],default:['docs']}],
      actions:[{id:'preview',label:'Preview selection',primary:false,requires:[]},{id:'submit',label:'Continue import',primary:true,requires:[]}]}
  };form(liveCard)`);
  await settle();
  await evaluate(`window.review=[...document.querySelectorAll('.agent-input-card form')].at(-1);
    review.querySelector('.interaction-actions button:nth-child(2)').click();
    form({...liveCard,revision:3,feedback:'Last preview (1): docs'});`);
  await settle();
  assert.equal(await evaluate("review.isConnected && review.textContent.includes('Last preview (1): docs')"), true);
  await evaluate(`review.requestSubmit()`);
  assert.deepEqual(await evaluate(`sent.filter(m=>m.type==='uiResponse' && m.requestId==='live-review')
    .map(m=>[m.revision,m.response.action,m.response.answers.skills0.selected])`), [[0,'preview',['docs']],[3,'submit',['docs']]]);
  await evaluate(`form({...liveCard,status:'submitted',revision:4,action:'submit',answers:{skills0:{type:'checkbox',selected:['docs']}}})`);
  await settle();
  assert.equal(await evaluate("review.isConnected"),false);
  console.log('PASS live selection preview preserves controls and returns the current revision');
  const options = Array.from({ length: 20 }, (_, i) => ({ value: String(i), label: 'Item ' + i }));
  await request('tall', 'inline', [{ type: 'checkbox', label: 'Items', id: 'items', required: true, options, default: ['0'] }]);
  await settle();
  const card = '.agent-input-card:has(.interaction-form input[type=checkbox])';
  await click(`${card} .interaction-fullscreen-toggle`);
  assert.equal(await evaluate(`{
    const card=document.querySelector('${card}');
    const toggle=card.querySelector('.interaction-fullscreen-toggle').getBoundingClientRect();
    const text=document.createRange();
    text.selectNodeContents(card.querySelector('h3'));
    [...text.getClientRects()].every(r=>r.top>=toggle.bottom || r.right<=toggle.left)
  }`), true, 'the corner buttons leave the title readable');
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 150, y: 400, deltaX: 0, deltaY: 1800 });
  assert.equal(await evaluate(`new Promise(resolve=>{
    const form=document.querySelector('${card} form'), end=performance.now()+3000;
    function check(){
      if(form.scrollTop>0 && form.querySelector('[type=submit]').getBoundingClientRect().bottom<=innerHeight) resolve(true);
      else if(performance.now()>end) resolve(false);
      else requestAnimationFrame(check);
    }
    check();
  })`), true, 'mouse wheel reaches submit in a tall inline fullscreen form');
  await click(`${card} [type=submit]`);
  assert.equal(await evaluate("sent.find(m=>m.type==='uiResponse' && m.requestId==='tall')?.response.status"), 'submitted');

  await request('validation', 'dialog', [
    { type: 'radio', id: 'choice', label: 'Choice', allow_custom: true, required: true, options: options.slice(0, 2) },
    { type: 'input', id: 'notes', label: 'Notes', required: true, multiline: true }
  ]);
  await settle();
  const dialog = 'dialog[open] .interaction-form';
  await click(`${dialog} .interaction-option`);
  await click(`${dialog} .interaction-reference-line`);
  await send('Input.insertText', { text: ' ' });
  assert.equal(await evaluate(`document.querySelector('${dialog} input[type=radio]').checked`), true);
  await click(`${dialog} .interaction-reference-field:not(.interaction-reference-line)`);
  const status = () => evaluate(`{
    const form=document.querySelector('${dialog}');
    [form.querySelector('[type=submit]').disabled, form.querySelector('.interaction-field:last-of-type .interaction-field-error').textContent]
  }`);
  assert.deepEqual(await status(), [true, '']);
  await send('Input.insertText', { text: 'a'.repeat(20000) });
  assert.deepEqual(await status(), [false, '']);
  await send('Input.insertText', { text: 'b' });
  assert.deepEqual(await status(), [true, 'Use at most 20000 characters (20001 entered).']);
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-invalid')`), 'true');
  await key('Backspace', 8);
  assert.deepEqual(await status(), [false, '']);
  assert.equal(await evaluate(`document.activeElement.hasAttribute('aria-invalid')`), false);
  await key('a', 65, 2);
  await key('Backspace', 8);
  assert.deepEqual(await status(), [true, 'Enter a value.']);
  await click(`${dialog} .interaction-cancel`);
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();
  console.log('PASS narrow title, fullscreen wheel, custom radio whitespace and recoverable validation');
}
