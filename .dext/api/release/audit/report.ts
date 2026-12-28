import type { TerminalResult } from "dext";
import {
  FILE_LIMIT, LINE_LIMIT, type Advisory, type AuditReport, type Blocker, type CheckedEntry,
  type DiffScope, type Judgement, type RefMatches, type ReportParts
} from "./contracts.ts";
import { compareVersions, inspectChangelogSection, readCheckOutcome } from "./checks.ts";

interface AcceptedEntries {
  positions: ReadonlySet<string>;
}

function readAccepted(text: string): AcceptedEntries {
  const positions = new Set<string>();
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    const bullet = trimmed.startsWith("-") || trimmed.startsWith("*");
    if (bullet === false) continue;
    const match = /([\w@./-]+):(\d+)/u.exec(trimmed);
    if (match === null) continue;
    positions.add(`${match[1]}:${Number(match[2])}`);
  }
  return { positions };
}

function dropAccepted<T extends { file: string; line: number }>(items: T[], accepted: AcceptedEntries): T[] {
  return items.filter((item) => accepted.positions.has(`${item.file}:${item.line}`) === false);
}

function collectBlockers(...items: Array<Blocker | null>): Blocker[] {
  return items.filter((item): item is Blocker => item !== null);
}

function refAdvisories(since: string, refs: RefMatches): Advisory[] {
  const ambiguous = refs.tagCommit !== "" && refs.branchCommit !== "";
  if (ambiguous === false) return [];
  return [
    {
      id: "ambiguous-short-ref",
      title: `"${since}" 同时是 tag 与分支名，git 按 tag 解析`,
      file: "",
      line: 0,
      note: `refs/tags/${since}（${refs.tagCommit}）与 refs/heads/${since}（${refs.branchCommit}）都存在；git rev-parse "${since}^{commit}" 按 tag 解析到 ${refs.tagCommit}。建议改传完整 ref，例如 refs/tags/${since}。该提示不影响任何判据。`
    }
  ];
}

function scopeAdvisories(scope: DiffScope, wide: boolean, detail: TerminalResult): Advisory[] {
  const advisories: Advisory[] = [];
  if (wide) {
    advisories.push({
      id: "large-diff",
      title: `改动 ${scope.fileCount} 个文件 / ${scope.changedLines} 行，判断只收到源码 diff`,
      file: "",
      line: 0,
      note: `本次改动超过 ${FILE_LIMIT} 个文件或 ${LINE_LIMIT} 行的阈值：判断步骤只看源码文件（排除测试、文档、lock 与产物）的 diff，测试、文档、lock 文件的改动仍记录在 stat 与文件清单里供 changelog-alignment 使用；范围外的细节需要本地跑 git diff <since>...HEAD 复核。`
    });
  }
  const truncated = detail.stdout.includes("[output truncated]");
  if (truncated) {
    advisories.push({
      id: "diff-truncated",
      title: "diff 输出被 terminal 截断",
      file: "",
      line: 0,
      note: "terminal() 最多保留 256 KiB 输出，本次 diff 在中间被截断；被截断的部分没有进入判断，需要本地跑 git diff <since>...HEAD 复核。"
    });
  }
  return advisories;
}

function alignmentHow(judgement: Judgement): string {
  const gap = judgement.changelogGap;
  const counts = `changelogGap：missing ${gap.missing.length} 条，inaccurate ${gap.inaccurate.length} 条，migrationMissing ${gap.migrationMissing.length} 条`;
  return `${judgement.alignment.how}；${counts}`;
}

/** 返回值在对话里只是一段 JSON，所以报告同时写到 stdout，人才能直接读。 */
function reportOutcome(report: Omit<AuditReport, "ready">, ready: boolean): void {
  const headline = ready
    ? `release/audit：${report.version} 没有阻塞发布的问题。`
    : `release/audit：${report.version} 有 ${report.blockers.length} 个阻塞发布的问题。`;
  const blockers = report.blockers.flatMap((blocker) => [
    `- [${blocker.id}] ${blocker.title}（${blocker.file}:${blocker.line}）`,
    `  后果：${blocker.consequence}`,
    `  修复：${blocker.fix}`
  ]);
  const advisories = report.advisories.map((advisory) => {
    const where = advisory.line > 0 ? `（${advisory.file}:${advisory.line}）` : "";
    return `- 建议 [${advisory.id}] ${advisory.title}${where}`;
  });
  const verdicts = report.checked.map((item) => `${item.criterion}=${item.result}`).join("、");
  console.log([headline, ...blockers, ...advisories, `检查项：${verdicts}`].join("\n"));
}

export function assembleReport(parts: ReportParts): Omit<AuditReport, "ready"> {
  const versionCheck = compareVersions(parts.local.versions, parts.local.changelog);
  const sectionCheck = inspectChangelogSection(parts.local.changelog, parts.local.versions.version);
  const check = readCheckOutcome(parts.check, parts.local.versions.packageText);
  const accepted = readAccepted(parts.local.baseline);
  const deterministic = collectBlockers(check.blocker, sectionCheck.blocker, ...versionCheck.blockers);
  const blockers = dropAccepted([...deterministic, ...parts.judgement.blockers], accepted);
  const advisories = dropAccepted([
    ...parts.judgement.advisories,
    ...refAdvisories(parts.since, parts.refInfo.refs),
    ...scopeAdvisories(parts.scope, parts.wide, parts.detail)
  ], accepted);
  const checked: CheckedEntry[] = [
    { criterion: "check-command", result: check.result, how: check.how },
    { criterion: "version-consistency", result: versionCheck.ok ? "pass" : "fail", how: versionCheck.how },
    { criterion: "changelog-section", result: sectionCheck.ok ? "pass" : "fail", how: sectionCheck.how },
    { criterion: "changelog-alignment", result: parts.judgement.alignment.result, how: alignmentHow(parts.judgement) },
    { criterion: "upgrade-path", result: parts.judgement.upgrade.result, how: parts.judgement.upgrade.how },
    { criterion: "net-change", result: parts.judgement.netChange.result, how: parts.judgement.netChange.how }
  ];
  return {
    version: parts.local.versions.version,
    since: parts.since,
    sinceKind: parts.sinceKind,
    sinceCommit: parts.source.commit,
    checked,
    blockers,
    advisories,
    changelogGap: parts.judgement.changelogGap
  };
}

export function finishReport(report: Omit<AuditReport, "ready">): AuditReport {
  const ready = report.blockers.length === 0;
  reportOutcome(report, ready);
  return { ready, ...report };
}
