# Dext UI 架构与 API

[查看 UI 架构图与源码索引](./ui-architecture.zh-CN.md) · [组件目录](./ui-foundation-components.zh-CN.md) · [界面覆盖索引](./ui-foundation-coverage.zh-CN.md)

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
- [MCP Assistant](../src/webview/mcpAssistantView.ts)在 Webview 内使用 `ui.open(ui.Dialog(...))`。弹窗复用表单字段与操作按钮，生成和工具发现期间保持编辑状态。文档输入独立遵循 MCP 消息的 80,000 字符限制。工具选择与会话分支选择复用本地复选框组，配置预览使用 ui.CodeEditor 编辑 JSON。配置变更后需要重新发现工具，旧请求的回执不会覆盖新结果。

## 组件目录

下表列出本阶段可直接通过 `ui` 调用的 30 个组件。所有属性均使用 camelCase。子节点通过 `children` 声明，字段使用 `name`，操作使用 `action`。各组件仅接受自身定义的属性。

| 组件 | 可用位置和约束 |
| --- | --- |
| Stack、Inline、Section | 只读根、交互正文及其嵌套布局。Stack 纵向排列，Inline 默认允许折行，Section 必须有 title。gap 取 sm、md、lg |
| Text、Markdown、Code、CodeBlock、Separator | 展示文字、只读 Markdown、行内代码、代码块及分隔线。Separator 无参数 |
| Badge、Alert、Spinner、Empty | 状态、提示、加载和空状态。Spinner 需要 label，Empty 需要可见 text |
| Trace、TraceLine、TraceIcon、TraceTitle、TraceDescription | 交互正文用 Trace 包裹 TraceLine。行内可以继续嵌套 Trace、展示内容和行部件。只读根仍允许旧的独立行和行部件 |
| Image、Video | 只读输出或交互正文。用 src 指向本地文件，图片用 alt，视频用 label |
| Canvas | 只读输出或交互正文。用 label 描述图形，按 shapes 顺序绘制 |
| CodeEditor | Form 或 Dialog 中的 Monaco 多行文本字段。支持 language、readOnly、defaultValue |
| Input、Textarea | 交互正文中的单行与多行字符串，可设置 placeholder 和 defaultValue |
| Select、MultiSelect | 单选返回 string，多选返回 string[]。searchable 显式开关搜索，省略时超过 10 项开启。支持 placeholder |
| RadioGroup、CheckboxGroup | 单选组返回 string，复选组返回 string[] |
| Button | 放在 footer 中。action 决定返回的业务动作，variant 支持 primary、secondary、outline、ghost，requires 声明该动作额外要求填写的字段 |
| Dialog、Form | 唯一的交互根节点。必填 title 和 children，可传 description、footer。不可嵌套 |

以下是后续组件目录。已有内部部件的覆盖面见[基础组件目录](./ui-foundation-components.zh-CN.md)和[页面索引](./ui-foundation-coverage.zh-CN.md)。表内名称用于规划，在生成的声明中出现前均不可通过脚本构建。

| 范围 | 计划补齐或开放 |
| --- | --- |
| 布局与容器 | Grid、Box、Flex、Spacer、Card、Panel、ScrollArea、Collapse、Accordion |
| 内容与基础 | Heading、Paragraph、Link、IconButton、ButtonGroup、Icon、Avatar |
| 输入与表单 | NumberInput、PasswordInput、SearchInput、Radio、Checkbox、Switch、Slider、Field、FieldGroup、Label、FieldError、FormActions |
| 数据展示 | List、ListItem、Table、Tree、KeyValue、Tag |
| 导航 | Tabs、Menu、Dropdown、Toolbar、Breadcrumb、Pagination |
| 反馈与浮层 | Toast、Progress、Skeleton、Result、Drawer、Popover、Tooltip、ContextMenu |
| Dext 专用展示 | Diff、FileLink、FileTree、TerminalOutput、Thinking |

## 媒体预览与代码编辑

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
- CodeEditor 返回普通字符串，沿用表单 20,000 字符限制。language 默认为 plaintext，高亮取决于已注册的语言。readOnly 仍提交值，disabled 和 hidden 会省略值。使用 setValues 更新正文，使用 reset 恢复初始值。代码内容按原文处理，组件不会执行代码或把路径变成引用。
- 三个展示组件也可以直接交给 ui.render。编辑器需要表单或弹窗。可运行的[完整示例](./examples/ui-media-dialog.ts)包含四个组件和提交结果处理。

