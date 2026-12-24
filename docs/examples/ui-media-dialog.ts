import { ui } from "dext";

// 换成工作区内的文件路径或 .dext-global/attachments/ 下的附件路径。
const result = await ui.show(ui.Dialog({
  title: "预览素材",
  children: [
    ui.Image({ src: "assets/cover.png", alt: "视频封面" }),
    ui.Video({ src: "assets/demo.mp4", label: "演示视频" }),
    ui.Canvas({ label: "片段时间轴", width: 360, height: 24, shapes: [
      { type: "rect", x: 0, y: 10, width: 360, height: 4, color: "#78828E" },
      { type: "rect", x: 30, y: 8, width: 120, height: 8, color: "#3478DB" }
    ] }),
    ui.Editor({ mode: "code", name: "config", label: "片段配置", language: "javascript", defaultValue: "const start = 5;" })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "取消" }),
    ui.Button({ action: "confirm", label: "确认", variant: "primary" })
  ]
}));

if (result.status === "submitted") {
  await ui.render(ui.CodeBlock({ code: result.values.config }));
}
