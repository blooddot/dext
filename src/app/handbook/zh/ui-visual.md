## 视觉规范

连续点击和键盘激活时，检查图标、文字和焦点框的位置。对照减少动态效果和高对比度主题，确认选中、错误和禁用状态可辨认。

### 布局与表单

**推荐层级**　在 **UI Kit → Design Tokens** 核对主题。字号对应 `--dext-font-*`，采用 VS Code 界面字体，字重 600 表示标题，400 表示正文。用组件表达层级。

| 内容 | 字号与表现 |
| --- | --- |
| 页标题、核心结论 | 单个顶层 `Section` 标题用 task 19px。直接写结果。独立 `Card`、表单标题用 title 16px，避免重复页名 |
| 分区、正文 | 分区 section 14px 加粗，正文 body 14px 常规、行高 1.7。标题与正文左对齐 |
| 辅助信息 | 描述 control 13px，`Disclosure.meta` 用 caption 12px。编号、时间用 muted，完整路径和行号用等宽 `Code` |
| 统计与状态 | 短计数用 `Inline` + `KeyValue`，让值紧邻标签。需要比较数量级时才用 `variant: "metric"`，标签下方是 24px、600 的等宽数字。短状态用 status 12px |

**推荐间距**　宿主控制页面留白，独立卡片内边距 16px。组件的 `gap` 和 `Box.padding` 中 sm/md/lg 对应 4/8/12px（space-xs/sm/md）。标签和数值用 4，标题和正文、同组项用 8，不同块用 12。分区需要更大留白时用 `Flex({ direction: "column", gap: 16, children })`。先用间距分组，边界不清时才用 `Separator`。一份报告最多一层卡片，内部用 `Section` 或无框 `Box`。

- 短标签和操作用可换行的 `Inline`。伸缩行用 `Flex` + `FlexItem`，设 `wrap: true`，控件居中，多行正文顶对齐。`Stack` 用于有阅读顺序的内容。
- 同类等宽项用 `Grid`。独立、篇幅相近的两组内容才并排，先保证每栏可读。空间不足就按阅读顺序换行。避免将一句说明与一张表硬分两栏。长路径允许折行，代码块独立横滚。常规控件 32px，紧凑导航 26px，图标按钮 24px。
- 设置栏用 `Toolbar` 的 `compact: true`，末项靠右用 `trailing: true`。字段有可见标签、唯一 `name`，选填设 `required: false`，多行用 `Textarea`，用 `view.setErrors` 在字段旁提示纠正方法。

#### 按需展示和反例

| 避免 | 改为 |
| --- | --- |
| 单个任务也画一步进度条 | 用 `Inline` 并排显示任务名和状态 `Badge`。有多个依次推进的阶段时再用 `Steps` |
| 用 `Text` 展示 Markdown 原文 | 用 `Markdown` 展示含有段落、列表和代码的总结。`Text` 适合短标签和纯文本 |
| 四行数据也有搜索和分页 | 默认 1–10 行直接列出。超过 10 行且需要定位时加搜索，按类别复核时加筛选。长列表每页 10–20 行，只有多页显示翻页。远程数据看总数 |
| 只有一个页签，两句说明也折叠 | 单区直接展示。2–4 个独立视角才用页签。短内容直接读，长记录先给 1–2 句摘要，关键失败默认展开 |
| 圆点、箭头、图标、状态词重复 | 无序列表直接放 `Disclosure`。标题写问题，`meta` 写位置或状态，缺少的维度放在展开首行。确需顺序时保留编号 |
| 原因、建议、长测试名拼成一段 | 展开先说修复效果。少数阶段用成组键值，多行同构记录才用表格。过程和测试名可分别展开。段落限制行宽，长名称用 `Code` 完整折行 |
| 卡片套卡片、滚动套滚动 | 明细沿左侧缩进线阅读，保留原背景，行间一条细线。完整证据最多再折叠一层。默认随页面滚动，只有需要保持操作可见的独立长日志才用 `ScrollArea` |
| 所有零值都省略，未验证算通过 | 保留影响结论的零值。缓存等辅助零值移到明细。无记录标明未验证，空结果说明范围与下一步，省略重复统计和空分区 |

