import { existsSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";
import type { AgentProfile } from "../../contracts/agent.js";

interface CommandResolutionOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}
function windowsCommandCandidates(
  command: string,
  options: Required<CommandResolutionOptions>
): string[] {
  const trimmed = command.trim();
  const extensions = (options.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean);
  // A Unix shell shim may sit beside a Windows `.cmd` shim. `spawn()` cannot
  // execute that bare file on Windows, so prefer a PATHEXT-qualified command
  // when the user did not name an extension explicitly.
  const names = options.platform === "win32" && !extname(trimmed)
    ? [...extensions.map((extension) => `${trimmed}${extension}`), trimmed]
    : [trimmed];

  return [...new Set(names)];
}

/**
 * Resolve a configured CLI from the current process environment. Windows CLI
 * installs commonly expose a `.cmd` shim, so PATHEXT is honored explicitly.
 */
export function resolveCliCommand(
  command: string,
  _provider: AgentProfile["provider"],
  input: CommandResolutionOptions = {}
): string | undefined {
  const trimmed = command.trim();
  if (!trimmed) return undefined;
  const options: Required<CommandResolutionOptions> = {
    platform: input.platform ?? process.platform,
    env: input.env ?? process.env
  };
  for (const candidate of windowsCommandCandidates(trimmed, options)) {
    if (isAbsolute(candidate) && existsSync(candidate)) return candidate;
    if (isAbsolute(candidate)) continue;
    for (const directory of (options.env.Path ?? options.env.PATH ?? "").split(delimiter)) {
      if (!directory) continue;
      const resolved = join(directory, candidate);
      if (existsSync(resolved)) return resolved;
    }
  }
  return undefined;
}
