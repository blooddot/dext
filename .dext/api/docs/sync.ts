/// <reference types="node" />
import {
  agent,
  apply,
  ask,
  ui,
  type AgentResult,
  type ApplyResult,
  type AskResult,
  type UiConfirmResult,
} from "dext";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

const DOCS_DIRECTORY = "docs";
const AUDIT_RULES = ["docs/audit.md", "docs/style.md"];
const UPDATE_RULES = ["docs/update.md", "docs/style.md"];
const LINK_PATTERN = /\]\(([^)\s]+)\)/gu;
const EXTERNAL_TARGET = /^(?:[a-z][a-z0-9+.-]*:|#|\/)/iu;

/** 这些目录和文件仅在比较工作区快照时跳过。 */
const ARTIFACT_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
  "coverage",
  ".vscode-test",
  ".npm-cache",
]);
const ARTIFACT_DIRECTORY_PREFIX = ".tmp-";
const ARTIFACT_SUFFIX = ".vsix";
const ARTIFACT_FILES = new Set([".taste-skill"]);
const MAX_REPORTED_FILES = 40;

type WorkspaceSnapshot = Map<string, string>;
type PatchOutcome = Pick<ApplyResult, "status" | "summary">;

interface FileChange {
  file: string;
  marker: "+" | "~" | "-";
}

export interface SyncReport {
  directory: string;
  approved: boolean;
  unchanged: boolean;
  files: string[];
  patch: PatchOutcome | null;
  problems: string[];
}

type DraftOutcome = Pick<SyncReport, "unchanged" | "files" | "patch">;

function describeRequest(directory: string): string {
  return `用户请求：只同步与 ${directory} 相关的文档。`;
}

function composeAuditInput(directory: string): string {
  return ["审计项目代码与 docs/ 文档之间的漂移，只读，不修改任何文件。", describeRequest(directory)].join("\n\n");
}

function composeDraftInput(directory: string, audit: string): string {
  return ["根据用户请求与下列审计结论更新 docs/ 下的项目文档。", describeRequest(directory), "审计结论：", audit].join("\n\n");
}

async function auditDocs(input: string): Promise<AskResult> {
  return ask({ input, rules: AUDIT_RULES });
}

async function draftDocs(input: string): Promise<AgentResult> {
  return agent({ input, patch: true, rules: UPDATE_RULES });
}

/** 草稿可能直接写盘，必须先取得确认。 */
function confirmWrite(directory: string): Promise<UiConfirmResult> {
  return ui.confirm({
    message: [
      describeRequest(directory),
      "按上面的审计结论更新 docs/ 与 README 指南表格？草稿会直接写入工作区内的文件，可能新增、改写或删除页面。",
      "取消则不会写入任何文件。",
    ].join("\n\n"),
    confirm_label: "开始更新文档",
    cancel_label: "取消",
  });
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function requireDirectory(directory: string): Promise<void> {
  if (!(await exists(directory))) {
    throw new Error(`目录不存在：${directory}。传入要同步的目录路径，例如 "src/mcp" 或 "docs/guide"。`);
  }
}

async function* walkFiles(directory: string, include: (entry: Dirent) => boolean): AsyncGenerator<string> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!include(entry)) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(target, include);
    } else {
      yield target;
    }
  }
}

function includeInSnapshot(entry: Dirent): boolean {
  const { name } = entry;
  if (entry.isDirectory()) {
    return !ARTIFACT_DIRECTORIES.has(name) && !name.startsWith(ARTIFACT_DIRECTORY_PREFIX);
  }
  return entry.isFile() && !name.endsWith(ARTIFACT_SUFFIX) && !ARTIFACT_FILES.has(name);
}

async function snapshotWorkspace(): Promise<WorkspaceSnapshot> {
  const hashes: WorkspaceSnapshot = new Map();
  for await (const target of walkFiles(".", includeInSnapshot)) {
    const content = await readFile(target).catch(() => null);
    if (content === null) continue;
    const file = path.relative(process.cwd(), target).split(path.sep).join("/");
    hashes.set(file, createHash("sha256").update(content).digest("hex"));
  }
  return hashes;
}

