# Dext 界面覆盖索引

迁移从 `acba6bd` 的注册和渲染路径开始。按命令、Webview 类型或子界面查找当前实现、组件或宿主调用及回归夹具。`test/uiFoundationCoverage.test.ts` 从注册源码核对入口，并检查表中的导入和原生调用。

基础部件的属性、状态、渲染介质及宿主约定见[通用 UI 组件目录](./ui-foundation-components.zh-CN.md)。

## 注册入口

| 入口 | Webview 类型 | 注册调用 | 实现 | 组件或宿主调用 | 回归夹具 |
| --- | --- | --- | --- | --- | --- |
| `dext.focus` / `dext.newConversation` / 侧栏视图贡献 | `dext.sidebar` | `registerWebviewViewProvider(DextSidebarProvider.viewType)` | `src/extension.ts#registerWebviewViewProvider` `src/app/sidebarProvider.ts#DextSidebarProvider` `src/webview/main.ts` | `src/app/sidebarProvider.ts` → `src/shared/ui/components/layout/layoutComponents.ts#Stack` | `test/sidebarLayout.test.ts` `scripts/checkConversationTabsUi.mjs` |
| `dext.openHistory` | `dext.history` | `createWebviewPanel(DextHistoryPanel.viewType)` | `src/extension.ts#dext.openHistory` `src/features/conversations/host/historyEditorProvider.ts#showInActiveEditor` `src/features/conversations/presentation/historyRender.ts` | `src/features/conversations/host/historyEditorProvider.ts` → `src/shared/ui/components/layout/layoutComponents.ts#Stack` | `test/historyEditorProvider.test.ts` `test/historyRender.test.ts` |
| `dext.viewResources`，列表与详情复用编辑器标签 | `dext.globalResources` | `createWebviewPanel(descriptor.viewType)` | `src/extension.ts#dext.viewResources` `src/platform/editor-tabs/editorTabManager.ts#createWebviewPanel` `src/features/resources/host/resourceBrowserProvider.ts#ResourceBrowserProvider` | `src/features/resources/presentation/globalResourcesPanel.ts` → `src/features/resources/presentation/resourceDocuments.ts#renderResourceList` | `test/editorTabManager.test.ts` `test/resourceEditorProvider.test.ts` `scripts/checkEditorTabsUi.mjs` |
| 编辑器重载后恢复 Resources 标签 | `dext.globalResources` | `registerWebviewPanelSerializer(EDITOR_TAB_VIEW_TYPES.globalResources)` | `src/extension.ts#registerWebviewPanelSerializer` `src/platform/editor-tabs/editorTabSerializer.ts` `src/features/resources/host/resourceBrowserProvider.ts` | `src/extension.ts` → `src/platform/editor-tabs/editorTabSerializer.ts#EditorTabRestorer` | `test/editorTabSerializer.test.ts` `test/resourceEditorProvider.test.ts` |
| 从附件或文件引用打开标注，按附件复用面板 | `dext.imageAnnotator` | `createWebviewPanel("dext.imageAnnotator")` | `src/app/sidebarProvider.ts` `src/features/conversations/host/imageAnnotatorPanel.ts#ImageAnnotatorPanel` | `src/app/sidebarProvider.ts` → `src/features/conversations/host/imageAnnotatorPanel.ts#ImageAnnotatorPanel` | `test/imageAnnotatorPanel.test.ts` `test/openImageReference.test.ts` |
| Agent 视频取帧，由运行时通过桥接打开 | `dext.videoFrames` | `createWebviewPanel("dext.videoFrames")` | `src/app/application.ts#FramesBridge` `src/features/agents/host/components/framesBridge.ts#FramesBridge` `src/features/conversations/host/videoFrames.ts#createWebviewPanel` | `src/app/application.ts` → `src/features/agents/host/components/framesBridge.ts#FramesBridge` | `test/framesBridge.test.ts` `test/framesMcp.test.ts` |

## 子界面与专用宿主

