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

### 方法如何选择执行器

[DEXT_METHODS](../src/shared/lib/dextApi.ts) 同时决定宿主方法签名、脚本绑定和方法注册。每个方法的 `output.kind` 决定宿主回执中的结果类型。确定性方法直接调用宿主处理器。Agent 方法自动获得 `cli` 和 `model` 选项，并通过 `executor.access` 声明写入策略。

| 策略 | 方法 | 实际行为 |
| --- | --- | --- |
| `read-only` | `ask`、`template` | 始终只读 |
| `apply` | `agent`、`skill` | 按参数定义解析 `apply`。前者默认开启，后者默认关闭 |
| `plan` | `plan` | 脚本生成计划时只读。对话草拟按后端能力选择权限，执行计划时使用选定的写入范围 |

所有写入仍需工作区受信任，适配器负责落实实际权限。[任务指令](../src/features/agents/host/components/agentInput.ts)供原生 Schema 和 Dext 结果工具共用。只有 `agent` 会按需请求补丁。宿主只在处理返回的补丁时调用 `apply`。

宿主代码通过 `runtime.api(metadata)` 调用同名方法。脚本和宿主共用参数、模型选择、写入策略和输出校验。宿主回执还带有调用记录和耗时，脚本拿到其中的 `result`。连续对话通过宿主单独绑定会话，脚本传入的字段不能建立这种绑定。

[回合入口](../src/features/agents/domain/agentTurn.ts)负责检查取消信号、隔离会话、选择分支策略和过滤不支持的交互。[Codex](../src/features/agents/host/adapters/codex/codexAgentRunner.ts) 与 [Claude](../src/features/agents/host/adapters/claude/claudeAgentRunner.ts) 各自维护原生会话和 Schema 传输，复用 [CLI 进程与流式事件处理](../src/features/agents/host/adapters/cli/cliAgentRunner.ts)。

## 后端能力对照

下表记录当前 Dext 接入的行为。实际可用性还受 CLI 版本、运行模式、模型和工作区权限影响。

| 能力 | Codex | Claude | DeepSeek Harness | Pi |
| --- | --- | --- | --- | --- |
| 传输 | App Server、JSONL | 控制协议、JSONL | ACP | RPC、Dext 扩展 |
| 模型发现 | CLI 探测 | CLI 探测 | 选择时建立只读会话 | 按模型查询思考档位 |
| 脚本模型参数 | 模型 ID、推理档位、速度 | `sonnet` 或 `opus` | 模型选项 ID、推理档位 | `provider/modelId`、推理档位 |
| 可选写入范围 | 工作区、完全访问 | 工作区、完全访问 | 工作区、完全访问 | 仅完全访问 |
| 对话规则 | 原生规则字段 | 追加系统提示 | 更新会话 persona | 追加系统提示文件 |
| Skills | App Server Skill 输入 | 临时插件 | Skill 目录 | 注册 Skill 命令 |
| 对话图片 | 支持图片的模型接收本地路径 | 控制协议图片块 | 按 ACP 能力发送图片块 | 按模型能力发送图片块 |
| 宿主 MCP | App Server 或 CLI 参数 | MCP 配置参数 | ACP 会话参数 | Dext 扩展桥接 |
| 用量 | 协议用量事件 | 消息和结果用量 | ACP 上下文占用 | 会话统计和消息用量 |
| 独立结构化结果 | 原生 Schema | 原生 Schema | Dext 结果工具 | Dext 结果工具 |
| Plan 执行进度 | 中间标记和最终 Schema | 中间标记和最终 Schema | 消息标记 | Dext 任务工具 |
| 对话草拟计划 | 选中权限 | 选中权限 | 只读 | 只读 |
| 提问 | App Server | 控制协议 | ACP 提问 | Dext 交互工具 |
| 执行中追加 | 活动回合注册 | 控制协议，结构化回合除外 | 无实时通道 | RPC |
| 分支 | 原生线程分支 | 原生会话分支 | 用历史启动新会话 | 原生分支或复制，校验失败时用历史启动 |
| 结果修复 | 独立只读 CLI | 独立只读 CLI | 独立只读 ACP | 独立只读 RPC |

