import { spawn } from "node:child_process";

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run this script with npm run check:source, npm run check:build, or npm run vscode:prepublish.");

function runNode(args, label) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: "inherit" });
    child.once("error", (error) => {
      console.error(`Could not start ${label}: ${error.message}`);
      resolve(1);
    });
    child.once("close", (code) => resolve(code ?? 1));
  });
}

function runCheck(name, ...args) {
  return runNode([npmCli, "run", name, ...args], `npm run ${name}`);
}

async function runChecks(...checks) {
  const results = await Promise.all(checks);
  return results.find((code) => code !== 0) ?? 0;
}

if (process.argv[2] === "--source") {
  const boundaries = await runNode(["scripts/checkModuleBoundaries.mjs"], "module boundary check");
  process.exitCode = boundaries || await runChecks(
    runCheck("lint", "--", ...process.argv.slice(3)),
    runCheck("typecheck")
  );
} else if (process.argv[2] === "--build") {
  const build = await runCheck("build");
  if (build) {
    process.exitCode = build;
  } else {
    process.exitCode = await runChecks(
      runNode([npmCli, "run", "generate:dext-types", "--", "--check"], "dext declaration check"),
      runNode(["scripts/generateApiReference.mjs", "--check"], "API reference check"),
      runCheck("test:build-assets")
    );
  }
} else {
  // Some tests read dist/. Wait for the new package artifacts before running them.
  const checks = await runChecks(runCheck("check:source", "--", "--concurrency", "3"), runCheck("check:build"));
  process.exitCode = checks || await runCheck("test:package") || await runCheck("check:perf");
}
