# Dext 使用手册

适用版本 **Dext {{version}}**，VS Code 版本要求为 `{{vscode}}`。扩展在受信任的本地工作区启动、重新加载 API 或切换手册语言时同步 `.dext/HANDBOOK.md`。请把团队约定写在项目规则里，手册中的修改会在同步时被覆盖。

[首次使用](#首次使用) · [引用与审查](#引用与审查) · [会话与历史](#会话与历史) · [计划与执行](#计划与执行) · [Code 工作流](#code-工作流) · [自定义 API](#自定义-api) · [交互与展示](#交互与展示) · [资源管理](#资源管理) · [Skills 与规则](#skills-与规则) · [MCP 工具](#mcp-工具) · [排查问题](#排查问题) · [命令与设置](#命令与设置)

## 首次使用

1. 在 VS Code 打开项目文件夹。要使用 AI，请先在本机安装并登录 Codex CLI、Claude Code、DeepSeek Harness 或 Pi 中的一种。执行 **Dext: Configure Agent** 配置对应 CLI。Pi 需要关联已有安装。
2. 用 **Dext: Focus Input** 打开输入框，选择后端和模型。看不到选项时展开 **More options**。模型、推理强度、预设和工具支持取决于后端与本机配置。
3. 在编辑器选中一段代码，点击 **Add to Dext**。切到 **Ask**，发送“解释这段代码的调用链，指出入口和测试文件”。核对回答里的路径，再按任务选择下一步。

| 目标 | 选择 | 可以这样开始 |
| --- | --- | --- |
| 解释代码、分析错误 | **Ask**，只读 | 哪些输入会触发这条错误？请列出依据。 |
| 修改文件、运行检查 | **Agent** | 修复空输入导致的异常，补回归测试并报告结果。 |
| 先确认方案，再分步实施 | **Plan**，确认后点 **Build** | 给搜索增加分页，列出接口变化、兼容策略和验收步骤。 |
| 重复执行固定步骤、生成报告 | **Code**，运行 TypeScript | 先试下面的工作流，再将常用步骤存成项目 API。 |

聊天默认按 Enter 发送，Shift+Enter 换行。关闭 `dext.submitOnEnter` 后用 Ctrl+Enter，macOS 用 Cmd+Enter。Code 始终用 Ctrl/Cmd+Enter 或 **Run**。

**权限**　在信任项目来源后再启用项目资源。Ask 以只读权限启动。若出现单次工具审批，请先看清命令和目标路径，**Allow once** 批准的命令可能写入文件，**Deny** 拒绝该次请求。Agent 和 Plan 的 **Permission** 只覆盖当前会话。**Workspace write** 允许项目内写入，**Full access** 可访问项目外并跳过工具权限审批。Code 脚本可以直接使用本机 Node 能力，运行前请检查脚本、依赖及外部调用。

| 后端 | 使用提示 |
| --- | --- |
| Codex | 从本机 CLI 读取模型和默认值。按模型支持选择 Reasoning 和 Speed。 |
| Claude Code | 使用 CLI 登录状态。工具权限和需要用户回答的问题会显示在对话中。 |
| DeepSeek Harness | 检查预设的权限要求。部分预设仅在写入或 Build 时使用。 |
| Pi | 在 Pi 中配置模型和认证，用 Plugins 选择会话启用的包。计划生成保持只读，修改和 Build 需要显式选择 Full access，Pi 不支持 Workspace write。 |

**给 Agent 的查阅提示**　这份文件是产品参考。只需读取当前任务对应的章节。项目的资源是否存在、可用参数和返回字段，请核对项目文件及 `.dext/api/dext.d.ts`（若已生成）。`dext` 模块由 Code 内核提供，聊天中的 Agent 不一定拥有这些工具。示例不授予执行权限。回答时区分建议用户执行的界面操作、已实际运行的步骤和仍待验证的结果。

## 引用与审查

- **文件与选区**　在输入框键入 `@` 选择文件，或从资源管理器按住 Shift 拖入文件。`@src/index.ts` 指向文件，`@src/index.ts#L3,1-L8,5` 指向范围。`@src/` 只指向目录。需要查阅本手册时可以发送“请读 @.dext/HANDBOOK.md 的自定义 API 一节，说明如何封装当前步骤”。
- **粘贴**　复制编辑器选区或文件后，在 Input 粘贴可插入引用。需要原文时用 Ctrl/Cmd+Shift+V。路径引用由 Agent 按需读文件，文件变动后要重新核对位置。
- **诊断与日志**　在错误或警告上选择 **Add to Dext** 添加诊断，也可用 **Fix with Dext** 发起修复。选中终端输出，通过右键菜单加入输入框。发送前检查日志中是否包含敏感信息。
- **图片与视频**　粘贴或拖入后打开附件预览，可标注关注位置。视频可定位到具体帧。发送效果取决于后端和模型的媒体支持。回答追问或编辑队列时，先点目标输入框再添加附件。
- **审查修改**　从轮次的文件变更列表打开 diff。在差异编辑器选中代码并点击 **Comment**，用 **Add to Input** 立即加入草稿，或用 **Save for Review** 暂存多条，再执行 **Dext: Add Review Comments to Input...** 汇总后发送。

## 会话与历史

- Ctrl+Tab / Ctrl+Shift+Tab 按标签顺序循环切换。Alt+← / Alt+→ 按访问顺序后退或前进，可在同一会话内返回之前阅读的位置。关闭标签会移除它的位置记录。
- Home / End 跳到上一轮或下一轮问答，输入框内保留光标移动。Ctrl+Home / Ctrl+End 跳到会话顶部或最新消息。
- Ctrl+F 在当前会话中查找问答，Enter / Shift+Enter 切换命中的轮次，Esc 关闭查找。焦点在 Code 编辑器或空会话的输入框时，Ctrl+F 仍查找输入内容。Ctrl+H 打开历史，F2 重命名当前会话。
- 焦点在 Dext 侧栏内时，按 Ctrl+T 新建会话，Ctrl+W 关闭当前标签，Ctrl+Shift+T 按关闭顺序从近到远重新打开标签。macOS 除 Ctrl+Tab 和 Ctrl+Shift+Tab 外使用 ⌘ 代替 Ctrl。当前窗口最多记住最近关闭的 20 个标签，重载后清空。已确认丢弃的草稿和排队消息不会恢复。
- 用 **Dext: New Conversation** 隔离任务。切换标签可查看各会话的进度。**Thinking** 可展开查看过程，待回答的问题和审批需要在所属会话处理。**Turn details** 显示该轮耗时及后端提供的用量。
- **排队** 适合下一项任务。运行时发送的消息会进入当前会话队列，可拖动排序、编辑或撤回。失败或停止后若队列已暂停，检查剩余消息再点 **Resume queue**。
- **追加指令** 适合修正当前任务。Codex、Claude Code 和 Pi 在支持追加时可用 **Steer the running turn** 或 Ctrl/Cmd+Shift+Enter。确认收到后在过程记录中查找 **User instruction**。DeepSeek Harness 可用排队。
- **停止和重试**　Stop 中止当前执行，之前的写入可能已经生效。失败的 Code 轮次点 **Retry** 并确认后会从头执行，先核对已写文件及已调用的外部服务，避免重复操作。
- **Dext: Open History** 可继续、收藏、归档或复制对话，也可将某一轮加入新输入。删除历史不会回滚文件，CLI 自己保留的上下文也可能继续存在。

| 分支方式 | 适用情形 | 新会话使用的历史 |
| --- | --- | --- |
| Fork conversation / Fork from here | 从当前或指定轮次继续另一条方案 | 尽可能保留原上下文，具体取决于后端 |
| Clean Fork | 保留对话，减少旧工具输出干扰 | 只传问答，原 Thinking 仍可在界面查看 |
| Selective Fork | 只带走部分讨论 | 勾选的问答 |

## 计划与执行

1. 在 **Plan** 描述目标、范围、约束和验证方式。收到计划后点文件名查看 `.plan.md`。默认保存在全局存储。要随项目保存，把 `dext.storage.location` 设为 `workspace`，计划目录由 `dext.planDirectory` 指定。已有文件留在原处。
2. 切到 **Ask** 讨论已关联的计划，点 **Edit** 回到 Plan 修订。也可直接在编辑器修改并保存，点击 **Build** 前确认选中的计划和磁盘内容。解除关联不会删除文件。
3. Build 按已保存的计划执行。任务尚未完成且可以继续时，Dext 会续跑。所有任务上报完成后还要通过最终自动验证。**Completed** 表示自动验证通过，仍需用户检查的事项单独勾选。
4. **Stopped** 表示被停止，**Blocked** 表示剩余任务受阻，**Incomplete** 表示未完成，例如连续没有进展或达到轮次上限。处理阻塞后再次 Build，未变化的任务可以沿用进度。

手动编辑时，将开发任务写在 `## 任务` 下。使用顶层编号复选框，按需用三级标题分阶段。只能由人完成的检查写到 `## 用户验收`。例如

```md
## 任务
1. [ ] 处理空输入并运行对应单元测试。
2. [ ] 更新示例并验证示例能运行。

## 用户验收
1. [ ] 在实际客户端检查空状态提示。
```

项目可以通过 `.dext/rules/plan.md` 自定义计划编写说明。保留可识别的任务与验收章节，便于进度面板读取。

## Code 工作流

在 **Code** 里粘贴一个完整的 TypeScript 模块。以下示例在 Git 项目里读取修改清单，根据命令结果展示报告，无需模型。

```ts
import { terminal, ui } from "dext";

const check = await terminal({ command: "git status --short" });
const text = check.status === "succeeded"
  ? check.stdout.trimEnd() || "工作区干净"
  : check.stderr || check.status;
await ui.render(ui.CodeBlock({ code: text }));
```

Code 支持顶层 `await`、ESM、Node 内置模块和可解析的依赖。使用可直接擦除的类型语法，避免需要生成运行时代码的 enum 和构造器参数属性。内置调用通常接收一个参数对象，使用 `await` 读取结果。跨宿主边界传递 JSON 数据，先将 Map、Set、bigint 等转换成普通对象、数组或字符串。

### 选择内置 API

- **理解与修改**　只读分析优先用 `ask`。`agent` 默认允许写入。仅设 `apply: false` 会限制 Agent 进程的写入，但宿主仍会自动应用返回的补丁，并从结果中移除补丁。只需要结论时，同时设置 `apply: false, patch: false`。
- **应用补丁**　在结果摘要中检查自动应用状态。手上另有含补丁的结果时可用 `apply({ result })`。检查 `applied`、`unchanged` 和 `conflict`，发生冲突时先重新读取文件。
- **规划**　`plan` 默认保存，`save: false` 仅返回正文。`executePlan` 接收保存路径和文件原始字节的 SHA-256 摘要，在本次 Code 成功后排队执行。排队回执只表示已受理，完成状态请看后续 Plan 轮次。
- **模型与输出**　沿用当前后端和模型，或在支持的调用中按需指定 `cli` 与 `model`。`echo: true` 将模型结果显示到 Output。`console.log` 适合过程日志。`template` 按模板返回文本，`skill` 显式运行技能。
- **命令与工具**　`terminal` 使用本机 Shell，检查 `status`、`exit_code`、`stdout`、`stderr`。`terminal` 和 `apply` 没有自动确认弹窗。需要人决定时先调用 `ui.confirm` 并检查 `confirmed`。外部服务使用 `mcp`。
- **交互**　简单问题使用 `ui.input`、`ui.select`、`ui.radio`、`ui.checkbox`、`ui.confirm` 或 `ui.alert`。多个字段可用 `ui.form`，组合页面见[交互与展示](#交互与展示)。

### 使用 ref 读取引用

在 Code 中从 `dext` 导入 `ref`。自定义 API 可以用 `FileRef` 限定单个文件，用 `Ref` 接收单个结构化引用，用 `readonly Ref[]` 接收多个引用。参数支持多种输入时直接声明联合类型，例如 `string | Ref`。粘贴、拖放和 Add to Dext 会根据参数类型插入字符串或构造调用。已有字符串中的 Chip 保留原有形式。

- `ref.file`、`ref.dir`、`ref.attachment` 构造路径引用。`ref.selection()`、`ref.activeFile()`、`ref.symbol(name)` 在使用时定位当前编辑器或工作区符号。构造引用不会读取文件。
- `ref.parse(text)` 按顺序返回每个 Chip 的 `ref`、`expression`、`start` 和 `end`。字符串偏移从 0 开始，结束位置不包含在内。`ref.isRef(value)` 可用于类型收窄。
- `await ref.resolve(input)` 按顺序返回 `ResolvedRef[]`，保留重复项。读取失败时错误会指出引用索引。
- 仅需传给模型时可写 `await ask({ input: ref.selection() })`。`ask`、`agent`、`plan`、`template` 都接受 `string | Ref | readonly Ref[]`。只处理本次调用传入的引用。`resolve` 的结果不会自动发送给模型或追加到步骤历史。

### 内置方法速查

下表从内置注册表生成，列出对象参数中的必填字段。`ui.show` 直接接收表单或弹窗，`ui.render` 也可直接接收展示节点。组件构建器、持续交互 `ui.open` 和项目定义的 `mcp` 工具另见下文。

| 调用 | 必填字段 | await 后的结果 |
| --- | --- | --- |
{{methods}}

## 自定义 API

先查看 **Resources → Project → API**，确认是否已经有可复用的模块。要给团队新增入口，在 `.dext/api/team/explain.ts` 保存下面的代码。入口函数使用与文件同名的具名导出。

```ts
import { ask, type AskResult } from "dext";

export async function explain(topic: string): Promise<AskResult> {
  return ask({ input: "说明实现位置和对应测试：" + topic });
}
```

在 `.dext/api/team/index.ts` 聚合公开入口。Create 会自动维护这个文件，手动编写 API 时需要同步更新。

```ts
import { explain } from "./explain.ts";
export const team = { explain };
```

Resources 的 API 列表和搜索只显示 `index.ts` 注册的公开入口。展开 **Modules** 查看辅助文件、查找引用、检查结构或格式化。未注册的文件仍可单独重构，重构不会自动将其加入 `index.ts`。

入口的 **Refactor** 可只处理当前文件，也可包含静态依赖。命名空间标题上的 **Refactor** 覆盖本组入口和辅助模块，包括没有静态引用的文件。共享模块默认只读，可在查看受影响的入口后明确纳入。检查范围限于当前 Project 或 Global 中可静态解析的引用，动态拼接的路径需要手动核对。

也可从 **Modules** 的子目录发起 **Refactor**。代码重构和模块重组可以同时勾选。抽取公共方法时，选取包含各调用方的范围。Refactor 按引用关系确定最近的共享目录。例如 `prefab.design` 和 `prefab.verify` 共用的方法放在 `api/prefab/shared/`，`prefab` 和 `dev` 共用的方法放在 `api/shared/`。只有一个调用方时，专用逻辑就近存放。重组可移动、重命名或拆分模块，合并或清理选项才允许删除旧文件。范围外列出的调用方只允许调整导入。检查差异中的新增、移动和删除，确认调用方及副作用后再应用。

在 Code 中导入命名空间。选择已配置的 Agent 再运行。

```ts
import { team } from "dext/api/team";

const answer = await team.explain("搜索结果如何分页");
console.log(answer.text);
```

- 解析顺序为 `.dext/api`、`dext.apiDirectories` 中的目录、全局 API。全局资源只存在于本机，团队共享的依赖放在项目里。
- 项目有 `.dext/api/**/*.ts` 时，Dext 同步 `.dext/api/dext.d.ts` 和 `.dext/tsconfig.json`。前者可查完整签名、结果类型和项目 MCP 工具。后者提供模块映射。`.dext/package.json` 只在缺失时创建，保留 `"type": "module"`。
- 需要 Node 类型时，在 `.dext` 中安装项目依赖，并在 API 源文件顶部加入 `/// <reference types="node" />`。可直接使用 `import fs from "node:fs/promises"`。`dext` 由运行环境提供，无需安装同名 npm 包。

{{apiGuidance}}

## 交互与展示

设计工作流界面前，先看 [Dext 界面设计指南](./UI-GUIDE.md)。按任务选择最接近的组合，先设计首屏结论与异常，再安排证据。交付前按指南自检实际渲染。也可在 **UI Kit → UI Guide** 打开。**Compositions** 中的名称是组合示例，使用下表中的构建器实现。

执行 **Dext: View Resources**，进入 **UI Kit**。按名称搜索组件，修改 TypeScript 示例看预览，点击 **Copy** 或 **Insert in Input**，再到 Code 运行。预览只渲染支持的示例。

需要弹框进出、悬浮提示或数据变化反馈时，先看[动效选型与示例](./UI-GUIDE.md#动效)。在 **UI Kit → Motion** 用 **Replay** 重播。多项内容一起出现时，用 `Stack` 或 `Grid` 的 `motion` 配置顺序、交错或并行入场，参见[编排与交互](./UI-GUIDE.md#编排与交互)和[规范与实现依据](./UI-GUIDE.md#规范与实现依据)。数值和列表变化用同一个 `id` 调用 `view.updateComponent`，让界面从上一次状态过渡到新状态。历史记录保留最终结果。

| 目标 | 写法 | 读取结果 |
| --- | --- | --- |
| 展示报告 | `const view = await ui.render(node)` | 写入 Output，列表和表格可在历史中继续搜索、筛选和翻页 |
| 单次提交 | `await ui.show(ui.Form(...))` 内联，`ui.Dialog(...)` 弹窗 | 检查 `status`，再读 `action` 和按 name 索引的 `values` |
| 持续预览或处理事件 | `const view = await ui.open(surface, handlers)` | 等待 `view.closed`，处理取消或主动关闭 |
| 简单字段表单 | `await ui.form({ title, fields })` | 提交后按字段 id 读 `answers` |

`await ui.render(node)` 返回 `UiRenderView`，`await ui.open(form, handlers)` 返回 `UiOpenView<T>`。两者都有 `view.id` 和 `updateComponent`。用 `await view.updateContent(node)` 替换整份输出，历史只保留最后一次有效内容。用 `await view.closed` 等待交互结束。只需等待一次提交或取消时，`await ui.show(form)` 直接返回 `UiShowResult<T>`。

传给 `ui.open` 或 `ui.show` 的 `ui.Form`、`ui.Dialog` 或对象字面量支持 `notify?: boolean`。省略或传 `false` 时默认静默。需要提醒用户响应时，在面板上设置 `notify: true`，Dext 会在侧栏或 VS Code 中发出提醒。该选项只控制当前面板的提醒，不改变等待和交互行为。`ui.confirm` 等快捷交互仍照常提醒。

`ui.render`、`ui.show`、`ui.open` 和视图更新都会忽略普通对象中值为 `undefined` 的属性。例如 `id: selectable ? "files1" : undefined` 在 `selectable` 为 `false` 时等同于省略 `id`。缺少必填属性或数组元素为 `undefined` 仍会报错。局部更新会保留省略的属性。要清空表单字段，请用 `await view.updateField("note", { value: null })` 或 `await view.setValues({ note: null })`。

少量数据直接用 `ui.List({ dataSource: ["Build", "Test"] })`。需要定位的大列表再加 `searchable: true` 和 `pagination: { pageSize: 10 }`。对象数组要提供唯一 `rowKey` 和 `itemTemplate`，例如 `ui.Markdown({ source: ui.field("content") })`。运行中用 `await view.updateComponent("report", { dataSource: rows })` 替换带有 `id: "report"` 的列表或表格数据。搜索条件留在界面内，不写入表单答案。历史记录只保留最终数据和模板。

下面的交互只在提交后展示选择。组件构建器同步返回数据，页面通过 `children` 组合。需要处理动态事件时，把处理器交给 `ui.open`。

```ts
import { ui } from "dext";

const reply = await ui.show(ui.Dialog({
  title: "选择检查范围",
  children: [ui.Select({ name: "scope", label: "范围", options: ["本次改动", "全部文件"] })]
}));
if (reply.status === "submitted") {
  await ui.render(ui.Text({ text: reply.values.scope }));
}
```

| UI Kit 分类 | 构建器 |
| --- | --- |
{{components}}

## 资源管理

执行 **Dext: View Resources**。**Project** 放团队共享资源，**Global** 放本机资源，**Dext** 提供内置 API 和 Node、JavaScript 参考。Node 参考中的模块直接按模块名 import，JavaScript 全局对象直接使用。

1. 从资源入口选择 **New API / New MCP / New Skill / New Rule**，确认资源种类和 Project 或 Global 范围。修改已有条目可用 **Edit in Dext**。
2. 新建 API、Rule 或选择 **Describe** 的 Skill 时，描述目标和示例输入。校验通过后 Dext 会创建文件并打开主文件。点文件名可打开关联文件。API 还可以查看 **Execution flow**。在继续修改前，可用 **Undo creation** 将本次创建的文件移至回收站。文件有未保存或外部改动时，Dext 会阻止撤销。
3. 在原对话继续修改，或对已有资源使用 **Edit in Dext**。在 VS Code 差异视图里核对改动，选择 **Apply** 写入，或丢弃草稿。遇到同名文件或保存冲突时，草稿会保留，可重新描述需求。
4. MCP 需要确认连接和工具，GitHub Skill 需要确认安装。保存后从实际使用入口验证。删除导入包中的单个 Skill 会卸载整个包。

| 项目路径 | 用途 |
| --- | --- |
| `.dext/api/` | 可导入的 TypeScript 工作流模块 |
| `.dext/templates/` | 模板文件的常用位置，用 `template` 的 source 指向具体路径 |
| `.dext/skills/<id>/SKILL.md` | 可复用的任务说明与配套文件 |
| `.dext/skill-packs/` | 会话菜单清单、导入包的来源、版本与命令 |
| `.dext/rules/` 和 `.dext/rule-packs/` | 规则正文与会话菜单清单 |
| `.dext/mcp/` | MCP 服务器和可用工具清单 |

**模板示例**　将下面的内容保存到 `.dext/templates/summary.md`。用 `values` 固定已知字段，模型只填写其余字段。`template` 会返回渲染文本，保存到文件的操作由调用者决定。

```md
---
dext-template:
  format: markdown
  title: 报告标题
  summary: 一句话概括本次改动
---
# {{title}}

{{summary}}
```

```ts
import { template } from "dext";

const report = await template({
  source: ".dext/templates/summary.md",
  input: "搜索框现在支持清空关键字。",
  values: { title: "更新说明" }
});
console.log(report.text);
```

## Skills 与规则

输入区的 **Skills** 和 **Rules** 分别显示项目和全局包清单中列出的已安装资源。某一类没有可显示的条目时，对应按钮会隐藏。独立 Skill 仍可通过 Code 和 API 调用。

例如，已有 `.dext/skills/review/SKILL.md` 时，可创建 `.dext/skill-packs/team/pack.json` 并重新加载资源，让它出现在 **Skills** 菜单中。

```json
{
  "name": "Team",
  "skills": [{ "id": "review" }]
}
```

**Skill 说明如何完成一类任务。** 在输入区 **Skills** 勾选后，当前会话的后端可按任务使用。已选 Skill 提供的命令可在聊天输入开头键入 `/` 查找。需要在代码里指定运行某项时，用 `await skill({ skill: "review", input: "检查当前改动" })`，其中 `review` 换成已安装的 ID。默认只读，允许写入时才传 `apply: true`。

**安装与更新**　在新建 Skill 时选 **Describe** 直接创建，或选 **Import** 粘贴公开 GitHub 仓库、目录或 SKILL.md 链接。裸仓库链接优先使用最新正式发布，指定版本可用带 tag 或 commit 的链接。核对来源与候选项，确认后点 **Install**，再到 Skills 勾选。更新用 **Update Skill pack**。切换后端后检查是否有对应版本或共享版本。

**规则说明需要遵守的约定。** 将正文放在 `.dext/rules/review.md`。要让它在 **Rules** 菜单可选，再创建 `.dext/rule-packs/team/pack.json` 并重新加载资源。

```json
{
  "name": "Team",
  "rules": ["rules/review.md"]
}
```

新会话默认没有选中规则。Ask、Agent、Plan 按所选顺序加载，取消勾选从下一轮起生效。若需排除历史中的旧指令，可新建会话。Code 中可对 `ask`、`agent`、`plan`、`template` 单独传 `rules: ["review.md"]` 和 `skills: ["review"]`，使用实际存在的资源。

## MCP 工具

1. 在 **New MCP** 中指定服务器和范围。stdio 需要可启动的命令和参数，HTTP 需要服务地址。检查即将启动的命令或连接的地址。需要令牌时用 **Dext: Set MCP Access Token**，避免将凭据写入项目清单。
2. 确认配置后点 **Discover tools** 启动命令或连接服务。只勾选要开放的工具，点击 **Save MCP** 保存并打开 `.jsonc` 清单。以下示例假设本机已有 `my-docs-mcp` 命令，请按实际服务替换。

```jsonc
{
  "name": "docs",
  "transport": "stdio",
  "command": "my-docs-mcp",
  "args": ["--stdio"],
  "tools": [{
    "name": "read",
    "description": "读取文档",
    "inputSchema": {
      "type": "object",
      "properties": { "uri": { "type": "string" } },
      "required": ["uri"]
    }
  }]
}
```

3. 保存后在 Resources 检查连接和清单诊断。先用已知的只读输入验证，例如在 Code 中 `import { mcp } from "dext"`，再调用 `await mcp.docs.read({ uri: "README.md" })`。带连字符的名称用 `mcp["team-docs"]["read-file"](...)`。
4. 调用前按清单检查必填字段和未知参数。声明输出结构时读取对应字段，否则检查 `mcpRaw` 结果里的 `content`、`structured` 或 `images`。项目清单可以参与生成类型，全局清单仅在本机生效。Code 能调用某个工具并不保证所选聊天 CLI 也已配置该工具。

## 排查问题

| 现象 | 先检查 | 如何确认 |
| --- | --- | --- |
| 没有模型或无法启动 | 在终端检查 CLI 路径和登录状态，再用 Configure Agent 核对配置 | 新建 Ask，发送简单问题，核对实际返回 |
| 项目资源缺失 | 核对工作区信任、项目根目录、资源范围和发现目录 | 在 Resources 刷新，检查名称和诊断 |
| Code 无法运行 | 查看编辑器诊断、导入路径和类型依赖 | 在输入区用 Alt+/ 补全，先运行最小示例 |
| 内置签名不一致 | 查看安装的插件版本和 `.dext/api/dext.d.ts` | 重新加载窗口后检查生成文件，避免手改声明 |
| Skill 或命令不可选 | 检查会话勾选、隐藏设置、包清单和当前后端 | 切回支持的后端，输入 `/` 核对命令 |
| MCP 有补全却调用失败 | 检查清单、服务连接、认证与参数 | 以真实响应为准，声明只描述契约 |
| 执行停滞 | 检查待回答的问题、工具审批和队列状态 | 查看 Turn details，区分等待用户、工具耗时与 Agent 超时 |

## 命令与设置

在 VS Code 命令面板查找以下命令。部分命令仅在运行中或有待处理评论时可用。快捷键为默认值，实际绑定可在键盘快捷方式中按命令 ID 查询。

| 命令 | ID | Windows 与 Linux / macOS |
| --- | --- | --- |
{{commands}}

在 VS Code 设置中搜索 `@ext:blooddot.dext`。下表来自插件声明的默认值。检查当前项目时还要核对用户与工作区设置。以 `Ms` 结尾的时长单位为毫秒。

| 设置 | 默认值 | 用途 |
| --- | --- | --- |
{{settings}}
