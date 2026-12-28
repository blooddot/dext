/// <reference types="node" />
import { readFile } from "node:fs/promises";
import {
  VERSION_HEADING, VERSION_IN_HEADING,
  type ChangelogFacts, type LocalFacts, type VersionHeading, type Versions
} from "./contracts.ts";
import { asObject, asString, lineOf } from "./values.ts";

function safeParse(text: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

async function readOptional(target: string): Promise<string> {
  try {
    return await readFile(target, "utf8");
  } catch {
    return "";
  }
}

async function readVersions(): Promise<Versions> {
  const packageText = await readFile("package.json", "utf8");
  const pkg = safeParse(packageText);
  if (pkg === null) throw new Error("工作区根目录的 package.json 不是合法 JSON，无法读取本次发布版本。");
  const version = asString(pkg.version);
  const missing = version === "";
  if (missing) throw new Error("工作区根目录的 package.json 没有 version 字段，无法确定本次发布版本。");
  const lockText = await readOptional("package-lock.json");
  const lock = lockText === "" ? null : safeParse(lockText);
  const root = lock === null ? {} : asObject(asObject(lock.packages)[""]);
  return {
    version,
    packageText,
    lockPresent: lockText !== "",
    lockBroken: lockText !== "" && lock === null,
    lockTop: lock === null ? "" : asString(lock.version),
    lockTopLine: lockText === "" ? 1 : lineOf(lockText, /"version"\s*:/u),
    lockRoot: asString(root.version),
    lockRootLine: lockText === "" ? 1 : lineOfRootLockVersion(lockText)
  };
}

async function readChangelog(version: string): Promise<ChangelogFacts> {
  const text = await readOptional("CHANGELOG.md");
  const headings = versionHeadings(text);
  const firstVersion = headings.length > 0 ? (headings[0] ?? null) : null;
  const packageSection = headings.find((heading) => heading.version === version) ?? null;
  const introIndex = text.split(/\r?\n/u).findIndex((line) => /all notable changes/iu.test(line));
  return {
    present: text !== "",
    firstVersion,
    packageSection,
    sectionText: packageSection === null ? "" : packageSection.text,
    introLine: introIndex + 1
  };
}

/** 版本、CHANGELOG、baseline 只读这一次，判断与组装共用。 */
export async function readLocalFacts(baselineTarget: string): Promise<LocalFacts> {
  const versions = await readVersions();
  const changelog = await readChangelog(versions.version);
  const baseline = await readOptional(baselineTarget);
  return { versions, changelog, baseline };
}

function versionHeadings(text: string): VersionHeading[] {
  const lines = text.split(/\r?\n/u);
  const headings: VersionHeading[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const heading = VERSION_HEADING.exec(lines[index] ?? "");
    if (heading === null) continue;
    const version = versionFromHeading(heading[1] ?? "");
    if (version === "") continue;
    const end = sectionEnd(lines, index);
    headings.push({ version, line: index + 1, endLine: end, text: lines.slice(index, end).join("\n") });
  }
  return headings;
}

function versionFromHeading(heading: string): string {
  const match = VERSION_IN_HEADING.exec(heading.trim());
  return match === null ? "" : (match[1] ?? "");
}

function sectionEnd(lines: string[], start: number): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^#{1,2}\s+/u.test(line)) return index;
  }
  return lines.length;
}

function lineOfRootLockVersion(text: string): number {
  const start = text.search(/"":\s*\{/u);
  if (start < 0) return 1;
  const match = /"version"\s*:/u.exec(text.slice(start));
  if (match === null) return 1;
  return text.slice(0, start + match.index).split(/\r?\n/u).length;
}
