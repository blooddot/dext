# Spec Delta

## MODIFIED Requirements

### Requirement: 普通按需请求提供当前版本的简短清单

按需模式中的 Ask、Plan 和 Agent SHALL 通过现有文本输入提供可用勾选项的名称、短描述、实际 `SKILL.md` 路径与 revision。与任务相关的 Skill 在上下文缺少对应版本正文时 SHALL 使用授权文件工具读取。清单 MUST NOT 包含正文或未勾选项。项目内路径 SHALL 优先相对于该回合的工作区根目录表示。会话历史可能带有旧范围时，空范围 SHALL 随当轮请求明确传递。

#### Scenario: 勾选整包后发送普通请求

- **WHEN** 用户勾选包含多项 Skill 的包并发送无关的普通问题
- **THEN** Dext 只在文本中提供有效勾选项的名称、短描述、实际路径和 revision，完整正文不会随该请求发送
- **AND** 指令要求仅在相关任务需要当前正文时读取

#### Scenario: 未勾选任何 Skill

- **WHEN** 用户在按需会话中取消勾选全部 Skill 后发送普通请求
- **THEN** 该请求没有非空 Skill 清单或由勾选引入的 Skill 正文
- **AND** 历史可能携带旧范围时，请求明确标记当前范围为空，已取消的 Skill 即刻失效

#### Scenario: 实际执行 Agent 选择对应版本

- **WHEN** 勾选的同一 Skill 有 Agent 专用版和共享版，且执行 Agent 发生变化
- **THEN** 清单优先使用实际执行 Agent 的专用版，否则使用共享版，并提供该版本的实际描述、路径和 revision
- **AND** 两种版本均不可用时反馈该 Skill 的版本缺失

#### Scenario: 不同 worktree 的同名 Skill

- **WHEN** 两个 worktree 各自提供同名项目 Skill，两个绑定会话同时发出按需请求
- **THEN** 各自的清单包含实际目录中对应 Skill 的路径与 revision，授权读取只在该回合的项目作用域内解析该资源

### Requirement: 其他入口保留各自的 Skill 契约

脚本 API 的 `ask`、`plan`、`agent` 和 `template` SHALL 在每次调用解析并按既有顺序直接加载显式 `skills` 和 `rules` 的全文，维持规则、语言和模板输出约束的既有优先级。显式选择 MUST 仅在本次调用中生效，并沿用原有路径校验、信任、权限和读取失败行为。Code 回合中的项目资源 SHALL 以该回合根目录为作用域。`skill()` SHALL 保持直接调用语义。Code 普通输入和资源草稿 MUST NOT 使用会话勾选项生成清单或注入正文。

#### Scenario: 脚本调用与对话勾选不同

- **WHEN** 会话勾选 A，用户通过 Code 调用 `template` 且显式传入 B、C 和有序规则
- **THEN** B、C 正文先于规则，模板输出约束保留原位置，A 不因会话勾选被注入

#### Scenario: 连续脚本调用选择不同规则与 Skill

- **WHEN** 两次独立调用分别选择不同规则及 Skill，随后的调用省略选择
- **THEN** 前两次调用仅加载各自所选的全文，后一次调用不再收到先前选择的正文
- **AND** 固定说明的交付方式不改变该调用范围

#### Scenario: 显式资源不可读取

- **WHEN** 脚本调用显式指定的规则或 Skill 缺失、不可读或未通过原有信任或路径校验
- **THEN** Dext 保留原有错误行为，结构化任务不予派发

#### Scenario: Code 普通输入与资源草稿

- **WHEN** 用户在勾选 Skill 的会话发送普通 Code 输入，或从对应资源入口生成草稿
- **THEN** 请求继续遵循各自的生成或执行流程，且不携带会话勾选产生的 Skill 清单、正文或斜线命令展开

#### Scenario: 绑定会话的 Code 调用加载所属目录的资源

- **WHEN** 已绑定会话在 Code 中显式调用项目 Skill 或 Rule，主工作区恰有同名资源
- **THEN** 调用按该回合目录查找项目资源，并沿用既有全局资源解析顺序与权限

## ADDED Requirements

### Requirement: 会话的项目 Skill 范围随 worktree 绑定

绑定会话的 Composer 资源列表、Lazy、Always 和对应斜线命令 SHALL 以该会话的工作区根目录解析项目 Skill，并将所用作用域传递到后续 Plan 请求。已安装的全局资源 SHALL 继续按既有作用域解析。

#### Scenario: 切换会话时保留各自项目 Skill

- **WHEN** 用户在两个目录绑定不同的 Tab 之间切换，或其中一个正在持续应用 Skill 或展开斜线命令
- **THEN** 菜单随 Tab 展示各自可用资源，已派发回合及其 Plan 后续请求始终使用自身项目范围
- **AND** 其他目录的安装状态不会清除该会话仍有效的选择
