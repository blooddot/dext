import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { runWebviewChecks } from "./monaco-ref-lab/check.mjs";
import { readSidebarBody } from "./monaco-ref-lab/serve.mjs";

const dir = ".tmp-tb/design";
await mkdir(dir, { recursive: true });
const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { ui } from "./src/shared/ui/api/uiComponents.ts";
    export { composeUiForm } from "./src/shared/ui/contracts/uiComposition.ts";
    export { openLiveRequest } from "./src/shared/ui/rendering/liveUiRequest.ts";
  ` }, platform: "node", format: "esm", bundle: true, write: false
});
const { ui, composeUiForm, openLiveRequest } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
const titles = ["定位根因", "制定方案", "实施修复", "独立审查", "核对与验收", "提交与回归说明"];
const items = index => titles.map((title, i) => ({ title, status: i < index ? "completed" : i === index ? "in_progress" : "pending" }));
const progress = ui.Form({
  title: "修复进度", metaId: "count", summaryId: "task", collapsible: true, help: "设置立即生效，收起面板不会停止执行。", footer: [],
  children: [
    ui.Text({ id: "count", text: "1 / 6" }),
    ui.Inline({ id: "task", gap: "lg", children: [
      ui.Text({ id: "description", text: "定位并确认根因" }), ui.Badge({ id: "status", text: "进行中", status: "in_progress" })
    ] }),
    ui.Steps({ id: "phases", items: items(0) }),
    ui.Toolbar({ label: "执行设置", compact: true, trailing: true, children: [
      ui.Select({ name: "mode", label: "执行方式", defaultValue: "逐步确认", options: ["逐步确认", "自动执行，遇到需要授权的操作时暂停"] }),
      ui.Switch({ name: "pause", label: "下一步暂停" }),
      ui.KeyValue({ label: "下次确认", value: "验收通过后本地提交" })
    ] }),
    ui.Input({ name: "note", label: "自定义设置", required: false, hidden: true })
  ]
});
const review = ui.Dialog({
  title: "确认提交修复", description: "fix: 修复切换工作区后任务列表仍展示上次筛选结果的问题\n\nhttps://example.com/issues/2841",
  children: [
    ui.Tabs({ label: "审核详情", children: [
      ui.Tab({ title: "验收与审查", children: [
        ui.Stack({ gap: "lg", children: [
          ui.Inline({ gap: "lg", children: [ui.Badge({ text: "✓ 验收通过", status: "completed" }),
            ui.Text({ text: "已通过 6 项", tone: "muted" }), ui.Code({ text: "git diff --check" }), ui.Text({ text: "通过" })] }),
          ui.Section({ title: "审查结论", children: [ui.Text({ text: "本次修复覆盖了原始触发链，未发现新增缺陷或越界修改。" })] }),
          ui.Disclosure({ title: "已通过检查", meta: "6 项", children: [ui.Markdown({ source: "### 自动检查\n- 单元测试\n- 类型检查\n\n> 切换工作区后保留当前筛选条件。" })] }),
          ui.Disclosure({ title: "修复说明", children: [ui.Text({ text: "按工作区恢复筛选条件。" })] })
        ] })
      ] }),
      ui.Tab({ title: "文件 · 2", children: [
        ui.FileTree({ label: "变更文件", paths: ["src/" + "TaskCollection".repeat(10) + ".ts", "test/tasks.test.ts"] }),
        ui.Markdown({ source: "https://example.com/" + "long-path".repeat(24) })
      ] }),
      ui.Tab({ title: "代码差异", children: [ui.Diff({ label: "tasks.ts", patch: "@@ -1 +1 @@\n-refresh();\n+refresh(workspace);" })] })
    ] }),
    ui.Textarea({ name: "note", label: "补充说明", required: false, placeholder: "输入验证发现的问题、未通过的检查或需要继续修复的内容" }),
    ui.Text({ text: "保留修改会生成结果摘要，中止流程会直接退出。", tone: "muted" })
  ], footer: [ui.Button({ action: "cancel", label: "中止流程", variant: "danger" }),
    ui.Button({ action: "edit", label: "回到修复", variant: "outline" }),
    ui.Button({ action: "keep", label: "保留修改并结束", variant: "outline" }),
    ui.Button({ action: "confirm", label: "确认本地提交", variant: "primary" })]
});
const question = { id: "scope", blocking: true, status: "waiting", questions: [{
  id: "pick", header: "范围", question: "本次要验证哪些场景？", multiSelect: true, options: [
    { label: "切换工作区后恢复筛选条件", description: "检查各工作区的筛选结果是否相互独立。" },
    { label: "关闭后重新打开任务列表", description: "验证重启后的状态恢复。" },
    { label: "清空筛选并重新搜索", description: "检查无匹配结果和空列表提示。" }
  ]
}] };

await runWebviewChecks(async ({ send, evaluate, click, key }) => {
  const css = await readFile("dist/webview/main.css", "utf8");
  const icons = await readFile("dist/codicons/codicon.css", "utf8");
  const font = css.match(/codicon-[\w-]+\.ttf/)[0];
  const palette = await readFile("media/appearance.css", "utf8");
  const base = `:root{--vscode-font-family:"Segoe UI","Microsoft YaHei",sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Consolas,monospace;
    --vscode-sideBar-background:black;--vscode-foreground:white;--vscode-editor-background:black;--vscode-focusBorder:#ffdc00;
    --vscode-input-background:black;--vscode-input-foreground:white;--vscode-button-background:#fff;--vscode-button-foreground:black;
    --vscode-descriptionForeground:white;--vscode-contrastBorder:white;--vscode-list-hoverBackground:#333}
    body.vscode-high-contrast-light{--vscode-sideBar-background:white;--vscode-foreground:black;--vscode-editor-background:white;
    --vscode-input-background:white;--vscode-input-foreground:black;--vscode-button-background:black;--vscode-button-foreground:white;
    --vscode-descriptionForeground:black;--vscode-contrastBorder:black;--vscode-list-hoverBackground:#eee;--vscode-focusBorder:#0044ac}`;
  await evaluate(`document.body.innerHTML=${JSON.stringify(await readSidebarBody())};
    { const style=document.createElement("style");style.textContent=${JSON.stringify([base, css.replaceAll("assets/"+font, "/assets/"+font), icons.replace(/url\([^)]*ttf[^)]*\)/, "url(/assets/"+font+")"), palette].join("\n"))};document.head.append(style);
      const meta=document.createElement("meta");meta.name="dext-editor-worker";meta.content="/assets/editor.worker.js";document.head.append(meta); }
    window.sent=[]; window.localState={};
    window.acquireVsCodeApi=()=>({postMessage:m=>sent.push(m),getState:()=>localState,setState:s=>{localState=s}});
    window.host=data=>dispatchEvent(new MessageEvent("message",{data}));
    window.q=s=>document.querySelector(s);
    window.appearance=name=>{document.body.className='vscode-'+name;document.body.dataset.dextTheme=name.startsWith('high-contrast')?'auto':name;document.body.dataset.dextReady='true';};
    appearance('dark');`);
  await evaluate(await readFile("dist/webview/motion.js", "utf8"));
  await evaluate(await readFile("dist/webview/main.js", "utf8"));
  await evaluate(`window.selection={profileId:'test',mode:'agent',permission:'full-access',model:'m',reasoningEffort:'',speed:'',serviceTier:''};
    host({type:'state',state:{methods:[],diagnostics:[],mcpServers:[],globalDiagnostics:[],agentProfiles:[{id:'test',provider:'deepseek-harness',label:'Harness',command:'dsh',models:['m']}],agentSelection:selection}});
    host({type:'conversations',sessions:[{id:'a',title:'工作流',updatedAt:1,turnCount:0,pinned:false,running:false}],activeId:'a',selection,planStatus:'new',hostInitiated:true});
    window.activate=id=>{
      host({type:'activeConversation',activeId:id,selection,planStatus:'new',hostInitiated:true});
      host({type:'outputSession',session:{id,updatedAt:1,turns:[]},hostInitiated:true});
      host({type:'executing',value:true,sessionId:id,turnId:'t',source:'检查工作区状态',startedAt:Date.now()});
    };
    activate('a');`);
  const paint = () => evaluate("document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))");
  const input = async data => {
    await evaluate(`host(${JSON.stringify({ type: "agentEvent", sessionId: "a", event: { phase: "input", text: "", ...data } })})`);
    await paint();
  };
  const show = (requestId, state) => input({ uiInteraction: { sessionId: "a", turnId: "t", requestId, ...state } });
  const resize = async (width, theme) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 1050, deviceScaleFactor: 1.5, mobile: false });
    await evaluate(`appearance('${theme}')`);
    await paint();
  };
  const capture = async (name, selector) => {
    await evaluate(`q('${selector}').scrollIntoView({block:"center"})`);
    await paint();
    const clip = await evaluate(`{const r=q('${selector}').getBoundingClientRect();
      ({x:Math.max(0,r.x-8),y:Math.max(0,r.y-8),width:Math.min(innerWidth,r.width+16),height:Math.min(innerHeight,r.height+16),scale:1})}`);
    const { data } = await send("Page.captureScreenshot", { clip });
    await writeFile(dir + "/" + name + ".png", Buffer.from(data, "base64"));
  };
  const card = ".agent-inputs > .agent-input-card:has(form)";
  const checkHeader = async (surface, help = true) => {
    const controls = await evaluate(`{
      const root = q('${surface}');
      const selectors = ['.interaction-help', '.interaction-fullscreen-toggle', '.interaction-close:not(.interaction-fullscreen-toggle)'];
      const title = root.querySelector('.interaction-head h3').getBoundingClientRect();
      selectors.slice(${help ? 0 : 1}).map(selector => {
        const control = root.querySelector(selector);
        const { left, top, width, height } = control.getBoundingClientRect();
        const icon = control.querySelector('.codicon').getBoundingClientRect();
        return [left, top - title.top, width, height, icon.left + icon.width / 2 - left, icon.top + icon.height / 2 - top];
      });
    }`);
    const first = controls[0][0];
    assert.deepEqual(controls, controls.map((_, i) => [first + 28 * i, 0, 24, 24, 12, 12]),
      'Title and window controls share the first line, with equal hit areas and gaps');
  };
  const fit = async label => {
    const overflow = await evaluate(`[...document.querySelectorAll('.agent-input-card, .interaction-form,[data-ui-body], .interaction-field, [data-ui=toolbar], dext-ui-steps, .interaction-actions, [role=tabpanel]')]
      .filter(el=>el.checkVisibility() && (el.scrollWidth > el.clientWidth+1 || el.getBoundingClientRect().right > innerWidth + 1))
      .map(el=>[el.localName,el.className,el.scrollWidth,el.clientWidth])`);
    assert.deepEqual(overflow, [], label);
  };
  let latest;
  const live = openLiveRequest({ form: composeUiForm(progress, true), status: "waiting" }, {}, undefined, state => { latest = state; }, () => {});
  live.start();
  await show("p", latest);
  const pulses = () => evaluate(`Array.from(q('dext-ui-steps').querySelectorAll('li'))
    .filter(item => item.querySelector('.step-marker').getAnimations({subtree:true}).some(a => a.id === 'dext-step-pulse'))
    .map(item => item.querySelector('.step-label').textContent)`);
  const updateSteps = async patch => {
    live.handle.updateComponent("phases", patch);
    await show("p", latest);
  };
  const widths = [320,360,480,720,1080,1440];
  const themes = ["dark","light","high-contrast","high-contrast-light"];
  for (const theme of themes) for (const width of widths) {
    await resize(width, theme);
    await fit("Progress " + width + theme);
    await checkHeader(card);
    const vertical = await evaluate("q('dext-ui-steps').hasAttribute('data-vertical')");
    assert.equal(vertical, width <= 480, String(width));
    if ([320,360,720,1080].includes(width)) await capture("progress-" + theme + "-" + width, card);
  }
  // Real component updates should fill one new link and transfer the halo to the next marker.
  for (const [width, pseudo] of [[1080, "::before"], [360, "::after"]]) {
    await resize(width, "dark");
    assert.deepEqual(await pulses(), [titles[0]]);
    await updateSteps({ items: items(1) });
    const filling = await evaluate(`Array.from(q('dext-ui-steps').querySelectorAll('li')).flatMap(item =>
      item.getAnimations({subtree:true}).filter(a => a.id === 'dext-control-' + '${pseudo}' + 'background-size')
        .map(a => [a.effect.pseudoElement, item.querySelector('.step-label').textContent]))`);
    assert.deepEqual(filling, [[pseudo, titles[width === 1080 ? 1 : 0]]]);
    assert.deepEqual(await pulses(), [titles[1]]);
    await updateSteps({ items: items(1).map((item, i) => i === 0 ? { ...item, status: "failed" } : item) });
    assert.deepEqual(await pulses(), [titles[1]], "an earlier failure keeps its icon, not the current halo");
    assert.equal(await evaluate("q('li[data-status=failed]').hasAttribute('aria-current')"), false);
    await capture("failure-" + width, card);
    await updateSteps({ items: items(0) });
  }
  for (const status of ["paused", "waiting", "failed", "blocked", "completed"]) {
    await updateSteps({ items: items(0).map((item, i) => i === 0 ? { ...item, status } : item) });
    assert.deepEqual(await pulses(), [], status);
  }
  await updateSteps({ items: items(0), motion: "none" });
  assert.deepEqual(await pulses(), [], "component opt-out");
  await updateSteps({ motion: { active: { effect: "pulse", durationMs: 860, delayMs: 30 } } });
  assert.deepEqual(await evaluate("q('dext-ui-steps').getAnimations({subtree:true}).filter(a=>a.id==='dext-step-pulse').map(a=>[a.effect.getTiming().duration,a.effect.getTiming().delay])"), [[860,30]]);
  await updateSteps({ motion: { active: { effect: "pulse", durationMs: 0 } } });
  assert.deepEqual(await pulses(), [], "zero duration");
  await updateSteps({ motion: "auto" });
  for (const feature of [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "forced-colors", value: "active" }]) {
    await send("Emulation.setEmulatedMedia", { features: [feature] });
    assert.deepEqual(await pulses(), [], feature.name);
    assert.equal(await evaluate("q('li[aria-current=step] .step-label').innerText"), titles[0]);
  }
  await send("Emulation.setEmulatedMedia", { features: [] });
  await resize(1080, "dark");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await evaluate("q('.interaction-help').focus()");
  assert.equal(await evaluate("!!q('.interaction-help [role=tooltip]:popover-open')"), true);
  await key("Escape", 27);
  assert.equal(await evaluate("!!q('.interaction-help [role=tooltip]:popover-open')"), false);
  await click(card + " .interaction-fullscreen-toggle");
  await checkHeader(card);
  await key("Escape", 27);
  await checkHeader(card);
  const toggle = await evaluate("q('.interaction-toggle').getBoundingClientRect().toJSON()");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: toggle.x + 8, y: toggle.y + 8 });
  await paint();
  assert.equal(await evaluate("q('.interaction-toggle').matches(':hover') && getComputedStyle(q('.interaction-toggle')).backgroundColor !== 'rgba(0, 0, 0, 0)'"), true);
  await click(".interaction-select [aria-haspopup]");
  assert.equal(await evaluate("q('.interaction-select-popup').offsetWidth > q('.interaction-select button').offsetWidth"), true);
  await key("Escape", 27);
  assert.equal(await evaluate("document.activeElement.matches('.interaction-select [aria-haspopup]')"), true);
  await click("[role=switch]");
  await click(".interaction-toggle");
  assert.equal(await evaluate("q('dext-ui-steps ol').checkVisibility()"), false);
  assert.deepEqual(await pulses(), [], "collapsed progress");
  live.handle.updateComponent("count", { text: "4 / 6" });
  live.handle.updateComponent("description", { text: "核对修改范围与回归风险" });
  live.handle.updateComponent("phases", { items: items(3) });
  live.handle.updateFields({ note: { hidden: false } });
  live.handle.setValues({ note: "保留检查结果" });
  await show("p", latest);
  assert.equal(await evaluate("q('.interaction-meta').innerText"), "4 / 6");
  assert.equal(await evaluate("q('.interaction-summary').checkVisibility() && q('.interaction-summary span').innerText"), "核对修改范围与回归风险");
  await capture("collapsed", card);
  await checkHeader(card);
  await evaluate("activate('b')");
  await paint();
  await evaluate("activate('a')");
  await show("p", latest);
  assert.equal(await evaluate("q('.interaction-toggle').ariaExpanded"), "false");
  await click(".interaction-toggle");
  assert.equal(await evaluate("q('[role=switch]').checked && q('dext-ui-steps ol').checkVisibility()"), true);
  assert.equal(await evaluate("q('.interaction-reference-field .view-lines').innerText.replaceAll('\\u00a0',' ').trim()"), "保留检查结果");
  await capture("settings", card);
  live.handle.updateFields({ note: { hidden: true }, pause: { disabled: true } });
  await show("p", latest);
  assert.equal(await evaluate("q('[role=switch]').matches(':disabled') && !q('.interaction-reference-field').checkVisibility()"), true);
  live.handle.updateComponent("count", { text: "3 / 12" });
  live.handle.updateComponent("phases", { items: [...items(2), ...items(6)] });
  live.handle.updateComponent("description", { text: "核对上下文、回归条件和异常分支".repeat(5) });
  await show("p", latest);
  await fit("Long task and twelve stages");
  assert.equal(await evaluate("q('dext-ui-steps').hasAttribute('data-vertical')"),true);
  live.handle.updateComponent("phases", { items: items(6) });
  live.handle.updateComponent("count", { text: "6 / 6" });
  live.handle.updateComponent("description", { text: "所有检查已完成" });
  live.handle.updateComponent("status", { text: "已完成", status: "completed" });
  live.handle.close();
  await show("p", latest);
  assert.equal(await evaluate("document.querySelectorAll('.agent-input-history li[data-status=completed]').length"), 6);
  await click(".agent-input-history > summary");
  await click(".agent-input-history .agent-input-disclosure > summary");
  assert.equal(await evaluate("q('.agent-input-history .interaction-summary [data-status=completed]').innerText"), "已完成");
  await click(".agent-input-history > summary");
  const minimal = composeUiForm(ui.Form({
    title: "检查状态", collapsible: true, footer: [], children: [
      ui.Steps({ id: "legacy", statusLabel: "等待确认", items: [{ title: "检查", status: "skipped" }, { title: "运行", status: "waiting" }, { title: "结果" }] })
    ]
  }), true);
  const legacy = openLiveRequest({ form: minimal, status: "waiting" }, {}, undefined, state => { latest = state; }, () => {});
  legacy.start();
  await show("minimal", latest);
  assert.equal(await evaluate(`q('${card} .interaction-actions') === null`), true);
  await click(card + " .interaction-fullscreen-toggle");
  await checkHeader(card, false);
  await click(card + " .interaction-toggle");
  assert.equal(await evaluate(`q('${card} .interaction-fallback strong').innerText`), "运行");
  assert.equal(await evaluate(`q('${card} ol').checkVisibility()`), false);
  assert.equal(await evaluate(`q('${card} .interaction-fallback .step-status').innerText`), "等待确认");
  legacy.handle.updateComponent("legacy", { task: "重试检查", statusLabel: "进行中",
    items: [{ title: "检查", status: "in_progress" }, { title: "运行" }, { title: "结果" }] });
  await show("minimal", latest);
  assert.equal(await evaluate(`q('${card} .interaction-meta').innerText`), "1 / 3");
  assert.equal(await evaluate(`q('${card} .interaction-fallback strong').innerText`), "重试检查");
  await click(card + " .interaction-toggle");
  assert.equal(await evaluate(`q('${card} dext-ui-steps .step-task strong').innerText`), "重试检查");
  await click(card + " .interaction-fullscreen-toggle");
  legacy.handle.close();
  await show("minimal", latest);
  await evaluate("document.querySelectorAll('.agent-input-history details, details.agent-input-history').forEach(el => { el.open = true; })");
  const historicalMarker = ".agent-input-history li[aria-current=step][data-status=in_progress] .step-marker";
  assert.equal(await evaluate(`q('${historicalMarker}').checkVisibility() && q('${historicalMarker}').getAnimations({subtree:true}).length`),
    0, "expanded history retains the current marker without pulsing");
  await input({ userInput: question });
  await resize(720,"dark");
  await click(".interaction-option input");
  await capture("question",card);
  await input({ userInput: { ...question, status: "dismissed" } });
  const fields = ui.Dialog({ title: "构建设置", description: "选择目标平台，检查本次构建的配置。", children: [
    ui.Grid({ minColumnWidth: 200, gap: "lg", children: [
      ui.Input({ name: "project", label: "项目", defaultValue: "Desktop" }),
      ui.Select({ name: "platform", label: "目标平台", options: ["Windows", "Linux"], defaultValue: "Windows" }),
      ui.NumberInput({ name: "jobs", label: "并行任务", min: 1, max: 16, defaultValue: 4 }),
      ui.Input({ name: "profile", label: "构建配置", defaultValue: "Release", disabled: true, required: false })
    ] }),
    ui.Toolbar({ label: "构建选项", compact: true, children: [
      ui.Switch({ name: "cache", label: "启用缓存", defaultValue: true }),
      ui.Switch({ name: "log", label: "详细日志" })
    ] }),
    ui.CheckboxGroup({ name: "checks", label: "构建前检查", options: ["类型检查", "单元测试"], defaultValue: ["类型检查"] }),
    ui.Editor({ name: "command", label: "命令（只读）", mode: "text", readOnly: true, required: false, height: 80, defaultValue: "npm run build" }),
    ui.Alert({ text: "配置已就绪，保存后在下次构建时生效。", tone: "success" })
  ], footer: [ui.Button({ action: "cancel", label: "取消" }), ui.Button({ action: "save", label: "保存设置", variant: "primary" })] });
  await show("fields", { form: composeUiForm(fields), status: "waiting" });
  for (const theme of themes) for (const width of widths) {
    await resize(width, theme);
    await fit("Fields " + width + theme);
    const metrics = await evaluate(`{
      const dialog = q("dialog[open]");
      const controls = dialog.querySelectorAll(".interaction-reference-line, [aria-haspopup=listbox], input[type=number]");
      Array.from(controls, el => [el.offsetHeight, getComputedStyle(el).borderRadius])
    }`);
    assert.deepEqual(metrics, Array(4).fill([32, "6px"]), "Single-line fields " + width + theme);
    assert.equal(await evaluate(`{
      const native = getComputedStyle(q("dialog[open] input[type=number]"));
      const field = q("dialog[open] .interaction-reference-line");
      const text = getComputedStyle(field.querySelector(".view-line"));
      getComputedStyle(field.querySelector(".monaco-editor-background")).backgroundColor === native.backgroundColor
        && getComputedStyle(field.querySelector(".margin")).backgroundColor === native.backgroundColor
        && text.fontSize === native.fontSize && text.fontFamily.startsWith(native.fontFamily)
    }`), true, "Reference and native fields share a palette and type " + theme);
    assert.equal(await evaluate(`getComputedStyle(q('dialog[open] fieldset:disabled .cursors-layer > .cursor')).visibility`), "hidden");
    assert.equal(await evaluate(`getComputedStyle(q('dialog[open] .interaction-code-editor[data-readonly]')).borderStyle`), "dashed");
    const disabled = await evaluate(`{
      const s = getComputedStyle(q('dialog[open] fieldset:disabled .interaction-reference-line'));
      [+s.opacity, s.outlineStyle]
    }`);
    assert.deepEqual(disabled, theme.startsWith("high-contrast") ? [1, "dashed"] : [.55, "none"]);
    if (width === 720 || width === 320) await capture("fields-" + theme + "-" + width, "dialog[open]");
  }
  await show("fields", { form: composeUiForm(fields), status: "closed" });
  const variants = ["primary", "secondary", "outline", "danger", "ghost"];
  const states = ["默认", "悬停", "按下", "禁用"];
  const preview = ui.Dialog({ title: "按钮状态", footer: [], children: states.map((label, row) =>
    ui.Toolbar({ label, children: [
      ui.Text({ text: label, tone: "muted" }),
      ...variants.map(variant => ui.Button({
        action: variant + row, variant, label: variant[0].toUpperCase() + variant.slice(1), disabled: row === 3
      }))
    ] })
  ) });
  await resize(720, "dark");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  const matrix = openLiveRequest({ form: composeUiForm(preview, true), status: "waiting" }, {}, undefined, state => { latest = state; }, () => {});
  matrix.start();
  await show("buttons", latest);
  // Pin the browser's real pseudo-classes so all variants can be compared in one shot.
  await send("DOM.enable");
  await send("CSS.enable");
  const { root } = await send("DOM.getDocument");
  const { nodeIds } = await send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "dialog[open] [data-ui=toolbar] button" });
  assert.equal(nodeIds.length, states.length * variants.length);
  for (const [i, nodeId] of nodeIds.entries()) {
    const row = Math.floor(i / variants.length);
    if (row) await send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: row === 1 ? ["hover"] : ["hover", "active"] });
  }
  const settleButtons = () => evaluate(`Promise.all(Array.from(document.querySelectorAll("dialog[open] .interaction-button"),
    button => Promise.all(button.getAnimations().map(animation => animation.finished)))).then(() => true)`);
  for (const theme of themes) {
    await resize(720, theme);
    await settleButtons();
    const rows = await evaluate(`{
      const ctx = document.createElement("canvas").getContext("2d");
      const alpha = color => {
        ctx.clearRect(0,0,1,1);
        ctx.fillStyle = color;
        ctx.fillRect(0,0,1,1);
        return Math.round(ctx.getImageData(0,0,1,1).data[3] / 255 * 100);
      };
      Array.from(document.querySelectorAll("dialog[open] [data-ui=toolbar]"), row =>
        Array.from(row.querySelectorAll("button"), b => {
          const s = getComputedStyle(b);
          return { bg: s.backgroundColor, color: s.color, border: s.borderColor, opacity: +s.opacity,
            style: s.borderStyle, alpha: [alpha(s.backgroundColor), alpha(s.borderColor)] };
        }))
    }`);
    for (const [i, variant] of variants.entries()) {
      const [rest, hover, active, disabled] = rows.map(row => row[i]);
      if (theme.startsWith("high-contrast")) {
        assert.equal(rest.alpha[1], 100);
        assert.notEqual(hover.border, rest.border);
        assert.equal(disabled.style, "dashed");
        continue;
      }
      assert.equal(disabled.bg, rest.bg, variant + " disabled ignores hover and press");
      assert.equal(disabled.border, rest.border);
      assert.ok(disabled.opacity < rest.opacity);
      assert.notEqual(hover.bg, rest.bg, variant + " hover");
      assert.notEqual(active.bg, hover.bg, variant + " active");
      if (variant === "danger") {
        assert.deepEqual([rest, hover, active, disabled].map(s => s.alpha), [[10,25], [18,40], [25,40], [10,25]]);
        assert.equal(hover.color, rest.color);
        assert.equal(active.color, rest.color);
      }
    }
    await capture("buttons-" + theme, "dialog[open]");
  }
  await send("Emulation.setEmulatedMedia", { features: [
    { name: "forced-colors", value: "active" }, { name: "prefers-reduced-motion", value: "reduce" }
  ] });
  await resize(720, "dark");
  assert.equal(await evaluate(`Array.from(document.querySelectorAll("dialog[open] .interaction-button")).every(b => {
    const s = getComputedStyle(b);
    return s.transitionDuration.split(",").every(t => t.trim() === "0s") && (b.disabled ? s.borderStyle === "dashed" && s.opacity === "1"
      : !b.matches(":hover") || s.outlineStyle === "solid");
  })`), true);
  await send("Emulation.setEmulatedMedia", { features: [] });
  await send("CSS.disable");
  await send("DOM.disable");
  matrix.handle.close();
  await show("buttons", latest);
  await show("r", { form: composeUiForm(review), status: "waiting" });
  for (const theme of themes) for (const width of widths) {
    await resize(width,theme);
    await settleButtons();
    await fit("Review " + width + theme);
    await checkHeader("dialog[open]", false);
    const summary = await evaluate(`Array.from(q('dialog[open] [data-ui="inline"]:has(> [data-ui="code"])').children, item => {
      const { top, bottom } = item.getBoundingClientRect();
      return { top, bottom, center: (top + bottom) / 2 };
    })`);
    assert.equal(summary.length, 4);
    for (const [i, item] of summary.entries()) {
      const previous = summary[i - 1];
      if (previous && item.top < previous.bottom) {
        assert.ok(Math.abs(item.center - previous.center) < 0.5, `Review row ${width}px ${theme}: ${previous.center} vs ${item.center}`);
      }
    }
    const buttons = await evaluate(`Array.from(q("dialog[open] .interaction-actions").children, b => {
      const r = b.getBoundingClientRect(), s = getComputedStyle(b), text = document.createRange();
      text.selectNodeContents(b);
      return { variant: b.dataset.variant, left: r.left, right: r.right, top: r.top,
        metrics: [r.height, s.borderRadius, s.padding, s.borderWidth, s.fontSize, s.fontWeight, text.getBoundingClientRect().top - r.top] };
    })`);
    assert.deepEqual(buttons.map(b => b.variant), ["danger", "outline", "outline", "primary"]);
    for (const [i, button] of buttons.entries()) {
      assert.deepEqual(button.metrics, [32, "6px", "4px 12px", "1px", "13px", "500", buttons[0].metrics[6]]);
      if (i) {
        const prev = buttons[i-1];
        assert.ok(button.top === prev.top ? button.left >= prev.right + 8 : button.top >= prev.top + 40);
      }
    }
    if ([320,1080].includes(width)) {
      await evaluate(`(async () => {
        const fold = q('dialog[open] details');
        const toggle = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Review expansion timed out")), 3000);
          fold.addEventListener('toggle', () => {clearTimeout(timer);resolve();}, {once:true});
        });
        fold.open = true;
        await toggle;
        await Promise.allSettled(fold.getAnimations({subtree:true}).filter(a=>a.id==='dext-disclosure').map(a=>a.finished));
      })()`);
      await fit("Expanded review " + width + theme);
      await capture("expanded-" + theme + "-" + width,"dialog[open]");
      await evaluate("q('dialog[open] details').open=false");
      await settleButtons();
    }
    if (width === 720 || width === 320) await capture("review-" + theme + "-" + width,"dialog[open]");
    if (width === 720) {
      const cancel = "dialog[open] .interaction-cancel";
      const rest = await evaluate(`getComputedStyle(q('${cancel}')).backgroundColor`);
      assert.notEqual(rest, "rgba(0, 0, 0, 0)", theme + " danger cancel has a resting tint");
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: buttons[0].left + 12, y: buttons[0].top + 12 });
      await settleButtons();
      assert.notEqual(await evaluate(`getComputedStyle(q('${cancel}:hover')).backgroundColor`), rest);
      await capture("review-" + theme + "-danger-hover", "dialog[open]");
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
      await settleButtons();
      await evaluate("q('dialog[open] .interaction-cancel').focus()");
      await key("Tab", 9);
      await key("Tab", 9, 8);
      assert.equal(await evaluate(`document.activeElement.matches("dialog[open] .interaction-cancel:focus-visible")
        && getComputedStyle(document.activeElement).outlineStyle === 'solid'`), true);
      await capture("review-" + theme + "-focus", "dialog[open]");
      await evaluate("document.activeElement.blur()");
    }
  }
  await resize(320, "dark");
  await click("dialog[open] [role=tab]:nth-child(2)");
  await fit("Long file paths and URLs");
  assert.equal(await evaluate(`{
    const paragraph = q('dialog [role=tabpanel]:not([hidden]) .markdown-body p');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    paragraph.innerText.includes('https://example.com/') && range.getClientRects().length > 1 && paragraph.scrollWidth <= paragraph.clientWidth + 1
  }`), true);
  await click("dialog[open] [role=tab]:first-child");
  await resize(1080, "dark");
  await click("dialog[open] .interaction-fullscreen-toggle");
  await click("dialog[open] summary");
  await fit("Fullscreen");
  await capture("fullscreen","dialog[open]");
  await key("Escape",27);
  assert.equal(await evaluate("q('dialog').open && !q('dialog').classList.contains('interaction-fullscreen')"),true);
  console.log("PASS button states, review layout and focus, design matrix, collapse, live settings, session restore, history, question and fullscreen");
});
