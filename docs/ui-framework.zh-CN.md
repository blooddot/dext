# Dext UI 架构与 API

第一阶段交付可组合的只读输出、单次交互和两者共用的布局。Dext 内部的 Pi 选择、确认、单行输入及编辑弹窗，与用户脚本使用同一套组件构建器和 `ui.show`。可以运行[配置检查任务示例](./examples/ui-task-dialog.ts)体验输入、搜索、按动作校验和提交后的展示。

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
| 组件 API | 构造带有 type 的节点，保留属性和子节点顺序 | [uiComponents.ts](../src/shared/lib/ui/uiComponents.ts) |
| 声明与文档 | 从组件名、控件校验规则和展示类型生成 TypeScript 声明，再生成 API 参考 | [uiComponentTypes.ts](../src/features/workflow/domain/uiComponentTypes.ts)、[generateApiReference.mjs](../scripts/generateApiReference.mjs) |
| 传输 | 用户脚本通过内核发出一次请求。内置业务用 interactionUi 绑定当次宿主和取消信号 | [dextRuntime.mjs](../src/runner/dextRuntime.mjs)、[Pi 弹窗](../src/features/agents/host/piInteractions.ts) |
| 组件契约 | 只读树与交互树复用展示和布局规则。交互树将控件提取为字段，在原位置留下字段引用 | [uiView.ts](../src/shared/contracts/uiView.ts)、[uiComposition.ts](../src/shared/contracts/uiComposition.ts) |
| 交互 | 校验原始请求、实际动作、答案和取消状态，折叠为面向业务的返回值 | [interactionUi.ts](../src/shared/lib/ui/interactionUi.ts)、[uiForm.ts](../src/shared/contracts/uiForm.ts) |
| 视图 | 同一遍历处理只读树、实时控件和历史答案，按介质生成 DOM 或 HTML | [uiViewPresentation.ts](../src/shared/lib/ui/uiViewPresentation.ts)、[InteractionForm](../src/platform/browser/ui/interactionForm.ts) |

## 第二阶段内部接入

用户脚本、Agent 工具审批和侧栏确认框都用同一组构建器声明组件，通过 `ui.show` 获取 `status`、`action` 和 `values`。业务入口根据交互的归属选择宿主。

- [工具审批](../src/features/agents/host/toolApproval.ts)用 `interactionUi` 绑定本次请求。会话负责等待、取消、历史回放和权限判断。行内审批使用 `ui.Form`，弹窗审批使用 `ui.Dialog`。
- [侧栏](../src/webview/main.ts)用 [dialogUi](../src/platform/browser/ui/dialogUi.ts) 确认丢弃未发送消息或资源草稿。标题等用户内容通过 `ui.Text` 显示为纯文本。结果只交给本地调用者，不进入会话记录。
- [浏览器控件](../src/platform/browser/ui/)负责表单校验反馈、选择、键盘操作、全屏和焦点。会话可以注入带引用的编辑器，本地弹窗默认使用原生输入框。
- [Skill 导入](../src/app/application.ts)通过 `ui.show(ui.Form(...))` 组合多组 `ui.CheckboxGroup`。每组最多 200 项，跨组统一计数和筛选。宿主按标识补充长描述、来源路径和跳过原因，返回值只包含选中的标识。
- [MCP Assistant](../src/webview/mcpAssistantView.ts)在 Webview 内使用 `ui.open(ui.Dialog(...))`。弹窗复用表单字段与操作按钮，生成和工具发现期间保持编辑状态。文档输入独立遵循 MCP 消息的 80,000 字符限制。工具选择复用复选框组控件。配置变更后需要重新发现工具，旧请求的回执不会覆盖新结果。

## 组件目录

下表列出本阶段可直接通过 `ui` 调用的 26 个组件。所有属性均使用 camelCase。子节点通过 `children` 声明，字段使用 `name`，操作使用 `action`。各组件仅接受自身定义的属性。

