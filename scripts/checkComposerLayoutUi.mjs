import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runWebviewChecks } from './monaco-ref-lab/check.mjs';
import { readSidebarBody } from './monaco-ref-lab/serve.mjs';

await runWebviewChecks(async ({ evaluate, settle, send, key, click, artifacts }) => {
  const body = await readSidebarBody();
  await evaluate(`document.body.innerHTML=${JSON.stringify(body)};
    {const meta=document.createElement('meta');meta.name='dext-editor-worker';meta.content='/assets/editor.worker.js';document.head.append(meta);}
    window.sent=[];window.webviewState={};
    window.acquireVsCodeApi=()=>({postMessage:m=>sent.push(m),getState:()=>webviewState,setState:state=>{window.webviewState=structuredClone(state);}});
    window.host=m=>window.dispatchEvent(new MessageEvent('message',{data:m}));`);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/main.js', 'utf8'));
  await evaluate(`window.selection={profileId:'codex',mode:'plan',permission:'full-access',model:'test-model',reasoningEffort:'',speed:'',serviceTier:''};
    window.layoutState={methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']}],agentSelection:selection,skills:[{id:'demo',title:'Demo',description:'Example skill',packId:'demo',packName:'Demo tools',commandIds:['demo-review']},{id:'demo-review',title:'Review',description:'Review',packId:'demo',packName:'Demo tools',commandIds:[]}],skillCommands:[{id:'demo-review',title:'Review',description:'Review',skillId:'demo',packId:'demo',packName:'Demo tools',syntax:'/demo-review'}],skillsEnabled:true};
    layoutState.rules=['style','audit'].map(title=>({id:'project:team/'+title+'.md',title,packId:'project:team',packName:'Team'}));
    host({type:'state',state:layoutState});
    host({type:'conversations',sessions:[{id:'active',title:'Layout',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'active',selection,planStatus:'new',hostInitiated:true});`);
  const bounds = () => evaluate(`{
    const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};};
    ({input:rect('#input-section'),editor:rect('#code-editor'),attachments:rect('#attachment-bar'),actions:rect('.action-row'),body:rect('#input-body'),shellBottom:rect('.app-shell').bottom,
      overflow:document.documentElement.scrollHeight>document.documentElement.clientHeight,
      triggersFit:(()=>{const send=document.getElementById('run').getBoundingClientRect().left;
        const rects=[...document.querySelectorAll('#composer-controls .composer-control, #problems, #composer-more, #composer-collapse')]
          .filter(el=>el.getClientRects().length).map(el=>el.getBoundingClientRect()).sort((a,b)=>a.left-b.left);
        return rects.every((rect,index)=>rect.right<=send&&(!index||rect.left>=rects[index-1].right));})(),
      sendVisible:(()=>{const el=document.getElementById('run'),r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.bottom-2));})()})
  }`);
  const fits = (box, label) => {
    assert.ok(box.triggersFit, `${label}: composer triggers stay apart, left of Send`);
    assert.ok(Math.abs(box.input.bottom - box.shellBottom) <= 1, `${label}: Input bottom aligns with the app shell: ${JSON.stringify(box)}`);
    assert.ok(box.actions.bottom <= box.body.bottom + 1, `${label}: footer is not clipped: ${JSON.stringify(box)}`);
    assert.ok(box.attachments.bottom <= box.actions.top + 1, `${label}: attachments stay above footer`);
    assert.ok(box.attachments.bottom <= box.editor.top + 1, `${label}: attachments stay above the editor`);
    assert.ok(box.sendVisible, `${label}: Send remains clickable at its bottom edge`);
    assert.equal(box.overflow, false, `${label}: no page overflow`);
  };
  const findWidget = '#code-editor .find-widget';
  const findClose = `${findWidget} .codicon-widget-close`;
  const firstLineOffset = () => evaluate(`{
    const editor=document.querySelector('#code-editor');
    editor.querySelector('.view-line').getBoundingClientRect().top-editor.getBoundingClientRect().top
  }`);
  for (const width of [940, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 300, deviceScaleFactor: 1, mobile: false });
    await settle();
    await click('#code-editor');
    const firstLineBeforeFind = await firstLineOffset();
    await key('f', 70, 2);
    assert.equal(await evaluate(`document.activeElement.matches('${findWidget} textarea[aria-label="Find"]')`), true, 'Ctrl+F focuses the find field');
    await evaluate(`Promise.all(document.querySelector('${findWidget}').getAnimations().map(animation => animation.finished))`);
    assert.equal(await firstLineOffset(), firstLineBeforeFind, `${width}px: opening Find keeps the first input line in place`);

    const point = await evaluate(`{
      const rect=document.querySelector('${findClose}').getBoundingClientRect();
      ({x:rect.left+rect.width/2,y:rect.top+rect.height/2})
    }`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    const tooltip = await evaluate(`new Promise(resolve => {
      const deadline=performance.now()+3000;
      function check() {
        const label=document.querySelector('#code-editor [role=tooltip] .hover-contents');
        if (!label && performance.now()<deadline) return requestAnimationFrame(check);
        if (!label) return resolve(null);
        const rect=label.getBoundingClientRect();
        // Temporarily hit-test the tooltip text to detect clipping by ancestors.
        label.style.pointerEvents='auto';
        const visible=[rect.top+2,rect.bottom-2].every(y => label.contains(document.elementFromPoint(rect.left+rect.width/2,y)));
        label.style.removeProperty('pointer-events');
        resolve({text:label.textContent,visible});
      }
      check();
    })`);
    assert.deepEqual(tooltip, { text: 'Close (Escape)', visible: true }, `${width}px: the close tooltip is fully visible`);
    await click(findClose);
    assert.equal(await evaluate(`!document.querySelector('${findWidget}.visible')`), true, `${width}px: one click closes Find with the tooltip showing`);
    assert.equal(await evaluate(`document.activeElement.matches('#code-editor .inputarea')`), true, 'closing returns focus to Input');
  }
  console.log('PASS Find keeps the first input line in place, with visible tooltips and a clickable close button');

  await send('Emulation.setDeviceMetricsOverride', { width: 940, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();
  await click('#mode-control');
  assert.equal(await evaluate("document.activeElement.closest('#mode-menu') !== null"), true);
  await key('Tab', 9);
  assert.deepEqual(await evaluate(`[document.activeElement.id, document.querySelector('#mode-menu').hidden,
    document.querySelector('#mode-control').getAttribute('aria-expanded')]`), ['skills-control', true, 'false']);
  await evaluate(`document.getElementById('mode-control').click()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#mode-menu [role=menuitemradio]')].map(item=>[
    item.textContent.trim(),item.getAttribute('aria-checked')
  ])`), [['Agent','false'],['Ask','false'],['Plan','true'],['Code','false']]);
  const rightPositions = () => evaluate(`['agent-control','model-control','composer-collapse','run']
    .map(id=>document.getElementById(id).getBoundingClientRect().left)`);
  const planPositions = await rightPositions();
  for (const [index, mode, label] of [[3, 'code', 'Run'], [2, 'plan', 'Send']]) {
    await evaluate(`document.querySelectorAll('#mode-menu [role=menuitemradio]')[${index}].click()`);
    assert.equal(await evaluate(`sent.findLast(message=>message.type==='agentSelection')?.selection.mode`), mode);
    await evaluate(`host({type:'state',state:{...layoutState,agentSelection:sent.findLast(message=>message.type==='agentSelection').selection}})`);
    assert.equal(await evaluate(`document.querySelector('#input-section').dataset.mode`), mode);
    assert.equal(await evaluate(`document.querySelector('#run').getAttribute('aria-label')`), label);
    for (const name of ['skills', 'rules']) {
      assert.equal(await evaluate(`document.querySelector('#${name}-menu-shell').hidden`), mode === 'code');
    }
    assert.deepEqual(await rightPositions(), planPositions, `${mode}: switching modes keeps the right controls in place`);
    if (mode === 'code') {
      for (const [width, next] of [[320, 'composer-more'], [940, 'agent-control']]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        assert.equal(await evaluate(`(async () => {
          const trigger=document.getElementById('${next}');
          const deadline=performance.now()+3000;
          while (!trigger.getClientRects().length && performance.now()<deadline)
            await new Promise(resolve=>requestAnimationFrame(resolve));
          const status=document.getElementById('problems').getBoundingClientRect();
          return status.width>0 && status.right<=trigger.getBoundingClientRect().left;
        })()`), true, `${width}px: Code diagnostics remain visible before ${next}`);
        fits(await bounds(), `Code at ${width}px`);
      }
      await evaluate(`document.getElementById('mode-control').click()`);
    }
  }
  const planLayout = () => evaluate(`['plan-toolbar','plan-target','plan-choose','plan-edit','plan-build','plan-detach']
    .filter(id=>document.getElementById(id).getClientRects().length)`);
  const setMode = mode => evaluate(`host({type:'state',state:{...layoutState,agentSelection:{...selection,mode:${JSON.stringify(mode)}}}})`);
  await evaluate(`host({type:'planContext',sessionId:'active',path:'.dext/plans/cache.plan.md',status:'active'})`);
  const editLayout = ['plan-toolbar','plan-target','plan-choose','plan-build','plan-detach'];
  assert.deepEqual(await planLayout(), editLayout);
  await setMode('ask');
  assert.deepEqual(await planLayout(), ['plan-toolbar','plan-target','plan-choose','plan-edit','plan-detach']);
  await evaluate(`host({type:'planContext',sessionId:'other',path:'wrong.plan.md',status:'active'})`);
  assert.equal(await evaluate("document.getElementById('plan-target-label').textContent"), 'cache.plan.md');
  await click('#plan-target');
  assert.deepEqual(await evaluate('sent.at(-1)'), {type:'openFileReference',reference:'.dext/plans/cache.plan.md'});
  await click('#plan-edit');
  assert.equal(await evaluate("sent.findLast(m=>m.type==='agentSelection').selection.mode"), 'plan');
  await setMode('plan');
  assert.deepEqual(await planLayout(), editLayout);
  for (const mode of ['agent','code']) {
    await setMode(mode);
    assert.deepEqual(await planLayout(), []);
  }
  await setMode('ask');
  await click('#plan-detach');
  assert.deepEqual(await evaluate('sent.at(-1)'), {type:'detachPlan',sessionId:'active',planPath:'.dext/plans/cache.plan.md'});
  await evaluate(`host({type:'planContext',sessionId:'active',status:'new'})`);
  assert.deepEqual(await planLayout(), []);
  await setMode('plan');
  console.log('PASS Plan and Ask share a target, Edit and detach are explicit, other tabs and modes stay isolated');
  const before = await bounds();
  assert.equal(await evaluate(`document.getElementById('skills-menu-shell').hidden`), false, 'Skills is a primary composer control');
  await evaluate(`document.getElementById('skills-control').click()`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#skills-menu .composer-skill-option')).map(button=>[button.getAttribute('aria-checked'),button.textContent])`), [
    ['false', 'Demo tools2 skills'],
    ['false', 'Demo/demo-review'],
    ['false', 'Review']
  ]);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#skills-menu > button')].map(row=>[
    row.getAttribute('role'),row.dataset.level,row.querySelector('small')?.textContent??null
  ])`), [['menuitem',null,null],['menuitemcheckbox','0','2 skills'],['menuitemcheckbox','1','/demo-review'],['menuitemcheckbox','1',null]]);
  await evaluate(`window.fold = document.querySelector('#skills-menu .composer-pack-disclosure');
    fold.focus(); fold.click();`);
  assert.deepEqual(await evaluate(`[fold.getAttribute('aria-expanded'),document.querySelector('[data-value="skill:demo"]').hidden,
    document.querySelector('#skills-menu .composer-skill-pack').getAttribute('aria-checked')]`), ['false',true,'false']);
  await key("End", 35);
  assert.equal(await evaluate(`document.activeElement.dataset.value`), "pack:demo", 'keyboard skips folded members');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#skills-menu .composer-skill-pack > .codicon')).visibility`), "visible");
  await evaluate(`document.querySelector('#skills-menu .composer-skill-pack > .codicon').click()`);
  assert.deepEqual(await evaluate(`sent.findLast(message=>message.type==='agentSelection').selection.skills`), ['demo','demo-review']);
  await evaluate(`host({type:'state',state:{...layoutState,agentSelection:{...selection,skills:['demo','demo-review']}}});`);
  assert.deepEqual(await evaluate(`[document.querySelector('#skills-menu .composer-pack-disclosure').getAttribute('aria-expanded'),
    document.querySelector('#skills-menu .composer-skill-pack').getAttribute('aria-checked')]`), ['false','true']);
  await evaluate(`document.querySelector('#skills-menu .composer-skill-pack > span').click()`);
  assert.deepEqual(await evaluate(`sent.findLast(message=>message.type==='agentSelection').selection.skills`), []);
  await evaluate(`host({type:'state',state:layoutState});document.querySelector('#skills-menu .composer-pack-disclosure').click();
    document.querySelector('#skills-menu .composer-skill-pack').focus()`);
  await key("ArrowDown", 40);
  assert.equal(await evaluate(`document.activeElement?.textContent`), "Demo/demo-review", 'roving focus reaches a skill row');
  await key("ArrowDown", 40);
  assert.equal(await evaluate(`document.activeElement?.textContent`), "Review");
  await key("Escape", 27);
  assert.equal(await evaluate(`document.getElementById('skills-menu').hidden`), true);
  assert.equal(await evaluate(`document.activeElement.id`), 'skills-control');
  const visiblePackControls = () => evaluate(`['skills','rules'].filter(name =>
    document.getElementById(name+'-control').getClientRects().length)`);
  await evaluate(`host({type:'state',state:{...layoutState,rules:[]}});document.querySelector('#skills-control').click()`);
  assert.deepEqual(await visiblePackControls(), ['skills']);
  await evaluate(`window.looseSkill={id:'loose',title:'Loose',description:'Standalone',commandIds:[]};
    host({type:'state',state:{...layoutState,skills:[looseSkill]}})`);
  assert.deepEqual(await visiblePackControls(), ['rules']);
  assert.equal(await evaluate(`document.querySelector('#skills-menu').hidden`), true, 'removing the last pack closes its menu');
  await evaluate(`host({type:'state',state:{...layoutState,skills:[looseSkill,...layoutState.skills]}})`);
  assert.deepEqual(await visiblePackControls(), ['skills','rules']);
  assert.equal(await evaluate(`document.querySelector('[data-value="skill:loose"]') === null`), true);
  await evaluate(`document.querySelector('#rules-control').click();
    document.querySelector('#rules-menu .composer-skill-pack').click();`);
  assert.deepEqual(await evaluate(`sent.findLast(message=>message.type==='agentSelection').selection.rules`), ['project:team/style.md','project:team/audit.md']);
  await evaluate(`document.querySelector('#rules-menu .composer-pack-disclosure').click();
    host({type:'state',state:{...layoutState,agentSelection:{...selection,rules:['project:team/style.md']}}});`);
  assert.deepEqual(await evaluate(`[document.querySelector('#rules-menu .composer-skill-pack').getAttribute('aria-checked'),
    document.querySelector('#rules-control-value').textContent,document.querySelector('#rules-menu .composer-pack-disclosure').getAttribute('aria-expanded')]`),
    ['mixed','style','false'], 'host replies preserve disclosure state and show partial selection');
  await evaluate(`document.querySelector('#rules-menu .composer-pack-disclosure').click();
    document.querySelector('[data-value="rule:project:team/style.md"]').click();`);
  assert.deepEqual(await evaluate(`sent.findLast(message=>message.type==='agentSelection').selection.rules`), []);
  await evaluate(`document.querySelector('#rules-control').click()`);
  // The host resolves variants for the active Agent; Input keeps one logical
  // selection and updates its version label and availability on a state change.
  await evaluate(`window.routedSkillsState={methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],
    agentProfiles:[{id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model']},{id:'claude',provider:'claude',label:'Claude CLI',command:'claude',models:[]}],
    agentSelection:{...selection,skills:['demo']},skillsEnabled:true,skillCommands:[],skills:[
      {id:'demo',title:'Demo',description:'Example skill',packId:'demo',packName:'Demo tools',commandIds:[],variant:'codex',available:true},
      {id:'claude-only',title:'Claude only',description:'Claude version',packId:'demo',packName:'Demo tools',commandIds:[],available:false}]};
    host({type:'state',state:routedSkillsState});document.getElementById('skills-control').click();`);
  assert.match(await evaluate(`document.querySelector('[data-value="skill:demo"]').textContent`), /Codex version/);
  assert.equal(await evaluate(`document.querySelector('[data-value="skill:claude-only"]').disabled`), true);
  assert.equal(await evaluate(`document.activeElement.dataset.value`), "toggle:demo", "skills initially focus the first disclosure");
  await key("End", 35);
  assert.equal(await evaluate(`document.activeElement.dataset.value`), "skill:demo", "End skips the disabled skill");
  await evaluate(`routedSkillsState.agentSelection={...routedSkillsState.agentSelection,profileId:'claude'};
    routedSkillsState.skills[0].variant='shared';routedSkillsState.skills[1]={...routedSkillsState.skills[1],variant:'claude',available:true};
    host({type:'state',state:routedSkillsState});`);
  assert.match(await evaluate(`document.querySelector('[data-value="skill:demo"]').textContent`), /Shared version/);
  assert.equal(await evaluate(`document.querySelectorAll('[data-value="skill:demo"]').length`), 1);
  assert.equal(await evaluate(`document.querySelector('[data-value="skill:demo"]').getAttribute('aria-checked')`), 'true');
  assert.equal(await evaluate(`document.querySelector('[data-value="skill:claude-only"]').disabled`), false);
  await key("Escape", 27);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 600, deviceScaleFactor: 1, mobile: false });
  await settle();
  for (const name of ['skills', 'rules']) {
    await evaluate(`host({type:'state',state:layoutState});document.querySelector('#${name}-control').click()`);
    await settle();
    assert.equal(await evaluate(`(() => {
      const menu=document.querySelector('#${name}-menu'), rect=menu.getBoundingClientRect();
      const arrow=menu.querySelector('.composer-pack-disclosure').getBoundingClientRect();
      const pack=menu.querySelector('.composer-skill-pack').getBoundingClientRect();
      return rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && arrow.right<=pack.left && arrow.top===pack.top;
    })()`), true, name + ' fits narrow sidebar with distinct disclosure and checkbox');
    await evaluate(`window.menuTheme=document.createElement('style');
      menuTheme.textContent='body{--vscode-foreground:#ccc;--vscode-menu-background:#252526;--vscode-menu-border:#494949;--vscode-descriptionForeground:#aaa;--vscode-widget-border:#444;--vscode-menu-selectionBackground:#164a80;--vscode-menu-selectionForeground:white}';
      document.head.append(menuTheme);`);
    const image = await send('Page.captureScreenshot');
    await writeFile(join(artifacts, name + '-packs.png'), Buffer.from(image.data,'base64'));
    await evaluate('menuTheme.remove()');
    await key('Escape',27);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 940, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();
  const attachImage = () => evaluate(`host({type:'imageAttachment',relativePath:'.dext-global/attachments/layout.png',name:'layout.png',webviewUri:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="skyblue"/></svg>'});`);
  await attachImage();
  await settle();
  const after = await bounds();
  fits(after, 'Plan with image');
  const opened = () => evaluate(`sent.filter(m=>m.type==='openFileReference'&&m.reference==='.dext-global/attachments/layout.png').length`);
  const beforeOpen = await opened();
  await evaluate(`document.querySelector('.image-attachment-preview').focus()`);
  await key('Enter', 13);
  assert.equal(await opened(), beforeOpen + 1, 'Enter opens the image exactly once');
  await key(' ', 32);
  assert.equal(await opened(), beforeOpen + 2, 'Space opens the image exactly once');
  assert.ok(after.input.height > before.input.height + 40, 'attachment expands Input upward');
  assert.equal(after.editor.height, before.editor.height, 'sufficient space preserves editor height');
  for (const width of [940, 320]) {
    for (const height of [1000, 600, 480, 360, 280]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settle();
      fits(await bounds(), `${width}x${height}`);
      if (width === 320) {
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('.composer-skills .composer-control-label')).display`), "none", "320 collapses the Skills label");
      }
    }
  }
  // Widen from icons without changing the height or triggering another layout pass.
  await send('Emulation.setDeviceMetricsOverride', { width: 570, height: 280, deviceScaleFactor: 1, mobile: false });
  await settle();
  fits(await bounds(), '320 to 570');
  await send('Emulation.setDeviceMetricsOverride', { width: 940, height: 1000, deviceScaleFactor: 1, mobile: false });
  await settle();
  const shot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'plan-attachment-layout.png'), Buffer.from(shot.data, 'base64'));
  await evaluate(`document.querySelector('.image-attachment-remove').click()`);
  await settle();
  assert.equal((await bounds()).input.height, before.input.height, 'removing final attachment restores Input height');
  assert.equal(await opened(), beforeOpen + 2, 'removing the image does not open it');
  await evaluate(`host({type:'imageAttachment',relativePath:'.dext-global/attachments/layout.mp4',name:'layout.mp4',webviewUri:'data:,'})`);
  assert.equal(await evaluate(`document.querySelector('.image-attachment-video .image-attachment-preview').textContent`), 'layout.mp4');
  await click('.image-attachment-video .image-attachment-preview');
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='openFileReference').reference`), '.dext-global/attachments/layout.mp4');
  await click('.image-attachment-video .image-attachment-remove');
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='deleteImageAttachment').relativePath`), '.dext-global/attachments/layout.mp4');
  console.log('PASS image keyboard activation and independent video preview and removal');
  await evaluate(`host({type:'planContext',sessionId:'active',status:'new'})`);
  // Annotating the same picture again must edit the block the tab already wrote
  // instead of stacking a second copy, in this session and after a restart.
  const block = (note) => `Image annotations for @.dext-global/attachments/shot.png (pixel coordinates, origin top-left):\n1. region (160,160)-(480,400): ${note}`;
  await evaluate(`host({type:'insertAnnotations',text:${JSON.stringify(block('first'))}})`);
  await settle();
  await evaluate(`host({type:'insertAnnotations',text:${JSON.stringify(block('second'))},previous:${JSON.stringify(block('first'))}})`);
  const annotated = await evaluate(`window.dispatchEvent(new Event('pagehide'));
    sent.findLast(m=>m.type==='composerDraft')?.source`);
  assert.equal(annotated.split("Image annotations for @").length - 1, 1, `re-inserting edits the block in place: ${annotated}`);
  assert.match(annotated, /: second$/m);
  console.log('PASS re-annotating replaces the block in Input');
  // The composer collapses to its toolbar row so the output can own the height.
  const expandedHeight = (await bounds()).input.height;
  await evaluate(`document.getElementById('composer-collapse').click()`);
  await settle();
  assert.deepEqual(await evaluate(`(() => {
    const panel=document.getElementById('input-shell');
    return {height:panel.getBoundingClientRect().height,overflow:getComputedStyle(panel).overflow};
  })()`), { height: 0, overflow: 'hidden' }, 'collapsed composer clips the editor away');
  assert.equal(await evaluate(`document.getElementById('composer-collapse').getAttribute('aria-expanded')`), 'false');
  const collapsed = await bounds();
  assert.ok(collapsed.input.height < expandedHeight - 40, `collapsed composer returns the editor height to the output: ${expandedHeight} -> ${collapsed.input.height}`);
  assert.ok(collapsed.actions.bottom <= collapsed.body.bottom + 1, `collapsed footer stays inside the input body: ${JSON.stringify(collapsed)}`);
  assert.ok(collapsed.sendVisible, 'Send stays clickable while collapsed');
  const collapsedShot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'collapsed-composer.png'), Buffer.from(collapsedShot.data, 'base64'));
  await evaluate(`document.getElementById('composer-collapse').click()`);
  await settle();
  assert.equal(Math.round((await bounds()).input.height), Math.round(expandedHeight), 'expanding restores the input height');
  assert.equal(await evaluate(`Boolean(document.activeElement?.closest('#code-editor'))`), true, 'expanding focuses the editor');
  console.log('PASS Collapsing the composer gives the editor height back to the output');
  console.log('PASS Plan attachments and layout state');

  await evaluate(`window.menuState={...routedSkillsState,skills:[],agentSelection:selection,agentProfiles:[
    {id:'codex',provider:'codex',label:'Codex CLI',command:'codex',models:['test-model','other-model'],
      modelOptions:[
        {id:'test-model',label:'Current model',group:'Primary',reasoningEfforts:['low'],speedTiers:[],serviceTiers:[]},
        {id:'other-model',label:'Other model',group:'Secondary',defaultReasoningEffort:'low',reasoningEfforts:['low','medium','high'],speedTiers:[],serviceTiers:[]}
      ]}
  ]};host({type:'state',state:menuState});`);
  assert.deepEqual(await visiblePackControls(), [], 'both controls disappear when neither catalog has packs');
  await evaluate(`document.getElementById('model-control').click();`);
  await settle();
  assert.equal(await evaluate(`document.activeElement.matches('#model-menu > button.composer-menu-category')`), true);
  await key('ArrowRight', 39);
  assert.equal(await evaluate(`document.activeElement.textContent`), 'Current model');
  assert.deepEqual(await evaluate(`[...document.querySelector('#model-submenu').children].map(child=>[
    child.textContent,child.getAttribute('role'),child.getAttribute('aria-checked')
  ])`), [['Model',null,null],['Primary',null,null],['Current model','menuitemradio','true'],['Secondary',null,null],['Other model','menuitemradio','false']]);
  await key('ArrowLeft', 37);
  assert.equal(await evaluate(`document.getElementById('model-submenu').hidden&&document.activeElement.matches('#model-menu > button:first-child')`), true);
  await key('ArrowRight', 39);
  await key('ArrowDown', 40);
  assert.equal(await evaluate(`document.activeElement.textContent`), 'Other model');
  await key('Enter', 13);
  const modelSelection = await evaluate(`sent.findLast(m=>m.type==='agentSelection').selection`);
  assert.equal(modelSelection.model, 'other-model');
  assert.equal(modelSelection.reasoningEffort, '', 'Changing Codex models leaves reasoning under CLI control');
  for (const [defaults, label] of [[{reasoningEffort:'high'}, 'High'], [{reasoningEffort:'medium'}, 'Medium'], [{}, 'Low']]) {
    await evaluate(`host({type:'state',state:{...menuState,agentSelection:${JSON.stringify(modelSelection)},
      agentProfiles:[{...menuState.agentProfiles[0],defaults:${JSON.stringify(defaults)}}]}})`);
    assert.equal(await evaluate(`document.getElementById('model-control-value').textContent`), 'Other model ' + label);
  }
  await evaluate(`host({type:'state',state:menuState})`);

  const boxes = () => evaluate(`(() => {
    const rect=selector=>{const {left,right,top,bottom,width,height}=document.querySelector(selector).getBoundingClientRect();return {left,right,top,bottom,width,height};};
    return {viewport:innerWidth,shell:rect('.app-shell'),parent:rect('#model-menu'),sub:rect('#model-submenu'),
      hit:(()=>{const r=rect('#model-submenu');return Boolean(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('#model-submenu'));})()};
  })()`);
  const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= 1, `${message}: ${actual} vs ${expected}`);
  const probeAnchor = process.argv.includes('--probe-anchor');
  const anchorRules = `
    #model-menu { anchor-name: --dext-model-menu; }
    #model-submenu {
      position: fixed;
      position-anchor: --dext-model-menu;
      position-try-fallbacks: --dext-model-left, --dext-model-above;
      inset: auto auto anchor(bottom) calc(anchor(right) + 4px);
      width: min(216px, calc(100% - 24px));
      max-height: 310px;
      margin: 0 8px 0 0;
    }
    @position-try --dext-model-left {
      inset: auto calc(anchor(left) + 4px) anchor(bottom) auto;
      margin: 0 0 0 8px;
    }
    @position-try --dext-model-above {
      inset: 8px auto calc(anchor(top) + 4px) anchor(left);
      align-self: end;
      max-height: stretch;
      margin: 0;
    }`;
  const browserVersion = probeAnchor ? (await send('Browser.getVersion')).product : '';
  const scenarios = [
    ['right', 940, 520, 80], ['left', 1680, 520, 960], ['above', 660, 520, 222],
    ...(probeAnchor ? [['right', 940, 280, 80, true, true]] : []), ['above', 320, 340, 40, true]
  ];
  for (const [side, width, height, offset, longMenu, probeOnly] of scenarios) {
    if (longMenu) await evaluate(`host({type:'state',state:{...menuState,agentProfiles:[{...menuState.agentProfiles[0],
      models:[...menuState.agentProfiles[0].models,...Array.from({length:28},(_,i)=>'Long menu candidate '+i)]
    }]}})`);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const resized = `innerWidth===${width}&&innerHeight===${height}&&document.getElementById('composer-controls').classList.contains('is-compact')===${width === 320}`;
    for (let attempt = 0; attempt < 30 && !(await evaluate(resized)); attempt++) await settle();
    assert.equal(await evaluate(resized), true, side + ' viewport and composer have resized');
    await settle();
    await evaluate(`(() => {
      const menu=document.getElementById('model-menu');
      const controls=document.getElementById('composer-controls');
      menu.parentElement.style.left='';
      const control=document.getElementById('model-control');
      if(controls.classList.contains('is-compact')&&!controls.classList.contains('show-extra'))document.getElementById('composer-more').click();
      control.click();
      const column=menu.closest('.app-shell').getBoundingClientRect();
      menu.parentElement.style.left=(column.left+${offset}-menu.getBoundingClientRect().left)+'px';
    })()`);
    await settle();
    if (width === 320) {
      const compact = await evaluate(`(() => {
        const box=selector=>{const {left,right,top,bottom}=document.querySelector(selector).getBoundingClientRect();return {left,right,top,bottom};};
        return {panel:box('#composer-extras'),more:box('#composer-more'),shell:box('.app-shell')};
      })()`);
      near(compact.panel.right, compact.more.right, 'compact popover aligns with the ... trigger');
      assert.ok(compact.panel.bottom < compact.more.top, `compact popover opens above the trigger: ${JSON.stringify(compact)}`);
      assert.ok(compact.panel.left >= compact.shell.left + 7 && compact.panel.right <= compact.shell.right - 7,
        `compact popover stays inside the column: ${JSON.stringify(compact)}`);
    }
    await key('ArrowRight', 39);
    const { viewport, shell, parent, sub, hit } = await boxes();
    near(sub.width, Math.min(216, shell.width - 24), side + ' width');
    if (!probeOnly) assert.ok(sub.left >= shell.left + 7 && sub.right <= shell.right - 7 && sub.top >= shell.top + 7 && hit,
      `${side} submenu fits inside the actual clipping column at ${width}x${height}: ${JSON.stringify({ shell, parent, sub, hit })}`);
    if (side === 'right') near(sub.left, parent.right + 4, 'right gap');
    if (side === 'left') {
      assert.ok(viewport - parent.right >= 228 && shell.right - parent.right < 228, 'the viewport alone would incorrectly allow a right submenu');
      near(sub.right, parent.left - 4, 'left gap');
    }
    if (side === 'above') {
      near(sub.bottom, parent.top - 4, 'above gap');
      near(sub.left, parent.left, 'above alignment');
    }
    if (longMenu && !probeOnly) {
      assert.equal(await evaluate(`(() => {
        const menu=document.getElementById('model-submenu');
        menu.scrollTop=48;
        return menu.scrollTop>0;
      })()`), true, 'a height-clamped submenu scrolls');
      await send('Emulation.setDeviceMetricsOverride', { width, height: height + 40, deviceScaleFactor: 1, mobile: false });
      for (let attempt = 0; attempt < 30 && await evaluate('innerHeight') !== height + 40; attempt++) await settle();
      await settle();
      const resizedBoxes = await boxes();
      assert.ok(resizedBoxes.sub.height > sub.height && resizedBoxes.sub.top >= resizedBoxes.shell.top + 7,
        `open submenu resizes inside the column: ${JSON.stringify({ before: sub, after: resizedBoxes })}`);
    }
    if (probeAnchor) {
      const baseline = (await boxes()).sub;
      const submenuInline = await evaluate(`document.getElementById('model-submenu').getAttribute('style')`);
      const supported = await evaluate(`CSS.supports('anchor-name: --test')&&CSS.supports('position-try-fallbacks: --test')`);
      await evaluate(`(() => {
        const style=document.createElement('style');
        style.id='anchor-probe';style.textContent=${JSON.stringify(anchorRules)};document.head.append(style);
        const submenu=document.getElementById('model-submenu');
        submenu.style.left='';submenu.style.maxHeight='';
      })()`);
      for (const containment of ['viewport', 'column']) {
        if (containment === 'column') await evaluate(`document.getElementById('anchor-probe').textContent+=' .app-shell { contain: layout; }';`);
        await settle();
        const candidate = await boxes();
        const equivalent = candidate.hit && ['left', 'right', 'top', 'bottom'].every(edge => Math.abs(candidate.sub[edge] - baseline[edge]) <= 1);
        console.log(`CSS anchor ${side}/${width}x${height} ${containment} ${JSON.stringify({ browserVersion, supported, equivalent, baseline, candidate: candidate.sub, hit: candidate.hit })}`);
      }
      await evaluate(`document.getElementById('anchor-probe').remove();document.getElementById('model-submenu').setAttribute('style',${JSON.stringify(submenuInline)});`);
    }
    await key('Escape', 27);
    assert.equal(await evaluate(`document.getElementById('model-menu').hidden&&document.getElementById('model-submenu').hidden&&document.activeElement.id===(
      document.getElementById('composer-controls').classList.contains('is-compact')?'composer-more':'model-control')`), true);
  }
  await evaluate(`document.getElementById('model-menu').parentElement.style.left='';host({type:'state',state:{...menuState,
    agentSelection:{...selection,model:''},agentProfiles:[{...menuState.agentProfiles[0],models:[],modelOptions:[]}]}});document.getElementById('model-control').click();`);
  assert.equal(await evaluate(`document.querySelector('#model-menu .composer-menu-empty').textContent`), 'No models are available for this Agent.');
  console.log('PASS menu structure, disabled and selected items, parent and child focus, and right/left/above clipping geometry');

  await key('Escape', 27);
  await send('Emulation.setDeviceMetricsOverride', { width: 380, height: 620, deviceScaleFactor: 1, mobile: false });
  const review = '```dext-review after src/diffComments.ts#L102,1-L104,4 (turn t1)\nconst first = 1;\n```\n 这个改动什么意思';
  const otherReview = '```dext-review before src/view.ts#L9,1-L9,10\nconst other = 2;\n```\n 保留这个判断';
  await evaluate(`window.draftMessagesBeforeReview=sent.filter(m=>m.type==='composerDraft').length;
    host({type:'setInput',source:'已有内容'});
    host({type:'insertReview',text:${JSON.stringify(review)}});
    host({type:'insertReview',text:${JSON.stringify(otherReview)}})`);
  await settle();
  const reviewSource = ['已有内容',review,otherReview].join('\n');
  const savedReview = `sent.findLast(m=>m.type==='composerDraft')?.source === ${JSON.stringify(reviewSource)}`;
  for (let attempt = 0; attempt < 30 && !(await evaluate(savedReview)); attempt++) await settle();
  assert.equal(await evaluate(savedReview), true, 'the host gets the latest review draft');
  assert.equal(await evaluate(`sent.filter(m=>m.type==='composerDraft').length-draftMessagesBeforeReview`), 1,
    'consecutive edits in one turn of the event loop share a draft message');
  assert.equal(await evaluate(`document.querySelectorAll('#code-editor .dext-ref-chip').length`), 2);
  const preview = await evaluate(`document.querySelector('#code-editor .view-lines').textContent`);
  assert.match(preview, /102-104\s+\(after\).*9\s+\(before\)/s);
  assert.match(preview, /已有内容.*\s这个改动什么意思.*\s保留这个判断/s);
  assert.doesNotMatch(preview, /first =|other =|dext-review|attachments\/review-|Please address/);
  const reviewShot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'diff-reviews.png'), Buffer.from(reviewShot.data, 'base64'));
  console.log('PASS repeat Add to Input keeps inline review chips and editable comments');
  await evaluate(`host({type:'state',state:layoutState});
    window.running={type:'executing',value:true,sessionId:'active',turnId:'live',mode:'plan',source:'initial'};
    host(running);window.draft=source=>host({type:'setInput',source}); draft('first');`);
  await settle();
  await key('Enter', 13);
  await evaluate(`draft('second')`);
  await key('Enter', 13);
  const labels = () => evaluate(`[...document.querySelectorAll('.queued-turn-label')].map(el=>el.textContent)`);
  assert.deepEqual(await labels(), ['Queued · 2', 'first', 'second']);
  assert.equal(await evaluate(`document.querySelector('#steer, .queued-steer') === null`), true);
  const toggleSteer = async available => {
    await evaluate(`host({type:'steering',sessionId:'active',turnId:'live',available:${available}})`);
    await settle();
  };
  const assertSteerFits = async label => {
    const baseline = await bounds();
    await toggleSteer(true);
    const visible = await bounds();
    fits(visible, label);
    assert.deepEqual(visible.editor, baseline.editor, label + ' keeps the editor in place');
    assert.deepEqual(visible.attachments, baseline.attachments, label + ' keeps the attachment strip in place');
    assert.equal(await evaluate(`[...document.querySelectorAll('.queued-steer')].every(button=>{
      const r=button.getBoundingClientRect();
      const edit=button.closest('.queued-message').querySelector('[title="Edit queued message"]').getBoundingClientRect();
      return button.textContent==='' && button.querySelector('.codicon-reply')
        && button.title==='Steer the running turn' && button.getAttribute('aria-label')===button.title
        && r.width===edit.width && r.height===edit.height
        && r.bottom<=document.querySelector('#code-editor').getBoundingClientRect().top
        && button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    })`), true, label + ' keeps Steer clickable above the composer');
    assert.equal(await evaluate(`document.querySelectorAll('.queued-steer').length`), 2);
    await toggleSteer(false);
  };
  await assertSteerFits('Queue without attachment');
  assert.equal(await evaluate(`!!document.querySelector('.queued-tools [title="Withdraw queued message"][data-destructive] > .codicon-trash[aria-hidden=true]')`), true);
  await toggleSteer(true);
  const visibleActions = () => evaluate(`[...document.querySelectorAll('.queued-message')].map(row=>
    [...row.querySelectorAll('button')].filter(button=>button.checkVisibility({opacityProperty:true})).length)`);
  const firstLabel = () => evaluate(`document.querySelector('.queued-message .queued-turn-label').getBoundingClientRect().toJSON()`);
  const labelBeforeHover = await firstLabel();
  assert.deepEqual(await visibleActions(), [0, 0], 'Queue actions stay hidden at rest');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: labelBeforeHover.x + 2, y: labelBeforeHover.y + 2 });
  await settle();
  assert.deepEqual(await visibleActions(), [3, 0], 'Only the hovered message shows Steer, Edit and Withdraw');
  assert.deepEqual(await firstLabel(), labelBeforeHover, 'Revealing actions keeps the message in place');
  await evaluate(`document.documentElement.style.setProperty('--vscode-errorForeground','#ff4444')`);
  for (const label of ['Withdraw queued message', 'Clear queue']) {
    const selector = `#queued-turn [title="${label}"]`;
    const color = () => evaluate(`getComputedStyle(document.querySelector('${selector}')).color`);
    assert.notEqual(await color(), 'rgb(255, 68, 68)', label + ' at rest');
    const point = await evaluate(`{
      const box = document.querySelector('${selector}').getBoundingClientRect();
      ({x:box.x+box.width/2,y:box.y+box.height/2});
    }`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await settle();
    assert.equal(await color(), 'rgb(255, 68, 68)', label + ' on hover');
  }
  await evaluate(`document.documentElement.style.removeProperty('--vscode-errorForeground')`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await settle();
  assert.deepEqual(await visibleActions(), [0, 0], 'Leaving the row hides all three actions');
  await evaluate(`document.querySelector('#queued-turn [title="Clear queue"]').focus()`);
  await key('Tab', 9);
  assert.deepEqual(await visibleActions(), [3, 0], 'Keyboard focus reveals the same actions');
  await toggleSteer(false);
  await attachImage();
  for (const [width, height] of [[320, 360], [570, 360], [900, 620]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await settle();
    await assertSteerFits('Queue with attachment at ' + width);
  }
  await evaluate(`document.querySelector('.image-attachment-remove').click(); draft('third')`);
  await key('Enter', 13);
  await toggleSteer(true);
  await evaluate(`draft('third');document.querySelectorAll('.queued-steer')[2].click()`);
  await settle();
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='steer').source`), 'third');
  assert.equal(await evaluate(`document.querySelectorAll('.queued-steer:disabled').length`), 3);
  assert.equal(await evaluate(`document.querySelectorAll('.queued-steer')[2].getAttribute('aria-busy')`), 'true');
  await evaluate(`host({type:'steerResult',sessionId:'active',turnId:'live',error:'refused'})`);
  assert.deepEqual(await labels(), ['Queue paused · 3','first','second','third']);
  assert.equal(await evaluate(`document.querySelector('.queued-error').textContent`), 'refused');
  await evaluate(`document.querySelectorAll('.queued-steer')[2].click();
    host({type:'steerResult',sessionId:'active',turnId:'live'})`);
  await settle();
  assert.deepEqual(await labels(), ['Queue paused · 2','first','second']);
  assert.equal(await evaluate(`document.querySelector('#code-editor .view-lines').textContent.trim()`), 'third');
  await evaluate(`{
    document.querySelector('[title="Resume queue"]').click();
    const rows=document.querySelectorAll('.queued-message'), dataTransfer=new DataTransfer();
    rows[1].dispatchEvent(new DragEvent('dragstart',{dataTransfer,bubbles:true}));
    rows[0].dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
  }`);
  assert.deepEqual(await labels(), ['Queued · 2','second','first']);
  await evaluate(`draft('check @problems');host({type:'focusInput'})`);
  await settle();
  const modifiers = await evaluate(`navigator.platform.startsWith('Mac') ? 12 : 10`);
  for (const type of ['keyDown','keyUp']) {
    await send('Input.dispatchKeyEvent', {type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers});
  }
  await settle();
  const instruction = await evaluate(`sent.findLast(m=>m.type==='steer')`);
  assert.equal(instruction.turnId, 'live');
  assert.equal(instruction.source, 'check @problems');
  assert.equal(await evaluate(`document.querySelectorAll('.queued-steer:disabled').length`), 2);
  await evaluate(`host({type:'steerResult',sessionId:'active',turnId:'live'});
    host({...running,value:false})`);
  await settle();
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='executeInput')?.source`), 'second');
  await evaluate(`host({...running,turnId:'next',source:'second',queued:true});
    host({type:'executionFailed',sessionId:'active',turnId:'next',message:'failed'});
    host({...running,turnId:'next',value:false})`);
  assert.equal(await evaluate(`document.querySelector('.queued-turn-label').textContent`), 'Queue paused · 1');
  await evaluate(`document.querySelector('[title="Edit queued message"]').click();
    document.querySelector('#queued-turn [title=Save]').click()`);
  assert.deepEqual(await labels(), ['Queue paused · 1', 'first'], 'saving preserves an execution failure pause');
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='executeInput')?.source`), 'second');
  await evaluate(`document.querySelector('[title="Resume queue"]').click()`);
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='executeInput')?.source`), 'first');
  console.log('PASS queued messages, literal draft text, steering acknowledgement and failure pause');
  await evaluate(`host({...running,turnId:'edit',source:'first',queued:true,canSteer:true});draft('edit me')`);
  await key('Enter', 13);
  await evaluate(`draft('main');document.querySelector('[title="Edit queued message"]').click();
    window.queueField=document.querySelector('#queued-turn .interaction-reference-field');
    window.addToDext=expression=>{
      document.activeElement.blur();
      host({type:'insertFileReferences',expressions:[expression]});
      host({type:'focusInput'});
    };
    window.pastePicture=async field=>{
      const data=new DataTransfer(), offset=sent.length;
      data.items.add(new File(['image'],'test.png',{type:'image/png'}));
      field.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
      const deadline=performance.now()+3000;
      while(performance.now()<deadline){
        const request=sent.slice(offset).find(m=>m.type==='pasteImage');
        if(request) return request.requestId;
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
    };
    window.imageReply=requestId=>host({type:'imageAttachment',requestId,relativePath:'.dext-global/attachments/0123456789abcdef01234567.png',webviewUri:'data:,',name:'test.png'});
    addToDext('@src/queue.ts#L2,1-L3,2');
    host({type:'insertReview',text:${JSON.stringify(review)}})`);
  await settle();
  assert.equal(await evaluate(`queueField.contains(document.activeElement)`),true);
  const imageRequest = await evaluate('pastePicture(queueField)');
  assert.equal(typeof imageRequest,'number');
  await evaluate(`imageReply(${imageRequest});{
    const data=new DataTransfer();
    data.setData('text/plain','source');
    queueField.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    const request=sent.findLast(m=>m.type==='clipboardRead');
    host({type:'clipboardReadResult',requestId:request.requestId,success:true,text:'source',
      codeReference:{expression:'@src/paste.ts#L1,1-L2,3',payload:'src/paste.ts#L1,1-L2,3'}});
  }`);
  await settle();
  await evaluate(`{
    const dataTransfer=new DataTransfer();
    dataTransfer.setData('text/uri-list','file:///workspace/drop.ts');
    queueField.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
    const request=sent.findLast(m=>m.type==='resolveDroppedFiles');
    if(!request.referenceOnly)throw Error('Queue drop captured by composer');
    host({type:'resolveDroppedFilesResult',requestId:request.requestId,expressions:['@src/drop.ts']});
  }`);
  await settle();
  assert.equal(await evaluate(`queueField.querySelectorAll('.dext-ref-chip').length>=4`),true);
  assert.equal(await evaluate(`document.querySelector('#code-editor .view-lines').textContent.trim()`),'main');
  assert.deepEqual(await evaluate('webviewState.pausedQueues'), ['active'], 'reloading during an edit leaves the message paused for review');
  await evaluate(`document.querySelector('#queued-turn [title=Save]').click()`);
  assert.equal((await labels())[0], 'Queued · 1', 'saving returns an active queue to normal');
  assert.deepEqual(await evaluate('webviewState.pausedQueues'), [], 'saving clears the edit pause from stored state');
  assert.equal(await evaluate(`sent.findLast(m=>m.type==='executeInput')?.source`), 'first', 'the queue waits for the running turn');
  await evaluate(`document.querySelector('#queued-turn .queued-steer').click()`);
  const edited = await evaluate(`sent.findLast(m=>m.type==='steer').source`);
  assert.ok(edited.includes(review), edited);
  for (const text of ['edit me','@src/queue.ts#L2,1-L3,2','@src/paste.ts#L1,1-L2,3','@src/drop.ts','@.dext-global/attachments/0123456789abcdef01234567.png']) {
    assert.ok(edited.includes(text), edited);
  }
  await evaluate(`host({type:'steerResult',sessionId:'active',turnId:'edit'});
    host({type:'agentEvent',sessionId:'active',event:{phase:'input',text:'',userInput:{
      id:'answer',blocking:true,status:'waiting',questions:[
        {id:'plain',question:'Details',options:[]},
        {id:'choice',question:'Choice',options:[{label:'Default'}]}
      ]}}})`);
  await settle();
  await evaluate(`{
    const [plain,choice]=document.querySelectorAll('.agent-input-card .interaction-reference-field');
    plain.querySelector('textarea').focus();addToDext('@src/details.ts');
    choice.closest('.interaction-options').querySelector('input[type=radio]').click();
    choice.querySelector('textarea').focus();addToDext('@src/choice.ts#L1,1-L4,1');
    window.answerField=choice;
  }`);
  const answerImage = await evaluate('pastePicture(answerField)');
  assert.equal(typeof answerImage,'number');
  await evaluate(`imageReply(${answerImage})`);
  await settle();
  assert.equal(await evaluate(`answerField.querySelectorAll('.dext-ref-chip').length>=2`),true);
  await evaluate(`answerField.closest('form').requestSubmit()`);
  const answers = await evaluate(`sent.findLast(m=>m.type==='agentInputResponse').answers`);
  assert.deepEqual(answers.plain.answers,['@src/details.ts']);
  assert.equal(answers.choice.answers.length,1);
  assert.ok(answers.choice.answers[0].includes('@src/choice.ts#L1,1-L4,1'));
  assert.ok(answers.choice.answers[0].includes('@.dext-global/attachments/0123456789abcdef01234567.png'));
  assert.equal(await evaluate(`document.querySelector('#code-editor .view-lines').textContent.trim()`),'main');
  await evaluate(`addToDext('@src/main.ts')`);
  await settle();
  assert.equal(await evaluate(`!!document.querySelector('#code-editor .dext-ref-chip')`),true);
  await evaluate(`draft('keep queued')`);
  await key('Enter',13);
  await evaluate(`draft('keep draft');document.querySelector('[title="Edit queued message"]').click();
    window.cancelField=document.querySelector('#queued-turn .interaction-reference-field')`);
  const cancelledImage = await evaluate('pastePicture(cancelField)');
  assert.equal(typeof cancelledImage,'number');
  await evaluate(`document.querySelector('#code-editor textarea').focus();
    addToDext('@src/back.ts');document.querySelector('#queued-turn [title=Cancel]').click();
    imageReply(${cancelledImage})`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('.queued-message .queued-turn-label').textContent`),'keep queued');
  assert.deepEqual(await labels(), ['Queued · 1', 'keep queued'], 'cancelling restores the queue and original text');
  assert.equal(await evaluate(`document.querySelector('#code-editor .dext-ref-chip').textContent.includes('back.ts')`),true);
  assert.equal(await evaluate(`document.querySelector('#attachment-bar .image-attachment')===null`),true);
  console.log('PASS queued edits, plain and custom answers receive their own references and attachments');

  const messageBorders = () => evaluate(`[...document.querySelectorAll('.queued-message')].map(row=>getComputedStyle(row).borderTopWidth)`);
  assert.deepEqual(await messageBorders(), ['0px']);
  await evaluate(`draft('@.dext-global/attachments/0123456789abcdef01234567.png Check the attached screenshot and the wrapping in the queue.')`);
  await key('Enter', 13);
  for (const width of [320, 820]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 620, deviceScaleFactor: 1, mobile: false });
    await settle();
    assert.deepEqual(await messageBorders(), ['0px', '1px']);
    assert.equal(await evaluate(`{
      const [first,second]=document.querySelectorAll('.queued-message');
      const label=row=>row.querySelector('.queued-turn-label').getBoundingClientRect();
      const line=second.getBoundingClientRect().top;
      const chip=second.querySelector('.attachment-chip').getBoundingClientRect();
      (line-label(first).bottom>=4 && label(second).top-line>=4 && chip.right<=label(second).right+1
        && second.getBoundingClientRect().bottom<=document.querySelector('#queued-turn').getBoundingClientRect().bottom)
    }`), true, 'the two previews have space on both sides of the divider at ' + width);
  }
  console.log('PASS adjacent queued messages are separated, including a wrapped attachment preview');

  await evaluate(`draft('original');window.composer=document.querySelector('#code-editor')`);
  const oldPaste = await evaluate('pastePicture(composer)');
  assert.equal(typeof oldPaste,'number');
  await evaluate(`draft('replacement');imageReply(${oldPaste})`);
  await settle();
  assert.equal(await evaluate(`composer.querySelector('.view-lines').textContent.trim()`),'replacement');
  assert.equal(await evaluate(`document.querySelector('#attachment-bar .image-attachment')`),null);

  const mainPaste = await evaluate('pastePicture(composer)');
  await evaluate(`document.querySelector('[title="Edit queued message"]').click();
    window.otherField=document.querySelector('#queued-turn .interaction-reference-field')`);
  const otherPaste = await evaluate('pastePicture(otherField)');
  assert.notEqual(mainPaste,otherPaste);
  await evaluate(`host({type:'attachmentFailed',requestId:${otherPaste},message:'Attachment too large'})`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('#input-error-message').textContent`),'Attachment too large');
  await evaluate(`imageReply(${mainPaste})`);
  await settle();
  assert.equal(await evaluate(`!!document.querySelector('#attachment-bar .image-attachment') && !!composer.querySelector('.dext-ref-chip')`),true);
  assert.equal(await evaluate(`otherField.contains(document.activeElement) && !otherField.querySelector('.dext-ref-chip')`),true);
  console.log('PASS each paste belongs to its original editor and draft even after a different upload fails');

  await evaluate(`window.timing={agentMs:2000,toolMs:5000,localMs:100,waitingMs:900,firstTextMs:500,model:'fixture',
      agentCalls:2,startupMs:200,firstResponseMs:330,finalAnswerMs:480,
      local:{initialization:10,script:25,skills:20,result:15,changes:30},waits:{input:700,approval:200},
      tools:{peak:2,groups:{command:{calls:3,ms:4300},mcp:{calls:1,ms:1700}},
        slowest:[{label:'npm run check '+ 'long'.repeat(20),ms:2700},{label:'lookup',ms:1700}]}};
    host({type:'turnTiming',sessionId:'active',turnId:'edit',timing});
    host({type:'agentEvent',sessionId:'active',event:{phase:'status',text:'',usage:{
    inputTokens:1200,outputTokens:34,cachedInputTokens:890,contextTokens:1000,contextWindowTokens:4000}}});`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('.turn-metrics summary')?.textContent.includes('25% context')`),true);
  await evaluate(`document.querySelector('.turn-metrics summary').click();
    document.querySelectorAll('.metric-category > summary').forEach(summary=>summary.click());
    document.querySelector('[data-metric="tool"] summary').focus();
    host({type:'turnTiming',sessionId:'active',turnId:'edit',timing:{...timing,agentMs:2100}});
    host({type:'turnTiming',sessionId:'active',turnId:'old',timing:{...timing,agentMs:10000}});`);
  assert.equal(await evaluate(`document.querySelector('.turn-metrics summary').textContent.includes('8.1s')`),true);
  assert.equal(await evaluate(`document.querySelector('[data-metric="agent"][open]').textContent.includes('Agent calls')`),true);
  assert.equal(await evaluate(`document.activeElement.matches('[data-metric="tool"][open] summary')`),true);
  await evaluate(`window.beforeEditDispatches=sent.filter(m=>m.type==='executeInput').length;
    host({type:'executing',sessionId:'active',value:false,turnId:'edit',timing})`);
  assert.equal(await evaluate(`document.activeElement.matches('.turn-footer .turn-metrics[open] [data-metric="tool"] summary')`),true);
  assert.equal(await evaluate(`document.querySelectorAll('.metric-category[open]').length`),4);
  assert.equal(await evaluate(`sent.filter(m=>m.type==='executeInput').length-beforeEditDispatches`), 0, 'idle queue waits for the editor');
  await evaluate(`otherField.querySelector('textarea').focus();addToDext('@src/saved.ts');
    document.querySelector('#queued-turn [title=Save]').click()`);
  assert.deepEqual(await evaluate(`sent.filter(m=>m.type==='executeInput').slice(beforeEditDispatches).map(m=>[m.sessionId,m.source])`),
    [['active', '@src/saved.ts keep queued']], 'saving an idle queue dispatches the edited message once');
  for (const width of [320, 800]) {
    await send('Emulation.setDeviceMetricsOverride',{ width, height: 820, deviceScaleFactor: 1, mobile: false });
    await settle();
    assert.equal(await evaluate(`{
      const view=document.querySelector('.turn-metrics[open]');
      const panels=[...view.querySelectorAll('.metric-panel')].map(p=>p.getBoundingClientRect());
      view.textContent.includes('1,234') && view.textContent.includes('First text') &&
        view.textContent.includes('Tool execution accounts for 62.5%') && view.textContent.includes('Peak concurrency') &&
        view.textContent.includes('Permission approval') && view.textContent.includes('Change detection') &&
        ['Agent execution','Agent calls','Code initialization','Script execution','Result processing'].every(label=>view.textContent.includes(label)) &&
        view.scrollWidth <= view.clientWidth + 1 &&
        panels.length===2 && panels.every(p=>p.width>0 && p.right<=innerWidth) &&
        (panels[0].top===panels[1].top)===${width===800};
    }`),true,'Turn details fit at '+width);
  }
  console.log('PASS measured time and token details share the footer at sidebar and editor widths');

  await evaluate(`host({...running,turnId:'saved',queued:true});
    document.querySelector('#queued-turn [title="Clear queue"]').click(); draft('keep original')`);
  await key('Enter', 13);
  await evaluate(`document.querySelector('[title="Edit queued message"]').click();
    addToDext('@src/unsaved.ts');
    const sessions=['active','other'].map(id=>({id,title:id,updatedAt:1,turnCount:0,pinned:false,running:false}));
    for(const activeId of ['other','active'])host({type:'conversations',sessions,activeId,selection,hostInitiated:true});`);
  assert.deepEqual(await labels(), ['Queue paused · 1', 'keep original'], 'switching tabs mid-edit leaves the original message paused');
  assert.equal(await evaluate(`sent.filter(m=>m.type==='executeInput').length-beforeEditDispatches`), 1, 'abandoning an edit does not dispatch it');
  console.log('PASS saving resumes the queue; leaving during an edit keeps the original message paused');
});