| 界面 | 入口或分支 | 实现 | 组件或宿主调用 | 回归夹具 |
| --- | --- | --- | --- | --- |
| Resources 组件库 | `dext.viewResources` | `src/features/resources/host/resourceBrowserProvider.ts` `src/features/resources/presentation/uiGallery.ts` | `src/features/resources/browser/uiGallery.ts` → `src/platform/browser/ui/interactionForm.ts#InteractionForm` | `test/uiGallery.test.ts` `test/apiPanel.test.ts` `scripts/checkEditorTabsUi.mjs` |
| 侧栏外壳、标签、会话切换 | `dext.sidebar` | `src/app/sidebarProvider.ts#DextSidebarProvider` `src/features/conversations/browser/conversationTabs.ts#renderConversationTabs` `src/webview/main.ts` | `src/features/conversations/browser/conversationTabs.ts` → `src/shared/ui/components/navigation/navigationComponents.ts#renderTab` | `test/sidebarLayout.test.ts` `test/conversationTabOrder.test.ts` `scripts/checkConversationTabsUi.mjs` |
| 网格、区块与受限高度 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/layout/layoutComponents.ts#Grid` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 列表、文件树和只读日志 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/content/contentComponents.ts#FileTree` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 分页与浮层 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/navigation/navigationComponents.ts#Pagination` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 消息与加载占位 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/feedback/feedbackComponents.ts#Toast` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 自适应布局和工具栏 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/layout/layoutComponents.ts#Flex` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 标签页与面板 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/navigation/navigationComponents.ts#Tabs` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 表格和提示 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/content/contentComponents.ts#Table` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 确定与不定进度 | `dext.sidebar` / `dext.history` | `src/shared/ui/rendering/uiViewPresentation.ts` | `src/shared/ui/rendering/uiViewPresentation.ts` → `src/shared/ui/components/feedback/feedbackComponents.ts#Progress` | `test/uiComposition.test.ts` `scripts/checkInteractionUi.mjs` |
| 回合耗时与 Token 详情 | `dext.sidebar` / `dext.history` | `src/features/conversations/presentation/turnMetrics.ts` | `src/features/conversations/presentation/turnMetrics.ts` → `src/shared/ui/components/content/disclosure.ts#Disclosure` | `test/historyRender.test.ts` |
| Composer 和引用编辑器 | `dext.sidebar` | `src/webview/referenceEditor.ts` | `src/webview/referenceEditor.ts` → `src/webview/monacoEnvironment.ts#Editor` | `scripts/checkMonacoInputUi.mjs` |
| 交互表单代码字段 | `dext.sidebar` | `src/webview/codeEditorField.ts` | `src/webview/codeEditorField.ts` → `src/webview/monacoEnvironment.ts#Editor` | `scripts/checkInteractionUi.mjs` |
| UI Kit 示例编辑器 | `dext.viewResources` | `src/features/resources/browser/uiGallery.ts` | `src/webview/uiGallery.ts` → `src/webview/monacoEnvironment.ts#Editor` | `scripts/checkEditorTabsUi.mjs` |
| Markdown、本地图片和视频 | `dext.sidebar` / `dext.history` | `src/platform/browser/markdownImages.ts` | `src/platform/browser/markdownImages.ts` → `src/platform/browser/ui/media.ts#loadLocalVideo` | `test/dextHost.test.ts` |
| 声明式绘图 | `dext.sidebar` / `dext.history` | `src/platform/browser/ui/canvas.ts` | `src/platform/browser/ui/canvas.ts` → `src/platform/browser/ui/media.ts#createCanvas` | `test/uiComposition.test.ts` `test/dextHost.test.ts` |
| 图片识别画布 | `dext.imageAnnotator` | `src/features/conversations/browser/imageAnnotator.ts` | `src/features/conversations/browser/imageAnnotator.ts` → `src/platform/browser/ui/media.ts#scaledCanvas` | `scripts/checkImageAnnotatorUi.mjs` |
| 标注导出帧 | `dext.imageAnnotator` | `src/features/conversations/browser/videoAnnotator.ts` | `src/features/conversations/browser/videoAnnotator.ts` → `src/platform/browser/ui/media.ts#captureFrame` | `scripts/checkImageAnnotatorUi.mjs` |
| 独立取帧 | `dext.videoFrames` | `src/features/conversations/browser/videoFramesPage.ts` | `src/features/conversations/browser/videoFramesPage.ts` → `src/platform/browser/ui/media.ts#captureFrame` | `scripts/checkImageAnnotatorUi.mjs` |
| 输入与脚本编辑器的配置 | `dext.sidebar` | `src/webview/codeEditor.ts#composerSettings` `src/webview/codeEditorField.ts#createMonacoField` | `src/webview/codeEditor.ts` → `src/webview/monacoEnvironment.ts#editorOptions` | `scripts/checkComposerLayoutUi.mjs` `scripts/checkUiPerformance.mjs` |
| 会话回合工具栏 | `dext.sidebar` | `src/features/conversations/browser/transcriptView.ts#footerActions` | `src/features/conversations/browser/transcriptView.ts` → `src/shared/ui/components/pageControls.ts#renderToolbar` | `scripts/checkStructuredOutputUi.mjs` `test/sidebarLayout.test.ts` |
| Composer 编辑、附件、折叠与排队 | `dext.sidebar` | `src/webview/codeEditor.ts#DextCodeEditor` `src/webview/imageAttachments.ts` `src/features/conversations/browser/queuedTurn.ts` `src/platform/browser/fileDrop.ts` | `src/webview/main.ts` → `src/webview/codeEditor.ts#DextCodeEditor` | `scripts/checkComposerLayoutUi.mjs` `scripts/checkComposerImeUi.mjs` `scripts/checkMonacoInputUi.mjs` `test/codeEditorFileDrop.test.ts` `test/queuedTurn.test.ts` |
| Composer 模式、Skills、Permission、Agent、Model 与溢出菜单 | `dext.sidebar` | `src/webview/main.ts#positionModelSubmenu` `src/features/conversations/browser/composerMenu.ts` `src/features/conversations/browser/composerOverflow.ts` | `src/features/conversations/browser/composerMenu.ts` → `src/shared/ui/components/pageControls.ts#renderMenuAction` | `scripts/checkComposerLayoutUi.mjs` `scripts/checkResourceUi.mjs` |
| Plan、资源工具栏与创建表单 | `dext.sidebar` | `src/features/conversations/browser/planControls.ts#renderPlanToolbar` `src/webview/main.ts#renderResourceToolbar` `src/features/resources/presentation/resourceCreateForm.ts#resourceCreateForm` | `src/app/sidebarProvider.ts` → `src/shared/ui/components/pageControls.ts#renderToolbar` | `test/planCodeApiSave.test.ts` `test/resourceConversation.test.ts` `scripts/checkResourceUi.mjs` |
| Plan Todo 与验收 | `dext.sidebar` / `dext.history` | `src/features/conversations/browser/agentTodoView.ts` `src/features/conversations/presentation/agentTodoPresentation.ts` | `src/features/conversations/presentation/agentTodoPresentation.ts` → `src/shared/ui/components/feedback/feedbackComponents.ts#renderFeedback` | `test/agentTodos.test.ts` `test/planTurnHydration.test.ts` `scripts/checkStructuredOutputUi.mjs` |
| Process 消息、工具分组和终端 | `dext.sidebar` / `dext.history` | `src/features/conversations/browser/agentTraceView.ts#AgentTraceView` `src/features/conversations/presentation/historyRender.ts#processRows` `src/features/conversations/presentation/processComponents.ts#renderToolCommand` | `src/features/conversations/presentation/processComponents.ts` → `src/shared/ui/components/content/traceComponents.ts#renderTraceNode` | `test/turnComponents.test.ts` `test/historyRender.test.ts` `scripts/checkStructuredOutputUi.mjs` `scripts/checkAgentStreamMemoryUi.mjs` |
| 回合、流式结果、JSON、复制、文件变更和恢复 | `dext.sidebar` / `dext.history` | `src/features/conversations/browser/transcriptView.ts#TranscriptView` `src/features/conversations/presentation/turnComponents.ts#renderTurnResult` `src/features/conversations/presentation/turnComponents.ts#renderTurnHeader` `src/features/conversations/presentation/turnComponents.ts#renderTurnSteps` | `src/features/conversations/presentation/turnComponents.ts` → `src/shared/ui/components/content/contentComponents.ts#CodeBlock` | `test/turnComponents.test.ts` `test/historyRender.test.ts` `scripts/checkConversationScrollUi.mjs` `scripts/checkStreamJumpUi.mjs` `scripts/checkPatchApplicationUi.mjs` |
| Agent 应答、工作流表单和旧权限请求 | `dext.sidebar` / `dext.history` 摘要 | `src/features/conversations/browser/agentInputView.ts#AgentInputView` `src/platform/browser/ui/interactionForm.ts` `src/platform/browser/ui/interactionDialog.ts` `src/app/sidebarProvider.ts#uiResponse` | `src/platform/browser/ui/interactionDialog.ts` → `src/shared/ui/components/overlay/dialog.ts#Dialog` | `test/uiForm.test.ts` `test/uiInteractionBroker.test.ts` `test/conversationProtocol.test.ts` `scripts/checkInteractionUi.mjs` `scripts/checkQuestionVisibilityUi.mjs` |
| Agent 设置 | `dext.configureAgent` → `dext.sidebar` | `src/extension.ts#dext.configureAgent` `src/app/sidebarProvider.ts#editAgentSettings` `src/webview/agentSettings.ts` | `src/webview/main.ts` → `src/webview/agentSettings.ts#editAgentSettings` | `test/uiFoundationCoverage.test.ts` `scripts/checkInteractionUi.mjs` |
| MCP Assistant 生成、准备与保存 | `dext.addMcp` → `dext.sidebar` | `src/webview/mcpAssistantView.ts#McpAssistantView` `src/app/sidebarProvider.ts#generateMcp` `src/app/sidebarProvider.ts#prepareMcp` `src/app/sidebarProvider.ts#createMcp` | `src/webview/mcpAssistantView.ts` → `src/platform/browser/ui/localContent.ts#localChoices` | `test/uiFoundationCoverage.test.ts` `test/sidebarLayout.test.ts` `scripts/checkInteractionUi.mjs` `scripts/checkResourceUi.mjs` |
| History 搜索命中和翻页 | `dext.history` | `src/webview/history.ts#historyMatches` | `src/webview/history.ts` → `src/shared/ui/components/pageControls.ts#renderUiButton` | `test/historyEditorProvider.test.ts` `scripts/checkStructuredOutputUi.mjs` |
| History 搜索、懒载和回合动作 | `dext.openHistory` → `dext.history` | `src/features/conversations/host/historyEditorProvider.ts#DextHistoryPanel` `src/features/conversations/presentation/historyRender.ts` `src/extension.ts#dext.history.continueConversation` | `src/features/conversations/presentation/historyRender.ts` → `src/shared/ui/components/content/disclosure.ts#Disclosure` | `test/historyEditorProvider.test.ts` `test/historyRender.test.ts` |
| Resources 列表，Project / Global / Dext 与 Skill pack | `dext.viewResources` → `dext.globalResources` | `src/features/resources/host/resourceBrowserProvider.ts#showList` `src/features/resources/presentation/globalResourcesPanel.ts` `src/platform/editor-tabs/editorTabHtml.ts` | `src/features/resources/presentation/resourceDocuments.ts` → `src/shared/ui/components/navigation/navigationComponents.ts#Navigation` | `test/globalResourcesPanel.test.ts` `test/resourceEditorProvider.test.ts` `test/editorTabSerializer.test.ts` `scripts/checkEditorTabsUi.mjs` |
| 资源详情与失效资源的恢复分支 | `dext.globalResources` 详情 | `src/features/resources/host/resourceBrowserProvider.ts#showDetail` `src/features/resources/presentation/resourceDocuments.ts#renderResourceDefinition` `src/features/resources/presentation/resourceDocuments.ts#renderResourceError` | `src/features/resources/presentation/resourceDocuments.ts` → `src/shared/ui/components/layout/layoutComponents.ts#Section` | `test/resourceDocuments.test.ts` `test/resourceEditorProvider.test.ts` `scripts/checkEditorTabsUi.mjs` |
| Dext API、类型及 Node／JavaScript Reference | `dext.globalResources` Dext 列表与详情 | `src/features/resources/presentation/apiPanel.ts` `src/features/resources/presentation/resourceDocuments.ts#referenceMembers` `src/features/dextApi/host/apiReference.ts` | `src/features/resources/presentation/resourceDocuments.ts` → `src/shared/ui/components/content/contentComponents.ts#DefinitionList` | `test/apiPanel.test.ts` `test/apiReference.test.ts` `scripts/checkEditorTabsUi.mjs` |
| 图片与视频共用标记、序号、备注和删除 | `dext.imageAnnotator` | `src/features/conversations/browser/annotationComponents.ts#annotationMarks` `src/features/conversations/browser/annotationComponents.ts#annotationRow` | `src/features/conversations/browser/annotationComponents.ts` → `src/shared/ui/components/pageControls.ts#renderTextControl` | `scripts/checkImageAnnotatorUi.mjs` |
| 图像标注、图像和画布 | `dext.imageAnnotator` 图像分支 | `src/features/conversations/host/imageAnnotatorPanel.ts#imageAnnotator.js` `src/features/conversations/browser/imageAnnotatorPage.ts` `src/features/conversations/browser/imageAnnotator.ts` | `src/features/conversations/browser/imageAnnotatorPage.ts` → `src/features/conversations/browser/imageAnnotator.ts#ImageAnnotator` | `test/imageAnnotation.test.ts` `test/imageAnnotatorPanel.test.ts` `scripts/checkImageAnnotatorUi.mjs` |
| 视频标注、播放器、时间轴与帧导出 | `dext.imageAnnotator` 视频分支 | `src/features/conversations/host/imageAnnotatorPanel.ts#videoAnnotator.js` `src/features/conversations/browser/videoAnnotatorPage.ts` `src/features/conversations/browser/videoAnnotator.ts` `src/features/conversations/host/videoPlayback.ts` | `src/features/conversations/browser/videoAnnotatorPage.ts` → `src/features/conversations/browser/videoAnnotator.ts#VideoAnnotator` | `test/imageAnnotatorPanel.test.ts` `test/videoAnnotation.test.ts` `test/videoPlayback.test.ts` `scripts/checkImageAnnotatorUi.mjs` |
| 视频取帧、顺序与独立面板生命周期 | `dext.videoFrames` | `src/features/conversations/host/videoFrames.ts#VideoFrames` `src/features/conversations/browser/videoFramesPage.ts` `src/features/agents/host/components/framesBridge.ts` | `src/app/application.ts` → `src/features/conversations/host/videoFrames.ts#VideoFrames` | `test/framesBridge.test.ts` `test/framesMcp.test.ts` `test/videoPlayback.test.ts` |
| Markdown 代码复制 | `dext.sidebar` / `dext.history` | `src/shared/lib/markdownCopy.ts#markdownCodeCopy` | `src/shared/lib/markdownCopy.ts` → `src/shared/ui/components/layout/layoutComponents.ts#Toolbar` | `test/turnComponents.test.ts` `scripts/checkStructuredOutputUi.mjs` |
| Markdown/Mermaid 与 API 执行流程 | `dext.sidebar` / `dext.history` / `dext.globalResources` | `src/platform/browser/markdownDiagrams.ts` `src/webview/diagrams.ts` `src/features/resources/browser/apiFlow.ts` | `src/webview/diagrams.ts` → `src/platform/browser/markdownDiagrams.ts#renderMarkdownDiagrams` | `scripts/checkStructuredOutputUi.mjs` `scripts/checkEditorTabsUi.mjs` `scripts/assertWebviewAssets.mjs` |
| 原生菜单、通知、QuickPick 和 InputBox | Workbench 视图、编辑器、资源与 Webview 上下文菜单 | `package.json#view/title` `package.json#editor/title` `package.json#webview/context` `src/extension.ts#showInputBox` `src/extension.ts#showInformationMessage` `src/app/sidebarProvider.ts#showQuickPick` | `src/app/sidebarProvider.ts#showQuickPick` `src/extension.ts#showInputBox` `src/extension.ts#showWarningMessage` `package.json#webview/context` | `test/packageManifest.test.ts` `test/historyEditorProvider.test.ts` `test/webviewProtocol.test.ts` |
| Diff、编辑器选择、文件与剪贴板 | `dext.history.openTurnDiff` / `dext.openResourceSource` / `dext.addSelectionToChat` / `dext.copySelectionWithContext` | `src/extension.ts#dext.history.openTurnDiff` `src/extension.ts#dext.copySelectionWithContext` `src/platform/vscode/selectionActions.ts#DextSelectionActions` `src/platform/vscode/contextHost.ts#showTextDocument` `src/platform/vscode/clipboardFiles.ts` | `src/extension.ts#vscode.changes` `src/platform/vscode/contextHost.ts#showTextDocument` `src/platform/vscode/selectionActions.ts#DextSelectionActions` `src/app/sidebarProvider.ts#vscode.env.clipboard.writeText` | `test/vscodeSelectionActions.test.ts` `test/vscodePatchHost.test.ts` `test/vscodeClipboardFiles.test.ts` `test/historyEditorProvider.test.ts` |
| Dext Input 输出通道 | 侧栏的输入诊断 | `src/app/sidebarProvider.ts#createOutputChannel` `src/app/sidebarProvider.ts#Dext Input` | `src/app/sidebarProvider.ts#createOutputChannel` `src/app/sidebarProvider.ts#composerLog.appendLine` | `test/sidebarComposerTypes.test.ts` `test/sidebarInputNotifications.test.ts` |

