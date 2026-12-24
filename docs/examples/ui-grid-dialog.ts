import { ui } from "dext";

// This example uses synthetic data. It does not run a command or publish anything.
const result = await ui.show(ui.Dialog({
  title: "构建预览",
  children: [
    ui.Tabs({ label: "构建预览", children: [
      ui.Tab({ title: "参数", children: [
        ui.Grid({ minColumnWidth: 185, gap: "lg", children: [
          ui.Card({ title: "目标", children: [
            ui.SearchInput({ name: "keyword", label: "模块关键词", placeholder: "例如 web", required: false }),
            ui.NumberInput({ name: "workers", label: "并行任务", min: 1, max: 8, step: 1, defaultValue: 2 })
          ] }),
          ui.Card({ title: "配置", children: [
            ui.KeyValue({ label: "环境", value: "预览" }),
            ui.KeyValue({ label: "待检查文件", value: 3 }),
            ui.Popover({ label: "并行任务说明", children: [ui.Text({ text: "同时运行的任务数量，可设为 1 到 8。" })] })
          ] })
        ] }),
        ui.Box({ padding: "md", children: [
          ui.Drawer({ label: "高级设置", children: [
            ui.PasswordInput({ name: "token", label: "测试口令", required: false, placeholder: "仅填演示文字" }),
            ui.Skeleton({ label: "示例占位", lines: 2 })
          ] })
        ] })
      ] }),
      ui.Tab({ title: "检查结果", children: [
        ui.ScrollArea({ label: "检查报告", maxHeight: 320, children: [
          ui.Pagination({ label: "报告分页", pageSize: 2, children: [
            ui.FileTree({ label: "文件清单", paths: ["src/main.ts", "src/config.ts", "test/main.test.ts"] }),
            ui.Diff({ label: "配置变更", mode: "side-by-side", patch: "@@ -1 +1 @@\n-const workers = 1;\n+const workers = 2;" }),
            ui.Tree({ title: "检查步骤", open: true, children: [
              ui.List({ ordered: true, children: [ui.Text({ text: "检查类型" }), ui.Text({ text: "运行单元测试" })] })
            ] }),
            ui.TerminalOutput({ label: "示例日志", text: "TypeScript  OK\nTests       12 passed" })
          ] })
        ] })
      ] })
    ] })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "取消" }),
    ui.Button({ action: "confirm", label: "确认", variant: "primary" })
  ]
}));

if (result.status === "submitted") {
  await ui.render(ui.Toast({ text: `已确认 ${result.values.workers} 个并行任务` }));
}
