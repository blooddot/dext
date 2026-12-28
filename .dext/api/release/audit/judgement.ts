import type { Advisory, Blocker, ChangelogGap, Judgement, VerdictDetail } from "./contracts.ts";
import { asObject, asString } from "./values.ts";

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^\d+$/u.test(value.trim())) return Number.parseInt(value.trim(), 10);
  return 0;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseJsonObject(text: string): Record<string, unknown> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const found = start >= 0 && end > start;
  if (found === false) {
    throw new Error(`判断步骤没有返回 JSON 对象，返回内容开头：${text.slice(0, 400)}`);
  }
  const body = text.slice(start, end + 1);
  try {
    return asObject(JSON.parse(body));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`判断步骤返回的 JSON 无法解析：${reason}；原文开头：${body.slice(0, 400)}`);
  }
}

function readVerdict(raw: Record<string, unknown>, key: string): VerdictDetail {
  const entry = asObject(raw[key]);
  const result = entry.result;
  const how = asString(entry.how);
  const valid = result === "pass" || result === "fail" || result === "skip";
  if (valid === false) {
    throw new Error(`判断步骤返回的 JSON 缺少有效的 ${key}.result（pass/fail/skip），审查未完成。`);
  }
  return { result, how: how === "" ? `${key} 未给出说明` : how };
}

function toBlocker(value: unknown, index: number): Blocker | null {
  const raw = asObject(value);
  const title = asString(raw.title);
  const file = asString(raw.file);
  const line = asNumber(raw.line);
  const evidence = asString(raw.evidence);
  const repro = asString(raw.repro);
  const consequence = asString(raw.consequence);
  const fix = asString(raw.fix);
  const complete = title !== "" && file !== "" && line > 0 && evidence !== "" && repro !== "" && consequence !== "" && fix !== "";
  if (complete === false) return null;
  const id = asString(raw.id);
  return { id: id === "" ? `blocker-${index + 1}` : id, title, file, line, evidence, repro, consequence, fix };
}

function demoteBlocker(value: unknown, index: number): Advisory {
  const raw = asObject(value);
  const title = asString(raw.title);
  const file = asString(raw.file);
  const line = asNumber(raw.line);
  const evidence = asString(raw.evidence);
  const consequence = asString(raw.consequence);
  const missing: string[] = [];
  if (file === "") missing.push("file");
  if (line <= 0) missing.push("line");
  if (evidence === "") missing.push("evidence");
  if (consequence === "") missing.push("consequence");
  if (asString(raw.repro) === "") missing.push("repro");
  if (asString(raw.fix) === "") missing.push("fix");
  const note = [
    `阻断理由不完整（缺少 ${missing.length === 0 ? "可报告的完整字段" : missing.join("/")}），已从 blockers 降级，不计入发布阻塞。`,
    evidence === "" ? "" : `原证据：${evidence}`,
    consequence === "" ? "" : `原后果：${consequence}`
  ].filter((part) => part !== "").join(" ");
  const id = asString(raw.id);
  return {
    id: id === "" ? `demoted-${index + 1}` : `demoted-${id}`,
    title: title === "" ? "判断步骤给出了一条证据不足的阻塞项" : title,
    file,
    line,
    note
  };
}

function toAdvisory(value: unknown, index: number): Advisory | null {
  const raw = asObject(value);
  const title = asString(raw.title);
  const note = asString(raw.note);
  const resolvedTitle = title === "" ? note : title;
  if (resolvedTitle === "") return null;
  const id = asString(raw.id);
  return { id: id === "" ? `advisory-${index + 1}` : id, title: resolvedTitle, file: asString(raw.file), line: asNumber(raw.line), note };
}

function toChangelogGap(raw: Record<string, unknown>): ChangelogGap {
  const missing: ChangelogGap["missing"] = [];
  for (const item of asArray(raw.missing)) {
    const entry = asObject(item);
    const change = asString(entry.change);
    const file = asString(entry.file);
    if (change === "" || file === "") continue;
    missing.push({ change, file, line: Math.max(asNumber(entry.line), 1), evidence: asString(entry.evidence) });
  }
  const inaccurate: ChangelogGap["inaccurate"] = [];
  for (const item of asArray(raw.inaccurate)) {
    const entry = asObject(item);
    const claim = asString(entry.claim);
    const actual = asString(entry.actual);
    if (claim === "" || actual === "") continue;
    inaccurate.push({ claim, actual, file: asString(entry.file), line: asNumber(entry.line) });
  }
  const migrationMissing: ChangelogGap["migrationMissing"] = [];
  for (const item of asArray(raw.migrationMissing)) {
    const entry = asObject(item);
    const change = asString(entry.change);
    const needs = asString(entry.needs);
    if (change === "" || needs === "") continue;
    migrationMissing.push({ change, needs });
  }
  return { missing, inaccurate, migrationMissing };
}

export function normalizeJudgement(text: string): Judgement {
  const raw = parseJsonObject(text);
  const blockers: Blocker[] = [];
  const advisories: Advisory[] = [];
  for (const [index, value] of asArray(raw.blockers).entries()) {
    const blocker = toBlocker(value, index);
    if (blocker === null) {
      advisories.push(demoteBlocker(value, index));
    } else {
      blockers.push(blocker);
    }
  }
  for (const [index, value] of asArray(raw.advisories).entries()) {
    const advisory = toAdvisory(value, index);
    if (advisory !== null) advisories.push(advisory);
  }
  return {
    alignment: readVerdict(raw, "alignment"),
    upgrade: readVerdict(raw, "upgrade"),
    netChange: readVerdict(raw, "netChange"),
    blockers,
    advisories,
    changelogGap: toChangelogGap(asObject(raw.changelogGap))
  };
}
