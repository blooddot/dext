import { describeApiFlowIssue, type ApiFlow, type ApiFlowIssue } from "../../dextApi/contracts/apiFlow.js";
import type { ApiSelection, ResourceDocument } from "../contracts/resourceSession.js";

interface Finding {
  path: string;
  issue: ApiFlowIssue;
}

export interface RefactorStructure {
  main: ApiFlow | undefined;
  findings: Finding[];
  missingEntries: string[];
  module: boolean;
  crossFileDuplicates?: number | undefined;
}

/** Compare the entry and its private modules on both sides of the preview. */
export async function inspectRefactorStructure(document: ResourceDocument, path: string,
  analyze: (content: string, name: string) => Promise<ApiFlow | undefined>, selection?: ApiSelection): Promise<RefactorStructure> {
  const module = !!selection && !selection.entries.includes(path);
  const main = await analyze(document.content, module ? "<module>" : path.split("/").at(-1)!.slice(0, -3));
  const findings = (main?.issues ?? []).filter(issue => !module || issue.rule !== "review-export").map(issue => ({ path: "api/" + path, issue }));
  const missingEntries: string[] = [];
  for (const file of document.files ?? []) {
    const entry = selection?.entries.includes(file.path.slice(4));
    const helper = await analyze(file.content, entry ? file.path.split("/").at(-1)!.slice(0, -3) : "<module>");
    if (entry && !helper?.entry) missingEntries.push(file.path);
    for (const issue of helper?.issues ?? []) {
      // A private module exports functions to its caller. They are not public API entries.
      if (entry || issue.rule !== "review-export") findings.push({ path: file.path, issue });
    }
  }
  return { main, findings, missingEntries, module, crossFileDuplicates: selection?.modules?.duplicates.length };
}

export function describeFinding({ path, issue }: Finding): string {
  return `${path} · ${describeApiFlowIssue(issue)}`;
}

/** Stable wording lets the runtime recognize a current finding already selected in Resources. */
export function refactorFindingInstruction(finding: Finding): string {
  return `[${finding.issue.severity}/${finding.issue.rule}] ${describeFinding(finding)}`;
}

export function refactorCheckInput(input: string, structure: RefactorStructure, importsOnly: readonly string[] = []): string {
  const requested = new Set(input.split(/\r?\n/));
  const imports = new Set(importsOnly.map(path => "api/" + path));
  const current = structure.findings.filter(({ path }) => !imports.has(path));
  if (!current.length) return input;
  const context = current.map(finding => "- " + refactorFindingInstruction(finding)).filter(line => !requested.has(line));
  return [input,
    "Use the current Structure check to guide the requested refactor. Prioritize the selected findings that still apply to the source. Preserve public signatures and behavior when addressing warnings.",
    ...(context.length ? ["Current Structure findings:\n" + context.join("\n")] : [])
  ].join("\n\n");
}

function key({ path, issue }: Finding): string {
  return `${path} · ${issue.function} (${issue.rule})`;
}

/** A single-file request cannot require splitting an already oversized module. */
export function reviewRefactor(before: RefactorStructure, after: RefactorStructure, split: boolean, resolved?: ReadonlySet<string>, reorganize = false) {
  const errors: string[] = [];
  const advisory: string[] = [];
  if (!after.module && !after.main?.entry) errors.push("The refactor must keep a single named API entry.");
  const previousExports = new Set(before.main?.functions.filter(fn => fn.exported).map(fn => fn.name));
  if (!before.module && !after.module && after.main?.functions.some(fn => fn.exported && fn.name !== after.main?.entry?.name && !previousExports.has(fn.name))) {
    errors.push("Do not add another API export. Keep extracted functions private.");
  }
  for (const path of after.missingEntries) errors.push(`${path} must keep its named API entry.`);
  const previous = new Set(before.findings.map(key));
  for (const finding of after.findings) {
    const { severity, rule } = finding.issue;
    if (severity === "error" || (!reorganize && (rule === "duplicate-body" || rule === "long-function"))
      || (rule === "long-file" && split) || !previous.has(key(finding)) || resolved?.has(key(finding))) {
      errors.push(describeFinding(finding));
    } else {
      advisory.push(describeFinding(finding));
    }
  }
  const remaining = new Set(after.findings.map(key));
  const improvements = [...previous].filter(id => !remaining.has(id));
  return { errors, advisory, improvements };
}

export function refactorSummary(before: RefactorStructure, after: RefactorStructure, repairs: number): string {
  const duplicates = (s: RefactorStructure) => s.findings.filter(f => f.issue.rule === "duplicate-body").length;
  const warnings = (s: RefactorStructure) => s.findings.filter(f => f.issue.severity === "warning").length;
  return [
    "| Refactor | Before | After |",
    "| --- | ---: | ---: |",
    `| Main file lines | ${before.main?.structure?.lines ?? "—"} | ${after.main?.structure?.lines ?? "—"} |`,
    `| Entry lines | ${before.main?.structure?.entryLines ?? "—"} | ${after.main?.structure?.entryLines ?? "—"} |`,
    `| Duplicate bodies | ${duplicates(before)} | ${duplicates(after)} |`,
    ...(before.crossFileDuplicates === undefined ? [] : [`| Cross-file matches | ${before.crossFileDuplicates} | ${after.crossFileDuplicates} |`]),
    `| Structure warnings | ${warnings(before)} | ${warnings(after)} |`,
    "| Static behavior check | — | Passed |",
    "", `TypeScript checks passed. Automatic repairs: ${repairs}.`
  ].join("\n");
}