## 交互规则

1. 字段和按钮各自要求名称唯一。字段需要 label，默认必填。选项可用字符串或带 value、label、description 的对象。单选默认值为一个选项值，多选为不重复的值数组。可选字段留空时从 values 省略，读取时要考虑 undefined。
2. 未提供 footer 时显示取消与提交。显式 footer 可省略取消，至少提供一个提交动作，最多一个 primary。没有主动作时首个提交动作承接 Enter。取消动作保留名称 cancel，使用 ghost 外观，不参与校验。显示顺序为取消、普通动作、主动作。按动作增加的 requires 只能引用已声明字段。
3. 提交返回 kind 为 ui、type 为 show 的结果。先检查 status 为 submitted，再使用 action 和 values。取消返回 cancelled、cancel 和空对象。关闭窗口和取消按钮语义一致，终止运行会中断等待。必填约束始终生效，草稿可跳过的字段应设为可选，再通过最终提交按钮的 requires 限制。
4. 内核拒绝函数、循环引用和非 JSON 对象。宿主再次校验树结构与选项。交互请求限制为 32 层、1000 个组件、200000 字节、32 个字段、每字段 200 个选项、8 个提交动作。只读输出沿用 32 层、1000 节点、256 KiB 的限制。
5. 宿主用 sessionId、turnId、requestId 区分交互。等待期间保留草稿，验证失败继续等待。提交、取消或中断只结算一次，迟到的消息不能重开界面。实时卡片和历史回放在相同位置展示答案，保留只读内容。重放不分发业务动作，不恢复可编辑控件。内部敏感输入沿用原有脱敏路径。

## 主题与交互规范

配色来自 VS Code 主题和 Dext 外观设置，经 [ui.css](../media/ui.css) 中的颜色、间距、圆角和焦点变量落到组件。展示 tone 沿用 normal、muted、info、warning、error，任务 status 沿用 pending、in_progress、completed。深色、浅色、高对比度与减少动画都沿用共享规则。

选中行使用背景和选中标记，悬停与按压使用状态色。键盘焦点有独立轮廓，高对比度保留清晰边界。弹窗打开时优先聚焦首个可编辑控件，没有字段时聚焦弹窗。Esc 先关闭子浮层，再退出全屏或取消弹窗。关闭后恢复先前焦点。校验错误关联具体控件，提交等待期间禁止重复发送。窄栏允许折行，组件复用标签和原生键盘语义。

## 第三阶段 · 脚本持续交互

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
- `controls` 和 `view` 都提供 `update(action, props)`、`setStatus(text)`、`setErrors(errors)` 和 `close()`。脚本需用 `await` 等待每次操作的回执。`update` 可以修改已有提交按钮的 `label` 或 `disabled`。空更新、未知属性、未知操作以及关闭后的更新会报错。`setStatus("")` 清空临时纯文本。更新按钮和状态时保留字段、选择、光标和滚动位置。
- `await controls.setErrors({ task: "这个名称已经存在" })` 按字段名一次替换所有错误。每条为 1 至 2000 个字符的非空白纯文本。字段名必须已声明，非法更新整批拒绝。传入 `{}` 清空所有错误，也可以在回调外用 `view.setErrors` 主动设置。
- 错误显示在对应控件下方，首条提示会滚动到可见区域。提交按钮暂时禁用，用户仍可取消。编辑任一字段会清除该字段的错误，其他字段保留。校验等待期间已修改的字段会忽略旧结果。每次操作独立校验，回调设置了错误后即使返回 `"submit"` 也会保留表单。临时错误不会写入历史。
- `view.closed` 在提交或用户取消时返回与 `ui.show` 相同的结果。用户取消时会先等待可选的 `onCancel()`，取消结果不包含草稿。主动调用 `await view.close()` 时，`view.closed` 返回 `undefined`，不会触发 `onCancel`。回调异常会让 `view.closed` 拒绝。停止运行时宿主直接清理界面。
- 回调留在脚本进程中。宿主内部的 `interactionUi.open` 使用相同组件和动作语义，可同步取得句柄和更新控件。[脚本通信](../src/runner/dextLiveViews.ts)按运行、视图和动作匹配回执。
- [共享交互逻辑](../src/shared/lib/ui/liveUiRequest.ts)统一处理按钮锁定、异步回调、字段更新、校验和关闭结果。浏览器本地弹窗同步创建句柄，工作流通过进程消息异步取得句柄。两者都可以等待 view.closed。会话[请求代理](../src/features/conversations/host/uiInteractionBroker.ts)负责匹配会话、回合和请求。Webview 忽略过期快照，重放最后一次有效状态。历史只保留最终公开表单与已提交的答案，预览、临时提示和回调不会写入历史。
- Skill 导入超过 10 项时，在支持持续交互的会话里提供 `Preview selection`。它显示上次预览时的选中项，包括当前筛选隐藏的项。修改选择后可以刷新预览。只有 `Continue import` 会继续导入，最终以这次提交的选择为准。
- MCP Assistant 在浏览器内使用相同的按钮更新和状态提示。它直接处理本地事件，通过 MCP 请求标识匹配生成与保存回执。

