# Spec Delta

## MODIFIED Requirements

### Requirement: 恢复会话前校验记录的工作区
当一次回合要恢复已记录的 Pi 会话时，Dext SHALL 在启动 Pi 之前读取该会话文件首行的 `cwd`；该目录不存在时 MUST NOT 启动 Pi 进程，并 SHALL 返回说明工作区已移动或删除的错误，给出用户可执行的下一步。对于已有 worktree 绑定的 Dext 会话，已知的 `cwd` SHALL 与该回合校验后的目录身份匹配。

#### Scenario: 记录的工作区已被改名或删除
- **WHEN** 待恢复会话的首行 `cwd` 指向的目录已被改名或删除，且该目录当时不存在
- **THEN** 该回合失败，错误文案说明会话记录的工作区已移动或删除
- **AND** 文案给出「新建会话」或在「新位置重新开始」的动作
- **AND** 不为该回合启动 Pi 进程

#### Scenario: 记录的工作区仍然存在
- **WHEN** 待恢复会话的首行 `cwd` 存在且是目录，并且会话未绑定 worktree 或该目录匹配有效绑定
- **THEN** 恢复按改动前的路径进行，Pi 以 `--session <path>` 启动
- **AND** 不产生工作区相关错误

#### Scenario: 原生会话的 cwd 与有效绑定不同

- **WHEN** Pi 原生会话的 `cwd` 仍存在，但与当前已绑定回合的 worktree 不符
- **THEN** 宿主暂停原生恢复并指出目录不匹配
- **AND** 用户可以从该绑定下新建会话，原始会话记录保持可读