## 会话迁移前的行为

- Composer 模式菜单按 Agent、Ask、Plan、Code 排列。宿主确认选择后，Plan 显示 Send，Code 显示 Run。模型子菜单在侧栏可用范围内依次尝试右侧、左侧和上方，并通过 Escape 恢复焦点。参见 `scripts/checkComposerLayoutUi.mjs`。
- IME 合成保留当前草稿和引用，合成期间不发送。编辑器接收文件拖放并在落点插入引用。参见 `scripts/checkComposerImeUi.mjs` 和 `test/codeEditorFileDrop.test.ts`。
- 标签各自保有草稿，滚动跟随和停留由阅读位置决定。流式更新保留已展开的 Process 节点和焦点。参见 `scripts/checkConversationTabsUi.mjs`、`scripts/checkConversationScrollUi.mjs` 和 `scripts/checkStructuredOutputUi.mjs`。
- 只读显示和 `stdout` 保留声明顺序，JSON 复制保留原始 CRLF。失败或停止的回合在实时侧栏和重开时都先显示已产生的输出。参见 `scripts/checkStructuredOutputUi.mjs`。
- 工作流表单沿用 `uiResponse`，一次提交携带原有 `sessionId`、`turnId`、`requestId`、答案和动作。参见 `scripts/checkQuestionVisibilityUi.mjs`。

