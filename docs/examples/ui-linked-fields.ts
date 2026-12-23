import { ui } from "dext";

const view = await ui.open(ui.Dialog({
  title: "配置检查环境",
  children: [
    ui.RadioGroup({ name: "mode", label: "运行方式", options: ["本地", "远程"], defaultValue: "本地" }),
    ui.Select({ name: "target", label: "目标", options: ["当前项目", "全部项目"], defaultValue: "当前项目" }),
    ui.Input({ name: "branch", label: "分支", hidden: true }),
    ui.CheckboxGroup({ name: "checks", label: "附加检查", options: ["测试", "构建"], required: false })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "取消", variant: "ghost" }),
    ui.Button({ action: "reset", label: "恢复默认" }),
    ui.Button({ action: "run", label: "确认", variant: "primary" })
  ]
}), {
  async onChange(event, controls) {
    if (event.name !== "mode") return;
    const remote = event.value === "远程";
    const options = remote ? ["测试环境", "预发布环境"] : ["当前项目", "全部项目"];
    await controls.updateFields({
      target: { options, value: options[0]! },
      branch: { hidden: !remote, value: remote ? "main" : null },
      checks: { disabled: remote }
    });
  },
  async onAction(event, controls) {
    if (event.action === "reset") return controls.reset();
    return "submit";
  }
});

const result = await view.closed;
if (result?.status === "submitted") {
  await ui.render(ui.Text({ text: [result.values.target, result.values.branch, ...(result.values.checks ?? [])].filter(Boolean).join(" · ") }));
}
