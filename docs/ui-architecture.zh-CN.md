# Dext UI 架构图

2026 年 12 月 24 日工作区快照。点击任一张图可打开矢量原图。

## 1. 从入口到渲染

[![内置页面与工作流如何共享组件、HTML 和 DOM 适配器](./images/dext-ui-overview.svg)](./images/dext-ui-overview.svg)

**共享发生在组件实现和渲染接口上。** 内置页面可以直接调用部件，可以使用与脚本相同的声明式构建器，也可以将两者组合。公开的 `ui` API 只暴露允许工作流描述的节点和操作。

| 想追踪的调用 | 入口 | 后续路径 |
| --- | --- | --- |
| 工作流输出报告 | [ui.render](../src/runner/dextRuntime.mjs) | [DextRuntime](../src/features/workflow/host/runtime.ts) 生成展示结果，[renderTurnResult](../src/features/conversations/presentation/turnComponents.ts) 调用 [renderUiView](../src/shared/lib/ui/uiViewPresentation.ts) |
| 工作流收集一次输入 | [ui.show](../src/runner/dextRuntime.mjs) | [showUi](../src/shared/lib/ui/interactionUi.ts) 编译表单，等待宿主返回提交或取消结果 |
| 工作流持续更新弹窗 | [ui.open](../src/runner/dextRuntime.mjs) | [DextLiveViews](../src/runner/dextLiveViews.ts) 在子进程与宿主之间转发更新、动作和关闭消息 |
| 内置工具审批 | [toolApproval](../src/features/agents/host/toolApproval.ts) | 通过 [interactionUi](../src/shared/lib/ui/interactionUi.ts) 绑定当前交互宿主 |
| Webview 本地弹窗 | [dialogUi](../src/platform/browser/ui/dialogUi.ts) | 在当前文档挂载表单和弹窗，直接处理本地交互 |

## 2. 组件与适配器

[![全部 30 个公开构建器、共享组件和专用能力](./images/dext-ui-components.svg)](./images/dext-ui-components.svg)

[uiComponents.ts](../src/shared/lib/ui/uiComponents.ts) 定义构建器。[uiView.ts](../src/shared/contracts/uiView.ts) 定义只读展示树，[uiComposition.ts](../src/shared/contracts/uiComposition.ts) 将表单正文中的具名控件提取为字段，原位置保留插槽。实时控件和历史答案因此能沿用同一份布局。

- [UiRenderAdapter](../src/shared/lib/ui/renderAdapter.ts) 提供元素创建接口。`MarkupAdapter` 还允许可信渲染器插入标记。[HTML 适配器](../src/shared/lib/ui/htmlUiAdapter.ts) 转义字符串，[DOM 适配器](../src/platform/browser/domUiAdapter.ts) 使用目标文档创建节点。
- [媒体组件](../src/platform/browser/ui/media.ts) 创建图片、视频和画布，处理临时视频地址、解码失败和取帧。[媒体加载](../src/platform/browser/markdownImages.ts) 与 [Canvas 绘制](../src/platform/browser/ui/canvas.ts) 按可见性工作。每张画布计一个组件，最多 512 个图形，图形数据仍计入请求字节数。
- [createMonacoEditor](../src/webview/monacoEnvironment.ts) 为 [Composer 引用编辑器](../src/webview/referenceEditor.ts) 和 [CodeEditor 字段](../src/webview/codeEditorField.ts) 提供默认配置。引用、命令和表单值由各自的调用方处理。

## 3. 实时交互时序

[![ui.open 从打开、响应和局部更新到提交的时序](./images/dext-ui-interaction.svg)](./images/dext-ui-interaction.svg)

图中第 5 至 8 步可以重复。下面两组标识分别用于跨进程通信和界面应答。

| 边界 | 关联方式 | 处理位置 |
| --- | --- | --- |
| Code 子进程与扩展宿主 | `runId`、`viewId` 关联运行和视图，`actionId` 关联一次回调 | [进程协议](../src/runner/dextProtocol.ts) 和 [DextLiveViews](../src/runner/dextLiveViews.ts) |
| 扩展宿主与侧栏 | `sessionId`、`turnId`、`requestId` 匹配等待中的请求，实时表单使用 `revision` 识别更新 | [侧栏消息分派](../src/app/sidebarProvider.ts)、[InteractionController](../src/features/conversations/host/interactionController.ts) 和 [UiInteractionBroker](../src/features/conversations/host/uiInteractionBroker.ts) |

[openLiveRequest](../src/shared/lib/ui/liveUiRequest.ts) 校验字段和状态。执行异步动作时仍可取消。已结算请求会从等待集合中移除。[AgentInputView](../src/features/conversations/browser/agentInputView.ts) 和 [History](../src/features/conversations/presentation/historyRender.ts) 共用[应答摘要](../src/features/conversations/presentation/uiInteractionPresentation.ts)，回放不会再次触发工作流回调。

## 4. 界面接入与职责

[![六类 Webview 的宿主入口、共享能力和页面职责](./images/dext-ui-surfaces.svg)](./images/dext-ui-surfaces.svg)

[界面覆盖索引](./ui-foundation-coverage.zh-CN.md) 将 Webview 注册、页面实现、组件导入和回归夹具关联起来。[模块边界检查](../scripts/checkModuleBoundaries.mjs) 在 `npm run check:source` 和打包前检查常见的原生控件创建、静态标签与 Monaco 创建调用。该检查覆盖可静态识别的写法，动态拼接或间接调用仍需人工审查。

继续阅读 [脚本 UI API 与使用示例](./ui-framework.zh-CN.md) 和 [内部组件目录](./ui-foundation-components.zh-CN.md)。
