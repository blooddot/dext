# Dext UI 架构与 API

[查看 UI 架构图与源码索引](./ui-architecture.zh-CN.md) · [组件目录](./ui-foundation-components.zh-CN.md) · [界面覆盖索引](./ui-foundation-coverage.zh-CN.md)

Dext 的只读输出、单次交互和持续交互共用组件契约。Dext 内部的 Pi 选择、确认、单行输入及编辑弹窗，与用户脚本使用同一套组件构建器和 `ui.show`。可以运行[配置检查任务示例](./examples/ui-task-dialog.ts)体验输入、搜索、按动作校验和提交后的展示。

## 在 Resources 里试用组件

执行命令 `dext.viewResources`，在顶部导航选择 **UI Kit**。Project、Global 和 Dext 只在 **Resources** 页切换资源范围。切回 Resources 会回到离开前的列表或详情。在同一个窗口内切回 UI Kit，当前示例的编辑内容仍会保留。

选择 **UI Guide** 打开 [.dext/handbook/ui-guide.md](../.dext/handbook/ui-guide.md)。工作区无法生成指南时，此入口提供扩展内置的只读版本。

在预览区用 **320 px** 切换窄屏与可用宽度。选择 Steps 查看独立步骤条，Form 查看控件变体。Compositions 分组提供可复制的进度、执行摘要、修复与诊断报告、验证、审核、恢复决策、配置和空状态示例。搜索 Repair report，展开首条诊断比较三轮结果，再分别打开原因和回归用例。对照 Run summary 查看成组统计。参见[视觉规范](./design-system.zh-CN.md)、[实时进度](./examples/ui-workflow-progress.ts)和[审核确认](./examples/ui-review-confirmation.ts)。

点击左侧分类名或聚焦后按 Enter 可以展开、折叠分类。输入组件名（如 `ui.Progress`）或类别（如 `Layout`）可以筛选 8 组共 62 个组件。搜索时自动展开匹配的分类，清空搜索后恢复原来的折叠状态。

1. 选中 `Progress`，在 **TypeScript** 编辑区把 `value: 64` 改为 `value: 82`，观察进度条变化。也可以直接修改 `Grid` 的列数、卡片标题或增删子组件。输入有误时保留上次有效预览，暂停复制与插入。点击 **Reset** 恢复当前组件的默认代码和预览。
2. 切换到 `Button`、`Table` 或 `Dialog` 体验交互。预览区显示最近一次事件或操作，输入的答案不会写入示例。切换组件会清除当前修改。
3. **Copy** 复制包含 `import` 的完整脚本。**Insert in Input** 在当前会话的光标或选区插入示例，识别已有的 `import { ui } from "dext"`。插入后仍由你选择 Code 模式并运行。

示例编辑区与 Input 的 Code 模式共用 Monaco，显示行号和语法高亮。在 **Developer → Editor** 里，把 `mode: "code"` 改成 `mode: "text"` 就能看到同一段内容切换为纯文本，点击 **Reset** 恢复代码模式。

预览支持示例中的 `ui.*` 组件调用、字面量、数组和对象。请保留导入、外层调用和示例事件处理器。组件库只在本地解析并渲染组件，不执行脚本。图片与视频可通过文件选择器临时预览，运行脚本前请将 `src` 改为实际工作区路径。

## 从组件到结果

```ts
import { ui } from "dext";

const target = ui.Select({
  name: "target", label: "范围", options: ["当前项目", "全局"]
});

const result = await ui.show(ui.Dialog({
  title: "设置范围",
  children: [ui.Text({ text: "此设置只影响本次检查。" }), target]
}));

if (result.status === "submitted") {
  await ui.render(ui.Text({ text: result.values.target }));
}
```

组件构建器同步返回普通对象，构建期间没有宿主请求。将根组件换成 `ui.Form`，同一棵树就会在会话中内联显示。把通用组件提取到普通 TypeScript 函数中即可复用。保持字段名为字面量可以获得按名称推导的返回值。动态数据应通过参数传入，组件树只携带 JSON 数据，不接受任意 DOM 属性、CSS、HTML 注入或事件回调。

| 层次 | 共享职责 | 入口 |
| --- | --- | --- |
| 组件 API | 构造带有 type 的节点，保留属性和子节点顺序 | [uiComponents.ts](../src/shared/ui/api/uiComponents.ts) |
| 声明与文档 | 从共享校验规则生成属性和递归类型，结合构建器签名生成 TypeScript 声明与 API 参考 | [uiComponentTypes.ts](../src/features/dextApi/domain/uiComponentTypes.ts)、[generateApiReference.mjs](../scripts/generateApiReference.mjs) |
| 传输 | 用户脚本通过内核发出一次请求。内置业务用 interactionUi 绑定当次宿主和取消信号 | [dextRuntime.mjs](../src/runner/dextRuntime.mjs)、[Pi 弹窗](../src/features/agents/host/adapters/pi/piInteractions.ts) |
| 组件契约 | 只读树与交互树复用展示和布局规则。交互树将控件提取为字段，在原位置留下字段引用 | [uiView.ts](../src/shared/ui/contracts/uiView.ts)、[uiComposition.ts](../src/shared/ui/contracts/uiComposition.ts) |
| 交互 | 校验原始请求、实际动作、答案和取消状态，折叠为面向业务的返回值 | [interactionUi.ts](../src/shared/ui/api/interactionUi.ts)、[uiForm.ts](../src/shared/ui/contracts/uiForm.ts) |
| 视图 | 同一遍历处理只读树、实时控件和历史答案，按介质生成 DOM 或 HTML | [uiViewPresentation.ts](../src/shared/ui/rendering/uiViewPresentation.ts)、[InteractionForm](../src/platform/browser/ui/interactionForm.ts) |

## 属性与兼容性

