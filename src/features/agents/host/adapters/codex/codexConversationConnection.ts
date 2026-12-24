import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
// The client the App Server is told about is this extension, so its name, title and
// version come from the manifest a user reads in the Extensions view rather than from a
// literal that has to be remembered on every release. `src/features/mcp/host/mcpRegistry.ts` does the
// same for its own handshake.
import { displayName, name as packageName, version as packageVersion } from "../../../../../../package.json";
import { object } from "../../../domain/codexConversationEvents.js";
import { codexErrorMessage } from "../../../domain/codexError.js";
import { cliInvocation } from "../../../../../platform/node/cliInvocation.js";

const contextSupport = new Map<string, boolean>();

export interface CodexRpcMessage { id?: string | number | undefined; method: string; params: Record<string, unknown> }

/** Conversation connection uses the user's CLI configuration/login.
 * Stdio stays open for server requests. */
export class CodexConversationConnection {
  private child?: ChildProcessWithoutNullStreams;
  private buffer = "";
  private serverIdentity = "";
  private nextId = 0;
  private closed = false;
  private readonly pending = new Map<number, {
    resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(private readonly onMessage: (message: CodexRpcMessage) => void, private readonly onError: (error: Error) => void) {}

  async start(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<void> {
    const invocation = cliInvocation(command, args);
    const child = spawn(invocation.command, invocation.args, {
      cwd, env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.receive(chunk));
    // Do not retain stderr: providers may put account/configuration details there.
    child.stderr.resume();
    child.on("error", () => this.fail(new Error("Unable to launch Codex App Server. Check the configured CLI executable.")));
    child.on("exit", () => this.fail(new Error("Codex App Server exited before completing the turn.")));
    child.stdin.on("error", () => this.fail(new Error("Codex App Server input pipe closed.")));
    const { userAgent } = await this.request("initialize", {
      clientInfo: { name: packageName, title: displayName, version: packageVersion },
      capabilities: { experimentalApi: true }
    });
    if (typeof userAgent === "string") this.serverIdentity = userAgent;
    this.write({ method: "initialized", params: {} });
  }

  /** Older servers can silently ignore unknown turn fields. Inspect the CLI's
   * own schema before relying on optional fields for correctness. */
  async supportsAdditionalContext(command: string, cwd: string, env: NodeJS.ProcessEnv | undefined, signal: AbortSignal): Promise<boolean> {
    return this.supportsField("additionalContext", command, cwd, env, signal);
  }

  async supportsField(field: "lastTurnId" | "additionalContext", command: string, cwd: string, env: NodeJS.ProcessEnv | undefined, signal: AbortSignal): Promise<boolean> {
    if (!this.serverIdentity) return false;
    const key = JSON.stringify([command, this.serverIdentity, field]);
    const cached = contextSupport.get(key);
    if (cached !== undefined) return cached;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), "dext-codex-schema-"));
      const invocation = cliInvocation(command, ["app-server", "generate-json-schema", "--experimental", "--out", directory]);
      await promisify(execFile)(invocation.command, invocation.args,
        { cwd, env, signal, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, timeout: 10000 });
      const schema: unknown = JSON.parse(await readFile(join(directory, "v2", field === "lastTurnId" ? "ThreadForkParams.json" : "TurnStartParams.json"), "utf8"));
      const kinds = object(object(object(schema).definitions).AdditionalContextKind).enum;
      const supported = Boolean(object(object(schema).properties)[field])
        && (field !== "additionalContext" || (Array.isArray(kinds) && kinds.includes("application")));
      contextSupport.set(key, supported);
      return supported;
    } catch {
      signal.throwIfAborted();
      return false;
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error("Codex conversation connection is closed."));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out. Update the Codex CLI if this method is unsupported.`));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  respond(id: string | number, result: unknown): void { this.write({ id, result }); }
  reject(id: string | number): void {
    this.write({ id, error: { code: -32601, message: "This request is not supported by Dext." } });
  }

  private write(value: unknown): void {
    if (!this.closed) this.child?.stdin.write(`${JSON.stringify(value)}\n`);
  }

  private receive(chunk: string): void {
    if (this.closed) return;
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line) as Record<string, unknown>;
        if (typeof value.method === "string") {
          this.onMessage({ method: value.method, id: value.id as string | number | undefined,
            params: value.params as Record<string, unknown> ?? {} });
        } else if (typeof value.id === "number") {
          const pending = this.pending.get(value.id);
          if (!pending) continue;
          this.pending.delete(value.id); clearTimeout(pending.timer);
          const error = value.error;
          if (error) pending.reject(new Error(codexErrorMessage(error, "Codex rejected the request."), { cause: error }));
          else pending.resolve(value.result as Record<string, unknown> ?? {});
        }
      } catch { this.fail(new Error("Invalid Codex App Server message.")); return; }
    }
    if (this.buffer.length > 16 * 1024 * 1024) this.fail(new Error("Codex App Server message exceeded the buffer limit."));
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.close(error); this.onError(error);
  }

  close(error = new Error("Codex conversation connection closed.")): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear(); this.buffer = "";
    const child = this.child;
    if (!child) return;
    child.stdin.end(); child.stdout.destroy(); child.stderr.destroy();
    // `detached` above makes the App Server lead its own process group, so a
    // Stop also reaches the commands it started.
    const kill = setTimeout(() => {
      if (process.platform !== "win32" && child.pid) {
        try { process.kill(-child.pid); } catch { child.kill(); }
        return;
      }
      child.kill();
    }, 500);
    kill.unref(); child.once("exit", () => clearTimeout(kill));
  }
}
