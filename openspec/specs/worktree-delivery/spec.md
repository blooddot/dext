# worktree-delivery Specification

## Purpose

让用户从 Dext 管理同仓库的 worktree，并在交付前审查文件、提交改动、解决冲突和确认本地合并。重启后仍可通过真实 Git 状态定位工作目录、继续交付或清理任务目录。

## Requirements

### Requirement: 按仓库管理 worktree

Manage Worktrees SHALL 按仓库列出 Dext 创建及外部创建的 worktree，展示分支、物理目录、关联会话、未提交改动、冲突和合并状态。管理页 SHALL 提供 Changes、Commits、Merge、Open Folder、Resume Conversation、View Changes、Remove Worktree 及适用的 Delete Branch，所有新增可见文案和无障碍标签 MUST 使用英文。

#### Scenario: 管理页同时展示两种来源

- **WHEN** 用户打开包含 Dext 创建和外部创建 worktree 的仓库
- **THEN** 两者均按实际分支和目录展示，关联会话及改动状态各自对应其目录
- **AND** 对没有关联会话的条目，Resume Conversation 显示不可用原因，其他适用操作仍可使用

#### Scenario: 外部 Git 操作后刷新

- **WHEN** 用户在 Dext 以外变更分支、索引或 worktree 注册
- **THEN** 管理页刷新后展示 Git 当前状态，并重新判断各操作的可用性

### Requirement: 审查变更和提交暂存区

Manage Worktrees SHALL 标明源分支和路径，在 Commits 和 Merge 显示目标分支和实际路径。Changes SHALL 按 Unstaged、Staged、Untracked 显示变更，支持树形和列表视图。单击文件 SHALL 显示当前分类对应的差异，双击文件或目录 SHALL 更新 Git 暂存区。分类的批量按钮 SHALL 对该分类内的适用文件执行暂存或取消暂存。Open Native Diff SHALL 直接打开 VS Code 原生多文件 Diff，按当前 worktree 的变更分类组织文件树并定位到所选差异。无法打开原生多文件 Diff 时 SHALL 打开所选文件的原生单文件 Diff。

#### Scenario: 部分文件已有暂存改动

- **WHEN** 用户在任务目录有暂存变更时确认 Commit
- **THEN** 新提交包含 Git 暂存区的已审查版本，未暂存和未跟踪内容保持原样
- **AND** 面板显示实际提交并刷新剩余改动，提交失败时重新读取索引和文件状态

#### Scenario: 已审查内容发生变化

- **WHEN** 用户确认提交后，暂存内容或 HEAD 已改变
- **THEN** 系统要求刷新审查，保留现场供用户再次确认

### Requirement: 合并预览固定提交及目标目录

用户 SHALL 通过 Preview Merge 或 Refresh Preview 构建所选目标的预览。改选目标分支 SHALL 立即使已显示的预览失效。预览 SHALL 基于固定的源和目标提交展示待合入提交、文件差异、冲突及目标检出目录。执行前 MUST 重新核对两边的 HEAD、分支、目录身份、工作区和索引状态。

#### Scenario: 目标目录有本地改动或 Git 操作

- **WHEN** 目标目录有已暂存、未暂存、未跟踪或未保存的改动，或已有合并、变基及其他 Git 操作
- **THEN** 合并受阻并显示具体原因和目录，现场保持原样

#### Scenario: 预览已过期

- **WHEN** 源或目标 HEAD、分支检出位置、索引或工作区状态在预览后发生变化
- **THEN** 系统刷新预览并要求用户重新确认，旧确认失效

#### Scenario: 目标分支尚未检出

- **WHEN** 用户选择一个尚未在 worktree 检出的本地目标分支
- **THEN** 系统可展示提交比较，执行入口显示需要先在可用 worktree 检出该分支

### Requirement: 用户确认后在目标 worktree 本地合并

