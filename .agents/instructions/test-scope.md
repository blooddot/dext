# 测试范围

## 覆盖哪些行为

- 从改动影响的入口验证 `src/` 的可观察行为，按风险覆盖成功、失败和边界场景。范围包括 `src/extension.ts` 的扩展激活和命令注册、`src/runner/` 的 Code 子进程和模块加载、`src/features/workflow/` 的内置方法，以及 `src/webview/` 和对应功能模块的界面交互。
- `.dext/api/` 下的真实自定义工作流是项目资源，其业务行为排除在项目测试和打包检查之外。验证宿主对 `dext/api/*` 的加载、执行或隔离时，在临时工作区创建最小脚本，或复用 `test/fixtures/` 中的独立脚本，断言对应的 `src/` 行为。模块解析场景可参考 `test/dextHost.test.ts`。
- 修改构建入口、生成文件或打包规则时，运行 `npm run check:build`，检查受影响的构建产物及 VSIX 文件清单。产物包括 `dist/extension.js`、`dist/dextLoader.mjs`、`dist/dextKernel.mjs`、`dist/` 下的运行时模块、`dist/webview/` 资源、`dist/dext.d.ts` 和 `dist/api-reference.json.br`。修改 Code 内核、加载器或运行时时，先运行 `npm run build`，再运行 `npm test -- test/dextHost.test.ts test/dextKernelBundle.test.ts`，验证源码与新构建产物的执行行为。

## 选择测试层级

- 使用 `package-lock.json` 锁定的 Vitest `4.1.10`。纯逻辑直接调用入口。验证子进程、Git、文件系统或 Webview 交互时，使用相应依赖做集成测试。优先复用 `test/fixtures/`，只替换被测范围之外的依赖，按准备、执行、断言组织用例。
- 修改扩展激活、命令或视图注册，以及依赖真实 Webview 的行为时，运行 `npm run test:host`。例如在 VS Code 扩展宿主中验证侧栏打开、Monaco worker 加载和消息往返。验证构建后页面的布局和交互时，先运行 `npm run build`，再用 `npm run check:ui` 执行浏览器检查。需要安装 VSIX 或连接外部服务的场景，在对应环境中做端到端或手动验证，并记录环境和结果。
- 用 `npm run test:coverage -- test/agentTimeout.test.ts` 这类单文件命令查看受影响的 `src/` 分支。V8 覆盖率报告反映 Vitest 进程内的执行路径，子进程和真实宿主的行为由相应的集成用例验证。