`6280d78` 移除了原先接入文件建议的 `registerMonacoLanguage` 调用。迁移后，聊天占位文字也移除了 `@ for files`。`scripts/checkMonacoInputUi.mjs` 核对键入 `@` 和主动补全都不弹出文件候选，Enter 仍发送，手写路径仍生成引用。

## 独立面板与 MCP Assistant 迁移前的行为

- History 初始列表按会话展示记录，展开时才请求回合明细。搜索合并列表中可见的文本命中和宿主返回的回复命中。参见 `test/historyEditorProvider.test.ts`。
- Resources 恢复时使用原标签 key。序列化器和主动恢复同时命中时复用一个标签，已失效的资源仍可用原 key 打开错误页。浏览器中分类沿用原生披露，搜索保留输入焦点。参见 `test/editorTabSerializer.test.ts` 和 `scripts/checkEditorTabsUi.mjs`。
- 新建 API、规则或描述生成的 Skill 后直接打开主文件。修改时使用 VS Code 差异视图，应用或丢弃后保留原会话。参见 `test/resourceConversation.test.ts`。
- 图像标注保留缩放、滚动、图层开关、标注编号和备注焦点，重新打开可读回已保存标注。视频标注按时间保存标记，浏览器夹具模拟解码失败与宿主转换失败，验证错误文案和停用的播放与时间轴。参见 `test/imageAnnotatorPanel.test.ts` 和 `scripts/checkImageAnnotatorUi.mjs`。
- 帧提取面板保留原编辑器焦点。收到捕获结果时保留页面返回的帧顺序，收到明确的解码错误时将错误返回调用方并关闭面板。参见 `test/framesBridge.test.ts`。
- MCP Assistant 的生成进度和草稿携带原请求 ID，停止仅中止匹配的生成，复核结果携带对应请求 ID，保存转发选中的工具和指定作用域。参见 `test/uiFoundationCoverage.test.ts`。