系统 SHALL 经用户确认在实际检出目标分支的 worktree 合入预览固定的源提交。可快进时 SHALL 快进，分叉时 SHALL 使用常规合并，并记录源提交、目标分支及可由 Git 证实的结果提交。

#### Scenario: 本地合并成功

- **WHEN** 用户确认有效预览，且两个目录仍满足合并前置条件
- **THEN** 当前目标分支经快进或合并提交纳入源提交，面板展示实际结果提交和目录
- **AND** 任务分支增加新提交后，该分支的待合入状态随之更新

#### Scenario: 提交后任务目录仍有未选文件

- **WHEN** 任务分支已包含待交付提交，任务目录里仍有已明确列出的未提交文件，用户确认合入预览提交
- **THEN** 目标分支只接收已确认的提交，任务目录中的剩余改动保持原样

#### Scenario: 目标目录实际进入冲突

- **WHEN** 本地合并在目标 worktree 停止并留下 Git 合并状态
- **THEN** 管理页定位到目标目录和实际冲突，提供手动解决、Continue Merge 和 Abort Merge
- **AND** 目标合并继续前由用户在合并面板确认，Git 索引仍有未解决项时不能继续

### Requirement: 在任务 worktree 启动 AI 或手动冲突修复

预览发现冲突时，审查面板 SHALL 提供 Resolve with AI，并显示实际用于修复的任务目录。触发后，宿主 SHALL 在任务目录把已确认的目标提交合入任务分支。AI SHALL 使用当前任务会话所选后端和模型，以及来自该目录实际冲突的只读输入。

#### Scenario: 将真实三方版本交给所选 Agent

- **WHEN** 用户触发 Resolve with AI，且任务 worktree 可写、干净、没有其他 Git 操作
- **THEN** 宿主在任务目录合入固定的目标提交，并把任务上下文、实际分支名、双方提交、冲突路径与 Git 的基线、我方和对方版本交给所选 Agent
- **AND** Agent 优先保留两边的有效业务意图，遇到需要产品取舍的行为时通过会话询问用户

#### Scenario: 任务目录中的已有改动会妨碍起步

- **WHEN** 用户触发修复前，任务目录仍有未提交或未保存改动，或已有其他 Git 操作
- **THEN** 系统指出阻塞原因并保留当前现场，用户可处理完改动后重新预览

#### Scenario: 二进制、删除或重命名冲突

- **WHEN** Git 报告二进制、删除或重命名冲突
- **THEN** 面板展示真实类型、存在的三方版本和可用路径，并提供 VS Code Merge Editor 或适用的手动处理入口
- **AND** 缺少某个阶段的版本时，界面仍能表达删除或重命名关系

### Requirement: 宿主管理修复补丁和用户审查

Agent SHALL 返回结构化修复补丁。宿主 MUST 以任务 worktree、当前合并现场、冲突路径和文件前像为边界校验并应用补丁，并展示修复 Diff、已运行的检查及待处理问题。用户 SHALL 可逐项审查和通过 Open Merge Editor 接管。

#### Scenario: 有效补丁等待审查

- **WHEN** Agent 返回与当前合并现场及文件前像匹配的文本补丁
- **THEN** 宿主只在任务目录应用有效编辑，展示实际 Diff、检查命令及结果，以及仍需处理的路径
- **AND** 应用成功后保留未解决的 Git 索引，等待用户审查及暂存确认

#### Scenario: 补丁过期、越界或缺失

- **WHEN** 用户在 Agent 执行中修改了冲突文件，或 Agent 返回跨目录、非冲突路径、无法验证的补丁或纯文本结果
- **THEN** 宿主拒绝该结果并显示原因，用户可重新获取当前现场、重试或手动处理

#### Scenario: Agent 取消、失败或需要产品决策

- **WHEN** 用户取消、后端失败，或 Agent 询问如何选择互斥的业务行为
- **THEN** 面板保留真实合并现场及已审查结果，显示当前状态
- **AND** 用户可在对应会话应答、重试、手动接管或选择 Abort Merge

