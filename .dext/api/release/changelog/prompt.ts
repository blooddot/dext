import { ask, type AskResult } from 'dext';
import { MAX_ENTRIES, MAX_ENTRY_LENGTH } from './draft.ts';
import type { GitRange } from './git.ts';
import type { VersionTarget } from './layout.ts';
import type { ChangelogContext } from './planning.ts';

const RULES = ['release/changelog.md'];

interface AskMaterial extends GitRange {
  version: string;
  date: string;
  unreleased: string;
  orphans: string;
  currentSection: string;
}

export function buildAskMaterial(context: ChangelogContext, range: GitRange, target: VersionTarget): AskMaterial {
  return {
    version: context.version,
    date: context.date,
    since: range.since,
    sinceKind: range.sinceKind,
    sinceCommit: range.sinceCommit,
    stat: range.stat,
    diff: range.diff,
    unreleased: context.layout.unreleased === null ? '' : context.layout.unreleased.text,
    orphans: context.layout.orphans.map((section) => section.text).join('\n\n'),
    currentSection: target.section === null ? '' : target.section.text,
  };
}

export function composeAskInput(material: AskMaterial): string {
  const unreleased = material.unreleased === '' ? '（不存在）' : material.unreleased;
  const orphans = material.orphans === '' ? '（不存在）' : material.orphans;
  const updating = material.currentSection !== '';
  const current = updating ? material.currentSection : '（不存在，本次新建段落）';
  const goal = updating
    ? `就地更新 ${material.version} 的 CHANGELOG 段落：段落已存在，标题与日期由调用方保留。`
    : `整理 ${material.version}（${material.date}）的 CHANGELOG 新段落。`;
  return [
    goal,
    `对比范围：${material.since}...HEAD，类型 ${material.sinceKind}，起点 commit ${material.sinceCommit}。`,
    '## git diff --stat',
    material.stat,
    '## git diff',
    material.diff,
    '## 来源一：现有 ## Unreleased 段落原文',
    unreleased,
    '## 来源二：All notable changes 引导行上方的无版本 ## 段落原文',
    orphans,
    '## 来源三',
    '只出现在 diff 中、上面来源都没有提到的变化，请从 diff 自行识别。',
    '## 来源四：现有本版段落原文',
    current,
    '来源四非空时是就地更新：仍成立的旧条目保留它的事实，但措辞可以按预算压缩。',
    `预算：entries 最多 ${MAX_ENTRIES} 条，每条正文不超过 ${MAX_ENTRY_LENGTH} 字符；超出会被拒绝。`,
    '按 rules/release/changelog.md 的分类与写法返回 JSON 对象，不要输出 JSON 以外的文字。',
  ].join('\n\n');
}

export async function composeSection(input: string): Promise<AskResult> {
  return ask({ input, rules: RULES });
}
