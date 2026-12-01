# conversation-worktree-binding Specification

## Purpose

让普通会话在独立的 Git worktree 中工作，并将会话、后台执行和历史文件操作定位到对应目录，保证并发开发时各任务读取和修改自己的项目文件。

## Requirements

### Requirement: 普通会话可选择并锁定工作目录

普通会话的 Composer SHALL 在 Skills 旁提供 Worktree 选择器，显示当前分支或 Current Workspace。选择器 SHALL 展示分支、路径和适用操作。新会话默认使用当前工作区，MUST 在首次启动执行后固定其绑定，并在切换、关闭后重开与重启后恢复。

#### Scenario: 首次发送前选择已有 worktree

- **WHEN** 用户在新会话中选择 Select Existing Worktree 并选中同仓库的有效 worktree
- **THEN** Composer 显示该目录及分支，首轮在该目录执行
- **AND** 执行一旦开始，即使回合随后取消或失败，用户也需新建 Tab 才能改用其他目录

#### Scenario: 通过窄侧栏和键盘进入菜单

- **WHEN** 侧栏宽度不足且用户使用键盘导航 Composer
- **THEN** 用户仍能找到并操作 Worktree 选择器，读到分支、路径和不可用原因
- **AND** 菜单提供 Select Existing Worktree、Create Worktree 和 Manage Worktrees，关闭菜单后焦点返回入口
- **AND** 从会话打开管理页时，定位到该会话绑定的 worktree，并可在同一页审查变更和合并

#### Scenario: 重开会话并恢复绑定

- **WHEN** 用户切换 Tab、关闭后从历史重开，或重启扩展
- **THEN** 会话恢复原目录身份和锁定状态，菜单按该目录重新读取当前分支

#### Scenario: 旧会话和非 Git 工作区

- **WHEN** 历史会话没有绑定字段，或用户在无有效 Git 仓库的窗口使用普通会话
- **THEN** 原执行及路径解析行为继续可用，无法执行的 Git 操作显示原因

### Requirement: 从会话创建命名任务分支

系统 SHALL 允许用户通过 Create Worktree 以当前 Tab 的 HEAD 为默认起点，或选择其他起始分支或提交。创建成功后 SHALL 打开绑定到新目录的 Tab，记录实际来源提交及可确定的来源分支，并在有来源分支时预选它作为交付目标。

#### Scenario: 来源目录存在未提交改动

- **WHEN** 用户在带有未提交改动的来源目录从当前 HEAD 创建命名任务分支
- **THEN** 新目录从确认的提交检出，来源目录、索引和未提交改动保持原样
- **AND** 新 Tab 显示任务分支与新目录，并默认使用可确定的来源分支作为目标

#### Scenario: 从指定提交开始且没有明确来源分支

- **WHEN** 用户选择一个提交作为创建起点，且没有指定可确定的来源分支
- **THEN** 新 Tab 记录该提交，用户可在审查时显式选择交付目标

#### Scenario: 创建失败可恢复

- **WHEN** 目录被占用、分支名冲突或 Git 创建失败
- **THEN** 原会话和表单草稿可继续使用，并显示可操作的错误
- **AND** 如 Git 已创建部分状态，刷新后能识别该状态并允许用户重试或定位到该目录

### Requirement: 回合的目录身份随执行和续跑传递

已绑定会话的 Ask、Agent、Plan、Code 以及该回合的排队或后台续跑 SHALL 使用宿主在派发前校验并捕获的仓库和 worktree 身份。Code Kernel SHALL 为相同有效根获取或复用，回合上下文 MUST 独立于当前显示的 Tab。

#### Scenario: 两个 worktree 并行修改同名文件

- **WHEN** 分别绑定 worktree A、B 的两个 Tab 并行执行，且正在编辑各自的同名文件
- **THEN** 两边的命令和文件访问各自在本回合目录发生
- **AND** 切换 Tab 后，运行中的任务、后台续跑和 Code Kernel 的宿主调用继续使用原目录

#### Scenario: 已绑定目录失效

- **WHEN** 原绑定目录被移除、迁移或经校验属于另一 worktree
- **THEN** 系统显示具体原因，并暂停该会话的派发和续跑
- **AND** 请求不会被转发至另一个目录，历史正文仍可查看

#### Scenario: 预检成功后权限发生变化

- **WHEN** VS Code 的信任状态或目录授权在派发后、宿主读取或写入前发生变化
- **THEN** 系统按当次能力检查拒绝越界操作，并在所属回合报告原因

### Requirement: 项目资源和文件操作使用对应 worktree

系统 SHALL 在该回合根目录解析项目级 `.dext` 资源、工作区 Plan、`@` 文件检索、相对文件引用、补丁和改动快照。全局资源 SHALL 沿用现有作用域。系统 MUST 维持既有模式权限和宿主路径边界。

#### Scenario: 外部 worktree 使用全局 Dext MCP

- **WHEN** 已绑定的会话在当前工作区之外的 worktree 调用 Dext MCP
- **THEN** 宿主 SHALL 仅从全局 MCP manifest 查找工具、建立连接并读取凭据
- **AND** 只有项目定义的工具 SHALL 返回不可用，即使项目服务与全局服务同名

#### Scenario: 同名资源按调用目录解析

- **WHEN** 两个 worktree 各有自己的项目规则、Skill、Plan 或自定义 API
- **THEN** 每个回合读取和保存其执行目录的内容
- **AND** 当前 Tab 的切换不改变回合中的资源、Plan 位置或全局路径解析

#### Scenario: 重启后从历史打开原目录

- **WHEN** 用户在重启后从历史打开旧回合的文件链接或多文件 Diff，当前 Tab 位于另一个 worktree
- **THEN** 文件链接和 Diff 的实时侧按历史回合记录的原目录解析，已保存的快照继续可读
- **AND** 原目录不可用时，系统显示原因并保留可用的只读历史资料

#### Scenario: 补丁请求越界

- **WHEN** 补丁路径指向同仓库的另一个 worktree、通过符号链接或目录联接逃出授权根，或与补丁的前像不符
- **THEN** 宿主拒绝应用不合法的补丁，并保留两边文件和编辑器的现场
