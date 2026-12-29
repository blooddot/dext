# Dext 界面设计指南

适用于 Dext {{version}}。在 **Dext: View Resources → UI Kit** 搜索组件或组合示例，点击 **320 px** 检查侧栏布局。每段 TypeScript 都可以单独复制到 **Code** 运行。自定义 API 的组织方式见 [使用手册](./HANDBOOK.md)。

本指南由扩展同步。请将团队约定写在项目规则中，手动修改会在下次同步时被覆盖。

[组件选型](#组件选型) · [布局与表单](#布局与表单) · [状态与操作](#状态与操作) · [界面组合](#界面组合) · [实时更新](#实时更新) · [自检](#自检) · [组件目录](#组件目录)

## 组件选型

先确定用户此刻需要知道什么、决定什么。把当前任务或审查结论放在前面，把证据、日志和低频设置留给需要查看的人。

| 需求 | 建议用法 |
| --- | --- |
| 一个问题 | 文本用 `ui.input`，单选用 `ui.select` 或 `ui.radio`，多选用 `ui.checkbox`，确认用 `ui.confirm` |
| 多项需求确认 | 简单字段用 `ui.form`。需要分区、说明和多个操作时用 `ui.show` 搭配 `ui.Form` 或 `ui.Dialog` |
| 持续运行的面板 | `ui.open` 负责事件和更新。离散阶段用 `Steps`，连续数值用 `Progress`，过程日志用 `Trace` |
| 方案、验收、代码审查 | `Tabs` 分开结论、文件与差异，`Disclosure` 收纳检查明细，`ScrollArea` 限制长报告高度 |
| 只读结果 | `ui.render` 搭配 `Text`、`Markdown`、`KeyValue`、`List` 或 `Table`。文件和补丁用 `FileTree`、`Diff` |

## 布局与表单

在 **UI Kit → Design Tokens** 查看当前主题的颜色、字体、间距、圆角和控件尺寸。再次点击可返回编辑中的示例。常规单行控件高 32px，紧凑导航高 26px，窗口和工具栏图标按钮为 24px。脚本通过组件属性表达布局和语义，主题和交互状态由 Dext 处理。

- 标题说明决策对象，正文说明影响。用 `Section` 和间距划分内容。`Card` 适合独立内容，`Box` 默认只负责布局。
- 简短的文字、状态、操作放进 `Inline`。左右内容高度不同时，`Flex` 用 `align: "center"`，可伸缩内容放入 `FlexItem`。长内容允许换行，避免固定页面宽度。
- 设置栏用 `Toolbar` 的 `compact: true`。需要末项靠右时加 `trailing: true`。保留清晰的字段标签，窄屏允许控件分行。
- 字段用唯一的 `name` 读取答案。可留空的反馈显式设 `required: false`。需要多行输入时用 `Textarea`。校验失败用 `view.setErrors` 在字段附近说明如何修正。
- 使用主题提供的字体、间距和状态色。避免层层套卡片、整段加粗、用 Markdown 字符拼接步骤条或给每一步重复加标签。

## 状态与操作

| 语义 | `status` | 默认提示 |
| --- | --- | --- |
| 正在执行 | `in_progress` | 蓝色，突出当前阶段 |
| 成功 | `completed` | 绿色，说明完成结果 |
| 未开始、跳过 | `pending`、`skipped` | 中性灰，跳过时说明原因 |
| 暂停、等待确认、阻塞 | `paused`、`waiting`、`blocked` | 需要关注时说明下一步 |
| 失败 | `failed` | 红色，给出恢复方式 |

状态同时提供可读文字。阶段状态未知可省略 `status`。进度总量未知可省略 `Progress.value`，避免虚构百分比。

在 **UI Kit → Inputs → Button** 查看五种样式及禁用状态。每个操作栏最多一个 `primary`。次要动作用有底色的 `secondary`，并列选项用中性边框的 `outline`，弱操作用 `ghost`。中止或丢弃用淡红底、红色边框的 `danger`，正文说明后果。按钮尺寸、焦点和主题颜色由组件统一处理，窄屏允许换行。

外观由 `variant` 指定，保留原有 `action` 和 `intent`。普通取消使用 `action: "cancel"` 与 `ghost`，中止流程可用同一取消动作与 `danger`。确认丢弃用独立提交动作。执行操作前检查 `status` 及 `action`，简单确认检查 `confirmed`。关闭、取消和未提交均不能当作同意。

## 界面组合

下面的英文名称对应 **UI Kit → Compositions** 中的示例，可搜索名称查看预览。示例仅演示界面，不会发布、修改文件或提交代码。

### 表单状态 · Field states

将项目名改成一两个字符查看校验提示。禁用字段跳过校验与提交。需要用户查看、复制并保留提交值时，可以用 `Editor` 的 `readOnly`。在 Inputs 中对照各字段的可用和禁用状态，在 Alert、Toast 和 Badge 中对照反馈颜色。

```ts
{{fields}}
```

### 工作流进度 · Workflow progress

标题、帮助和折叠归表单管理。`metaId` 指向直接子项 `Text`，`summaryId` 指向只含 `Text` 或 `Badge` 的直接子项 `Inline`。折叠时两者保持可见。只画步骤条时用 `ui.render(ui.Steps({ items }))`。默认方向随组件宽度、阶段数和标签长度调整。

```ts
{{progress}}
```

此示例等待用户关闭。接入工作流时按实际阶段更新任务，在阶段边界读取设置。暂停开关的行为由脚本实现。

### 方案与代码审核 · Review changes

先呈现结论和检查摘要，再按需展开证据。反馈放在页签外，切换文件和差异时仍可填写。提交前说明哪些检查已通过、失败或未验证。

```ts
{{review}}
```

接入时用 `const answer = await ui.show(...)` 接收结果，确认 `answer.status === "submitted"` 后按 `answer.action` 分支，反馈从 `answer.values.notes` 读取。

### 危险操作确认 · Confirm action

用动词说明操作，明确影响范围和保留现状的选择。只有提交了 `discard` 才能继续丢弃。

```ts
{{confirm}}
```

## 实时更新

为需要独立更新的组件指定唯一 `id`。计数、任务和阶段分别更新。重试或回退时传入完整的最新 `items`。`footer: []` 配合 `ui.open` 的 `onEvent` 可省去提交栏。下面用一次人工确认演示折叠期间的更新和最终结果。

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

## 自检

- [ ] 从标题和首行能看出当前任务、结论或待决定事项。
- [ ] 在 320 px 和宽屏检查长标题、文件路径、URL、代码滚动与操作换行。
- [ ] 深色、浅色和高对比度下状态可辨，键盘焦点清晰，错误靠近相应字段。
- [ ] 逐一验证取消、关闭、提交和危险操作，确认不会误执行。
- [ ] 检查折叠更新、重新展开、会话切换、重试与历史结果。

## 组件目录

在 UI Kit 搜索下表中的组件名。项目生成了 `.dext/api/dext.d.ts` 时，可在其中查看精确参数和返回类型。

| 分类 | 构建器 |
| --- | --- |
{{components}}
