import type { Draft } from './draft.ts';
import type { GitRange } from './git.ts';
import type { ChangelogContext, WritePlan } from './planning.ts';
import { CHANGELOG_PATH } from './storage.ts';

export interface ChangelogReport {
  version: string;
  since: string;
  sinceKind: GitRange['sinceKind'];
  sinceCommit: string;
  written: boolean;
  path: string;
  insertedSection: string;
  replacedUnreleased: boolean;
  updatedExistingSection: boolean;
  unchanged: boolean;
  absorbedOrphanSections: string[];
  previousVersionHeading: string;
  dropped: Draft['dropped'];
  archiveCandidates: Draft['archiveCandidates'];
  needsHuman: Draft['needsHuman'];
  problems: string[];
}

/** 一次写入的结论：写入、已是最新、或带着问题未写入。 */
interface OutcomeReport {
  heading: string;
  section: string;
  written: boolean;
  unchanged: boolean;
  problems: string[];
  dryRun: boolean;
}

export function buildOutcome(plan: WritePlan, written: boolean, dryRun: boolean): OutcomeReport {
  return {
    heading: plan.heading,
    section: plan.section,
    written,
    unchanged: plan.unchanged,
    problems: plan.problems,
    dryRun,
  };
}

export function reportOutcome(outcome: OutcomeReport): void {
  const failed = outcome.problems.length > 0;
  if (outcome.written) console.log(`已写入 ${CHANGELOG_PATH}：${outcome.heading}`);
  const nothingToDo = outcome.unchanged && !failed;
  if (nothingToDo) console.log(`未写入 ${CHANGELOG_PATH}：${outcome.heading} 已是最新，本次没有需要合并的变化。`);
  const quietDryRun = outcome.dryRun && !failed && outcome.section !== '';
  if (quietDryRun) console.log(`dryRun：全部校验通过，未写入 ${CHANGELOG_PATH}。`);
  if (failed) {
    console.error(`未写入 ${CHANGELOG_PATH}，发现 ${outcome.problems.length} 个问题：`);
    for (const problem of outcome.problems) console.error(`- ${problem}`);
  }
}

export function buildChangelogReport(
  context: ChangelogContext,
  range: GitRange,
  plan: WritePlan,
  written: boolean,
): ChangelogReport {
  return {
    version: context.version,
    since: range.since,
    sinceKind: range.sinceKind,
    sinceCommit: range.sinceCommit,
    written,
    path: CHANGELOG_PATH,
    insertedSection: plan.section,
    replacedUnreleased: context.layout.unreleased !== null,
    updatedExistingSection: plan.updated && plan.problems.length === 0,
    unchanged: plan.unchanged,
    absorbedOrphanSections: context.layout.orphans.map((section) => section.heading),
    previousVersionHeading: context.layout.firstVersionHeading,
    dropped: plan.draft.dropped,
    archiveCandidates: plan.draft.archiveCandidates,
    needsHuman: plan.draft.needsHuman,
    problems: plan.problems,
  };
}
