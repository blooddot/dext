/// <reference types="node" />
import { persist } from './changelog/storage.ts';
import { buildAskMaterial, composeAskInput, composeSection } from './changelog/prompt.ts';
import { locateVersion } from './changelog/layout.ts';
import { assertSafeSince, probeReleaseTag, resolveRange } from './changelog/git.ts';
import { loadContext, prepareWrite } from './changelog/planning.ts';
import { buildChangelogReport, buildOutcome, reportOutcome, type ChangelogReport } from './changelog/report.ts';

export async function changelog(since: string, dryRun = false): Promise<ChangelogReport> {
  assertSafeSince(since);

  const range = await resolveRange(since);
  const context = await loadContext();
  const target = locateVersion(context.layout, context.version);
  const releasedTag = target.section === null ? '' : await probeReleaseTag(context.version);
  const input = composeAskInput(buildAskMaterial(context, range, target));
  const composed = await composeSection(input);

  const plan = await prepareWrite(context, composed.text, target, releasedTag);
  const ready = plan.problems.length === 0 && plan.nextText !== '';
  const shouldWrite = ready && !dryRun;
  let written = false;
  if (shouldWrite) written = await persist(plan.nextText, plan.problems);

  reportOutcome(buildOutcome(plan, written, dryRun));
  return buildChangelogReport(context, range, plan, written);
}
