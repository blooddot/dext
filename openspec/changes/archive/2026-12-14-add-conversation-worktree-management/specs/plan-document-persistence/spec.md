# Spec Delta

## MODIFIED Requirements

### Requirement: plan() 用 location 选项选择计划保存位置

代码 API 的 `plan()` SHALL 接受公开枚举选项 `location`，允许值为 `"global"` 与 `"workspace"`，取值与既有的 `dext.storage.location` 设置一致。当 `location` 为 `"global"` 时，系统 SHALL 把计划写入 global storage 的计划目录；当 `location` 为 `"workspace"` 时，系统 SHALL 把计划写入项目内的计划目录（`dext.planDirectory`，默认 `.dext/plans`）。当 `location` 未提供时，系统 SHALL 沿用 `dext.storage.location` 的当前取值，行为与改动前一致。绑定会话中的项目位置 SHALL 以当次回合目录解析。该选项 MUST 只选择既有的两个存储位置，MUST NOT 引入新的计划目录、命名或冲突规则。

#### Scenario: 单次调用存到 global

- **WHEN** 配置为 `dext.storage.location = "workspace"`，用户代码调用 `plan({ input: "...", location: "global" })`
- **THEN** 计划文件写入 global storage 的计划目录
- **AND** 工作区计划目录中没有因为这次调用新增文件
- **AND** 返回结果的 `planPath` 指向 global storage 中的该文件

#### Scenario: 单次调用存到项目

- **WHEN** 配置为 `dext.storage.location = "global"`，用户代码调用 `plan({ input: "...", location: "workspace" })`
- **THEN** 计划文件写入项目计划目录（`dext.planDirectory`，默认 `.dext/plans`）
- **AND** global 计划目录中没有因为这次调用新增文件
- **AND** 返回结果的 `planPath` 指向该项目内文件

#### Scenario: 不提供 location 时沿用设置

- **WHEN** 用户代码调用 `plan({ input: "..." })` 且没有传 `location`
- **THEN** 保存位置与 `dext.storage.location` 的当前取值相同
- **AND** 未绑定会话的结果与改动前在同配置下保存的结果一致

#### Scenario: Code 调用在绑定的 worktree 保存 Plan

- **WHEN** 已绑定会话的 Code 回合把计划保存到项目位置，主工作区中有同名计划
- **THEN** 结果仍返回该目录可读取的相对 `planPath`，写入及重名检查以该回合目录为根
- **AND** 路径相同的另一个文件保持原样

### Requirement: 代码 API 保存不改变 UI Plan 行为

UI Plan 的保存规则与路径引用形式 SHALL 保持不变，已绑定会话的项目位置 SHALL 以当次回合目录解析。UI Plan 没有 `save` 也没有 `location` 入口，MUST NOT 被这两个选项影响；保存后的 `planPath` 仍是 UI 可解析的引用，计划修订、Build、历史记录与打开计划 MUST 继续按原引用工作，不需要迁移既有计划文件。UI 与 `planUri` SHALL 继续能解析两个位置下的既有引用，因此代码 API 显式存到另一位置的计划也能从历史记录打开。

#### Scenario: UI Plan 仍按原路径保存

- **WHEN** 用户在 UI 的 Plan 模式完成一次计划生成
- **THEN** 结果中的 `planPath` 与改动前形式相同（`global` 设置为 `.dext-global/plans/...`，`workspace` 设置为 `.dext/plans/...`）
- **AND** 打开计划、修订计划与 Build 仍能通过该引用找到并读取文件

#### Scenario: UI 回合不受 save 与 location 影响

- **WHEN** 一个 Plan 回合由 UI 发起（该路径不传 `save` 或 `location`）
- **THEN** 计划文件照常按设置写入，结果照常带 `planPath`
- **AND** 不存在让 UI Plan 跳过保存或改变位置的入口

#### Scenario: 另一位置的计划仍可打开

- **WHEN** 一份计划由代码 API 以显式 `location` 保存在与当前设置不同的位置，之后用户在历史记录中打开它
- **THEN** `planUri` 按引用中的位置及原回合目录解析出该文件并成功打开
- **AND** 不需要用户改设置或迁移文件

#### Scenario: 历史记录与 revision 不受影响

- **WHEN** 用户对既有计划发起修订，并查看历史记录或重新打开该计划
- **THEN** 修订仍写入文件路径不变，历史记录中保存的计划引用保持原样

#### Scenario: 绑定会话从历史打开工作区 Plan

- **WHEN** 用户当前在另一个 Tab，从已绑定回合的历史打开一本地计划，或回到该会话修订、Build
- **THEN** 系统按原始回合或该会话的目录身份解析项目路径
- **AND** 原目录失效时显示原因，并保留可读的历史记录
