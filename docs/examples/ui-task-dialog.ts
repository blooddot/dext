import { ui } from "dext";

const view = ui.Dialog({
  title: "配置检查任务",
  description: "选择任务的运行范围与检查内容。",
  children: [
    ui.Section({
      title: "任务设置",
      children: [
        ui.Input({ name: "taskName", label: "任务名称", defaultValue: "同步项目配置" }),
        ui.Select({ name: "scope", label: "应用范围", searchable: true, defaultValue: "project",
          options: [{ label: "当前项目", value: "project" }, { label: "全局", value: "global" }] })
      ]
    }),
    ui.Alert({ tone: "info", text: "保存草稿时可以暂不选择检查项。" }),
    ui.CheckboxGroup({ name: "checks", label: "提交前检查", required: false,
      options: ["类型检查", "单元测试", "构建产物"], defaultValue: ["类型检查", "单元测试"] })
  ],
  footer: [
    ui.Button({ label: "取消", action: "cancel" }),
    ui.Button({ label: "保存草稿", action: "draft", variant: "outline" }),
    ui.Button({ label: "继续", action: "submit", variant: "primary", requires: ["checks"] })
  ]
});

const result = await ui.show(view);
if (result.status === "submitted") {
  const { taskName, scope, checks } = result.values;
  await ui.render(ui.Stack({ children: [
    ui.Badge({ text: result.action === "draft" ? "草稿" : "已确认" }),
    ui.Text({ text: [taskName, scope, ...(checks ?? [])].join(" · ") })
  ] }));
}