function diffWorkspace(before: WorkspaceSnapshot, after: WorkspaceSnapshot): FileChange[] {
  const added: string[] = [];
  const modified: string[] = [];
  for (const [file, hash] of after) {
    const previous = before.get(file);
    if (previous === undefined) added.push(file);
    else if (previous !== hash) modified.push(file);
  }
  const removed = [...before.keys()].filter((file) => !after.has(file));
  const changes: FileChange[] = [];
  for (const file of added.sort()) changes.push({ file, marker: "+" });
  for (const file of modified.sort()) changes.push({ file, marker: "~" });
  for (const file of removed.sort()) changes.push({ file, marker: "-" });
  return changes;
}

function reportWorkspaceChanges(draft: AgentResult, changes: FileChange[]): void {
  const title = draft.patch?.title ?? draft.summary ?? "文档更新";
  const lines = changes.slice(0, MAX_REPORTED_FILES).map(({ marker, file }) => `${marker} ${file}`);
  const hidden = changes.length - lines.length;
  if (hidden > 0) lines.push(`…另有 ${hidden} 个文件未列出`);
  console.log([`${title}（${changes.length} 个文件）`, ...lines].join("\n"));
}

async function applyDraftPatch(draft: AgentResult): Promise<PatchOutcome> {
  const { status, summary } = await apply({ result: draft });
  console.log("草稿没有改盘，改动来自它返回的 patch。");
  if (status === "conflict") {
    console.error(`patch 写入冲突，未修改任何文件：${summary}`);
  } else {
    console.log(`patch 已写入（${status}）：${summary}`);
  }
  return { status, summary };
}

/** 已写盘的草稿不能重复应用补丁。文件列表始终取自应用补丁前的快照差异。 */
async function updateDocs(directory: string, audit: string): Promise<DraftOutcome> {
  const before = await snapshotWorkspace();
  const draft = await draftDocs(composeDraftInput(directory, audit));
  const after = await snapshotWorkspace();
  const changes = diffWorkspace(before, after);
  const hasPatch = (draft.patch?.changes?.length ?? 0) > 0;

  if (changes.length > 0) {
    reportWorkspaceChanges(draft, changes);
    if (hasPatch) console.log("草稿已把改动写入工作区，跳过 apply：磁盘上的改动就是结果。");
    return { unchanged: false, files: changes.map(({ file }) => file), patch: null };
  }
  if (hasPatch) {
    const patch = await applyDraftPatch(draft);
    return { unchanged: false, files: [], patch };
  }
  console.log("文档已与代码一致，本次未生成改动。");
  return { unchanged: true, files: [], patch: null };
}

async function markdownFiles(): Promise<string[]> {
  const files: string[] = [];
  const include = (entry: Dirent) => entry.isDirectory() || entry.name.endsWith(".md");
  for await (const file of walkFiles(DOCS_DIRECTORY, include)) files.push(file);
  return files;
}

function resolveDocLink(file: string, target: string): string | undefined {
  if (EXTERNAL_TARGET.test(target) || target.includes("{") || target.includes("<")) return;
  const [relative] = target.split("#", 1);
  if (relative) return path.resolve(path.dirname(file), decodeURIComponent(relative));
}

async function verifyDocLinks(): Promise<string[]> {
  const problems: string[] = [];
  for (const file of await markdownFiles()) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(LINK_PATTERN)) {
      const target = match[1];
      if (!target) continue;
      const resolved = resolveDocLink(file, target);
      if (resolved && !(await exists(resolved))) {
        problems.push(`${file}: 链接目标不存在 → ${target}`);
      }
    }
  }
  return problems;
}

function reportProblems(problems: string[]): void {
  if (problems.length === 0) {
    console.log("文档链接检查通过。");
    return;
  }
  console.error(`发现 ${problems.length} 个文档链接问题：`);
  for (const problem of problems) {
    console.error(`- ${problem}`);
  }
}

/** 审计指定范围的文档，确认后更新并检查 docs/ 下的相对链接。 */
export async function sync(directory: string): Promise<SyncReport> {
  await requireDirectory(directory);
  const audit = await auditDocs(composeAuditInput(directory));
  console.log(audit.text);
  const approval = await confirmWrite(directory);
  if (!approval.confirmed) {
    console.log("已取消，未写入任何文档改动。");
    return { directory, approved: false, unchanged: false, files: [], patch: null, problems: [] };
  }

  const outcome = await updateDocs(directory, audit.text);
  const problems = await verifyDocLinks();
  reportProblems(problems);
  return { directory, approved: true, ...outcome, problems };
}
