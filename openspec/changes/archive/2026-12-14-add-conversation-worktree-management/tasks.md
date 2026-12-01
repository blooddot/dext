# Tasks

## 1. Git 目录与会话绑定

- [x] 1.1 建立宿主 Git 适配与临时仓库夹具。解析 worktree 列表、common Git dir、Git dir、分支、HEAD、索引和操作状态。验证主目录、外部 worktree、detached HEAD、含空格或非 ASCII 的路径、失效注册与链接越界。 verify: npm test -- test/worktreeGit.test.ts
- [x] 1.2 实现从当前 Tab HEAD、指定分支或提交创建任务 worktree，保存实际来源并在新 Tab 打开。测试来源文件和索引保留、分支名或目录冲突、Git 部分成功后刷新及草稿恢复。 verify: npm test -- test/worktreeGit.test.ts test/conversationWorktree.test.ts
- [x] 1.3 扩展会话索引、回合记录和 Webview 状态。实现新会话选择、首次派发锁定、切换、关闭、恢复、Fork 与目录失效保护。覆盖无绑定旧会话、无 Git 工作区和未执行会话的持久化。 verify: npm test -- test/conversationWorktree.test.ts test/conversationController.test.ts test/historyStore.test.ts test/historyFileState.test.ts test/historyForkCommand.test.ts

## 2. 按回合执行与定位文件

- [x] 2.1 通过 `conversationSetup.ts`、`TurnExecutionCoordinator` 和宿主执行元数据传递不可变目录身份。覆盖 Ask、Agent、Plan、Code、排队 Build、常驻后端 wake 与 Pi cwd 预检，以及两个 Tab 并发期间切换、失效和取消。 verify: npm test -- test/conversationWorktree.test.ts test/planTodoExecution.test.ts test/piSessionHeader.test.ts
- [x] 2.2 改造 DextApplication、DextRuntime、Kernel 池及宿主回调。按有效根获取或复用进程，绑定 Code API roots 和项目 `.dext` 资源。测试同名 Skill、规则、模板和 API，覆盖 Lazy/Always、斜线命令、全局资源、Ask 只读与不受信任路径。验证外部 worktree 会话只使用全局 Dext MCP 工具、连接和凭据。 verify: npm test -- test/conversationWorktree.test.ts test/runtime.test.ts test/dextHost.test.ts test/templateRuntime.test.ts test/mcpManifestLoad.test.ts
- [x] 2.3 让 UI Plan 与 Code 的保存、修订、Build、排队校验和历史打开使用当次目录。保留两种位置的既有字符串契约，验证两个 worktree 中同名计划与全局保存。 verify: npm test -- test/planCodeApiSave.test.ts test/planSaveWrite.test.ts test/planFilePath.test.ts test/conversationWorktree.test.ts
- [x] 2.4 接入 `@` 搜索、文件引用、Code context、历史链接与补丁宿主。验证路径、权限、前像和文档版本，覆盖同名文件、跨 worktree 路径、符号链接和 Windows 目录联接。 verify: npm test -- test/conversationWorktree.test.ts test/fileSearch.test.ts test/fileReference.test.ts test/vscodePatchHost.test.ts
- [x] 2.5 按回合根收集改动和保存快照，提取多文件 Diff 与旧 VS Code 回退供交付页面复用。测试实时与历史同名文件、已删除的绑定目录、可用快照与选择具体文件打开。 verify: npm test -- test/conversationWorktree.test.ts test/gitChanges.test.ts test/turnDiff.test.ts test/historyEditorProvider.test.ts

## 3. Composer 与管理页

- [x] 3.1 在 Skills 旁加入 Worktree 选择器与菜单，接入新建、选择和交付入口。复用 Composer 溢出和焦点管理，覆盖键盘导航、当前分支、路径、锁定、空态和创建错误。 verify: npm test -- test/worktreeUi.test.ts test/conversationProtocol.test.ts test/sidebarLayout.test.ts
- [x] 3.2 注册 Manage Worktrees 页面及带作用域的消息，展示 Dext 与外部 worktree、关联会话和 Git 实时状态，接入 Open Folder、Resume Conversation、View Changes 和 Review and Merge。维护 `docs/ui-foundation-coverage.zh-CN.md` 的真实入口与宿主映射。 verify: npm test -- test/worktreeUi.test.ts test/editorTabManager.test.ts
- [x] 3.3 使用现有 Webview 检查方式从 Composer 和管理页正常入口测试窄栏、键盘、焦点恢复、状态及英文文案，包含确认、错误、工具提示和无障碍标签。 verify: npm run build && node scripts/checkWorktreeUi.mjs

## 4. 审查、提交与本地合并

