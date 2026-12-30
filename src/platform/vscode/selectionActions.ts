import { relative, sep } from "node:path";
import { insideRoot, insideRealRoot } from "../node/localPath.js";
import { contentHash } from "../node/hash.js";
import type { OperationItem } from "../../shared/contracts/operationResults.js";
import * as vscode from "vscode";
import { activeSelection, fileAttachment, hoverDocument, rememberSelection, type SelectionTarget } from "./attachments.js";
import { activeDiff } from "./diffComments.js";

export interface ProblemTarget {
  uri: string;
  version: number;
  line: number;
  character: number;
}

function problemsAt(document: vscode.TextDocument, position: vscode.Position): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(document.uri).filter(problem =>
    problem.severity <= vscode.DiagnosticSeverity.Warning && problem.range.contains(position));
}

type Problem = OperationItem<"ProblemItem">;

export function diagnosticItem(path: string, diagnostic: vscode.Diagnostic, version: number): Problem {
  const { range: { start, end }, message, source, code } = diagnostic;
  const item = { path, line: start.line + 1, column: start.character + 1, endLine: end.line + 1, endColumn: end.character + 1,
    message, source: source ?? "", code: String(typeof code === "object" ? code.value : code ?? ""),
    severity: diagnostic.severity === vscode.DiagnosticSeverity.Error ? "error" as const : "warning" as const };
  return { ...item, id: contentHash(JSON.stringify([item, version])) };
}

export function problemIds(target: ProblemTarget) {
  const document = hoverDocument(target.uri);
  if (!document || document.version !== target.version || document.uri.scheme !== "file") throw new Error("Select a saved, current diagnostic.");
  const root = diagnosticRoot();
  const path = relative(root, document.uri.fsPath).split(sep).join("/");
  const problems = problemsAt(document, new vscode.Position(target.line, target.character));
  if (!insideRoot(root, document.uri.fsPath) || !problems.length) throw new Error("This problem has changed. Hover over it again.");
  return problems.map(item => diagnosticItem(path, item, document.version).id);
}

function diagnosticRoot() {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!vscode.workspace.isTrusted || root?.scheme !== "file") throw new Error("Diagnostics require a trusted local workspace.");
  return root.fsPath;
}

export async function workspaceDiagnostics(): Promise<Problem[]> {
  const root = diagnosticRoot();
  const output = new Map<string, Problem>();
  const versions = new Map(vscode.workspace.textDocuments.map(doc => [doc.uri.toString(), doc.version]));
  for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
    if (uri.scheme !== "file" || !insideRoot(root, uri.fsPath) || !await insideRealRoot(root, uri.fsPath)) continue;
    const path = relative(root, uri.fsPath).split(sep).join("/");
    for (const diagnostic of diagnostics) {
      if (diagnostic.severity > vscode.DiagnosticSeverity.Warning) continue;
      const item = diagnosticItem(path, diagnostic, versions.get(uri.toString()) ?? 0);
      output.set(item.id, item);
    }
  }
  return [...output.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column);
}

/** Observe changes from before apply until all affected paths report or the deadline expires. */
export function watchDiagnostics(paths: string[], signal?: AbortSignal) {
  const root = diagnosticRoot();
  const pending = new Set(paths);
  let finish: () => void;
  const ready = new Promise<void>(resolve => { finish = resolve; });
  const listener = vscode.languages.onDidChangeDiagnostics(event => {
    for (const uri of event.uris) if (uri.scheme === "file") pending.delete(relative(root, uri.fsPath).split(sep).join("/"));
    if (!pending.size) finish();
  });
  const abort = () => finish();
  signal?.addEventListener("abort", abort, { once: true });
  return {
    async wait() {
      const timer = setTimeout(abort, 5000);
      try {
        if (pending.size && !signal?.aborted) await ready;
        return new Set(pending);
      } finally { clearTimeout(timer); }
    },
    dispose() { listener.dispose(); signal?.removeEventListener("abort", abort); }
  };
}

/** Resolve the hovered location again so a stale link cannot add a fixed problem. */
export async function problemReferences(target: ProblemTarget): Promise<string[]> {
  const document = hoverDocument(target.uri);
  const problems = document?.version === target.version
    ? problemsAt(document, new vscode.Position(target.line, target.character)) : [];
  if (!document || !problems.length) throw new Error("This problem has changed. Hover over it again.");
  const entries = [];
  for (const problem of problems) {
    const { range, source, message } = problem;
    const code = typeof problem.code === "object" ? problem.code.value : problem.code;
    const severity = problem.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning";
    const reference = document.isUntitled ? undefined : await fileAttachment(document.uri, range);
    const location = reference?.expression ?? `${document.fileName}:${range.start.line + 1}:${range.start.character + 1}`;
    entries.push([location, severity, source, code, message].filter(value => value !== undefined).join(" "));
  }
  return entries;
}