### 动态字段与联动

可以直接运行[配置检查环境示例](./examples/ui-linked-fields.ts)，也可以在 API 页 `ui.open` 的 `UiChangeEvent` 下查看。选择“远程”会切换目标列表、显示分支并停用附加检查。点击“恢复默认”可回到初始状态。

| 调用 | 效果 |
| --- | --- |
| `await view.setValues({ branch: "main", checks: ["测试"] })` | 只改指定值。单选和文本传字符串，多选传字符串数组，`null` 清空 |
| `await view.updateField("branch", { hidden: false, required: true })` | 修改单个字段，支持 `value`、`hidden`、`disabled`、`required`。选择控件还能更新 `options` |
| `await view.updateFields({ target: { options: ["测试环境"], value: "测试环境" }, checks: { disabled: true } })` | 原子更新多项，任一非法时整批不生效 |
| `await view.reset()` | 恢复最初的默认值、选项、可见性、必填性、按钮状态，清空提示及错误，保持界面打开 |

- 输入组件初始属性支持 `hidden` 和 `disabled`。隐藏或禁用后，草稿留在表单内，字段不参与校验、动作的 `requires` 或返回值。重新启用时保留仍然有效的选择。替换选项时可同时传入新值，否则自动去掉失效选择。选项仍需 1 至 200 个且值不重复。
- `onChange(event, controls)` 按需订阅编辑，`event.name` 可区分字段并推导 `event.value` 的类型，`event.values` 为当前可用的部分答案。清空后值可为 `undefined`。即使表单尚未填完也可以联动。未提供回调时不发送逐次编辑。程序赋值、刷新选项和重置都不会再次触发回调。
- 等待异步回调时可继续编辑或取消。每个被改过的字段只保留最新一次待处理变化，按顺序发送。旧回调不会用先前的值覆盖等待期间的新输入。回调中可以使用其他 Dext API，建议仅对相关字段执行更新。
- `ui.open` 提交的 `values` 允许缺少动态字段，使用前检查值是否存在。`ui.show` 对静态且可用的必填字段仍推导为确定类型。`onAction` 中更新字段或重置时会保留表单，用户确认新值后再提交。状态提示、错误和未提交的动态值不写入历史。
- 插件内的 MCP Assistant 用同一套 `updateFields` 和 `onChange` 更新配置草稿与保存位置，编辑后原有发现结果失效。第三阶段覆盖共享表单的持续交互和脚本 API。其余旧页面的逐项迁移另行推进。

## 旧接口迁移

| 现有写法 | 迁移选择 |
| --- | --- |
| ui.render({ nodes }) | 继续支持有序数组。单个展示组件可直接传给 ui.render |
| ui.form({ fields, actions }) | 现有返回值、默认值、on_cancel 与 answers 保持不变。需要混排时改用 ui.show(ui.Form(...)) 或 ui.show(ui.Dialog(...)) |
| ui.input、ui.select、ui.radio、ui.checkbox、ui.confirm、ui.alert | 保留原有快捷方法及其结果。组合时使用大写构建器，逐个字段迁移 id 到 name、default 到 defaultValue |
| 旧历史与 Agent 表单 | 无 layout 时按原字段顺序渲染，保留旧答案、秘密字段和宿主专用行为 |

Conversation、Composer、Resources 和 History 通过共享部件构建界面。Monaco、视频解码和画布由浏览器适配器管理。每次增加公共组件需覆盖类型提示、运行时校验、主题、键盘、窄栏、取消和回放中适用的行为。新增脚本能力从共享组件定义进入声明与参考页。
