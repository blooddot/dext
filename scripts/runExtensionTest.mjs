import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";

const root = fileURLToPath(new URL("..", import.meta.url));
const configured = process.env.VSCODE_EXECUTABLE_PATH;
const defaultExecutable = process.platform === "win32"
  ? join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe")
  : process.platform === "darwin"
    ? "/Applications/Visual Studio Code.app/Contents/MacOS/Electron"
    : "/usr/bin/code";
const vscodeExecutablePath = configured || defaultExecutable;
const useDownloadedBuild = process.env.DEXT_TEST_DOWNLOAD === "1";

if (!useDownloadedBuild && !existsSync(vscodeExecutablePath)) {
  throw new Error("VS Code executable not found. Set VSCODE_EXECUTABLE_PATH to run the host test.");
}

// The host regenerates declarations, edits its project and adds an MCP fixture.
// Never race the installed extension's watcher in the developer's workspace.
const workspace = await mkdtemp(join(tmpdir(), "dext-extension-test-"));
try {
  await cp(join(root, "package.json"), join(workspace, "package.json"));
  await cp(join(root, "node_modules", "@types", "node"), join(workspace, ".dext", "node_modules", "@types", "node"), { recursive: true });
  await runTests({
    extensionTestsEnv: { ELECTRON_RUN_AS_NODE: undefined },
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, "dist", "extensionHostTest.js"),
    launchArgs: [workspace, "--disable-extensions", "--skip-welcome", "--skip-release-notes"],
    ...(useDownloadedBuild ? { version: "stable" } : { vscodeExecutablePath })
  });
} finally {
  await rm(workspace, { recursive: true, force: true, maxRetries: 5 });
}
