# 内置操作维护指南

方法的完整签名和默认值由 `DEXT_METHODS` 生成。表中的方法对应 `src/app/operations/<命名空间>/<方法>.ts`，测试位于 `test/<名称>.test.ts`。调用可传 `echo` 控制输出，确认和权限不受其影响。

| 方法 | 入口或参数 | 权限与副作用 | 测试 |
| --- | --- | --- | --- |
| `api.create` | 资源页同名操作 | 表单与差异审核 | resourceDocuments |
| `api.refactor` | 资源页同名操作 | 表单与差异审核 | resourceDocuments |
| `api.list` | 资源页同名操作 | 读取 | resourceDocuments |
| `api.check` | 资源页同名操作 | 读取 | resourceDocuments |
| `api.references` | 资源页同名操作 | 读取 | resourceDocuments |
| `api.edit` | 资源页同名操作 | 表单与差异审核 | resourceDocuments |
| `api.format` | 资源页同名操作 | 编辑器修改 | resourceDocuments |
| `api.delete` | 资源页同名操作 | 确认删除 | resourceDocuments |
| `api.flow` | path, scope | 读取 | apiFlow |
| `api.verify` | mcp | 连接已配置服务 | mcpRegistry |
| `problems.list` | path, severity, source, limit | 读取 | vscodeSelectionActions |
| `problems.fix` | ids, path, severity, input | 确认补丁 | codeRepair |
| `review.collect` | ids, interactive | 读取 | diffComments |
| `review.fix` | ids, input | 确认补丁 | codeRepair |
| `skills.list` | scope | 读取 | skillPackOperations |
| `skills.check` | pack, scope | 读取上游 | skillPackOperations |
| `skills.upgrade` | pack, scope | 确认替换 | skillPackOperations |
| `skills.install` | pack, scope | 确认脚本 | skillPackOperations |
| `skills.update` | pack, scope | 确认脚本 | skillPackOperations |
| `history.list` | query, archived, offset, limit | 读取 | historyOperations |
| `history.changes` | sessionId, turnId | 读取 | historyOperations |
| `history.export` | sessionId, turnId, save | 按需选择保存 | historyOperations |
| `history.summarize` | sessionId, turnId | 确认发送范围 | historyOperations |

## 入口归属

- 已开放。资源页的创建、编辑、重构、范围检查、引用、格式化、删除和查询走 api。计划生成与执行走 plan、executePlan。选区和文件引用复用 ref。
- 本次新增。资源详情的流程查询、问题修复、Diff 审查修复、包检查和升级、两种包脚本、MCP 连接验证以及历史变更、导出和总结走 Code。列表查询可从脚本组合。
- 保留原生。侧栏输入和执行生命周期、草稿保存与撤销、计划验收、通知、模型与外观、工作区信任及凭据、会话标签和历史管理、差异导航、复制、粘贴和引用插入保持现有交互。
- 暂缓。跨会话启用偏好、MCP 配置生成和授权、历史全文搜索、自动审查和版本回退需要另行定义目标和权限。

## 实现约定

命名空间表示领域，公开方法优先用单个完整单词，目标放在平铺参数中。入口用同名具名函数编排，通过 `index.ts` 聚合。仅保留字 `delete` 和 `export` 分别映射到 `deleteResource` 和 `exportHistory`。单次模型调用与参数准备、解析、确认、提交分离。共享步骤靠近使用方，宿主通过 `OperationCall` 注入，Code 内核不依赖 VS Code。

新增方法时同步 `DEXT_METHODS`、`operationResults`、类型目录和 `codeOperations.ts` 的宿主映射。使用 `builtinActionCode` 生成公开目标的字面量调用，避免嵌入凭据与正文。评估静默结果、历史副本、复制和停止行为。在独立夹具中测试结构、命名空间导入、结果校验及实际副作用，再运行 `npm run check`、`npm run test:host` 和界面检查。
