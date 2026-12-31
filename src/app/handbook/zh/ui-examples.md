# 界面组合示例

[界面设计指南](./ui-guide.md)

[简单结果](#简单结果--simple-result) · [空状态](#空状态--empty-result) · [执行摘要](#执行摘要--run-summary) · [部分成功与诊断](#部分成功与诊断--diagnostic-review) · [验证结果](#验证结果--verification-results) · [失败与恢复](#失败与恢复--recover-a-run) · [修复与完整证据](#修复与完整证据--repair-report) · [表单状态](#表单状态--field-states) · [工作流进度](#工作流进度--workflow-progress) · [方案与代码审核](#方案与代码审核--review-changes) · [危险操作确认](#危险操作确认--confirm-action)

下面的英文名称对应 **UI Kit → Compositions** 中的示例，可搜索名称查看预览。示例仅演示界面，不会发布、修改文件或提交代码。

## 简单结果 · Simple result

```ts
{{Simple result}}
```

## 空状态 · Empty result

```ts
{{Empty result}}
```

## 执行摘要 · Run summary

```ts
{{Run summary}}
```

## 部分成功与诊断 · Diagnostic review

```ts
{{Diagnostic review}}
```

## 验证结果 · Verification results

```ts
{{Verification results}}
```

## 失败与恢复 · Recover a run

```ts
{{Recover a run}}
```

## 修复与完整证据 · Repair report

收起时扫标题和位置，展开首条即可比较三次验证。想了解原因时打开问题说明，需要复跑时单独打开用例。核实记录和分析建议各自完整，示例给每栏 336px 起始宽度，栏间 24px，放不下就上下排列。

```ts
{{Repair report}}
```

## 表单状态 · Field states

将项目名改成一两个字符查看校验提示。禁用字段跳过校验与提交。需要用户查看、复制并保留提交值时，可以用 `Editor` 的 `readOnly`。在 Inputs 中对照各字段的可用和禁用状态，在 Alert、Toast 和 Badge 中对照反馈颜色。

```ts
{{Field states}}
```

## 工作流进度 · Workflow progress

标题、帮助和折叠归表单管理。`metaId` 指向直接子项 `Text`，`summaryId` 指向只含 `Text` 或 `Badge` 的直接子项 `Inline`。折叠时两者保持可见。只画步骤条时用 `ui.render(ui.Steps({ items }))`。默认方向随组件宽度、阶段数和标签长度调整。

```ts
{{Workflow progress}}
```

此示例等待用户关闭。接入工作流时按实际阶段更新任务，在阶段边界读取设置。暂停开关的行为由脚本实现。

## 方案与代码审核 · Review changes

先呈现结论和检查摘要，再按需展开证据。反馈放在页签外，切换文件和差异时仍可填写。提交前说明哪些检查已通过、失败或未验证。

```ts
{{Review changes}}
```

接入时用 `const answer = await ui.show(...)` 接收结果，确认 `answer.status === "submitted"` 后按 `answer.action` 分支，反馈从 `answer.values.notes` 读取。

## 危险操作确认 · Confirm action

用动词说明操作，明确影响范围和保留现状的选择。只有提交了 `discard` 才能继续丢弃。

```ts
{{Confirm action}}
```

## 动效示例

在 **UI Kit → Motion** 中搜索以下示例，修改参数后重播。

### 默认按钮反馈

```ts
{{Button feedback}}
```

### Progress advance

```ts
{{Progress advance}}
```

### Spring card

```ts
{{Spring card}}
```

### Grid wave

```ts
{{Grid wave}}
```

### Timed stages

```ts
{{Timed stages}}
```

### Custom frames

```ts
{{Custom frames}}
```

### Count up

```ts
{{Count up}}
```

### Draw check

```ts
{{Draw check}}
```

### Text reveal

```ts
{{Text reveal}}
```

### 复用配置与连续更新

仅在 Code 中运行。确认后更新数值并停止扫光。

```ts
import { ui } from "dext";

const base = ui.motion("Card", { enter: { effect: "fadeUp", distance: 8 } });
const detail = base.with({ enter: { effect: "scaleIn", ease: "spring" } });
const view = await ui.render(ui.Stack({ children: [
  ui.Card({ title: "Build", motion: base.build(), children: [
    ui.Text({ id: "task", text: "Checking", motion: "shimmer" })
  ] }),
  ui.Card({ title: "Tests", motion: detail.build(), children: [
    ui.KeyValue({ id: "count", label: "Passed", value: 0, motion: { update: { effect: "count" } } })
  ] })
] }));
for (const value of [8, 16]) {
  const result = await ui.confirm({ message: "Show next result?", onCancel: "return" });
  if (!result.confirmed) break;
  await view.updateComponent("count", { value });
}
await view.updateComponent("task", { text: "Stopped", motion: "none" });
```

### 静态对照

```ts
import { ui } from "dext";

await ui.show(ui.Dialog({ title: "Review", motion: "none", children: [
  ui.Card({ title: "Result", motion: { enter: "fadeUp" }, children: [ui.Text({ text: "Ready" })] })
] }));
```
