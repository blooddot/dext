import { terminal, type TerminalResult } from "dext";
import type { Blocker, ChangelogFacts, VerdictDetail, Versions } from "./contracts.ts";
import type { VersionHeading } from "../shared/changelog.ts";
import { lineOf } from "./shared/lines.ts";

const CHECK_TIMEOUT_MS = 600_000;
export const CHECK_COMMAND = "npm run check";
const EVIDENCE_CHAR_LIMIT = 1_600;

interface VersionFact {
  place: string;
  value: string;
  file: string;
  line: number;
}

interface VersionCheck {
  ok: boolean;
  how: string;
  facts: VersionFact[];
  blockers: Blocker[];
}

interface CheckOutcome extends VerdictDetail {
  blocker: Blocker | null;
}

interface SectionCheck {
  ok: boolean;
  how: string;
  blocker: Blocker | null;
}

export async function runCheckCommand(command: string): Promise<TerminalResult> {
  return terminal({ command, timeout_ms: CHECK_TIMEOUT_MS });
}

function tail(value: string, limit: number): string {
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `…${trimmed.slice(trimmed.length - limit)}`;
}

function packageVersionLine(versions: Versions): number {
  return lineOf(versions.packageText, /"version"\s*:/u);
}

export function formatVersionValue(fact: VersionFact): string {
  return fact.value === "" ? "（不存在或为空）" : fact.value;
}

export function readVersionFacts(versions: Versions, changelog: ChangelogFacts): [VersionFact, VersionFact, VersionFact, VersionFact] {
  const first = changelog.firstVersion;
  return [
    { place: "package.json 的 version", value: versions.version, file: "package.json", line: packageVersionLine(versions) },
    { place: "package-lock.json 顶层 version", value: versions.lockTop, file: "package-lock.json", line: versions.lockTopLine },
    { place: "package-lock.json 的 packages[\"\"].version", value: versions.lockRoot, file: "package-lock.json", line: versions.lockRootLine },
    { place: "CHANGELOG 第一个版本段落标题的版本号", value: first === null ? "" : first.version, file: "CHANGELOG.md", line: first === null ? 1 : first.line }
  ];
}

function lockVersionBlocker(id: string, fact: VersionFact, version: string, packageLine: number): Blocker {
  const valueText = fact.value === "" ? "（不存在或为空）" : `"${fact.value}"`;
  return {
    id,
    title: `${fact.place} 是 ${valueText}，与 package.json 的 "${version}" 不一致`,
    file: fact.file,
    line: fact.line,
    evidence: `package-lock.json:${fact.line} → ${fact.place} = ${valueText}；package.json:${packageLine} → "version": "${version}"（输入：工作区根目录的 package.json 与 package-lock.json）`,
    repro: "node -p \"require('./package.json').version\"; node -p \"require('./package-lock.json').version\"; node -p \"require('./package-lock.json').packages[''].version\"",
    consequence: `安装与打包用的清单里记录的版本与 package.json 不同，装 ${version} 的用户在包页面、升级提示和 lock 文件里看到的是另一个版本号。`,
    fix: `把该处改成 ${version}，再运行 npm install --package-lock-only 并重新提交 package-lock.json。`
  };
}

export function compareVersions(versions: Versions, changelog: ChangelogFacts): VersionCheck {
  const version = versions.version;
  const packageLine = packageVersionLine(versions);
  const facts = readVersionFacts(versions, changelog);
  const blockers: Blocker[] = [];
  if (versions.lockBroken) {
    blockers.push({
      id: "version-lock-unparsable",
      title: "package-lock.json 无法解析，版本一致性无法核对",
      file: "package-lock.json",
      line: 1,
      evidence: `package-lock.json:1 → 文件存在但 JSON 解析失败（输入：工作区根目录的 package-lock.json）`,
      repro: "node -p \"require('./package-lock.json').version\"",
      consequence: `npm 无法按现有 lock 复现安装，装 ${version} 的用户与 CI 拿到的依赖树和发布时不一致。`,
      fix: "修好 package-lock.json 的语法，或删除后运行 npm install --package-lock-only 重新生成。"
    });
  }
  const topWrong = versions.lockBroken === false && versions.lockTop !== version;
  if (topWrong) blockers.push(lockVersionBlocker("version-lock-top", facts[1], version, packageLine));
  const rootWrong = versions.lockBroken === false && versions.lockRoot !== version;
  if (rootWrong) blockers.push(lockVersionBlocker("version-lock-root", facts[2], version, packageLine));
  const lockOk = versions.lockPresent && versions.lockBroken === false && versions.lockTop === version && versions.lockRoot === version;
  const first = changelog.firstVersion;
  const changelogOk = first !== null && first.version === version;
  const how = facts.map((fact) => `${fact.place}=${formatVersionValue(fact)}`).join("；");
  return { ok: lockOk && changelogOk, how, facts, blockers };
}

function missingChangelog(version: string): SectionCheck {
  return {
    ok: false,
    how: "工作区根目录没有 CHANGELOG.md",
    blocker: {
      id: "changelog-missing",
      title: "工作区根目录没有 CHANGELOG.md",
      file: "CHANGELOG.md",
      line: 1,
      evidence: "`CHANGELOG.md:1` 读取失败（ENOENT，输入：工作区根目录的 CHANGELOG.md）",
      repro: "ls CHANGELOG.md",
      consequence: `发布 ${version} 时升级者看不到本版改了什么，破坏性改动没有提前告知，也无法判断是否需要迁移。`,
      fix: `新增 CHANGELOG.md，把 \`## ${version}\` 写成本文件的第一个版本段落。`
    }
  };
}

