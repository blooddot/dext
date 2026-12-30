# AGENTS.md

## 自定义 API

创建或修改 `.dext/api/` 下的工作流前，先阅读手册的[自定义 API](.dext/handbook/workflows.md#自定义-api) 章节，并遵循其中的结构规范。

## 测试范围

- 项目测试只验证 `src/` 实现的行为及其构建产物，包括扩展宿主、Code 运行时、模块加载、内置方法和界面。
- `.dext/api/` 下的真实自定义工作流脚本是项目资源。脚本本身的业务行为不属于项目测试或打包检查的覆盖范围。
- 测试宿主对 `dext/api/*` 的加载、执行或隔离时，在临时工作区创建最小脚本，或使用 `test/fixtures/` 中的独立脚本。断言所对应的 `src/` 行为。

## 测试编写

- 用能验证目标行为的最小测试层。纯逻辑直接调用入口，只有验证进程、Git、文件系统或 Webview 的交互时才启动对应依赖。优先复用现有测试夹具，只替换被测范围之外的依赖。
- 按准备、执行、断言组织用例（Arrange、Act、Assert）。用例名写出条件和可观察结果。多个输入走相同流程时用 `it.each`，每一项应覆盖一个有意义的输入或边界。错误用例断言具体错误码、状态或结果。
- 用假时钟验证时间策略。真实进程和交互等待明确的事件、回执或状态，并给等待设置超时。每例隔离临时文件、环境变量和 mock，清理资源并恢复状态。
- 根据改动风险检查成功、失败和边界分支。用 `npm run test:coverage -- <测试文件>` 查看受影响的 `src/` 分支。报告反映 Vitest 进程内的执行路径，子进程和真实宿主的行为由集成用例验证。优化耗时时，用相同筛选实测改动前后的结果。

[Google 测试范围](https://abseil.io/resources/swe-book/html/ch11.html) · [Google 单元测试实践](https://abseil.io/resources/swe-book/html/ch12.html) · [Vitest 假时钟](https://v4.vitest.dev/guide/mocking/timers) · [Vitest 覆盖率](https://v4.vitest.dev/guide/coverage)

<!-- dext-project-instruction-index:start -->
## Project instructions

- Before writing or modifying code, read [coding-standards.md](.agents/instructions/coding-standards.md) first.
- Before modifying framework code, read [framework-conventions.md](.agents/instructions/framework-conventions.md) first.
- Before writing or running tests, read [test-framework.md](.agents/instructions/test-framework.md) first.
- Before writing or modifying tests, read [test-writing.md](.agents/instructions/test-writing.md) first.
- Before deciding what to test, read [test-scope.md](.agents/instructions/test-scope.md) first.
- Before adding or moving files or changing module boundaries, read [repository-structure.md](.agents/instructions/repository-structure.md) first.
- Before building, linting, or verifying changes, read [build-and-checks.md](.agents/instructions/build-and-checks.md) first.
- Before adding, updating, or resolving dependencies, read [dependencies.md](.agents/instructions/dependencies.md) first.
<!-- dext-project-instruction-index:end -->
