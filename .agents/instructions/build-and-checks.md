# Build & Checks

## 查找并运行命令

从仓库根目录 `.` 执行。使用 `mise.toml` 固定的 Node.js 22.23.2，按 `package-lock.json` 运行 `npm ci`。运行 Git worktree 集成测试需要可用的 `git`。命令以根目录 `package.json` 的 `scripts` 为准。

| 检查 | 命令 | 范围 |
| --- | --- | --- |
| 构建 | `npm run build` | 通过 `esbuild.mjs` 重新生成 `dist/` 中的扩展、Code 内核、Webview、声明和 API 参考。持续构建用 `npm run watch`。 |
| 类型检查 | `npm run typecheck` | 使用 TypeScript 5.9.3 执行 `tsc --noEmit`，范围由根目录 `tsconfig.json` 定义。 |
| Lint | `npm run lint` | 使用 ESLint 9.39.1 检查 `src/` 和 `test/`，应用 `eslint.config.mjs` 中的规则和排除项。 |
| 测试 | `npm test` | 使用 Vitest 4.1.10 运行 `vitest.config.mjs` 中的 `default` 和 `git-worktree` 测试。单文件示例为 `npm test -- test/agentTimeout.test.ts`，监听模式用 `npm run test:watch`。 |
| 源码检查 | `npm run check:source` | 检查模块边界和运行时循环依赖，再运行 lint 和类型检查。 |
| 构建检查 | `npm run check:build` | 重新构建并校验发布声明、API 参考、Webview 资源及 VSIX 文件清单。 |
| 综合检查 | `npm run check` | 依次运行 `check:source`、`npm test`、`check:build`。 |
| 打包 | `npm run package` | `vscode:prepublish` 先完成源码和构建检查，再运行 `test:package`。该测试命令按标签筛选 worktree 用例，保留 `worktree-smoke`。通过后在 `release/` 下生成 VSIX。 |

## 验证改动

- 从覆盖改动的最小检查开始。调整目录归属或导入时运行 `npm run check:source`。修改构建入口、生成文件、静态资源或打包规则时运行 `npm run check:build`。跨模块或影响发布产物的改动运行 `npm run check`。
- `npm run check` 在构建前运行测试。验证新生成的 Code 内核、加载器或运行时时，先运行 `npm run build`，再运行 `npm test -- test/dextHost.test.ts test/dextKernelBundle.test.ts`。缺少构建产物时，构建版内核用例会跳过。
- 项目测试覆盖 `src/` 的行为及其构建产物。验证宿主对 `dext/api/*` 的加载、执行或隔离时，使用临时工作区里的最小脚本或 `test/fixtures/` 中的独立夹具。`.dext/api/` 中真实工作流的业务行为排除在项目测试和打包检查之外。工作区声明可用 `npm run check:workspace-types` 单独检查。
- 按风险验证成功、失败和边界场景。用 `npm run test:coverage -- test/agentTimeout.test.ts` 这类命令查看相关 `src/` 分支。V8 报告反映 Vitest 进程内的执行路径，子进程和真实宿主行为由对应的集成用例验证。比较耗时时使用相同的筛选条件。
- 修改扩展激活、命令或视图注册，以及依赖真实 Webview 的行为时，运行 `npm run test:host`。该命令先构建，再启动 VS Code 扩展宿主。自定义安装路径用 `VSCODE_EXECUTABLE_PATH`，需要下载测试版本时设置 `DEXT_TEST_DOWNLOAD=1`。
- 检查构建后的页面布局和交互时，先运行 `npm run build`，再运行 `npm run check:ui`。会话相关场景可运行 `npm run check:ui:conversations`。浏览器路径未被自动找到时，设置 `DEXT_BROWSER` 指向 Chromium 或 Edge 的可执行文件。
- 记录实际运行的命令、结果及跳过项。需要安装 VSIX、连接外部服务或验证真实 Webview 的场景，在对应环境中验证并记录结果。
