import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { resolveCliCommand } from "../../components/cliCommand.js";

/** A batch shim would parse model input outside the sandbox. */
export function piSandboxCommand(): string | undefined {
  const cli = resolveCliCommand(process.platform === "win32" ? "codex.exe" : "codex", "codex");
  return cli && isAbsolute(cli) ? cli : undefined;
}

/** No model request, login or shell fallback. An unsupported profile fails closed. */
export function runPiSandbox(cli: string, cwd: string, command: string, signal: AbortSignal): Promise<unknown> {
  const shell = process.platform === "win32"
    ? [resolveCliCommand("pwsh.exe", "pi") ?? "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command]
    : ["/bin/bash", "--noprofile", "--norc", "-c", command];
  const args = ["sandbox", "--permission-profile", ":read-only", "--cd", cwd, "--", ...shell];
  return new Promise(resolve => {
    const child = execFile(cli, args, { cwd, signal, windowsHide: true, timeout: 30_000, maxBuffer: 256 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ status: "rejected", stdout, stderr, diagnostics: error.killed ? "Command timed out or exceeded the output limit." : error.code });
        } else resolve({ status: "ok", stdout, stderr });
      });
    child.stdin?.end();
  });
}
