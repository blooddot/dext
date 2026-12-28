import type { TerminalResult } from "dext";

export const AUDIT_RULES = ["release/audit.md"];
export const FILE_LIMIT = 50;
export const LINE_LIMIT = 5_000;
export const SAFE_SINCE = /^[A-Za-z0-9._/@{}~^+-]+$/u;
export const ANSI = /\u001b\[[0-9;]*[a-z]/giu;
export const STAT_ROW = /^(.+?)\s+\|\s+(?:(\d+)|Bin)\b/u;
export const STAT_SUMMARY = /^(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/u;
export const VERSION_HEADING = /^##\s+(.+?)\s*$/u;
export const VERSION_IN_HEADING = /^v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(?=$|[\s(])/u;
export const NON_SOURCE_DIRECTORIES = ["test", "tests", "docs", ".dext", "release", "dist", "media", "node_modules", "vendor", ".vscode-test"];
export const NON_SOURCE_FILES = ["package-lock.json", "npm-shrinkwrap.json", "CHANGELOG.md", "README.md", "README.zh-CN.md"];
export const NON_SOURCE_EXTENSIONS = ["md", "lock", "snap"];

type Verdict = "pass" | "fail" | "skip";
export type SinceKind = "tag" | "branch" | "remote" | "commit";

export interface VerdictDetail {
  result: Verdict;
  how: string;
}

export interface CheckedEntry extends VerdictDetail {
  criterion: string;
}

export interface Blocker {
  id: string;
  title: string;
  file: string;
  line: number;
  evidence: string;
  repro: string;
  consequence: string;
  fix: string;
}

export interface Advisory {
  id: string;
  title: string;
  file: string;
  line: number;
  note: string;
}

export interface ChangelogGap {
  missing: Array<{ change: string; file: string; line: number; evidence: string }>;
  inaccurate: Array<{ claim: string; actual: string; file: string; line: number }>;
  migrationMissing: Array<{ change: string; needs: string }>;
}

export interface AuditReport {
  ready: boolean;
  version: string;
  since: string;
  sinceKind: SinceKind;
  sinceCommit: string;
  checked: CheckedEntry[];
  blockers: Blocker[];
  advisories: Advisory[];
  changelogGap: ChangelogGap;
}

/** 审查起点：since 解析出的 commit + HEAD。两者来自同一条 git 命令。 */
export interface SourceFacts {
  commit: string;
  head: string;
  usable: boolean;
  onHead: boolean;
  failure: string;
}

export interface RefMatches {
  tagCommit: string;
  branchCommit: string;
}

/** 引用形态：kind 只用于回显，refs 只用于同名 tag/branch 提示。 */
export interface RefInfo {
  sinceKind: SinceKind;
  refs: RefMatches;
}

export interface DiffScope {
  files: string[];
  fileCount: number;
  changedLines: number;
  summary: string;
}

export interface VersionHeading {
  version: string;
  line: number;
  endLine: number;
  text: string;
}

export interface Versions {
  version: string;
  packageText: string;
  lockPresent: boolean;
  lockBroken: boolean;
  lockTop: string;
  lockTopLine: number;
  lockRoot: string;
  lockRootLine: number;
}

export interface ChangelogFacts {
  present: boolean;
  firstVersion: VersionHeading | null;
  packageSection: VersionHeading | null;
  sectionText: string;
  introLine: number;
}

/** 版本、CHANGELOG、baseline 一起读，入口只出现一个本地事实节点。 */
export interface LocalFacts {
  versions: Versions;
  changelog: ChangelogFacts;
  baseline: string;
}

export interface Judgement {
  alignment: VerdictDetail;
  upgrade: VerdictDetail;
  netChange: VerdictDetail;
  blockers: Blocker[];
  advisories: Advisory[];
  changelogGap: ChangelogGap;
}

interface AuditContext {
  since: string;
  sinceKind: SinceKind;
  source: SourceFacts;
  scope: DiffScope;
  wide: boolean;
  local: LocalFacts;
  check: TerminalResult;
}

export interface JudgeInput extends AuditContext {
  patch: string;
  baselinePath: string;
}

export interface ReportParts extends AuditContext {
  refInfo: RefInfo;
  detail: TerminalResult;
  judgement: Judgement;
}
