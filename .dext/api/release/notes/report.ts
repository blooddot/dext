import { CHANGELOG_PATH, NOTES_DIR } from './constants.ts';
import type { SinceKind } from '../shared/git.ts';
import type { ChangelogSection, LocalFacts } from './local.ts';

export interface ReleaseNotesReport {
  ready: boolean;
  version: string;
  date: string;
  since: string;
  sinceKind: SinceKind;
  sinceCommit: string;
  notes: string;
  path: string;
  warnings: string[];
}

function sectionWarnings(changelog: ChangelogSection, version: string): string[] {
  if (changelog.present === false) {
    return [`工作区根目录没有 ${CHANGELOG_PATH}，发布说明只能依据 diff 整理。`];
  }
  if (changelog.text === '') {
    const first = changelog.firstVersion === ''
      ? '文件中没有任何版本段落'
      : `第一个版本段落是 ${changelog.firstVersion}（${CHANGELOG_PATH}:${changelog.firstLine}）`;
    return [`${CHANGELOG_PATH} 缺少 ## ${version} 段落，${first}；发布说明只能依据 diff 整理。`];
  }
  if (changelog.firstVersion !== version) {
    return [`${version} 不是 ${CHANGELOG_PATH} 的第一个版本段落（第一个是 ${changelog.firstVersion}，第 ${changelog.firstLine} 行），发布说明可能写的是旧版内容。`];
  }
  return [];
}

export function collectWarnings(changelog: ChangelogSection, version: string, changes: string): string[] {
  const truncated = changes.includes('[output truncated]');
  const truncationWarning = truncated ? ['diff 输出被 terminal 截断，被截断的部分没有进入整理，发布说明可能漏掉变化。'] : [];
  return [...sectionWarnings(changelog, version), ...truncationWarning];
}

export function composeNotesPath(local: LocalFacts): string {
  return `${NOTES_DIR}/${local.versions.version}.md`;
}

export function reportOutcome(report: ReleaseNotesReport, ready: boolean): void {
  console.log(report.notes);
  if (ready) {
    console.log(`\nrelease/notes：${report.version}（${report.date}）的中英双语发布说明已写入 ${report.path}。`);
    return;
  }
  console.error(`\nrelease/notes：${report.version} 的发布说明有 ${report.warnings.length} 处需要人工补正：`);
  for (const warning of report.warnings) console.error(`- ${warning}`);
}
