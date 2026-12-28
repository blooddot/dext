const SECTION_PREFIX = '## ';
const LEAD_MARKER = 'all notable changes';
export const UNRELEASED_HEADING = '## Unreleased';
const VERSION_HEADING = /^## [0-9]+[.][0-9]+[.][0-9]+(?: |$)/u;
const VERSION_IN_HEADING = /^##\s+v?([0-9]+[.][0-9]+[.][0-9]+)/u;

interface ChangelogSection {
  heading: string;
  start: number;
  end: number;
  text: string;
}

/** 一个 `## ` 段落正文，外加它是否落在引导行上方（引导行上方的段落本身是畸形数据）。 */
interface RawSection extends ChangelogSection {
  aboveLead: boolean;
}

/** 带版本号的段落：`## 0.1.2 - 2026-11-03` 与 `## 0.1.2` 都算同一个版本的段落。 */
interface VersionSection extends ChangelogSection {
  version: string;
}

/** 本版段落的定位结果：`count` 大于 1 表示文件里有重复的本版段落。 */
export interface VersionTarget {
  section: VersionSection | null;
  count: number;
}

export interface ChangelogLayout {
  leadIndex: number;
  unreleased: ChangelogSection | null;
  orphans: ChangelogSection[];
  versions: VersionSection[];
  firstVersionHeading: string;
  headings: string[];
}

function isSectionHeading(line: string): boolean {
  return line.startsWith(SECTION_PREFIX);
}

function headings(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => isSectionHeading(line))
    .map((line) => line.trim());
}

function findSectionEnd(lines: string[], start: number): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const isSection = lines[index].startsWith(SECTION_PREFIX);
    if (isSection) return index;
  }
  return lines.length;
}

function firstVersionAfter(lines: string[], anchor: number): string {
  for (let index = anchor + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const isSection = isSectionHeading(line);
    const versioned = VERSION_HEADING.test(line.trim());
    if (isSection && versioned) return line.trim();
  }
  return '';
}

export function parseLayout(text: string): ChangelogLayout {
  const lines = text.split('\n');
  const leadIndex = lines.findIndex((line) => line.toLowerCase().includes(LEAD_MARKER));
  const sections = listSections(lines, leadIndex);
  const unreleasedSection = sections.find((section) => section.heading === UNRELEASED_HEADING);
  const unreleased = unreleasedSection === undefined ? null : asSection(unreleasedSection);
  const orphans = sections
    .filter((section) => section.aboveLead && section.heading !== UNRELEASED_HEADING)
    .filter((section) => !VERSION_HEADING.test(section.heading))
    .map(asSection);
  const versions = sections
    .filter((section) => VERSION_HEADING.test(section.heading))
    .map((section) => ({ ...asSection(section), version: versionOf(section.heading) }));
  const anchor = unreleased === null ? leadIndex : unreleased.start;
  const firstVersionHeading = anchor < 0 ? '' : firstVersionAfter(lines, anchor);
  return { leadIndex, unreleased, orphans, versions, firstVersionHeading, headings: headings(text) };
}

function listSections(lines: string[], leadIndex: number): RawSection[] {
  const sections: RawSection[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const isSection = isSectionHeading(line);
    if (!isSection) continue;
    const heading = line.trim();
    const aboveLead = leadIndex >= 0 && index < leadIndex;
    const naturalEnd = findSectionEnd(lines, index);
    const end = aboveLead ? Math.min(naturalEnd, leadIndex) : naturalEnd;
    sections.push({ heading, start: index, end, text: lines.slice(index, end).join('\n').trimEnd(), aboveLead });
  }
  return sections;
}

function asSection(section: RawSection): ChangelogSection {
  return { heading: section.heading, start: section.start, end: section.end, text: section.text };
}

function versionOf(heading: string): string {
  const match = VERSION_IN_HEADING.exec(heading.trim());
  return match === null ? '' : (match[1] ?? '');
}

/** 本版段落：0 个就新建，1 个就地更新，多于 1 个拒绝自动处理。 */
export function locateVersion(layout: ChangelogLayout, version: string): VersionTarget {
  const matches = layout.versions.filter((section) => section.version === version);
  const single = matches.length === 1 ? matches[0] : undefined;
  return { section: single ?? null, count: matches.length };
}

