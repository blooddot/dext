# 依赖

## 包管理器与锁文件

- 使用 `mise.toml` 固定的 Node.js 22.23.2 和 npm。在仓库根目录运行 `npm ci`，按根目录的 `package-lock.json` 安装扩展的开发与构建依赖。遵循根目录 `.npmrc` 的 `ignore-scripts=true`，选用能在该配置下正常安装和构建的依赖。
- 按使用方维护清单与锁文件。扩展使用根目录的 `package.json` 和 `package-lock.json`。`.dext/api/` 的工作流依赖直接声明在 `.dext/package.json`，在 `.dext/` 中安装并更新 `.dext/package-lock.json`。`scripts/monaco-ref-lab/` 有自己的清单和锁文件，按该目录的 `README.md` 启动和验证。

## 新增与更新依赖

- 优先复用当前运行环境的标准库和已声明的依赖。确需新增时，在变更说明中写明用途，以及现有方案无法满足的需求。
- 将运行时代码直接使用的库放入 `dependencies`，将仅供构建、测试或类型检查使用的包放入 `devDependencies`。例如，根目录的 `zod` 属于 `dependencies`，`vitest` 和由 `esbuild.mjs` 打包的 `monaco-editor` 属于 `devDependencies`。只有在安装失败或包缺失时仍能正常运行的依赖才放入 `optionalDependencies`。
- 修改对应的 `package.json` 后，在同一目录运行 `npm install` 更新锁文件。只需刷新锁文件时使用 `npm install --package-lock-only`。检查直接依赖和传递依赖的版本变化，移除无关变动，并将清单和锁文件一同提交。
- 按实际加载位置检查兼容性。扩展宿主和 Code 内核需兼容 `package.json` 声明的 VS Code `^1.106.0` 与 `esbuild.mjs` 的 `node20` 构建目标，Webview 依赖需兼容浏览器构建。VSIX 使用 `vsce package --no-dependencies` 并排除 `node_modules/`，因此要确认运行时所需的代码和资源由 `esbuild.mjs` 打包或复制到 `dist/`。
- 根目录依赖变更后运行 `npm ci` 和受影响的测试。影响扩展运行时或随包资源时运行 `npm run check:build`。仅调整 `.dext/` 的类型依赖时，按需运行 `npm run check:workspace-types`。