四个后端共用 [超时策略](../src/features/agents/domain/agentTimeout.ts)，分别处理总时限和空闲时限，并接收宿主的取消信号。[图片输入](../src/features/agents/host/components/imageInput.ts) 只处理显式附件。无法发送图片时保留路径。规则需要原生指令通道，无法安全应用时本轮报错。

[能力配置](../src/features/agents/domain/agentCapabilities.ts)区分原生能力、Dext 补充能力和不可用能力。只有显式注册了回调的活动回合才能接收追加消息。严格要求原生 Schema 的请求遇到不支持的后端会报错。普通脚本的结构化结果可以使用 Dext 结果工具。用量按实际收到的事件记录。

### Plan 的每轮执行

1. [PlanExecution](../src/features/conversations/domain/planExecution.ts) 决定本轮继续任务还是做最终检查。协调器传入最新任务快照和进度回调，并在本轮结束时停用回调。
2. [上报组件](../src/features/agents/domain/planReporting.ts) 生成对应的指令，处理跨消息片段的标记和完整报告。运行器无法发送原生 Schema 时，依赖 Schema 的组件改用消息标记，提示与解析同步切换。
3. [PlanTodoProgress](../src/features/conversations/domain/planTodoProgress.ts) 校验任务 ID、状态和阻塞信息，再更新进度。只有独立的最终检查轮能确认 `verification: "passed"`。用户验收清单保持独立。

Skill 导入分析明确允许在缺少原生结构化通道时调用只读 Ask，并自行解析结果。已开始执行的请求失败时直接返回错误，避免再次调用模型。

## 如何扩展

1. 增加顶层方法时，在 `DEXT_METHODS` 定义参数、默认值、输出和执行器，[内核加载器](../src/runner/dextLoader.mjs)从目录生成同名 ESM 导出。注册执行器或选择已有的 Agent 执行能力。检查生成的声明、API 参考和内核导出。
2. 新增 CLI 时，在 Agent 契约、配置清单和默认档案登记标识，声明能力并实现 `AgentAdapter`。在 [agentRouter.ts](../src/features/agents/host/agentRouter.ts) 注册。适配器将事件映射为 [AgentStreamEvent](../src/shared/contracts/types.ts)。专用模型参数、插件和预设按需接入对应的配置界面。
3. 替换补充能力时，调整适配器及能力配置。宿主类型和声明生成器共用 [模型定义](../src/shared/contracts/agentModels.ts)，由 [builtinCli.ts](../src/features/agents/domain/builtinCli.ts) 生成调用字段和具名类型。用 [四后端 Plan 测试](../test/planTodoExecution.test.ts) 检查进度和续跑，用 [内核测试](../test/dextWorkflowCases.ts) 检查源码与构建产物的 API 绑定。UI 的扩展流程见 [UI 架构](./ui-architecture.zh-CN.md)。

## 在线验收

[在线集成测试](../test/agentOnline.integration.test.ts) 使用本机 CLI 的登录状态与默认模型，会消耗模型额度。运行前先构建。将 `DEXT_TEST_ONLINE` 设置为 `1`，并将 `DEXT_TEST_CODEX`、`DEXT_TEST_CLAUDE`、`DEXT_TEST_DSH`、`DEXT_PI_SMOKE_COMMAND` 分别指向四个 CLI 入口，然后运行 `npm test -- test/agentOnline.integration.test.ts`。

每个用例使用独立临时目录和随机算式。普通对话检查文本，Code 验证构建版内核导入、RPC 和类型化回执，Plan 检查答案和任务完成上报。探针限定只读工具。写入授权、独立验收轮、错误与取消路径由专项测试覆盖。