| 组件 | 可用位置和约束 |
| --- | --- |
| Stack、Inline、Section | 只读根、交互正文及其嵌套布局。Stack 纵向排列，Inline 默认允许折行，Section 必须有 title。gap 取 sm、md、lg |
| Text、Markdown、Code、CodeBlock、Separator | 展示文字、只读 Markdown、行内代码、代码块及分隔线。Separator 无参数 |
| Badge、Alert、Spinner、Empty | 状态、提示、加载和空状态。Spinner 需要 label，Empty 需要可见 text |
| Trace、TraceLine、TraceIcon、TraceTitle、TraceDescription | 交互正文用 Trace 包裹 TraceLine。行内可以继续嵌套 Trace、展示内容和行部件。只读根仍允许旧的独立行和行部件 |
| Input、Textarea | 交互正文中的单行与多行字符串，可设置 placeholder 和 defaultValue |
| Select、MultiSelect | 单选返回 string，多选返回 string[]。searchable 显式开关搜索，省略时超过 10 项开启。支持 placeholder |
| RadioGroup、CheckboxGroup | 单选组返回 string，复选组返回 string[] |
| Button | 放在 footer 中。action 决定返回的业务动作，variant 支持 primary、secondary、outline、ghost，requires 声明该动作额外要求填写的字段 |
| Dialog、Form | 唯一的交互根节点。必填 title 和 children，可传 description、footer。不可嵌套 |

以下是后续组件目录。已有内部部件的覆盖面见[基础组件目录](./ui-foundation-components.zh-CN.md)和[页面索引](./ui-foundation-coverage.zh-CN.md)。表内名称用于规划，在生成的声明中出现前均不可通过脚本构建。

| 范围 | 计划补齐或开放 |
| --- | --- |
| 布局与容器 | Grid、Box、Flex、Spacer、Card、Panel、ScrollArea、Collapse、Accordion |
| 内容与基础 | Heading、Paragraph、Link、IconButton、ButtonGroup、Icon、Image、Avatar |
| 输入与表单 | NumberInput、PasswordInput、SearchInput、Radio、Checkbox、Switch、Slider、Field、FieldGroup、Label、FieldError、FormActions |
| 数据展示 | List、ListItem、Table、Tree、KeyValue、Tag |
| 导航 | Tabs、Menu、Dropdown、Toolbar、Breadcrumb、Pagination |
| 反馈与浮层 | Toast、Progress、Skeleton、Result、Drawer、Popover、Tooltip、ContextMenu |
| Dext 专用展示 | Diff、FileLink、FileTree、TerminalOutput、Thinking |

## 交互规则

1. 字段和按钮各自要求名称唯一。字段需要 label，默认必填。选项可用字符串或带 value、label、description 的对象。单选默认值为一个选项值，多选为不重复的值数组。可选字段留空时从 values 省略，读取时要考虑 undefined。
2. 未提供 footer 时显示取消与提交。显式 footer 可省略取消，至少提供一个提交动作，最多一个 primary。没有主动作时首个提交动作承接 Enter。取消动作保留名称 cancel，使用 ghost 外观，不参与校验。显示顺序为取消、普通动作、主动作。按动作增加的 requires 只能引用已声明字段。
3. 提交返回 kind 为 ui、type 为 show 的结果。先检查 status 为 submitted，再使用 action 和 values。取消返回 cancelled、cancel 和空对象。关闭窗口和取消按钮语义一致，终止运行会中断等待。必填约束始终生效，草稿可跳过的字段应设为可选，再通过最终提交按钮的 requires 限制。
4. 内核拒绝函数、循环引用和非 JSON 对象。宿主再次校验树结构与选项。交互请求限制为 32 层、1000 个组件、200000 字节、32 个字段、每字段 200 个选项、8 个提交动作。只读输出沿用 32 层、1000 节点、256 KiB 的限制。
5. 宿主用 sessionId、turnId、requestId 区分交互。等待期间保留草稿，验证失败继续等待。提交、取消或中断只结算一次，迟到的消息不能重开界面。实时卡片和历史回放在相同位置展示答案，保留只读内容。重放不分发业务动作，不恢复可编辑控件。内部敏感输入沿用原有脱敏路径。

