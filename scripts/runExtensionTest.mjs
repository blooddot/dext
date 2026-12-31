import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";

const root = fileURLToPath(new URL("..", import.meta.url));
const configured = process.env.VSCODE_EXECUTABLE_PATH;
const defaultExecutables = process.platform === "win32"
  ? [join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe")]
  : process.platform === "darwin"
    ? ["Code", "Electron"].map(name => join("/Applications/Visual Studio Code.app/Contents/MacOS", name))
    : ["/usr/bin/code"];
const vscodeExecutablePath = (configured ? [configured] : defaultExecutables).find(existsSync);
const useDownloadedBuild = process.env.DEXT_TEST_DOWNLOAD === "1";

if (!useDownloadedBuild && !vscodeExecutablePath) {
  throw new Error("VS Code executable not found. Set VSCODE_EXECUTABLE_PATH to run the host test.");
}

// The host regenerates declarations, edits its project and adds an MCP fixture.
// Never race the installed extension's watcher in the developer's workspace.
const workspace = await mkdtemp(join(tmpdir(), "dext-extension-test-"));
const performanceCheck = process.argv.includes("--performance");
const isolated = performanceCheck ? await mkdtemp(join(tmpdir(), "dext-host-profile-")) : undefined;
try {
  let extensionPath = root;
  if (isolated) {
    // Observe actual activation even when it runs before the test entry point.
    extensionPath = join(isolated, "extension");
    await mkdir(extensionPath);
    for (const dir of ["dist", "media"]) {
      await symlink(join(root, dir), join(extensionPath, dir), process.platform === "win32" ? "junction" : "dir");
    }
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    await writeFile(join(extensionPath, "package.json"), JSON.stringify({ ...manifest, main: "./activation.cjs" }));
    await writeFile(join(extensionPath, "activation.cjs"), `const extension = require("./dist/extension.js");
exports.activate = async context => {
  const start = performance.now();
  await extension.activate(context);
  return { activationMs: performance.now() - start };
};
exports.deactivate = extension.deactivate;`);
  }
  await cp(join(root, "package.json"), join(workspace, "package.json"));
  await cp(join(root, "node_modules", "@types", "node"), join(workspace, ".dext", "node_modules", "@types", "node"), { recursive: true });
  await runTests({
    extensionTestsEnv: { ELECTRON_RUN_AS_NODE: undefined, DEXT_PERFORMANCE_TEST: performanceCheck ? "1" : "0", DEXT_PERF_NODE: process.execPath },
    extensionDevelopmentPath: extensionPath,
    extensionTestsPath: join(root, "dist", "extensionHostTest.js"),
    launchArgs: [workspace, ...(isolated ? ["--user-data-dir=" + join(isolated, "profile"), "--extensions-dir=" + join(isolated, "extensions")] : []), "--disable-extensions", "--skip-welcome", "--skip-release-notes"],
    ...(useDownloadedBuild ? { version: "stable" } : { vscodeExecutablePath })
  });
} finally {
  if (isolated) await rm(isolated, { recursive: true, force: true, maxRetries: 5 });
  await rm(workspace, { recursive: true, force: true, maxRetries: 5 });
}
