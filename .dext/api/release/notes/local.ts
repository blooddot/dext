/// <reference types="node" />
import { readFile } from 'node:fs/promises';
import { CHANGELOG_PATH, PACKAGE_PATH, VERSION_HEADING, VERSION_IN_HEADING } from './constants.ts';

interface PackageInfo {
  name: string;
  version: string;
}

export interface ChangelogSection {
  present: boolean;
  firstVersion: string;
  firstLine: number;
  sectionLine: number;
  sectionEnd: number;
  text: string;
}

export interface LocalFacts {
  versions: PackageInfo;
  changelog: ChangelogSection;
  date: string;
}

interface VersionHeading {
  version: string;
  line: number;
  endLine: number;
  text: string;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asObject(value: unknown): Record<string, unknown> {
  const object = typeof value === 'object' && value !== null && Array.isArray(value) === false;
  return object ? (value as Record<string, unknown>) : {};
}

function parsePackageJson(text: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function readOptional(target: string): Promise<string> {
  try {
    return await readFile(target, 'utf8');
  } catch {
    return '';
  }
}

function buildPackageInfo(name: string, version: string): PackageInfo {
  return { name: name === '' ? 'Release' : name, version };
}

async function readPackageInfo(): Promise<PackageInfo> {
  const text = await readFile(PACKAGE_PATH, 'utf8');
  const pkg = parsePackageJson(text);
  if (pkg === null) throw new Error(`${PACKAGE_PATH} 不是合法 JSON，无法确定本次发布的版本。`);
  const version = asString(pkg.version);
  if (version === '') throw new Error(`${PACKAGE_PATH} 缺少 version 字段，无法确定本次发布的版本。`);
  const displayName = asString(pkg.displayName);
  const name = displayName === '' ? asString(pkg.name) : displayName;
  return buildPackageInfo(name, version);
}

function buildChangelogSection(text: string, first: VersionHeading | null, section: VersionHeading | null): ChangelogSection {
  return {
    present: text !== '',
    firstVersion: first === null ? '' : first.version,
    firstLine: first === null ? 1 : first.line,
    sectionLine: section === null ? 1 : section.line,
    sectionEnd: section === null ? 1 : section.endLine,
    text: section === null ? '' : section.text
  };
}

async function readChangelog(version: string): Promise<ChangelogSection> {
  const text = await readOptional(CHANGELOG_PATH);
  const headings = versionHeadings(text);
  const first = headings[0] ?? null;
  const section: VersionHeading | null = headings.find((heading) => heading.version === version) ?? null;
  return buildChangelogSection(text, first, section);
}

function buildLocalFacts(versions: PackageInfo, changelog: ChangelogSection): LocalFacts {
  return { versions, changelog, date: localDate(new Date()) };
}

/** 版本、CHANGELOG 与日期只读这一次，整理与组装共用。 */
export async function readLocalFacts(): Promise<LocalFacts> {
  const versions = await readPackageInfo();
  const changelog = await readChangelog(versions.version);
  return buildLocalFacts(versions, changelog);
}

function versionHeadings(text: string): VersionHeading[] {
  const lines = text.split(/\r?\n/u);
  const headings: VersionHeading[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const heading = VERSION_HEADING.exec(lines[index] ?? '');
    if (heading === null) continue;
    const version = versionFromHeading(heading[1] ?? '');
    if (version === '') continue;
    const end = sectionEnd(lines, index);
    headings.push({ version, line: index + 1, endLine: end, text: lines.slice(index, end).join('\n') });
  }
  return headings;
}

function versionFromHeading(heading: string): string {
  const match = VERSION_IN_HEADING.exec(heading.trim());
  return match === null ? '' : (match[1] ?? '');
}

function sectionEnd(lines: string[], start: number): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (/^#{1,2}\s+/u.test(line)) return index;
  }
  return lines.length;
}
