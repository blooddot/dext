# Dext 设计规范

[组件目录](./ui-framework.zh-CN.md) · [渲染架构](./ui-architecture.zh-CN.md) · [可运行的进度面板](./examples/ui-workflow-progress.ts) · [可运行的审核确认页](./examples/ui-review-confirmation.ts)

工作流作者可从 **Resources → UI Kit → UI Guide** 打开[界面设计指南](../.dext/handbook/ui-guide.md)。维护面向用户的指南时，编辑[中文章节](../src/app/handbook/zh/)和[英文章节](../src/app/handbook/en/)中的 `ui-*.md`。组件、视觉和动效在同一页按章节阅读，[可运行示例](../.dext/handbook/ui-examples.md)单列。组件目录和组合示例沿用 UI Kit 数据，由[手册生成器](../src/app/handbook.ts)填入。

## 设计依据与取舍

| 层次 | 参考 | Dext 的落点 |
| --- | --- | --- |
| 设计变量 | [VS Code Webview](https://code.visualstudio.com/api/ux-guidelines/webviews) 的主题与无障碍要求、[Fluent 2 布局](https://fluent2.microsoft.design/layout) 的 4px 间距基准 | 使用宿主语义色，保留可见焦点和文字状态。字号、间距档位和紧凑控件尺寸由 Dext 定义 |
| 共享组件 | [Primer ActionList](https://primer.style/product/components/action-list/) 的行内说明、[Carbon Accordion](https://carbondesignsystem.com/components/accordion/usage/) 的摘要与展开内容 | 位置跟随标题，窄栏整组换行。展开前能辨认问题，展开后先看到影响 |
| 界面模式 | [GitHub 代码扫描](https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/assessing-code-scanning-alerts-for-your-repository)、[Actions 日志](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs)、[VS Code 测试](https://code.visualstudio.com/docs/debugtest/testing) | 先扫结果、位置和异常，再选读解释或复现材料。只有同构数据才用[可比较的数据表](https://carbondesignsystem.com/components/data-table/usage/) |
| 标准组合 | [组合目录](../src/features/resources/presentation/uiGallery.ts) 和[双语修复报告](../src/features/resources/presentation/reportExamples.ts) | 使用公开 API 生成预览和指南。列宽、分页阈值、证据分组是本地选择，需结合实际截图验证 |

优先保证宿主主题和键盘行为。外部产品提供布局参考，组件实现保持 Dext 自身契约。审查新规则时写明要帮助用户完成的操作，在窄栏和宽屏用同一份数据对照。

## 阅读顺序与职责

让用户先看到当前任务或必须回答的问题，再看到证据、配置和下一步操作。每个面板保留一个主要决策。任务状态写在摘要旁，阶段列表用图标和序号表达进展。长证据按需展开。正文保持正常字重。

侧栏、历史、编辑器标签和组件库从 [ui.css](../media/ui.css) 读取同一套变量。页面样式负责各自的布局。引入新组件时先检查已有的展示树、字段和容器，按 [组件注册流程](./ui-architecture.zh-CN.md) 接入。业务方提供标题、内容、状态与操作语义。渲染器不解析文案、脚本名或 ID 来决定外观。

## 设计变量

在 **Resources → UI Kit → Design Tokens** 查看当前主题的色样、文字、间距、圆角、控件高度和图标尺寸。切换主题时色样跟随宿主。再次点击 Design Tokens 或返回原组件可以继续编辑示例。此页直接读取共享 CSS 变量，不向脚本暴露样式属性。

### 色彩与层次

以下名称共用 `--dext-ui-` 前缀。优先使用 VS Code 和 Dext 外观设置提供的颜色。浅色主题加深小字号的状态文字。高对比度主题保留系统前景、焦点和边界，用图形和文字共同传递状态。

| 名称 | 使用位置 |
| --- | --- |
| background、surface、surface-raised、surface-hover | 页面、独立内容、浮层、悬停行 |
| input、code、focus | 表单底色、代码块底色、键盘焦点与展开控件边界 |
| border-subtle、border-default | 轻分隔与控件边界 |
| text-primary、text-secondary、text-muted、disabled | 主要内容、次要文字、提示和不可用状态。fg 与 muted 是兼容别名 |
| accent、info、selection | 当前选项、执行中、选中背景。主按钮沿用主题按钮的成对前景和背景 |
| success、pending、warning、danger | 通过、待执行、需关注、失败或危险操作 |

| status | 表达方式 |
| --- | --- |
| in_progress | 蓝色实心序号，强调当前阶段标题 |
| completed | 绿色勾选 |
| pending、skipped | 灰色序号或短横线。省略 status 表示状态未知 |
| paused、waiting、blocked | 暂停、等待人工确认、阻塞分别用暂停、时钟、警告图标与警示色 |
| failed | 错误色和叉号 |

用 Badge 标识短结论，用 Alert 解释影响与恢复方式。Alert 图标、边框与底色传达语义，正文使用主题前景色。辅助说明用 muted。避免给每一行重复添加状态标签。

### 字体与间距

界面继承 VS Code 字体，代码和编辑器使用编辑器字体。保留中文系统字体回退。以下字号共用 `--dext-font-` 前缀，正文行高为 `--dext-leading`，默认 1.7。

| 层级 | 字号 | 字重 |
| --- | --- | --- |
| metric | 24px，关键统计用等宽数字 | 600 |
| task | 19px，紧凑表单内 16px | 600 |
| title | 16px | 600 |
| section | 14px | 500–600 |
| body | 14px | 400 |
| control | 13px | 400–500 |
| caption、status | 12px | 400、500 |

| `--dext-space-` 后缀 | xs | sm | md | lg | xl | 2xl |
| --- | --- | --- | --- | --- | --- | --- |
| 尺寸 | 4px | 8px | 12px | 16px | 24px | 32px |
| 常用位置 | 图标与字 | 相邻控件 | 字段组 | 卡片内边距 | 独立区域 | 页面分区 |

公开布局 API 的 `gap` 保留原有刻度，sm、md、lg 分别对应 4、8、12px。控件默认高 32px。小控件、普通控件、卡片和弹窗分别使用 `--dext-ui-radius-small`、`--dext-ui-radius`、`--dext-ui-radius-card`、`--dext-ui-radius-dialog`，取值为 4、6、8、12px。分割线只放在需要区分的区域之间。

Hover、Focus、箭头旋转使用 fast、duration、chevron 三个时间变量，分别为 80、120、140ms。遵守系统减少动画偏好和 VS Code 的 `vscode-reduce-motion` 类。键盘焦点始终可见。

| 变量（前缀 `--dext-ui-`） | 尺寸 | 适用位置 |
| --- | --- | --- |
| control | 32px | 单行输入、选择器、操作按钮、开关所在行、表格行与菜单选项 |
| compact | 26px | 分页、折叠标题、组件库预览工具 |
| icon-control / icon | 24px / 16px | 窗口控制、关闭、差异工具栏的点击区与图标 |
| field-padding | 5px 10px | 单行文本框与选择器，箭头额外预留空间 |
| panel-padding | 16px | 表单卡片、弹窗和浮层内边距 |
| disabled-opacity | 55% | 常规主题不可用控件，容器与子项只应用一次 |

## 动效编排

- 扩展外壳也可在需要播放动效的元素上使用 UI Kit 播放器。会话运行圆环用 `data-ui-motion="spin"` 复用旋转预设，资源分组箭头用 `data-ui-motion="transition"` 和 CSS 的 `--dext-tween` 声明要过渡的属性。展开方向和运行状态由组件本身决定，减少动态效果时仍能看清状态。
- UI Kit 组件动效统一由 Webview 按需加载的本地 Anime.js 播放，支持[时间轴](https://animejs.com/documentation/timeline/)、[交错](https://animejs.com/documentation/utilities/stagger/)、[拖拽](https://animejs.com/documentation/draggable/) 和[布局转场](https://animejs.com/documentation/layout/)。Code 只传组件属性。
- 顺序与节奏参考 [Fluent 2 Motion](https://fluent2.microsoft.design/motion)。减少动态效果、拖拽替代操作和页签键盘行为分别参考 [WCAG 2.3.3](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)、[WCAG 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) 和 [WAI-ARIA Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)。
- 提示的堆叠和暂停参考 [Fluent 2 Toast](https://fluent2.microsoft.design/components/web/react/core/toast/usage) 与 [Radix Toast](https://www.radix-ui.com/primitives/docs/components/toast)。列表和数字参考 [AutoAnimate](https://auto-animate.formkit.com/) 与 [NumberFlow](https://number-flow.barvian.me/vanilla)。这些是设计参考。时长、队列容量、行数和拖动阈值由 Dext 设定。

- 同级内容优先交错，相关指标同时出现，有因果顺序的步骤才依次入场。限制首尾启动间隔，交互与数据提交不等待动画结束。
- 仅在当前活动视图播放。减少动态效果、强制配色和历史回放保留最终状态。按键、关闭和错误文字在无动画时仍可用。
- 在 [UI Guide 的动效表](../.dext/handbook/ui-guide.md#动效规范)查组件属性和 UI Kit 示例。组件通过 [motion.ts](../src/platform/browser/ui/motion.ts) 请求播放。状态变化和循环提示使用同一播放引擎。静止外观、时长和缓动在 [ui.css](../media/ui.css) 中定义。

## 控件状态

| 状态 | 视觉和交互约定 |
| --- | --- |
| 默认 | 表单采用 13px 常规字重、6px 圆角、1px 中性边框。长文本和多选项可增高 |
| 悬停、按下 | 编辑控件悬停加深边界，导航和菜单显示轻底色，按下加深。保持控件位置和尺寸 |
| 键盘焦点 | 编辑控件用主题焦点色与轻光圈。列表、页签和紧凑控件使用内描边，防止滚动容器裁切 |
| 已选中 | 统一使用 selection 和 selection-hover。保留勾选、页签下划线、树节点侧边标记，焦点可独立移动 |
| 禁用 | 保留当前值和名称。高对比度下保持不透明，禁用字段使用额外虚线轮廓。不可用的引用输入框不显示编辑光标 |
| 只读 | Editor 保留文字对比度，虚线边框，仍可聚焦和复制。脚本使用 `readOnly` 保留提交值 |
| 校验错误 | 在字段附近说明修正方式。输入、选择器和选项组显示错误边界，用户修正后清除提示 |
| 加载 | 首屏 Loading 自带布局回退。局部等待用 Spinner 或 loading 按钮，进度已知时用 Progress |

## 内容、导航与反馈

- Badge 与步骤标记共用语义色和 10% 底色。Alert、Toast 使用语义色的 7% 底色和 20% 边框，Toast 额外保留侧边标记。错误、成功和警告要在文字中说明含义。
- Tooltip 用小字号与轻边框。Popover、Drawer、Dialog 复用浮层背景和阴影。抽屉贴边，普通浮层用 8px 圆角，弹窗用 12px。关闭、帮助、全屏和差异工具栏共用图标操作尺寸。
- Table、List 的搜索和筛选沿用表单控件。表头与行保持对齐，选中行和悬停行使用不同背景。Table、FileTree、Tree、Menu、Tabs、Disclosure 与分页都保留键盘焦点。KeyValue 和长路径允许换行。
- CodeBlock 和 TerminalOutput 使用同一等宽字体、边框、底色和滚动策略。Editor 与 Diff 保留 Monaco 的代码着色与输入逻辑。正文引用字段使用表单字号和底色，单行内容保持垂直居中。

## 组件与响应式布局

- 用 Card 表示独立内容，Section 通过标题和间距分组，Box 负责布局。普通表单用 Stack，有相关的短字段用 Grid 的 minColumnWidth 自动分栏。Inline 适合结论和计数，Flex 可用 wrap 配合 FlexItem 设置伸缩边界。
- Label 与输入框在普通表单中纵向排列。Toolbar 设置 compact 后标签和控件同行，末项可通过 trailing 靠右。表单正文宽度不超过 540px 时，紧凑工具栏改为逐行排布。隐藏字段使用 updateFields，更新值使用 setValues。
- 必填单选不提供清空入口。可选单选和多选保留具名清空按钮。选项较长时弹层能宽于触发器，受可视区域限制。Switch 表示独立布尔设置，互斥和多选使用 RadioGroup、CheckboxGroup。选项描述使用次级文字，校验错误靠近字段。
- 两个以上独立视角可用 Tabs，活动项用底线指示。Disclosure 用 meta 表达位置、数量或状态，Tree 表达层级。长报告随页面滚动，只有需要固定操作区的长日志才单独使用 ScrollArea。表格、代码和 Diff 在各自区域滚动，普通 URL 与连续文本允许换行。
- 短说明用 Tooltip，局部操作用 Popover，附加设置用 Drawer，需要集中决策时用 Dialog。保留宿主的焦点、Escape 和关闭逻辑。历史记录展示最终快照，不提供可执行的提交按钮。

### 操作按钮

表单、问答、确认框、弹窗、工具栏和底部操作栏共用 `ui.Button` 的样式。每个区域最多一个主要操作。按取消、其他动作、主要动作排列。页脚取消靠起始侧，其他操作靠末端，间距 8px。窄屏按按钮换行，超长名称可在按钮内换行。

单行高 32px，圆角 6px，边框 1px，内边距上下 4px、左右 12px。文字 13px、字重 500、行高 1.5。16px Codicon 与文字间隔 4px，整体居中。透明边框也占位。悬停、按下和聚焦均保持尺寸与文字基线。

| variant | 默认 | 悬停 | 按下 |
| --- | --- | --- | --- |
| primary | 主题主按钮背景与前景，内置主题蓝底白字 | 主题主按钮悬停色 | 悬停色混入 10% 黑色 |
| secondary | 主题次级按钮配色，轻边框 | 主题次级按钮悬停色 | 悬停色混入 10% 前景色 |
| outline | 透明底、常规文字、可见的中性边框 | 轻微背景 | 15% 前景色背景 |
| danger | 危险色文字，10% 底色、25% 边框 | 18% 底色、40% 边框 | 25% 底色、40% 边框 |
| ghost | 透明底与透明边框，次要文字 | 轻微背景，常规文字 | 15% 前景色背景 |

- 危险色来自 `--dext-ui-danger`。使用 `color-mix(in srgb, …, transparent)` 派生背景和边框。`--dext-ui-danger-foreground` 在深色下提亮、浅色下加深，按下时仍保留文字对比度。
- 背景、文字和边框按 `--dext-ui-duration` 过渡 120ms，减少动画时为 0ms。键盘聚焦使用 `--vscode-focusBorder` 的 1px 外框，偏移 2px。禁用和加载中保留名称与尺寸，透明度为 55%，忽略悬停和按下效果。高对比度下优先使用主题前景和边框，禁用改用虚线框，系统强制配色使用系统高亮色。
- 用 `variant` 表达视觉层级。保留 `action`、`intent` 及校验规则。普通取消用 `action: "cancel"` 配合 ghost，中止流程可配合 danger。丢弃等需要确认的提交使用独立 action 和 danger，正文说明后果。禁止按按钮名称覆盖样式或推断行为。

## 组合示例

### 报告与诊断

在 **Compositions → Repair report** 依次核对下列阅读任务。用 **Diagnostic review** 检查异常排序和未验证状态，用 **Run summary** 观察数字比较。

- **扫结果**　顶层 Section 写结果，Inline 内相邻 KeyValue 形成紧凑计数。默认值与标签相邻，单独看数量级时才用 `variant: "metric"`。避免三列被容器平均拉开。
- **找问题**　无序列表直接放 Disclosure。标题与位置相邻，行头可用宽度不超过 22rem 时元信息单独一行。已展开行有背景和方向提示，正文沿左侧线阅读。
- **判断效果**　首层把问题、修复和各阶段结果放在一起。验证三个简短结果用键值组即可。不应为了利用宽度把短说明与长表格分居两侧。
- **查证据**　解释与回归用例是两个并列入口。核实过程与依据各自可独立阅读，示例以两栏各 336px、间距 24px 为起点。空间不足就按文档顺序排列。长段落使用 76ch 上限，实际中文字符数随字体变化。测试名可完整选择和换行。
- 明确启用的搜索和筛选始终可用。List、Table 只有多页时才显示翻页控件，过滤为单页时保留匹配数。少量数据直接列出，搜索、筛选与每页数量按[视觉规范](../.dext/handbook/ui-guide.md#按需展示和反例)选择。
- 用相同数据对照 UI Kit 预览、Output 和 History。至少在 320px、中等宽度和约 1000px 查看三种主题的截图，确认展开后长名称、键盘焦点、操作和证据都能读到。

### 实时进度与设置

[完整 Code 示例](./examples/ui-workflow-progress.ts) 模拟六个阶段，包含逐步确认、自动执行、一次性暂停、动态隐藏、用户关闭与最终清理。接入时以真实阶段完成回执替换延时。下面是无设置项的最小组合。

```ts
import { ui } from "dext";

const panel = await ui.open(ui.Form({
  title: "构建进度", collapsible: true, help: "收起后仍会更新",
  metaId: "count", summaryId: "summary",
  children: [
    ui.Text({ id: "count", text: "1 / 2" }),
    ui.Inline({ id: "summary", gap: "lg", children: [
      ui.Text({ id: "task", text: "检查配置" }),
      ui.Badge({ text: "进行中", status: "in_progress" })
    ] }),
    ui.Steps({ id: "stages", items: [
      { title: "检查", status: "in_progress" }, { title: "构建", status: "pending" }
    ] })
  ],
  footer: []
}), { onEvent() {} });

await panel.updateComponent("count", { text: "2 / 2" });
await panel.updateComponent("task", { text: "配置已通过，正在构建" });
await panel.updateComponent("stages", {
  items: [{ title: "检查", status: "completed" }, { title: "构建", status: "in_progress" }]
});
await panel.closed;
```

- 无操作栏的持续面板使用 `ui.open`、`onEvent` 和显式空 footer。上面的最小示例一直等到用户关闭。实际脚本完成后可主动调用 `panel.close()`。纯展示结果可以直接用 `ui.render(ui.Steps(...))`。
- 设置 `collapsible` 后点击标题折叠。`metaId` 指向表单直接子项 Text，显示在标题旁。`summaryId` 指向直接子项 Inline，内含一个或多个 Text 或 Badge。两个引用可以独立使用，不要求存在 Steps。用子组件的 id 分别更新计数、任务与状态。在同一 Webview 切换会话可恢复折叠状态，重载窗口后不保存折叠偏好。未提交的草稿不作为历史答案保存。
- 每项需要 title，items 长度为 1 到 128。更新、回退和重试时用 `updateComponent` 替换整个 items 数组。第一项进行中、等待、暂停、失败或阻塞的阶段决定当前位置。
- 兼容已有 `Steps.task` 和 `statusLabel`。未指定上述两个引用的可折叠表单，仍可从首个直接子项 Steps 获取计数和折叠摘要。
- orientation 默认 auto，结合组件实测宽度、步骤数量和实际标签字宽切换方向。指定 vertical 固定纵向，horizontal 强制横向并允许局部滚动。已知数值进度用 Progress，不确定总量时省略 value，连续日志用 Trace。

### 问答与审核

[完整 Code 示例](./examples/ui-review-confirmation.ts) 使用 Dialog 和 Tabs 组织验收结论、文件列表与统一补丁。反馈输入框放在 Tabs 外，切换文件时仍然可见。只有退回动作需要填写反馈。示例返回用户选择，接入方负责执行后续操作。普通问答可直接使用以下组合。

```ts
import { ui } from "dext";

const result = await ui.show(ui.Form({
  title: "选择验证范围",
  children: [
    ui.RadioGroup({ name: "scope", label: "验证对象", options: ["当前变更", "全部模块"] }),
    ui.Textarea({ name: "note", label: "补充说明", required: false })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "跳过", variant: "ghost" }),
    ui.Button({ action: "verify", label: "开始验证", variant: "primary" })
  ]
}));
if (result.status === "submitted") console.log(result.values);
```

## 检查新组件

在 Resources 的 UI Kit 中打开 **Inputs**，对照可用和禁用状态，用鼠标悬停、按住，再用 Tab 检查焦点。在 **Compositions → Field states** 中输入短项目名触发校验，再输入合法内容检查错误恢复。对照 Badge、Alert、Toast 的颜色，切换 Steps 和 Compositions 中的 Workflow progress、Review changes、Confirm action，用 **320 px** 按钮对照完整宽度。检查空、加载、禁用、失败和完成状态。

先运行 `npm run build`，再运行 `node scripts/checkDesignUi.mjs` 和 `node scripts/checkEditorTabsUi.mjs`。前者在浏览器中载入构建后的 Webview，模拟宿主事件，在 320、360、480、720、1080、1440px 下检查布局。表单、步骤、按钮和审核页覆盖深色、浅色及两种高对比度配色。查看 `.tmp-tb/design/` 下的 `fields-*.png`、`buttons-*.png` 和 `review-*.png`。后者验证设计变量、组件库及编辑器，截图保存到 `.tmp-tb/editor-tabs-ui/`。完整浏览器回归使用 `npm run check:ui` 和 `npm run check:ui:conversations`。
