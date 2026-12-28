import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runLabChecks } from './monaco-ref-lab/check.mjs';

// The annotation tab is where somebody points at a detail in a screenshot, so the
// picture has to behave like a picture viewer before any mark is useful: it fits
// the window, Ctrl+wheel zooms around the pointer, and a mark stays on the pixel
// it was drawn on while the stage scrolls. This check drives the shipped bundle
// and measures the geometry instead of trusting the CSS.
await runLabChecks(async ({ send, evaluate, settle, artifacts }) => {
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 820, deviceScaleFactor: 1, mobile: false });
  // The annotator is its own Webview document: a body class, two meta tags, the
  // bytes as a data URL, and no composer bundle.
  await evaluate(`lab.production.destroy();document.querySelectorAll('link[rel="stylesheet"],style').forEach(el=>el.remove());
    document.body.className='image-page';document.body.innerHTML='';
    // The lab has no VS Code theme, so the tokens this page reads are set to their
    // Dark+ values here: without them no overlay colour resolves at all.
    for (const [name,value] of Object.entries({
      '--vscode-foreground':'#cccccc','--vscode-editor-background':'#1e1e1e','--vscode-descriptionForeground':'#9d9d9d',
      '--vscode-focusBorder':'#0078d4','--vscode-editorWarning-foreground':'#cca700','--vscode-panel-border':'#3c3c3c',
      '--vscode-widget-border':'#3c3c3c','--vscode-toolbar-hoverBackground':'#5a5d5e50','--vscode-list-hoverBackground':'#2a2d2e',
      '--vscode-button-background':'#0e639c','--vscode-button-foreground':'#ffffff','--vscode-button-border':'transparent',
      '--vscode-button-secondaryBackground':'#3a3d41','--vscode-button-secondaryForeground':'#ffffff','--vscode-errorForeground':'#f48771',
      '--vscode-inputOption-activeBackground':'#2489db', '--vscode-inputOption-activeBorder':'#2489db','--vscode-inputOption-activeForeground':'#ffffff'
    })) document.documentElement.style.setProperty(name,value);
    for (const [name,content] of [['dext-image-path','.dext/attachments/shot.png'],['dext-image-name','shot.png']]) {
      const meta=document.createElement('meta');meta.name=name;meta.content=content;document.head.append(meta);
    }
    window.acquireVsCodeApi=()=>({postMessage:m=>{(window.posted??=[]).push(structuredClone(m));if(m.type==='imageData')queueMicrotask(()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'imageDataResult',dataUrl:window.shot}})));},getState:()=>({}),setState:()=>{}});
    {
      const canvas=document.createElement('canvas');canvas.width=1600;canvas.height=1000;
      const c=canvas.getContext('2d');
      c.fillStyle='#1e1e1e';c.fillRect(0,0,1600,1000);
      c.fillStyle='#252526';c.fillRect(60,60,1480,880);
      c.fillStyle='#2d2d30';for(let row=0;row<7;row++)c.fillRect(100,120+row*110,520,36);
      c.fillStyle='#3c3c3c';c.fillRect(100,860,300,40);
      c.fillStyle='#0e639c';c.fillRect(1360,860,150,44);
      window.shot=canvas.toDataURL('image/png');
    }`);
  await evaluate(`{const style=document.createElement('style');style.textContent=${JSON.stringify(await readFile('dist/webview/main.css', 'utf8'))};document.head.append(style);}`);
  await evaluate(await readFile('dist/webview/imageAnnotator.js', 'utf8'));
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate(`(document.querySelector('.image-annotator-image')?.naturalWidth ?? 0) > 0`)) break;
    await new Promise(done => setTimeout(done, 50));
  }
  await settle();

  const geometry = () => evaluate(`{const image=document.querySelector('.image-annotator-image'),stage=document.querySelector('.image-annotator-stage');
    const i=image.getBoundingClientRect(),s=stage.getBoundingClientRect();
    ({natural:[image.naturalWidth,image.naturalHeight],image:[i.left,i.top,i.width,i.height],stage:[s.left,s.top,s.width,s.height],
      scroll:[stage.scrollLeft,stage.scrollTop],zoom:document.querySelector('.image-annotator-zoom').textContent})}`);
  const fractions = () => evaluate(`{const i=document.querySelector('.image-annotator-image').getBoundingClientRect();
    [...document.querySelectorAll('.image-annotator-mark')].map(m=>{const r=m.getBoundingClientRect();
      return [(r.left-i.left)/i.width,(r.top-i.top)/i.height,r.width/i.width]})}`);
  const labels = () => evaluate(`[...document.querySelectorAll('.image-annotator-row-label')].map(n=>n.textContent)`);
  const wheel = async (x, y, deltaY, modifiers = 0) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers });
    await settle();
  };
  const press = async ([x, y]) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await settle();
  };
  const drag = async (from, to) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from[0], y: from[1], button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to[0], y: to[1], button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to[0], y: to[1], button: 'left', clickCount: 1 });
    await settle();
  };
  const close = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected}, got ${actual}`);
  const annotationShortcut = async (redo = false) => {
    const keys = { key: redo ? 'Z' : 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: redo ? 10 : 2 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...keys });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...keys });
    await settle();
  };

  // Opening a screenshot fits it to the tab; it is the state every mark starts from.
  const fit = await geometry();
  assert.ok(fit.image[2] <= fit.stage[2] + 1 && fit.image[3] <= fit.stage[3] + 1, `the picture fits the window: ${JSON.stringify(fit)}`);
  close(Number.parseFloat(fit.zoom), (fit.image[2] / fit.natural[0]) * 100, 1.5, 'the zoom label reports the fit scale');
  console.log(`PASS fit on open ${fit.zoom}`);

  // The note pane exists before the first mark: naming it and saying how to fill
  // it is what keeps the reserved column from reading as wasted space.
  const pane = await evaluate(`{const page=document.querySelector('.image-annotator'),list=document.querySelector('.image-annotator-list'),stage=document.querySelector('.image-annotator-stage');
    ({page:page.getBoundingClientRect().width,list:list.getBoundingClientRect().width,stage:stage.getBoundingClientRect().width,
      display:getComputedStyle(list).display,head:document.querySelector('.image-annotator-list-head').textContent,
      hint:document.querySelector('.image-annotator-list-hint')?.textContent ?? ''})}`);
  assert.notEqual(pane.display, 'none', 'the note column is there before the first mark');
  assert.equal(pane.head, 'Annotations (0)', 'the empty column names itself');
  assert.ok(pane.hint.length > 0, 'the empty column says how to fill it');
  assert.ok(pane.list >= 240 && pane.stage + pane.list <= pane.page, `the stage and the note column share the page: ${JSON.stringify(pane)}`);
  console.log(`PASS an empty note column (${Math.round(pane.list)}px) is named beside a ${Math.round(pane.stage)}px stage`);
  const emptyShot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'annotator-empty.png'), Buffer.from(emptyShot.data, 'base64'));

  // Ctrl+wheel keeps the pixel under the pointer where the pointer is. Both axes
  // are checked once the picture overflows them, since a picture smaller than the
  // stage is centred and has no scroll of its own to spend on the anchor.
  const anchor = [fit.image[0] + fit.image[2] * 0.3, fit.image[1] + fit.image[3] * 0.4];
  for (let step = 0; step < 4; step++) await wheel(anchor[0], anchor[1], -120, 2);
  const zoomed = await geometry();
  assert.ok(zoomed.image[2] > fit.image[2] * 1.3, `Ctrl+wheel zooms in: ${fit.image[2]} -> ${zoomed.image[2]}`);
  assert.ok(zoomed.image[2] > zoomed.stage[2] && zoomed.image[3] > zoomed.stage[3], 'the zoomed picture overflows both axes');
  // From here the picture can spend its scroll on the anchor, so the pixel under
  // the pointer must not move at all.
  const held = [zoomed.image[0] + zoomed.image[2] * 0.42, zoomed.image[1] + zoomed.image[3] * 0.31];
  await wheel(held[0], held[1], -120, 2);
  const heldAfter = await geometry();
  close((held[0] - heldAfter.image[0]) / heldAfter.image[2], (held[0] - zoomed.image[0]) / zoomed.image[2], 0.01, 'the pointer keeps its horizontal pixel');
  close((held[1] - heldAfter.image[1]) / heldAfter.image[3], (held[1] - zoomed.image[1]) / zoomed.image[3], 0.01, 'the pointer keeps its vertical pixel');
  close((anchor[0] - zoomed.image[0]) / zoomed.image[2], (anchor[0] - fit.image[0]) / fit.image[2], 0.02, 'the pointer roughly keeps its horizontal pixel through a whole gesture');
  console.log(`PASS Ctrl+wheel zooms around the pointer ${fit.zoom} -> ${zoomed.zoom}`);

  // A plain wheel is the stage's own pan, not a second zoom.
  const beforePan = await geometry();
  await wheel(beforePan.stage[0] + beforePan.stage[2] / 2, beforePan.stage[1] + beforePan.stage[3] / 2, 120);
  const panned = await geometry();
  assert.ok(panned.scroll[1] > beforePan.scroll[1], `a plain wheel scrolls the picture: ${beforePan.scroll[1]} -> ${panned.scroll[1]}`);
  assert.equal(panned.zoom, beforePan.zoom, 'a plain wheel leaves the zoom alone');
  console.log(`PASS plain wheel pans to ${panned.scroll.join(',')}`);

  // Draw a box over a block: it records the image pixels the pointer covered.
  const view = await geometry();
  const from = [view.stage[0] + view.stage[2] * 0.35, view.stage[1] + view.stage[3] * 0.35];
  await drag(from, [from[0] + 120, from[1] + 80]);
  assert.equal(await evaluate(`document.querySelectorAll('.image-annotator-mark').length`), 1, 'the drag creates one mark');
  assert.equal(await evaluate(`Boolean(document.querySelector('.image-annotator-list-hint'))`), false, 'the first mark replaces the hint');
  const [mark] = await fractions();
  const firstLabel = (await labels())[0];
  // The host is the only thing that outlives this tab, so every mark has to reach it.
  const saved = await evaluate(`(window.posted??[]).filter(m=>m.type==='saveAnnotations').at(-1)?.marks ?? []`);
  assert.equal(saved.length, 1, 'the tab hands its marks to the host');
  const recorded = /at (\d+),(\d+)/.exec(firstLabel)?.slice(1).map(Number) ?? [];
  const expected = [(from[0] - view.image[0]) / view.image[2] * view.natural[0], (from[1] - view.image[1]) / view.image[3] * view.natural[1]];
  close(recorded[0], expected[0], 2, `the mark records image pixels: ${firstLabel} vs ${expected.join(',')}`);
  close(recorded[1], expected[1], 2, `the mark records image pixels: ${firstLabel} vs ${expected.join(',')}`);
  // The number is a chip outside the box, so it cannot be read as part of the shot.
  const badge = await evaluate(`{const mark=document.querySelector('.image-annotator-region').getBoundingClientRect();
    const chip=document.querySelector('.image-annotator-region .image-annotator-index').getBoundingClientRect();
    ({outside:chip.bottom<=mark.top+0.5,visible:chip.width>0,text:document.querySelector('.image-annotator-index').textContent})}`);
  assert.ok(badge.outside, `the number sits above the box, not inside the screenshot: ${JSON.stringify(badge)}`);
  assert.equal(badge.text, '1');
  // The row repeats the chip and gives the note the whole column, not a sliver beside a label.
  const row = await evaluate(`{const r=document.querySelector('.image-annotator-row');
    ({head:document.querySelector('.image-annotator-list-head').textContent,chip:r.querySelector('.image-annotator-index').textContent,
      note:Math.round(r.querySelector('textarea').getBoundingClientRect().width),list:Math.round(r.getBoundingClientRect().width)})}`);
  assert.equal(row.chip, '1', 'the row carries the same chip as its box');
  assert.match(row.head, /^Annotations \(\d+\)$/, `the list names itself and counts: ${row.head}`);
  assert.ok(row.note > row.list * 0.9, `the note field spans the column: ${row.note} of ${row.list}`);
  console.log(`PASS mark ${firstLabel} with its number outside the box`);

  // Marks are placed in content space, so scrolling must not peel them off their pixels.
  await evaluate(`{const stage=document.querySelector('.image-annotator-stage');stage.scrollLeft+=70;stage.scrollTop+=50;}`);
  await settle();
  const afterScroll = await fractions();
  close(afterScroll[0][0], mark[0], 0.002, 'the mark keeps its horizontal pixel while scrolling');
  close(afterScroll[0][1], mark[1], 0.002, 'the mark keeps its vertical pixel while scrolling');
  assert.deepEqual(await labels(), [firstLabel], 'scrolling records no new coordinates');
  console.log('PASS marks stay on their pixels while the stage scrolls');

  // Pressing a mark goes back to its note instead of drawing a second box over it.
  const centre = await evaluate(`{const r=document.querySelector('.image-annotator-mark').getBoundingClientRect();[r.left+r.width/2,r.top+r.height/2]}`);
  await press(centre);
  assert.equal(await evaluate(`document.querySelectorAll('.image-annotator-mark').length`), 1, 'a press on a mark draws nothing');
  assert.equal(await evaluate(`document.activeElement===document.querySelector('.image-annotator-row textarea')`), true, 'a press on a mark focuses its note');
  console.log('PASS pressing a mark focuses its note');

  const noteBox = () => evaluate(`{const n=document.querySelector('.image-annotator-row textarea'),r=n.getBoundingClientRect();
    ({value:n.value,height:Math.round(r.height),scrolls:n.scrollHeight>n.clientHeight+1})}`);
  // The first Process key precedes compositionstart and the last keyup follows
  // compositionend. Neither should reach VS Code's window shortcut handler.
  await evaluate(`window.noteKeys=[];
    for (const type of ['keydown','keyup']) window.addEventListener(type,e=>noteKeys.push(e.key));`);
  const emptyNote = await noteBox();
  const pinyin = 'shurupinyin'.repeat(6);
  const compose = () => send('Input.imeSetComposition', { text: pinyin, selectionStart: pinyin.length, selectionEnd: pinyin.length });
  const processKey = { key: 'Process', code: 'KeyS', windowsVirtualKeyCode: 229 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...processKey });
  await compose();
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
  await settle();
  const composing = await noteBox();
  assert.ok(composing.height > emptyNote.height, 'long pinyin wraps without clipping');
  assert.equal(await evaluate(`posted.filter(m=>m.type==='saveAnnotations').at(-1).marks[0].note`), '');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await send('Input.insertText', { text: '输入拼音' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await settle();
  const committed = await noteBox();
  assert.deepEqual(await evaluate('noteKeys'), [], 'IME keys stay in the note');
  assert.equal(committed.value, '输入拼音');
  assert.equal(committed.height, composing.height, 'selecting a shorter candidate keeps the row steady');
  for (const type of ['rawKeyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 2 });
  }
  assert.deepEqual(await evaluate('noteKeys'), ['f', 'f'], 'workbench shortcuts still bubble after composition');
  await evaluate('document.activeElement.blur()');
  assert.equal(await evaluate(`posted.filter(m=>m.type==='saveAnnotations').at(-1).marks[0].note`), '输入拼音');
  assert.equal((await noteBox()).height, emptyNote.height, 'blur releases space used by the preedit');
  await evaluate(`document.querySelector('.image-annotator-row textarea').focus()`);
  await compose();
  await settle();
  await send('Input.insertText', { text: '字' });
  assert.ok((await noteBox()).height > emptyNote.height);
  for (const type of ['rawKeyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  }
  assert.deepEqual(await noteBox(), { ...emptyNote, value: '输入拼音' }, 'deletion releases the extra height');
  console.log('PASS IME composition stays local and keeps the note stable through candidate selection');

  // Shift+Enter breaks the line and the field grows to show it.
  const noteBefore = await noteBox();
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 8 };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  await settle();
  const noteAfter = await noteBox();
  assert.match(noteAfter.value, /\n/, `Shift+Enter breaks the note line: ${JSON.stringify(noteAfter.value)}`);
  assert.ok(noteAfter.height > noteBefore.height + 8, `the note field grows with its lines: ${noteBefore.height} -> ${noteAfter.height}`);
  assert.equal(noteAfter.scrolls, false, 'the grown field shows every line it holds');
  await evaluate('document.activeElement.blur()');
  assert.match(await evaluate(`(window.posted??[]).filter(m=>m.type==='saveAnnotations').at(-1)?.marks[0]?.note ?? ''`), /\n/,
    'the multi-line note reaches the host');
  console.log(`PASS Shift+Enter breaks the note and grows the field to ${noteAfter.height}px`);

  // The toolbar: original size, then back to fit, with the mark still recorded.
  await evaluate(`document.querySelector('.image-annotator-tools [aria-label="Original size"]').click()`);
  await settle();
  const actualSize = await geometry();
  close(actualSize.image[2], actualSize.natural[0], 1, '100% is one image pixel per screen pixel');
  assert.equal(actualSize.zoom, '100%');
  await evaluate(`document.querySelector('.image-annotator-tools [aria-label="Fit the picture to the window"]').click()`);
  await settle();
  const refit = await geometry();
  assert.ok(refit.image[2] <= refit.stage[2] + 1 && refit.image[3] <= refit.stage[3] + 1, 'Fit returns to the window');
  assert.deepEqual(await labels(), [firstLabel], 'zooming never rewrites the recorded pixels');
  const refitMarks = await fractions();
  close(refitMarks[0][0], mark[0], 0.01, 'the refit mark still covers the same pixel');
  console.log(`PASS toolbar 100% then Fit (${refit.zoom})`);

  // Near the top edge the number has nowhere to hang, so it moves inside the box.
  await evaluate(`document.querySelector('.image-annotator-tools [aria-label="Original size"]').click()`);
  await settle();
  const edge = await geometry();
  await drag([edge.image[0] + 200, edge.image[1] + 4], [edge.image[0] + 320, edge.image[1] + 40]);
  const inside = await evaluate(`{const marks=[...document.querySelectorAll('.image-annotator-region')].at(-1);
    const chip=marks.querySelector('.image-annotator-index').getBoundingClientRect(),r=marks.getBoundingClientRect();
    ({inside:chip.top>=r.top-0.5&&chip.left>=r.left-0.5})}`);
  assert.ok(inside.inside, `the number falls inside at the top edge: ${JSON.stringify(inside)}`);
  console.log('PASS the number flips inside at the top edge');

  // One toggle hides every box and number, and nothing can be drawn while hidden.
  const markCount = await evaluate(`document.querySelectorAll('.image-annotator-mark').length`);
  assert.equal(await evaluate(`document.querySelector('.image-annotator-size').textContent`), '1600 \u00d7 1000', 'the toolbar names the picture size');
  await evaluate(`document.querySelector('.image-annotator-toggle').click()`);
  await settle();
  assert.equal(await evaluate(`document.querySelector('.image-annotator-toggle').getAttribute('aria-pressed')`), 'true', 'the toggle reports its state');
  assert.equal(await evaluate(`document.querySelector('.image-annotator-toggle').textContent`), 'Show annotations');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.image-annotator-layers')).display`), 'none', 'hiding takes every mark off the picture');
  const plain = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'annotator-plain.png'), Buffer.from(plain.data, 'base64'));
  const plainView = await geometry();
  await drag([plainView.stage[0] + 60, plainView.stage[1] + 60], [plainView.stage[0] + 180, plainView.stage[1] + 140]);
  assert.equal(await evaluate(`document.querySelectorAll('.image-annotator-mark').length`), markCount, 'a drag on the plain picture adds no mark');
  await evaluate(`document.querySelector('.image-annotator-toggle').click()`);
  await settle();
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('.image-annotator-layers')).display`), 'none', 'showing brings the marks back');
  assert.equal(await evaluate(`document.querySelectorAll('.image-annotator-mark').length`), markCount, 'showing restores the same marks');
  console.log(`PASS the toggle hides and restores ${markCount} marks`);

  const shot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'annotator-marks.png'), Buffer.from(shot.data, 'base64'));
  await evaluate(`document.querySelector('.image-annotator-tools [aria-label="Fit the picture to the window"]').click()`);
  await settle();
  const finalShot = await send('Page.captureScreenshot');
  await writeFile(join(artifacts, 'annotator-fit.png'), Buffer.from(finalShot.data, 'base64'));

  // Deleting a row leaves the keyboard in the list and renumbers what is left.
  await evaluate(`document.querySelector('.image-annotator-row .image-annotator-remove').click()`);
  await settle();
  assert.equal(await evaluate(`document.querySelectorAll('.image-annotator-mark').length`), 1, 'delete removes one mark');
  assert.equal(await evaluate(`document.querySelector('.image-annotator-list-head').textContent`), 'Annotations (1)');
  assert.equal(await evaluate(`document.activeElement===document.querySelector('.image-annotator-row textarea')`), true, 'focus stays in the list after a delete');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.image-annotator-index')].map(n=>n.textContent)`), ['1', '1'], 'the surviving mark and its row are renumbered');
  console.log('PASS delete keeps focus and renumbers');

  await evaluate(`window.forwardedUndoKeys=0;window.addEventListener('keydown',event=>{
    if(event.ctrlKey&&event.key.toLowerCase()==='z')window.forwardedUndoKeys++;
  });`);
  await annotationShortcut();
  assert.equal(await evaluate(`document.querySelector('.image-annotator-list-head').textContent`), 'Annotations (2)');
  assert.match(await evaluate(`posted.filter(m=>m.type==='saveAnnotations').at(-1).marks[0].note`), /\n/);
  await annotationShortcut(true);
  assert.equal(await evaluate(`document.querySelector('.image-annotator-list-head').textContent`), 'Annotations (1)');

  await evaluate(`document.querySelector('.image-annotator-row textarea').focus()`);
  await send('Input.insertText', { text: 'Note edit' });
  await annotationShortcut();
  assert.equal((await noteBox()).value, '');
  assert.equal(await evaluate(`document.activeElement===document.querySelector('.image-annotator-row textarea')`), true);
  await annotationShortcut(true);
  assert.equal((await noteBox()).value, 'Note edit');
  await annotationShortcut();
  await send('Input.insertText', { text: 'Replacement' });
  await annotationShortcut(true);
  assert.equal((await noteBox()).value, 'Replacement', 'new edits discard the redo branch');

  const currentImage = (await geometry()).image;
  await press([currentImage[0] + 20, currentImage[1] + 20]);
  assert.equal(await evaluate(`document.activeElement === document.querySelector('.image-annotator-row:last-child textarea')`), true);
  await annotationShortcut();
  assert.equal(await evaluate(`document.activeElement === document.body`), true, 'undo of the focused mark does not focus the full image panel');
  assert.equal(await evaluate(`document.querySelector('.image-annotator-list-head').textContent`), 'Annotations (1)');
  await annotationShortcut(true);
  assert.equal(await evaluate(`document.querySelector('.image-annotator-list-head').textContent`), 'Annotations (2)', 'redo remains available without focusing the panel');
  assert.equal(await evaluate('forwardedUndoKeys'), 0, 'the shortcuts are handled before the Webview window can forward them');
  console.log('PASS image undo and redo restore marks, persist notes and retain keyboard focus');

  await evaluate(`window.closedImage=document.querySelector('.image-annotator-image');window.dispatchEvent(new Event('pagehide'));`);
  assert.deepEqual(await evaluate(`[closedImage.isConnected,closedImage.hasAttribute('src')]`), [false, false]);

  // Simulate a media load failure and the host's failed conversion reply.
  await evaluate(`document.body.replaceChildren(); window.videoMessages=[]; window.revokedUrls=[];
    {const revoke=URL.revokeObjectURL.bind(URL);URL.revokeObjectURL=url=>{revokedUrls.push(url);revoke(url);};}
    window.fetch=async()=>new Response(new Uint8Array([0]),{headers:{'Content-Type':'video/mp4'}});
    for (const [name,content] of [['dext-video-path','.dext/attachments/clip.mp4'],['dext-video-src','/clip.mp4']]) {
      const meta=document.createElement('meta');meta.name=name;meta.content=content;document.head.append(meta);
    }
    window.acquireVsCodeApi=()=>({postMessage:message=>videoMessages.push(message)});`);
  await evaluate(await readFile('dist/webview/videoAnnotator.js', 'utf8'));
  await evaluate(`{
    const video=document.querySelector('.video-annotator-video');
    if (video.onerror) video.dispatchEvent(new Event('error'));
  }`);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await evaluate('videoMessages.length > 0')) break;
    await settle();
  }
  assert.deepEqual(await evaluate('videoMessages'), [{ type: 'videoTranscode', requestId: 1 }]);
  assert.match(await evaluate(`document.querySelector('.video-annotator .image-annotator-error').textContent`), /Converting it for playback/);
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:{type:'videoTranscodeResult',requestId:1,error:'Conversion failed'}}));`);
  await settle();
  assert.deepEqual(await evaluate(`{
    const error=document.querySelector('.video-annotator .image-annotator-error');
    [error.hidden,error.textContent,document.querySelector('.video-annotator-play').disabled,
      document.querySelector('.video-annotator-timeline').disabled,videoMessages.length]
  }`), [false, 'Conversion failed', true, true, 1]);
  assert.equal(await evaluate('revokedUrls.length'), 1, 'failed decoder releases the playback URL before conversion');
  await evaluate(`window.closedVideo=document.querySelector('.video-annotator-video');window.dispatchEvent(new Event('pagehide'));`);
  assert.deepEqual(await evaluate(`[closedVideo.isConnected,closedVideo.hasAttribute('src')]`), [false, false]);
  console.log('PASS video conversion failure is rendered and playback stays disabled');

  await evaluate(`window.framesMessages=[];
    for (const [name,content] of [['dext-frames-src','/clip.mp4'],['dext-frames-times','[0,100]']]) {
      const meta=document.createElement('meta');meta.name=name;meta.content=content;document.head.append(meta);
    }
    window.acquireVsCodeApi=()=>({postMessage:message=>framesMessages.push(message)});`);
  await evaluate(await readFile('dist/webview/videoFrames.js', 'utf8'));
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await evaluate('framesMessages.length > 0')) break;
    await settle();
  }
  assert.match(await evaluate('framesMessages[0]?.error'), /codec cannot be decoded/);
  assert.equal(await evaluate('revokedUrls.length'), 2, 'failed capture releases the temporary URL');
  console.log('PASS image and video close release media, and failed frame capture releases its URL');

  // Replace only media decoding so the production annotation page can edit two frames deterministically.
  await evaluate(`window.dispatchEvent(new Event('pagehide'));document.body.replaceChildren();
    document.body.classList.add('video-page');window.videoMessages=[];
    window.acquireVsCodeApi=()=>({postMessage:message=>videoMessages.push(structuredClone(message))});
    window.fetch=()=>new Promise(resolve=>window.supplyVideo=resolve);`);
  await evaluate(await readFile('dist/webview/videoAnnotator.js', 'utf8'));
  await evaluate(`{
    const video=document.querySelector('.video-annotator-video');
    Object.defineProperties(video,{
      videoWidth:{value:400},videoHeight:{value:300},duration:{value:2},currentTime:{value:0,writable:true},
      src:{set(){queueMicrotask(()=>video.dispatchEvent(new Event('loadedmetadata')));}}
    });
    video.style.width='400px';video.style.height='300px';
    supplyVideo(new Response(new Uint8Array([0]),{headers:{'Content-Type':'video/mp4'}}));
  }`);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await evaluate(`Boolean(document.querySelector('.video-annotator .image-annotator-list-head'))`)) break;
    await settle();
  }
  assert.equal(await evaluate(`document.querySelector('.video-annotator .image-annotator-list-head')?.textContent`), 'Annotations (0)');
  const videoPoint = await evaluate(`{
    const rect=document.querySelector('.video-annotator-video').getBoundingClientRect();
    [rect.left+rect.width/2,rect.top+rect.height/2]
  }`);
  const setTime = (seconds) => evaluate(`{
    const video=document.querySelector('.video-annotator-video');
    video.currentTime=${seconds};video.dispatchEvent(new Event('timeupdate'));
  }`);
  const savedFrameTimes = () => evaluate(`videoMessages.filter(m=>m.type==='saveVideoFrames').at(-1)?.frames.map(f=>f.timeMs)`);
  await press(videoPoint);
  assert.equal(await evaluate("document.activeElement instanceof HTMLTextAreaElement"), true);
  await annotationShortcut();
  assert.deepEqual(await savedFrameTimes(), [], 'undo removes a just-created mark even with its note focused');
  assert.equal(await evaluate(`document.activeElement === document.body`), true, 'undo of the last video mark does not focus the full video panel');
  await annotationShortcut(true);
  assert.deepEqual(await savedFrameTimes(), [0]);
  await setTime(1);
  await press(videoPoint);
  assert.deepEqual(await savedFrameTimes(), [0, 1000]);
  await setTime(0);
  await annotationShortcut();
  assert.deepEqual(await savedFrameTimes(), [0], 'undo affects the last edit on the other frame');
  assert.equal(await evaluate(`document.querySelector('.video-annotator-video').currentTime`), 0);
  await annotationShortcut(true);
  assert.deepEqual(await savedFrameTimes(), [0, 1000]);
  assert.equal(await evaluate('forwardedUndoKeys'), 0);
  const closingNote = await evaluate(`{
    const note = document.querySelectorAll('.image-annotator-row textarea')[1];
    note.focus();
    const before = videoMessages.length;
    for (const text of ['置', '灰']) {
      note.value += text;
      note.dispatchEvent(new InputEvent('input', { data: text }));
    }
    const duringInput = videoMessages.length - before;
    window.dispatchEvent(new Event('pagehide'));
    [duringInput, videoMessages.length - before, videoMessages.at(-1).frames[1].marks[0].note]
  }`);
  assert.deepEqual(closingNote, [0, 1, '置灰'], 'closing flushes the latest note on the other frame once');
  assert.equal(await evaluate('revokedUrls.length'), 3, 'closing releases the decoded video once');
  console.log('PASS video undo and redo restore annotations across frames and keep the playback position');

  // Close while the decoder owns a blob but has not produced metadata yet.
  await evaluate(`window.videoMessages=[];window.supplyVideo=undefined;`);
  await evaluate(await readFile('dist/webview/videoAnnotator.js', 'utf8'));
  await evaluate(`{
    const video = document.querySelector('.video-annotator-video');
    Object.defineProperty(video, 'src', { set(url) {
      window.pendingBlob = url;
      window.dispatchEvent(new Event('pagehide'));
    } });
    supplyVideo(new Response(new Uint8Array([0]), {headers:{'Content-Type':'video/mp4'}}));
  }`);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await evaluate('revokedUrls.length > 3')) break;
    await settle();
  }
  assert.deepEqual(await evaluate('[revokedUrls.length, revokedUrls.at(-1) === window.pendingBlob, videoMessages]'), [4, true, []]);
  console.log('PASS closing before video metadata releases the blob once without requesting conversion');
}, false);
