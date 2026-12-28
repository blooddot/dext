/// <reference types="node" />
import { mkdir, writeFile } from 'node:fs/promises';
import { template, terminal, type TemplateResult, type TerminalResult } from 'dext';
import { GIT_TIMEOUT_MS, LARGE_CHANGE_LINES, NOTES_DIR, NOTES_TEMPLATE, RULES } from './notes/constants.ts';
import {
  assertUsableSource, composeChangeEvidence, composeKindCommand, composeLogCommand,
  composePatchCommand, composeResolveCommand, composeStatCommand, countChangedLines,
  kindFromSymbolic, parseSource, stripAnsi, type GitCommand
} from './notes/git.ts';
import { readLocalFacts } from './notes/local.ts';
import { composeNotesInput, composeNotesTitle, validatedNotesText } from './notes/prompt.ts';
import { collectWarnings, composeNotesPath, reportOutcome, type ReleaseNotesReport } from './notes/report.ts';

async function runGit(command: GitCommand): Promise<TerminalResult> {
  return terminal({ command, timeout_ms: GIT_TIMEOUT_MS });
}

async function renderNotes(title: string, input: string): Promise<TemplateResult> {
  return template({ source: NOTES_TEMPLATE, values: { title }, input, rules: RULES });
}

/** 根据指定起点到 HEAD 的改动和本版 CHANGELOG 生成中英双语发布说明。 */
export async function notes(since: string): Promise<ReleaseNotesReport> {
  const sourceResult = await runGit(composeResolveCommand(since));
  const source = parseSource(sourceResult);
  assertUsableSource(since, source);

  const kindResult = await runGit(composeKindCommand(since));
  const sinceKind = kindFromSymbolic(kindResult.stdout);
  const statResult = await runGit(composeStatCommand(source.commit));
  const stat = stripAnsi(statResult.stdout);
  const useLog = countChangedLines(stat) > LARGE_CHANGE_LINES;
  const changeResult = await runGit(useLog ? composeLogCommand(source.commit) : composePatchCommand(source.commit));
  const local = await readLocalFacts();
  const changes = composeChangeEvidence(since, useLog, changeResult);

  const title = composeNotesTitle(local);
  const rendered = await renderNotes(title, composeNotesInput({ since, sinceKind, source, stat, changes, local }));
  const notesText = validatedNotesText(rendered);

  const warnings = collectWarnings(local.changelog, local.versions.version, changes.body);
  const ready = warnings.length === 0;
  const path = composeNotesPath(local);
  await mkdir(NOTES_DIR, { recursive: true });
  await writeFile(path, `${notesText}\n`, 'utf8');

  const report: ReleaseNotesReport = {
    ready,
    version: local.versions.version,
    date: local.date,
    since,
    sinceKind,
    sinceCommit: source.commit,
    notes: notesText,
    path,
    warnings
  };
  reportOutcome(report, ready);
  return report;
}
