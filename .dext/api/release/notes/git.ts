import type { TerminalResult } from 'dext';
import { ANSI, CHURN, SAFE_SINCE } from './constants.ts';

export type SinceKind = 'tag' | 'branch' | 'remote' | 'commit';
export type GitCommand = `git ${string}`;

export interface SourceResolution {
  commit: string;
  head: string;
  usable: boolean;
  onHead: boolean;
  failure: string;
}

export interface ChangeEvidence {
  heading: string;
  body: string;
}

function assertSafeSince(since: string): void {
  const empty = since.trim() === '';
  if (empty) throw new Error('对比起点不能为空。');
  const optionLike = since.startsWith('-');
  if (optionLike) throw new Error(`对比起点不能以 “-” 开头：${since}`);
  const unsafe = SAFE_SINCE.test(since) === false;
  if (unsafe) throw new Error(`对比起点含不能安全放进 git 命令的字符：${since}`);
}

/** 一条命令拿两个 commit：第一个参数无法解析时 && 短路，stdout 为空。 */
export function composeResolveCommand(since: string): GitCommand {
  assertSafeSince(since);
  return `git rev-parse --verify --quiet "${since}^{commit}" && git rev-parse HEAD`;
}

export function composeKindCommand(since: string): GitCommand {
  return `git rev-parse --symbolic-full-name "${since}"`;
}

export function composeStatCommand(commit: string): GitCommand {
  return `git --no-pager diff --stat --no-color "${commit}...HEAD"`;
}

export function composePatchCommand(commit: string): GitCommand {
  return `git --no-pager diff --no-color --unified=3 "${commit}...HEAD"`;
}

export function composeLogCommand(commit: string): GitCommand {
  return `git --no-pager log --oneline --no-merges "${commit}..HEAD"`;
}

/** 统计增删行数之和，用于选择 diff 或 commit 列表。 */
export function countChangedLines(stat: string): number {
  let total = 0;
  for (const match of stat.matchAll(CHURN)) total += Number(match[1]);
  return total;
}

export function stripAnsi(value: string): string {
  return value.replace(ANSI, '');
}

export function parseSource(result: TerminalResult): SourceResolution {
  const lines = result.stdout.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== '');
  const commit = lines[0] ?? '';
  const head = lines[1] ?? '';
  const usable = commit !== '' && head !== '';
  const onHead = usable && commit === head;
  const detail = result.stderr.trim();
  const suffix = detail === '' ? '' : `；${detail}`;
  const failure = commit === ''
    ? `${result.command} 退出码 ${result.exit_code}，没有解析出 commit${suffix}`
    : `解析出 commit ${commit}，但读不到 HEAD（${result.command} 退出码 ${result.exit_code}）${suffix}`;
  return { commit, head, usable, onHead, failure };
}

export function assertUsableSource(since: string, source: SourceResolution): void {
  if (source.usable === false) {
    throw new Error(`无法确定发布说明的对比起点：${source.failure}`);
  }
  if (source.onHead) {
    throw new Error(`对比起点 ${since} 解析到的就是 HEAD（${source.commit}），三点 diff 为空，发布说明会没有内容。请传更早的 tag、分支或 commit。`);
  }
}

export function kindFromSymbolic(stdout: string): SinceKind {
  const first = stdout.split(/\r?\n/u).map((line) => line.trim()).find((line) => line !== '');
  if (first === undefined) return 'commit';
  if (first.startsWith('refs/tags/')) return 'tag';
  if (first.startsWith('refs/heads/')) return 'branch';
  if (first.startsWith('refs/remotes/')) return 'remote';
  return 'commit';
}

export function composeChangeEvidence(since: string, useLog: boolean, changeResult: Pick<TerminalResult, 'stdout'>): ChangeEvidence {
  return {
    heading: useLog ? `git log --oneline --no-merges ${since}..HEAD（${since}...HEAD 改动超出 diff 预算，未附 diff）` : `git diff ${since}...HEAD`,
    body: stripAnsi(changeResult.stdout)
  };
}
