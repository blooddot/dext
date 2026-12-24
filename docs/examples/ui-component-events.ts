import { ui } from "dext";

const tasks = ["检查配置", "预览资源", "确认发布"];
let completed = 0;

const view = await ui.open(ui.Dialog({
  title: "发布清单",
  children: [
    ui.Toolbar({ label: "清单操作", children: [
      ui.Button({ id: "next", action: "advance", icon: "check", label: "完成下一项" }),
      ui.Button({ id: "restart", action: "restart", icon: "refresh", label: "重新开始" })
    ] }),
    ui.Progress({ id: "progress", label: "已完成", value: 0, max: tasks.length }),
    ui.Tabs({ id: "details", label: "详情", value: "list", children: [
      ui.Tab({ value: "list", title: "任务", children: [
        ui.Table({ id: "tasks", label: "清单", columns: ["任务", "状态"], rows: [] })
      ] }),
      ui.Tab({ value: "notes", title: "备注", children: [
        ui.Textarea({ name: "note", label: "发布备注", required: false })
      ] })
    ] })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "取消" }),
    ui.Button({ id: "finish", action: "save", label: "确认", variant: "primary", disabled: true })
  ]
}), {
  async onOpen(view) {
    await view.updateComponent("tasks", { rows: tasks.map(task => [task, "待处理"]) });
  },
  async onEvent(event, view) {
    if (event.id === "details") {
      await view.updateComponent("details", { value: event.value });
      return;
    }
    if (event.id !== "next" && event.id !== "restart") return;
    completed = event.id === "restart" ? 0 : Math.min(completed + 1, tasks.length);
    await view.updateComponent("progress", { value: completed });
    await view.updateComponent("tasks", {
      rows: tasks.map((task, i) => [task, i < completed ? "完成" : "待处理"])
    });
    await view.updateComponent("next", {
      icon: completed === tasks.length ? "pass" : "check",
      label: completed === tasks.length ? "已全部完成" : "完成下一项",
      disabled: completed === tasks.length
    });
    await view.updateComponent("finish", { disabled: completed !== tasks.length });
  }
});

const result = await view.closed;
if (result?.status === "submitted") {
  await ui.render(ui.Text({ text: result.values.note || "清单已确认" }));
}
