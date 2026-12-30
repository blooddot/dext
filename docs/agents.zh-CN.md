# Agent 配置

[English](agents.md) | 简体中文

[返回 README](../README.zh-CN.md)

支持 Codex CLI、Claude CLI、DeepSeek Harness 和可选 Pi CLI。先安装并登录所选 CLI，再通过 Dext 输入区域选择 Agent 和模型；需要修改命令路径时运行 **Dext: Configure Agent**。

Codex 对话通过 CLI 的 App Server 将原生提问显示为 Process 上方的卡片。选择选项或输入自己的答案后点击提交；异步提问允许 Agent 在等待回答时继续工作。任务完成或中断会关闭未回答的卡片，历史记录保留只读问答。已有的纯文本问题不能补接成交互。对话沿用普通 Codex 登录与配置，独立于 Dext 的补全账号。交互对话支持 `dext.agentCliArgs` 中的 `--config`、`--enable` 和 `--disable` 参数，其他 CLI 参数会给出明确的配置错误。类型化 API 调用通过临时 App Server 会话的 `outputSchema` 传递约束。没有 Skill 的调用遇到仅限 CLI 的参数时可使用 `codex exec`。

受信任工作区中的权限按当前轮次生效。

- **Full access** 让可写轮次使用后端的最高权限。Dext 跳过工具权限审批，仍会显示 Agent 提问、计划确认和业务表单。命令可以修改工作区外的文件。
- **Workspace write** 允许工作区内写入。后端请求额外权限时，Dext 对支持的单次请求显示审批卡片。Pi 不支持这个档位。
- **Ask** 默认只读，切换到 Ask 后不会继承 **Full access**。Codex 使用 `read-only` 和 `on-request`，由用户审批。Codex 和 DeepSeek Harness 请求命令提权、Claude Code 请求支持的终端或读取工具权限时，对话显示调用详情。**Allow once** 仅批准这次调用，命令可能修改文件。**Deny** 拒绝请求。Dext 不通过此卡片批准直接文件编辑、整轮或会话授权。预览和资源草稿不启用这类审批。

