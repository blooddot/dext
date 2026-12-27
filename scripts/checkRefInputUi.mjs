import assert from 'node:assert/strict';
import { runLabChecks } from './monaco-ref-lab/check.mjs';

await runLabChecks(async ({evaluate, key, send}) => {
  const wait = async (condition) => {
    const reached = await evaluate('new Promise(resolve=>{const end=performance.now()+10000;function check(){if(' + condition +
      ')resolve(true);else if(performance.now()>end)resolve(false);else requestAnimationFrame(check)}check()})');
    assert.ok(reached, condition + ' ' + JSON.stringify(await evaluate('[lab.source(),lab.refs(),window.errors]')));
  };
  await evaluate('window.errors=[]; lab.production.options.onError=e=>errors.push(e.message); lab.production.setMode("code");lab.production.options.clipboard.read=async()=>({text:"",codeReference:{expression:"@src/A.ts",payload:"src/A.ts"}})');
  const prepare = async code => {
    const at = code.lastIndexOf('|');
    await evaluate('lab.production.setValue(' + JSON.stringify(code.slice(0,at) + code.slice(at+1)) + ',' + at + ')');
  };
  const base = 'import { analyze as run, many, test, file } from "dext/api/analyze";\n';
  const header = 'import { ref } from "dext";\n';
  const file = 'ref.file("src/A.ts")';
  await prepare(base + 'run(|)');
  await key('v',86,2);
  await wait('lab.refs().length===1');
  assert.equal(await evaluate('lab.source()'),header + base + 'run(' + file + ')');
  await wait('document.querySelector(".dext-ref-chip")');
  await key('z',90,2);
  assert.equal(await evaluate('lab.source()'),base + 'run()');
  await key('y',89,2);
  await wait('lab.refs().length===1');
  const restored = await evaluate('lab.source()');
  await evaluate('lab.reset("");lab.reset(' + JSON.stringify(restored) + ')');
  await wait('lab.refs().length===1');
  await evaluate('lab.editor.setPosition(lab.model.getPositionAt(lab.refs()[0].viewTo))');
  await key('ArrowLeft',37,8);
  assert.equal(await evaluate('lab.model.getValueInRange(lab.editor.getSelection())'),file);
  await key('c',67,2);
  assert.equal(await evaluate('navigator.clipboard.readText()'),file);
  await key('Backspace',8);
  assert.equal(await evaluate('lab.source()'),header + base + 'run()');
  await key('z',90,2);
  assert.equal(await evaluate('lab.source()'),restored);
  for (const [source,expected] of [
    ['function fix(url: string | import("dext").Ref){} fix(|)','fix(' + file + ')'],
    ['function review(files: import("dext").Ref[]){} review(|)','review([' + file + '])'],
    ['many(|)','many([' + file + '])'],
    ['many([|])','many([' + file + '])'],
    ['test("a", |)','test("a", ' + file + ')'],
    ['test("b", |)','test("b", "@src/A.ts")'],
    ['run("|")','run("@src/A.ts")'],
    ['file(|)','file(' + file + ')'],
    ['import {ask} from "dext"; ask({input: |})','import {ask} from "dext"; ask({input: ' + file + '})'],
    ['import {ref as r} from "dext";run(|)','import {ref as r} from "dext";run(r.file("src/A.ts"))'],
    ['const ref=0;run(|)','const ref=0;run(dextRef.file("src/A.ts"))']
  ]) {
    await prepare(base + source);
    await evaluate('lab.production.insertFileReferences(["@src/A.ts"])');
    await wait('lab.refs().length===1');
    assert.ok((await evaluate('lab.source()')).endsWith(expected), await evaluate('lab.source()'));
  }
  const b = 'ref.file("src/B.ts")', c = 'ref.file("src/C.ts")';
  const many = elements => header + base + 'many([' + elements + '])';
  for (const [source, expected] of [
    ['|' + b, file + ', ' + b],
    [b + ', |' + c, b + ', ' + file + ', ' + c],
    [b + '|, ' + c, b + ', ' + file + ', ' + c],
    [b + '|', b + ', ' + file],
    [b + ', /* keep */ |' + c, b + ', /* keep */ ' + file + ', ' + c]
  ]) {
    await prepare(many(source));
    await key('v',86,2);
    await wait('lab.refs().length===' + (expected.split('ref.file').length - 1));
    assert.equal(await evaluate('lab.source()'), many(expected));
    await key('z',90,2);
    assert.equal(await evaluate('lab.source()'), many(source.replace('|','')));
  }
  const all = [file, b, c];
  for (const [index, action] of [[0,'Delete'], [1,'Backspace'], [2,'selection'], [1,'close'], [0,'cut']]) {
    await prepare(many(all.join(', ') + '|'));
    await wait('lab.refs().length===3');
    if (action === 'close') {
      await wait('document.querySelector(".ref-open-1")');
      const point = await evaluate('(()=>{const chip=document.querySelector(".ref-open-1"),r=document.createRange(),i=chip.textContent.lastIndexOf("\\u00d7");' +
        'r.setStart(chip.firstChild,i);r.setEnd(chip.firstChild,i+1);const box=r.getBoundingClientRect();return {x:box.left+box.width/2,y:box.top+box.height/2}})()');
      for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    } else {
      await evaluate('lab.editor.setPosition(lab.model.getPositionAt(lab.refs()[' + index + '].' + (action==='Delete'?'viewFrom':'viewTo') + '));lab.editor.focus()');
      if (action==='selection' || action==='cut') await key('ArrowLeft',37,8);
      if (action==='cut') await key('x',88,2);
      else if (action==='Delete') await key('Delete',46);
      else await key('Backspace',8);
    }
    const expected = many(all.filter((_,i) => i!==index).join(', '));
    assert.equal(await evaluate('lab.source()'), expected, action);
    await key('z',90,2);
    assert.equal(await evaluate('lab.source()'), many(all.join(', ')));
    await key('y',89,2);
    assert.equal(await evaluate('lab.source()'), expected);
  }
  for (const [source, expected] of [
    [many(file), many('')],
    [many(file + ','), many('')],
    [many(file + ', /* keep */ ' + b), many('/* keep */ ' + b)],
    ['"@src/previous.ts";\n' + many(all.join(', ')), '"@src/previous.ts";\n' + many(b + ', ' + c)]
  ]) {
    await prepare(source + '|');
    await wait('lab.refs().some(item=>item.reference.payload==="src/A.ts")');
    await evaluate('lab.production.removeFileReference("src/A.ts")');
    assert.equal(await evaluate('lab.source()'), expected);
  }
  await prepare(many(all.join(', ') + '|'));
  await wait('lab.refs().length===3');
  await evaluate('lab.editor.setSelections(lab.refs().map(item=>lab.monaco.Selection.fromPositions(lab.model.getPositionAt(item.viewTo))))');
  await key('Backspace',8);
  assert.equal(await evaluate('lab.source()'), many(''));
  await key('z',90,2);
  assert.equal(await evaluate('lab.source()'), many(all.join(', ')));
  await prepare(header + base + 'many([ref.file("src/B.ts"), |])');
  await wait('lab.refs().length===1');
  await evaluate('lab.production.insertFileReferences(["@src/A.ts", "@src/C.ts"])');
  await wait('lab.refs().length===3');
  assert.equal(await evaluate('lab.source()'), header + base + 'many([ref.file("src/B.ts"), ref.file("src/A.ts"), ref.file("src/C.ts")])');
  await prepare(base + 'run(|)');
  await evaluate('lab.production.insertOutputSelection("line 1\\n@src/nested.ts")');
  await wait('lab.refs().length===1');
  assert.equal(await evaluate('lab.refs()[0].reference.kind'),'output');
  await prepare(base + 'run(|)');
  await evaluate('lab.production.options.resolveDroppedFiles=async()=>["@src/A.ts"];' +
    '{const pos=lab.editor.getScrolledVisiblePosition(lab.editor.getPosition()),box=lab.editor.getDomNode().getBoundingClientRect();' +
    'const data=new DataTransfer();data.setData("application/vnd.code.uri-list","file:///C:/project/src/A.ts");' +
    'document.querySelector("#editor textarea").dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:data,clientX:box.left+pos.left,clientY:box.top+pos.top+4}));}');
  await wait('lab.refs().length===1');
  assert.equal(await evaluate('lab.source()'),restored);
  await key('Backspace',8);
  assert.equal(await evaluate('lab.source()'),header + base + 'run()');
  await prepare(base + 'run(|)');
  const review = '\x60\x60\x60dext-review before src/A.ts#L1,1-L1,4 (turn t1)\nold\n\x60\x60\x60\n keep this';
  await evaluate('lab.production.insertReview(' + JSON.stringify(review) + ')');
  await wait('lab.refs().length===1');
  const snapshot = await evaluate('lab.refs()[0].reference.snapshot');
  assert.deepEqual([snapshot.side, snapshot.content, snapshot.turn, snapshot.comment], ['before','old','t1',' keep this']);
  assert.equal(await evaluate('lab.source()'), header + base + 'run(ref.snapshot(' + JSON.stringify(review) + '))');
  await prepare(header + 'ref.|');
  await evaluate('lab.production.triggerSuggest()');
  await wait('[...document.querySelectorAll(".suggest-widget .monaco-list-row")].some(el=>el.textContent.includes("file"))');
  await key('Escape',27);
  await prepare(header + 'function local(ref:{file:(s:string)=>string}){return ref.file("local.ts")} ref.file("src/A.ts");|');
  await wait('lab.refs().length===1');
  assert.equal(await evaluate('lab.refs()[0].reference.payload'),'src/A.ts');
  assert.deepEqual(await evaluate('window.errors'),[]);
  console.log('PASS typed reference insertion, array edits, imports, overloads, clipboard, selections, undo and drafts');
}, false);
