# Dext 界面设计指南

适用于 Dext {{version}}。在 **Dext: View Resources → UI Kit** 搜索组件或组合示例，点击 **320 px** 检查侧栏布局。每段 TypeScript 都可以单独复制到 **Code** 运行。自定义 API 的组织方式见 [使用手册](./HANDBOOK.md)。

本指南由扩展同步。请将团队约定写在项目规则中，手动修改会在下次同步时被覆盖。

[组件选型](#组件选型) · [布局与表单](#布局与表单) · [状态与操作](#状态与操作) · [自检](#自检) · [动效](#动效) · [界面组合](#界面组合) · [实时更新](#实时更新) · [组件目录](#组件目录)

## 组件选型

**必须**先写出用户需要知道的结论、异常和下一步。只读结果用 `ui.render`，把影响决策的信息留在首屏。**推荐**按下表选骨架。**按需**规则可根据实际行高、查找频率和可用宽度调整。

| 任务 | 推荐组合 | 在 Compositions 搜索 |
| --- | --- | --- |
| 单一结果、空集合 | `Text` + `Code` 或解释范围的 `Empty` | Simple result / Empty result |
| 执行摘要、修复报告 | `Section` 写结论 → `Inline` 聚合计数 → 按需展开明细 → 产物位置 | Run summary / Repair report |
| 诊断、部分成功 | `Section` + 必要的 `Alert` → `List` + `Disclosure`，异常在前 | Diagnostic review |
| 对比测试、审核文件 | 同构数据用 `Table`，独立视角用 `Tabs` 切换 `FileTree` 和 `Diff` | Verification results / Review changes |
| 持续进度 | `ui.open` 更新阶段 `Steps` 或连续值 `Progress`，过程记录用 `Trace` | Workflow progress |
| 配置、恢复、确认 | 简单字段用 `ui.form`，组合提交用 `ui.show` + `Form` 或 `Dialog` | Field states / Recover a run / Confirm action |

单个问题用 `ui.input`、`ui.select`、`ui.radio`、`ui.checkbox` 或 `ui.confirm`。

### 设计依据

- **宿主要求**　按 [VS Code Webview](https://code.visualstudio.com/api/ux-guidelines/webviews) 适配主题、对比度、键盘和可访问名称。沿用 Dext 组件的主题变量。
- **设计参考**　按 [Fluent 2](https://fluent2.microsoft.design/layout) 的 4px 基准区分组内、组间留白。参考 [Primer 列表](https://primer.style/product/components/action-list/) 将说明靠近标题，按 [Carbon 折叠区](https://carbondesignsystem.com/components/accordion/usage/) 让标题预告内容。
- **产品参考**　参考 [GitHub 代码扫描](https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/assessing-code-scanning-alerts-for-your-repository) 把问题与位置放在一起，参考 [Actions](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) 和 [VS Code 测试](https://code.visualstudio.com/docs/debugtest/testing) 把结果放在日志之前。
- **Dext 约定**　下列字号和组件尺寸来自 UI Kit。行数、列宽和折叠层级是本地建议，按实际内容和截图调整。无需联网即可使用本指南。

## 布局与表单

**推荐层级**　在 **UI Kit → Design Tokens** 核对主题。字号对应 `--dext-font-*`，采用 VS Code 界面字体，字重 600 表示标题，400 表示正文。用组件表达层级。

| 内容 | 字号与表现 |
| --- | --- |
| 页标题、核心结论 | 单个顶层 `Section` 标题用 task 19px。直接写结果。独立 `Card`、表单标题用 title 16px，避免重复页名 |
| 分区、正文 | 分区 section 14px 加粗，正文 body 14px 常规、行高 1.7。标题与正文左对齐 |
| 辅助信息 | 描述 control 13px，`Disclosure.meta` 用 caption 12px。编号、时间用 muted，完整路径和行号用等宽 `Code` |
| 统计与状态 | 短计数用 `Inline` + `KeyValue`，让值紧邻标签。需要比较数量级时才用 `variant: "metric"`，标签下方是 24px、600 的等宽数字。短状态用 status 12px |

**推荐间距**　宿主控制页面留白，独立卡片内边距 16px。组件的 `gap` 和 `Box.padding` 中 sm/md/lg 对应 4/8/12px（space-xs/sm/md）。标签和数值用 4，标题和正文、同组项用 8，不同块用 12。分区需要更大留白时用 `Flex({ direction: "column", gap: 16, children })`。先用间距分组，边界不清时才用 `Separator`。一份报告最多一层卡片，内部用 `Section` 或无框 `Box`。

- 短标签和操作用可换行的 `Inline`。伸缩行用 `Flex` + `FlexItem`，设 `wrap: true`，控件居中，多行正文顶对齐。`Stack` 用于有阅读顺序的内容。
- 同类等宽项用 `Grid`。独立、篇幅相近的两组内容才并排，先保证每栏可读。空间不足就按阅读顺序换行。避免将一句说明与一张表硬分两栏。长路径允许折行，代码块独立横滚。常规控件 32px，紧凑导航 26px，图标按钮 24px。
- 设置栏用 `Toolbar` 的 `compact: true`，末项靠右用 `trailing: true`。字段有可见标签、唯一 `name`，选填设 `required: false`，多行用 `Textarea`，用 `view.setErrors` 在字段旁提示纠正方法。

### 按需展示和反例

| 避免 | 改为 |
| --- | --- |
| 四行数据也有搜索和分页 | 默认 1–10 行直接列出。超过 10 行且需要定位时加搜索，按类别复核时加筛选。长列表每页 10–20 行，只有多页显示翻页。远程数据看总数 |
| 只有一个页签，两句说明也折叠 | 单区直接展示。2–4 个独立视角才用页签。短内容直接读，长记录先给 1–2 句摘要，关键失败默认展开 |
| 圆点、箭头、图标、状态词重复 | 无序列表直接放 `Disclosure`。标题写问题，`meta` 写位置或状态，缺少的维度放在展开首行。确需顺序时保留编号 |
| 原因、建议、长测试名拼成一段 | 展开先说修复效果。少数阶段用成组键值，多行同构记录才用表格。过程和测试名可分别展开。段落限制行宽，长名称用 `Code` 完整折行 |
| 卡片套卡片、滚动套滚动 | 明细沿左侧缩进线阅读，保留原背景，行间一条细线。完整证据最多再折叠一层。默认随页面滚动，只有需要保持操作可见的独立长日志才用 `ScrollArea` |
| 所有零值都省略，未验证算通过 | 保留影响结论的零值。缓存等辅助零值移到明细。无记录标明未验证，空结果说明范围与下一步，省略重复统计和空分区 |

## 状态与操作

| 语义 | `status` | 默认提示 |
| --- | --- | --- |
| 正在执行 | `in_progress` | 蓝色，突出当前阶段 |
| 成功 | `completed` | 绿色，说明完成结果 |
| 未开始、跳过 | `pending`、`skipped` | 中性灰，跳过时说明原因 |
| 暂停、等待确认、阻塞 | `paused`、`waiting`、`blocked` | 需要关注时说明下一步 |
| 失败 | `failed` | 红色，给出恢复方式 |

**必须**用可读文字表达状态。一个状态只强调一次。成功记录、跳过原因和路径用普通文字，当前任务或例外用一个 `Badge`。影响后续操作的错误用一个 `Alert` 说明影响与恢复办法，沿用内置图标，正文保持前景色。不要给整行染色或在标题重复图标。深浅主题使用语义色，高对比度依靠文字、边框和焦点。阶段状态未知可省略 `status`。进度总量未知可省略 `Progress.value`，避免虚构百分比。

在 **UI Kit → Inputs → Button** 查看五种样式及禁用状态。每个操作栏最多一个 `primary`。次要动作用有底色的 `secondary`，并列选项用中性边框的 `outline`，弱操作用 `ghost`。中止或丢弃用淡红底、红色边框的 `danger`，正文说明后果。按钮尺寸、焦点和主题颜色由组件统一处理，窄屏允许换行。

外观由 `variant` 指定，保留原有 `action` 和 `intent`。普通取消使用 `action: "cancel"` 与 `ghost`，中止流程可用同一取消动作与 `danger`。确认丢弃用独立提交动作。执行操作前检查 `status` 及 `action`，简单确认检查 `confirmed`。关闭、取消和未提交均不能当作同意。

## 自检

**必须**用脱敏样例渲染并查看截图，修正后复看。不要为预览触发业务写入。交付时写明实测范围和未验证项。

- [ ] 不展开就能说出结果、阻塞项和下一步。状态只有一个重点。
- [ ] 扫一眼就能配对标签与数值、问题与路径。展开后不读长文也能判断修复效果。分栏能帮助对照，窄屏顺序自然。
- [ ] 在 320px、中等侧栏和约 1000px 宽屏检查折叠与展开，长路径、标题和操作完整可达，不缩字、不截断，页面不横滚。
- [ ] 核对空、单条、跨页、失败、跳过、未验证和部分成功。单页无翻页，筛选可清除。
- [ ] 深色、浅色、高对比度下检查对齐、可读性和键盘焦点。错误靠近字段。
- [ ] 按场景验证取消、关闭、危险操作、折叠更新和重试。对照 Preview、Output、History 的最终内容。
- [ ] 开启“减少动态效果”后，状态和结果仍清晰。连续更新、关闭或切换会话后，检查焦点、提示和最终数值。

## 动效

在 **UI Kit** 搜索下表中的示例名或组件名。**Replay** 重播当前示例，支持局部更新的示例还可点 **Update component**。时长和缓动见 **Design Tokens → Motion**。

| 使用场景 | 组件与触发条件 | UI Kit 示例 |
| --- | --- | --- |
| 弹框 | `Dialog` 默认从中心展开淡入，关闭时立即归还焦点，弹框和遮罩一起淡出。 | **Dialog entry** |
| 锚点浮层、抽屉 | `Popover` 默认在触发点附近淡入淡出，`Drawer` 从右侧滑入、滑出。 | **Popover reveal**、**Drawer slide** |
| 短消息 | `Toast` 默认在内容区上移淡入，手动关闭时淡出。临时反馈可选 `placement: "floating"`。 | **Toast message**、**Toast queue** |
| 数值更新 | `KeyValue` 设 `motion: "roll"`，前后两次 `value` 都是数字时，增加向上滚动，减少向下滚动。 | **Number roll** |
| 行增删、排序 | `List` 或 `Table` 设 `motion: "auto"`，使用对象数组 `dataSource` 和稳定唯一的 `rowKey`。更新前后任一页超过 80 行时直接显示新结果。 | **List changes**、**Table sort** |
| 展开详情 | `Disclosure` 设 `motion: "auto"` 后平滑展开和收起，默认立即切换。 | **Expand details** |
| 树与文件树 | `Tree` 和 `FileTree` 展开或收起分支时过渡高度。 | **Tree**、**FileTree** |
| 下拉与提示 | `Select`、`MultiSelect`、选项式 `Menu` 和 `Tooltip` 打开时淡入。选择、关闭和键盘聚焦立即生效。 | **Select**、**MultiSelect**、**Tooltip** |
| 表单校验 | 字段或表单错误首次出现时短暂淡入。文字、错误标识和焦点立即可用。 | **Input** |
| 分页 | `Pagination` 切到新页时淡入内容。按需加载时，在新页数据到达后播放。 | **Pagination** |
| 等待处理 | 行内用 `Spinner`，整块内容等待用 `Loading`，总量未知用省略 `value` 的 `Progress`。同一区域只用一种循环提示。 | **Spin**、**Sweep** |
| 进度和阶段 | `Progress` 在总量不变且数值增加时平滑前进，回退时直接定位。`Steps` 的当前进行中步骤显示呼吸光环，推进时连线横向向右、纵向向下填充。更新完整的 `items`，保持标题和顺序稳定。 | **Fade up & highlight**、**Step transition** |
| 强调当前任务 | `Text` 可设 `motion: "shimmer"`。`Badge` 设 `motion: "pulse"` 后仅在 `status: "in_progress"` 时循环。 | **Shimmer**、**Pulse** |
| 卡片 | `Card.motion` 可分别设置 `enter: "fadeUp"` 和 `update: "highlight"`。更新带 `id` 的子项时，最近的启用高亮的卡片短暂亮起。 | **Fade up & highlight** |

**提示的生命周期**　悬浮 Toast 在当前 Webview 右上角排队，同时最多显示三条。弹框有独立队列。排队期间不计时，显示后默认保留 5 秒。鼠标停留、键盘聚焦、窗口失焦或页面隐藏时暂停计时。`durationMs` 接受 0 到 60000 的整数，0 表示手动关闭。面板关闭时清理提示，历史保留行内文字。需要用户处理的错误用常驻 `Alert`。

**关闭动效**　`Dialog`、`Popover`、`Drawer`、`Toast`、`Spinner`、`Loading`、`Progress`、`Steps`、`Button`、`Tabs` 和 `Skeleton` 默认使用 `motion: "auto"`。给 `Form` 或 `Dialog` 设置 `motion: "none"` 会同时关闭内部预设动效，Toast 计时仍生效。`Card` 通过省略对应预设关闭动效。

**更新和回放**　给组件指定稳定的 `id`，数据变化时用 `updateComponent` 提交新值。初次渲染没有旧数值或旧行可供过渡。状态始终用文字表达，暂停、失败或完成时停止循环提示。历史回放、折叠的表单和减少动态效果模式保持静态。脚本只传组件支持的预设和业务数据，不能传入任意 CSS、关键帧或时间轴。

```ts
import { ui } from "dext";

const view = await ui.render(ui.Card({
  title: "审查", motion: { enter: "fadeUp", update: "highlight" },
  children: [ui.Progress({ id: "review", label: "已审查批次", value: 3, max: 10 })]
}));
const result = await ui.confirm({ message: "展示下一次进度更新？", onCancel: "return" });
if (result.confirmed) await view.updateComponent("review", { value: 8 });
```

### 编排与交互

| 场景 | 写法和操作 | UI Kit 示例 |
| --- | --- | --- |
| 分组入场 | `Stack`、`Grid` 的 `motion.enter` 选 `fade`、`fadeUp` 或 `scaleIn`。`order` 选 `stagger`（默认交错）、`sequence`（依次）或 `parallel`（同时）。`from` 选 `first`、`last` 或 `center`。 | **Stagger in**、**Timeline**、**Parallel entry** |
| 按钮 | `Button` 默认保留悬停、焦点和按压反馈，`motion: "ripple"` 从点击处扩散，键盘激活时从中心扩散。 | **Ripple button** |
| 操作结果 | 用 `Alert` 搭配 `tone: "success", motion: "check"` 或 `tone: "error", motion: "shake"`。只强调一次，文字说明结果和修复方法。 | **Success check**、**Error shake** |
| 加载占位 | `Skeleton` 默认扫光。完成加载后用真实内容替换占位。 | **Skeleton sweep** |
| 页签 | `Tabs` 切换时默认淡入新面板。设 `motion: "shared"`，并在两个面板为对应的 `Card` 设置相同的 `motion.shared`。每个面板内同一标识只用一次。 | **Tab switch**、**Shared card** |
| 拖动抽屉 | `Drawer` 设 `motion: "drag"` 后，向右拖动标题超过抽屉宽度的三分之一松手关闭，短拖回弹。也可点关闭按钮或按 Esc。 | **Drag drawer** |

以下示例让三张卡片依次出现。编排只影响直接子项的入场，数据一次提交，无需脚本等待。默认交错间隔 45 毫秒，依次入场的间隔等于单项时长。首尾启动间隔最多 360 毫秒，较长序列会重叠，超过 80 个直接子项时立即显示。键盘焦点进入时直接显示最终状态。

```ts
import { ui } from "dext";

await ui.render(ui.Stack({
  motion: { enter: "fadeUp", order: "sequence", from: "first" },
  children: ["源码检查", "单元测试", "构建检查"].map(title =>
    ui.Card({ title, children: [ui.Text({ text: "通过" })] }))
}));
```

### 规范与实现依据

- Webview 实际使用 [Anime.js 时间轴](https://animejs.com/documentation/timeline/)、[交错](https://animejs.com/documentation/utilities/stagger/)、[拖拽](https://animejs.com/documentation/draggable/) 和[布局转场](https://animejs.com/documentation/layout/)。Code 只传组件属性。
- 顺序与节奏参考 [Fluent 2 Motion](https://fluent2.microsoft.design/motion)。减少动态效果、拖拽替代操作和页签键盘行为分别参考 [WCAG 2.3.3](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)、[WCAG 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) 和 [WAI-ARIA Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)。
- 提示的堆叠和暂停参考 [Fluent 2 Toast](https://fluent2.microsoft.design/components/web/react/core/toast/usage) 与 [Radix Toast](https://www.radix-ui.com/primitives/docs/components/toast)。列表和数字参考 [AutoAnimate](https://auto-animate.formkit.com/) 与 [NumberFlow](https://number-flow.barvian.me/vanilla)。这些是设计参考。时长、队列容量、行数和拖动阈值由 Dext 设定。

## 界面组合

下面的英文名称对应 **UI Kit → Compositions** 中的示例，可搜索名称查看预览。示例仅演示界面，不会发布、修改文件或提交代码。

### 简单结果 · Simple result

```ts
{{Simple result}}
```

### 空状态 · Empty result

```ts
{{Empty result}}
```

### 执行摘要 · Run summary

```ts
{{Run summary}}
```

### 部分成功与诊断 · Diagnostic review

```ts
{{Diagnostic review}}
```

### 验证结果 · Verification results

```ts
{{Verification results}}
```

### 失败与恢复 · Recover a run

```ts
{{Recover a run}}
```

### 修复与完整证据 · Repair report

收起时扫标题和位置，展开首条即可比较三次验证。想了解原因时打开问题说明，需要复跑时单独打开用例。核实记录和分析建议各自完整，示例给每栏 336px 起始宽度，栏间 24px，放不下就上下排列。

```ts
{{Repair report}}
```

### 表单状态 · Field states

将项目名改成一两个字符查看校验提示。禁用字段跳过校验与提交。需要用户查看、复制并保留提交值时，可以用 `Editor` 的 `readOnly`。在 Inputs 中对照各字段的可用和禁用状态，在 Alert、Toast 和 Badge 中对照反馈颜色。

```ts
{{Field states}}
```

### 工作流进度 · Workflow progress

标题、帮助和折叠归表单管理。`metaId` 指向直接子项 `Text`，`summaryId` 指向只含 `Text` 或 `Badge` 的直接子项 `Inline`。折叠时两者保持可见。只画步骤条时用 `ui.render(ui.Steps({ items }))`。默认方向随组件宽度、阶段数和标签长度调整。

```ts
{{Workflow progress}}
```

此示例等待用户关闭。接入工作流时按实际阶段更新任务，在阶段边界读取设置。暂停开关的行为由脚本实现。

### 方案与代码审核 · Review changes

先呈现结论和检查摘要，再按需展开证据。反馈放在页签外，切换文件和差异时仍可填写。提交前说明哪些检查已通过、失败或未验证。

```ts
{{Review changes}}
```

接入时用 `const answer = await ui.show(...)` 接收结果，确认 `answer.status === "submitted"` 后按 `answer.action` 分支，反馈从 `answer.values.notes` 读取。

### 危险操作确认 · Confirm action

用动词说明操作，明确影响范围和保留现状的选择。只有提交了 `discard` 才能继续丢弃。

```ts
{{Confirm action}}
```

## 实时更新

为需要独立更新的组件指定唯一 `id`。计数、任务和阶段分别更新。重试或回退时传入完整的最新 `items`。`footer: []` 配合 `ui.open` 的 `onEvent` 可省去提交栏。

`ui.open` 和 `ui.show` 默认静默。需要用户立即响应时，在 `ui.Form` 或 `ui.Dialog` 上设置 `notify: true`。下面的进度面板省略了 `notify`，打开和更新时都保持静默，只有单独的 `ui.confirm` 发出提醒。

```ts
import { ui } from "dext";

let closed = false;
const panel = await ui.open(ui.Form({
  title: "发布前检查", collapsible: true, metaId: "count", summaryId: "summary",
  children: [
    ui.Text({ id: "count", text: "1 / 2" }),
    ui.Inline({ id: "summary", children: [ui.Text({ id: "task", text: "等待确认检查范围" })] }),
    ui.Steps({ id: "stages", items: [
      { title: "确认范围", status: "waiting" }, { title: "记录决定", status: "pending" }
    ] })
  ], footer: []
}), { onEvent() {}, onClose() { closed = true; } });

try {
  const { confirmed } = await ui.confirm({ message: "检查本次变更？", onCancel: "return" });
  const result = confirmed ? "已确认检查范围" : "已取消检查";
  if (!closed) {
    await panel.updateComponent("count", { text: "2 / 2" });
    await panel.updateComponent("task", { text: result });
    await panel.updateComponent("stages", { items: [
      { title: "确认范围", status: confirmed ? "completed" : "skipped" },
      { title: "记录决定", status: "completed" }
    ] });
  }
  await ui.render(ui.Text({ text: result }));
} finally {
  if (!closed) await panel.close();
  await panel.closed;
}
```

用 `view.getValues()` 读取设置，`view.updateFields(...)` 控制显隐和禁用，`view.setValues(...)` 修改值。长任务用 `onClose` 停止向已关闭的面板发送更新。保留最终状态，历史记录显示最后一次有效内容。

## 组件目录

在 UI Kit 搜索下表中的组件名。项目生成了 `.dext/api/dext.d.ts` 时，可在其中查看精确参数和返回类型。

| 分类 | 构建器 |
| --- | --- |
{{components}}
