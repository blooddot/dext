import type { TerminalResult } from 'dext';

export type SinceKind = 'tag' | 'branch' | 'remote' | 'commit';
export type GitCommand = `git ${string}`;

export interface SourceResolution {
  commit: string;
  head: string;
  usable: boolean;
  onHead: boolean;
  failure: string;
}

/** 一条命令拿两个 commit，调用方先按各自的规则校验 since。 */
export function composeCommitAndHeadCommand(since: string): GitCommand {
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

export function kindFromSymbolic(stdout: string): SinceKind {
  const first = stdout.split(/\r?\n/u).map((line) => line.trim()).find((line) => line !== '');
  if (first === undefined) return 'commit';
  if (first.startsWith('refs/tags/')) return 'tag';
  if (first.startsWith('refs/heads/')) return 'branch';
  if (first.startsWith('refs/remotes/')) return 'remote';
  return 'commit';
}
