import { asRecord, describeError } from './values.ts';

export const MAX_ENTRY_LENGTH = 200;
export const MAX_ENTRIES = 60;
const MAX_REPORT_ENTRY = 200;

interface ReportEntry {
  entry: string;
  reason: string;
}

interface HumanEntry {
  entry: string;
  question: string;
}

export interface Draft {
  entries: string[];
  dropped: ReportEntry[];
  archiveCandidates: ReportEntry[];
  needsHuman: HumanEntry[];
  problems: string[];
}

function clipEntry(entry: string): string {
  return entry.slice(0, MAX_REPORT_ENTRY);
}

function arrayItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readStringList(value: unknown): string[] {
  const items = arrayItems(value);
  return items.filter((item): item is string => typeof item === 'string');
}

function readEntryText(record: Record<string, unknown>): string {
  return typeof record.entry === 'string' ? record.entry : '';
}

function readReasonEntries(value: unknown): ReportEntry[] {
  const items = arrayItems(value);
  const entries: ReportEntry[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const entry = readEntryText(record);
    const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
    const missingEntry = entry.trim() === '';
    if (missingEntry) continue;
    entries.push({ entry: clipEntry(entry), reason: reason === '' ? '模型未给出理由' : reason });
  }
  return entries;
}

function readHumanEntries(value: unknown): HumanEntry[] {
  const items = arrayItems(value);
  const entries: HumanEntry[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const entry = readEntryText(record);
    const question = typeof record.question === 'string' ? record.question.trim() : '';
    const missingEntry = entry.trim() === '';
    if (missingEntry) continue;
    entries.push({
      entry: clipEntry(entry),
      question: question === '' ? '请确认这条变化是否对用户可感知。' : question,
    });
  }
  return entries;
}

function extractJson(text: string): string {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  const closed = start >= 0 && end > start;
  return closed ? trimmed.slice(start, end + 1) : '';
}

function emptyDraft(problems: string[]): Draft {
  return { entries: [], dropped: [], archiveCandidates: [], needsHuman: [], problems };
}

export function parseDraft(text: string): Draft {
  const payload = extractJson(text);
  const missing = payload === '';
  if (missing) return emptyDraft(['模型输出中没有 JSON 对象，未得到分类结果。']);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    return emptyDraft([`模型输出不是合法 JSON：${describeError(error)}`]);
  }
  const record = asRecord(parsed);
  const rawEntries = record.entries;
  const entries = readStringList(rawEntries);
  const problems = readStringList(record.problems);
  const malformed = Array.isArray(rawEntries) && rawEntries.length !== entries.length;
  if (malformed) problems.push('模型输出的 entries 含非字符串项，已忽略。');
  return {
    entries,
    dropped: readReasonEntries(record.dropped),
    archiveCandidates: readReasonEntries(record.archiveCandidates),
    needsHuman: readHumanEntries(record.needsHuman),
    problems,
  };
}

export function checkEntries(entries: string[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const duplicate = seen.has(entry);
    const singleLine = !entry.includes('\n');
    const bullet = entry.startsWith('- ');
    const content = entry.slice(2).trim();
    const empty = content === '';
    if (!singleLine) problems.push(`条目不是单行：${clipEntry(entry)}`);
    if (!bullet) problems.push(`条目缺少 “- ” 列表标记：${clipEntry(entry)}`);
    if (empty) problems.push(`条目内容为空：${clipEntry(entry)}`);
    if (duplicate) problems.push(`条目重复出现：${clipEntry(entry)}`);
    const tooLong = content.length > MAX_ENTRY_LENGTH;
    if (tooLong) problems.push(`条目 ${content.length} 字符，超过 ${MAX_ENTRY_LENGTH} 字符预算，请删掉后两三个事实只留结论：${clipEntry(content)}`);
    seen.add(entry);
  }
  const tooMany = entries.length > MAX_ENTRIES;
  if (tooMany) problems.push(`本版整理了 ${entries.length} 条，超过 ${MAX_ENTRIES} 条预算；请把同一页面、同一标识符的变化合并成一条后重写。`);
  return problems;
}
