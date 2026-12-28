import { terminal, type TerminalResult } from 'dext';

const HEAD_COMMAND = 'git rev-parse HEAD';
const GIT_TIMEOUT_MS = 60000;
const MAX_DIFF_LENGTH = 120000;
const MAX_STAT_LENGTH = 20000;
const TAG_COMMAND = 'git tag --list';
const SAFE_SINCE = /^[A-Za-z0-9._/@{}~^+-]+$/u;

type SinceKind = 'tag' | 'branch' | 'remote' | 'commit';

export interface GitRange {
  since: string;
  sinceKind: SinceKind;
  sinceCommit: string;
  stat: string;
  diff: string;
}

export function assertSafeSince(since: string): void {
  const empty = since.trim() === '';
  if (empty) throw new Error('对比起点不能为空。');
  const optionLike = since.startsWith('-');
  if (optionLike) throw new Error(`对比起点不能以 “-” 开头：${since}`);
  const unsafe = !SAFE_SINCE.test(since);
  if (unsafe) throw new Error(`对比起点含不能安全放进 git 命令的字符：${since}`);
}

function kindFromSymbolic(stdout: string): SinceKind {
  const first = stdout.split('\n').map((line) => line.trim()).find((line) => line !== '');
  const missing = first === undefined;
  if (missing) return 'commit';
  const tag = first.startsWith('refs/tags/');
  if (tag) return 'tag';
  const branch = first.startsWith('refs/heads/');
  if (branch) return 'branch';
  const remote = first.startsWith('refs/remotes/');
  if (remote) return 'remote';
  return 'commit';
}

function clipGitOutput(value: string, limit: number): string {
  const clean = value.trim();
  const empty = clean === '';
  if (empty) return '（无输出）';
  const tooLong = clean.length > limit;
  if (!tooLong) return clean;
  return `${clean.slice(0, limit)}\n…（已截断，共 ${clean.length} 字符）`;
}

function composeCommitCommand(since: string): string {
  return `git rev-parse --verify --quiet "${since}^{commit}"`;
}

function composeKindCommand(since: string): string {
  return `git rev-parse --symbolic-full-name "${since}"`;
}

function composeStatCommand(commit: string): string {
  return `git --no-pager diff --stat --no-color "${commit}...HEAD"`;
}

function composeDiffCommand(commit: string): string {
  return `git --no-pager diff --no-color --unified=3 "${commit}...HEAD"`;
}

async function runGitCommand(command: string): Promise<TerminalResult> {
  return terminal({ command, timeout_ms: GIT_TIMEOUT_MS });
}

/** 本版是否已经打过 tag：已发布的段落不再改写，返回 tag 名，未发布返回空串。 */
export async function probeReleaseTag(version: string): Promise<string> {
  const result = await runGitCommand(TAG_COMMAND);
  const unreadable = result.exit_code !== 0;
  if (unreadable) {
    const detail = result.stderr.trim();
    throw new Error(`无法读取 tag 列表：${TAG_COMMAND} → 退出码 ${result.exit_code}${detail === '' ? '' : `；${detail}`}`);
  }
  const names = result.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return names.find((name) => name === version || name === `v${version}`) ?? '';
}

export async function resolveRange(since: string): Promise<GitRange> {
  const sinceResult = await runGitCommand(composeCommitCommand(since));
  const sinceCommit = sinceResult.stdout.trim();
  const unresolved = sinceResult.exit_code !== 0 || sinceCommit === '';
  if (unresolved) {
    const detail = sinceResult.stderr.trim();
    throw new Error(`无法把对比起点 ${since} 解析成 commit：${sinceResult.command} → 退出码 ${sinceResult.exit_code}${detail === '' ? '' : `；${detail}`}`);
  }

  const headResult = await runGitCommand(HEAD_COMMAND);
  const headCommit = headResult.stdout.trim();
  const headMissing = headResult.exit_code !== 0 || headCommit === '';
  if (headMissing) throw new Error(`无法读取 HEAD：${HEAD_COMMAND} → 退出码 ${headResult.exit_code}`);

  const atHead = sinceCommit === headCommit;
  if (atHead) {
    throw new Error(`对比起点 ${since} 与 HEAD 指向同一个 commit（${headCommit}），没有可整理的变化。`);
  }

  const kindResult = await runGitCommand(composeKindCommand(since));
  const statResult = await runGitCommand(composeStatCommand(sinceCommit));
  const diffResult = await runGitCommand(composeDiffCommand(sinceCommit));
  return buildGitRange(since, sinceCommit, kindResult, statResult, diffResult);
}

function buildGitRange(
  since: string,
  sinceCommit: string,
  kindResult: TerminalResult,
  statResult: TerminalResult,
  diffResult: TerminalResult,
): GitRange {
  return {
    since,
    sinceKind: kindFromSymbolic(kindResult.stdout),
    sinceCommit,
    stat: clipGitOutput(statResult.stdout, MAX_STAT_LENGTH),
    diff: clipGitOutput(diffResult.stdout, MAX_DIFF_LENGTH),
  };
}
