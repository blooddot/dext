/// <reference types="node" />
import { readFile } from 'node:fs/promises';
import { checkEntries, parseDraft, type Draft } from './draft.ts';
import {
  buildNextText, buildSection, buildUpdatedText, checkHeadings, newerVersionHeading,
  parseLayout, UNRELEASED_HEADING, type ChangelogLayout, type VersionTarget,
} from './layout.ts';
import { CHANGELOG_PATH, sha256 } from './storage.ts';
import { asRecord } from './values.ts';

const PACKAGE_PATH = 'package.json';

export interface ChangelogContext {
  before: { text: string; hash: string };
  version: string;
  date: string;
  heading: string;
  layout: ChangelogLayout;
}

export interface WritePlan {
  draft: Draft;
  heading: string;
  section: string;
  nextText: string;
  updated: boolean;
  unchanged: boolean;
  problems: string[];
}

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parsePackageVersion(versionValue: unknown): string {
  return typeof versionValue === 'string' ? versionValue.trim() : '';
}

export async function loadContext(): Promise<ChangelogContext> {
  const packageRaw = await readFile(PACKAGE_PATH, 'utf8');
  const packageJson = asRecord(JSON.parse(packageRaw));
  const versionValue = packageJson.version;
  const version = parsePackageVersion(versionValue);
  const missing = version === '';
  if (missing) throw new Error('package.json 缺少 version 字段。');

  const text = await readFile(CHANGELOG_PATH, 'utf8');
  const date = localDate(new Date());
  const layout = parseLayout(text);
  return buildContext(text, version, date, layout);
}

function buildContext(text: string, version: string, date: string, layout: ChangelogLayout): ChangelogContext {
  return {
    before: { text, hash: sha256(text) },
    version,
    date,
    heading: `## ${version} - ${date}`,
    layout,
  };
}

function checkVersionOrder(context: ChangelogContext, newer: string, problems: string[]): void {
  if (newer !== '') {
    problems.push(`CHANGELOG.md 中 “${newer}” 位于本版段落之前，package.json 的 version（${context.version}）疑似没有提升，拒绝改写旧段落。`);
  }
}

function checkPublishedSection(released: boolean, releasedTag: string, problems: string[]): void {
  if (released) {
    problems.push(`本版段落已随 tag “${releasedTag}” 发布，拒绝改写已发布段落；请先提升 package.json 的 version。`);
  }
}

function countUnreleased(context: ChangelogContext): number {
  return context.layout.headings.filter((item) => item === UNRELEASED_HEADING).length;
}

export async function prepareWrite(
  context: ChangelogContext, composedText: string, target: VersionTarget, releasedTag: string,
): Promise<WritePlan> {
  const draft = parseDraft(composedText);
  const problems = [...draft.problems, ...checkEntries(draft.entries)];

  const unreleasedCount = countUnreleased(context);
  const duplicateUnreleased = unreleasedCount > 1;
  if (duplicateUnreleased) problems.push('CHANGELOG.md 含多个 ## Unreleased 段落，拒绝自动处理。');
  const leadMissing = context.layout.leadIndex < 0;
  if (leadMissing) problems.push('CHANGELOG.md 中找不到 “All notable changes” 引导行，无法确定插入位置。');
  const noEntries = draft.entries.length === 0;
  if (noEntries) problems.push('本次没有整理出可写入的条目，未生成段落。');

  const ambiguous = target.count > 1;
  if (ambiguous) problems.push(`CHANGELOG.md 含 ${target.count} 个 “${context.version}” 段落，拒绝自动处理，请先人工合并。`);
  const newer = newerVersionHeading(context.layout, target);
  checkVersionOrder(context, newer, problems);
  const released = target.section !== null && releasedTag !== '';
  checkPublishedSection(released, releasedTag, problems);

  const blocked = duplicateUnreleased || leadMissing || noEntries || ambiguous || newer !== '' || released;
  const heading = target.section === null ? context.heading : target.section.heading;
  let section = '';
  let nextText = '';
  let updated = false;
  let unchanged = false;
  if (!blocked) {
    section = buildSection(heading, draft.entries);
    const replacedHeading = context.layout.unreleased === null ? '' : UNRELEASED_HEADING;
    if (target.section === null) {
      nextText = buildNextText(context.before.text, context.layout, section);
      problems.push(...checkHeadings(context.before.text, nextText, context.heading, replacedHeading));
    } else {
      unchanged = section.trimEnd() === target.section.text.trimEnd();
      updated = !unchanged;
      if (updated) {
        nextText = buildUpdatedText(context.before.text, context.layout, target.section, section);
        problems.push(...checkHeadings(context.before.text, nextText, '', replacedHeading));
      }
    }
  }

  const currentHash = sha256(await readFile(CHANGELOG_PATH, 'utf8'));
  const drifted = currentHash !== context.before.hash;
  if (drifted) problems.push('CHANGELOG.md 在生成期间被改动（sha256 不一致），拒绝写入。');

  return { draft, heading, section, nextText, updated, unchanged, problems };
}
