# Dext UI 架构图

图示为 2026 年 12 月 24 日工作区快照。组件清单以当前注册表为准。参见 [Dext 设计规范与完整用例](./design-system.zh-CN.md)。

## 1. 从入口到渲染

[![内置页面与工作流如何共享组件、HTML 和 DOM 适配器](./images/dext-ui-overview.svg)](./images/dext-ui-overview.svg)

**内置界面和工作流共用组件构建器、属性契约和渲染器。** 内置界面可以在本地挂载节点，工作流通过内核发送可序列化的组件树。原生属性、文件访问和宿主命令留在适配器或业务层。部分旧页面仍直接调用渲染部件，后续按界面迁移。

| 想追踪的调用 | 入口 | 后续路径 |
| --- | --- | --- |
| 工作流输出报告 | [ui.render](../src/runner/dextRuntime.mjs) | [DextRuntime](../src/features/dextApi/host/runtime.ts) 生成展示结果，[renderTurnResult](../src/features/conversations/presentation/turnComponents.ts) 调用 [renderUiView](../src/shared/ui/rendering/uiViewPresentation.ts) |
| 工作流收集一次输入 | [ui.show](../src/runner/dextRuntime.mjs) | [showUi](../src/shared/ui/api/interactionUi.ts) 编译表单，等待宿主返回提交或取消结果 |
| 工作流持续更新弹窗 | [ui.open](../src/runner/dextRuntime.mjs) | [DextLiveViews](../src/runner/dextLiveViews.ts) 在子进程与宿主之间转发更新、动作和关闭消息 |
| 内置工具审批 | [toolApproval](../src/features/agents/host/components/toolApproval.ts) | 通过 [interactionUi](../src/shared/ui/api/interactionUi.ts) 绑定当前交互宿主 |
| Webview 本地弹窗 | [dialogUi](../src/platform/browser/ui/dialogUi.ts) | 在当前文档挂载表单和弹窗，直接处理本地交互 |

## 2. 组件与适配器

[![公开构建器、共享组件和专用能力](./images/dext-ui-components.svg)](./images/dext-ui-components.svg)

[uiComponents.ts](../src/shared/ui/api/uiComponents.ts) 的 `UI_COMPONENTS` 注册了 62 个构建器，含图示之后新增的 `Steps`。见[自适应网格与检查报告](./examples/ui-grid-dialog.ts)和[弹窗示例](./examples/ui-flex-dialog.ts)。[uiView.ts](../src/shared/ui/contracts/uiView.ts) 定义只读展示树，[uiComposition.ts](../src/shared/ui/contracts/uiComposition.ts) 将表单正文中的具名控件提取为字段，原位置保留插槽。实时控件和历史答案因此能沿用同一份布局。

### 进度面板的更新与恢复

[Steps](../src/shared/ui/components/feedback/steps.ts) 从阶段快照生成序号、连接线和有序列表。展示结果、交互表单与历史共用渲染器。[浏览器适配器](../src/platform/browser/ui/navigation.ts) 观察组件的内容宽度，测量阶段标签，并在下一帧修改排列方向。卸载时停止观察。

[InteractionForm](../src/platform/browser/ui/interactionForm.ts) 只在声明 `collapsible` 后把标题变为按钮。表单通过 `metaId` 将直接子项 Text 放入标题，通过 `summaryId` 保留 Inline 摘要。两者沿用布局树中的原始组件和更新绑定，摘要无需依赖步骤条。仅在两项均未指定时兼容旧版首项 Steps 的计数与折叠行为。折叠保留字段 DOM 和订阅。[会话输入视图](../src/features/conversations/browser/agentInputView.ts) 将当前 Webview 的折叠状态与字段草稿分开维护，交互结束时清理。历史展示最终组件树，不回放临时折叠状态。参见[实时更新与暂停示例](./examples/ui-workflow-progress.ts)。

### 组件契约如何生成声明

