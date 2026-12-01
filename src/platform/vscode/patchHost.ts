import * as vscode from "vscode";
import { worktreeUriAllowed } from "./contextHost.js";
import type { WorktreeExecutionScope } from "../../shared/contracts/worktree.js";
import { patchResultFrom } from "../../shared/protocol/patch.js";
import { contentHash } from "../node/hash.js";
import type { ApplyResult, CodeRef, ExecutionMetadata, PatchChange, PatchResult, Range } from "../../shared/contracts/types.js";
import type { DeterministicHandler } from "../../features/workflow/contracts/runtime.js";

function vscodeRange(range: Range): vscode.Range {
  return new vscode.Range(
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character
  );
}

function fullDocumentRange(document: vscode.TextDocument): vscode.Range {
  return new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
}

async function validatedChange(change: PatchChange, autoApply = false, worktree?: WorktreeExecutionScope): Promise<{
  document: vscode.TextDocument;
  range: vscode.Range;
  alreadyApplied: boolean;
  version: number;
}> {
  const uri = vscode.Uri.parse(change.uri, true);
  if (uri.scheme !== "file" || !(worktree ? await worktreeUriAllowed(worktree, uri) : vscode.workspace.getWorkspaceFolder(uri))) {
    throw new Error("apply only writes files inside the current workspace.");
  }
  const document = await vscode.workspace.openTextDocument(uri);
  // A writable Agent can return a record of edits it has already made. Only
  // automatic application recognizes that case; public apply keeps its contract.
  if (autoApply) {
    const afterRange = change.range
      ? new vscode.Range(vscodeRange(change.range).start, document.positionAt(document.offsetAt(vscodeRange(change.range).start) + change.after.length))
      : fullDocumentRange(document);
    if (document.validateRange(afterRange).isEqual(afterRange)
      && document.getText(afterRange) === change.after
      // An empty ranged after-image cannot prove that a deletion landed.
      // Keep the existing conflict check rather than accepting arbitrary drift.
      && (change.after !== "" || !change.range)) {
      return { document, range: afterRange, alreadyApplied: true, version: document.version };
    }
  }
  if (change.documentVersion !== undefined && change.documentVersion !== document.version) {
    throw new Error(`'${document.uri.fsPath}' changed after the edit preview was created.`);
  }
  const targetRange = change.range ? vscodeRange(change.range) : fullDocumentRange(document);
  if (!document.validateRange(targetRange).isEqual(targetRange)) {
    throw new Error(`Patch range is outside '${document.uri.fsPath}'.`);
  }
  const current = document.getText(targetRange);
  if (current !== change.before) {
    throw new Error(`'${document.uri.fsPath}' changed after the edit preview was created.`);
  }
  if (change.contentHash && contentHash(current) !== change.contentHash) {
    throw new Error(`'${document.uri.fsPath}' no longer matches the edit preview.`);
  }
  return { document, range: targetRange, alreadyApplied: false, version: document.version };
}

function startsBefore(a: vscode.Position, b: vscode.Position): boolean {
  return a.line !== b.line ? a.line < b.line : a.character < b.character;
}

function samePosition(a: vscode.Position, b: vscode.Position): boolean {
  return a.line === b.line && a.character === b.character;
}

// VS Code throws on overlapping edits instead of returning false, so the overlap
// must be caught before the edit is built. Adjacent ranges are fine.
function overlappingDocument(validated: Awaited<ReturnType<typeof validatedChange>>[]): vscode.TextDocument | undefined {
  const pending = validated.filter((change) => !change.alreadyApplied);
  for (const [index, left] of pending.entries()) {
    for (const right of pending.slice(index + 1)) {
      if (left.document.uri.toString() !== right.document.uri.toString()) continue;
      const identical = samePosition(left.range.start, right.range.start) && samePosition(left.range.end, right.range.end);
      const interleaved = startsBefore(left.range.start, right.range.end) && startsBefore(right.range.start, left.range.end);
      if (identical || interleaved) return left.document;
    }
  }
  return undefined;
}

