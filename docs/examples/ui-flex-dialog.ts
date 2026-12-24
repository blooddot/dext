import { ui } from "dext";

const result = await ui.show(ui.Dialog({
  title: "构建选项",
  children: [
    ui.Tabs({ label: "构建设置", children: [
      ui.Tab({ title: "配置", children: [
        ui.Flex({ wrap: true, gap: "md", align: "center", children: [
          ui.FlexItem({ grow: 1, basis: 180, children: [
            ui.Menu({ name: "target", label: "目标平台", options: ["Web", "Windows"], defaultValue: "Web" })
          ] }),
          ui.Switch({ name: "optimize", label: "优化资源", defaultValue: true })
        ] }),
        ui.Disclosure({ title: "高级选项", children: [
          ui.Slider({ name: "quality", label: "质量", min: 0, max: 100, step: 5, defaultValue: 80 }),
          ui.Tooltip({ label: "如何选择质量", text: "数值越高，图片越清晰，文件通常也越大。" })
        ] })
      ] }),
      ui.Tab({ title: "检查", children: [
        ui.Toolbar({ label: "检查状态", children: [ui.Badge({ text: "示例" }), ui.Text({ text: "打包前检查" })] }),
        ui.Progress({ label: "已完成", value: 1, max: 2 }),
        ui.Table({ label: "检查结果", columns: ["项目", "状态"], rows: [["配置", "通过"], ["素材", "待检查"]] })
      ] })
    ] })
  ]
}));

if (result.status === "submitted") {
  const { target, optimize, quality } = result.values;
  await ui.render(ui.Text({ text: `${target} · ${optimize ? "开启优化" : "关闭优化"} · ${quality}%` }));
}