1. 在共享契约中定义属性和可用位置。普通容器通过 `groupSchemas(children)` 分别接入展示树与交互树，复用同一份属性及校验。Tabs、Trace 等组件保留各自的子项限制。
2. 在 `UI_COMPONENTS` 登记名称与说明。TypeScript 对照共享组件联合类型检查漏项和多余项。内核和内置界面从这份目录创建相同的同步构建器，构建节点时无需加载校验库。
3. [类型目录](../src/features/dextApi/domain/builtinTypeDefinitions.ts)从 Zod 规则读取字段、必填性、枚举、联合与数组，按名称引用递归子树。[签名生成器](../src/features/dextApi/domain/uiComponentTypes.ts)保留字段名、动作及嵌套返回值推导。数值范围、跨字段限制、节点数量等继续由运行时校验。
4. [契约测试](../test/builtinTypeDefinitions.test.ts)检查构建器和校验属性，[声明测试](../test/dextTypes.test.ts)编译脚本示例，[API 参考测试](../test/apiReference.test.ts)核对发布目录中的构建器与说明。

### 渲染与专用适配器

- [History](../src/webview/history.ts) 将图表入口与历史渲染打入同一个脚本，共用依赖。Mermaid 按需加载。[选择控件](../src/platform/browser/ui/selectField.ts)在首次展开时创建选项，后续打开复用节点。
- [UiRenderAdapter](../src/shared/ui/rendering/renderAdapter.ts) 提供元素创建接口。`MarkupAdapter` 还允许可信渲染器插入标记。[HTML 适配器](../src/shared/ui/rendering/htmlUiAdapter.ts) 转义字符串，[DOM 适配器](../src/platform/browser/ui/domUiAdapter.ts) 使用目标文档创建节点。
- [媒体组件](../src/platform/browser/ui/media.ts) 创建图片、视频和画布，处理临时视频地址、解码失败和取帧。[媒体加载](../src/platform/browser/markdownImages.ts) 与 [Canvas 绘制](../src/platform/browser/ui/canvas.ts) 按可见性工作。每张画布计一个组件，最多 512 个图形，图形数据仍计入请求字节数。
- [Editor](../src/webview/monacoEnvironment.ts) 将 `ui.Editor` 的 `mode`、`language`、行号、换行与高度映射到 Monaco。[引用编辑器](../src/webview/referenceEditor.ts) 负责文件引用和粘贴，[工作流编辑器](../src/webview/codeEditorField.ts) 返回原始文本。密码、搜索和数字字段沿用各自的原生输入控件。

- [Diff](../src/webview/monacoDiff.ts) 将 [Unified Diff](../src/shared/lib/unifiedDiff.ts) 按文件和变更块拆分，按需创建只读的 Monaco Diff Editor。左右行号从块头起算，省略的行只显示数量。历史页首次遇到 Diff 时加载组件库已有的 Monaco 资源。无法解析的补丁保留原文，复制输出也使用原始补丁。

## 3. 实时交互时序

脚本的 `UiRenderView` 和 `UiOpenView<T>` 共享 `UiView` 的实例 ID 和 `updateComponent`。运行期间，[DextLiveViews](../src/runner/dextLiveViews.ts) 按实例分发操作。结束时释放所有实例，历史记录只保存可序列化数据。

- `ui.render` 创建一个输出位置。[展示实例](../src/shared/ui/rendering/displayView.ts) 在更新组件或替换整棵树后校验完整快照，再更新原步骤和运行中的输出。切换回运行中的对话时，宿主重发每个位置的最新快照。
- `ui.open` 返回交互实例，支持事件、校验和主动关闭。`ui.show` 在支持实时交互的宿主中等待同一套交互实例的最终结果，旧宿主仍可通过单次表单协议提交。
- 进度面板等通过 `onEvent` 持续交互的 `ui.open` 视图可指定 `footer: []` 隐藏操作栏，由脚本调用 `view.close()` 结束。省略 `footer` 时仍提供默认操作。


[![ui.open 从打开、响应和局部更新到提交的时序](./images/dext-ui-interaction.svg)](./images/dext-ui-interaction.svg)

