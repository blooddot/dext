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
