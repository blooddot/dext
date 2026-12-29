import { ui } from "dext";

// 示例只返回用户决定，不执行 Git 命令。接入时替换为本次审查的真实数据。
const files = ["src/tasks.ts", "test/tasks.test.ts"];
const patch = [
  "--- a/src/tasks.ts", "+++ b/src/tasks.ts", "@@ -1 +1 @@",
  "-refresh();", "+refresh(workspace);",
  "--- a/test/tasks.test.ts", "+++ b/test/tasks.test.ts", "@@ -1 +1 @@",
  "-expect(refresh).toHaveBeenCalled();", "+expect(refresh).toHaveBeenCalledWith(workspace);"
].join("\n");
const checks = ["切换工作区", "清空筛选", "恢复草稿", "单元测试", "类型检查", "git diff --check"];
const answer = await ui.show(ui.Dialog({
  title: "确认提交修复",
  description: "fix: 修复切换工作区后任务列表仍展示上次筛选结果的问题\n\nhttps://example.com/issues/2841",
  children: [
    ui.Tabs({ label: "审核详情", children: [
      ui.Tab({ title: "验收与审查", children: [
        ui.Stack({ gap: "lg", children: [
          ui.Inline({ gap: "lg", children: [
            ui.Badge({ text: "✓ 验收通过", status: "completed" }),
            ui.Text({ text: "已通过 " + checks.length + " 项", tone: "muted" }),
            ui.Code({ text: "git diff --check" }), ui.Text({ text: "通过" })
          ] }),
          ui.Section({ title: "审查结论", children: [
            ui.Text({ text: "本次修复覆盖了原始触发链，未发现新增缺陷或越界修改。" })
          ] }),
          ui.Disclosure({ title: "已通过检查", meta: checks.length + " 项", children: [
            ui.ScrollArea({ label: "检查详情", maxHeight: 180, children: [ui.List({ dataSource: checks })] })
          ] }),
          ui.Disclosure({ title: "修复说明", children: [
            ui.Markdown({ source: "刷新任务列表时传递当前工作区，按工作区恢复筛选条件。" })
          ] })
        ] })
      ] }),
      ui.Tab({ title: "文件 · " + files.length, children: [ui.FileTree({ label: "变更文件", paths: files })] }),
      ui.Tab({ title: "代码差异", children: [ui.Diff({ label: "变更内容", mode: "inline", patch })] })
    ] }),
    ui.Textarea({ name: "feedback", label: "补充说明", required: false, placeholder: "输入未通过的检查或需要继续修复的内容" }),
    ui.Text({ text: "保留修改会生成结果摘要，中止流程会直接退出。", tone: "muted" })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "中止流程", variant: "danger" }),
    ui.Button({ action: "revise", label: "回到修复", variant: "outline", requires: ["feedback"] }),
    ui.Button({ action: "keep", label: "保留修改并结束", variant: "outline" }),
    ui.Button({ action: "confirm", label: "确认本地提交", variant: "primary" })
  ]
}));

if (answer.status === "submitted") {
  await ui.render(ui.KeyValue({ label: "审核决定", value: answer.action }));
  if (answer.values.feedback) await ui.render(ui.Text({ text: answer.values.feedback }));
}