function addHover(command: string, target: SelectionTarget | ProblemTarget, title: string, range: vscode.Range, diff = false, fix = false): vscode.Hover {
  const args = encodeURIComponent(JSON.stringify([target]));
  const add = `[Add to Dext](command:${command}?${args} "${title}")`;
  const repair = `[Fix with Dext](command:dext.fixProblem?${args} "Fix this diagnostic with Dext")`;
  const comment = `[Comment](command:dext.review.comment?${args} "Add a Dext comment on these lines")`;
  const links = [add, ...(fix ? [repair] : []), ...(diff ? [comment] : [])];
  const content = new vscode.MarkdownString(links.join("  ·  "));
  content.isTrusted = { enabledCommands: [command, ...(fix ? ["dext.fixProblem"] : []), ...(diff ? ["dext.review.comment"] : [])] };
  return new vscode.Hover(content, range);
}

/** Use the editor's overlay hover so selecting text never inserts a layout row.
 * Capture the source in the link so clicking cannot change the selected target. */
export class DextSelectionActions implements vscode.HoverProvider, vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[];
  private pending: ReturnType<typeof setTimeout> | undefined;
  private shownEditor: vscode.TextEditor | undefined;

  constructor() {
    this.subscriptions = [
      vscode.languages.registerHoverProvider({ language: "*" }, this),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor !== vscode.window.activeTextEditor) return;
        rememberSelection(event.textEditor);
        this.refresh(event.kind !== vscode.TextEditorSelectionChangeKind.Command);
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh(false)),
      vscode.window.onDidChangeWindowState(() => this.refresh(false)),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === vscode.window.activeTextEditor?.document) this.refresh(false);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("dext.selectionActions.enabled")) this.refresh(true);
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh(false))
    ];
  }

  private selectedEditor(): vscode.TextEditor | undefined {
    const editor = activeSelection();
    if (!editor
      || !vscode.workspace.getConfiguration("dext", editor.document.uri).get<boolean>("selectionActions.enabled", true)) return;
    return editor;
  }

  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const editor = this.selectedEditor();
    if (!editor || editor.document !== document || !position.isEqual(editor.selection.active)) {
      const [problem] = problemsAt(document, position);
      if (!problem) return;
      return addHover("dext.addProblemToChat", {
        uri: document.uri.toString(), version: document.version, line: position.line, character: position.character
      }, "Add the problems at this location to Dext Input", problem.range, false, true);
    }

    const { start, end } = editor.selection;
    const target: SelectionTarget = {
      uri: document.uri.toString(),
      version: document.version,
      range: {
        start: { line: start.line, character: start.character },
        end: { line: end.line, character: end.character }
      }
    };
    return addHover("dext.addSelectionToChat", target, "Add the selected text to Dext Input as a file reference",
      new vscode.Range(position, position), !!activeDiff(document.uri));
  }

  private refresh(show: boolean): void {
    this.clearPending();
    this.hide();
    const editor = this.selectedEditor();
    if (!show || !editor || !vscode.window.state.focused) return;
    const selection = editor.selection;
    const version = editor.document.version;
    // Wait for dragging / Shift+Arrow to settle. Never move the caret or take
    // keyboard focus; showHover anchors itself at the active selection end.
    this.pending = setTimeout(() => {
      this.pending = undefined;
      if (!vscode.window.state.focused || this.selectedEditor() !== editor || editor.document.version !== version
        || !editor.selection.isEqual(selection)
        || !editor.visibleRanges.some((range) => range.contains(selection.active))) return;
      this.shownEditor = editor;
      void vscode.commands.executeCommand("editor.action.showHover", { focus: "noAutoFocus" }).then(
        undefined,
        () => { if (this.shownEditor === editor) this.shownEditor = undefined; }
      );
    }, 250);
  }

  private clearPending(): void {
    if (this.pending !== undefined) clearTimeout(this.pending);
    this.pending = undefined;
  }

  private hide(): void {
    // Do not dismiss a different editor's hover after focus has moved.
    if (this.shownEditor && this.shownEditor === vscode.window.activeTextEditor) {
      void vscode.commands.executeCommand("editor.action.hideHover").then(undefined, () => undefined);
    }
    this.shownEditor = undefined;
  }

  dispose(): void {
    this.clearPending();
    this.hide();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