## 已验证的可见变化

- 侧栏 HTML 使用 `Stack`、`Toolbar`、`TabList`、`Tab`、`Menu`、`Alert` 和 `Badge`。会话标签的选择与关闭／取消固定动作由同级按钮承担，保留原有标签容器、拖放和焦点管理。Composer 的 Monaco 编辑器仍由 `DextCodeEditor` 创建和管理。参见 `scripts/checkConversationTabsUi.mjs`、`scripts/checkComposerLayoutUi.mjs`、`scripts/checkMonacoInputUi.mjs` 和 `scripts/checkResourceUi.mjs`。
- 会话回合的原生披露和运行标志接入 `Disclosure`、`Spinner`。侧栏和 History 通过 `renderInteractionAnswer` 生成同一份只读应答卡片，统一显示选项、自定义回答和表单操作，并隐藏保密答案。工具审批使用 `ui.show`，已提交的权限请求可回放为只读摘要。会话和资源草稿的本地确认通过 `src/platform/browser/ui/dialogUi.ts` 复用工作流的表单和弹窗，由 `scripts/checkConversationTabsUi.mjs` 验证丢弃草稿的确认与取消。MCP Assistant 用 `ui.open` 在本地打开共享弹窗，更新进度和操作，按请求 ID 隔离生成、发现与保存。参见 `scripts/checkStructuredOutputUi.mjs`、`scripts/checkInteractionUi.mjs` 和 `test/uiFoundationCoverage.test.ts`。
- History 与 Resources 使用共享 `ui.Toolbar`、`ui.SearchInput`、`ui.Button` 和 `ui.Empty`，资源新建和 API 参数分别使用 `ui.Menu` 和 `ui.Table`，会话和资源分组使用 `Disclosure`。资源详情通过 `resourceSource` 渲染源码，修改已有资源时使用 VS Code 差异编辑器。资源作用域按钮现在向辅助技术报告当前选中项，恢复与筛选仍由原宿主负责。参见 `test/historyEditorProvider.test.ts`、`test/uiFoundationCoverage.test.ts` 和 `scripts/checkEditorTabsUi.mjs`。
- 图像与视频标注使用共享工具栏、按钮、备注、编号、空态和错误提示。媒体组件统一管理解码资源、画布和帧导出，各页面管理图层、计时和顺序，视频帧提取仍使用独立 Webview。浏览器夹具验证图像关页释放与解码失败后的 URL 释放，宿主夹具验证帧顺序、转发错误及面板关闭。参见 `scripts/checkImageAnnotatorUi.mjs` 和 `test/framesBridge.test.ts`。
- Resources 的 `ui.render` 详情增加示例。在窄编辑器标签中，导航容器允许换行，源码示例在自身代码块内滚动。对应 `dext-ui-foundation` 的主题与布局场景及 `script-view-output` 的 API Reference 场景。由 `scripts/checkEditorTabsUi.mjs` 从正常列表入口验证。
- 脚本输出原先只能平铺普通内容及嵌套 Trace，现在可以组合分区、横排换行、反馈色调和显式空态。原有根节点顺序和回放继续可用。Resources 的 `ui.render` 详情同时列出 43 种公开根节点、Tabs 专用的 Tab 子节点及 Canvas 图形类型、子项约束、默认值和组合示例。对应 `script-view-output` 的公开报告与类型场景，见 `test/apiReference.test.ts`、`test/runtime.test.ts` 和 `test/dextHost.test.ts`。