## 主题与交互规范

配色来自 VS Code 主题和 Dext 外观设置，经 [ui.css](../media/ui.css) 中的颜色、间距、圆角和焦点变量落到组件。展示 tone 沿用 normal、muted、info、warning、error，任务 status 沿用 pending、in_progress、completed。深色、浅色、高对比度与减少动画都沿用共享规则。

选中行使用背景和选中标记，悬停与按压使用状态色。键盘焦点有独立轮廓，高对比度保留清晰边界。弹窗打开时优先聚焦首个可编辑控件，没有字段时聚焦弹窗。Esc 先关闭子浮层，再退出全屏或取消弹窗。关闭后恢复先前焦点。校验错误关联具体控件，提交等待期间禁止重复发送。窄栏允许折行，组件复用标签和原生键盘语义。

## 内部持续交互

用户脚本仍通过 `ui.show` 等待单次提交。下面的 `ui.open` 示例只适用于扩展宿主内部绑定了会话的 `interactionUi`。工作流子进程尚未开放持续交互。

```ts
const view = ui.open(ui.Form({
  title: "Review",
  children: [ui.Input({ name: "note", label: "Note" })],
  footer: [
    ui.Button({ action: "preview", label: "Preview" }),
    ui.Button({ action: "save", label: "Save", variant: "primary" })
  ]
}), {
  onAction(event, controls) {
    if (event.action === "save") return "submit";
    controls.setStatus(String(event.values.note));
    controls.update("preview", { label: "Refresh preview" });
  }
});
const result = await view.closed;
```

- `update(action, props)` 按操作标识更新按钮的 `label` 或 `disabled`。空更新、未知属性、未知操作或已关闭的视图会报错。`setStatus(text)` 显示临时纯文本。更新保留字段、选择、光标和滚动位置。
- `onAction` 只收到通过宿主校验的数据。等待回调时暂停提交，用户仍可取消。回调返回 `"submit"` 才提交本次结果。`view.closed` 返回提交或取消结果，主动调用 `view.close()` 则返回 `undefined`。中止运行和回调异常会使等待失败。
- [宿主请求](../src/features/conversations/host/liveUiRequest.ts)按会话、回合、请求和版本匹配提交。Webview 忽略过期快照，重放最后一次有效状态。历史只保留最终公开表单与已提交的答案，预览、临时提示和回调不会写入历史。
- Skill 导入超过 10 项时，在支持持续交互的会话里提供 `Preview selection`。它显示上次预览时的选中项，包括当前筛选隐藏的项。修改选择后可以刷新预览。只有 `Continue import` 会继续导入，最终以这次提交的选择为准。
- MCP Assistant 在浏览器内使用相同的按钮更新和状态提示。它直接处理本地事件，通过 MCP 请求标识匹配生成与保存回执。

后续再把视图句柄、异步事件以及运行结束清理接入脚本内核，补充生成的声明和 API 参考。

## 旧接口迁移

| 现有写法 | 迁移选择 |
| --- | --- |
| ui.render({ nodes }) | 继续支持有序数组。单个展示组件可直接传给 ui.render |
| ui.form({ fields, actions }) | 现有返回值、默认值、on_cancel 与 answers 保持不变。需要混排时改用 ui.show(ui.Form(...)) 或 ui.show(ui.Dialog(...)) |
| ui.input、ui.select、ui.radio、ui.checkbox、ui.confirm、ui.alert | 保留原有快捷方法及其结果。组合时使用大写构建器，逐个字段迁移 id 到 name、default 到 defaultValue |
| 旧历史与 Agent 表单 | 无 layout 时按原字段顺序渲染，保留旧答案、秘密字段和宿主专用行为 |

后续迁移 Conversation、Composer、Resources、History 与各类工具栏时，业务层只提供内容、数据和动作。Monaco 和媒体画布保留平台适配。每次增加公共组件需覆盖类型提示、运行时校验、主题、键盘、窄栏、取消和回放中适用的行为。新增脚本能力从共享组件定义进入声明与参考页。