/** 比本版更新的版本段落若就在上面，说明 package.json 的 version 没提升。 */
export function newerVersionHeading(layout: ChangelogLayout, target: VersionTarget): string {
  const section = target.section;
  const absent = section === null;
  if (absent) return '';
  const newest = layout.versions[0];
  const unknown = newest === undefined;
  if (unknown) return '';
  const isTarget = newest.start === section.start;
  return isTarget ? '' : newest.heading;
}

export function buildSection(heading: string, entries: string[]): string {
  return [heading, '', ...entries].join('\n');
}

function hasTrailingBlankLine(sequence: string[]): boolean {
  return sequence.length > 0 && (sequence[sequence.length - 1] ?? '').trim() === '';
}

/** 段目前后各留一个空行：插入与就地更新共用同一种接缝。 */
function appendSection(sequence: string[], sectionLines: string[]): void {
  while (hasTrailingBlankLine(sequence)) sequence.pop();
  const empty = sequence.length === 0;
  if (!empty) sequence.push('');
  sequence.push(...sectionLines, '');
}

function joinLines(sequence: string[], trailingNewline: boolean): string {
  const trimmed = [...sequence];
  while (hasTrailingBlankLine(trimmed)) trimmed.pop();
  const body = trimmed.join('\n');
  return trailingNewline ? `${body}\n` : body;
}

/** 就地更新：保留原标题与位置，同时把 `## Unreleased` 折进本版段落。 */
export function buildUpdatedText(text: string, layout: ChangelogLayout, target: ChangelogSection, section: string): string {
  const lines = text.split('\n');
  const sectionLines = section.split('\n');
  const dropped = layout.unreleased;
  const merged: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const unreleasedLine = dropped !== null && index >= dropped.start && index < dropped.end;
    if (unreleasedLine) continue;
    const replacedLine = index >= target.start && index < target.end;
    if (!replacedLine) {
      merged.push(lines[index] ?? '');
      continue;
    }
    const firstReplacedLine = index === target.start;
    if (firstReplacedLine) appendSection(merged, sectionLines);
  }
  return joinLines(merged, text.endsWith('\n'));
}

export function buildNextText(text: string, layout: ChangelogLayout, section: string): string {
  const lines = text.split('\n');
  const sectionLines = section.split('\n');
  if (layout.unreleased !== null) {
    const before = lines.slice(0, layout.unreleased.start);
    const after = lines.slice(layout.unreleased.end);
    return [...before, ...sectionLines, '', ...after].join('\n');
  }
  const rest = lines.slice(layout.leadIndex + 1);
  while (rest.length > 0 && rest[0].trim() === '') rest.shift();
  const merged = [...lines.slice(0, layout.leadIndex + 1), '', ...sectionLines, '', ...rest];
  const joined = merged.join('\n');
  const trailingNewline = text.endsWith('\n');
  const missingNewline = !joined.endsWith('\n');
  return trailingNewline && missingNewline ? `${joined}\n` : joined;
}

function removeHeadingOnce(sequence: string[], heading: string): string[] {
  const absent = heading === '';
  if (absent) return sequence;
  const index = sequence.indexOf(heading);
  const found = index >= 0;
  if (!found) return sequence;
  return [...sequence.slice(0, index), ...sequence.slice(index + 1)];
}

function describeMismatch(expected: string[], actual: string[]): string {
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    const left = expected[index] ?? '（缺失）';
    const right = actual[index] ?? '（缺失）';
    const differs = left !== right;
    if (differs) return `第 ${index + 1} 个标题期望 “${left}”，实际 “${right}”`;
  }
  return '标题数量或顺序不同';
}

export function checkHeadings(
  beforeText: string,
  afterText: string,
  newHeading: string,
  replacedHeading: string,
): string[] {
  const expected = removeHeadingOnce(headings(beforeText), replacedHeading);
  const actual = removeHeadingOnce(headings(afterText), newHeading);
  const sameLength = expected.length === actual.length;
  const sameItems = sameLength && expected.every((line, index) => line === actual[index]);
  if (sameItems) return [];
  return [`写入会改变原有标题序列，已拒绝：${describeMismatch(expected, actual)}`];
}