组件名用 PascalCase，属性与快捷方法用 camelCase。布局通过 `children` 组合节点。字段用 `name` 标识提交值，`defaultValue` 指定初始值。按钮用 `action` 标识操作，可放在正文或 `footer` 中。可用属性由各组件的契约限定，例如 `PasswordInput` 不接受 `defaultValue`。`ui.render` 只接受展示节点，`Tab` 只允许出现在 `Tabs` 内。

```ts
const answer = await ui.confirm({
  message: "现在运行检查吗？",
  confirmLabel: "运行",
  cancelLabel: "稍后",
  onCancel: "return"
});
```

快捷方法仍接受下表中的旧参数。编辑器会把旧拼写标为弃用。同一选项两种拼写同时提供时，camelCase 优先，包括显式传入的 `false`。仅转换参数名，保留原有的表单字段 ID、答案结构和历史记录格式。

| 使用位置 | 推荐参数 | 兼容参数 |
| --- | --- | --- |
| `ui.confirm` | `confirmLabel` | `confirm_label` |
| `ui.confirm`、`ui.form` | `cancelLabel`、`onCancel` | `cancel_label`、`on_cancel` |
| `ui.alert` | `acknowledgeLabel` | `acknowledge_label` |
| `ui.form` | `submitLabel`、`showCancel` | `submit_label`、`show_cancel` |
| `ui.radio`、`ui.checkbox` 及 `ui.form` 中对应字段 | `allowCustom`、`customPlaceholder` | `allow_custom`、`custom_placeholder` |

快捷方法的 `onCancel` 取 `"return"`（默认）或 `"abort"`。`ui.open` 的同名选项是取消事件回调。

## 内部接入

用户脚本、Agent 工具审批和侧栏确认框都用同一组构建器声明组件，通过 `ui.show` 获取 `status`、`action` 和 `values`。业务入口根据交互的归属选择宿主。

- [Conversation](../src/features/conversations/browser/transcriptView.ts) 用 `ui.Toolbar` 和 `ui.Button` 声明编辑、复制、重试、创建分支、添加到输入与删除操作。实时过程和历史用同一组 `ui.Trace`、`ui.TraceLine`、`ui.TraceIcon`、`ui.TraceTitle` 和 `ui.TraceDescription` 渲染节点。
- [Composer](../src/webview/main.ts) 的输入模式、权限菜单、发送与停止按钮复用 `ui.Menu`、`ui.Button`。`ui.Editor` 和主输入框在 [Monaco 适配器](../src/webview/monacoEnvironment.ts)内共享语言、换行和行号等设置。工作流字段保留原文，主输入框单独处理引用、附件和执行命令。
- [Resources](../src/features/resources/presentation/resourceDocuments.ts) 和 [History](../src/features/conversations/host/historyEditorProvider.ts) 使用 `ui.Toolbar`、`ui.SearchInput`、`ui.Button` 等构建器。两页通过[共享渲染函数](../src/shared/ui/components/pageControls.ts)生成 HTML 或挂载 DOM，宿主负责导航和命令。资源新建菜单使用 `ui.Menu`，API 参数表使用 `ui.Table`。
- [Agent 设置](../src/webview/agentSettings.ts)通过 `ui.open` 联动配置、命令和模型列表。在同一个弹窗内切换配置会保留草稿，保存只提交当前配置，取消会放弃所有草稿。命令启动时侧栏尚未就绪则使用 VS Code 原生选择和输入框。
- [工具审批](../src/features/agents/host/components/toolApproval.ts)用 `interactionUi` 绑定本次请求。会话负责等待、取消、历史回放和权限判断。行内审批使用 `ui.Form`，弹窗审批使用 `ui.Dialog`。
- [侧栏](../src/webview/main.ts)用 [dialogUi](../src/platform/browser/ui/dialogUi.ts) 确认丢弃未发送消息或资源草稿。标题等用户内容通过 `ui.Text` 显示为纯文本。结果只交给本地调用者，不进入会话记录。
- [浏览器控件](../src/platform/browser/ui/)负责表单校验反馈、选择、键盘操作、全屏和焦点。会话可以注入带引用的编辑器，本地弹窗默认使用原生输入框。
- [Skill 导入](../src/app/application.ts)通过 `ui.show(ui.Form(...))` 组合多组 `ui.CheckboxGroup`。每组最多 200 项，跨组统一计数和筛选。宿主按标识补充长描述、来源路径和跳过原因，返回值只包含选中的标识。
- [MCP Assistant](../src/webview/mcpAssistantView.ts)在 Webview 内使用 `ui.open(ui.Dialog(...))`。弹窗复用表单字段与操作按钮，生成和工具发现期间保持编辑状态。过程使用 `ui.Disclosure` 和 `ui.Trace`，摘要每帧最多刷新一次。文档输入和工具列表走本地通道，分别保留 80,000 字符和 1,000 项的限制。工具选择与会话分支选择复用本地复选框组，配置预览使用 `ui.Editor` 编辑 JSON。配置变更后需要重新发现工具，旧请求的回执不会覆盖新结果。

## 组件目录

`ui` 提供 62 个组件构建器和 10 个方法。下表列出全部构建器。所有属性均使用 camelCase。子节点通过 `children` 声明，字段使用 `name`，操作使用 `action`。各组件仅接受自身定义的属性。

