import { join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { checkPiVersion, piAppendArguments, piArguments, piCommand, piExtraArguments, piPermission, piTools } from "../src/features/agents/host/adapters/pi/piCommand.js";

describe("associating an installed Pi command", () => {
  it("offers the Dext bridge tools to a trusted read-only turn", () => {
    expect(piTools("read-only", false, "win32", true)).toContain("dext_request_user_input");
    const args = piArguments({ extensionPath: "pi.mjs", sessionDirectory: "sessions", permission: "read-only", trusted: true });
    expect(args).toContain("--no-mcp");
    expect(args[args.indexOf("--tools") + 1]).not.toMatch(/(?:^|,)(?:write|edit|bash|powershell|mcp__\*)(?:,|$)/);
  });
  it("keeps only the host's own MCP tools in a read-only turn that has them", () => {
    const server = { name: "dext_frames", command: "node", args: ["frames.mjs"], env: {} };
    const args = piArguments({ extensionPath: "pi.mjs", sessionDirectory: "sessions", permission: "read-only", trusted: true, mcpServers: [server] });
    expect(args).toContain("builtin:mcp"); expect(args).not.toContain("--no-mcp");
    const tools = String(args[args.indexOf("--tools") + 1]).split(",");
    expect(tools).toContain("mcp__dext_dext_frames__*");
    expect(tools).not.toContain("mcp__*");
  });
  it("rejects an incompatible executable and respects an already cancelled connection check", async () => {
    await expect(checkPiVersion(process.execPath, process.cwd())).rejects.toThrow("could not start or report its version");
    const controller = new AbortController(); controller.abort(new Error("connection cancelled"));
    await expect(checkPiVersion(process.execPath, process.cwd(), controller.signal)).rejects.toThrow("connection cancelled");
  });
  it("accepts an existing explicit command without searching for Node or installing anything", () => {
    expect(piCommand({ provider: "pi", command: process.execPath })).toBe(process.execPath);
    expect(() => piCommand({ provider: "pi", command: "dext-definitely-missing-pi" })).toThrow("not found on PATH");
  });
  it("does not let extra arguments override managed capabilities", () => {
    expect(piExtraArguments(["--append-system-prompt", "extra instruction"])).toHaveLength(2);
    for (const args of [["--tools", "bash"], ["--extension", "evil.mjs"], ["--append-system-prompt"], ["--", "prompt"], ["--mode=print"]]) expect(() => piExtraArguments(args)).toThrow();
  });
  it("preserves explicit append order and follows Pi discovery with --no-approve", async () => {
    const root = await mkdtemp(join(tmpdir(), "dext-pi-append-"));
    const project = join(root, "workspace"), agent = join(root, "agent");
    const file = join(project, ".pi", "APPEND_SYSTEM.md"), global = join(agent, "APPEND_SYSTEM.md");
    try {
      await mkdir(join(project, ".pi"), { recursive: true });
      await mkdir(agent);
      await writeFile(file, "Project");
      await writeFile(global, "Global");
      const supplied = ["--append-system-prompt", "one", "--append-system-prompt", "two.txt"];
      expect(await piAppendArguments(supplied, "Dext\nRules", agent)).toEqual([...supplied, "--append-system-prompt", "Dext Rules"]);
      await writeFile(join(agent, "trust.json"), JSON.stringify({ [root]: true }));
      const globalAppend = ["--append-system-prompt", global, "--append-system-prompt", "Dext"];
      const extra = await piAppendArguments([], "Dext", agent);
      expect(extra).toEqual(globalAppend);
      for (const trusted of [true, false]) {
        const args = piArguments({ extensionPath: "pi.mjs", sessionDirectory: "sessions", permission: "read-only", trusted, extra: extra! });
        expect(args).toContain("--no-approve");
        expect(args.filter((_value, index) => args[index - 1] === "--append-system-prompt")).toEqual([global, "Dext"]);
      }
      await rm(global);
      expect(await piAppendArguments([], "Dext", agent)).toEqual(["--append-system-prompt", "Dext"]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("requires explicit full access for trusted writes and never upgrades a request", () => {
    expect(piPermission(false, "full-access", true)).toBe("read-only");
    expect(() => piPermission(true, "workspace-write", true)).toThrow("Explicitly select Full access");
    expect(() => piPermission(true, "full-access", false)).toThrow("trusted");
    expect(piPermission(true, "full-access", true)).toBe("full-access");
    expect(piTools("read-only", false)).not.toContain("bash");
    expect(piTools("full-access", true, "win32")).toContain("powershell");
  });
  it("offers web reading to every trusted turn without widening a read-only one", () => {
    const readOnly = piTools("read-only", false, "linux", true);
    expect(readOnly).toContain("dext_fetch");
    for (const tool of ["write", "edit", "bash", "powershell", "mcp__*"]) expect(readOnly).not.toContain(tool);
    expect(piTools("read-only", false, "linux", false)).not.toContain("dext_fetch");
    expect(piTools("full-access", false, "linux", true)).toEqual(["read", "grep", "find", "ls", "dext_request_user_input", "dext_update_todos", "dext_fetch", "write", "edit", "bash", "mcp__*"]);
    expect(piTools("full-access", false, "linux", false)).not.toContain("dext_fetch");
  });
  it("keeps trusted text context but disables executable project resources", () => {
    const base = { extensionPath: "C:/extension path/pi.mjs", sessionDirectory: "C:/sessions", permission: "read-only" as const };
    const args = piArguments({ ...base, trusted: true });
    expect(args).toContain("--no-approve"); expect(args).toContain("--no-mcp");
    expect(args).not.toContain("--no-context-files");
    expect(piArguments({ ...base, trusted: false })).toContain("--no-context-files");
    const api = piArguments({ ...base, trusted: true, result: true });
    expect(api).toContain("--no-session"); expect(api).not.toContain("--session-dir");
    expect(args[args.indexOf("--tools") + 1]).toContain("dext_fetch");
    const untrusted = piArguments({ ...base, trusted: false });
    expect(untrusted[untrusted.indexOf("--tools") + 1]).not.toContain("dext_fetch");
    const full = piArguments({ ...base, trusted: true, permission: "full-access" });
    expect(full[full.indexOf("--tools") + 1]).toContain("dext_fetch");
  });
  it("loads selected Pi packages without letting a read-only turn write", () => {
    const base = { extensionPath: "pi.mjs", sessionDirectory: "sessions", trusted: true };
    const plugin = join("plugins", "pi-web-access");
    const readOnly = piArguments({ ...base, permission: "read-only", plugins: [plugin] });
    expect(readOnly.filter((_argument, index) => readOnly[index - 1] === "--extension")).toEqual(["pi.mjs", plugin]);
    expect(readOnly[readOnly.indexOf("--tools") + 1]).toBe("*");
    expect(readOnly[readOnly.indexOf("--exclude-tools") + 1]).toBe("write,edit,bash,powershell");
    const writable = piArguments({ ...base, permission: "full-access", plugins: [plugin] });
    expect(writable).not.toContain("--exclude-tools");
    expect(piArguments({ ...base, permission: "read-only" })).not.toContain("--exclude-tools");
  });
});