[组件更新](../src/shared/ui/components/liveComponents.ts)按 id 定位目标并复用创建时的校验规则。字段更新沿用字段协议，展示节点只复制目标和祖先。脚本传递属性差量，宿主仍向 Webview 发布带版本号的完整快照。[浏览器绑定](../src/platform/browser/ui/interactionComponents.ts)只替换内容变化的展示节点，按钮和导航在原节点上更新。未声明 id 的有状态组件在当前挂载期间保留本地绑定，整张表单重置时也能恢复初始状态。绑定随控件一起释放。历史回放不注册这些回调。MCP Assistant 使用同一套 updateComponent 控制主按钮。

图中第 5 至 8 步可以重复。下面两组标识分别用于跨进程通信和界面应答。

| 边界 | 关联方式 | 处理位置 |
| --- | --- | --- |
| Code 子进程与扩展宿主 | `runId`、`viewId` 关联运行和视图，`actionId` 关联一次回调 | [进程协议](../src/runner/dextProtocol.ts) 和 [DextLiveViews](../src/runner/dextLiveViews.ts) |
| 扩展宿主与侧栏 | `sessionId`、`turnId`、`requestId` 匹配等待中的请求，实时表单使用 `revision` 识别更新 | [侧栏消息分派](../src/app/sidebarProvider.ts)、[InteractionController](../src/features/conversations/host/interactionController.ts) 和 [UiInteractionBroker](../src/features/conversations/host/uiInteractionBroker.ts) |

[表格绑定](../src/platform/browser/ui/dataComponents.ts) 在浏览器中维护排序、页码与选择，只挂载当前页的数据行。宿主按当前组件定义核对行键、列名、文件路径和可用菜单动作。实时快照的 `componentUpdates` 按组件记录更新版本和最近一次显式设置 open 的版本，合并快照时保留展开操作的意图。这些版本不写入历史。浏览器发出排队事件前比较目标组件版本，丢弃已替换或重置的旧事件。宿主拒绝操作时，仅当请求仍在等待、处于空闲状态且版本匹配时才发布恢复快照，避免旧响应提前解锁新操作。

读取草稿、校验和聚焦使用带编号的临时查询。同一视图串行处理查询，在业务回调等待时仍可接收对应的 Webview 回执。查询在关闭和超时时释放。输入值不会作为查询结果写入历史。最终提交继续经过宿主独立校验。

[openLiveRequest](../src/shared/ui/rendering/liveUiRequest.ts) 校验字段和状态。执行异步动作时仍可取消。已结算请求会从等待集合中移除。[AgentInputView](../src/features/conversations/browser/agentInputView.ts) 和 [History](../src/features/conversations/presentation/historyRender.ts) 共用[应答摘要](../src/features/conversations/presentation/uiInteractionPresentation.ts)，回放不会再次触发工作流回调。

切换会话时，[侧栏](../src/webview/main.ts)会释放即将丢弃的交互控件及其编辑器、监听器。释放控件不会提交或取消等待中的请求。返回会话时可从非敏感草稿重建表单，无交互控件的会话仍可复用缓存。

`PasswordInput` 只在提交时交给调用脚本。表单排除密码草稿和联动事件，宿主过滤公开答案，[脚本内核](../src/runner/dextRuntime.mjs)还会在记录 `ui.show` 执行步骤前移除嵌套密码字段。脚本自行输出的字符串不在这项过滤范围内。

## 4. 界面接入与职责

[![六类 Webview 的宿主入口、共享能力和页面职责](./images/dext-ui-surfaces.svg)](./images/dext-ui-surfaces.svg)

[界面覆盖索引](./ui-foundation-coverage.zh-CN.md) 将 Webview 注册、页面实现、组件导入和回归夹具关联起来。[模块边界检查](../scripts/checkModuleBoundaries.mjs) 在 `npm run check:source` 和打包前检查常见的原生控件创建、静态标签与 Monaco 创建调用。该检查覆盖可静态识别的写法，动态拼接或间接调用仍需人工审查。

### Webview 样式的覆盖顺序

