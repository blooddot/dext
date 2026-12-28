import type { TerminalResult } from 'dext';
import { ANSI, CHURN, LARGE_CHANGE_LINES, SAFE_SINCE } from './constants.ts';
import { composeCommitAndHeadCommand, type GitCommand, type SourceResolution } from '../shared/git.ts';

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

export function composeResolveCommand(since: string): GitCommand {
  assertSafeSince(since);
  return composeCommitAndHeadCommand(since);
}

export function composeLogCommand(commit: string): GitCommand {
  return `git --no-pager log --oneline --no-merges "${commit}..HEAD"`;
}

/** 统计增删行数之和，用于选择 diff 或 commit 列表。 */
function countChangedLines(stat: string): number {
  let total = 0;
  for (const match of stat.matchAll(CHURN)) total += Number(match[1]);
  return total;
}

export function shouldUseLog(stat: string): boolean {
  return countChangedLines(stat) > LARGE_CHANGE_LINES;
}

export function stripAnsi(value: string): string {
  return value.replace(ANSI, '');
}

export function assertUsableSource(since: string, source: SourceResolution): void {
  if (source.usable === false) {
    throw new Error(`无法确定发布说明的对比起点：${source.failure}`);
  }
  if (source.onHead) {
    throw new Error(`对比起点 ${since} 解析到的就是 HEAD（${source.commit}），三点 diff 为空，发布说明会没有内容。请传更早的 tag、分支或 commit。`);
  }
}

export function composeChangeEvidence(since: string, useLog: boolean, changeResult: Pick<TerminalResult, 'stdout'>): ChangeEvidence {
  return {
    heading: useLog ? `git log --oneline --no-merges ${since}..HEAD（${since}...HEAD 改动超出 diff 预算，未附 diff）` : `git diff ${since}...HEAD`,
    body: stripAnsi(changeResult.stdout)
  };
}