## 全量验证

在 Node.js 22 上运行 `npm run check`，验证模块边界、lint、类型、测试、发布声明、API Reference 和 Webview 资产。`npm run test:host` 在独立 VS Code 窗口中检查媒体播放、画布像素、代码字段和资源释放。

`scripts/checkModuleBoundaries.mjs` 在扫描 `src/` 时检查常见的直接创建调用和静态 HTML 标签。表单控件、弹窗、披露控件、图片、视频、画布和 Monaco 编辑器各自有指定实现。动态拼接标签和间接调用仍需代码审查。普通布局、语法高亮、图表和 VS Code 原生界面由各自的渲染层负责。

## 浏览器回归

使用 Edge 157 执行构建后的 Webview 夹具。对照上面的迁移基线，验证下列路径。

| 命令 | 验证结果 |
| --- | --- |
| `npm run check:ui` | 通过。Composer 菜单右、左、上三向定位及回焦，回合滚动跟随和问答层级，Resources 详情及搜索，图像标注缩放、编号和备注焦点，视频解码失败与资源释放均符合基线。使用生成的 API Reference，在 320px 高对比度视口用 Enter 打开 `UiInline` 类型，核对默认值及示例代码块滚动。 |
| `npm run check:ui:conversations` | 通过。会话标签重排、草稿和焦点，Process 原生披露，760／480／320px 输出，旧 JSON 与新报告回放、原文复制、流程顺序、侧栏与 History 验收状态、表单取消和补丁结果均通过。 |
| `node scripts/checkResourceUi.mjs` | 通过。320px 浅色、深色和高对比度主题中的资源工具栏、差异查看、应用、撤销、失败重试和标签隔离通过。 |
| `node scripts/checkComposerImeUi.mjs` | 通过。IME 合成及取消、引用延后写入、光标位置、多光标和撤销／重做通过。 |
| 工作流媒体和 Monaco 表单 | test/extensionHost.ts 验证本地图片、视频播放、画布像素、代码字段提交和关闭释放。test/dextHost.test.ts 验证示例经过内核和宿主返回编辑结果。 |
| node scripts/checkMonacoAuditUi.mjs | 验证查找框拥有剪贴板事件，焦点移走后延迟文本粘贴失效。已纳入 check:ui。 |
| `node scripts/checkMonacoInputUi.mjs` | 通过。聊天模式键入 `@` 或主动补全均无文件候选，Enter／Shift+Enter、手写路径、拖放、粘贴和引用样式通过。 |

