import type { TemplateResult } from 'dext';
import { NOTES_TEMPLATE, PATCH_CHAR_LIMIT, PLACEHOLDER_LEFT, SECTION_CHAR_LIMIT, STAT_CHAR_LIMIT } from './constants.ts';
import type { SinceKind, SourceResolution } from '../shared/git.ts';
import type { ChangeEvidence } from './git.ts';
import type { LocalFacts } from './local.ts';

interface NotesInput {
  since: string;
  sinceKind: SinceKind;
  source: Pick<SourceResolution, 'commit' | 'head'>;
  stat: string;
  changes: ChangeEvidence;
  local: LocalFacts;
}

function limitText(value: string, limit: number): string {
  const trimmed = value.trim();
  const short = trimmed.length <= limit;
  return short ? trimmed : `${trimmed.slice(0, limit)}\n…（已截断，共 ${trimmed.length} 字符）`;
}

export function composeNotesTitle(local: LocalFacts): string {
  return `${local.versions.name} ${local.versions.version}`;
}

export function composeNotesInput(parts: NotesInput): string {
  const version = parts.local.versions.version;
  const changelog = parts.local.changelog;
  const first = changelog.firstVersion === '' ? '（无）' : `${changelog.firstVersion}（CHANGELOG.md:${changelog.firstLine}）`;
  const sectionNote = changelog.text === ''
    ? `CHANGELOG.md 中没有 ## ${version} 段落；第一个版本段落是 ${first}。`
    : `CHANGELOG.md:${changelog.sectionLine}-${changelog.sectionEnd}`;
  const statBody = parts.stat.trim() === '' ? '（空）' : limitText(parts.stat, STAT_CHAR_LIMIT);
  const changesBody = parts.changes.body.trim() === '' ? '（空）' : limitText(parts.changes.body, PATCH_CHAR_LIMIT);
  const changelogBody = changelog.text === '' ? '（不存在）' : limitText(changelog.text, SECTION_CHAR_LIMIT);
  return [
    `写 ${parts.local.date} 的中英双语发布说明：表格字段值按 .dext/templates/release/notes.md 的字段说明填写，结构由模板渲染，你不要自己写标题、节名或列表符号。`,
    '分类与写法按 .dext/rules/release/notes.md：CHANGELOG 本版段落是主要来源，diff 用于核对。',
    [
      '## 已确定的事实',
      `- 版本：${version}`,
      `- 日期：${parts.local.date}`,
      `- since（原样）：${parts.since}`,
      `- 解析结果：kind=${parts.sinceKind}，commit=${parts.source.commit}`,
      `- HEAD：${parts.source.head}`,
      `- CHANGELOG 本版段落位置：${sectionNote}`
    ].join('\n'),
    ['## git diff --stat <since>...HEAD', '```text', statBody, '```'].join('\n'),
    ['## ' + parts.changes.heading, '```text', changesBody, '```'].join('\n'),
    ['## CHANGELOG 本版段落原文', '```md', changelogBody, '```'].join('\n')
  ].join('\n\n');
}

export function validatedNotesText(rendered: TemplateResult): string {
  const notesText = rendered.text.trim();
  if (notesText === '' || PLACEHOLDER_LEFT.test(notesText)) {
    throw new Error(`模板 ${NOTES_TEMPLATE} 渲染结果为空或仍有未填字段：${notesText.slice(0, 400)}`);
  }
  return notesText;
}
