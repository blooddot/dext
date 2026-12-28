import { describeApiFlowIssue, type ApiFlow, type ApiFlowIssue } from "../../dextApi/contracts/apiFlow.js";
import type { ResourceDocument } from "../contracts/resourceSession.js";

interface Finding {
  path: string;
  issue: ApiFlowIssue;
}

export interface RefactorStructure {
  main: ApiFlow | undefined;
  findings: Finding[];
  extraEntries: string[];
}

/** Compare the entry and its private modules on both sides of the preview. */
export async function inspectRefactorStructure(document: ResourceDocument, path: string,
  analyze: (content: string, name: string) => Promise<ApiFlow | undefined>): Promise<RefactorStructure> {
  const main = await analyze(document.content, document.name.split(".").at(-1)!);
  const findings = (main?.issues ?? []).map(issue => ({ path: "api/" + path, issue }));
  const extraEntries: string[] = [];
  for (const file of document.files ?? []) {
    const helper = await analyze(file.content, file.path.split("/").at(-1)!.slice(0, -3));
    if (helper?.entry) extraEntries.push(file.path);
    for (const issue of helper?.issues ?? []) {
      // A private module exports functions to its caller. They are not public API entries.
      if (issue.rule !== "review-export") findings.push({ path: file.path, issue });
    }
  }
  return { main, findings, extraEntries };
}

export function describeFinding({ path, issue }: Finding): string {
  return `${path} · ${describeApiFlowIssue(issue)}`;
}

function key({ path, issue }: Finding): string {
  return `${path} · ${issue.function} (${issue.rule})`;
}

/** A single-file request cannot require splitting an already oversized module. */
export function reviewRefactor(before: RefactorStructure, after: RefactorStructure, split: boolean, resolved?: ReadonlySet<string>) {
  const errors: string[] = [];
  const advisory: string[] = [];
  if (!after.main?.entry) errors.push("The refactor must keep a single named API entry.");
  const previousExports = new Set(before.main?.functions.filter(fn => fn.exported).map(fn => fn.name));
  if (after.main?.functions.some(fn => fn.exported && fn.name !== after.main?.entry?.name && !previousExports.has(fn.name))) {
    errors.push("Do not add another API export. Keep extracted functions private.");
  }
  for (const path of after.extraEntries) errors.push(`${path} defines another API. Extract a private helper instead.`);
  const previous = new Set(before.findings.map(key));
  for (const finding of after.findings) {
    const { severity, rule } = finding.issue;
    if (severity === "error" || rule === "duplicate-body" || rule === "long-function"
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
    `| Structure warnings | ${warnings(before)} | ${warnings(after)} |`,
    "| Static behavior check | — | Passed |",
    "", `TypeScript checks passed. Automatic repairs: ${repairs}.`
  ].join("\n");
}