截图位于 `.tmp-tb/editor-tabs-ui`、`.tmp-tb/interaction-ui`、`.tmp-tb/resource-ui` 和 `.tmp-tb/monaco-ref-lab`。真实 VS Code 中的主题、原生焦点、媒体编解码和完整工作流仍需在扩展宿主中验收。

## 性能回归

运行 `npm run check:ui:perf` 检查构建后的主界面与 History 脚本体积、重复模块、下拉选项首次创建时机、会话渲染、弹窗与下拉打开、4500 次流式更新和回收后的 JS 堆。`npm run check:ui` 也会执行该检查。浏览器夹具记录脚本和布局耗时，无法代表扩展宿主通信、磁盘读取或实际屏幕绘制时间。

`npm run check:perf` 依次运行浏览器基准和隔离的 VS Code 扩展宿主基准。`npm run check` 与 VSIX 打包都会执行。单独复测前先运行 `npm run build`。宿主检查使用临时工作区、用户配置和本地固定响应的 Agent 与 MCP，Linux CI 通过 Xvfb 启动 VS Code。

| 宿主场景 | 计时范围 | 回归门槛 |
| --- | --- | --- |
| 粘贴 PNG | 实际 Webview 派发粘贴事件，经过宿主写盘、保留策略、回执，到可见缩略图解码完成。280 个会话约 231 MiB，分别测未满和每次写入均超过 200 个附件的状态 | 每个状态各 5 次，约 86 KiB 图中位数 < 800 ms，约 3.2 MiB 图 < 1500 ms |
| 切换长会话 | 交替点击两个各有 400 轮的标签，等待目标末轮出现和下一帧 | 20 次 P95 < 500 ms |
| Agent 首次可见输出 | 发送按钮点击到首次可见的固定回复，包含会话调度、通信和 Webview 更新 | 5 次 P95 < 1000 ms |
| 扩展激活 / 宿主峰值内存 | 单次实际 activate 调用 / 测试宿主进程生命周期的 RSS 高水位 | < 3000 ms / < 1024 MiB |
| Code / stdio MCP | 新子进程第一次执行和同一进程的下一次执行 | 各 5 次，Code 中位数 < 1500 / 150 ms，MCP < 1000 / 50 ms |
| Skill 发现 | 临时工作区发现并列出 40 个 Skill | 5 次中位数 < 1200 ms |

浏览器基准另外约束 Monaco 单字符输入到同步布局的中位耗时 < 12 ms。P95 采用最近秩。附件对照使用生成的 PNG 和磁盘历史，真实系统剪贴板取图、远端模型推理、网络等待与操作系统屏幕合成需分别测量。
