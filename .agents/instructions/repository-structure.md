# 仓库结构

## 确定目录归属

- 新增文件前，先查看 `package.json` 的入口和 `contributes`，再沿调用路径确认功能归属。`src/extension.ts` 负责 VS Code 扩展激活和注册，`src/app/` 组装服务与宿主适配器，`src/webview/main.ts` 组装侧栏浏览器入口。
- 功能代码放在 `src/features/<slice>/`。`contracts/` 放契约与校验，`domain/` 和 `knowledge/` 放与运行环境无关的逻辑，`presentation/` 生成展示内容，`host/` 处理 Node 或 VS Code 操作，`browser/` 处理 DOM 交互。
- 通用环境适配放在 `src/platform/` 对应的 `vscode/`、`node/`、`browser/` 或 `editor-tabs/`。跨功能且与环境无关的代码放在 `src/shared/` 的 `contracts/`、`protocol/`、`ui/` 或 `lib/`。Code 和自定义 API 的子进程、模块加载及进程协议由 `src/runner/` 负责。
- 测试放在 `test/`，可复用的独立夹具放在 `test/fixtures/`。`.dext/api/` 保存本项目的自定义工作流，由 `.vscodeignore` 排除在扩展包之外。验证 `dext/api/*` 的加载、执行或隔离时，使用独立夹具或临时工作区中的最小脚本，断言对应的 `src/` 行为。

## 跨模块依赖

- 跨功能协作通过对方的 `contracts/`、`domain/`，或由 `src/app/` 注入窄接口。契约按主题拆分，直接导入具体文件，例如 `src/features/conversations/contracts/protocol.ts`，相对导入沿用 `.js` 扩展名。已有宿主间特例和仅类型导入特例以 `scripts/checkModuleBoundaries.mjs` 中的登记为准。
- 纯逻辑使用与环境无关的契约和工具。`src/shared/` 的仓库内依赖限于自身，`src/runner/` 的仓库内依赖限于自身和 `src/shared/`。平台适配器保持独立于应用组装和功能实现。
- Webview 通过类型化消息请求宿主执行文件、Git 或 VS Code 操作。例如，会话消息由 `src/features/conversations/contracts/protocol.ts` 定义，经 `src/platform/webviewProtocol.ts` 聚合，由 `src/app/sidebarProvider.ts` 校验并分派。

## 修改源码与构建产物

- `esbuild.mjs` 和 `scripts/` 中的生成器负责生成 `dist/`。修改相应源码、构建入口或生成器，再运行 `npm run build`。例如，扩展入口由 `src/extension.ts` 构建为 `dist/extension.js`。
- 调整目录归属或导入后运行 `npm run check:source`，检查模块边界和运行时循环依赖。修改构建入口、静态资产或打包规则后运行 `npm run check:build`。
