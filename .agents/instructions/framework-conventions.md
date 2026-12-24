# 框架约定

Dext 是基于 VS Code Extension API 的 TypeScript 扩展。界面使用 VS Code 原生控件和 Webview。Webview 采用 HTML、CSS、TypeScript 和原生 DOM，Monaco Editor 用于代码编辑。`package.json` 声明 VS Code 兼容范围 `^1.106.0`，`package-lock.json` 锁定 TypeScript 5.9.3、esbuild 0.25.12 和 Monaco Editor 0.56.0。

## 扩展宿主与功能模块

- 在 `package.json` 的 `contributes` 中声明命令、视图和配置，在 `src/extension.ts` 注册宿主入口，并通过 `context.subscriptions` 管理注册项和宿主资源的释放。应用组装放在 `src/app/`，由 `application.ts` 连接运行时与宿主适配器，由 `sidebarProvider.ts` 管理侧栏 Webview。
- 按职责把功能放在 `src/features/<slice>/`。`contracts/` 放契约与校验，`domain/` 和 `knowledge/` 放与宿主无关的逻辑，`presentation/` 负责生成展示内容。Node 或 VS Code 操作放在 `host/`，DOM 交互放在 `browser/`。跨功能协作优先通过 `contracts/`、`domain/` 或由 `src/app/` 注入接口。契约按主题拆分并直接导入具体文件。
- 通用环境适配放在 `src/platform/` 的 `vscode/`、`node/`、`browser/` 或 `editor-tabs/`。跨功能且与环境无关的代码放在 `src/shared/` 的 `contracts/`、`protocol/`、`ui/` 或 `lib/`。Code 和自定义 API 的 Node 子进程、模块加载及进程协议放在 `src/runner/`，由应用层组装，内核不反向依赖应用或功能模块。

## Webview 与消息

- `src/webview/main.ts` 组装侧栏浏览器入口，功能交互放在所属功能的 `browser/`，共用控件优先复用 `src/shared/ui/`。编辑器标签沿用 `src/platform/editor-tabs/` 的管理和页面模板，通过 `webview.asWebviewUri` 引用本地资源，并沿用现有 CSP 和脚本 nonce。
- Webview 通过 `postMessage` 请求宿主执行文件、Git 或 VS Code 操作。沿用有类型的消息契约，宿主以 `unknown` 接收并在分派前用 Zod 校验。例如新增侧栏会话操作时，在 `src/features/conversations/contracts/protocol.ts` 定义消息，由 `src/platform/webviewProtocol.ts` 聚合，`src/app/sidebarProvider.ts` 校验后交给对应功能处理。

## 共享 UI 契约

- 内置页面与用户脚本优先使用 `src/shared/ui/api/uiComponents.ts` 中的同一组 `ui` 构建器。缺少通用能力时先扩展共享契约。原生属性、宿主权限和页面专用事件留在适配器或业务层。
- 在 `src/shared/ui/contracts/uiView.ts` 或 `uiComposition.ts` 定义组件属性和合法子项，在 `UI_COMPONENTS` 登记名称与说明。复用这些规则生成声明和 API 参考。新增属性时同时核对本地渲染、脚本校验及历史回放，保留已有脚本的兼容性。详见 [UI 架构](../../docs/ui-architecture.zh-CN.md)。

## 构建与验证

- 通过 `esbuild.mjs` 维护构建入口。扩展入口输出为 `dist/extension.js`（CommonJS），Webview 独立打包到 `dist/webview/`，工作流内核保留独立的 `.mjs` 入口。修改模块归属或导入时运行 `npm run check:source`，修改构建入口或静态资源时运行 `npm run check:build`，修改扩展激活或宿主注册时运行 `npm run test:host`。
- 遵循 [TypeScript 编码规范](coding-standards.md) 和 `AGENTS.md` 的测试范围。测试宿主对 `dext/api/*` 的加载、执行或隔离时，使用临时工作区中的最小脚本或 `test/fixtures/` 中的独立脚本，断言 `src/` 的行为。
