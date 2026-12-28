import { ask, type AskResult } from "dext";
import { readLocalFacts } from "./audit/local.ts";
import { AUDIT_RULES, type AuditReport } from "./audit/contracts.ts";
import {
  assertAuditSource, composeDiffCommand, composeRefCommand, composeResolveCommand,
  composeSourceDiffCommand, exceedsDiffLimits, readDiffDocument, readRefInfo, selectPatch
} from "./audit/git.ts";
import { composeKindCommand, parseSource as readSource } from "./shared/git.ts";
import { runGitCommand } from "./shared/gitTerminal.ts";
import { CHECK_COMMAND, runCheckCommand } from "./audit/checks.ts";
import { composeJudgeInput } from "./audit/prompt.ts";
import { normalizeJudgement } from "./audit/judgement.ts";
import { assembleReport, finishReport } from "./audit/report.ts";

const DEFAULT_BASELINE_PATH = ".dext/release-audit-baseline.md";

async function judgeChanges(input: string): Promise<AskResult> {
  return ask({ input, rules: AUDIT_RULES });
}

export async function audit(since: string, baselinePath?: string): Promise<AuditReport> {
  const baselineTarget = baselinePath ?? DEFAULT_BASELINE_PATH;

  const sourceResult = await runGitCommand(composeResolveCommand(since));
  const source = readSource(sourceResult);
  assertAuditSource(source, since);

  const kindResult = await runGitCommand(composeKindCommand(since));
  const refResult = await runGitCommand(composeRefCommand(since));
  const refInfo = readRefInfo(kindResult.stdout, refResult.stdout, since);

  const diffResult = await runGitCommand(composeDiffCommand(source.commit));
  const document = readDiffDocument(diffResult.stdout);
  const scope = document.scope;
  const wide = exceedsDiffLimits(scope);
  let detail = diffResult;
  if (wide) {
    detail = await runGitCommand(composeSourceDiffCommand(source.commit));
  }
  const patch = selectPatch(wide, detail, document);

  const local = await readLocalFacts(baselineTarget);
  const check = await runCheckCommand(CHECK_COMMAND);

  const raw = await judgeChanges(composeJudgeInput({
    since, sinceKind: refInfo.sinceKind, source,
    scope, wide, patch,
    local, check, baselinePath: baselineTarget
  }));
  const judgement = normalizeJudgement(raw.text);

  const report = assembleReport({
    since, sinceKind: refInfo.sinceKind, source, refInfo,
    scope, wide, detail,
    check, local, judgement
  });
  return finishReport(report);
}
