## 组件规范

普通动作使用默认按钮反馈。导航使用页签或分页，切换状态使用开关，展开详情使用 Disclosure。纯图标按钮设置 `iconOnly: true` 并提供可访问名称。

### 组件选型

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

### 实时更新

按[动效规范](#动效规范)选择反馈。进度面板更新当前阶段，检查报告突出变化的指标，列表按稳定行键移动。失败时保留错误文字与恢复操作。修改数值时沿用同一个组件 `id`，不要反复重建整个面板。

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

### 组件目录

在 UI Kit 搜索下表中的组件名。项目生成了 `.dext/api/dext.d.ts` 时，可在其中查看精确参数和返回类型。

| 分类 | 构建器 |
| --- | --- |
{{components}}
