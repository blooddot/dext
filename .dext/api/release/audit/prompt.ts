import { FILE_LIMIT, LINE_LIMIT, type JudgeInput } from "./contracts.ts";
import { formatVersionValue, readVersionFacts } from "./checks.ts";

const DIFF_CHAR_LIMIT = 120_000;
const SECTION_CHAR_LIMIT = 24_000;
const FILE_LIST_CHAR_LIMIT = 12_000;
const BASELINE_CHAR_LIMIT = 12_000;

function limitText(value: string, limit: number): string {
  const trimmed = value.trim();
  const short = trimmed.length <= limit;
  return short ? trimmed : `${trimmed.slice(0, limit)}\n…（已截断，原文 ${trimmed.length} 字符）`;
}

function judgeOutputRequirements(): string {
  return [
    "## 输出要求",
    "- 顶层键固定为 alignment、upgrade、netChange、blockers、advisories、changelogGap，缺内容用空数组，不要省略键。",
    "- alignment、upgrade、netChange 都要给出 result（pass/fail/skip）与 how（写明核对了什么）。",
    "- blockers 只放同时写得出 evidence（可复现命令加输出，或 文件:行 加具体输入）、consequence（谁在什么情况下看到什么坏结果）、repro 与 fix 的项；写不出来的降级进 advisories。",
    "- 过程条目进 advisories，并在 note 里注明「应从本版段落删除」。",
    "- 所有 file 都是相对工作区根目录的路径，line 从 1 开始。"
  ].join("\n");
}

function describeAuditFacts(
  parts: JudgeInput, version: string, narrowed: string, checkHow: string, sectionWhere: string
): string {
  return [
    "## 已确定的事实",
    `- since（原样）：${parts.since}`,
    `- 解析结果：kind=${parts.sinceKind}，commit=${parts.source.commit}`,
    `- HEAD：${parts.source.head}`,
    `- 版本（package.json，原样回显）：${version}`,
    `- 改动规模：${parts.scope.fileCount} 个文件，${parts.scope.changedLines} 行（insertions + deletions）`,
    `- 判断拿到的 diff：${narrowed}`,
    `- npm run check：${checkHow}`,
    `- CHANGELOG 本版段落位置：${sectionWhere}`
  ].join("\n");
}

export function composeJudgeInput(parts: JudgeInput): string {
  const changelog = parts.local.changelog;
  const version = parts.local.versions.version;
  const section = changelog.packageSection;
  const first = changelog.firstVersion;
  const sectionBody = section === null
    ? `（CHANGELOG.md 中没有 ## ${version} 段落；第一个版本段落是 ${first === null ? "（无）" : `${first.version}（第 ${first.line} 行）`}）`
    : limitText(section.text, SECTION_CHAR_LIMIT);
  const sectionWhere = section === null ? "缺少本版段落" : `CHANGELOG.md:${section.line}-${section.endLine}`;
  const factLines = readVersionFacts(parts.local.versions, changelog).map((fact) => `- ${fact.place}：${formatVersionValue(fact)}（${fact.file}:${fact.line}）`);
  const fileLines = parts.scope.files.length === 0
    ? "（git diff --stat 没有给出文件行）"
    : limitText(parts.scope.files.map((file) => `- ${file}`).join("\n"), FILE_LIST_CHAR_LIMIT);
  const baselineBody = parts.local.baseline.trim() === ""
    ? `（${parts.baselinePath} 不存在或为空，本次没有已接受条目）`
    : limitText(parts.local.baseline, BASELINE_CHAR_LIMIT);
  const narrowed = parts.wide
    ? `改动规模超过 ${FILE_LIMIT} 个文件或 ${LINE_LIMIT} 行的阈值，这里只有源码文件的 diff；测试、文档与 lock 文件的改动见上面的 stat 与文件清单。`
    : "三点 diff 全文。";
  const statBody = parts.scope.summary === "" ? "（空）" : limitText(parts.scope.summary, 8_000);
  const checkHow = `${parts.check.command} → 退出码 ${parts.check.exit_code}（${parts.check.status}）`;
  return [
    `你是 Dext 发布前的只读审查员：判断当前 HEAD 是否可以发布为 package.json 里的版本 ${version}。只报告真正阻塞发布的问题。`,
    "严格按 .dext/rules/release/audit.md 的判据与输出契约返回一个 JSON 对象：不要 markdown 围栏，不要散文，不要额外的顶层键。",
    describeAuditFacts(parts, version, narrowed, checkHow, sectionWhere),
    [
      "## 宿主已核对，不要重复报告",
      ...factLines,
      `- git diff 一律三点：git diff ${parts.source.commit}...HEAD`,
      "- version-consistency、check-command、changelog-section 由宿主判定；你只补 changelog-alignment、upgrade-path、net-change，以及代码层面的 blocker 与 advisory。"
    ].join("\n"),
    ["## git diff --stat <since>...HEAD", "```text", statBody, "```"].join("\n"),
    ["## 改动文件（完整清单，含测试、文档与 lock 文件）", fileLines].join("\n"),
    ["## git diff <since>...HEAD", "```diff", limitText(parts.patch, DIFF_CHAR_LIMIT), "```"].join("\n"),
    ["## CHANGELOG 本版段落", "```md", sectionBody, "```"].join("\n"),
    ["## baseline（已接受条目，按位置跳过）", baselineBody].join("\n"),
    judgeOutputRequirements()
  ].join("\n\n");
}
