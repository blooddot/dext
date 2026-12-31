import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

// Load the production sidebar and final CSS bundle: source-only CSS assertions
// cannot catch a later Monaco codicon rule overriding an idle indicator.
await runWebviewChecks(async ({ evaluate, settle, send, click, key }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.sent=[];window.acquireVsCodeApi=()=>({postMessage:m=>sent.push(m),getState:()=>({}),setState:()=>{}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  const font = (await readFile('dist/codicons/codicon.ttf')).toString('base64');
  const icons = (await readFile('dist/codicons/codicon.css', 'utf8')).replace(/url\([^)]*\)/g, `url(data:font/ttf;base64,${font})`);
  const css = `${icons}\n${await readFile('dist/webview/main.css', 'utf8')}\n${await readFile('media/appearance.css', 'utf8')}`;
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  await evaluate(`window.selection={profileId:'codex',mode:'agent',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection}});
    window.tabs=running=>host({type:'conversations',sessions:[
      {id:'active',title:'Active conversation',updatedAt:1,turnCount:0,pinned:false,running},
      {id:'pinned',title:'Pinned idle',updatedAt:1,turnCount:0,pinned:true,running:false}
    ],activeId:'active',selection,planStatus:'new',hostInitiated:true});`);
  const states = () => evaluate(`Array.from(document.querySelectorAll('.conversation-tab'),tab=>({
    running:tab.classList.contains('running'),
    spinner:getComputedStyle(tab.querySelector('.conversation-tab-activity')).display!=='none',
    action:getComputedStyle(tab.querySelector('.conversation-tab-close,.conversation-tab-pin')).display!=='none',
    disabled:tab.querySelector('button:last-child').disabled
  }))`);
  const idle = { running:false, spinner:false, action:true, disabled:false };
  await evaluate('tabs(false)');await settle();
  for (const width of [320, 1460]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    const bounds = await evaluate(`(() => {
      const edges = selector => {
        const { left, right } = document.querySelector(selector).getBoundingClientRect();
        return [left, right];
      };
      return { band: edges('.dext-topbar'), tabs: edges('#conversation-tabs'), content: edges('.app-shell') };
    })()`);
    const gutter = Math.max(0, (width - 1200) / 2);
    // Narrow sidebars keep the 20px Webview inset inside the full-width band.
    const inset = width < 1200 ? 20 : 0;
    assert.deepEqual(bounds, { band: [0, width], tabs: [gutter, width - gutter - inset], content: [gutter, width - gutter] });
    const rail = await evaluate(`(() => {
      const tabs = document.querySelector('#conversation-tabs');
      const row = tabs.querySelector('.conversation-tab-row');
      if (!row) return null;
      const lastTab = row.lastElementChild.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const style = getComputedStyle(row);
      return [getComputedStyle(tabs.parentElement).backgroundColor, bounds.left, bounds.height,
        bounds.right - lastTab.right, style.borderBottomLeftRadius, style.borderBottomRightRadius];
    })()`);
    assert.deepEqual(rail, ['rgba(0, 0, 0, 0)', gutter, 32, 0, '0px', '6px'], 'the background rounds only the inactive outer edge');
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1000, deviceScaleFactor: 1, mobile: false });
  assert.deepEqual(await states(), [idle,idle], 'restored idle tabs hide activity indicators');
  const selectionState = () => evaluate(`[...document.querySelectorAll('#conversation-tabs [role=tab]')].map(tab=>[
    tab.parentElement.dataset.sessionId,tab.getAttribute('aria-selected'),tab.parentElement.classList.contains('active')
  ])`);
  assert.deepEqual(await evaluate(`document.querySelector('#conversation-tabs').getAttribute('role')`), 'tablist');
  assert.deepEqual(await selectionState(), [['active','true',true], ['pinned','false',false]]);
  const tabIds = () => evaluate(`Object.fromEntries([...document.querySelectorAll('#conversation-tabs [role=tab]')]
    .map(tab=>[tab.parentElement.dataset.sessionId, tab.id]))`);
  const initialIds = await tabIds();
  assert.ok(initialIds.active && initialIds.pinned && initialIds.active !== initialIds.pinned);
  const assertPanel = async (sessionId) => {
    assert.deepEqual(await evaluate(`(() => {
      const tabs = [...document.querySelectorAll('#conversation-tabs [role=tab]')];
      const selected = tabs.find(tab=>tab.getAttribute('aria-selected')==='true');
      const panel = document.getElementById(selected.getAttribute('aria-controls'));
      return [selected.parentElement.dataset.sessionId, panel.id, panel.getAttribute('role'),
        document.getElementById(panel.getAttribute('aria-labelledby'))===selected,
        tabs.every(tab=>tab.getAttribute('aria-controls')===panel.id)];
    })()`), [sessionId, 'result-section', 'tabpanel', true, true]);
  };
  await assertPanel('active');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#conversation-tabs [role=tab]')].map(tab=>[
    tab.textContent,tab.parentElement.querySelector('button:last-child').getAttribute('aria-label')
  ])`), [['Active conversation','Close Active conversation'],['Pinned idle','Unpin Pinned idle']]);
  await evaluate(`window.focusedTab=document.querySelector('.conversation-tab[data-session-id="pinned"] [role=tab]');
    focusedTab.focus();tabs(true)`);
  await settle();
  assert.equal(await evaluate("focusedTab.isConnected && document.activeElement===focusedTab"), true,
    "a running-state change on another tab keeps the focused tab mounted");
  assert.deepEqual(await tabIds(), initialIds, 'tab IDs survive rerendering');
  assert.deepEqual(await states(), [{ running:true,spinner:true,action:false,disabled:true },idle], 'only the executing conversation shows an activity indicator');
  await evaluate(`window.tabRing = document.querySelector('.conversation-tab.running .conversation-tab-activity')`);
  const ringEffects = () => evaluate(`tabRing.getAnimations().map(a => [a.id, a.effect.getTiming().duration])`);
  const spin = [['dext-loading-spin', 1375]];
  await evaluate("document.body.style.setProperty('--dext-motion-spin', '1375ms')");
  assert.deepEqual(await ringEffects(), [], 'the visible running indicator starts static while the engine is unavailable');
  await evaluate(await readFile('dist/webview/motion.js', 'utf8'));
  assert.deepEqual(await ringEffects(), spin, 'the running ring inherits the shared spin duration');
  assert.deepEqual(await evaluate(`[getComputedStyle(tabRing).animationName, getComputedStyle(tabRing, '::before').content]`),
    ['none', '""'], 'the icon font adds no second rotation or glyph');
  await evaluate(`document.body.classList.add('vscode-reduce-motion')`);
  assert.deepEqual(await ringEffects(), [], 'VS Code Reduce Motion stops the active ring');
  await evaluate(`document.body.classList.remove('vscode-reduce-motion')`);
  assert.deepEqual(await ringEffects(), spin);
  for (const [name, value] of [['prefers-reduced-motion', 'reduce'], ['forced-colors', 'active']]) {
    await send('Emulation.setEmulatedMedia', { features: [{ name, value }] });
    await settle();
    assert.deepEqual(await ringEffects(), [], name + ' keeps the running indicator static');
    assert.equal(await evaluate('tabRing.checkVisibility()'), true);
    await send('Emulation.setEmulatedMedia', { features: [] });
    await settle();
    assert.deepEqual(await ringEffects(), spin);
  }
  const command = await evaluate("navigator.platform.startsWith('Mac') ? 4 : 2");
  await evaluate(`document.querySelector('.conversation-tab-close').click()`);
  await key('w', 87, command);
  assert.equal(await evaluate(`sent.filter(m=>m.type==='closeConversation').length`), 0);
  await evaluate('tabs(false)');await settle();
  assert.deepEqual(await states(), [idle,idle], 'completion hides the indicator and restores tab actions');
  assert.deepEqual(await ringEffects(), [], 'completion releases the running animation');
  await evaluate("document.body.style.removeProperty('--dext-motion-spin')");
  await evaluate(`document.querySelector('.conversation-tab-pin').focus()`);await key('Enter', 13);
  await click('.conversation-tab-close');
  assert.deepEqual(await evaluate(`sent.filter(m=>m.type==='pinConversation'||m.type==='closeConversation')`), [
    { type: 'pinConversation', sessionId: 'pinned', pinned: false }, { type: 'closeConversation', sessionId: 'active' }
  ]);
  await evaluate('sent.length = 0');
  await click('#code-editor');
  await key('t', 84, command);
  await key('T', 84, command | 8);
  await key('w', 87, command);
  assert.deepEqual(await evaluate("sent.filter(m => m.type.endsWith('Conversation'))"), [
    { type: 'newConversation' }, { type: 'reopenClosedConversation' }, { type: 'closeConversation', sessionId: 'active' }
  ], 'the focused composer handles the three tab shortcuts');
  await evaluate('sent.length = 0');
  assert.deepEqual(await evaluate(`(() => {
    const press = (key, options) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, ctrlKey: ${command === 2}, metaKey: ${command === 4}, ...options
    }));
    return [press('w', {shiftKey:true}), press('t', {altKey:true}), press('t', {repeat:true}), press('w', {isComposing:true})];
  })()`), [true, true, false, false], 'leave other chords alone and suppress repeated or composing shortcuts');
  assert.deepEqual(await evaluate("sent.filter(m => m.type.endsWith('Conversation'))"), []);
  // Composer drafts follow their tab. Switching, a host-initiated switch and a
  // brand-new conversation must each show that tab's own text.
  const input = () => evaluate(`document.querySelector('#code-editor .view-lines').textContent`);
  await click('#code-editor');
  await send('Input.insertText', { text: 'draftA' });await settle();
  assert.equal(await input(), 'draftA', 'typing updates the active tab draft');
  await key('w', 87, command);
  assert.equal(await evaluate("document.activeElement.matches('dialog.interaction-dialog[open]')"), true);
  await key('t', 84, command);
  assert.equal(await evaluate("sent.some(m => m.type === 'newConversation')"), false, 'a modal blocks tab shortcuts');
  await key('Enter', 13);
  assert.equal(await evaluate("document.querySelector('dialog[open]').textContent.includes('Discard unsent messages')"), true);
  await key('Escape', 27);
  await settle();
  assert.equal(await evaluate("document.querySelector('dialog[open]')"), null);
  assert.equal(await evaluate("sent.some(m => m.type === 'closeConversation')"), false);
  assert.equal(await input(), 'draftA', 'cancelling keeps the unsent draft');
  await evaluate(`document.querySelector('.conversation-tab[data-session-id="pinned"] .conversation-tab-label').focus()`);
  await key('Enter', 13);
  assert.deepEqual(await selectionState(), [['active','false',false], ['pinned','true',true]]);
  await assertPanel('pinned');
  assert.equal(await evaluate(`document.activeElement.matches('.conversation-tab[data-session-id="pinned"] [role="tab"]')`), true, 'keyboard tab selection keeps focus while the draft is restored');
  assert.equal(await input(), '', 'a tab without a draft opens empty');
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();
  await evaluate(`document.querySelector('#code-editor textarea').focus()`);
  await send('Input.insertText', { text: 'draftB' });await settle();
  await click('.conversation-tab[data-session-id="active"] .conversation-tab-label');
  await assertPanel('active');
  assert.equal(await input(), 'draftA', 'switching back restores the first draft');
  await evaluate(`host({type:'activeConversation',activeId:'pinned',selection,planStatus:'new',hostInitiated:true})`);await settle();
  assert.deepEqual(await selectionState(), [['active','false',false], ['pinned','true',true]]);
  await assertPanel('pinned');
  assert.equal(await input(), 'draftB', 'a host-initiated switch restores the target draft');
  await evaluate(`host({type:'activeConversation',activeId:'fresh',selection,planStatus:'new',hostInitiated:true});
    host({type:'conversations',sessions:[{id:'active',title:'Active conversation',updatedAt:1,turnCount:0,pinned:false,running:false},
      {id:'pinned',title:'Pinned idle',updatedAt:1,turnCount:0,pinned:true,running:false},
      {id:'fresh',title:'New conversation',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'fresh',selection,planStatus:'new',hostInitiated:true})`);await settle();
  assert.equal(await input(), '', 'a new tab starts empty instead of inheriting the previous draft');
  await assertPanel('fresh');
  const dividers = () => evaluate(`[...document.querySelectorAll('.conversation-tab')]
    .map(tab=>getComputedStyle(tab,'::before').width==='1px')`);
  assert.deepEqual(await dividers(), [false,true,false], 'dividers only separate adjacent inactive tabs');
  await click('.conversation-tab[data-session-id="pinned"] .conversation-tab-label');
  assert.equal(await input(), 'draftB', 'the older tab still owns its draft');
  assert.deepEqual(await dividers(), [false,false,false], 'the divider disappears when either tab becomes active');
  await click('[data-session-id=active] .conversation-tab-close');
  await click('dialog[open] .interaction-primary');
  assert.deepEqual(await evaluate("sent.filter(m => m.type === 'closeConversation')"), [
    { type: 'closeConversation', sessionId: 'active' }
  ]);
  assert.equal(await input(), 'draftB', 'discarding an inactive draft leaves the active draft alone');
  const order = () => evaluate(`[...document.querySelectorAll('.conversation-tab')].map(tab=>tab.dataset.sessionId)`);
  const point = (id, fraction) => evaluate(`(() => {
    const rect=document.querySelector('[data-session-id="${id}"] .conversation-tab-label').getBoundingClientRect();
    return {x:rect.left+rect.width*${fraction},y:rect.top+rect.height/2};
  })()`);
  const drag = async (cancel) => {
    const from = await point('fresh', 0.5);
    const to = await point('active', 0.25);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...to, button: 'left', buttons: 1 });
    await settle();
    assert.equal(await evaluate(`document.querySelector('[data-session-id=active]').classList.contains('drop-before')`), true);
    if (cancel) await key('Escape', 27);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', clickCount: 1 });
    await settle();
    assert.equal(await evaluate(`document.querySelector('.dragging-tabs,.drop-before,.drop-after')===null`), true);
  };
  const originalOrder = await order();
  await drag(true);
  assert.deepEqual(await order(), originalOrder);
  assert.equal(await evaluate(`sent.some(m=>m.type==='moveConversation')`), false);
  await drag(false);
  assert.equal((await order()).indexOf('fresh') < (await order()).indexOf('active'), true);
  assert.deepEqual(await evaluate(`sent.filter(m=>m.type==='moveConversation')`), [
    { type: 'moveConversation', sessionId: 'fresh', beforeSessionId: 'active' }
  ]);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate(`host({type:'conversations', sessions:Array.from({length:8}, (_,i)=>({
    id:'tab-'+i,title:'Conversation '+i,updatedAt:1,turnCount:0,pinned:false,running:false
  })), activeId:'tab-7', selection, planStatus:'new', hostInitiated:true});`);
  assert.ok(await evaluate(`(() => {
    const tabs = document.querySelector('#conversation-tabs');
    return tabs.scrollLeft > 0 && tabs.scrollWidth - tabs.clientWidth - tabs.scrollLeft <= 1;
  })()`), 'the last active tab scrolls all the way into view');
  assert.deepEqual(await evaluate(`(() => {
    const row = document.querySelector('.conversation-tab-row');
    const active = row.lastElementChild;
    return [row.getBoundingClientRect().right - active.getBoundingClientRect().right,
      getComputedStyle(row).borderBottomRightRadius, getComputedStyle(active).borderBottomRightRadius,
      getComputedStyle(active,'::after').backgroundImage];
  })()`), [0,'6px','6px','none'], 'an active last tab and its background end in the same rounded corner');
  assert.ok(await evaluate(`(() => {
    const tabs = document.querySelector('#conversation-tabs');
    tabs.scrollLeft = 0;
    tabs.scrollLeft = tabs.scrollWidth;
    return tabs.scrollLeft > 0 && getComputedStyle(tabs).overflowX === 'auto';
  })()`), 'long tab lists scroll inside the band');
  await evaluate(`host({type:'conversations',sessions:[{id:'tab-0',title:'Conversation 0',updatedAt:1,turnCount:0,pinned:false,running:false}],
    activeId:'tab-0',selection,planStatus:'new',hostInitiated:true})`);
  assert.ok(await evaluate(`(() => {
    const tabs = document.querySelector('#conversation-tabs');
    const row = tabs.querySelector('.conversation-tab-row');
    return row.childElementCount === 1 && row.offsetWidth < tabs.clientWidth
      && getComputedStyle(row).borderBottomLeftRadius === '0px'
      && row.offsetWidth === row.firstElementChild.offsetWidth;
  })()`), 'a single active tab ends flush with the row');
  await evaluate(`{
    const tabs = document.querySelector('#conversation-tabs');
    const {right, top} = tabs.getBoundingClientRect();
    document.elementFromPoint(right-1, top+16).dispatchEvent(new MouseEvent('dblclick', {bubbles:true}));
  }`);
  assert.equal(await evaluate(`sent.filter(m=>m.type==='newConversation').length`), 1);
  await evaluate(`host({type:'conversations',sessions:[],activeId:'',selection,planStatus:'new',hostInitiated:true})`);
  assert.equal(await evaluate(`document.querySelector('#conversation-tabs').getBoundingClientRect().width`), 0);
  assert.equal(await evaluate(`document.getElementById('result-section').hasAttribute('aria-labelledby')`), false);
  await click('#code-editor');
  await send('Input.insertText', { text: '// keep draft' });
  const snippet = 'await ui.render(ui.Separator());';
  const example = { type: 'insertUiExample', code: 'import { ui } from "dext";\n' + snippet, snippet };
  for (let i = 0; i < 2; i++) {
    await evaluate(`host(${JSON.stringify(example)})`);
    await settle();
  }
  const draft = (await input()).replaceAll('\u00a0',' ');
  assert.ok(draft.includes('keep draft'), draft);
  assert.equal(draft.split('import').length, 2, draft);
  assert.equal(draft.split('ui.Separator').length, 3, draft);
  // Let history paint before delivering the live replay, as on a slow tab switch.
  await evaluate(`tabs(true)`);
  await click('[data-session-id="pinned"] .conversation-tab-label');
  await click('[data-session-id="active"] .conversation-tab-label');
  const switchId = await evaluate("sent.findLast(m=>m.type==='selectConversation').switchId");
  const snapshot = { type: 'outputSession', switchId, liveTurnId: 'live', session: {
    id: 'active', createdAt: 1, updatedAt: 2, turns: [
      { id: 'saved', createdAt: 1, input: 'Previous task', process: [], output: 'Previous result' }
    ]
  } };
  const openTurns = () => evaluate(`[...document.querySelectorAll('details.output-turn[open]')].map(row=>row.dataset.turnId)`);
  await evaluate(`host(${JSON.stringify(snapshot)})`);
  assert.deepEqual(await openTurns(), [], 'the first render does not open a stored turn');
  for (let attempt = 0; attempt < 20 && await evaluate("document.querySelector('#result-body').dataset.loading"); attempt++) {
    await settle();
  }
  assert.equal(await evaluate("document.querySelector('#result-body').getAttribute('aria-busy')"), 'false');
  assert.deepEqual(await openTurns(), [], 'the previous turn stays closed while the running turn is in transit');
  assert.equal(await evaluate(`document.querySelector('[data-turn-id="saved"]').textContent.includes('Previous result')`), false,
    'the collapsed result is not rendered in the background');
  await evaluate(`host({type:'executing',sessionId:'active',turnId:'live',source:'Current task',value:true,switchId:${switchId}})`);
  assert.deepEqual(await openTurns(), ['live'], 'only the running turn opens on replay');
  await evaluate(`host({type:'agentEvents',sessionId:'active',switchId:${switchId},events:[
    {phase:'message',id:'reply',answerDisplay:'stream',text:'Restored answer',replace:true,done:true}]});
    host({type:'agentEvent',sessionId:'pinned',event:{phase:'message',id:'reply',answerDisplay:'stream',text:'Other tab'}})`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('[data-turn-id="live"] .turn-output-body').textContent.trim()`),
    'Restored answer', 'returning to a running tab restores its answer while execution settles');
  await click('details.output-turn[data-turn-id="saved"] > summary');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.turn-running')].filter(ring =>
    ring.getAnimations().some(a => a.id === 'dext-loading-spin')).map(ring => ring.closest('[data-turn-id]').dataset.turnId)`),
    ['live'], 'only the running turn header spins when a saved turn is expanded');
  assert.equal(await evaluate(`document.querySelector('[data-turn-id="saved"]').textContent.includes('Previous result')`), true,
    'the previous result still loads on demand');
  console.log('PASS switching to a running tab opens only the live turn');
  await evaluate(`window.showTabs=id=>host({type:'conversations',sessions:['one','two','three'].map(id=>({
    id,title:id,updatedAt:1,turnCount:60,pinned:false,running:false
  })),activeId:id,selection,planStatus:'new',hostInitiated:true});
  window.showSession=id=>host({type:'outputSession',session:{id,createdAt:1,updatedAt:60,previewCount:59,
    turns:Array.from({length:60},(_,i)=>({id:id+i,createdAt:i,input:'Question '+i,process:[],output:i===59?'Needle in the latest answer':''}))}});
  showTabs('one');showSession('one');window.port=document.querySelector('#result-body');port.focus();sent.length=0`);
  await settle();
  const active = () => evaluate("document.querySelector('.conversation-tab.active').dataset.sessionId");
  const back = () => key('ArrowLeft', 37, 1);
  const forward = () => key('ArrowRight', 39, 1);
  await key('Home', 36);
  assert.deepEqual(await openTurns(), ['one58']);
  await key('End', 35);
  assert.deepEqual(await openTurns(), ['one59']);
  await back();
  assert.deepEqual(await openTurns(), ['one58']);
  await forward();
  assert.deepEqual(await openTurns(), ['one59']);
  await key('Home', 36, command);
  assert.deepEqual(await evaluate("[port.scrollTop,port.querySelectorAll('.output-turn').length]"), [0,60]);
  await key('End', 35, command);
  assert.equal(await evaluate("port.scrollTop>0 && port.scrollHeight-port.scrollTop-port.clientHeight<2"), true);
  await evaluate("port.dispatchEvent(new WheelEvent('wheel',{deltaY:-300}));port.scrollTop-=300");
  await settle();
  const readAt = await evaluate("port.scrollTop");
  await key('Home', 36, command);
  await back();
  assert.equal(await evaluate("port.scrollTop"), readAt, 'back returns to the precise reading position');
  await forward();
  assert.equal(await evaluate("port.scrollTop"), 0);
  await back();
  await key('Tab', 9, 10);
  assert.equal(await active(), 'three', 'reverse tab wraps');
  await evaluate("showSession('three')");
  await settle();
  await back();
  assert.equal(await active(), 'one');
  assert.equal(await evaluate("port.scrollTop"), readAt, 'tab history restores the cached scroll offset');
  await forward();
  assert.equal(await active(), 'three');
  await key('Tab', 9, 2);
  assert.equal(await active(), 'one');
  await key('F2', 113);
  await key('h', 72, command);
  assert.deepEqual(await evaluate("sent.filter(m=>['renameConversation','openHistory'].includes(m.type))"), [
    {type:'renameConversation',sessionId:'one'}, {type:'openHistory'}
  ]);
  await click('#code-editor');
  await key('Home', 36);
  assert.deepEqual(await openTurns(), ['one59'], 'Home in the composer keeps the visible exchange');
  await key('f', 70, command);
  assert.equal(await evaluate("document.activeElement.matches('.conversation-find input')"), true);
  await send('Input.insertText', { text:'needle' });
  for (let i=0; i<20 && !await evaluate("sent.some(m=>m.type==='findConversation')"); i++) await settle();
  assert.deepEqual(await evaluate("sent.find(m=>m.type==='findConversation')"), {type:'findConversation',sessionId:'one',query:'needle'});
  await evaluate(`host({type:'conversationMatches',sessionId:'one',query:'needle',turnIds:['one0','one59']});
    host({type:'conversationMatches',sessionId:'one',query:'stale',turnIds:[]})`);
  await settle();
  assert.deepEqual(await openTurns(), ['one0']);
  assert.equal(await evaluate("document.querySelector('.conversation-find [role=status]').textContent"),'1/2');
  assert.equal(await evaluate("sent.filter(m=>m.type==='loadStoredTurn'&&m.turnId==='one0').length"),1);
  await evaluate(`host({type:'storedTurn',sessionId:'one',turn:{id:'one0',input:'First',createdAt:1,output:'An old Needle',process:[]}})`);
  assert.equal(await evaluate("CSS.highlights.get('history-hit').size"),1);
  await key('Enter', 13);
  assert.deepEqual(await openTurns(), ['one59']);
  await key('Enter', 13, 8);
  assert.deepEqual(await openTurns(), ['one0']);
  await key('Escape', 27);
  assert.equal(await evaluate("document.querySelector('.conversation-find').hidden && !CSS.highlights.has('history-hit')"), true);
  console.log('PASS tab and turn shortcuts, navigation history, reading position and lazy answer search');
  console.log('PASS rounded tab background, aligned and scrollable tabs, roles, focus, running state, close/pin, drafts and dragging');
});
