import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import * as vscode from "vscode";
import { insideRoot } from "../node/localPath.js";
import type { DeterministicHandler } from "../../features/dextApi/contracts/runtime.js";
import type { TerminalResult } from "../../shared/contracts/types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
/** A command that ignores SIGTERM must not keep the run waiting for a `close`
 * that never comes: escalate to SIGKILL, then answer anyway. */
const KILL_ESCALATION_MS = 3_000;

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`terminal requires a nonempty '${name}'.`);
  }
  return value;
}

/** MAX_TIMEOUT_MS stays a hard ceiling: a configured value above it is a
 * mistake, not a request to let a runaway command live longer. */
function configuredDefaultTimeout(): number {
  const value = vscode.workspace
    .getConfiguration("dext")
    .get<number>("terminal.defaultTimeoutMs", DEFAULT_TIMEOUT_MS);
  return Number.isInteger(value) && value > 0 && value <= MAX_TIMEOUT_MS ? value : DEFAULT_TIMEOUT_MS;
}

function timeoutValue(value: unknown): number {
  const timeout = value === undefined ? configuredDefaultTimeout() : value;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT_MS) {
    throw new Error(`terminal timeout_ms must be an integer from 1 to ${MAX_TIMEOUT_MS}.`);
  }
  return timeout;
}

function environmentValue(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("terminal env must be an object of string values.");
  }
  const environment: Record<string, string> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`terminal env has an invalid variable name: ${name}.`);
    if (typeof entry !== "string") throw new Error(`terminal env '${name}' must be a string.`);
    environment[name] = entry;
  }
  return environment;
}

/** Windows keeps the drive-letter case a path was opened with, and VS Code reports
 * the folder from a file URI (`file:///c%3A/repo`), so `c:\repo` is what reaches
 * `cwd` here. Tools that key their module graph by path string then load one copy
 * through `c:\repo` and another through the on-disk `C:\repo`: Vite and Vitest do
 * this, and every test file failed with "Vitest failed to find the default suite"
 * before a single test ran. `native` realpath returns the on-disk spelling. */
function diskPath(target: string): string {
  return realpathSync.native(target);
}

function trustedWorkspaceRoot(): string {
  if (!vscode.workspace.isTrusted) {
    throw new Error("terminal requires a trusted workspace.");
  }
  const folders = vscode.workspace.workspaceFolders;
  if (!folders?.length || folders.some((folder) => folder.uri.scheme !== "file")) {
    throw new Error("terminal requires a local file workspace.");
  }
  return diskPath(folders[0]!.uri.fsPath);
}

function workspaceCwd(root: string, value: unknown): string {
  const requested = value === undefined ? "." : requiredString(value, "cwd");
  const cwd = diskPath(resolve(root, requested));
  if (!insideRoot(root, cwd)) {
    throw new Error("terminal cwd must stay inside the current workspace.");
  }
  if (!statSync(cwd).isDirectory()) {
    throw new Error("terminal cwd must be a directory.");
  }
  return cwd;
}

function appendLimited(current: string, chunk: Buffer, decoder: StringDecoder): string {
  const remaining = MAX_OUTPUT_BYTES - Buffer.byteLength(current);
  if (remaining <= 0) return current;
  // The decoder holds an incomplete multi-byte character back instead of
  // emitting U+FFFD where the byte budget cuts one in half.
  const value = decoder.write(chunk.subarray(0, remaining));
  return chunk.length > remaining ? `${current}${value}\n[output truncated]` : current + value;
}

export function execute(command: string, cwd: string, timeoutMs: number, environmentOverrides: Readonly<Record<string, string>>,
  processOptions?: { args: string[]; signal?: AbortSignal; onUnverified(): void }): Promise<TerminalResult> {
  return new Promise((complete, reject) => {
    const started = performance.now();
    const environment = {
      ...process.env,
      TERM: process.env.TERM ?? "xterm-256color",
      // No FORCE_COLOR here: it made every spawned tool believe it writes to a
      // terminal, so `npm run check` inside Dext colored `util.inspect` output and
      // tests comparing exact kernel output failed only under Dext. Git keeps its
      // color through the config below, which is the case that needs it.
      GIT_PAGER: "cat",
      ...environmentOverrides,
      ...( /^\s*git(?:\s|$)/i.test(command)
        ? {
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "color.ui",
            GIT_CONFIG_VALUE_0: "always"
          }
        : {})
    };
    processOptions?.signal?.throwIfAborted();
    const child = spawn(command, processOptions?.args ?? [], {
      cwd,
      shell: !processOptions,
      windowsHide: true,
      detached: process.platform !== "win32",
      env: environment,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    const terminate = (force: boolean) => {
      if (!child.pid) {
        child.kill();
        return;
      }
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore"
        });
        return;
      }
      try {
        // `detached` above makes the child a process-group leader, so this also
        // reaches the commands it started.
        process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM");
      } catch {
        child.kill(force ? "SIGKILL" : "SIGTERM");
      }
    };
    /** Ends the call once, and stops both timers with it. */
    const release = () => {
      if (settled) return false;
      settled = true;
      processOptions?.signal?.removeEventListener("abort", stop);
      clearTimeout(timer);
      if (escalation) clearTimeout(escalation);
      return true;
    };
    const finish = (code: number | null) => {
      if (!release()) return;
      const exitCode = timedOut ? -1 : (code ?? -1);
      complete({
        kind: "terminal",
        status: timedOut ? "timed_out" : exitCode === 0 ? "succeeded" : "failed",
        command,
        cwd,
        exit_code: exitCode,
        stdout,
        stderr,
        duration_ms: performance.now() - started
      });
    };
    const stop = () => {
      if (settled || timedOut) return;
      timedOut = true;
      terminate(false);
      escalation = setTimeout(() => {
        terminate(true);
        if (processOptions) {
          escalation = setTimeout(() => { processOptions.onUnverified(); finish(null); }, KILL_ESCALATION_MS);
        } else finish(null);
      }, KILL_ESCALATION_MS);
    };
    const timer = setTimeout(stop, timeoutMs);
    processOptions?.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk: Buffer) => { stdout = appendLimited(stdout, chunk, stdoutDecoder); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = appendLimited(stderr, chunk, stderrDecoder); });
    child.on("error", (error) => {
      if (release()) reject(error);
    });
    child.on("close", (code) => finish(code));
  });
}

export const terminalRunHandler: DeterministicHandler = async ({ arguments: args }) => {
  const command = requiredString(args.command, "command");
  const root = trustedWorkspaceRoot();
  const cwd = workspaceCwd(root, args.cwd);
  const timeoutMs = timeoutValue(args.timeout_ms);
  return execute(command, cwd, timeoutMs, environmentValue(args.env));
};
