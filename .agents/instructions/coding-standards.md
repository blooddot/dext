# TypeScript 编码规范

新增和修改 `src/`、`test/` 中的 TypeScript 代码时，遵循现有 API 契约和相邻模块的风格。项目使用 TypeScript 5.9.3，按 `tsconfig.json` 的 `strict`、`NodeNext` 和 `eslint.config.mjs` 的类型感知规则编写代码。

## 命名与变量

- 变量、函数、方法和属性用 `camelCase`，类、接口和类型别名用 `PascalCase`。模块级固定配置和上限等常量用 `UPPER_SNAKE_CASE`，例如 `MAX_FIELDS`。
- 函数名体现动作，变量名体现含义，必要时注明单位，例如 `loadUser`、`timeoutMs`。缩写按普通单词处理，例如 `loadHttpConfig`。已有协议字段和公开标识符沿用原名。
- 局部变量优先用 `const`，需要重新赋值时用 `let`。

## 函数与类型

- 可复用逻辑用具名函数声明，内联回调用箭头函数，只传递回调需要的参数。
- 让 TypeScript 推断含义明确的局部类型。公开 API 的参数和返回值在需要明确契约时显式标注。对象契约优先用 `interface`，联合类型和元组用 `type`。各状态携带不同数据时，用 `kind` 等判别字段建立联合类型。
- 读取 JSON、接收 Webview 消息或消费外部服务响应时，先以 `unknown` 接收，再用运行时校验缩窄类型。仅在有独立依据时使用类型断言。
- 按 `noUncheckedIndexedAccess` 处理索引取值可能为 `undefined` 的情况。按 `exactOptionalPropertyTypes` 区分省略属性与显式赋值 `undefined`。

## 类

- 用类封装实例状态和相关行为。无状态辅助函数放在模块作用域。字段在声明处或构造函数中初始化，直接保存依赖时可用构造函数参数属性。
- 内部状态用 `private`，无需重新赋值的字段用 `readonly`。仅为明确的子类扩展点使用 `protected`。
- getter 保持无副作用，修改状态或执行 I/O 用方法。省略冗余的空构造函数或只转发参数的构造函数。将实例方法交给回调时，用箭头函数包一层以保留 `this`。

## 模块、错误与注释

- 宿主的本地文件路径统一从 `src/platform/node/localPath.ts` 导入工具。比较路径用 `sameLocalPath`，建索引用 `localPathKey`，去重用 `uniqueLocalPaths`。CLI 可能返回符号链接的真实路径时，用 `lookupLocalPath` 查询索引。读取文件和调用 CLI 时传原始路径或对方返回的路径。
- 判断目录归属用 `insideRoot`，需要解析符号链接时用 `insideRealRoot`。URI、Git 路径和资源 ID 各自遵循所属协议。
- 启动可能指向 Windows 批处理的 Agent CLI 时复用 `src/platform/node/cliInvocation.ts`。回归用例覆盖真实入口两侧可能出现的不同拼写，例如 VS Code 传入小写盘符、CLI 返回大写盘符，或启动器路径包含空格。

- 共享 API 优先用命名导出，只导出调用方需要的符号。纯类型导入用 `import type`，同一条导入同时包含值和类型时给类型项加 `type`。相对导入其他 TypeScript 模块时，沿用仓库的 `.js` 扩展名。
- 预期分支沿用已有契约的返回值或状态。异常失败抛出 `Error` 或其子类。`try` 只包住需要处理的操作，读取捕获值的属性前先缩窄类型。按已有错误码处理可恢复的失败，其余错误继续抛出。需要补充上下文时，用 `cause` 保留原始错误。
- 用 JSDoc 记录公开 API 的行为和约束，在实现旁记录难以从代码看出的取舍。错误用例按 `AGENTS.md` 断言具体错误码、状态或结果。

当目录缺失在业务上表示空结果时，扩展宿主可以这样处理。

```ts
try {
  return await vscode.workspace.fs.readDirectory(directory);
} catch (error) {
  if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
    return [];
  }
  throw error;
}
```

使用 `npm run lint` 和 `npm run typecheck` 检查改动。
