import type { AgentMcpServer, AgentPermission, AgentProfile } from "../contracts/agent.js";
import { resolveCliCommand } from "./agentRunner.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";

/** Quote Windows batch arguments for cmd.exe, including its second parsing
 * pass through npm-style launchers. Never inspect or rewrite a launcher. */
export function piInvocation(command: string, args: readonly string[]): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return { command, args: [...args], windowsVerbatimArguments: false };
  const meta = /([()\][%!^"`<>&|;, *?])/g;
  const double = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(command);
  const quote = (arg: string): string => {
    let value = `"${arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1')}"`.replace(meta, "^$1");
    if (double) value = value.replace(meta, "^$1");
    return value;
  };
  return { command: process.env.ComSpec || process.env.comspec || "cmd.exe", args: ["/d", "/s", "/c", `"${normalize(command).replace(meta, "^$1")} ${args.map(quote).join(" ")}"`], windowsVerbatimArguments: true };
}

async function piInfo(command: string, flag: "--version" | "--help", cwd: string, signal?: AbortSignal): Promise<string> {
  const invocation = piInvocation(command, [flag, "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--offline"]);
  const { stdout } = await promisify(execFile)(invocation.command, invocation.args, {
    cwd, windowsHide: true, timeout: 10000, maxBuffer: 65536, ...(signal ? { signal } : {}), windowsVerbatimArguments: invocation.windowsVerbatimArguments
  });
  return stdout;
}

export async function piSupportsAppend(command: string, cwd: string, signal?: AbortSignal): Promise<boolean> {
  try {
    return /^\s*--append-system-prompt\s/m.test(await piInfo(command, "--help", cwd, signal));
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

export async function checkPiVersion(command: string, cwd: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  try {
    const version = await piInfo(command, "--version", cwd, signal);
    const match = /(?:^|\s)((\d+)\.(\d+)\.\d+(?:-[\w.-]+)?)(?:\s|$)/.exec(version.trim());
    if (!match || Number(match[2]) < 1 || (Number(match[2]) === 1 && Number(match[3]) < 4)) throw new Error("The associated Pi CLI must support the Pi 1.4 RPC interface. Configure a compatible Pi command.");
    return match[1]!;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.message.startsWith("The associated Pi CLI must")) throw error;
    throw new Error("The associated Pi command could not start or report its version. Check the command and CLI environment, then reconnect.");
  }
}

export function piCommand(profile: Pick<AgentProfile, "command" | "provider">): string {
  const command = resolveCliCommand(profile.command, profile.provider);
  if (!command) throw new Error(`Pi CLI '${profile.command}' was not found on PATH. Associate an installed Pi using Dext: Configure Agent.`);
  return command;
}
export function piExtraArguments(args: readonly string[]): string[] {
  for (let index = 0; index < args.length; index += 2) {
    if (args[index] !== "--append-system-prompt" || !args[index + 1]?.trim()) throw new Error("Pi extra arguments support only --append-system-prompt value pairs. Dext owns RPC, session, tools, and permissions.");
  }
  return [...args];
}

async function piOptionalFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("Pi prompt path is not a file.");
    await access(path, constants.R_OK);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Pi bypasses automatic discovery when any append arg is present.
 * piArguments always sets --no-approve, so discovery only uses the user file. */
export async function piAppendArguments(
  extra: readonly string[],
  instructions: string,
  agentDirectory = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")
): Promise<string[] | undefined> {
  // A batch launcher needs one argument without physical line breaks.
  const append = ["--append-system-prompt", instructions.replace(/\r?\n/g, " ")];
  if (extra.length) return [...piExtraArguments(extra), ...append];
  if (!isAbsolute(agentDirectory)) return undefined;
  try {
    const global = join(agentDirectory, "APPEND_SYSTEM.md");
    return await piOptionalFile(global) ? ["--append-system-prompt", global, ...append] : append;
  } catch {
    return undefined;
  }
}
export function piPermission(allowWrite: boolean, permission?: AgentPermission, trusted = false): AgentPermission {
  if (!allowWrite) return "read-only";
  if (!trusted) throw new Error("Pi writes require a trusted local workspace.");
  if (permission !== "full-access") throw new Error("Pi does not support Workspace write. Explicitly select Full access to edit files or run commands.");
  return "full-access";
}
export function piTools(permission: AgentPermission, result: boolean, platform: NodeJS.Platform = process.platform, trusted = false, sandbox = false): string[] {
  return ["read", "grep", "find", "ls", "dext_request_user_input", "dext_update_todos",
    ...(result ? ["dext_submit_result"] : []),
    ...(trusted ? ["dext_fetch"] : []),
    ...(trusted && sandbox && !result && permission === "read-only" ? ["dext_shell"] : []),
    ...(permission === "full-access" ? ["write", "edit", platform === "win32" ? "powershell" : "bash", "mcp__*"] : [])];
}
/** Tools that write files or run commands. A plugin turn declares every tool
 * so the packages' own tools reach the model, so these stay excluded from a
 * read-only turn (the Pi extension blocks them again at call time). */
const PI_WRITE_TOOLS = "write,edit,bash,powershell";

export function piArguments(options: {
  extensionPath: string; sessionDirectory: string; sessionPath?: string; trusted: boolean;
  permission: AgentPermission; result?: boolean; ephemeral?: boolean; extra?: readonly string[];
  sandbox?: boolean;
  skills?: readonly string[]; plugins?: readonly string[]; mcpServers?: readonly AgentMcpServer[];
}): string[] {
  const plugins = options.plugins ?? [];
  const readOnly = options.permission === "read-only";
  // The Dext extension registers the host's own servers as `dext_<name>`, and Pi
  // declares their tools as `mcp__<server>__<tool>`. Naming them in the allowlist
  // keeps them in a read-only turn and drops every server from the user's own
  // mcp.json, which Pi would otherwise connect too.
  const hostMcp = (options.mcpServers ?? []).map((server) => `mcp__dext_${server.name.replace(/[^A-Za-z0-9_]/g, "_")}__*`);
  return [...piExtraArguments(options.extra ?? []), "--mode", "rpc", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--offline",
    ...(options.skills ?? []).flatMap((file) => ["--skill", file]),
    ...(!options.trusted ? ["--no-context-files"] : []),
    "--extension", options.extensionPath,
    ...plugins.flatMap((path) => ["--extension", path]),
    ...(options.permission === "full-access" || hostMcp.length ? ["--extension", "builtin:mcp"] : ["--no-mcp"]),
    ...(plugins.length
      ? ["--tools", "*", ...(readOnly ? ["--exclude-tools", PI_WRITE_TOOLS] : [])]
      : ["--tools", [...piTools(options.permission, Boolean(options.result), process.platform, options.trusted, options.sandbox), ...(readOnly ? hostMcp : [])].join(",")]),
    ...(options.result || options.ephemeral ? ["--no-session"] : ["--session-dir", options.sessionDirectory, ...(options.sessionPath ? ["--session", options.sessionPath] : [])])];
}