侧栏和历史页通过 [styles.css](../media/styles.css)、编辑器标签页通过 [editorTabs.css](../media/editorTabs.css) 引入 [ui.css](../media/ui.css)。共享样式在文件开头声明层序。普通声明按下表从上往下覆盖，只有同层规则才需要比较选择器优先级。

| 层 | 放置的规则 |
| --- | --- |
| `dext-base` | 主题变量、元素默认值、通用间距，以及随包发布的 Markdown 和 Codicon 默认样式 |
| `dext-components` | 按钮、表格、表单、Markdown 等组件的外观和布局 |
| `dext-pages` | 侧栏、历史页、资源页的布局及 [外观主题](../media/appearance.css) |
| `dext-states` | 跨组件的显隐、选中、焦点、全屏和高对比度状态 |

基础选择器用 `:where()` 包住只限定作用范围的部分，避免祖先选择器增加优先级。普通的未分层声明高于所有命名层，页面样式表末尾只保留直接覆盖宿主和 Monaco 动态样式的规则。

组件用原生 `hidden` 控制显隐。共享规则用 `display: none !important` 覆盖内联布局，保留浏览器对 `hidden="until-found"` 的处理。带 `!important` 的声明按相反的层序覆盖，因此 VS Code 的减少动态效果规则和图标库中的重要动画时长声明放在同一基础层。

用浏览器的 `checkVisibility()` 验证搜索命中、无匹配和清空查询后的显示结果。只读取 `hidden` 或 `innerText` 无法发现布局样式覆盖隐藏状态的问题。

### 动效如何跟随组件状态