### 状态与操作

| 语义 | `status` | 默认提示 |
| --- | --- | --- |
| 正在执行 | `in_progress` | 蓝色，突出当前阶段 |
| 成功 | `completed` | 绿色，说明完成结果 |
| 未开始、跳过 | `pending`、`skipped` | 中性灰，跳过时说明原因 |
| 暂停、等待确认、阻塞 | `paused`、`waiting`、`blocked` | 需要关注时说明下一步 |
| 失败 | `failed` | 红色，给出恢复方式 |

**必须**用可读文字表达状态。一个状态只强调一次。成功记录、跳过原因和路径用普通文字，当前任务或例外用一个 `Badge`。影响后续操作的错误用一个 `Alert` 说明影响与恢复办法，沿用内置图标，正文保持前景色。不要给整行染色或在标题重复图标。深浅主题使用语义色，高对比度依靠文字、边框和焦点。阶段状态未知可省略 `status`。进度总量未知可省略 `Progress.value`，避免虚构百分比。

在 **UI Kit → Inputs → Button** 查看五种样式及禁用状态。每个操作栏最多一个 `primary`。次要动作用有底色的 `secondary`，并列选项用中性边框的 `outline`，弱操作用 `ghost`。中止或丢弃用淡红底、红色边框的 `danger`，正文说明后果。按钮尺寸、焦点和主题颜色由组件统一处理，窄屏允许换行。

外观由 `variant` 指定，保留原有 `action` 和 `intent`。普通取消使用 `action: "cancel"` 与 `ghost`，中止流程可用同一取消动作与 `danger`。确认丢弃用独立提交动作。执行操作前检查 `status` 及 `action`，简单确认检查 `confirmed`。关闭、取消和未提交均不能当作同意。

**动态反馈**　同一区域只保留一个动态重点。进度和结果应有文字说明。长篇证据与编辑区保持稳定，避免反复入场和持续晃动。

### 自检

**必须**用脱敏样例渲染并查看截图，修正后复看。不要为预览触发业务写入。交付时写明实测范围和未验证项。

- [ ] 连续更新后立即关闭，再切换焦点。循环应停止，减少动态效果模式和历史回放中结果仍完整。
- [ ] 不展开就能说出结果、阻塞项和下一步。状态只有一个重点。
- [ ] 扫一眼就能配对标签与数值、问题与路径。展开后不读长文也能判断修复效果。分栏能帮助对照，窄屏顺序自然。
- [ ] 在 320px、中等侧栏和约 1000px 宽屏检查折叠与展开，长路径、标题和操作完整可达，不缩字、不截断，页面不横滚。
- [ ] 核对空、单条、跨页、失败、跳过、未验证和部分成功。单页无翻页，筛选可清除。
- [ ] 深色、浅色、高对比度下检查对齐、可读性和键盘焦点。错误靠近字段。
- [ ] 按场景验证取消、关闭、危险操作、折叠更新和重试。对照 Preview、Output、History 的最终内容。
- [ ] 开启“减少动态效果”后，状态和结果仍清晰。连续更新、关闭或切换会话后，检查焦点、提示和最终数值。

### 设计依据

- **宿主要求**　按 [VS Code Webview](https://code.visualstudio.com/api/ux-guidelines/webviews) 适配主题、对比度、键盘和可访问名称。沿用 Dext 组件的主题变量。
- **设计参考**　按 [Fluent 2](https://fluent2.microsoft.design/layout) 的 4px 基准区分组内、组间留白。参考 [Primer 列表](https://primer.style/product/components/action-list/) 将说明靠近标题，按 [Carbon 折叠区](https://carbondesignsystem.com/components/accordion/usage/) 让标题预告内容。
- **产品参考**　参考 [GitHub 代码扫描](https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/assessing-code-scanning-alerts-for-your-repository) 把问题与位置放在一起，参考 [Actions](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) 和 [VS Code 测试](https://code.visualstudio.com/docs/debugtest/testing) 把结果放在日志之前。
- **Dext 约定**　本页字号和组件尺寸来自 UI Kit。行数、列宽和折叠层级是本地建议，按实际内容和截图调整。无需联网即可使用本指南。
