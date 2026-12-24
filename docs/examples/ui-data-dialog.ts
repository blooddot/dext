import { ui } from "dext";

const builds = [
  { id: "windows", platform: "Windows", duration: 128 },
  { id: "linux", platform: "Linux", duration: 93 },
  { id: "macos", platform: "macOS", duration: 105 }
];
let selected: (string | number)[] = [];

const view = await ui.open(ui.Dialog({
  title: "构建报告",
  children: [
    ui.Input({
      name: "title", label: "报告名称", defaultValue: "本周构建",
      rules: [
        { required: true, message: "请填写报告名称" },
        { minLength: 3, maxLength: 30, message: "名称需包含 3 到 30 个字符" }
      ]
    }),
    ui.Menu({ id: "tools", label: "报告操作", items: [
      { group: "报告", action: "preview", label: "预览", icon: "preview", description: "检查报告名称和已选平台" },
      { group: "报告", submenu: "重置", action: "reset", label: "恢复默认名称" }
    ] }),
    ui.Table({
      id: "builds", label: "构建记录", rowKey: "id", dataSource: builds,
      columns: [
        { key: "platform", title: "平台" },
        { key: "duration", title: "耗时（秒）", sortable: true }
      ],
      selectable: true, pagination: { pageSize: 2 }
    }),
    ui.FileTree({
      id: "logs", label: "日志索引", selectable: true,
      paths: builds.map(build => "logs/" + build.id + ".txt")
    })
  ],
  footer: [
    ui.Button({ action: "cancel", label: "取消" }),
    ui.Button({ action: "save", label: "确认", variant: "primary" })
  ]
}), {
  async onEvent(event, view) {
    if (event.type === "selectionChange") {
      selected = event.value;
      await view.setStatus("已选 " + selected.length + " 项");
    }
    if (event.type === "select") await view.setStatus("已选择 " + event.value);
    if (event.type !== "action") return;
    if (event.action === "reset") {
      await view.resetFields(["title"]);
      return;
    }
    if (!await view.validateField("title")) {
      await view.focus("title");
      return;
    }
    const draft = await view.getValues();
    const names = builds.filter(build => selected.includes(build.id)).map(build => build.platform);
    await view.setStatus(draft.title + " · " + (names.join("、") || "全部平台"));
  }
});

const result = await view.closed;
if (result?.status === "submitted") console.log(result.values.title, selected);