function missingVersionSection(first: VersionHeading | null, version: string): SectionCheck {
  const firstText = first === null
    ? "文件中没有任何 `## <version>` 段落"
    : `文件中第一个版本段落是 ${first.version}（CHANGELOG.md:${first.line}）`;
  const line = first === null ? 1 : first.line;
  return {
    ok: false,
    how: `缺少 ## ${version} 段落；${firstText}`,
    blocker: {
      id: "changelog-section-missing",
      title: `CHANGELOG 缺少 ## ${version} 段落`,
      file: "CHANGELOG.md",
      line,
      evidence: `CHANGELOG.md:${line} → ${firstText}；package.json 的 version 是 ${version}（输入：工作区根目录的 CHANGELOG.md 与 package.json）`,
      repro: "grep -n '^## ' CHANGELOG.md | head -n 5",
      consequence: `发布 ${version} 时包页面没有任何本版说明，升级者只能翻 git log，本版的删除与默认值改动不会被提前发现。`,
      fix: `在 Unreleased 与 "All notable changes" 引导行之后新增 \`## ${version}\` 段落，逐条列出本版用户可见变化与破坏性改动。`
    }
  };
}

function misorderedVersionSection(first: VersionHeading | null, section: VersionHeading, version: string): SectionCheck {
  const firstVersion = first === null ? "（无）" : first.version;
  const firstLine = first === null ? 1 : first.line;
  return {
    ok: false,
    how: `${version} 段落在 CHANGELOG.md:${section.line}，但第一个版本段落是 ${firstVersion}（CHANGELOG.md:${firstLine}）`,
    blocker: {
      id: "changelog-section-order",
      title: `${version} 不是 CHANGELOG 的第一个版本段落`,
      file: "CHANGELOG.md",
      line: section.line,
      evidence: `CHANGELOG.md:${section.line} 是 \`## ${version}\`，而 CHANGELOG.md:${firstLine} 的 ${firstVersion} 排在它前面（输入：CHANGELOG.md 的 ## 标题顺序）`,
      repro: "grep -n '^## ' CHANGELOG.md",
      consequence: `读者与自动化脚本都会把第一个版本段落当成最新版，于是 ${version} 的说明被读成 ${firstVersion}，发布说明指向旧改动。`,
      fix: `把 \`## ${version}\` 段落移到 Unreleased 之后、${firstVersion} 段落之前。`
    }
  };
}

function sectionAboveIntro(changelog: ChangelogFacts, section: VersionHeading, version: string): SectionCheck {
  return {
    ok: false,
    how: `${version} 段落位于 "All notable changes" 引导行（CHANGELOG.md:${changelog.introLine}）之上`,
    blocker: {
      id: "changelog-section-position",
      title: `${version} 段落排在 "All notable changes" 引导行之上`,
      file: "CHANGELOG.md",
      line: section.line,
      evidence: `CHANGELOG.md:${section.line} 的 \`## ${version}\` 在 CHANGELOG.md:${changelog.introLine} 的引导行之前（输入：工作区根目录的 CHANGELOG.md）`,
      repro: "grep -n 'All notable changes' CHANGELOG.md",
      consequence: `文件还没说明自己在记录什么就先出现版本明细，段落切分会把引导行并进 ${version} 段落，读者与工具都拿不到稳定的版本边界。`,
      fix: `把 "All notable changes" 引导行移到文件最前面，让 \`## ${version}\` 段落排在它下面。`
    }
  };
}

export function inspectChangelogSection(changelog: ChangelogFacts, version: string): SectionCheck {
  const first = changelog.firstVersion;
  const section = changelog.packageSection;

  if (changelog.present === false) {
    return missingChangelog(version);
  }

  if (section === null) {
    return missingVersionSection(first, version);
  }

  const firstIsSection = first !== null && first.line === section.line;
  if (firstIsSection === false) {
    return misorderedVersionSection(first, section, version);
  }

  const aboveIntro = changelog.introLine > 0 && section.line < changelog.introLine;
  if (aboveIntro) {
    return sectionAboveIntro(changelog, section, version);
  }

  const introNote = changelog.introLine === 0
    ? "文件里没有 \"All notable changes\" 引导行"
    : `位于引导行 CHANGELOG.md:${changelog.introLine} 之后`;
  return {
    ok: true,
    how: `CHANGELOG.md:${section.line} 起是第一个版本段落 ## ${version}，${introNote}`,
    blocker: null
  };
}

export function readCheckOutcome(result: TerminalResult, packageText: string): CheckOutcome {
  const seconds = Math.round(result.duration_ms / 1000);
  const how = `${result.command} → 退出码 ${result.exit_code}（${result.status}，${seconds}s）`;
  const passed = result.exit_code === 0;
  if (passed) return { result: "pass", how, blocker: null };
  const output = tail([result.stdout, result.stderr].filter((value) => value.trim() !== "").join("\n"), EVIDENCE_CHAR_LIMIT);
  return {
    result: "fail",
    how,
    blocker: {
      id: "check-command",
      title: `npm run check 失败（退出码 ${result.exit_code}）`,
      file: "package.json",
      line: lineOf(packageText, /"check"\s*:/u),
      evidence: `${result.command} → 退出码 ${result.exit_code}；输出末尾：${output === "" ? "（无输出）" : output}`,
      repro: CHECK_COMMAND,
      consequence: "提交前跑 npm run check 的任何人都看到同一处失败；lint、类型、测试或构建任一未通过时，release/ 里的包会带着该问题，vscode:prepublish 也会在这里中断。",
      fix: "按输出里的第一处报错修到 npm run check 退出码为 0，再重新审查。"
    }
  };
}