| 组件 | 可用位置和约束 |
| --- | --- |
| Stack、Inline、Section | 只读根、交互正文及其嵌套布局。Stack 纵向排列，Inline 默认允许折行，Section 必须有 title。gap 取 sm、md、lg |
| Grid | columns 指定 1 到 12 个等宽列，或 minColumnWidth 指定 1 到 2048 像素的最小列宽。两者互斥，默认按 180 像素自动换列。gap 默认 md |
| Box、Card、ScrollArea | Box 支持 padding、gap（默认 md）和 border。Card 需要 title，description 可选。ScrollArea 需要 label，maxHeight 取 32 到 4096 像素，默认 240 |
| List、Tree | List 每个直接子项占一行，ordered 可开启编号。Tree 用 title 定义分支，可递归嵌套，open 默认 false |
| KeyValue、Pagination | KeyValue 展示 label 与字符串、数字或布尔值。可选 `variant: "metric"` 将核心数字放在标签下方，省略或用 `"default"` 保持普通键值布局。Pagination 需要 label，按直接子项分页，pageSize 取 1 到 500，默认 10。省略 total 时使用本地分页，翻页保留输入。提供 total 时按需加载当前页 |
| Popover、Drawer | 按 label 创建触发按钮，children 作为浮层或侧边抽屉内容。可点击外部或按 Esc 收起。隐藏页面和收起面板里的字段仍参与表单校验 |
| Loading | 用 `ui.Loading({ label: "正在加载会话…" })` 在内容区居中显示等待提示。label 必须包含可见文字。数据就绪或加载失败时，由调用方换成完整内容或错误提示。行内提示可用 Spinner |
| Toast、Skeleton | Toast 在当前输出位置显示可关闭的 text，支持 tone，保留到手动关闭。Skeleton 用 label 说明加载内容，lines 取 1 到 12，默认 3 |
| Diff、FileTree、TerminalOutput | 都需要 label。Diff 用 patch 展示最多 4096 行统一差异文本。默认 `mode: "inline"` 按补丁顺序逐行显示。`mode: "side-by-side"` 将旧版放在左列、新版放在右列，按变更块对齐。FileTree 用 paths 展示最多 500 条相对路径，最多 32 层，共 2048 个路径段。TerminalOutput 用 text 展示纯文本日志。FileTree 可用 selectable 选择路径。三个组件均不会读文件、执行命令或应用补丁 |
| NumberInput、SearchInput | 数字输入返回 number，支持 min、max、step 和 defaultValue，省略 step 时允许小数，指定时以 min 或 0 为基准。搜索框返回字符串，业务可在 onChange 里筛选。setValues 传 null 可清空 |
| PasswordInput | 原生密码框，提交时脚本得到字符串。禁止预填和程序回写，省略于草稿、onChange、执行记录及历史答案。脚本应避免将密码写到输出或日志 |
| Flex、FlexItem | 用 Flex 设置排列、对齐、间距和换行，用 FlexItem 控制单个子项的伸缩和初始尺寸 |
| Toolbar、Disclosure | Toolbar 用 label 命名，内容可折行。compact 让字段与标签同行，trailing 将最后一个子项靠右。Disclosure 用 title 作为摘要，可用 meta 补充状态文本，open 默认 false。可通过 updateComponent 更新 title、meta 和 open |
| Tabs、Tab | Tabs 需要 label，children 仅接受 1 至 32 个带 title 和 children 的 Tab。selected 是从 0 开始的初始索引，默认 0 |
| Table | 支持字符串列名与 rows，或结构化列与 dataSource、rowKey。单元格为字符串、数字或布尔值。最多 32 列、500 行和 4096 个数据单元格 |
| Steps | items 含 1 到 128 个 { title, status? }。orientation 支持 auto（默认）、horizontal、vertical。单独展示时只需 items。组合面板在 Form 或 Dialog 中用 metaId 指定标题旁的 Text，summaryId 指定折叠保留的 Inline（直接子元素为 Text 或 Badge）。help 提供标题帮助。旧 task 和 statusLabel 仍可用 |
| Progress、Tooltip | Progress 需要 label，max 默认 100，value 在 0 与 max 之间，省略时为不定进度。Tooltip 用 label 作触发文字，悬停或聚焦显示 text，Esc 收起 |
| Text、Markdown、Code、CodeBlock、Separator | 展示文字、只读 Markdown、行内代码、代码块及分隔线。Separator 可直接无参调用 |
| Badge、Alert、Spinner、Empty | 状态、提示、加载和空状态。Spinner 需要 label，Empty 需要可见 text |
| Trace、TraceLine、TraceIcon、TraceTitle、TraceDescription | 交互正文用 Trace 包裹 TraceLine。行内可以继续嵌套 Trace、展示内容和行部件。只读根仍允许旧的独立行和行部件 |
| Image、Video | 只读输出或交互正文。用 src 指向本地文件，图片用 alt，视频用 label |
| Canvas | 只读输出或交互正文。用 label 描述图形，按 shapes 顺序绘制 |
| Editor | Form 或 Dialog 中的多行编辑器。必填 mode，支持 text 和 code。可设置 language、readOnly、defaultValue、lineNumbers、wordWrap、tabSize 和 height |
| Input、Textarea | 交互正文中的单行与多行字符串，可设置 placeholder 和 defaultValue |
| Select、MultiSelect | 单选返回 string，多选返回 string[]。searchable 显式开关搜索，省略时超过 10 项开启。支持 placeholder |
| Menu | 单选字段用 name、label、options 和可选的 defaultValue。操作菜单用 id、label、items 和 ui.open 的 onEvent |
| Switch、Slider | 开关返回 boolean，默认 false。滑块返回 number，min、max、step 默认分别为 0、100、1，defaultValue 默认取 min |
| RadioGroup、CheckboxGroup | 单选组返回 string，复选组返回 string[] |
| Button | 支持正文和 footer。action 决定返回的业务动作，variant 支持 primary、secondary、outline、ghost、danger，requires 声明该动作额外要求填写的字段 |
| Dialog、Form | 唯一的交互根节点。必填 title 和 children，可传 description、footer。不可嵌套 |

以下是后续组件目录。已有内部部件的覆盖面见[基础组件目录](./ui-foundation-components.zh-CN.md)和[页面索引](./ui-foundation-coverage.zh-CN.md)。表内名称用于规划，在生成的声明中出现前均不可通过脚本构建。

