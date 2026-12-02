# Vitest 测试约定

## 测试发现与运行

- 项目使用 `package-lock.json` 锁定的 Vitest 4.1.10，测试环境为 `node`。新增 TypeScript 用例放在 `test/` 下，文件名使用 `.test.ts`。`vitest.config.mjs` 的 `default` 项目匹配 `test/**/*.test.ts`，配置中列出的 Git worktree 测试由 `git-worktree` 项目运行。`.integration.test.ts` 同样符合发现规则。
- 从项目根目录运行 `npm test`。单文件示例为 `npm test -- test/agentTimeout.test.ts`，监听模式使用 `npm run test:watch`。`npm run test:package` 按标签筛选 worktree 用例，保留 `worktree-smoke`。扩展激活和宿主注册使用 `npm run test:host` 在 VS Code 扩展宿主中验证。
- 根据改动风险覆盖成功、失败和边界分支。用 `npm run test:coverage -- test/agentTimeout.test.ts` 查看相关 `src/` 分支。V8 报告反映 Vitest 进程内的执行路径，子进程和真实宿主的行为由集成用例验证。比较耗时时，前后使用相同筛选条件。

## 夹具与测试替身

- 测试范围限于 `src/` 的行为及其构建产物。测试宿主加载、执行或隔离 `dext/api/*` 时，在临时工作区创建最小脚本，或复用 `test/fixtures/` 中的独立脚本，断言对应的 `src/` 行为。`.dext/api/` 中真实工作流的业务行为排除在项目测试和打包检查之外。
- 选用能验证目标行为的最小测试层。纯逻辑直接调用入口，验证进程、Git、文件系统或 Webview 交互时才启动对应依赖。只替换被测范围之外的依赖。真实 Git 用例可复用 `test/fixtures/worktreeRepository.ts` 中的 `createWorktreeRepository()`。
- 从 `vitest` 显式导入用到的函数。按准备、执行、断言组织用例，用例名写明条件和可观察结果。多个有意义的输入共享执行和断言时用 `it.each`。错误用例断言具体错误码、状态或结果。

## 清理与时间相关测试

- 每例隔离临时文件、环境变量和 mock。用 `afterEach` 或 `finally` 清理资源，先释放宿主或结束子进程，再删除临时目录。参考 `test/dextHost.test.ts` 的清理顺序。使用 Git 夹具后调用并等待 `repo.cleanup()`。
- 用 `vi.stubEnv()` 修改环境变量后调用 `vi.unstubAllEnvs()`，用 `vi.spyOn()` 替换方法后调用 `vi.restoreAllMocks()`。复用 mock 时，按需清空调用记录或重置实现。
- 用 `vi.useFakeTimers()` 验证时间策略，显式推进时钟并断言时间边界前后的行为。定时回调还需要等待 Promise 时，使用 `await vi.advanceTimersByTimeAsync()`。在 `afterEach` 中恢复真实时钟。真实进程或交互应等待明确的事件、回执或状态，并设置超时。

```ts
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("fires the callback after the configured delay", () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  setTimeout(notify, 250);
  vi.advanceTimersByTime(249);
  expect(notify).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(notify).toHaveBeenCalledTimes(1);
});
```
