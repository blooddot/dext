import { ui } from "../../../shared/ui/api/uiComponents.js";

const testCases = [
  "test_export_keeps_explicit_limit_when_profile_sets_default[zero-limit-user-profile]",
  "test_export_keeps_explicit_limit_when_profile_sets_default[zero-limit-workspace-profile]",
  "test_export_keeps_explicit_limit_when_profile_sets_default[zero-limit-both-profiles]"
];

/** The same component tree supplies the localized guide, editable preview and Code source. */
export function repairReport(zh: boolean) {
  const label = (cn: string, en: string) => zh ? cn : en;
  const reproduction = [
    label("**复现**　在临时目录创建包含三条记录的输入文件，将用户配置中的默认导出上限设为两条。先省略上限运行导出，结果文件有表头和两条记录，说明配置已加载。随后保持输入和配置不变，显式传入 `--limit 0`，预期只输出表头，实际仍写入两条记录。两次运行均正常退出，单看退出码无法发现差异。",
      "**Reproduce.** Create three records and set the user profile limit to two. Omitting the option exports two records as expected. With `--limit 0` the output should contain only a header. It still includes two records. Both commands exit normally, so compare file contents as well as exit codes."),
    label("**定位**　分别只启用用户配置、只启用工作区配置、同时启用两份配置。每轮都在新目录中生成结果，关闭缓存并记录传给导出器的最终参数。三组用例中，命令行解析后的值都是整数零，进入导出器时却变成了对应配置的正整数。直接把零传给导出器时文件只含表头，排除了序列化阶段追加记录的可能。",
      "**Isolate.** Repeat with the user profile, workspace profile and both together. Disable caching and use a new destination each time. The parser yields integer zero in all three cases. The exporter receives the positive profile limit. Calling the exporter with zero directly produces only a header."),
    label("**复测**　再将上限改成一，导出结果恰好一条。移除显式参数后，仍会读取原配置。仅替换参数合并条件后，用相同输入在候选目录重跑套件，再从保存后的工作区启动全新进程复测。两轮都核对了记录数、表头和退出码，原先失败的三组参数均已通过。",
      "**Retest.** A limit of one exports one record. Removing the option restores the profile default. Change only the merge condition and rerun the suite on the candidate and from a fresh process after saving. Compare row counts, headers and exit codes. All three regressions now pass."),
  ];
  const reasoning = [
    label("命令行约定中，未指定上限表示沿用配置，零表示创建空模板。两种输入在解析完成时仍可区分。合并逻辑使用布尔短路选择默认值，合法的整数零与缺失值都会进入回退分支。配置层级决定最终写入多少条记录，因此不同机器上的错误结果可能不同。",
      "The CLI distinguishes an omitted limit from a request for an empty template. A truthiness check collapses both cases into the fallback branch. Which profile wins determines how many records leak into the template."),
    label("对照用例覆盖了正整数、未传参数和不加载配置的路径。正整数能够覆盖配置，省略参数能够继承配置，说明参数优先级本身符合约定。直接调用导出器的结果也与命令行帮助中描述的边界一致。故障集中在解析与执行之间的值选择，修改下游写入逻辑会扩大影响范围，也无法恢复已丢失的用户意图。",
      "Positive limits override the profile and omitted limits inherit it. Direct exporter calls match the documented boundary. The value changes between parsing and execution. A change to the writer cannot recover the original input."),
  ];
  const advice = [
    label("仅在上限为 `None` 时读取配置，其余情况原样传递解析后的整数。保留已有的负数校验和配置优先级。把三个失败样本加入命令行回归套件，分别断言结果只有表头、退出码为零，并确认没有写入数据行。",
      "Read the profile only when the limit is `None`. Keep negative-value validation and configuration precedence. For all three regressions assert a successful exit and a header with no data rows."),
    label("后续调整配置加载顺序时，成对运行显式零与省略参数的用例。检查结果文件的实际内容，并在帮助示例中标明生成空模板的写法，避免维护者再次用真假判断合并这两个分支。",
      "Run the explicit-zero and omitted-limit cases together when changing configuration precedence. Document the empty-template command in help and keep checking the file contents.")
  ];
  const primary = ui.Disclosure({
    title: label("导出上限为零时仍写入数据", "Zero limit still exports records"), meta: "src/next/cli.py:199",
    children: [
      ui.Inline({ gap: "md", children: [
        ui.Badge({ text: label("已写入补丁", "Patched"), status: "completed" }),
        ui.Text({ text: "typer · CLI-0199", tone: "muted" })
      ] }),
      ui.Markdown({ source: label("`--limit 0` 原先误用配置值。修复后**只导出表头**，省略上限才读取配置。",
        "An explicit `--limit 0` used to inherit the profile default. Only an omitted limit now inherits it. **Zero exports the header alone.**") }),
      ui.Inline({ gap: "lg", children: [
        ui.KeyValue({ label: label("原实现", "Original"), value: label("复现 3 项失败", "3 failures reproduced") }),
        ui.KeyValue({ label: label("候选实现", "Candidate"), value: label("36 项通过", "36 passed") }),
        ui.KeyValue({ label: label("保存后", "Saved"), value: label("36 项通过", "36 passed") })
      ] }),
      ui.Disclosure({ title: label("为什么会多写数据？", "Why were extra records exported?"), children: [
        ui.Flex({ wrap: true, gap: 24, children: [
          ui.FlexItem({ grow: 1, basis: 336, children: [
            ui.Section({ title: label("缺陷核实", "Reproduction"), children: [
              ui.Markdown({ source: reproduction.join("\n\n") })
            ] })
          ] }),
          ui.FlexItem({ grow: 1, basis: 336, children: [
            ui.Section({ title: label("分析依据", "Why it failed"), children: [
              ui.Markdown({ source: reasoning.join("\n\n") })
            ] }),
            ui.Section({ title: label("修复建议", "Fix and follow-up"), children: [
              ui.Markdown({ source: advice.join("\n\n") })
            ] })
          ] })
        ] })
      ] }),
      ui.Disclosure({ title: label("回归用例", "Regression cases"), meta: label("3 个参数组合", "3 parameter sets"), children: [
        ui.Code({ text: "tests/cli/test_export_profile_defaults.py" }),
        ui.Stack({ gap: "sm", children: testCases.map(text => ui.Code({ text })) })
      ] })
    ]
  });
  const other = [
    ["src/next/config.py:72", "空配置覆盖用户设置", "Empty profile overrides user settings", "跳过空配置，保留用户设置。", "Ignore empty profiles and keep user settings."],
    ["src/next/export.py:41", "空结果缺少表头", "Empty results lose headers", "创建文件时先写入表头。", "Write the header before processing rows."],
    ["src/next/paths.py:88", "相对目录解析错误", "Relative path uses the wrong base", "相对路径改为从配置目录解析。", "Resolve relative paths from the profile directory."]
  ] as const;
  return ui.Section({ title: label("Lint 修复完成", "Lint fixes applied"), children: [
    ui.Inline({ gap: "lg", children: [
      ui.KeyValue({ label: label("写入补丁", "Patches"), value: 4 }),
      ui.KeyValue({ label: label("修改文件", "Files"), value: 5 }),
      ui.KeyValue({ label: label("剩余诊断", "Open"), value: 0 })
    ] }),
    ui.Tabs({ label: label("修复报告", "Fix report"), children: [
      ui.Tab({ title: label("诊断 · 4", "Findings · 4"), children: [
        ui.List({ children: [primary, ...other.map(([meta, cn, en, fix, change]) =>
          ui.Disclosure({ title: label(cn, en), meta, children: [ui.Text({ text: label(fix, change) })] }))] })
      ] }),
      ui.Tab({ title: label("检查明细", "Checks"), children: [
        ui.Inline({ gap: "lg", children: [
          ui.KeyValue({ label: label("审查批次", "Reviewed batches"), value: 1, variant: "metric" }),
          ui.KeyValue({ label: label("缓存命中", "Cached batches"), value: 0, variant: "metric" }),
          ui.KeyValue({ label: label("诊断总数", "Findings"), value: 4, variant: "metric" })
        ] })
      ] }),
      ui.Tab({ title: label("修改文件", "Files"), children: [
        ui.FileTree({ label: label("已保存", "Saved"), paths: ["src/next/cli.py", "src/next/config.py",
          "src/next/export.py", "src/next/paths.py", "tests/cli/test_export_profile_defaults.py"] })
      ] })
    ] }),
    ui.Inline({ gap: "md", children: [
      ui.Text({ text: label("完整报告", "Full report"), tone: "muted" }), ui.Code({ text: "reports/lint/repair-042.md" })
    ] })
  ] });
}
