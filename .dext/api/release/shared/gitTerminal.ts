import { terminal, type TerminalResult } from 'dext';
import type { GitCommand } from './git.ts';

const GIT_TIMEOUT_MS = 60_000;

export async function runGitCommand(command: GitCommand): Promise<TerminalResult> {
  return terminal({ command, timeout_ms: GIT_TIMEOUT_MS });
}
