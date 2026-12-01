# Proposal

## Why

Dext 已能并行执行多个会话，但会话仍共享应用级工作区目录，同名文件、项目资源和 Git 改动无法按任务隔离。用户需要从会话开出独立任务，完成开发、测试、审查和冲突处理，再明确确认合入本地目标分支。

## What Changes

- 在普通会话 Composer 的 Skills 旁加入 Worktree 选择器，支持选择已有 worktree、从当前 HEAD 或指定提交创建任务分支，以及进入管理页和审查面板。首次执行后锁定会话的目录身份，切换、重开和重启后恢复。
- 让 Ask、Agent、Plan、Code 和后台续跑使用同一回合捕获的 worktree。项目资源、Plan、文件引用、补丁和历史 Diff 随该目录解析，全局资源继续使用既有作用域。
- 新增按仓库组织的 Worktree 管理页，展示 Dext 与外部创建的 worktree、关联会话、改动、冲突与交付状态，支持打开目录、恢复会话、查看改动和受保护的清理。新界面文案统一使用英文。
- 复用多文件 Diff 审查未提交改动和待合入提交。用户确认提交所选文件并选择合并目标后，宿主按固定的提交生成预览，核对状态后在目标分支实际检出的 worktree 执行本地合并。
- 提供 Resolve with AI。宿主把确认的目标提交合入任务分支，当前会话所选 Agent 生成修复补丁，由宿主校验并应用。用户可逐项审查、用 VS Code 接管、继续或中止，再确认最终合入目标分支。
- 首版交付本地闭环。PR、Squash、活跃会话迁移和自动清理留待后续。

## Capabilities

### New Capabilities

- **conversation-worktree-binding**：普通会话选择目录、创建任务 worktree、首次执行锁定、回合上下文和历史恢复。
- **worktree-delivery**：仓库级管理、审查与选择性提交、固定提交的合并预览、本地合并、AI 和手动冲突处理、状态恢复及清理。

### Modified Capabilities

- **conversation-skill-loading**：普通会话及其 Code API 调用中的项目 Skill 和 Rule 以回合目录解析，保留现有加载策略。
- **plan-document-persistence**：项目位置的 Plan 以回合目录保存和解析，保留已有路径形式、全局位置和修订契约。
- **pi-host-compatibility**：有明确绑定时，原生恢复预检同时核对已记录的 cwd 与该会话身份。

## Impact

- 会话入口与历史契约涉及 Sidebar、Composer、ConversationController、TurnExecutionCoordinator、会话索引及回合记录。
- 执行和文件定位涉及 DextApplication、DextRuntime、Code Kernel 池、后端续聊、项目资源、Plan、`@` 文件检索、补丁宿主和历史快照。
- 新增宿主侧 Git worktree 与合并能力，复用 Dext UI 基础组件和 VS Code 多文件 Diff、Merge Editor。Git 输出提供仓库事实，宿主持久化会话绑定、来源信息和交付收据。
- 使用临时 Git 仓库和替代 Agent 自动验证分支、索引、文件与权限。真实 VS Code 和 Agent 的端到端验收位于任务文档的 Acceptance。