参考 [Fluent 2 的动效原则](https://fluent2.microsoft.design/motion) 和 [Carbon 的日常交互动效](https://carbondesignsystem.com/elements/motion/overview/)，短反馈采用统一的时长和缓动，长任务每个区域保留一个循环提示。[ui.css](../media/ui.css) 的 `--dext-motion-*` 同时供组件和 UI Kit 的 Design Tokens 使用。工作流可提交共享契约支持的简写或结构化配置。`resolveMotion()` 在渲染时按组件和动作语义合并默认阶段，存储和补丁保留原始 JSON。旧脚本省略 `motion` 时，进度、步骤和加载提示采用默认行为，文字、徽标和卡片保持静态。

- CSS 根据活动表单或执行中的回合控制循环播放。历史、已关闭的表单、减少动态效果和强制颜色模式下，状态由文本和静态标记表达。
- [局部更新](../src/platform/browser/ui/interactionComponents.ts) 保留正在播放的节点。步骤标题、顺序或方向变化会重新测量。卡片只对真实的子组件变更调用浏览器的 Web Animations API，同一卡片的新反馈取代上一次反馈。
- 预览使用相同的表单和补丁校验。播放时间、动画对象和逐帧数据只存在于 Webview。复杂编排按需加载本地 Anime.js。普通动作的涟漪通过委托监听有效点击，在按钮伪元素上播放原生动画。主题令牌控制强度和节奏。

### 内部页面和脚本如何共用组件

| 入口 | 共享组件和交互 | 业务层保留的职责 |
|---|---|---|
| [Conversation](../src/features/conversations/browser/transcriptView.ts) | Tab、Toolbar、Button、Menu、Trace、Markdown、CodeBlock | 按会话标识复用标签，延迟加载回合正文，增量合并和复制过程记录，处理分支与重试 |
| [Composer](../src/webview/main.ts) | Editor、Toolbar、Menu、Button | 维护草稿、光标、引用和附件，决定可执行的命令和权限 |
| [Resources](../src/features/resources/presentation/resourceDocuments.ts) | Toolbar、SearchInput、图标按钮、Menu 和 API 参数 Table | 资源来源、路径、命令授权与编辑器导航 |
| [History](../src/features/conversations/host/historyEditorProvider.ts) | 搜索栏、操作按钮和反馈组件 | 首屏用 Loading 占位，样式和脚本就绪后一次显示搜索框和列表。组合宿主命中与本地筛选，按需加载回合。相同查询的命中内容不变时保留已展开的列表和焦点 |
| [Configure Agent](../src/webview/agentSettings.ts) | Dialog、Select、Input、字段联动和错误反馈 | 仅宿主发起设置请求并保存当前配置。侧栏不可用时回退到原生选择和输入框，取消不会触发回退 |
| [MCP Assistant](../src/webview/mcpAssistantView.ts) | Dialog、Disclosure、Trace、Textarea、CheckboxGroup、Editor 和动态按钮 | 生成、停止、发现与保存按请求标识匹配。大文本、工具清单和增量过程行通过[本地适配器](../src/platform/browser/ui/localContent.ts)挂载 |

静态页面使用[共享渲染函数](../src/shared/ui/components/pageControls.ts)，本地弹窗使用[浏览器适配器](../src/platform/browser/ui/dialogUi.ts)。原生属性和挂载回调保留在受信任的适配器中。工作流仍然只传递可序列化的组件树，不能注册宿主命令、传入 DOM 节点或指定挂载函数。

### 高频交互与局部更新

- [会话标签](../src/features/conversations/browser/conversationTabs.ts)按照会话 ID 保留标签和操作按钮。标题、活动状态和固定状态同步到现有节点。键盘选中的标签不会因为其他会话开始执行而被替换。
- [流式过程](../src/features/conversations/browser/agentTraceView.ts)按事件 ID 保存行节点和正文引用。同一帧的增量合并后再更新可见内容，折叠区域等展开时再渲染。长消息最后一次更新会解除节流。命令输出保留已完成的行，只更新变化的尾部。
- [输入编辑器](../src/webview/codeEditor.ts)按需挂载。Agent、Ask 和 Plan 使用 `ui.Editor` 的 `text` 模式，自动换行并隐藏行号。Code 和 UI Kit 示例使用同一组件的 `code` 模式，指定 TypeScript 高亮，显示行号并允许横向滚动。切换输入模式时，`editorOptions` 更新原实例，保留草稿和选区。只有会话适配器提供运行命令和工作区类型服务。
- `npm run check:ui:perf` 在长会话恢复和堆采样后，用鼠标激活主输入框，以浏览器原生输入测试 `beforeinput` 到 `input` 处理后微任务内同步布局的耗时。它再投递 4,500 条事件，检查焦点、草稿和执行按钮。这个指标不包含硬件输入延迟、宿主通信或屏幕绘制。

## Resources 组件库

[示例定义](../src/features/resources/presentation/uiGallery.ts) 用公开构建器组织示例，类型映射检查注册表覆盖范围。Webview 进入 UI Kit 后才加载 [编辑器入口](../src/webview/uiGallery.ts) 和样式。[组件库页面](../src/features/resources/browser/uiGallery.ts) 通过 `composeUiForm`、`InteractionForm` 和 `InteractionDialog` 复用工作流的校验与渲染路径。代码编辑只更新当前示例。`parseGalleryCode` 用 Acorn 读取示例中的组件调用与字面量，保留上一次有效预览，页面退出时清理控件和媒体引用。

复制或插入时，[Resources 宿主](../src/features/resources/host/resourceBrowserProvider.ts) 确认当前页面为 UI Kit，重新解析并校验编辑后的源码。复制保留完整代码，插入时另提供去掉导入语句的片段。预览表单答案、临时文件与脚本执行权限不参与这条消息路径。

继续阅读 [脚本 UI API 与使用示例](./ui-framework.zh-CN.md) 和 [内部组件目录](./ui-foundation-components.zh-CN.md)。

## 动效

`ui.motion()` 在 Code 内核本地创建不可变定义，`build()` 只输出普通数据。共享契约按组件校验，`motionAttributes()` 统一生成 DOM 和 HTML 使用的属性。Webview 从本地按需加载 Anime.js，按元素和效果管理任务，卸载、替换或禁用时清理。历史只恢复最终状态。

`workspaceHandbook()` 从 `MOTION` 和 `MOTION_LIMITS` 生成能力表与参数参考，从 `galleryExample()` 注入声明式示例。含变量、派生和连续更新的示例只在 Code 运行。`bundledUiGuide()` 将工作区跨页链接转换为内置指南的页内链接。
