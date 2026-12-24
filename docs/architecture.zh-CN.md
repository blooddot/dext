# Dext 的三套 API

## 从目录找入口

| 目录 | 职责 |
| --- | --- |
| [shared/ui/api](../src/shared/ui/api) | 内置界面和工作流共用的 UI 构建器与交互入口 |
| [shared/ui/contracts](../src/shared/ui/contracts) | 展示树、表单、实时更新的结构及校验 |
| [shared/ui/components](../src/shared/ui/components)、[rendering](../src/shared/ui/rendering) | 无 DOM 依赖的组件和渲染逻辑。浏览器绑定见 [platform/browser/ui](../src/platform/browser/ui) |
| [shared/lib/dextApi.ts](../src/shared/lib/dextApi.ts) | 顶层方法目录和 `createDextApi`。宿主和脚本内核分别绑定执行函数 |
| [features/dextApi](../src/features/dextApi) | 内置方法注册、声明、API 参考、上下文解析和执行 |
| [features/agents/contracts](../src/features/agents/contracts) | 交互、独立脚本、原生结构化请求、发现与结果修复的契约 |
| [features/agents/domain](../src/features/agents/domain) | 后端能力、Plan 上报、模型选择和事件转换规则 |
| [features/agents/host/adapters](../src/features/agents/host/adapters) | Codex、Claude、DeepSeek Harness、Pi 的协议实现。Codex 和 Claude 共用 `cli/` 中的进程与调度逻辑 |
| [features/agents/host/components](../src/features/agents/host/components) | 共享的输入封装、图片、工具审批、Skills、规则、结果修复和通信组件 |
| [app](../src/app) | 组装 Agent、内置方法和宿主服务，绑定工作区和会话生命周期 |
| [runner](../src/runner) | 脚本内核、加载器和 RPC。内核只依赖自身与 shared |

## 跟踪一次调用

```mermaid
flowchart TD
  A[用户脚本] --> B[createDextApi 绑定 RPC]
  C[对话与内部请求] --> D[createDextApi 绑定宿主]
  B --> E[DextRuntime.execute]
  D --> E
  E --> F[校验参数和解析上下文]
  F --> G[Agent 请求]
  F --> H[本地操作或 MCP]
  G --> I[Agent 适配器]
  I --> J[原生 CLI 能力]
  I --> K[Dext 提供的组件]
  G --> L[校验结果]
  H --> L
  L --> M[宿主保存与展示]
```

以 `ask` 为例，[脚本内核](../src/runner/dextRuntime.mjs)把参数通过 RPC 送到宿主。[对话入口](../src/features/dextApi/host/runtime.ts)绑定本轮会话后调用同名方法。两者先从同一份定义解析参数、工作区、模型、权限和 Skills，最后按同一个 AskResult 契约校验。

- 连续对话由宿主提供会话、历史查询、交互、附件与流式输出。回复可以是任意文本。宿主补上结果类型后再校验。
- 独立脚本按方法的结果契约返回数据。Code 入口不会自动附带当前标签的聊天记录，适配器仍保留调用方显式提供的上下文。脚本可指定 CLI 和模型，不能通过参数授予自己写权限或接管当前对话。切换后端时不继承另一个后端的模型选项。
- Plan 的保存集中在 [DextApplication.savePlan](../src/app/application.ts)。脚本保留完整计划和可读取路径，支持 `save: false`。对话保留摘要和历史引用，修订时检查旧文件是否已变动。执行已有计划不会重新保存为新草稿。

## 后端能力对照

下表记录当前 Dext 接入的行为。实际可用性还受 CLI 版本、运行模式、模型和工作区权限影响。

| 能力 | Codex | Claude | DeepSeek Harness | Pi |
| --- | --- | --- | --- | --- |
| 传输 | App Server、JSONL | 控制协议、JSONL | ACP | RPC、Dext 扩展 |
| 模型发现 | CLI 探测 | CLI 探测 | 选择时建立只读会话 | 按模型查询思考档位 |
| 独立结构化结果 | 原生 Schema | 原生 Schema | Dext 结果工具 | Dext 结果工具 |
| Plan 执行进度 | 中间标记和最终 Schema | 中间标记和最终 Schema | 消息标记 | Dext 任务工具 |
| 对话草拟计划 | 选中权限 | 选中权限 | 只读 | 只读 |
| 提问 | App Server | 控制协议 | ACP 提问 | Dext 交互工具 |
| 执行中追加 | 活动回合注册 | 控制协议，结构化回合除外 | 无实时通道 | RPC |
| 分支 | 原生线程分支 | 原生会话分支 | 用历史启动新会话 | 原生分支或复制，校验失败时用历史启动 |
| 结果修复 | 独立只读 CLI | 独立只读 CLI | 独立只读 ACP | 独立只读 RPC |

[能力配置](../src/features/agents/domain/agentCapabilities.ts)区分原生能力、Dext 补充能力和不可用能力。只有显式注册了回调的活动回合才能接收追加消息。严格要求原生 Schema 的请求遇到不支持的后端会报错。普通脚本的结构化结果可以使用 Dext 结果工具。用量按实际收到的事件记录。

## 如何扩展

1. 增加顶层方法时，在 `DEXT_METHODS` 定义参数、默认值、输出和执行器，在内核导出同名绑定。注册执行器或选择已有的 Agent 执行能力。检查生成的声明、API 参考和内核导出。
2. 新增 CLI 时，在 Agent 契约、配置清单和默认档案登记标识，声明能力并实现 `AgentAdapter`。在 [agentRouter.ts](../src/features/agents/host/agentRouter.ts) 注册。适配器将事件映射为 [AgentStreamEvent](../src/shared/contracts/types.ts)。专用模型参数、插件和预设按需接入对应的配置界面。
3. 替换补充能力时，调整适配器及能力配置，复用同一组契约测试。检查权限、取消、会话隔离、失败回执和重复事件。UI 的扩展流程见 [UI 架构](./ui-architecture.zh-CN.md)。