Claude 对话改用 CLI 的双向控制协议，它原本要问自己终端的问题与权限提示都会转成 Dext 卡片。详见 [Claude Code](#claude-code)。

[通用配置](#通用配置) · [Claude Code](#claude-code) · [DeepSeek Harness](#deepseek-harness) · [Pi](#pi)

`agent({ apply: false })` 只限制 Agent 进程的写入权限；若结果包含 patch，Dext 宿主仍会自动应用并清空返回的 patch。需要只读结论时同时指定 `patch: false`。应用状态与真实错误显示在对话及结果摘要中；旧历史补丁会明确忽略，不会在打开会话时写盘。

## 通用配置

Agent 配置保存在 VS Code 扩展全局存储中。输入区域根据后端能力提供 Agent、Model、Reasoning 和 Speed 选项。在受信任的本地工作区，Codex 通过 `model/list` 和 `config/read` 提供模型、推理级别、速度选项和默认配置。Claude Code 通过 `initialize` 和 `get_settings` 提供模型及生效配置。Dext 将发现结果保存在内存中，并保留手动配置的自定义模型。

API 调用可以用自身的 `cli` 和 `model` 参数覆盖这次调用的 Agent 和模型，否则使用输入区域的选择。**Dext: Configure Agent** 用于编辑可执行命令和自定义模型名称，不处理登录凭据。

内置的 `agent`、`ask`、`plan`、`template`、`skill` 还支持单次调用的 `cli` 和 `model` 参数；资源创建使用 Resources 对话，没有公开的 `create()` API：

- `cli` 为 `"codex"`、`"claude"`、`"deepseek-harness"` 或 `"pi"`；Harness 和 Pi 的模型对象见下方说明。
- Claude 的 `model` 为 `"sonnet"` 或 `"opus"`。
- Codex 的 `model` 为字典，必填字段 `model` 使用已配置列表中的模型 ID；可选字段 `reasoning` 支持 `"low"`、`"medium"`、`"high"`、`"xhigh"`、`"max"`、`"ultra"`，`speed` 支持 `"standard"`、`"fast"`。实际选择必须受该模型支持。本地模型列表不可用时，模型 ID 按字符串接收，待列表可用后再进行目录校验。

```ts
await ask({ input: "解释这段代码", cli: "claude", model: "sonnet" });
await agent({ input: "实现这次修改", cli: "codex" });
```

参数继承规则如下，覆盖仅对当前调用生效：

| 参数 | 行为 |
| --- | --- |
| 都不提供 | 使用当前输入选择。 |
| 只提供 `cli` | 使用该 CLI 的默认配置，不继承输入区域的模型、推理和速度设置。 |
| 同时提供 `cli` 和 `model` | 使用显式模型选项，未填写的推理或速度选项由 CLI 默认值决定。 |
| 只提供 `model` | 使用输入区域选择的 CLI；模型未变时继承未指定选项，模型改变时使用 CLI 默认值。 |

`dext.agentCli` 控制输入区域显示哪些内置 Agent，默认是 `codex`、`claude`、`deepseek-harness` 和 `pi`；移除某个 ID 可隐藏对应配置，重新加入即可恢复。

### 交互语言

`dext.outputLanguage` 控制 Dext 回复、进度说明、可见推理摘要和计划正文的语言。在 VS Code 设置中搜索 `dext.outputLanguage`。工作区值覆盖用户值，修改后从下一轮生效。

- `native`（默认）由 Agent 自行决定回复语言。Dext 不添加语言提示，也不修改 Agent 的配置。已有会话中的历史指令仍可能影响回复。
- `auto` 跟随操作系统首选语言。系统语言不受支持时，由 Agent 决定。
- `zh-CN`、`zh-TW`、`en`、`ja`、`ko` 分别指定简体中文、繁体中文、英语、日语和韩语。

使用手册 `.dext/HANDBOOK.md` 和 `.dext/handbook/` 下的专题指南 提供简体中文和英文两版。`zh-CN` 和 `zh-TW` 使用简体中文版，其他语言使用英文版。`native` 和 `auto` 下，这些文档跟随操作系统首选语言。切换版本时会立即刷新。命令行生成器读取 `.vscode/settings.json` 中的 `dext.outputLanguage`，未指定时使用系统语言。

Dext 确定了具体语言后，普通对话优先使用 Agent 的原生指令通道，不修改全局配置。Codex 新会话在没有自定义开发者指令时使用 `developerInstructions`，旧会话、语言变更或已有开发者指令时优先使用 `additionalContext`。Claude Code 和 Pi 使用 `--append-system-prompt`，DeepSeek Harness 使用确认生效的 persona 后缀。原生通道不可用时，Dext 只在消息前加一句语言提示。

生成计划时，Dext 单独要求保留章节标题、任务编号、状态标记和分隔符。结构化 API 调用单独保护 JSON 字段和约定值。当前轮用户明确要求翻译或改用另一种语言时，以该请求为准。Dext 可以约束可见文本，但提供方隐藏的内部思考语言由模型控制，无法保证。

内置 API 始终可用。Code 输入区就是普通 TypeScript：`.dext/api` 模块就是普通的 ES 模块，自定义 API 通过 `import` 语句进入作用域，补全、悬停和 F12 由编辑器的 TypeScript 服务依据生成的声明提供。

### 单轮超时

Dext 默认使用 `dext.agent.timeoutMs: 0`（不限制总时长）和 `dext.agent.idleTimeoutMs: 600000`（没有已报告的活动工具时，连续十分钟没有进程输出）。stdout、stderr 的每次输出都会重新开始空闲计时。收到 Codex、Claude 或 ACP 工具开始事件后暂停空闲检测，所有未结束的工具完成或失败后重新计满十分钟。通过调用 ID 跟踪并发工具并去除重复事件，因此工具调用仍在执行时，不会把静默命令当作模型卡死。

工具执行保留提供方自身的时限。报告工具正在执行不代表进程一定正常：工具卡死或缺少结束事件可能让空闲检测持续暂停，仍可手动停止或设置整轮硬时限。提供方未报告带有调用 ID 的工具开始事件时，仍按普通空闲超时处理。

任一值设为 `0` 可关闭对应限制。已显式配置的正数 `dext.agent.timeoutMs` 仍是硬性总时限，不因输出而延长；要只按活动计时，请删除旧覆盖值或改为 `0`。设置对新一轮执行生效，仍可随时点击停止。提供方的网络超时和单个工具的超时独立生效。同一组限制也用于约束「结果修复」（某一轮的最终消息不是合法结果时，Dext 补跑的那次只读调用），它没有额外的内部固定上限。

Codex 和 Claude 使用原生 Schema 生成资源草稿、Plan 文档和执行报告。普通对话展示后端任务列表。执行已保存的 Plan 时，Dext 按任务 ID 接收进度，单独检查最终验证结果，验收项仍由用户确认。

在受信任的本地工作区，支持图片的后端可直接接收 PNG、JPEG、GIF 或 WebP 附件。Codex 通过 `localImage` 接收本地路径，Claude、Pi 和 DeepSeek Harness 通过各自的图片字段接收 Base64 数据。每轮图片数量和总大小由后端决定。`dext.attachments.maxBytes` 仍控制粘贴时单个附件的存储大小。不支持的附件和外部文件引用沿用文件路径。视频仍通过取帧工具查看。

## Claude Code

Claude 对话使用 CLI 的双向控制协议：`--input-format stream-json` 打开反向通道，`--permission-prompt-tool stdio` 把 CLI 原本要问自己终端的每个决定转交给 Dext。类型化 API 调用仍使用 CLI 的一次性 print 模式加 `--json-schema`，因为类型化调用没有人在回路中。

### 提问与权限

`AskUserQuestion` 显示为与 Codex、Harness 相同的 Dext 卡片（位于 Process 上方），所选选项会返回给工具。Claude 以工具调用形式提问且不带题目 id，因此由 Dext 生成稳定 id；多选回答以逗号分隔返回，自定义输入以自由文本返回。Workspace write 下需要额外权限的工具会显示确认卡片。Full access 下仍由用户决定是否接受计划。CLI 主动撤回的请求会关闭对应卡片；MCP elicitation 也走同一张提问卡片。

Ask 使用 Claude 的 `plan` 模式，Workspace write 使用 `acceptEdits`，Full access 使用 `bypassPermissions`。`plan` 会引导 Claude 先调查和规划。Shell 命令仍可能修改文件，具体取决于 Claude 自身的权限规则。对话用 `--resume` 恢复 provider 会话，分叉用 `--fork-session` 从源会话开始。按轮次分叉时，Claude 使用 `--resume-session-at`，Codex 使用 `lastTurnId`。旧记录缺少定位信息时使用选中的可见历史。没有 Dext 界面时，runner 保留 CLI 自身的 print 模式行为，而不是把每个调用都拒绝掉。

## DeepSeek Harness

### 安装与模型

安装 DeepSeek Harness 桌面版，在 Harness 中配置模型凭据，再在 Dext 选择 **DeepSeek Harness**。**Dext: Configure Agent** 可配置可执行文件路径（默认使用 PATH 上桌面版的 `dsh` 启动器），并通过 ACP 发现模型和推理选项；首次选择也会发现模型。模型留空时使用 Harness 默认值。Dext 在扩展启动时读取一次 `$DSH_HOME/settings.yaml` 中的 `llm-pi-ai.providers`、`llm-deepseek` 模型和 `agent-default-model` 路由；其中未定义的字段改用桌面 profile 的 `$DSH_HOME/profiles/desktop/cordis.patch.yml`（Harness 应用把界面里新增的模型保存在这里）。两个路径都从 `$DSH_HOME`（未设置时为 `~/.dsh`）解析，因此 Windows 与 macOS 使用同一套代码。首次选择 Harness 或运行配置命令时会刷新，并把缓存结果用于临时 ACP 覆盖层；不会复制或修改用户的 profile 文件或 `.credentials.yaml`。安装和凭据由 Harness 管理。

Dext 使用 ACP，并固定 ACP SDK `1.4.0`——受支持的各 Harness 发布版也使用同一版本。入口为[官方 CLI](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md) 的 `dsh --profile acp`；Dext 实际调用的启动器已核对握手、创建/恢复/关闭会话、模型配置、执行及取消接口。新安装默认显示四个后端，可通过 `dext.agentCli` 限定列表。

桌面版启动器通过其内置 Electron（`--expose-internals`、`ELECTRON_RUN_AS_NODE`）执行，因为 ACP 入口在 `app.asar` 内，普通 node 读不到。

### 预设与自定义

模型菜单中的 **Agent preset** 就是已安装 Harness 的预设目录本身：标准、PTC、极简和创造模式。新会话默认使用标准模式；要换预设请在第一条消息前选择，已有会话保持原预设。Dext 通过 ACP 会话工厂适配器挂载所选预设，不修改 Harness 安装文件，也不会用 profile 自带的 agent 组合代替预设。旧版本保存的、没有预设的会话按标准模式运行。

预设目录来自安装本身：Harness 把预设声明为安装内的 composition patch，Dext 通过 preset registry 列出并运行，不修改安装文件。这一代 Harness 下 Dext 不复制也不编辑预设，请在 Harness 应用中创建和编辑。**Refresh presets** 会重新读取安装，两次刷新之间目录有缓存。标准和 PTC 支持 Dext 的受限权限；极简、创造和自定义插件可能绕过宿主沙箱，因此需要 **Full access**，选择预设不会自动提升权限。

### Code 调用

类型化 API 或 Code 运行可以使用 `await ask({ input: "解释项目", cli: "deepseek-harness" })`；可选模型对象包含 `model`（ACP 返回的不透明选项值）和 `reasoning`。界面展示可读模型名称，不展示速度或服务等级。格式错误会报告失败，不自动重跑可能已经修改文件的任务。

ACP 的 `PromptRequest` 没有输出 schema 字段，因此 Harness 的类型化调用无法像 Codex（`--output-schema`）和 Claude（`--json-schema`）那样使用原生 schema。Dext 通过自己的 preset 覆盖插件补上这一环：在提示词之前注册一个一等工具 `dext_submit_result`，其参数 schema 就是本次调用自己的输出契约，模型通过调用它提交结果。参数以无损 JSON 到达——没有围栏、没有信封、没有转义字符串——Dext 按契约校验每次提交，并把确切的错误作为工具结果返回，模型因此在同一轮内修正答案，而不是让整轮失败。当前会话直接向模型提供结果工具时，提示词只要求调用它。预设隐藏工具、工具可见性无法确认或契约无法注册为工具时，提示词附带一份 schema，要求在最终消息中返回 JSON。该工具按类型化调用注册，并随调用结束一并撤销。

### 会话与权限

每个活动对话使用独立 ACP 进程并复用会话，原生会话 ID 连同工作区、权限和启动配置绑定保存在通用历史字段中。关闭后释放进程，持久化会话可恢复。切换权限或分叉时创建新会话并注入 Dext 已记录的上下文；ACP 不提供原生分叉，内部工具状态不会复制。恢复失败会明确报错。

Ask、预览调用和计划生成使用只读权限；Agent 和明确的计划执行使用所选写入范围。Dext 最后应用的配置将全部权限预设固定在该范围内，用户保存的默认预设不会放宽范围。Full access 使用 `danger-full-access` 和 `never`。交互式 Ask 和 Workspace write 会将 ACP 请求与当前工具调用匹配。只有能核实命令、原因和请求范围的 `bash` 或 `pwsh` 调用才显示单次审批。其他受限轮次拒绝提权。[Windows ACL 约束是部分约束](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sandbox/sandbox-local/README.md)，存在 Everyone 可写对象、硬链接等边界，不能视为严格隔离。工作区写入模式还允许 Harness 使用平台临时目录。

### 提问

Harness 的提问显示在与 Codex 相同的 Dext 卡片中（位于 Process 上方），回答会直接返回给工具。由于卡片位于 Process 时间线上方，而长时间运行的回合会把该时间线撑得远超视口，因此当回合处于等待状态时新出现的提问会自动滚动到视野内，并暂停自动跟随，直到回答完毕；**Jump to latest** 可回到最新输出。发布包的 `dsh-acp` 只桥接了 `approval/request`，没有为 `user-questions/request` 注册应答者，因此 `dsh --profile acp` 下 `ask_user_question` 会按失败关闭原则直接报错。协议自带的替代方案是 ACP elicitation：Dext 已声明 `elicitation.form` 能力并实现 `elicitation/create`，上游一旦把该接缝桥接到 elicitation，Dext 无需改动。在此之前 Dext 通过自己的预设覆盖层注册应答者，经一次性令牌命名的回环端点与扩展通信，且只对该 Harness 进程开放。当没有 Dext 卡片接管问题时，应答者会转交下一个监听者，保持原有失败关闭行为。

### 高级配置与兼容性

受信任工作区的 `dext.agentCliArgs.deepseek-harness` 接受重复的 `--patch <path>` 参数对；Dext 管理 ACP profile 并最后附加权限配置。插件属于受信任代码，自定义配置必须保留官方沙箱实现，stdout 必须仅输出 JSON-RPC。配置更改需建立新连接。单轮执行使用上文的总时限和空闲时限；ACP 初始化和模型配置请求保留各自的超时。过程按已提交消息和工具事件更新，不保证逐 token 展示。ACP 的 `usage_update` 会在 Process 中显示为 `已用/窗口 context`（上下文占用），不会被当作计费 token 消耗。

AIOA/CDP 接入已移除，不提供旧 AIOA 对话兼容或迁移。

## Pi

请自行准备 Pi 1.4.0 或更新版本（当前验证到 1.5.2），完成认证和模型配置。Pi 默认显示在 Agent 列表中，运行 **Dext: Configure Agent**，选择 Pi，关联 PATH 中的 `pi` 或已有可执行路径。Dext 检查命令版本和所需 RPC 接口，区分命令缺失、启动失败及协议不兼容；不会下载 Pi、修改 PATH、选择 Node 运行时或修复环境。

升级 Pi 时需要确认三件事，它们都在 Pi 侧。Pi 1.5.0 把内置模型目录换到 models.dev v2，realtime 与纯图像模型不再作为 chat 模型列出，因此已存的 provider/modelId 可能已不存在：在 **Dext: Configure Agent** 中刷新目录并重新选择模型；`set_model` 失败时也会指向这里。Pi 1.5.0 起所有工具参数都先经它自己的 schema 校验并做 coercion（规整），可选属性上的 `null` 会被丢弃，数组参数上的单值会被包成单元素数组；Dext 按收到的结果转发，不再重复这一步。Pi 1.5.1 起 `cacheWarming` 默认是 `"idle"`，会话空闲时最多 30 分钟继续保热 prompt cache，费用计入会话统计；如果不希望产生这笔费用，请在 Pi 自己的 `settings.json` 里设为 `"cacheWarming": "off"`，Dext 不提供对应设置。

模型发现读取 Pi 自有的已认证模型目录，不发模型请求。需要刷新时重新配置 Pi；选择模型后按需读取支持的推理档位。清空 Model/Reasoning 会恢复 CLI 启动默认值，避免保留上一轮覆盖。模型 ID 包含提供方，例如：

```ts
await ask({ input: "审查这次修改", cli: "pi", model: { model: "deepseek/deepseek-v4-flash", reasoning: "off" } });
```

请使用实际目录返回的 ID；Pi 不接受 Codex 的速度/服务档位或 Harness 预设。对话、Code、Plan、Dext Rule/Skill、模板、资源生成和 Skill 导入沿用宿主流程。Code 的 `ui.*`、`mcp.*` 仍由宿主确定性执行，资源草稿仍需显式保存。

受信任工作区的交互式 Ask 可使用 `dext_shell`。它依赖 PATH 中的本地 Codex CLI（Windows 需要 `codex.exe`），通过 `codex sandbox --permission-profile :read-only` 运行 PowerShell 或 Bash，限时 30 秒。这个工具不调用 Codex 模型。找不到 CLI 时不提供该工具，沙箱启动失败时停止执行。Pi 进程本身仍使用原有权限。Ask、预览和计划生成限制活动工具并拒绝白名单之外的调用，这些轮次禁用原生 MCP。受信工作区中，每个 Pi 回合（只读或 **Full access**）都可通过 `dext_fetch` 读取网页：它拒绝本机与私网地址，也不发送任何凭据。GitHub 文件链接（`raw.githubusercontent.com`、`blob` 与 `raw` 链接）先经 `cdn.jsdelivr.net` 读取，失败再回退原 URL；需要可复现的内容时请用 commit 或 tag 而不是分支名。写入和计划执行要求受信任的本地工作区及显式 **Full access**，该权限能访问工作区之外。Pi 的 **Workspace write** 不可选，也不会静默升级。工具限制不等于对 Pi 进程或用户可执行配置的操作系统隔离。计划执行回合还会额外获得 `dext_update_todos`，把任务状态作为工具调用上报，而不必写 `dext-todo` 注释；没有计划在跑的回合会拒绝它。

Dext 加载随包提供的扩展，以及用户自己 Pi 设置（`pi install`）中列出的 Pi 包，并关闭自动功能：项目扩展、Skills、模板、主题及包更新。输入区 Model 与 Reasoning 旁的 **Plugins** 行选择本对话运行哪些已安装包，新对话默认全部启用。包工具通过通配工具选择到达模型，因此只读轮次会从选择中排除 `write`、`edit`、`bash`、`powershell`，并在 Dext 扩展里再次阻止它们。未安装 `pi-subagents` 时没有其他变化；安装后，只读轮次同样把其子会话限制为只读工具，因为子会话的工具来自它自己的 agent 文件而不是本轮的设置。保留可信项目的 AGENTS.md/CLAUDE.md 等文本指令。`dext.agentCliArgs.pi` 仅接受重复的 `--append-system-prompt` 与参数值对；不可信请求关闭项目上下文发现。用户级模型和认证文件仍由 Pi 管理。

提问支持单选、多选和自定义答案；原生 select/confirm/input/editor 转为 Dext 表单。秘密答案不进入展示事件，取消、撤回和超时会结束等待。不支持异步提问、任意 TUI 嵌入、原生 schema、独立结果修复及原生 entry 分叉。类型化调用按轮注册 `dext_submit_result`，同轮校验后撤销；Pi 在回合开始时检查活动工具。工具可用时，提示词只要求调用它，即将结束却未提交的回合会收到一次提醒。工具不可用时，提示词附带一份 schema，要求返回 JSON。不自动重跑写入操作。这一步 coercion 由 Pi 完成：可选属性上的 `null` 不会到达扩展，数组参数到达时已是数组，因此 Dext 不再做 `null` 归一化，也不再包一层数组。

对话按序复用 RPC 进程，只恢复 Dext 全局 `pi-sessions` 内已记录的会话；文件缺失或损坏会报错，会话记录的工作区已移动或删除时会在启动 Pi 之前直接说明原因，因为 Pi 会直接退出而不返回响应。所选轮次仍与记录的 Pi 会话文件一致时，分叉使用 `clone`。更早的轮次及配置不兼容时使用可见历史新建会话。停止会清队列、取消重试并中断，必要时关闭进程树。消息用量和会话统计差值只计本轮消耗并包含压缩，已知上下文占用单独显示。真实模型的质量、速度及平台行为仍取决于用户所装 CLI 和模型。