function codeRef(document: vscode.TextDocument): CodeRef {
  const content = document.getText();
  return {
    kind: "codeRef",
    uri: document.uri.toString(),
    documentVersion: document.version,
    contentHash: contentHash(content),
    content
  };
}

export const applyPatchHandler: DeterministicHandler = async ({ arguments: args, metadata }) => {
  if (!vscode.workspace.isTrusted) {
    throw new Error("apply requires a trusted workspace.");
  }
  const patch = patchResultFrom(args.result);
  return applyWorkspacePatch(patch, metadata);
};

export async function applyWorkspacePatch(
  patch: PatchResult | undefined, metadata: Readonly<ExecutionMetadata>
): Promise<ApplyResult> {
  if (!vscode.workspace.isTrusted) throw new Error("apply requires a trusted workspace.");
  if (metadata.worktree) await metadata.validateWorktree?.();
  if (!patch) {
    return {
      kind: "apply",
      status: "unchanged",
      files: [],
      summary: "The result contains no patch; nothing to apply."
    } satisfies ApplyResult;
  }
  const changes = patch.changes.filter((change) => change.before !== change.after);
  if (!changes.length) {
    return {
      kind: "apply",
      status: "unchanged",
      files: [],
      summary: "The edit preview contains no changes."
    } satisfies ApplyResult;
  }

  let validated: Awaited<ReturnType<typeof validatedChange>>[];
  try {
    validated = await Promise.all(changes.map((change) => validatedChange(change, metadata.autoApplyPatch, metadata.worktree)));
  } catch (error) {
    return {
      kind: "apply",
      status: "conflict",
      files: [],
      summary: error instanceof Error ? error.message : String(error)
    } satisfies ApplyResult;
  }

  if (validated.every((change) => change.alreadyApplied)) {
    return {
      kind: "apply", status: "unchanged",
      files: [...new Map(validated.map(({ document }) => [document.uri.toString(), document])).values()].map(codeRef),
      summary: "The Agent changes are already present; nothing to apply."
    } satisfies ApplyResult;
  }

  const overlap = overlappingDocument(validated);
  if (overlap) {
    return {
      kind: "apply",
      status: "conflict",
      files: [],
      summary: `The edit preview changes the same range of '${overlap.uri.fsPath}' twice; apply one change at a time.`
    } satisfies ApplyResult;
  }

  if (metadata.worktree) await metadata.validateWorktree?.();
  if (!vscode.workspace.isTrusted) throw new Error("apply requires a trusted workspace.");

  const changedDocument = validated.find(({ document, version }) => document.version !== version);
  if (changedDocument) {
    return {
      kind: "apply",
      status: "conflict",
      files: [],
      summary: `'${changedDocument.document.uri.fsPath}' changed after the edit preview was created.`
    } satisfies ApplyResult;
  }

  const edit = new vscode.WorkspaceEdit();
  for (const [index, change] of changes.entries()) {
    if (validated[index]!.alreadyApplied) continue;
    edit.replace(validated[index]!.document.uri, validated[index]!.range, change.after);
  }
  if (!await vscode.workspace.applyEdit(edit)) {
    return {
      kind: "apply",
      status: "conflict",
      files: [],
      summary: "VS Code could not apply the edit preview."
    } satisfies ApplyResult;
  }

  const written = validated.filter((change) => !change.alreadyApplied);
  const documents = await Promise.all(
    [...new Map(written.map(({ document }) => [document.uri.toString(), document.uri])).values()]
      .map((uri) => vscode.workspace.openTextDocument(uri))
  );
  const saved = await Promise.allSettled(documents.map((document) => document.save()));
  if (saved.some((result) => result.status === "rejected" || !result.value)) {
    return {
      kind: "apply",
      status: "conflict",
      files: documents.map(codeRef),
      summary: "The edit was applied in VS Code, but one or more files could not be saved."
    } satisfies ApplyResult;
  }
  return {
    kind: "apply",
    status: "applied",
    files: documents.map(codeRef),
    summary: `Applied ${written.length} change${written.length === 1 ? "" : "s"} to ${documents.length} file${documents.length === 1 ? "" : "s"}.`
  } satisfies ApplyResult;
}
