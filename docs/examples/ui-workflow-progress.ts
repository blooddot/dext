import { ui, type UiStepItem } from "dext";

// 可直接在 Code 运行。每个阶段用延时模拟工作，不修改文件。
const titles = ["定位根因", "制定方案", "实施修复", "独立审查", "核对与验收", "提交说明"];
const tasks = ["检查触发条件", "整理变更方案", "记录基线并实施修复", "核对修改范围", "验证原始场景", "生成回归说明"];
function stages(index: number, status: NonNullable<UiStepItem["status"]>): UiStepItem[] {
  return titles.map((title, i) => ({ title, status: i < index ? "completed" : i === index ? status : "pending" }));
}

let closed = false;
const panel = await ui.open(ui.Form({
  title: "修复进度", collapsible: true, help: "设置在阶段结束时读取。收起面板不影响执行。",
  metaId: "count", summaryId: "summary",
  children: [
    ui.Text({ id: "count", text: "1 / " + titles.length }),
    ui.Inline({ id: "summary", gap: "lg", children: [
      ui.Text({ id: "task", text: tasks[0]! }),
      ui.Badge({ id: "state", text: "进行中", status: "in_progress" })
    ] }),
    ui.Steps({ id: "phases", items: stages(0, "in_progress") }),
    ui.Toolbar({ label: "执行设置", compact: true, trailing: true, children: [
      ui.Select({ name: "mode", label: "执行方式", options: ["逐步确认", "自动执行"], defaultValue: "逐步确认" }),
      ui.Switch({ name: "pause", label: "下一步暂停" }),
      ui.KeyValue({ id: "next", label: "下次确认", value: "当前阶段结束后" })
    ] })
  ],
  footer: []
}), {
  async onEvent(event, view) {
    if (event.type !== "change") return;
    const values = await view.getValues();
    const stop = values.pause || values.mode === "逐步确认";
    await view.updateComponent("next", { value: stop ? "当前阶段结束后" : "无" });
  },
  onClose() { closed = true; }
});

const labels = { in_progress: "进行中", completed: "已完成", waiting: "等待确认", paused: "已暂停" };
async function showStage(index: number, task: string, status: keyof typeof labels) {
  await panel.updateComponent("count", { text: Math.min(index + 1, titles.length) + " / " + titles.length });
  await panel.updateComponent("task", { text: task });
  await panel.updateComponent("state", { text: labels[status], status });
  await panel.updateComponent("phases", { items: stages(index, status) });
}

try {
  for (const [index, task] of tasks.entries()) {
    if (closed) break;
    const last = index === tasks.length - 1;
    if (index > 0) await showStage(index, task, "in_progress");
    if (last) {
      await panel.updateFields({ mode: { hidden: true }, pause: { hidden: true } });
      await panel.updateComponent("next", { value: "无" });
    }
    await new Promise(resolve => setTimeout(resolve, 1800));
    if (closed) break;
    if (last) {
      await showStage(tasks.length, "回归说明已生成", "completed");
      break;
    }

    const values = await panel.getValues();
    if (values.pause || values.mode === "逐步确认") {
      await showStage(index + 1, "即将进入" + titles[index + 1], "waiting");
      const answer = await ui.confirm({ message: "继续执行「" + titles[index + 1] + "」？", onCancel: "return" });
      if (closed) break;
      if (!answer.confirmed) {
        await showStage(index + 1, "已停止，保留已完成步骤", "paused");
        break;
      }
      if (values.pause) {
        await panel.setValues({ pause: false });
        await panel.updateComponent("next", { value: values.mode === "逐步确认" ? "当前阶段结束后" : "无" });
      }
    }
  }
} finally {
  if (!closed) await panel.close();
  await panel.closed;
}