| 范围 | 计划补齐或开放 |
| --- | --- |
| 布局与容器 | Spacer、Panel、Collapse、Accordion |
| 内容与基础 | Heading、Paragraph、Link、IconButton、ButtonGroup、Icon、Avatar |
| 输入与表单 | Radio、Checkbox、Field、FieldGroup、Label、FieldError、FormActions |
| 数据展示 | ListItem、Tag |
| 导航 | Dropdown、Breadcrumb |
| 反馈与浮层 | Result、ContextMenu |
| Dext 专用展示 | FileLink、Thinking |

## 选择布局

`Stack` 纵向排列，`Inline` 横向排列且默认换行，都基于 Flexbox。Atlassian Design System 的 [Stack](https://atlassian.design/components/primitives/stack/) 和 [Inline](https://atlassian.design/components/primitives/inline/) 也采用这组名称。Dext 自己定义参数和间距，`Inline` 不是 CSS 的 `display: inline`。

| Dext 快捷写法 | 对应的 Flex 排列参数 | 常见用途 |
| --- | --- | --- |
| `ui.Stack({ children })` | `direction: "column", align: "stretch", gap: "md"` | 纵向排列字段和说明 |
| `ui.Inline({ children })` | `direction: "row", align: "start", gap: "sm", wrap: true` | 短标签和状态徽章 |

两者只约定常用的排列方式。表单中的 Inline 还会给直接子字段预设 160 像素的伸缩基准。想精确设置各子项的宽度和伸缩比例时用 FlexItem。

- 需要共享列宽并在窄窗口中自动减少列数时，用 `ui.Grid({ minColumnWidth: 185, children })`。需要固定两列时用 `ui.Grid({ columns: 2, children })`。
- 只是增加内边距时用 Box。需要展示标题和说明时用 Card。需要限制长内容高度时用 ScrollArea。
- Form 和 Dialog 全屏时，正文中的 Markdown 和外层 ScrollArea 会根据可用高度滚动，Tabs 内的报告同样适用。内嵌在另一个 ScrollArea 中的区域保留自己的上限。还原后重新使用原来的 `maxHeight`，例如 `ui.ScrollArea({ label: "报告", maxHeight: 360, children: [ui.Markdown({ source: report })] })`。
- [构建预览示例](./examples/ui-grid-dialog.ts)组合了自适应网格、输入、抽屉、分页和只读检查报告。示例仅使用模拟数据。

## 用 Flex 组织界面

Stack 和 Inline 适合常规纵排和横排。需要按比例分配空间时，给需要伸缩的直接子项套上 FlexItem。例如，下面的输入框优先占满剩余宽度，窄窗口中开关可以换行。

~~~ts
import { ui } from "dext";

const result = await ui.show(ui.Dialog({
  title: "构建选项",
  children: [
    ui.Flex({ wrap: true, align: "center", gap: 12, children: [
      ui.FlexItem({ grow: 1, basis: 180, children: [
        ui.Input({ name: "name", label: "名称" })
      ] }),
      ui.Switch({ name: "optimize", label: "优化资源" })
    ] })
  ]
}));
~~~

- `direction` 默认为 `row`，也可选 `column`、`row-reverse`、`column-reverse`。`wrap` 默认关闭。`gap` 可取 sm、md、lg 或 0 到 128 的像素值，默认 md。
- `justify` 控制主轴分布，默认 start，可选 center、end、space-between、space-around、space-evenly。`align` 控制交叉轴，默认 stretch，可选 start、center、end、baseline。子项可通过 `alignSelf` 单独设置交叉轴对齐。
- `grow` 和 `shrink` 取 0 到 100，默认分别为 0 和 1。`basis` 默认为 auto，可传 0 到 8192 的像素值或 0% 到 100% 的整数百分比字符串。
- 标签页和折叠区切换时保留字段值。未选中的标签页及收起的区域仍参与校验和提交，字段自身设置 hidden 或 disabled 时才跳过。工具栏可以组合字段、展示内容和操作按钮。
- `ui.open` 的 onChange 和 setValues 沿用字段值类型。开关的 false 和滑块的 0 都是有效答案，setValues 传 null 可将这两种控件恢复为默认值。

[完整弹窗示例](./examples/ui-flex-dialog.ts)组合了 Flex、标签页、菜单、开关、滑块、折叠区、提示、工具栏、进度和表格。

## 文本与代码编辑

用 `ui.Editor` 创建可编辑字段。原来使用 `ui.CodeEditor` 的脚本需要改用 `ui.Editor` 并传入 `mode: "code"`。要保留原先的自动换行，请显式设置 `wordWrap: true`。

~~~ts
import { ui } from "dext";

const result = await ui.show(ui.Form({
  title: "发布说明",
  children: [
    ui.Editor({ name: "notes", label: "说明", mode: "text" }),
    ui.Editor({ name: "config", label: "配置", mode: "code", language: "json", defaultValue: "{}" })
  ]
}));
if (result.status === "submitted") {
  const { notes, config } = result.values;
  await ui.render(ui.Stack({ children: [ui.Text({ text: notes }), ui.CodeBlock({ code: config })] }));
}
~~~

| mode | 默认行号 | 默认换行 | language |
| --- | --- | --- | --- |
| `"text"` | 隐藏 | 自动换行 | 始终使用纯文本 |
| `"code"` | 显示 | 横向滚动 | 选择高亮语言，默认 `plaintext` |

`lineNumbers` 和 `wordWrap` 可以覆盖模式默认值。编辑 Markdown 源文时可使用 `mode: "code", language: "markdown", wordWrap: true`。这会高亮源文，展示排版后的内容可用 `ui.Markdown`。

`ui.Editor` 返回普通字符串，沿用表单 20,000 字符限制。只读字段仍提交值，禁用和隐藏字段会省略值。使用 `setValues` 更新正文，使用 `reset` 恢复初始值。工作流中的编辑器按原文处理内容，不会执行代码或把路径变成引用。

## 媒体预览

在工作区放入示例素材后，可直接运行下面的脚本。替换路径即可使用自己的图片和视频。只展示一个文件时，可以去掉另一个组件。

~~~ts
import { ui } from "dext";

await ui.show(ui.Dialog({
  title: "预览",
  children: [
    ui.Image({ src: "assets/cover.png", alt: "封面" }),
    ui.Video({ src: "assets/demo.mp4", label: "演示视频" })
  ],
  footer: [ui.Button({ action: "done", label: "完成" })]
}));
~~~

- 媒体使用工作区内的路径或 Dext 附件引用，例如 .dext-global/attachments/demo.mp4。宿主只在受信任工作区解析文件，检查实际路径归属、文件类型与后缀。远程 URL、数据 URL 和目录穿越均不支持。历史保存文件引用，文件移走后显示不可用提示。
- 图片支持 PNG、JPEG、GIF、WebP、BMP。视频接受 MP4、WebM、OGV，实际播放取决于当前 Webview 解码器，优先使用 H.264 MP4。视频提供原生播放、进度和音量控件，默认暂停。显示后会读取整个文件，适合短片。关闭或移除组件时释放媒体资源。
- Canvas 的 width 和 height 各为 1 到 2048 像素，每张最多 512 个图形。ui.render 和 ui.show 都将每张画布计为一个组件。图形计入请求字节数，不占用额外组件名额。左上角是原点，颜色写成 #RRGGBB 或 #RRGGBBAA。rect 使用左上角和宽高，circle 使用圆心和半径，line 使用起点和终点，text 使用基线起点。绘图数据可回放，脚本不能传入绘图函数。
- 三个展示组件也可以直接交给 ui.render。编辑器需要表单或弹窗。可运行的[完整示例](./examples/ui-media-dialog.ts)包含四个组件和提交结果处理。

## 交互规则

`ui.open` 和 `ui.show` 接收的 `UiSurface`（`ui.Form`、`ui.Dialog` 或直接传入的对象）支持 `notify?: boolean`。省略或传 `false` 时，面板打开和更新都保持静默。设为 `true` 时，Dext 会在侧栏或通过 VS Code 原生通知提醒用户响应一次。面板仍处于 `waiting`，事件、提交、取消、关闭和 Promise 的处理不变。页脚和按钮配置不影响提醒。`ui.confirm` 等快捷交互、Agent 提问和工具审批仍照常提醒。

1. 字段和按钮各自要求名称唯一。字段需要 label，默认必填。选项可用字符串或带 value、label、description 的对象。单选默认值为一个选项值，多选为不重复的值数组。可选字段留空时从 values 省略，读取时要考虑 undefined。
2. 未提供 footer 时显示取消，若正文也没有提交按钮则补上默认提交。显式 footer 可省略取消。订阅 onEvent 的 ui.open 可用显式 `footer: []` 创建无提交动作的面板。其他表单的正文和页脚合计至少提供一个提交动作，最多一个提交动作标为 primary。没有主动作时首个提交动作承接 Enter。取消动作保留名称 cancel，默认使用 ghost 外观，也可显式选择 danger，不参与校验。显示顺序为取消、普通动作、主动作。按动作增加的 requires 只能引用已声明字段。
3. 提交返回 kind 为 ui、type 为 show 的结果。先检查 status 为 submitted，再使用 action 和 values。取消返回 cancelled、cancel 和空对象。关闭窗口和取消按钮语义一致，终止运行会中断等待。必填约束始终生效，草稿可跳过的字段应设为可选，再通过最终提交按钮的 requires 限制。
4. 内核拒绝函数、循环引用和非 JSON 对象。宿主再次校验树结构与选项。交互请求限制为 32 层、1000 个组件、200000 字节、32 个字段、每字段 200 个选项、8 个提交动作。只读输出沿用 32 层、1000 节点、256 KiB 的限制。
5. 宿主用 sessionId、turnId、requestId 区分交互。等待期间保留草稿，验证失败继续等待。提交、取消或中断只结算一次，迟到的消息不能重开界面。实时卡片和历史回放在相同位置展示答案，保留只读内容。重放不分发业务动作，不恢复可编辑控件。内部敏感输入沿用原有脱敏路径。

## 主题与交互规范

配色来自 VS Code 主题和 Dext 外观设置，经 [ui.css](../media/ui.css) 中的颜色、间距、圆角和焦点变量落到组件。展示 tone 有 normal、muted、info、success、warning、error。任务 status 有 pending、in_progress、completed、skipped、paused、waiting、blocked 和 failed。深色、浅色、高对比度与减少动画都沿用共享规则。

选中行使用背景和选中标记，悬停与按压使用状态色。键盘焦点有独立轮廓，高对比度保留清晰边界。弹窗打开时优先聚焦首个可编辑控件，没有字段时聚焦弹窗。Esc 先关闭子浮层，再退出全屏或取消弹窗。关闭后恢复先前焦点。校验错误关联具体控件，提交等待期间禁止重复发送。窄栏允许折行，组件复用标签和原生键盘语义。

## 脚本持续交互

单次询问使用 `await ui.show(view)`。需要边编辑边预览或连续执行动作时，使用 `await ui.open(view, handlers)`。两种方式都接受 `ui.Form` 和 `ui.Dialog`，使用相同的组件和校验。下面的[任务预览示例](./examples/ui-live-review.ts)可以直接放入 Dext Code 运行，也可以在 API 页的 `ui.open` 条目中查看。

```ts
import { ui } from "dext";

const view = await ui.open(ui.Form({
  title: "检查任务",
  children: [ui.Input({ name: "task", label: "任务名称" })],
  footer: [
    ui.Button({ action: "cancel", label: "取消", variant: "ghost" }),
    ui.Button({ action: "preview", label: "预览" }),
    ui.Button({ action: "save", label: "保存", variant: "primary" })
  ]
}), {
  async onAction(event, controls) {
    if (Array.from((event.values.task ?? "").trim()).length < 2) {
      await controls.setErrors({ task: "任务名称至少需要两个字符。" });
      return;
    }
    if (event.action === "save") return "submit";
    await controls.setStatus(`上次预览的任务为「${event.values.task}」`);
    await controls.update("preview", { label: "刷新预览" });
  }
});

const result = await view.closed;
if (result?.status === "submitted") {
  await ui.render(ui.Text({ text: `已确认任务「${result.values.task}」` }));
}
```

- 脚本用 `await ui.open(...)` 等待界面创建，再用 `await view.closed` 等待最终结果。脚本运行结束时，宿主会关闭未结束的界面。需要等待用户输入时，请保留最后一次等待。
- `onAction(event, controls)` 接收通过校验的 `event.action` 和 `event.values`。返回 `"submit"` 会提交本次结果，返回空值会继续编辑。省略 `onAction` 时，第一次有效操作会直接提交。回调可以调用其他 Dext API。等待回调期间禁止重复提交，用户仍可取消。
- `controls` 和 `view` 都提供 `update(action, props)`、`setStatus(text)`、`setErrors(errors)` 和 `close()`。脚本需用 `await` 等待每次操作的回执。`update` 可以修改已有提交按钮的 `label`、`disabled` 或 `loading`。空更新、未知属性、未知操作以及关闭后的更新会报错。`setStatus("")` 清空临时纯文本。更新按钮和状态时保留字段、选择、光标和滚动位置。
- `await controls.setErrors({ task: "这个名称已经存在" })` 按字段名一次替换所有错误。每条为 1 至 2000 个字符的非空白纯文本。字段名必须已声明，非法更新整批拒绝。传入 `{}` 清空所有错误，也可以在回调外用 `view.setErrors` 主动设置。
- 错误显示在对应控件下方，首条提示会滚动到可见区域。提交按钮暂时禁用，用户仍可取消。编辑任一字段会清除该字段的错误，其他字段保留。校验等待期间已修改的字段会忽略旧结果。每次操作独立校验，回调设置了错误后即使返回 `"submit"` 也会保留表单。临时错误不会写入历史。
- `view.closed` 在提交或用户取消时返回与 `ui.show` 相同的结果。用户取消时会先等待可选的 `onCancel()`，取消结果不包含草稿。主动调用 `await view.close()` 时，`view.closed` 返回 `undefined`，不会触发 `onCancel`。回调异常会让 `view.closed` 拒绝。停止运行时宿主直接清理界面。
- 回调留在脚本进程中。宿主内部的 `interactionUi.open` 使用相同组件和动作语义，可同步取得句柄和更新控件。[脚本通信](../src/runner/dextLiveViews.ts)按运行、视图和动作匹配回执。
- [共享交互逻辑](../src/shared/ui/rendering/liveUiRequest.ts)统一处理按钮锁定、异步回调、字段更新、校验和关闭结果。浏览器本地弹窗同步创建句柄，工作流通过进程消息异步取得句柄。两者都可以等待 view.closed。会话[请求代理](../src/features/conversations/host/uiInteractionBroker.ts)负责匹配会话、回合和请求。Webview 忽略过期快照，重放最后一次有效状态。历史只保留最终公开表单与已提交的答案，预览、临时提示和回调不会写入历史。
- Skill 导入超过 10 项时，在支持持续交互的会话里提供 `Preview selection`。它显示上次预览时的选中项，包括当前筛选隐藏的项。修改选择后可以刷新预览。只有 `Continue import` 会继续导入，最终以这次提交的选择为准。
- MCP Assistant 在浏览器内使用相同的按钮更新和状态提示。它直接处理本地事件，通过 MCP 请求标识匹配生成与保存回执。

### 按组件更新和接收事件

[发布清单示例](./examples/ui-component-events.ts)演示正文按钮、进度条、表格和受控标签页。也可以在 Resources 的 ui.open 条目中打开 UiComponentEvent 示例。

每个组件可以带一个 `id`，同一张交互界面中须唯一，长度为 1 至 128 个字符，首尾不能有空白。它只标识组件，不会成为 DOM 的 id。字段提交仍使用 `name`，按钮业务动作仍使用 `action`。需要按组件更新时显式传入 id。

| 组件 | 事件与更新 |
| --- | --- |
| Button | 页脚按钮走提交或取消。正文按钮在订阅 onEvent 时默认触发 click，跳过必填校验并保持打开。需要提交时传 `intent: "submit"`。ui.show 和未订阅 onEvent 的 ui.open 中，正文默认提交。显式 `intent: "action"` 需要 onEvent，不能声明 requires。取消始终用 `action: "cancel"` |
| Button 外观 | icon 接受 Codicon 名称。`iconOnly: true` 要求同时设置 icon，label 仍作为按钮的无障碍名称。可单独用 `view.updateComponent(id, { icon: "add" })` 修改图标。按动作更新按钮时 `view.update(action, { icon: "add" })` 同样有效。也可改 label、disabled 和 loading，加载中禁止点击 |
| 表单字段 | change 包含 name 和当前 value，清空后可能为 undefined。可更新属性与 updateField 一致。密码不触发变更事件，也不能程序回写 |
| Tabs | Tab.value 是唯一的字符串键，省略时用从 0 开始的索引字符串。Tabs 可选 value、defaultValue、旧版 selected 之一。change 返回目标键 |
| Pagination | value、defaultValue 和 change 使用从 1 开始的页码，不能超过实际页数 |
| 展示叶节点 | 直接更新组件原有属性，如 Progress.value、Table.rows、Image.src、Text.text。合并后仍校验范围、表格列数、媒体路径和请求大小。不能替换类型、标识或子树 |

- `onOpen(view)` 在请求开始时执行一次。它可以初始化状态，不能用来判断首帧已经绘制。回调结束前锁定操作。
- `onEvent(event, view)` 通过 type 区分事件，component 给出组件类型。未给按钮或字段设置 id 时，event.id 分别使用 action 或 name。导航事件需要 id。提交按钮校验通过后先发送 click，再调用 onAction。字段变更先进入 onEvent，再进入 onChange。取消走 onCancel。
- 在订阅事件的界面中，Tabs 和本地 Pagination 用 defaultValue 指定本地初始状态，用 id 和 value 声明受控状态。受控组件只发出切换请求，脚本调用 `await view.updateComponent(event.id, { value: event.value })` 确认切换。更新 value 后进入受控模式。程序更新不会再次触发事件。reset 恢复初始定义。
- 按需分页需要在 `ui.open` 中订阅 `onEvent`。指定 `total`（总条目数）、`id` 和 `value`，只传当前页的展示组件。翻页时，脚本根据事件的 `value` 取数，再用一次 `updateComponent` 提交页码和内容。提交前保留当前页。表单输入、提交按钮放在分页外。
- 用户手动切换 `Disclosure` 或 `Tree` 后，显式更新 `open` 会应用指定的展开状态，即使它与初始声明相同。只更新折叠面板的标题会保留用户的选择。
- 异步操作期间，排队的表格行点击属于产生点击时的表格版本。替换该表格或重置界面后，旧点击会被丢弃，即使新数据复用了相同的行键。只更新其他组件时，原表格的点击仍然有效。
- `onClose(result)` 在释放请求后执行一次，view.closed 等待回调完成。主动关闭时 result 为 undefined。运行被强制中止或脚本提前结束时，宿主会回收请求，脚本清理逻辑应在运行结束前完成。
- 更新展示内容不会重新创建相邻输入框和编辑器。脚本应等待每次更新回执。临时字段值只通过实时请求传送，展示内容的最终版本会随界面保存到历史，请勿把密码等敏感内容写入展示组件。

### 读取草稿、校验与聚焦

[构建报告示例](./examples/ui-data-dialog.ts)将表单与操作菜单、表格、文件树组合起来。也可在 Resources 的 ui.open 条目中查看 UiTable 示例。

字段可传 `rules` 数组，最多 16 条。每条规则提供非空 `message` 和 `required: true`、`minLength`、`maxLength` 中的至少一个条件。按声明顺序显示第一条未满足的规则。必填规则会使字段必填。字段默认必填，允许留空时设置 `required: false` 并省略必填规则。空的可选值跳过长度检查。文本按 Unicode 码点计数，选项按已选数量计数，数字、滑块、开关只支持必填规则。

| 方法 | 结果 |
| --- | --- |
| `await view.getValues()` | 从当前表单读取草稿。隐藏、禁用、密码和未填写字段不返回。数字、开关和多选保留各自的值类型。无效的数字可能导致读取失败，可先校验 |
| `await view.validate()` | 显示所有可用字段的错误，返回布尔值。不会触发提交或检查特定按钮的 requires |
| `await view.validateField("title")` | 只检查指定字段的结果。参数使用字段 name |
| `await view.focus("title")` | 打开所在的标签页、分页或折叠分支并移动焦点。字段不存在、不可用或无法聚焦时抛错 |
| `await view.resetFields(["title"])` | 恢复所选字段的初始值、选项、可用性与校验状态，同时保留其他字段和组件状态。省略参数会恢复所有字段 |

读取、校验和聚焦操作等待 Webview 回执，同一界面内按顺序执行。等待超过 10 秒或界面关闭时，未完成的请求会失败。密码仅在正式提交时进入脚本，校验密码只返回是否通过。

### 数据组件与媒体事件

在 `ui.open` 中为组件设置唯一的 `id` 并注册 `onEvent`。表格和树的选择通过事件提供，不加入表单的 `values`。历史回放和 `ui.render` 的表格按数据源原始顺序展示全部行。

- `Table` 的传统写法使用字符串列名和等宽的 `rows`，行键为从 0 开始的原始索引。结构化写法使用 `columns: [{ key, title, sortable? }]` 和 `dataSource`。每行必须具备所有列键，以及 `rowKey` 指定的唯一字符串或数字键。额外字段也计入容量限制。点击行触发 `rowClick`，值为行键。排序触发 `sort`，返回列键及 `direction`，取值为 `asc` 或 `desc`。排序会返回第一页。
- `selectable: true` 开启表格复选，`selectionChange` 返回跨页已选行键数组。`pagination: { pageSize: 20 }` 启用本地分页，`pageChange` 返回从 1 开始的页码。本地模式下，通过 `updateComponent` 更换数据后，表格重新初始化排序、页码与选择。
- `Tree` 展开或折叠触发 `expand`，值为布尔值。脚本可通过 `updateComponent` 设置 `open`。开启 `selectable` 后，点击标题触发 `select`，值为标题。`FileTree` 用同名事件返回声明中的文件路径。
- `Menu` 操作项包含 `label` 和唯一的 `action`，可传 `group`、`submenu`、`disabled`、`icon` 和纯文本 `description`。`checked` 接受 `true`、`false` 或 `"mixed"`。省略时不显示选中标记。选中状态由脚本控制，点击不会自动切换。点击可用项触发 `action` 事件，从 `event.action` 取操作名。支持在运行中替换整个 `items` 数组。
- `Image` 设置 `preview: true` 后可点击图片或按回车预览，打开时触发 `preview`。预览窗口可切换原始尺寸和适应窗口，按 Esc 关闭。`Video` 支持 `play`、`pause` 和 `ended` 事件。媒体继续使用宿主解析的本地路径。
- `Editor` 的 `lineNumbers` 和 `wordWrap` 接受布尔值，`tabSize` 为 1 到 16 的整数，`height` 为 80 到 1200 的整数，单位为像素。

#### List 和 Table 按需查询

数据量较大时，`ui.open` 可以让脚本根据查询条件取数，只把当前页交给组件。对使用 `dataSource` 的 `List`、`Table` 设置 `id` 和 `pagination: { pageSize, value, total }`，在 `onEvent` 中处理 `queryChange`。初始页由脚本提供。省略 `total` 时沿用本地分页。

- `value` 是从 1 开始的页码，`total` 是本次查询匹配的总条目数。脚本根据查询结果更新总数。空结果使用第 1 页、`total: 0` 和空数组。
- `event.value` 提供 `page`、`pageSize`、`search`、`filters` 和可选的 `sort`。搜索、筛选或排序会请求第 1 页。脚本在整个数据集上处理条件，返回一页数据。按需模式只展示传来的记录。
- 脚本通过一次 `updateComponent` 更新 `dataSource` 和 `pagination`。脚本可保留旧内容，等到取数成功再提交新页。
- `Table` 使用稳定的 `rowKey`，跨页复选由行键标识。打开 `selectable` 后，`selectionChange` 返回所有已选键，包括其他页的选择。用 `selectedRowKeys` 回填，传空数组清空。跨页选择需要所有页使用一致的行键。
- `Pagination` 也可以在筛选后更新总数，调用 `updateComponent(id, { total, value, children })`。页码和当前内容一起更新。


### 动态字段与联动

可以直接运行[配置检查环境示例](./examples/ui-linked-fields.ts)，也可以在 API 页 `ui.open` 的 `UiChangeEvent` 下查看。选择“远程”会切换目标列表、显示分支并停用附加检查。点击“恢复默认”可回到初始状态。

| 调用 | 效果 |
| --- | --- |
| `await view.setValues({ branch: "main", checks: ["测试"] })` | 只改指定值。单选和文本传字符串，多选传字符串数组，`null` 清空 |
| `await view.updateField("branch", { hidden: false, required: true })` | 修改单个字段，支持 `value`、`hidden`、`disabled`、`required`。选择控件还能更新 `options` |
| `await view.updateFields({ target: { options: ["测试环境"], value: "测试环境" }, checks: { disabled: true } })` | 原子更新多项，任一非法时整批不生效 |
| `await view.reset()` | 恢复初始字段及按钮状态，清空状态消息和错误，保持界面打开。无论是否设置 id，页签、分页、折叠、树和表格都会恢复初始状态，浮层关闭，已关闭的 Toast 重新显示 |

- 输入组件初始属性支持 `hidden` 和 `disabled`。隐藏或禁用后，草稿留在表单内，字段不参与校验、动作的 `requires` 或返回值。重新启用时保留仍然有效的选择。替换选项时可同时传入新值，否则自动去掉失效选择。选项仍需 1 至 200 个且值不重复。
- `onChange(event, controls)` 按需订阅编辑，`event.name` 可区分字段并推导 `event.value` 的类型，`event.values` 为当前可用的部分答案。清空后值可为 `undefined`。即使表单尚未填完也可以联动。未订阅 onEvent 和 onChange 时不发送逐次编辑。程序赋值、刷新选项和重置都不会再次触发回调。
- 等待异步回调时可继续编辑或取消。每个被改过的字段只保留最新一次待处理变化，按顺序发送。旧回调不会用先前的值覆盖等待期间的新输入。回调中可以使用其他 Dext API，建议仅对相关字段执行更新。
- `ui.open` 提交的 `values` 允许缺少动态字段，使用前检查值是否存在。`ui.show` 对静态且可用的必填字段仍推导为确定类型。`onAction` 中更新字段或重置时会保留表单，用户确认新值后再提交。状态提示、错误和未提交的动态值不写入历史。
- 插件内的 MCP Assistant 用同一套 `updateFields` 和 `onChange` 更新配置草稿与保存位置，编辑后原有发现结果失效。主按钮通过 `updateComponent` 更新文字、加载和禁用状态。

### 用菜单切换显示选项

```ts
import { ui } from "dext";

let showDetails = false;
const items = () => [{
  action: "toggle", label: "显示详情", icon: "list-tree",
  description: "切换报告中的详细步骤", checked: showDetails
}];

const view = await ui.open(ui.Dialog({
  title: "报告选项",
  children: [
    ui.Menu({ id: "options", label: "显示设置", items: items() }),
    ui.Text({ id: "summary", text: "仅摘要" })
  ],
  footer: [ui.Button({ action: "done", label: "完成" })]
}), {
  async onEvent(event, view) {
    if (event.type !== "action" || event.action !== "toggle") return;
    showDetails = !showDetails;
    await view.updateComponent("options", { items: items() });
    await view.updateComponent("summary", { text: showDetails ? "摘要和详细步骤" : "仅摘要" });
  }
});
await view.closed;
```

## 旧接口迁移

| 现有写法 | 迁移选择 |
| --- | --- |
| ui.render({ nodes }) | 继续支持有序数组。单个展示组件可直接传给 ui.render |
| ui.form({ fields, actions }) | 现有返回值、默认值、取消策略与 answers 保持不变。需要混排时改用 ui.show(ui.Form(...)) 或 ui.show(ui.Dialog(...)) |
| ui.input、ui.select、ui.radio、ui.checkbox、ui.confirm、ui.alert | 保留原有快捷方法及其结果。组合时使用大写构建器，逐个字段迁移 id 到 name、default 到 defaultValue |
| 旧历史与 Agent 表单 | 无 layout 时按原字段顺序渲染，保留旧答案、秘密字段和宿主专用行为 |

Conversation、Composer、Resources 和 History 通过共享部件构建界面。Monaco、视频解码和画布由浏览器适配器管理。每次增加公共组件需覆盖类型提示、运行时校验、主题、键盘、窄栏、取消和回放中适用的行为。新增脚本能力从共享组件定义进入声明与参考页。
