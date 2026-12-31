# 工作流与自定义 API

优先使用组件默认反馈。调整单个阶段时指定该阶段，复用配置使用 `ui.motion()`。在 UI Kit 组件页直接操作示例或重播，专项动效对照见 **Motion** 分类。

[Code 工作流](#code-工作流) · [自定义 API](#自定义-api) · [交互与展示](#交互与展示)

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

下表从内置注册表生成，列出对象参数中的必填字段。`ui.show` 直接接收表单或弹窗，`ui.render` 也可直接接收展示节点。组件构建器和持续交互 `ui.open` 见[交互与展示](#交互与展示)，项目定义的工具见[MCP 工具](./resources.md#mcp-工具)。

| 调用 | 必填字段 | await 后的结果 |
| --- | --- | --- |
{{methods}}

资源页的 **Create** 会直接启动 Code 会话，显示实际调用并打开创建表单。也可以自己运行 `api.create()`，或按顺序传入类型、保存范围、初始描述和 `echo`。所有参数都可以省略。表单默认选择 API 和项目目录；没有可用项目时选择全局。可以在表单中修改预填值，提交后才开始生成，取消会结束本次调用。每轮可生成一份资源，整轮 Code 成功后保存文件。从 GitHub 导入 Skill 时选择 **Skill from GitHub**，核对后点击 **Install**。

```ts
import { api } from "dext";

await api.create("rule", "global");
```

### 管理资源

资源页的列表、检查、引用、编辑、格式化和删除操作会在 Code 会话中展示调用。脚本可直接读取返回值。传入 `echo: true` 会同时展示结果。路径相对于各资源目录，例如 `api/team/explain.ts` 传 `team/explain.ts`。

```ts
import { api } from "dext";

const { items } = await api.list({ type: "api", scope: "project" });
const entry = items.find(item => item.path === "team/explain.ts");
if (entry) {
  const { path, scope } = entry;
  const report = await api.check({ path, scope, echo: true });
  if (report.issues.length) {
    await api.references({ path, scope, echo: true });
  }
}
```

- `api.list()` 查询所有可用范围的 API、Rule、Skill 和 MCP 配置。加 `modules: true` 可包含内部模块。其他操作默认使用项目范围，操作全局资源时传 `scope: "global"`。
- `api.check()` 检查当前范围的所有 API，也可以指定 `path` 或 `namespace`。分别查看 `issues` 和无法检查的 `unavailable`。`api.references()` 返回直接和间接静态引用。
- `api.edit({ type: "rule", path: "review.md" })` 打开修改表单。生成草稿后核对差异，点击 **Apply** 才写入。
- `api.format({ path: "team/explain.ts" })` 使用 VS Code 格式化，保留未保存的编辑。传入 `range: "namespace"` 可处理整个命名空间。遇到共享模块时会询问是否包含，也可以传 `shared` 指定。
- `api.delete({ type: "rule", path: "review.md" })` 始终需要确认。删除导入包中的 Skill 会卸载整个包。确认后立即移到回收站，后续脚本报错不会撤销删除。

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

资源页的 **Refactor** 会在 Code 会话中运行 `api.refactor(...)`。手写 `await api.refactor()` 也会打开同一张 Dext 表单。先确认模块路径、范围和允许的修改，再核对涉及的文件与 **Structure** 检查项。每项显示函数、位置和建议，默认勾选。可以取消勾选、另选目标或补充说明。点击 **Generate draft** 后，所选要求会随源码一起发给模型。进度面板会显示生成、校验和修复轮次。检查通过后打开差异，点击 **Apply** 才写入文件。下面的调用会预填路径、范围和说明。

```ts
import { api } from "dext";

await api.refactor({
  path: "team/explain.ts",
  range: "dependencies",
  input: "抽取重复的格式化逻辑",
  echo: true
});
```

在 Code 中导入命名空间。选择已配置的 Agent 再运行。

```ts
import { team } from "dext/api/team";

const answer = await team.explain("搜索结果如何分页");
console.log(answer.text);
```

- 解析顺序为 `.dext/api`、`dext.apiDirectories` 中的目录、全局 API。全局资源只存在于本机，团队共享的依赖放在项目里。
- 项目有 `.dext/api/**/*.ts` 时，Dext 同步 `.dext/api/dext.d.ts` 和 `.dext/tsconfig.json`。前者可查完整签名、结果类型和项目 MCP 工具。后者提供模块映射。`.dext/package.json` 只在缺失时创建，保留 `"type": "module"`。
- 需要 Node 类型时，在 `.dext` 中安装项目依赖，并在 API 源文件顶部加入 `/// <reference types="node" />`。可直接使用 `import fs from "node:fs/promises"`。`dext` 由运行环境提供，无需安装同名 npm 包。

### API 编写规范

{{apiGuidance}}

## 交互与展示

设计工作流界面前，先看 [Dext 界面设计指南](./ui-guide.md)。按任务选择最接近的组合，先设计首屏结论与异常，再安排证据。交付前按指南自检实际渲染。也可在 **UI Kit → UI Guide** 打开。**Compositions** 中的名称是组合示例，按[组件规范](./ui-guide.md#组件规范)选择构建器。

执行 **Dext: View Resources**，进入 **UI Kit**。按名称搜索组件，修改 TypeScript 示例看预览，点击 **Copy** 或 **Insert in Input**，再到 Code 运行。预览只渲染支持的示例。

先选用组件默认反馈。需要调整单个效果时传 `motion` 对象，多个界面共用时用 `ui.motion()` 定义并通过 `.with()` 派生，传给组件前调用 `.build()`。参见[动效示例](./ui-examples.md#动效示例)。不要在业务步骤之间插入等待来模拟动画。

需要弹框进出、悬浮提示或数据变化反馈时，先看[动效选型与示例](./ui-guide.md#动效规范)。在 **UI Kit → Motion** 用 **Play** 播放。多项内容一起出现时，用 `Stack` 或 `Grid` 的 `motion` 配置顺序、交错或并行入场，参见[编排与交互](./ui-guide.md#编排与交互)和[规范与实现依据](./ui-guide.md#规范与实现依据)。数值和列表变化用同一个 `id` 调用 `view.updateComponent`，让界面从上一次状态过渡到新状态。历史记录保留最终结果。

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