### Requirement: 确认后继续并重新预览最终交付

用户确认已审查文件后，宿主 SHALL 暂存相符的已审查版本。Continue Merge 前 MUST 从 Git 索引核对未解决项，并验证操作仍是对应目录的合并。用户 SHALL 可显式执行 Abort Merge。任务分支完成冲突修复后 SHALL 重新预览目标，最终合入需用户再次确认。

#### Scenario: 仍有未解决或审查后变动的路径

- **WHEN** 用户尝试 Continue Merge，且 Git 仍有未合并的索引条目，或待暂存文件已变化
- **THEN** 系统列出仍需处理的文件，继续入口保持受阻，用户可重新审查

#### Scenario: 在任务目录完成修复

- **WHEN** 用户审查文件、确认暂存，并在索引无未解决项时执行 Continue Merge
- **THEN** Git 在任务目录生成实际合并提交并清除进行中状态
- **AND** 审查面板重新生成交付预览，目标分支等待用户确认合入

#### Scenario: 用户中止合并

- **WHEN** 用户在实际有合并状态的目录确认 Abort Merge
- **THEN** 宿主在该目录执行 Git 中止并刷新，展示 Git 实际恢复的状态
- **AND** 若 Git 中止失败则保留现场和诊断，用户仍可手动处理

### Requirement: 重启后根据 Git 恢复交付状态

管理页 SHALL 从 Git 的当前 refs、索引及进行中状态恢复实际冲突、继续、中止和已合入状态。历史收据 SHALL 能指向已验证的结果，并以目标当前包含关系判断任务分支的新提交。

#### Scenario: 重启前任务目录正在解决冲突

- **WHEN** 用户退出 VS Code 后重新打开，任务目录仍含正在合并的 Git 状态
- **THEN** 管理页显示真实目录、未解决项和已暂存项，并提供适用的继续、中止与手动处理入口
- **AND** Agent 的旧结果只有在当前现场仍相符时才可审查或应用

#### Scenario: 合并完成前后扩展退出

- **WHEN** 应用在 Git 合并完成后且收据写入前退出，或用户通过 Git 完成正在进行的合并
- **THEN** 重启后按 Git 包含关系和可用证据恢复已合入状态，能证实时显示结果提交
- **AND** 若 Git 只能证明已包含源提交，界面如实显示当前包含关系及结果记录不可用

### Requirement: 关闭会话、移除目录和删除分支独立执行

关闭 Tab SHALL 保留 worktree。Remove Worktree 与 Delete Branch SHALL 独立确认和执行。Remove Worktree SHALL 使用警告色，确认框 SHALL 说明要移除的目录以及保留的分支和提交。宿主 MUST 保护正在使用、存在未提交改动或正进行 Git 操作的目录，并给出具体受阻原因。

#### Scenario: 安全移除并保留分支和历史

- **WHEN** 用户关闭不再使用的任务 Tab，任务 worktree 干净，并确认 Remove Worktree
- **THEN** Git 移除该 worktree，分支与历史记录保留
- **AND** 已知目标分支仍缺少任务提交时，确认框说明待交付状态，用户确认后仍可移除目录
- **AND** 重新打开原会话时可查看历史，继续执行显示目录已移除

#### Scenario: 移除受阻

- **WHEN** 目录被打开的会话或运行任务使用、是当前窗口目录、含改动、被 Git 锁定、正进行 Git 操作，或分离 HEAD 的提交缺少本地分支保护
- **THEN** 管理页显示具体原因，目录和分支保持原样

#### Scenario: 显式删除已交付分支

- **WHEN** 用户单独确认 Delete Branch，且该分支未在任何 worktree 检出，已验证其当前提交被交付目标包含
- **THEN** 系统安全删除该分支，保留目标分支和历史收据
- **AND** 审查后分支新增提交时，系统重新核对并阻止不安全的删除
