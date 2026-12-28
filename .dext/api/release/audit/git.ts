import type { TerminalResult } from "dext";
import {
  ANSI, FILE_LIMIT, LINE_LIMIT, SAFE_SINCE, STAT_ROW, STAT_SUMMARY,
  type DiffScope, type RefInfo, type RefMatches
} from "./contracts.ts";
import {
  composeCommitAndHeadCommand, kindFromSymbolic as readSinceKindValue,
  type GitCommand, type SourceResolution
} from "../shared/git.ts";

const NON_SOURCE_DIRECTORIES = ["test", "tests", "docs", ".dext", "release", "dist", "media", "node_modules", "vendor", ".vscode-test"];
const NON_SOURCE_FILES = ["package-lock.json", "npm-shrinkwrap.json", "CHANGELOG.md", "README.md", "README.zh-CN.md"];
const NON_SOURCE_EXTENSIONS = ["md", "lock", "snap"];

/** 一次 git diff 的两种产物：范围统计与补丁正文。 */
interface DiffDocument {
  scope: DiffScope;
  patch: string;
}

function assertSafeSince(since: string): void {
  const safe = SAFE_SINCE.test(since);
  if (safe === false) {
    throw new Error(`since "${since}" 含有不能安全放进 git 命令的字符：只接受 tag、分支、remote 或 commit 里常见的字符（字母、数字与 . _ / @ { } ~ ^ + -）。`);
  }
}

export function composeResolveCommand(since: string): GitCommand {
  assertSafeSince(since);
  return composeCommitAndHeadCommand(since);
}

export function composeRefCommand(since: string): GitCommand {
  return `git show-ref "${since}"`;
}

/** --stat 与 --patch 一起输出：第一次调用就同时给出范围与正文。 */
export function composeDiffCommand(commit: string): GitCommand {
  return `git --no-pager diff --stat --patch --no-color --unified=3 "${commit}...HEAD"`;
}

/** 范围过大时只把源码文件的补丁交给判断步骤。排除式 pathspec：包含式要枚举上百条路径，超过 Windows 8191 字符的命令行上限，而且 --stat 里的长路径是缩写的（`.../x`），枚举出来根本匹配不到。 */
export function composeSourceDiffCommand(commit: string): GitCommand {
  const excluded = [
    ...NON_SOURCE_DIRECTORIES.map((directory) => `:(exclude)${directory}/**`),
    ...NON_SOURCE_FILES.map((file) => `:(exclude)${file}`),
    ...NON_SOURCE_EXTENSIONS.map((extension) => `:(exclude)**/*.${extension}`)
  ];
  return `git --no-pager diff --no-color --unified=2 "${commit}...HEAD" -- ${excluded.map((spec) => `"${spec}"`).join(" ")}`;
}

function stripAnsi(value: string): string {
  return value.replace(ANSI, "");
}

export function assertAuditSource(source: SourceResolution, since: string): void {
  if (source.usable === false) {
    throw new Error(`无法确定审查起点：${source.failure}`);
  }
  if (source.onHead) {
    throw new Error(`since "${since}" 解析到的就是 HEAD（${source.commit}），三点 diff 为空，审查会得到空的通过结论。请传更早的 tag、分支或 commit。`);
  }
}

function readRefState(stdout: string, since: string): RefMatches {
  const tagRef = `refs/tags/${since}`;
  const branchRef = `refs/heads/${since}`;
  let tagCommit = "";
  let branchCommit = "";
  for (const line of stdout.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const [commit = "", ref = ""] = trimmed.split(/\s+/u);
    if (ref === tagRef) tagCommit = commit;
    if (ref === branchRef) branchCommit = commit;
  }
  return { tagCommit, branchCommit };
}

export function readRefInfo(kindStdout: string, refStdout: string, since: string): RefInfo {
  return { sinceKind: readSinceKindValue(kindStdout), refs: readRefState(refStdout, since) };
}

function normalizeStatPath(value: string): string {
  const braced = /\{(.+?)\s+=>\s+(.+?)\}/u.exec(value);
  if (braced !== null) return value.replace(braced[0], braced[2] ?? "");
  const arrow = /^(.*?)\s+=>\s+(.*)$/u.exec(value);
  if (arrow !== null) return (arrow[2] ?? "").trim();
  return value;
}

function readDiffScope(stat: string): DiffScope {
  const lines = stat.split(/\r?\n/u);
  const files: string[] = [];
  let summaryFiles = 0;
  let summaryLines = 0;
  let rowLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const summary = STAT_SUMMARY.exec(trimmed);
    if (summary !== null) {
      summaryFiles = Number(summary[1] ?? 0);
      summaryLines = Number(summary[2] ?? 0) + Number(summary[3] ?? 0);
      continue;
    }
    const row = STAT_ROW.exec(line);
    if (row === null) continue;
    const file = normalizeStatPath((row[1] ?? "").trim());
    if (file !== "") files.push(file);
    rowLines += Number(row[2] ?? 0);
  }
  return {
    files,
    fileCount: files.length > 0 ? files.length : summaryFiles,
    changedLines: summaryLines > 0 ? summaryLines : rowLines,
    summary: stat.trim()
  };
}

/** 一次输出拆成范围统计与补丁正文；统计块以空行加 diff --git 结束。 */
export function readDiffDocument(stdout: string): DiffDocument {
  const text = stripAnsi(stdout);
  const marker = text.indexOf("\ndiff --git ");
  const hasPatch = marker >= 0;
  const stat = hasPatch ? text.slice(0, marker) : text;
  const patch = hasPatch ? text.slice(marker + 1) : "";
  return { scope: readDiffScope(stat), patch };
}

export function exceedsDiffLimits(scope: DiffScope): boolean {
  return scope.fileCount > FILE_LIMIT || scope.changedLines > LINE_LIMIT;
}

export function selectPatch(wide: boolean, detail: TerminalResult, document: DiffDocument): string {
  return wide ? detail.stdout : document.patch;
}
