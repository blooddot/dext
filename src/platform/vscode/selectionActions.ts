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
