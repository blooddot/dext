# 工作流与 API 参考

[English](workflows.md) | 简体中文

[返回 README](../README.zh-CN.md)

在 Code 模式中组合调用，再将重复流程保存为项目 API。本文包含 Code 轮次运行的 TypeScript 模块、内置 API、代码引用、自定义 API、Skills 和对话历史的详细说明。

[工作流语言](#工作流语言) · [内置 API](#内置-api) · [模板](#模板) · [文件与选区引用](#文件与选区引用) · [自定义 API 与 Skills](#自定义-api-与-skills) · [对话历史](#对话历史) · [导入、Skills 与规则](#导入skills-与规则) · [自定义结果类型](#自定义结果类型) · [执行与预览](#执行与预览)

## 工作流语言

Input 使用 Monaco，Code 模式入口和底部工具栏保持原位。Code 中 Enter 换行，Ctrl/Cmd+Enter 执行；聊天模式沿用发送设置，Shift+Enter 换行。补全列表打开时 Enter 接受建议。

补全、悬浮说明、参数提示和诊断由 Monaco 的 TypeScript 服务提供，且**只在 Code 模式**生效:Agent、Chat、Plan 模式编辑的是纯文本,输入提示词不会出现任何 TypeScript 符号建议。在 Code 模式下,输入调用触发字符可显示参数提示,Esc 关闭提示,Ctrl/Cmd+Shift+Space 手动唤起。F12 或 Ctrl/Cmd+点击跳转到生成的 `dext` 声明。输入区按当前 VS Code 主题着色——颜色和斜体/粗体都照搬,标识符与括号标点同样着色;对话里 Code 轮次的源码也由同一套语法与主题着色,因此记录看起来就和当初输入的一致。Agent、Chat、Plan 的提示词在对话里同样保持纯文本。

文件与图片标签可整体选择、删除及撤销，复制、保存草稿和执行时保留完整 `@path`。标签过长会缩短显示，可悬浮查看完整路径；光标在标签旁时 Alt+Enter 打开引用，Ctrl/Cmd+Shift+V 粘贴原文。引用是整体对象，修改路径时删除后重新插入；原生查找针对普通编辑文本，不搜索标签内隐藏的完整路径。

在 Code 模式中，自然语言需要写在 API 的字符串参数中；无法通过 TypeScript 编译的普通文本会产生编译错误。

```ts
import { agent, apply, ask } from "dext";

const analysis = await ask({ input: "解释这段实现，并提出重构要求：" });

const edited = await agent({
  input: "实现所需的重构",
  apply: false,
});

// 只以文本汇报结论，不产出补丁。
const summary = await agent({
  input: "总结重构方案",
  apply: false,
  patch: false,
});

// 补丁已自动处理并清空；重复 apply 确定性返回 unchanged。
const applied = await apply({ result: edited });
```

Agent 返回的任何 patch 都会在调用完成前自动通过现有 `apply()` 能力应用，包括 `apply: false` 的结果；不再等待人工审核。`apply: true` 的直接写入权限保持不变，可校验匹配的已写入内容会跳过。`apply: false` 只限制 Agent 进程直接写入，不再阻止宿主应用结果。需要只读结论时同时使用 `apply: false, patch: false`。

自动尝试后返回的 `AgentResult.patch` 会被清空（包括 conflict/unchanged），`summary` 包含应用状态与原始错误；因此再次 `apply({ result })` 确定性返回 `unchanged`，不会重复写盘。执行记录另存应用结果，Conversation 与 History 显示一行文件数或真实错误。公开 `apply()` 对程序自行构造的 patch 仍按原有范围、内容、哈希和工作区校验处理。旧历史中的补丁标记为已忽略，加载历史不会写盘。

一个 Code 轮次就是普通的 ES 模块。完整 TypeScript 语言都可用：变量、函数、类、`if`/`for`/`while`、`try`/`catch`、`async`/`await`、标准库，以及工作区能解析的任意 Node 内置模块或 npm 包。入口文件按 ESM 导入，因此顶层 `await` 可用。

Dext 把文件放在每个工作区一个长期存活的 Node 子进程中运行；在 VS Code 内该进程由 Electron 二进制以 `ELECTRON_RUN_AS_NODE=1` 启动。每次运行都会用新的 generation 重新注册模块加载器，因此工作区模块都会重新求值，模块级状态不会在运行之间泄漏。取消轮次会终止内核，下次运行会启动新的内核；用户代码崩溃不会影响扩展宿主。一次运行可以并发调用 Dext API（例如使用 `Promise.all`），`dext.workflow.maxConcurrency`（默认 4，最大 16）限制同时在途的调用数，超出的调用排队等待。

不再有独立的工作流语言，也没有需要学习的解释器。旧 Python 风格 `.dx` 语言的文件不会被读取：可用 `node scripts/migrateDxToTs.mjs <file.dx>` 迁移，它会改写能确定的部分，并报告需要人工完成的部分。

一次运行只要还在等待 Dext API 就不算结束。没有写 `await` 的调用（`commit()` 而不是 `await commit()`）同样会让轮次保持开启，直到它返回；它失败则整次运行失败——这样调用启动的 agent 不会在面板已经停止更新之后还在后台继续跑。运行不会为此报告任何东西：没有 await 的调用就是普通 TypeScript，类型上本来就写着它返回的是 promise。需要读取结果就写 `await`。

### 文本与取值表达式

表达式就是普通 TypeScript。Dext 不参与求值：整个模块由内核执行，因此任何 JavaScript 表达式的行为都和在 Node 中完全一致。

| 形式 | 示例 | 说明 |
| --- | --- | --- |
| 模板字符串 | `` `${answer.text} (${checked.exit_code})` `` | 可插入任意表达式 |
| 字符串拼接与数值运算 | `"Review: " + text`、`2 + 3 * 4`、`7 / 2`、`2 ** 8` | `7 / 2` 为 `3.5`；整除请用 `Math.floor(7 / 2)` |
| 数组与对象 | `["a", "b"]`、`{ id, label }` | 字面量、展开和解构都正常可用 |
| 索引与切片 | `text[0]`、`text.slice(1, 4)`、`[...text].reverse()` | `slice` 的结束下标不包含在内；字符串不可变 |
| 成员判断与查找 | `text.includes("done")`、`list.indexOf(value)`、`"key" in record` | 按值自身支持的方法使用 |
| 相等比较 | `a === b`、`a !== b` | 严格相等；`==` 会做类型转换 |
| 大小与逻辑运算 | `a < b`、`a && b`、`a \|\| b`、`!a`、`a ?? b` | 操作数遵循 JavaScript 常规规则 |
| 可选链 | `result.patch?.title ?? ""` | 值存在时才读取字段 |

`Math`、`JSON`、`Number`、`String`、`Array`、`Object`、`Date` 都是标准内置对象，Dext 不再维护自己的字符串方法或纯函数清单。旧语言的部分写法没有直接对应：f-string 和 `%` 格式化改用模板字符串，`//` 改用 `Math.floor`，元组改用数组，`int(value)` / `float(value)` 改用 `Number(value)`。

普通赋值不是工作流步骤。`ask`、`plan`、`agent`、`template`、`skill` 接受 `echo`：未传 `echo: true` 时该步骤不进入 Output，结果仍返回给调用方。`ui.render` 默认将只读组件树追加到 Output。交互式 UI 调用、`terminal`、`apply` 和 `mcp.*` 的结果保留给调用方。`console.log`、`console.error` 会额外产生进程输出步骤，只携带文本，没有调用信息，也没有耗时。

旧解释器的资源上限（`while` 迭代次数、`range` 大小、折叠元素数量、导入深度）随解释器一起移除，改用 Node 和 TypeScript 自身的限制。

## 内置 API

- 在 **Resources** 中选择 **New API / New Rule / New Skill**，会启动 Code 并显示对应的 `api.create` 调用。在表单内确认 **Project / Global** 范围，描述需求并点击 **Create**。Dext 校验主文件和配套文件，创建并打开主文件。点文件名可选择关联文件，API 还可查看执行流程。文件未被修改时，可用 **Undo creation** 撤销本次创建。继续在原对话中描述修改，在 VS Code 差异视图核对后用 **Apply** 写入。保存冲突会保留草稿。切换保存范围会复制关联文件。
- **New MCP** 先生成可编辑的连接配置。核对命令或地址后点击 **Discover tools**，勾选所需工具，点击 **Save MCP**。**New Skill → Skill from GitHub** 从 GitHub 导入时，核对候选和文件后点击 **Install**。
- `ask({ input, workspace?, cli?, model?, echo? }) -> AskResult`：只读解释和分析。
- `plan({ input, save=true, location?, workspace?, cli?, model?, echo? }) -> PlanResult`：创建、维护和执行实施计划；`save=false` 只返回计划文本，不写文件也没有 `planPath`；`location`（`"global"` 或 `"workspace"`）决定这次保存到哪里，缺省跟随 `dext.storage.location`。
- `agent({ input, apply=true, patch=true, workspace?, cli?, model?, echo? }) -> AgentResult`：执行持续性任务；`patch=false` 时只以 text 汇报结论，不产出补丁。
- `template({ input, source, values={}, workspace?, cli?, model?, echo? }) -> TemplateResult`：按模板文件渲染文本（见[模板](#模板)）。
- `apply({ result }) -> ApplyResult`：`AgentResult` 没有 patch 时返回 unchanged；非法 patch 仍然报错。
- `terminal({ command, cwd=".", env={}, timeout_ms=120000 }) -> TerminalResult`：在平台 Shell 中运行任意终端命令；`env` 可传入仅对此命令有效的字符串环境变量。
- `skill({ skill, input, apply=false, workspace?, cli?, model?, echo? }) -> SkillResult`：使用指定 Skill 执行任务；默认只读，`apply: true` 才允许写入与执行命令。
- `mcp.<server>.<tool>({...})`：调用已配置的 MCP 工具。
- `ui.select | ui.radio | ui.checkbox | ui.input | ui.confirm | ui.alert | ui.form`：见 [UI 交互与表单](#ui-交互与表单)。

它们都是 `dext` 模块的导出：

```ts
import { ask, agent, ui } from "dext";
```

每次调用只接收一个命名参数对象，返回可 JSON 序列化的 Promise 值。`cli` 与 `model` 可逐次覆盖；`reasoning` 与 `speed` 是 Codex `model` 对象里的字段，各 CLI 的写法见 [Agent 配置](agents.zh-CN.md#通用配置)：

```ts
const answer = await ask({ input: "解释这段代码", cli: "claude", model: "sonnet" });
```

Node 内置模块和工作区依赖可以直接使用，因为代码运行在真正的 Node 进程中：`import fs from "node:fs/promises"`、`import path from "node:path"` 与在任何其他 Node 程序里完全一致。没有能力闸门，也没有 `node.*` 或 `js.*` 命名空间：内核中由模型编写的代码拥有用户的完整权限。`terminal` 和 `apply` 不再有确认弹窗；现有的工作区信任检查仍然存在，但已不再是安全边界。

**Dext: View Resources** 打开资源页。**Project** 与 **Global** 两个页签列出该作用域里的文件 API、MCP 清单、规则和 Skill；**Dext** 页签列出 Dext 自带的可调用 API，以及旁边的只读 **node** 与 **js** 参考：每个 Node 内置模块一条（`node:fs/promises`、`node:path`、`node:url`…），Node 或 ECMAScript 提供的每个全局量一条（`process`、`Buffer`、`fetch`、`setTimeout`、`JSON`、`Array`、`Intl`…）。这份参考直接由声明文件生成——`@types/node` 与 TypeScript 自带的 `lib.es*.d.ts`——因此每个签名都是编辑器与内核真正解析到的那个签名，每段说明都是声明里原本的 JSDoc，没有任何说明是手写的。打开条目会列出它的全部成员及其签名、参数、返回值和文档，模块名一行的 **Copy** 按钮会复制精确的模块标识符。这些条目说明的是代码可以 `import` 或作为全局量读取的内容；它们不是 Dext API，因此没有 Insert reference 操作，也不能以 `node.*` 或 `js.*` 的形式调用。

`print` 已移除。`console.log(...)`、`console.error(...)` 会被捕获为进程输出步骤并转发到真实输出流，但它们不是 Dext 结果：没有调用信息，也没有耗时。需要类型化结果时请返回值或调用 API。

内核与扩展宿主通过 JSON 通信。Dext 会忽略普通对象中值为 `undefined` 的属性，拒绝顶层值或数组元素为 `undefined` 的数据。函数、Symbol、`bigint`、非有限数字（`NaN` 与 `±Infinity`）、`Map`、`Set`、`Buffer`、类型化数组和循环引用都无法传递。常规 API 调用会将 `Date` 转为 ISO 字符串，接受实现了 `toJSON()` 的类实例，嵌套上限为 64 层。UI 组件树及其更新只接受普通 JSON 数据，另有大小和深度限制。报错会指出具体路径，例如 `{ cache: new Map() }` 会在 `cache` 处报错。

### 组合内置操作

在 Code 会话中按需选用下列片段。将示例路径、服务和包名换成自己的目标。`echo: true` 展示结果，省略时仍会执行必要的选择和确认。操作需在可信的本地工作区运行。

```ts
import { api, problems, review, skills, history } from "dext";

await api.flow({ path: "team/explain.ts", echo: true });
await api.verify({ mcp: "docs", echo: true });

const errors = await problems.list({ severity: "error", limit: 20 });
if (errors.items.length) {
  await problems.fix({ ids: errors.items.map(item => item.id), echo: true });
}
const notes = await review.collect({ interactive: true });
if (notes.items.length) {
  await review.fix({ ids: notes.items.map(item => item.id), echo: true });
}

const pack = { pack: "demo", scope: "project" } as const;
if ((await skills.check(pack)).updateAvailable) {
  await skills.upgrade({ ...pack, echo: true });
}

const recent = await history.list({ limit: 1 });
if (recent.items.length) {
  await history.changes({ sessionId: recent.items[0]!.id, echo: true });
}
```

- `api.flow` 只分析静态调用。`api.verify` 省略 `mcp` 时可选择服务，返回 `passed`、`failed`、`unavailable` 或 `cancelled`。
- `problems.list` 默认读取工作区错误和警告，可按 `path`、`source`、`severity`、`limit` 筛选。`review.collect` 默认只读，收集不会消耗评论。两种 `fix` 都要审核补丁后才可应用。`conflict` 表示需要刷新，`partial` 表示仍有待处理项，`unverified` 表示没有足够的诊断反馈。
- `skills.list` 默认包含项目和全局包。`skills.check` 只比较，不更新元数据。`skills.upgrade` 一次审核、逐包提交。`skills.install` 与 `skills.update` 仅运行已安装包的同名脚本。缺少目标会先询问，脚本须单独确认。
- `history.list` 默认从 `offset: 0` 读取最近 50 个未归档会话，`archived: true` 仅查归档项，`query` 搜索标题。`history.changes` 保留各轮次的来源和快照可用性。`history.export` 返回 Markdown，展示时可预览，`save: true` 可请求保存。`history.summarize` 确认后将输入和回答发送给只读模型，超过 24,000 字符时保留首尾。以上三个方法可指定 `sessionId` 和可选的 `turnId`。

### 计划文档

Plan（包括 `plan()`）是统一的规划入口。Plan 回合先调研工作区再写出计划文档；Build 会重新读取该文件，因此执行的是用户在编辑器里改过的内容。任务进度通过计划任务列表上报，完成判定依赖这些上报而不是文字声明。自定义 `.dext/rules/plan.md` 只改变表达方式。没有新增 Spec 模式、`spec()` API 或执行引擎。

Plan 轮次同时返回一段对话回复和一份 Markdown 计划文档，Dext 将它保存为 `.plan.md`。从代码调用 `plan()` 的保存方式相同：`save` 默认为 `true`，结果带有 `planPath`；`save: false` 只返回文本。`location` 只为这一次调用选择 Dext 的 global 存储或项目计划目录，不会改动 `dext.storage.location` 与 `dext.planDirectory`。`global` 存储下 `planPath` 是文件的绝对路径，任何 Node `fs` 调用都能读取；`workspace` 存储下仍是计划历史所保存的工作区相对计划路径。写入失败会让这次调用失败；空计划或工作区不受信任时不会返回 `planPath`，而不是返回一个不存在的路径。

每个会话可以关联一份计划。在 Plan 里生成或选中计划后，手动切换到 Ask 即可围绕它提问。点击文件名打开原文，使用下拉菜单换一份计划，点击 Edit 返回 Plan 继续修改。× 只解除关联，文件仍保留。Agent 和 Code 会隐藏工具栏，切回 Ask 或 Plan 后恢复。Build 成功完成后解除关联，停止或失败时保留计划以便继续。

Ask 按需查阅最近保存的文档，默认只回答当前问题。Plan 保存完整文档，在对话里展示方案或修改摘要。阶段、任务和用户验收数量来自文档，修订时会显示任务数量的变化。变更文件采用每行一个路径的反引号项目列表时也会统计文件数量。

内置模板的标题、表头、图注和验证说明跟随 `dext.outputLanguage`，支持简体中文、繁体中文、英语、日语和韩语。`native` 由模型根据请求选择，`auto` 跟随操作系统首选语言。修订时默认保留原文档的语言，可以明确要求翻译。代码、命令、路径和协议标记保持原样。

简短计划包含方案概览、目标、设计方案、变更文件、任务和自动验证。现状与背景、关键决策、待确认事项、用户验收、风险与回退和范围说明按需添加。中文版使用 `## 任务` 和 `## 用户验收`，任务行可以写成 `1. [ ] 更新缓存。验证：npm test`。已有英文标题仍然可用。设置入口、工作区覆盖关系和隐藏思考语言的限制见 [Agent 配置](agents.zh-CN.md#交互语言)。

图示就是文档里的普通 `mermaid` 围栏代码块。打开计划后按 `Ctrl+Shift+V`（macOS 为 `Cmd+Shift+V`，或选择 **Open Preview to the Side**），由 VS Code 内置的 Markdown 预览渲染；Dext 不新增渲染器或预览命令。指令要求每张图保持克制——最多 12 个节点、3 个子图，节点标签加引号，不使用 HTML 或自定义样式——并在图后保留一句文字说明，因此原始 Markdown 仍可读，在不支持 Mermaid 的环境里含义也不会丢。

执行计划时，`## Tasks` 也是 Dext 任务面板的输入。每个任务都应是扁平的顶层编号复选框。Dext 会解析该章节里的每一行 checklist，所以嵌套 checklist 会产生幻影任务；`##` 子标题会结束该章节，只有 `###` 阶段标题可以用于分组。面板按阶段一行显示，带 `已完成/总数` 的计数，展开后能看到每个子任务自己的状态，因此没做完或失败的子项仍然可见；没有任务的阶段不显示。Dext 按顺序把解析出的任务编号为 `plan-1`、`plan-2`，新任务保持未勾选。

`## Acceptance` 是同一面板的另一半：只能由用户在自己的环境、界面或业务系统里完成的检查。Dext 把它算作独立的一组，带自己的 `已勾选/总数` 头部，因此 `17/17` 任务配上 `0/3` 验收读起来就是“Agent 做完了，用户还没确认”。验收只能由用户勾选，Agent 的任务上报永远不会触及这一组，验收项也不会作为开发任务出现。验收既不会阻断执行，也不会触发续跑：所有任务上报完成且最终验证通过，本轮就结束。没有 `## Acceptance` 的计划不受影响——不需要迁移，执行、续跑与完成判定与改动前完全一致。

要替换这套模板，请在工作区创建 `.dext/rules/plan.md`。它的内容会成为完整的计划文档指令，因此项目可以使用自己的章节；分隔对话回复与计划文档的响应分隔符由 Dext 追加，不属于可覆盖的规则。Dext 仍会应用已配置的交互语言，因此自定义模板保留自己的标题与结构，正文则遵循 `dext.outputLanguage`。

### 模板

rules 只能"请求"模型遵守模板，模型一旦漂移，输出结构就跟着变。`template` 消除了这一点：模型只填模板声明的字段，标题层级、章节顺序和列表符号都由 Dext 依据模板文件渲染。模型因此无法新增、改名、重排或删除章节。

只要 API 的产物是一份文档——发布说明、报告、changelog 条目、生成的脚手架代码——就用它：骨架写进模板文件，模型只填字段，而不是让它自由写散文再用代码拼 markdown。这样以后改版式不用碰 API 代码。

模板是带 YAML front matter 的文本文件：必须声明 `format`，再逐字段声明，正文用 `{{字段}}` 占位。字段可以只写一句说明，也可以写成映射：

```markdown
---
dext-template:
  format: markdown
  number: 四位数字编号，例如 "0081"
  title: 简短标题，体现决策内容
  status:
    type: enum
    values: [accepted, rejected, deprecated]
    description: 决策状态
  positive:
    type: lines
    description: 正面后果，每条一行
  sources:
    type: lines
    optional: true
    description: 外部来源；纯项目决策留空
---

# ADR-{{number}}: {{title}}

## 状态

{{status}}

## 后果

### 正面

- {{positive}}

## 参考资料

- {{sources}}
```

- `format` 必填，取 `markdown`、`text`、`json`、`toml` 或 `yaml`，属于模板而不是调用参数。它在读取模板时就被解析，所以写错或漏写会在这里直接报错，而不是靠文件名去猜。markdown 才启用下面那套章节规则，其余格式按字面渲染。`json`、`toml`、`yaml` 会在渲染后再解析一次，因此渲染结果不是合法文档的答案会被拒绝，并带着解析器自己的报错再问一次。`format` 是保留名，字段不能占用。
- `type` 取 `string`（默认）、`lines` 或 `enum`。`enum` 必须给出 `values`，取值按此校验。
- `lines` 字段是换行分隔的列表。每个条目重复占位符所在的那一行，所以模板里的 `- ` 前缀就是列表符号；模型多加的列表符号只在 markdown 模板里会被去掉，其他格式里它属于值本身。`separator` 插在这些重复行**之间**，缩进仍由占位符所在行自带，所以 JSON 数组写 `separator: ",\n"`，行末不要再写逗号。
- `optional: true` 允许字段为空：占位符所在行消失；若该章节因此没有内容（markdown 模板），标题也一并消失——上面 `sources` 就是这样在纯项目决策里整节不出现。
- 声明的字段必须都在正文出现，正文的占位符也必须都已声明，不一致会在读取模板时直接报错。
- `values` 固定由 Dext 掌握字段：这些字段不会出现在模型契约里，且始终覆盖模型返回值，因此编号、模块名这类事实不会交给模型决定。取值同样按模板校验。
- 调用只返回 `text`，不写任何文件。要不要落盘、落到哪里，由调用方决定：`fs.writeFile(path, created.text)`。如果文件名要跟着某个字段走，那个字段就是调用方自己的值——用 `values` 传进去，并在路径里复用同一个变量，这样文件名和正文不可能不一致。

同一套模板契约也能渲染任意文本格式，所以 JSON 产物同样是模板：

```markdown
---
dext-template:
  format: json
  name: 包名，kebab-case
  version: 版本号，例如 0.1.0
  keywords:
    type: lines
    separator: ",\n"
    description: 每行一个关键词，每个写成带双引号的 JSON 字符串
---

{
  "name": "{{name}}",
  "version": "{{version}}",
  "keywords": [
    {{keywords}}
  ]
}
```

字段值是**原样**插到占位符位置上的，所以某个位置需要什么引号、什么标点，由该字段的 `description` 说明；而周围的骨架（包括数组元素之间的逗号）来自模板。声明了解析格式后，渲染本身就成了模型契约的一部分：渲染结果解析失败即校验失败，走同一次自动修复，诊断就是解析器的报错；而 `z.toJSONSchema` 仍然只把普通字段 schema 发给 Codex 和 Claude。`format` 是保留的选项而非字段，永远不会作为字段交给模型。

调用只返回渲染出的文本，所以怎么用它由工作流决定——下面 `number`、`slug` 来自工作流自己的作用域，经 `values` 进入模板，并让文件名和正文里的编号保持一致：

```ts
import { template } from "dext";
import fs from "node:fs/promises";

const number = "0081";
const slug = "medoid-selection";

const created = await template({
  input: "记录我们刚确定的 medoid 选择决策。",
  source: ".agents/skills/adr/references/adr-template.md",
  values: { module: "optimize", number, slug },
});
await fs.writeFile(`docs/decisions/${number}-${slug}.md`, created.text);
```

该调用是只读的：它不会改动工作区，因此输出不符合模板（包括渲染结果不是合法的 json/toml/yaml）时总能走一次自动修复；它也从不决定落盘位置，所以同一个模板可以渲染到任意路径——需要跟着字段走的文件名，由调用方用它自己传入的值拼出来。Codex 和 Claude 会直接拿到模板字段作为原生结构化输出 schema；DeepSeek Harness 的 ACP 协议没有 schema 字段，其输出改由 Dext 按同一契约校验。模板内容会进入 Agent 指令，因此只能取自受信任的本地工作区与 Dext 自己的全局存储：查找顺序为工作区的 `.dext/templates`、Dext 全局存储的 `templates`，同名时靠前的位置优先。（全局 API 的模板就放在后者。）

上面的 `?` 表示可选参数，是文档记法。

项目 API 以 TypeScript 模块存放在 `.dext/api/` 中。模块按其在 `.dext/api` 下的路径导入，例如 `.dext/api/workflow/feature.ts` 对应 `import { feature } from "dext/api/workflow/feature"`。全局 API 存放在 Dext 全局存储中，可供所有工作区使用；同名项目 API 优先。`dext.apiDirectories` 设置可以增加更多工作区相对 API 目录，`.dext/api` 始终最先查找。

项目 API 可以直接组合类型化 MCP、`agent` 和 UI 调用，不需要导入中间阶段 API。例如，功能开发工作流可以先读取上下文、制定计划，经 `ui.confirm` 确认后实现，再确认并验证。规则存放在 `.dext/rules/`，由各 Agent 阶段显式指定使用顺序；代码生成、提交这类需要确认的操作仍然是显式的 UI 闸门。

UI API 返回结果后会继续执行工作流，不需要注册单独的回调。后续步骤需要结果时，先赋值：

```ts
import { ui } from "dext";

const confirmation = await ui.confirm({ message: "应用这次修改吗？" });
if (confirmation.confirmed) {
  console.log("继续执行");
}
```

交互完成后，所选值、确认状态或输入文本也会出现在 Output 和 History 中。

返回结果的 API 使用统一的 `Result` 契约。公开结果类型包括 `ask`、`plan`、`agent`、`template`、`apply`、`terminal`、`skill`、`ui`、`mcpRaw` 和结构化 MCP 工具生成的 `mcp.<server>.<tool>`。`ask`、`skill`、`template` 是同一种 `{ kind, text }` 形状的三个名字；`PatchResult` 不是结果类型，而是 `AgentResult.patch` 的形状。结果变量和字段（如 `AgentResult.patch`）由生成的声明提供类型，因此补全和悬停说明在输入区与 `.dext/api/*.ts` 中都能工作。Agent CLI 接收的前序结果是带版本号的 `dext-result` JSON 数据，而不是直接插入字符串。

`ask` 始终只读。`skill` 默认只读，传入 `apply: true` 时与 `agent` 同档——因为命令执行能力只随写档发放。`agent` 和 `plan` 使用输入区域选择的写入范围；在受信任的本地工作区中，`Workspace write` 将编辑限制在所选工作区。Code 模式没有权限选择器，因此其中的 `agent({ apply: true })` 调用默认使用 `Full access`。Dext 可以在自身管理的全局存储中保存计划文档。两者的 `workspace` 都默认为当前项目根目录。

```ts
const answer = await ask({ input: "解释这段代码：" });
const result = await agent({ input: "实现所需的修改" });
```

`terminal` 仅适用于受信任的本地 `file` 工作区。`cwd` 必须位于工作区内，超时上限为 10 分钟，捕获的输出大小也有限制。它不会弹出确认，因此由工作流决定哪些命令可以安全运行。返回状态为 `"succeeded"`、`"failed"` 或 `"timed_out"`；非零退出码会返回类型化的失败结果。

`console.log` 和 `console.error` 会在 Dext Output 中展示内容，并转发到进程输出流，但不会写入集成终端。字符串和基本类型显示为文本；对象或数组按缩进 JSON 渲染，且**不限深度**，所以带嵌套的载荷会完整到达，而不是变成 `util.inspect` 的 `[Object]`；JSON 装不下的值（`Map`、循环引用）退回 `util.inspect` 全深度渲染。格式化占位符与空格拼接仍由 Node 负责，因此 `console.log("标签", payload)` 仍是"标签 + 值"的读法。

## 文件与选区引用

上下文通过 API 字符串参数中的可读 `@path` 标记附加：

- 复制 VS Code 选区，或选择文件、文件夹时，会插入 `@workspace/path` 标记；选区还会带上 `#Lstart,startChar-Lend,endChar` 范围。工作区外的文件用 `@file:///...` 标记引用，选区同样带上范围。本身没有路径的文档（diff 视图、本地历史快照、未保存的编辑器）没有可指向的标记，Dext 不插入任何内容并给出提示，文本仍作为普通输入，不会被复制成附件。
- 目录标记以斜杠结尾，只引用目录，不读取或展开目录内容。
- 标记会渲染为整体引用块，可整体删除，并支持撤销和重做。加载旧数据时，原有的标记、f-string 和嵌套引号引用形式会迁移为此形式。

选中编辑器里的代码（工作区内外均可）并短暂停顿后，活动光标附近会出现 **Add to Dext** 悬浮入口。浮层覆盖在编辑器上，不插入额外行、不挤动代码，也不会抢走键盘焦点；点击即可把该段代码的位置引用加入 Input。浮层的样式和位置由 VS Code 控制，可能与符号提示共用同一个浮层。在设置中切换 `dext.selectionActions.enabled` 可立即显示或隐藏该入口。正文、文件列表和文件标签的右键入口统一为 **Add to Dext**，不受选区入口开关影响。在文件列表中多选后执行，会一次性加入全部选中项。

在资源管理器、“打开的编辑器”列表、文件标签或没有文字选区的文件正文中按 Ctrl+C（macOS 为 Cmd+C），再到 Dext Input 按 Ctrl+V，即可插入原文件路径的引用。支持多文件和图片文件，不会生成附件。编辑器悬浮提示显示时，Ctrl+C 保留 VS Code 原本的内容复制行为。Ctrl+Shift+V 粘贴纯文本而不是引用。凡是 VS Code 自己有复制行为的地方都保持原样：资源管理器里复制后仍可把文件本身粘贴到资源管理器——同一窗口或另一个窗口都行，文件正文没有选区时仍复制整行；只有“打开的编辑器”和编辑区标签这类本身没有复制快捷键的位置才只写入路径文本，渲染 webview 面板的标签里 Ctrl+C 仍复制选中的文字。将 `dext.copyFilePathOnCopy` 设为 `false`，可停止复制时暂存文件路径。

将鼠标悬停在编辑器标出的错误或警告上，点击 **Add to Dext**，即可将文件位置、严重程度、来源、编号和诊断信息加入草稿。鼠标所指位置有多条错误或警告时，会一起加入。

选中终端输出，点击终端标题栏或右键菜单中的 **Add to Dext**，即可把选中的文字作为日志附件加入草稿。也可以按 Ctrl+Shift+C（macOS 为 Cmd+C）复制，再到 Dext 输入框粘贴。Ctrl+C 仍可中断正在运行的命令。

标记在提交的输入中保持可读文本，Dext 不会把文件内容展开进提示词，由 Agent 自行读取引用的文件。`ask`、`agent`、`plan`、`template` 的 `input` 都接受这些标记。

输入区使用 Monaco 的 TypeScript 编辑器，高亮、缩进、括号匹配和原生编辑行为都来自 TypeScript 语法。Code 模式就是普通 TypeScript，不多做别的事：Dext 会把生成的 `dext` 声明、工作区自己的 `.dext/api` 模块以及 Dext 全局存储中的 API 作为 extra lib 注入，并沿用生成工程给 VS Code 的那套 `dext/api/*` 映射（全局模块使用一个追加在项目候选之后的虚拟目录）；此后补全、自动导入、参数提示、悬浮文档、转到定义和诊断都由编辑器自身的 TypeScript 服务提供。因此 `import { commit } from "dext/api/git/commit"` 在输入区能解析、能类型检查，模块说明符和具名导出也像其他模块一样补全。还没导入的导出会连同绑定它的 import 一起补全——输入 `ask` 会给出 `ask` 和 `import { ask } from "dext";`，输入 `commi` 会给出工作区 API 自己的 `commit` 和 `import { commit } from "dext/api/git/commit";`；在 `import { … } from "…"` 里面则只给该模块的导出、不带额外编辑。这些名字都是从声明和 API 源码里读出来的，绝不按名字形状猜：`git` 是目录而不是导出，所以输入它没有任何提示，旧 `.dx` 那种限定调用也不会被翻译。运行里仍然用了这些名字却没有导入时，报错会直接给出该写的导入：`git is not defined` 后面跟着 `use: import { commit } from "dext/api/git/commit";`。

### 使用 ref 读取引用

在 Code 中从 `dext` 导入 `ref`。自定义 API 可以用 `FileRef` 限定单个文件，用 `Ref` 接收单个结构化引用，用 `readonly Ref[]` 接收多个引用。参数支持多种输入时直接声明联合类型，例如 `string | Ref`。粘贴、拖放和 Add to Dext 会根据参数类型插入字符串或构造调用。已有字符串中的 Chip 保留原有形式。

```ts
import { ref, type Ref } from "dext";

export async function analyze(target: string | Ref | readonly Ref[]) {
  const sources = await ref.resolve(target);
  return sources.map(source =>
    source.kind === "codeRef" ? source.content : source
  );
}

await analyze("@src/Test.ts#L10,1-L30,1");
await analyze([ref.file("src/Test.ts"), ref.dir("src")]);
```

- `ref.file`、`ref.dir`、`ref.attachment` 构造路径引用。`ref.selection()`、`ref.activeFile()`、`ref.symbol(name)` 在使用时定位当前编辑器或工作区符号。构造引用不会读取文件。
- `ref.parse(text)` 按顺序返回每个 Chip 的 `ref`、`expression`、`start` 和 `end`。字符串偏移从 0 开始，结束位置不包含在内。`ref.isRef(value)` 可用于类型收窄。
- `await ref.resolve(input)` 始终返回数组，保留重复项和输入顺序。空输入、普通文本、裸路径、普通 URL 和未识别的标记不产生引用。构造时会拒绝错误范围，读取失败时整个调用抛出带索引的错误。需要部分结果时可逐项调用。
- 读取要求可信的本地工作区。文件优先使用 VS Code 当前文档，包含未保存的编辑。文本中的行列从 1 开始，结构化范围从 0 开始，列按 UTF-16 计，结束位置不含在内。外部路径可以显示和打开，不能通过 `ref.resolve` 任意读取。Dext 的全局附件按存储引用定位。
- `ResolvedRef` 按 `kind` 区分结果。`codeRef` 含文本，`dirRef` 不展开目录，`media` 提供图片或视频的 `mediaType`、`uri` 和 `path`。`ref.snapshot(source)` 接收单个 Dext 快照，`review` 保留 `side`、范围和原文，`output` 保留所选回答。
- 仅需传给模型时可写 `await ask({ input: ref.selection() })`。`ask`、`agent`、`plan`、`template` 都接受 `string | Ref | readonly Ref[]`。只处理本次调用传入的引用。`resolve` 的结果不会自动发送给模型或追加到步骤历史。

## 自定义 API 与 Skills

自定义 API 位于 `.dext/api/**/*.ts`。目录片段构成命名空间，每个文件都是普通的 ES 模块：

```ts
// .dext/api/team/analyze.ts -> "dext/api/team/analyze"
import { ask, type AskResult } from "dext";

export async function analyze(input: string): Promise<AskResult> {
  return await ask({ input });
}
```

按 `.dext/api` 下的路径导入：

```ts
import { analyze } from "dext/api/team/analyze";

const answer = await analyze("解释任务筛选逻辑和相关测试");
console.log(answer.text);
```

入口函数与文件同名：`analyze.ts` 的入口就是 `analyze`。当模块本身作为运行入口时，Dext 查找的就是这个名字，其他名字不会被识别；由导入方决定如何调用。除此之外导出没有特殊含义——模块导出的任何内容导入方都可以使用。

较长的 API 可以用普通函数拆分：

```ts
// .dext/api/playground/develop.ts
import type { TerminalResult } from "dext";
import { verify } from "dext/api/playground/verify";

function report(checked: TerminalResult): void {
  if (checked.status !== "succeeded") console.error(checked.stderr);
  else console.log(checked.stdout);
}

export async function develop(): Promise<void> {
  report(await verify());
}
```

辅助函数就是普通函数：一个模块可以导出任意多个值，其他模块可以导入其中任意一个；递归、类、泛型和 npm 包都能使用。没有强制的返回类型——入口函数可以返回 Dext 结果、普通值，也可以不返回。`.dext/api/*.ts` 中的补全、参数提示和悬浮说明由 VS Code 的 TypeScript 服务依据生成的声明提供。

### 管理 API

一个公开 API 一个文件。入口函数与文件同名，命名空间根目录的 `index.ts` 聚合导出公开入口。以 `team.analyze` 为例，`.dext/api/team/index.ts` 写成下面这样。

```ts
import { analyze } from "./analyze.ts";
export const team = { analyze };
```

在 Code 中用 `import { team } from "dext/api/team"`，再调用 `team.analyze(input)`。无命名空间的入口通过 `api/index.ts` 具名转导出。Create 自动维护标准索引，撤销创建会恢复原索引，通过 Resources 删除入口会移除对应导出。遇到自定义逻辑导致无法安全更新时，Dext 会停止并提示检查索引。手动或通过普通 Agent 修改文件时请同步维护索引。

在 **Resources → Project / Global → API** 中可以执行以下操作。

- **Check all APIs** 检查当前范围已保存的入口。单个 **Check API** 打开详情，点击行号定位源码。再次读取列表时，入口或索引内容变化会清除旧结果。
- **Structure** 提醒检查超过 300 行的文件、超过 40 行的入口、超过 50 行的普通函数、超过 5 个参数或 3 层控制流的函数，以及相同函数体、附加函数导出和缺失的索引。复杂度仅供参考。
- 在资源页选择 **List resources in Code**、检查结构或查找引用，分别运行 `api.list()`、`api.check()` 和 `api.references()`。可复制调用并在工作流中读取结果。格式化通过 `api.format()` 留下未保存的编辑，`api.delete()` 会列出删除范围，确认后才移到回收站。
- 在列表切换范围，进入详情后可选择 **Open source** 打开源码并使用 VS Code 格式化，或选择 **Edit in Dext** 描述修改需求。函数签名旁的 **Insert reference** 可插入引用，**Structure** 旁的刷新按钮可重新检查。
- **Refactor** 会打开 Code 会话并执行预填的 `api.refactor(...)`。手写 `await api.refactor()` 也会打开同一张表单。确认范围后可以勾选 Structure 检查项、补充要求，提交后在进度面板查看生成、检查和修复轮次。默认修改单个入口，勾选拆分后可在入口同名子目录创建或调整内部 TypeScript 模块。辅助模块的导出函数避免与文件同名，以免被识别成独立 API。Agent 生成重构草稿。Dext 检查结构、类型和入口签名，并对照原始文件静态比较条件、常量、提示词、调用顺序与参数、等待、错误处理和副作用。发现差异后会把原因反馈给 Agent，最多自动修正两次。仍未通过时保留原文件并报告原因。
- 重构需要消除重复函数体、过长函数和新增的结构问题。入口最多 40 行，其他函数最多 50 行。允许拆分时，每个文件最多 300 行。单文件模式下，原有的文件超长提示可以保留。每轮修正同时反馈结构与行为问题，并提醒 Agent 保留已解决的改进。
- 生成草稿和自动修正使用同一组静态检查约束。表达式保留原求值位置，避免提前创建参数对象。可以把取值、遇错抛出、返回该值的连续步骤提取为同步校验函数。只用一次的无参嵌套函数可以用单个表达式返回报告，并在同一函数体内直接初始化一个常量。检查器无法确认等价时，反馈会列出差异位置和需要复查的新增调用，Agent 可以只把相关表达式放回原处。
- 结果表对比主文件和入口的行数、重复函数体数量、结构警告数量，并单独列出剩余提示。审查 Diff 后选择 **Apply** 重新检查并保存，或 **Discard** 丢弃。静态检查能识别部分函数提取、异步包装函数合并和改名，不执行工作流，也无法证明行为完全等价。需要改变业务逻辑时请用 **Edit in Dext**。

### 执行流程

每个 API 详情页都会在签名与 Source 之间显示 **Execution flow**。它由 tree-sitter 静态分析模块生成，绝不会导入或执行该模块。主图是入口函数的语句级控制流，按源码顺序排列：入口在上，每个调用一个节点（`prepare L4`），每个 `if` 一个 `{…}` 判断节点带是、否两条分支，`while`/`for`/`do` 是带回边的循环节点，`try` 是一个步骤，每个分支的 `return` 各自落到一个 `([结束])` 节点。条件里的短字符串字面量会保留（`source.label === "no-plan"`），过长的才折成 `…`。赋值、`console.log` 和注释不算步骤，无法识别的语句会被跳过。直接调用六个带标签顶层 API 之一的步骤、以及调用其本地包装函数的步骤，会附带 `· ask` 这类标签。只走入口这一层：被调函数内部的语句不在图中展开。

流程图在 Webview 中由 Mermaid 渲染：入口流程用 `flowchart TB`；当入口函数缺失、不唯一或无法解析时，退回函数调用图 `flowchart LR`——每个函数带源码行号，包装函数用子程序形状并带 `· ask` 标签，其他函数是矩形，无法从导出函数到达的节点用 `unused` 虚线，违反创建规则的节点单独描边。展开 **Mermaid source** 可以查看或复制源文本，展开 **Functions** 可以查看每个节点的行号、角色和出边。区块会先显示渲染状态；如果 Mermaid 失败，会显示错误并自动展开源码，而不是留下空白。

图中只包含直接标识符调用。`.call`/`.apply`、回调、嵌套函数、动态 `import()`、复制出来的函数引用，以及导出对象下面的方法都不在图中；注释和字符串里的调用会被忽略。

#### 单一职责包装函数规则

每个函数只承担一个职责。直接调用上述六个顶层 API 之一的函数只能包含那一个调用：不能同时调用第二个顶层 API，也不能调用本地辅助函数。入口函数负责组合包装函数和普通辅助函数：

```ts
import { ask, agent, type AskResult, type AgentResult } from "dext";

async function askForPlan(input: string): Promise<AskResult> {
  return ask({ input: `Plan: ${input}` });
}

async function runAgent(input: string): Promise<AgentResult> {
  return agent({ input });
}

export async function <leaf>(input: string): Promise<AgentResult> {
  await askForPlan(input);
  return runAgent(input);
}
```

新建 API 时，只要一个函数直接调用带标签的 API 两次（包括同一个 API），或带标签的包装函数又调用了本地辅助函数，保存就会被拒绝。生成的草稿文本和详情页都会指出函数名、行号和修复方法。已有 API 仍然可以保存，升级不会让历史工作流无法编辑；它们的详情页仍会显示问题。这条规则刻意从严：把参数整理移到入口函数，或移到由入口调用的独立辅助函数中。

### 生成的类型

Dext 为工作区生成一套编辑器用的 `dext` 工程，这个工程由项目提交。每次 API 重新加载都会写入，而且文件里所有路径都是相对路径——同一套文件换到别的机器和 CI 上都能用：

- `.dext/api/dext.d.ts`——`dext` 模块：全部内置 API、`ui` 分组、`mcp` 分组、所有结果接口、JSON 边界规则，以及本项目自己的 `.dext/mcp/**/*.jsonc` 清单所声明的 MCP 工具。**打开内置 API 定义** 与 F12 打开的就是这个文件。
- `.dext/tsconfig.json`——严格的 `nodenext` 工程，把 `dext` 映射到 `./api/dext.d.ts`、把 `dext/api/<id>` 映射到 API 模块本身（`dext/api/team/analyze` 对应 `api/team/analyze.ts`，与内核 loader 的查找顺序一致，项目通过 `apiDirs` 增加的目录同样在内），并包含 `api/**/*.ts`。它设置 `erasableSyntaxOnly: true`，因此 Node 类型擦除无法处理的语法——`enum`、`namespace`、参数属性和装饰器——在编辑器中就是错误；内核会以 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` 拒绝它。
- `.dext/package.json`——把该目录标记为 ESM，使 TypeScript 服务按内核的加载方式对待 `.dext/api/*.ts`，包括顶层 `await`；同时声明这些文件编译时依赖的 `@types/node`。Dext 只在文件不存在时创建默认内容；之后由项目维护依赖、脚本及其他字段。请保留 `"type": "module"`，使工作流工程按 ESM 加载。

类型声明和 tsconfig 会在重新加载时生成，`package.json` 只在缺失时初始化。受信任的本地工作区即使没有项目 API，也会根据[输出语言](agents.zh-CN.md#交互语言)生成中文版或英文版的使用手册 `.dext/HANDBOOK.md` 和 `.dext/handbook/` 下的专题指南。可从 **UI Kit → UI Guide** 打开界面设计指南，连续查看组件、视觉和动效规范。创建或修改涉及交互与展示的 API 时，Agent 和 API 草稿提示会引导模型阅读可用的指南。各文件独立同步，已有同名手写文件会被保留。在 Dext 仓库运行 `npm run check:workspace-types` 可检查手册等生成文件是否最新，以及 package 文件是否存在，不比较或改写项目依赖。Dext 全局存储里的 API 是本机相关的，因此不会写进生成的工程，因为提交的文件无法指向它们；输入区会把这些模块单独注册为虚拟 extra lib，所以 Code 模式仍能补全并类型检查全局 API 的 `dext/api/<id>`。全局 MCP 清单同样不会进入声明（见 [MCP 配置](mcp.zh-CN.md)）。

Node 内置模块就是普通 import——自定义 API 读写文件用的 `import fs from "node:fs/promises"`——要让编辑器认它需要两步。先在 `.dext` 里执行一次 `npm install`，装上清单声明的类型定义。工程还设置了 `types: []`，以免工作区里无关的 `@types/*` 把全局量泄漏进这些文件；这也让 `@types/node` 的 ambient 模块在文件主动引用之前不进入程序，所以在 `api/` 下写一处 `/// <reference types="node" />` 就够了——它带进来的类型属于整个 program——完全不 import Node 内置模块的工程则既不需要这一行，也不需要那次安装。Code 模式没有可写的引用行，因此它直接读取同一批声明文件：优先 `.dext/node_modules/@types/node`，工程没有时读工作区自己的 `node_modules/@types/node`，再交给 composer 的 TypeScript 服务——那次安装正是 Code 轮次里 `import fs from "node:fs/promises"` 能通过类型检查并补全的原因，没装时这条 import 就是 `Cannot find module`，同时会让 Run 不可用。工作流自己的依赖直接声明在 `.dext/package.json`，在 `.dext` 中安装，并随工作流提交清单和锁文件。

构建时还会写出 `dist/dext.d.ts`——同一份声明，但不含任何项目的 MCP 工具。它**不在运行时读取**：`npm run check` 用它跑 `generate:dext-types --check`，证明内置 API 表面仍与 registry 一致，同时它随 VSIX 发布，便于直接从安装包里查看 API 表面。

随后由 VS Code 自身的 TypeScript 服务在 `.dext/api/*.ts` 中提供补全、悬停、F12 和诊断；输入区则由 Monaco 直接使用同一份内存声明。不再有独立的 API 检查器：**Dext: Reload APIs** 会刷新声明并重新加载注册表。

## 追加指令、排队和上下文引用

执行中按 Enter（关闭回车发送时用 Ctrl/Cmd+Enter）可以把多条消息排到当前对话。拖动消息可排序，悬停在消息上或用 Tab 键聚焦行内按钮时，会依次显示追加（可用时）、编辑和撤回。编辑期间队列会等待，保存或取消后自动继续。如果队列已手动暂停，或因执行失败或停止而暂停，点 **Resume queue** 继续。也可以清空队列。队列保留发送时选择的模式、Agent 和模型，权限以实际开始执行时为准。

Codex、Claude Code 或 Pi 开始接受指令后，点击排队消息右侧的弯箭头（悬停提示为 **Steer the running turn**），就能把它追加到正在运行的轮次。后端确认后，只有这条消息会移出队列。也可以按 Ctrl+Shift+Enter（macOS 用 Cmd+Shift+Enter）直接追加输入框里的草稿。已接收的指令可在 Process 的 **User instruction** 中查看。如果后端拒绝，草稿会保留在输入框中，排队消息则会留在队列中并暂停队列。追加指令沿用当前运行的模型，支持的图片通过原生图片接口传递。如果上一条回答已结束，Claude Code 可能会为追加指令另起一次回答。

点击回答底部的 **Turn details** 查看耗时和 Token 用量。运行中每秒刷新耗时，完成后可在对话和 History 中查看已保存的明细。Dext 根据实测占比在本地生成耗时总结，无需调用模型。

**Time breakdown** 将本轮耗时分为 Agent 与网络、工具执行、等待和 Dext 本地处理。展开各行可查看 Agent 启动和执行耗时、工具调用次数和峰值并发、等待原因，以及上下文准备、Skill 加载、附件处理和文件变更检测。Code 模式还会显示 Agent 调用次数，并将本地处理细分为 Code 初始化、脚本执行和结果处理等阶段。

多个调用并发时，总进度条只计算一次重叠时间，按等待、工具、Agent、本地处理的顺序归类。工具分类累计用时按每次调用分别计算，排除阻塞等待。耗时排行最多列出三次有完整计时的已结束调用。

**First response** 从本轮开始计到首次收到有效的推理、文字或工具事件。**First text** 计到收到第一段非空消息。**Final answer stream** 仅在 Agent 明确标记最终回答并提供分段消息时显示。这些指标不再加入总耗时。圆环显示最近一次上报的上下文占用。缓存和推理 Token 已包含在总量中，平均输出速度按整轮耗时计算。费用为估算值。旧记录和 Agent 未提供的明细会隐藏。

Pi 对当前轮次使用原生克隆。对能核实边界的历史轮次，Dext 在下一条用户消息之前创建原生分叉。边界无法核实时，使用选中的可见历史恢复上下文。

编辑排队消息或回答问题时，先点一下目标输入框，再粘贴图片、视频或复制的代码选区，也可以拖入文件，或在编辑器和资源管理器里使用 **Add to Dext**。引用会在该输入框里显示为标签。单选和多选题的自定义回答也支持这些操作，密码字段除外。点回主输入框，后续引用就会加到主输入框。

在 Dext 或 Git Diff 中选中代码，点击悬浮菜单的 **Comment**，即可在选区下方写评论。也可以右键选择 **Dext: Add Diff Comment**。

- **Save for Review** 将评论保留在代码旁，方便继续审查。评论可原地编辑或删除，保留到当前窗口的扩展进程结束。
- **Add to Input** 或纸飞机将每条评论单独放在一行。代码引用显示文件名、行号和修改前后标记，悬停可查看原始代码，旁边的评论文字可直接编辑。发送时快照跟随消息正文，无需另存附件。原评论仍显示在 Diff 中，标记为 **Added to Input**。修改原评论不会改写已加入的快照。
- **Dext: Add Review Comments to Input...** 批量收集新评论和修改后保存的评论。仅在有多条待加入的评论时显示勾选列表。

## 对话历史

在 History 输入至少两个字符，搜索会话、轮次标题、提问、回答和错误信息。点击匹配片段可展开对话并定位到该轮，正文中可见的匹配文字会高亮。每个对话先显示五条，点 **Show more matches** 继续查看。

Dext History 按 VS Code 工作区隔离。对话、收藏、名称和已打开的对话标签页会在重启后恢复，不会在不同项目之间共享。

History 顶部的搜索框按会话名称、各轮提示词以及该轮回复正文过滤，命中的会话会显示匹配的轮次数。

在 CONVERSATION 中，点击输入标题展开或折叠整轮对话。鼠标悬停在标题或执行摘要上时，摘要行右侧会显示编辑输入和复制输入。展开执行过程后，可在内部右上角复制过程。回答底部依次提供复制回答、重试、分叉、引用本轮、复制整轮 Markdown 和删除本轮六个图标，旁边可展开耗时与 Token 明细。点击变更表中的文件名可打开文件，点击同一行的 **Diff** 按钮可查看该文件的差异。历史记录保存了比预览更完整的命令输出时，展开 Process 中的对应命令即可点击 **Open command output**。实时输出只保留首尾时，命令正文中会显示截断标记。

History 子对话的悬浮操作栏和右键菜单依次提供分叉、复制输入、复制 Markdown、把该轮作为 `@` 引用加入 Input、从 Dext 删除五项操作。带有旧版溢出文件的轮次可以通过 **Open saved turn text** 打开原文件。History 父对话的悬浮按钮依次为继续、重命名、分叉、复制整段对话为 Markdown、把对话加入 Input、收藏、归档、删除。记录了改动文件的轮次还会在分叉之前多出 **Open changed files**，并在轮次正文里把答案中用行内代码写出的这类路径变成指向该文件 diff 的链接，hover 时显示该轮为它给出的原因（轮次从未提到该文件时标注 `no stated reason`）；轮次正文末尾还有一张由 Dext 按记录自己渲染的 File / Change 两列表格，逐行列出它改动的全部文件与同样的原因（答案按文件写了小标题时，直接取该标题下的整条要点），与答案提到与否无关；点该链接和点工具条按钮打开的是同一个 VS Code 多文件 diff，每轮一个标签，与该轮开始时的状态对照——即更早轮次结束时 Dext 留下的副本（没有更早轮次动过的文件退回 `HEAD`）——因此该标签左侧始终是完整的目录树，并定位到你点的那一行。这个多文件 diff 还会打开 VS Code 自带的改动文件列表，让左侧同样以目录树显示这些路径。表格每一行还带一个加入 Input 的操作：插入一个 `@path#Lstart,startChar-Lend,endChar` 引用，指向该轮改动到的那些行，行号按文件当前内容计算，因此下一条请求可以直接点名 diff 的那一段；只删除了行的文件则插入纯路径。重命名仅保留在对话级别。

删除一轮只移除 Dext 保存的输入与输出记录，不会删除 CLI 消息，也不会撤销文件修改；续接原 CLI 会话时，它仍可能使用已从 Dext 删除的内容。Dext 会保留 CLI 会话 ID，包括最后一轮被删除后留下的空对话，重启后仍可请求续接同一会话；能否成功续接取决于该会话是否仍可用。重试会在该对话中追加一次执行，可能再次执行写入操作。

## 导入、Skills 与规则

内置 API 从 `dext` 模块导入，始终可用；`import` 就是普通 ESM，因此也可以引入 Node 内置模块、工作区文件、以 `dext/api/<id>` 导入的自定义 API 和 npm 包。只有工作区被 VS Code 标记为受信任后，才会读取外部文件。

Skill 是显式的包。`skill({ skill: "name", input })` 通过当前 Agent 的原生机制显式调用指定 Skill。查找顺序为 `<workspace>/.dext/skills`、`<workspace>/.dext/third-party`、`dext.skillDirectories` 设置中的工作区相对目录、Dext 全局存储；同名时靠前的位置优先。`.dext/third-party` 与配置的目录会被递归查找，因此自行生成 Skill 布局的库（`<vendor>/.agents/skills/<id>/SKILL.md`）写在哪个子目录都能被发现；包含 `SKILL.md` 的目录名就是它的 id。`create` 可以在项目或全局范围创建 Skill。

### 会话规则

在受信任的本地工作区，打开输入框底部的 **Rules**，可以单选 Markdown 文件或勾选整包。两个菜单都可以点包名旁的箭头折叠或展开，勾选状态保持不变。新会话默认不选规则。Ask、Plan 和 Agent 每轮按选择顺序读取文件。Code 和资源草稿沿用各自的指令。取消勾选后，从下一轮起停止注入该规则。Codex 仍可能随会话历史发送之前包含规则的开发者消息。要排除这些历史内容，请新建会话。

Dext 通过各 Agent 的原生指令通道传递所选 Markdown 正文，不拼入用户消息，也不修改仓库指令文件。Codex 使用 `turn/start.additionalContext`，Claude Code 使用 `--append-system-prompt-file`，Pi 使用 `--append-system-prompt`，规则变化时通过新进程恢复会话。DeepSeek Harness 通过 Dext 已有的 ACP 适配器更新系统提示后缀。原生通道不可用时，本轮会报错并说明原因。

**Rules** 菜单只显示规则包中列出的文件。项目和全局都没有可显示的规则时，按钮会隐藏。Resources 和工作流 API 仍可以使用未入包的规则。要让 `.dext/rules/` 下的两个已有文件出现在菜单中，创建 `.dext/rule-packs/docs/pack.json` 并重新加载 Dext。

```json
{
  "name": "Docs",
  "rules": ["rules/docs/style.md", "rules/docs/audit.md"]
}
```

勾选整包时按清单顺序添加规则。全局资源在 Dext 全局目录下使用相同结构。项目和全局规则包各自引用对应目录中的文件，同名文件可以分别选择。

### 会话级 Skills 与命令

输入框底部的 **Skills** 菜单只列出项目和全局 `skill-packs/<pack>/pack.json` 中声明的已安装 Skill。没有可显示的条目时，按钮会隐藏。点击复选框或包名可选中包内所有可用 Skill，再点一次清空。折叠时也能整包勾选。新会话默认不选 Skill。Dext 在每轮开始时按当前 Agent 解析已选版本，交给后端注册。后端根据任务决定是否使用。取消勾选后，下一轮不再注册该项。历史消息里已加载的内容仍会保留，后端独立安装的 Skill 也可能继续可用。

勾选项按会话保存。Skill 和提示词命令要求受信任的本地工作区。Plan 沿用文档格式，Ask 保持只读，Code 普通输入和资源草稿沿用各自的流程。脚本 API 仍可显式加载 Skill。

Codex 通过 App Server 的 `skills/extraRoots/set` 注册目录，显式调用使用 `turn/start` 的 `skill` 输入。Claude Code 加载只包含选中项的临时 `--plugin-dir`，Pi 使用 `--no-skills` 和逐项 `--skill`，DeepSeek Harness 使用 `customSkillDirs`。Pi 和 Harness 在选择变化后重启进程并尝试恢复会话。Claude Code 和 Pi 一次只能展开一个命令，脚本一次显式调用多项时，Dext 会按选择顺序生成一个临时 `SKILL.md` 供后端加载。临时资源随进程清理，无需修改用户的 Skill 目录。

包清单还可以安装只读的 `/command` 提示词模板。在聊天输入开头输入 `/`，补全列表显示所属 Skill 已勾选的命令。命令替换 `$ARGUMENTS`（没有占位符时把剩余文本追加到末尾），命令正文放在 Plan 指令之前。Dext 显式调用命令所属的 Skill，其他勾选项由后端按需使用。命令只是提示词文本。Dext 拒绝提示词模板中的 shell 命令、hook 和位置参数，并在导入时报告不受支持的语法。

### 从 GitHub 导入 Skill 包

在资源页点击新建 Skill 会运行 `await api.create("skill")`。在 Code 会话的表单里选择 **Skill** 可填写描述并提交生成。选择 **Skill from GitHub** 可导入公开的 `https://github.com/...` 仓库链接、`tree` 链接、指向 `SKILL.md` 的 `blob` 链接，或 `raw.githubusercontent.com/.../SKILL.md`。裸仓库链接会安装仓库**最新发布的 GitHub Release**，而不是默认分支，因此仍在开发中的 commit 不会被装成 Skill 包。`tree`、`blob` 或 raw 链接仍使用链接里指定的分支、tag 或 commit；要固定某个版本，请在链接里使用 release tag。仓库从未发布 Release 时会回退到默认分支，并在导入说明中记录这一点。在描述栏粘贴 GitHub 链接时，表单会提示选择 **Skill from GitHub**。

Dext 固定 commit 后，读取链接范围内候选的 `SKILL.md`。与仓库同名的 Skill 可以作为主技能，其他配套技能仍参与筛选。根目录的 `SKILL.md` 可以和独立技能目录、常规技能集合共存，嵌套的参考资料仍作为附件。声明 `metadata.internal: true` 的 Skill 默认跳过，直接指定该技能目录或文件的链接可导入。Agent 目录名本身不代表内部用途。

单个公开 Skill 或同一逻辑目录下的多个同级 Skill（包括仓库根目录）通常无需模型分析。若候选跨不同目录，或可能是文档、示例、测试副本，当前 Agent 会收到候选路径、id、限制长度的名称和描述、文件数和校验状态。Dext 校验返回的路径与置信度，分析失败时列出候选的直接链接。

有多个可选 Skill 时，导入对话中的多选卡片会显示名称、路径、描述和默认选择原因。展开 **Skipped candidates** 可查看跳过的候选及原因。搜索长列表时，已勾选的项目会保留。每项包含该 Skill 所有符合条件的 Agent 版本。点击 **Continue import** 后，Dext 下载所选 Skill 的附件、范围内的命令、声明的 hook 文件和根许可证。核对文件后点击 **Install** 保存。`SOURCE.md` 和 `pack.json` 记录每个候选入选或跳过的原因。更新时保留用户对默认勾选项的调整。

按需下载的文件合计上限为 50 MiB、5,000 个文件。如果 GitHub API 被限流，或递归目录被截断，Dext 会回退到整仓归档下载，上限为压缩 100 MiB、解压 200 MiB、5,000 个文件。下载期间一旦超限就停止，即使响应未声明大小也会检查。每个网络阶段超时为 60 秒，并支持停止。下载限制与下述最终 Skill 包的校验限制分开计算。

多 Agent 仓库会一次导入所选 Skill 的所有符合条件的版本，不再弹出 CLI 或版本选择框。Dext 会识别共享的 `skills/`、`.agents/skills/`，以及 `.codex/skills/`、`.claude/skills/` 等专用目录，并读取 Codex/Claude 插件清单声明的 Skill 路径。每个 Skill 在 Input 中只显示一项，每一轮自动加载实际执行的 Agent 专用版，没有专用版时使用共享版；切换 Agent 后会更新采用的版本和可用 command。两种版本都没有时，Input 会标记不可用，执行时明确报缺失，不借用其他 CLI 的指令。未知来源保存为 `unknown`，不会当作共享回退。同一 Agent 版本的重复副本只有在完整目录内容一致时才去重；同名但不同内容的同 Agent 来源会报冲突并列出路径，可以用更具体的目录链接导入。

Command 校验后也按每一轮的“Agent 专用版 → 共享版”解析。兼容的 OpenCode 提示词模板会转换为共享 Dext command，并记录原始来源；不兼容的专用模板不会阻挡可用的共享模板。预览和保存的 `SOURCE.md` 会列出所有导入版本、来源路径、忽略的命令路由字段，以及未安装的原生插件功能。各版本分别保留自己的附属文件。Dext 不会改写正文中的 Agent 专用工具名或路径，也不会启用原生 hooks。清单声明了 `hooks` 时，这些文件会按仓库原路径复制到 `.dext/skill-packs/<pack>/upstream/`，它的 command handler 记录在包清单里，因此上游只改 hook 也会进入内容比对；Dext 不执行其中任何东西。新导入使用版本 2 包清单；已有版本 1 包仍可使用原来安装的内容，需要重新导入才能获得额外版本。`version` 表示清单格式，不是仓库发布版本；仓库导入会记录已发布 Release 的 `releaseTag`、仓库在 `package.json` 或插件清单中声明的 `upstreamVersion`，以及解析后的 `commit`。

Install 之前，每个被选中的 Skill 都会完整校验（front matter、标量 description、非空正文、id、安全路径、每个包最多 999 个附属文件、`SKILL.md` 上限 1 MiB、单文件上限 25 MiB、整包上限 50 MiB）；任一选中项失败则整包失败。其他资源草稿的 32 个文件、单文件 200 KB、总计 1 MB 限制不适用于 Skill 包。front matter 格式非法会失败，但缺少 front matter 只是警告。草稿把每个 Skill 放在 `skills/<id>/`，在 `skill-packs/<pack>/` 下写入清单和报告，把可用提示词命令复制到 `skill-packs/<pack>/commands/`，并在仓库提供 LICENSE 时保留它。Import 本身不写盘。Install 统一写入整个包，重新检查已存在的包目录和 Skill 目录，并且不会自动启用新 Skill；之后需在 Skills 控件中勾选。

修改已有资源时，打开 **Resources** 并切换到它所在的 **Project / Global**，悬浮或键盘聚焦资源行，可选择 **Edit in Dext**、打开文件、打开所在目录、删除。**Edit in Dext** 在 Code 会话中运行 `api.edit(...)` 并打开表单。描述改动，在 VS Code 差异视图中核对后点击 **Apply**。移除旧版本时使用同一行的删除按钮。独立 Skill 会连同自己的附属文件目录一起移除；导入包中的任意 Skill 的删除按钮会卸载整个包，包括所有 Skill、Agent 版本、commands、清单和报告，确认框会列出范围。删除使用系统回收站，存在未保存文件时会阻止操作。删除后 Resources 和 Input 会刷新。

**Skill** 分类会按导入包分组。包所在行会显示发布版本（没有 Release 时显示短 commit），悬浮或键盘聚焦时出现 **Update Skill pack**。更新会从保存的 GitHub 来源重新导入：裸仓库链接跟随最新发布的 Release，`tree`/`blob` 链接跟随链接里指定的分支或 tag；随后在真正改动前请求确认。确认框会列出旧/新版本、新增和移除的 Skill，以及所有将移入回收站的目录。存在未保存文件、新 Skill id 被其他包或独立 Skill 占用、或确认期间清单发生变化时，更新会被拒绝。写入失败时会从内存恢复原有文件。对话中的 Skill 选择会保留；新版本不再安装的 Skill 会变为不可用。同一 commit 也能补齐之前遗漏的 Skill 或 hook。若选择范围和 hook 均未变化，Dext 会提示已是最新。

API、Rule、MCP 的删除按钮只移除对应文件；内置和只读参考资源没有这些管理按钮。

Import 不支持私有仓库、凭据、端口、查询串、GitLab/Bitbucket、npm 包、二进制附带文件（会跳过并警告）、可执行 hook。只有命令、没有 Skill 的仓库，或直接指向命令文件的 URL，都不是 Skill，会被拒绝。

规则是 `.dext/rules/` 下的有序策略文件，规则路径只会在该目录下解析。`.dext/rules/plan.md` 会替换 Plan 模式默认的计划文档指令。`agent`、`ask`、`plan`、`template` 也可以为单次调用指定 `skills` 和 `rules`——`await agent({ input: "…", rules: ["review.md"] })`。它们是 `internal`，因为从不作为控制字段转发给提供方；而生成的声明恰好会在这四个 API 上列出它们，因为这是调用方自己写的选项。Dext 通过后端原生机制显式调用本次指定的 Skills，按声明顺序把规则放进本次调用的指令。交互式 UI 调用等待用户回答后继续同一个工作流。

## 自定义结果类型

Dext API 返回的每个值都是已声明的结果类型之一：`AskResult`、`PlanResult`、`AgentResult`、`TemplateResult`、`ApplyResult`、`TerminalResult`、`SkillResult`、`Ui*Result` 各变体以及 `McpRawResult`。自定义 API 像返回普通值一样返回其中之一，不需要编写按文件声明。`ask`、`skill`、`template` 共用 `{ kind, text }` 形状，`PatchResult` 是 `AgentResult.patch` 的类型，而不是独立的结果类型。

模块内部使用的值可以自由声明接口和类型——它们就是普通 TypeScript。只有跨 Dext API 边界的值必须保持可 JSON 序列化，也只有已声明的结果类型可以交给 `apply`：

```ts
import type { AgentResult } from "dext";

interface ReviewSummary {
  title: string;
  files: string[];
}

function summarize(result: AgentResult): ReviewSummary {
  return {
    title: result.summary ?? result.text,
    files: (result.files ?? []).map((file) => file.uri),
  };
}
```

## 执行与预览

Code 运行会在 Node 内核中立即执行。每次 Dext API 调用都会派发到扩展宿主，无论是否选择 Agent 配置，都应用相同的类型化契约和结果校验。`terminal`、`apply`、`ui.*` 始终由 Dext 自身处理。

没有配置 Agent 时，`ask`、`plan` 和 `agent` 返回输入的确定性回显，不改动工作区；`skill` 和 `template` 会报告需要配置 Agent。预览不代表 AI 已执行任务。选择 Agent 配置后，调用会交给对应 CLI，其结构化输出会在展示前校验。

## 重新执行失败的 Code 运行

失败的 Code 轮次会提供 **重新执行（Retry）**。该轮次的输入与模式已被保存，因此「重新执行」先请求确认，确认后在同一会话中新建一个轮次：脚本按记录时的模式从头运行。取消确认则既不执行脚本，也不产生新轮次。Stop 不是「重新执行」的起点：停止即结束该轮次。

新轮次中的每次 Dext API 调用都会经过 Host API 并取得本次的响应，不会复用上一次尝试的任何结果；因此此前成功过的调用会再次执行：文件会再次写入，计划会再次保存，外部服务或 Agent 也会再次被调用。确认提示正是就此提醒。

失败轮次保留自己的错误与已经产生的输出，重新执行之后 History 仍能看到两者。History 的 **Continue in Dext** 打开已保存的会话，而不是再次运行。

旧版本 `.dx` 的 checkpoint 不会被读取，也无法继续；Code 文件与其轮次都从头开始。

## UI 交互与表单

交互式 UI 调用等待用户回答，每次调用记录一个工作流步骤。`presentation: "inline"` 在所属对话的 Process 上方展示卡片，`"dialog"` 使用弹窗。`ui.form` 默认使用 `"inline"`，其余交互调用默认使用 `"dialog"`。等待只暂停所属工作流，停止任务会中断等待并跳过后续步骤。

`await ui.render({ nodes })` 将只读 `UiNode[]` 记录到当前回合的 Output，随后返回 `UiRenderView`。节点按数组顺序展示，并可在 History 回放。树最多有 32 层、1,000 个节点，UTF-8 JSON 大小上限为 256 KiB。

`ui.render`、`ui.show`、`ui.open` 和视图更新都会忽略普通对象中值为 `undefined` 的属性。例如 `id: selectable ? "files1" : undefined` 在 `selectable` 为 `false` 时等同于省略 `id`。缺少必填属性或数组元素为 `undefined` 仍会报错。局部更新会保留省略的属性。要清空表单字段，请用 `await view.updateField("note", { value: null })` 或 `await view.setValues({ note: null })`。

**可搜索的报告**

`ui.render(node)` 在 Code 执行期间显示报告，忽略返回值即可直接输出。展示固定字符串可用 `ui.List({ dataSource: ["Build", "Test"], searchable: true })`。已有展示组件可以继续使用 `children` 并开启搜索或分页。结构化数据使用唯一的字符串或数字键，配合一个共享模板。

```ts
import { ui } from "dext";

const rows = [
  { id: 1, title: "Build", passed: true, content: "**Passed**" },
  { id: 2, title: "Tests", passed: false, content: "Timeout in retry" }
];
const report = ui.List({
  id: "report",
  rowKey: "id",
  dataSource: rows,
  searchable: true,
  searchFields: ["title", "content"],
  filters: [{
    field: "passed", label: "Status", options: [
      { label: "Passed", value: true }, { label: "Failed", value: false }
    ]
  }],
  sortOptions: [{ field: "title", label: "Title" }],
  pagination: { pageSize: 5 },
  itemTemplate: ui.Disclosure({
    title: ui.field("title"),
    children: [ui.Markdown({ source: ui.field("content") })]
  })
});
await ui.render(report);
```

如果脚本要持续更新结果，把上例的最后一行替换为以下代码。输出会在原位置更新。

```ts
const view = await ui.render(report);
await view.updateComponent("report", {
  dataSource: [...rows, { id: 3, title: "Lint", passed: true, content: "OK" }]
});
```

`view.id` 标识当前运行中的实例。`updateComponent` 用组件的唯一 `id` 定位更新目标。用 `await view.updateContent(node)` 或 `await view.updateContent({ nodes })` 可以替换整份报告。替换前的组件 ID 随旧内容一起失效。无效更新会抛错并保留上次有效内容。脚本结束后，历史记录保留最终快照，本地搜索和翻页仍可用。

用户需要填写表单时，`await ui.show(form)` 等到提交或取消后返回 `UiShowResult<T>`。需要在填写过程中更新组件、校验或响应事件时，用 `const view = await ui.open(form, handlers)` 获取 `UiOpenView<T>`。用户提交或取消时，`await view.closed` 返回 `UiOpenResult<T>`。主动调用 `view.close()` 时，`closed` 的结果为 `undefined`。

TypeScript 从 `form` 推断 `T`。若要单独定义事件处理器，可使用 `UiOpenHandlers<typeof form>`，回调通过 `UiOpenControls<T>` 更新界面。

`ui.field(name)` 仅在列表模板内引用当前行的标量属性。支持 Text、Markdown、Badge、Disclosure、Code、CodeBlock、KeyValue、Alert 和常用布局。模板不接受控件、事件、组件 ID 或表达式。模板最多 12 层、64 个节点，展开总量最多 10,000 个节点和 1,048,576 个文本字符。每组数据最多 500 行、每行 33 个字段、总计 4,096 个值。传入的数据会进入历史记录，请只传适合保存的字段。

`Table` 使用相同的 `searchable`、`searchFields`、`filters` 和 `pagination`，可排序列设置 `sortable: true`。字段筛选使用带 `rowKey` 的记录，旧式 `rows` 可搜索展示列。关键词忽略首尾空格和大小写，默认搜索列表记录的全部字段或表格展示列。多个筛选条件同时生效，单个条件可用 `multiple: true` 匹配所选值中的任一个。修改查询回到首页，更新数据保留有效页码和展开项。搜索不提交表单。关闭后或重开历史时，可在最终数据上继续浏览，历史不会执行脚本或恢复上一次输入的关键词。

`Stack` 纵向排列，默认间距为 `md`。`Inline` 横向排列，默认间距为 `sm`，空间不足时自动换行。`Section` 提供标题和可选说明。三种容器都接受 `UiLayoutChild[]`，其中可以放完整的 `Trace`。在 Resources 的 Dext 页打开 `ui.render` 可查阅节点属性、默认值、合法子项和组合写法。

### 检查报告示例

示例会检查工作区根目录的 `package.json`并显示摘要、详情和说明。配置存在时显示空态。配置缺失时，表单询问修复范围，确认后打印并返回 `{ path, scope }`，关闭或取消会打印并返回表单取消结果。报告和已答表单可在 History 中查阅。[检查报告源文件](./examples/ui-inspection-report.ts)

在 Code 模式中粘贴示例源文件，并在末尾加上 `await inspectConfig()`。可传入 `"missing.json"` 查看缺失分支。

也可以把源文件保存为 `.dext/api/inspection-report.ts`，然后在 Code 模式或其他自定义 API 中调用它。

```ts
import { inspectConfig } from "dext/api/inspection-report";

const result = await inspectConfig("missing.json");
```

### 表单和快捷交互

```ts
ui.select(options: { label: string; options: string[]; multiple?: boolean; placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiSelectResult>
ui.radio(options: { label: string; options: string[]; allow_custom?: boolean; custom_placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiRadioResult>
ui.checkbox(options: { label: string; options: string[]; allow_custom?: boolean; custom_placeholder?: string; presentation?: "inline" | "dialog" }): Promise<UiCheckboxResult>
ui.input(options: { label: string; placeholder?: string; multiline?: boolean; presentation?: "inline" | "dialog" }): Promise<UiInputResult>
ui.confirm(options: { message: string; confirm_label?: string; cancel_label?: string; on_cancel?: "return" | "abort"; presentation?: "inline" | "dialog" }): Promise<UiConfirmResult>
ui.alert(options: { message: string; acknowledge_label?: string; presentation?: "inline" | "dialog" }): Promise<UiAlertResult>
ui.form(options: { title: string; fields: UiField[]; description?: string; submit_label?: string; cancel_label?: string; show_cancel?: boolean; actions?: UiFormAction[]; on_cancel?: "return" | "abort"; presentation?: "inline" | "dialog" }): Promise<UiFormResult>
```

| API / 字段 | 控件 | 返回内容 |
| --- | --- | --- |
| `ui.select` / `select` | 折叠式单选或多选下拉框 | `type: "select"`、`selected` 数组 |
| `ui.radio` / `radio` | 展开的互斥单选组 | `type: "radio"`、`selected` 和可选 `custom` |
| `ui.checkbox` / `checkbox` | 展开的独立复选框组 | `type: "checkbox"`、`selected` 和可选 `custom` |
| `ui.input` / `input` | 单行或多行文本 | `type: "input"`、字符串 `value` |
| `ui.confirm` | 确认、取消按钮 | `type: "confirm"`、布尔值 `confirmed` |
| `ui.alert` | 阅读信息后关闭 | `type: "alert"`、`status: "acknowledged"` 或 `"dismissed"` |
| `ui.form` | 整组字段统一提交 | `type: "form"`、`status: "submitted"` 或 `"cancelled"`、按字段 ID 保存的 `answers`，以及按下按钮 id 的 `action` |

API 结果带有 `kind: "ui"`。`answers` 中的字段答案只包含 `type` 及对应值。字段描述仅为数据，可以保存到变量复用；不要在 `fields` 中调用交互 API。

`ui.form` 接受 `actions: UiFormAction[]`，用来替代单个 `submit_label` 按钮；按下按钮的 id 通过 `action` 返回，未声明任何按钮的表单使用 id 为 `submit` 的隐式按钮。`ui.confirm` 与 `ui.form` 还接受 `on_cancel`：`"return"`（默认）把取消作为结果返回，`"abort"` 则以取消错误结束整个工作流。

```ts
import { ui, type UiField } from "dext";

const fields: UiField[] = [
  { id: "environment", type: "select", label: "Environment", options: [
    { value: "dev", label: "Development", description: "Local environment" },
    { value: "test", label: "Testing" }
  ] },
  { id: "approach", type: "radio", label: "Approach", options: ["inspect", "change"], allow_custom: true },
  { id: "checks", type: "checkbox", label: "Checks", options: ["types", "tests", "build"], required: false },
  { id: "details", type: "input", label: "Details", multiline: true, required: false },
  { id: "run_tests", type: "radio", label: "Run tests?", options: [
    { value: "yes", label: "Yes" }, { value: "no", label: "No" }
  ] }
];
const reply = await ui.form({ title: "Settings", fields, submit_label: "Apply settings" });
if (reply.status === "submitted") {
  if (reply.answers["run_tests"]?.selected?.[0] === "yes") {
    console.log("Run the selected checks");
  }
}
```

表单级 `description` 在内联和弹窗中均按 Markdown 渲染，支持标题、列表、代码、表格和 HTTPS 图片（`![说明](https://...)`）。图片自适应宽度，点击可打开原图；加载失败时显示备用链接提示（带签名的附件地址可能过期）。原始 HTML 按文本显示。标题、字段标签和字段说明仍为纯文本。任务备注可直接传入 `description`，无需增加图片字段。

字段具有唯一 `id`、`label`、可选 `description`、`required`（默认 `true`）和 `default`。表单未配置默认值时不预选。`input` 字段沿用 Input 的 Chip：拖入的文件、粘贴的图片或从编辑器复制的选区会在光标处变成 `@path`，Ctrl+Shift+V（macOS 为 Cmd+Shift+V）粘贴纯文本而不是引用，提交的答案保留完整路径。选择字段的默认值为选项值数组，输入默认值为字符串，均须通过字段校验。选项使用非空字符串列表或 `{value, label, description?}` 对象，稳定值是唯一字符串；字符串选项的值等于自身。

只有 `select` 支持 `multiple`，`radio`、`checkbox` 不接受该参数。下拉不支持自定义文本；单选的自定义答案与预设选项互斥，复选框允许两者同时提交。必填选择字段至少有一个选择或有效自定义答案。输入按裁剪后的文本判断是否为空，提交时保留原文。可选且为空的字段不进入答案映射。

是／否问题使用普通 radio，`["no"]` 是正常提交的答案，不等于取消，也不自动转换为布尔值；后续分支应显式比较字符串。

选择快捷 API 接受字符串选项列表：`ui.radio` 默认选中首项，`ui.checkbox` 默认不选且允许空提交，`ui.select` 初始显示占位提示且提交前必须选择。对象选项、默认值、必填配置使用 `ui.form`。`ui.input` 提交空字符串时保留 `value: ""`，取消时省略 `value`。选择快捷入口取消时返回对应类型和 `selected: []`，不返回自定义草稿；需要区分取消与主动空提交时使用 `ui.form`。

取消或关闭表单返回 `status: "cancelled", answers: {}`；空字段表单提交返回 `status: "submitted", answers: {}`。`fields: []` 可表达纯确认或告知。`show_cancel: false` 只隐藏取消按钮，仍可关闭交互或停止任务。确认关闭返回 `confirmed: false`；告知主按钮返回已读，关闭按钮或 Esc 返回已关闭，点击遮罩不会关闭告知。已读不代表授权后续操作。

Esc 先关闭下拉弹层，再关闭外层容器。单选支持方向键，复选框支持 Space，弹窗关闭后恢复焦点。宿主执行仍存活时，切换对话或重建 Webview 可恢复请求及非秘密草稿。完成后的交互显示只读摘要，宿主重启后的历史请求显示为已关闭。

工作流与 Agent 共用控件。Agent 仍按每题一个答案回传，保留异步回答、跳过及秘密输入语义；秘密输入提交后清空，不写入草稿或历史。公共字段不开放密码输入。

限制为每张表单 32 个字段、8 个 `actions`、每字段 200 个选项、标签和选项值最多 2,000 字符、文本最多 20,000 字符、字段 id 与操作 id 最多 128 字符，表单和答案各最多 200,000 UTF-8 字节。不支持的类型或属性、重复 ID、重复选项值、重复选择、与原始请求不符的答案均被拒绝。未知历史结果通过有大小限制、转义后的文本或 JSON 只读展示，不能恢复执行。搜索、远程选项、自由创建、虚拟列表、条件字段和嵌套分组不在本版范围；普通输出使用 `console.log`，进度使用 Process/Todo。