- [x] 4.1 构建 Git 审查快照和选择性提交，按实际内容展示暂存、未暂存及未跟踪文件。用临时仓库验证部分选择、新增、删除、重命名、未选暂存保留、内容过期及提交失败后的实际索引状态。 verify: npm test -- test/worktreeDelivery.test.ts
- [x] 4.2 实现选择实际目标分支和 worktree、固定双方提交、待合入列表、结果树变化和冲突预览。测试目标未检出、快进、分叉、过期及预览对两边索引和工作文件的影响。 verify: npm test -- test/worktreeDelivery.test.ts
- [x] 4.3 实现目标目录合并及操作前后的复核，登记合并意图和结果。测试目标有本地或未保存改动、其他操作、预览后变化、同时触发、任务目录有剩余未提交改动、快进、常规合并和目标冲突。 verify: npm test -- test/worktreeDelivery.test.ts test/worktreeUi.test.ts
- [x] 4.4 接入 Review and Merge 面板的源目标与路径展示、多文件 Diff、选择文件、提交结果、过期更新和用户最终确认。从面板操作验证实际发送的宿主动作及受阻原因。 verify: npm test -- test/worktreeUi.test.ts test/worktreeDelivery.test.ts

## 5. 冲突修复与交付恢复

- [x] 5.1 从冲突预览启动任务目录合并，记录双方提交并从 Git 索引提取各阶段的路径、mode 和 blob。测试实际我方与对方方向、缺失阶段、二进制、删除或重命名、已有改动与预演现场不同。 verify: npm test -- test/worktreeConflict.test.ts
- [x] 5.2 接入所选 Provider、模型、会话上下文、结构化补丁结果和用户问答。用替代 Agent 断言真实三方输入、正确 cwd、只读执行、取消、失败、无可用补丁、能力不可用和需要产品决策时等待用户。 verify: npm test -- test/worktreeConflict.test.ts test/conversationInteractionController.test.ts
- [x] 5.3 接入宿主补丁校验、应用、实际 Diff 和已执行检查。测试有效补丁、跨根、非冲突路径、旧前像、外部同时编辑或暂存、权限变化及部分保存失败，并验证索引由用户确认后才变更。 verify: npm test -- test/worktreeConflict.test.ts test/vscodePatchHost.test.ts
- [x] 5.4 接入逐项审查、Open Merge Editor、手动处理、暂存、Continue Merge 和 Abort Merge。覆盖未解决项阻止继续、两处实际 Git 现场、重启、任务修复后重新预览，以及相同业务变更由用户最终确认合入。 verify: npm test -- test/worktreeConflict.test.ts test/worktreeUi.test.ts
- [x] 5.5 从 Git 重建管理页状态并核验旧收据。模拟 Git 成功后且收据写入前的退出、外部继续或中止、目标被改写，以及任务分支新增提交。 verify: npm test -- test/worktreeConflict.test.ts test/worktreeDelivery.test.ts

## 6. 清理与集成检查

- [x] 6.1 接入 Remove Worktree 与 Delete Branch 的独立确认和写入。测试关闭 Tab 保留目录、工作区或其他会话占用、脏文件、Git 锁定和进行中合并、待交付提交的阻塞，以及安全移除、独立删分支、历史恢复后目录失效。 verify: npm test -- test/worktreeGit.test.ts test/worktreeDelivery.test.ts test/conversationWorktree.test.ts test/worktreeUi.test.ts
- [x] 6.2 运行仓库检查以及 Worktree Webview 与 OpenSpec 集成校验。 verify: npm run check && node scripts/checkWorktreeUi.mjs && openspec validate add-conversation-worktree-management --strict --json

## Acceptance

- 在真实 VS Code 中从普通会话创建任务 worktree，再在另一 Tab 选择同仓库的外部 worktree。让两个 Tab 并行修改各自目录的同名文件，执行期间切换 Tab。确认工作文件、`@` 引用、项目 Plan 和 Diff 的路径各自正确。关闭后重开并重启 VS Code，从两个历史回合打开文件链接和多文件 Diff，仍命中原目录。
- 在两个任务中分别修改同一函数并添加各自的测试。先交付其中一项，再在另一项的 Review and Merge 中触发 Resolve with AI。确认使用所选真实后端及模型、在任务目录审查修复 Diff 和检查结果，继续任务合并后重新预览。最终合入目标分支并运行双方测试，确认两个有效行为均保留。
- 在目标分支实际检出的目录保留本地改动，再从任务会话尝试合并。确认面板显示具体阻塞原因，目标分支、索引、工作文件和任务目录的剩余改动保留。清理目标现场前后分别验证旧预览失效及重新确认。
- 制造一次合并冲突，用 Open Merge Editor 手动接管。保留未解决项时验证 Continue Merge 受阻。重启后确认管理页定位同一目录，再执行 Abort Merge 并核对 Git 现场。重新发起修复并完成继续，确认最终目标合并仍需用户确认。
- 缩窄侧栏，仅使用键盘打开 Worktree 选择器，切换菜单项并用 Escape 关闭。核对焦点回到入口，菜单项、按钮、标题、状态、错误、确认、工具提示和无障碍标签均为英文。
- 关闭已交付任务的 Tab，确认 worktree 仍在。分别确认 Remove Worktree 和 Delete Branch，核对目录及分支的实际变化。最后重开该任务历史，确认目录移除提示清楚且历史仍可读。
