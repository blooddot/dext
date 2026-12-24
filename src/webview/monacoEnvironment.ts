import type { UiEditor } from "../shared/ui/contracts/uiComposition.js";
import type { DiffBlock } from "../shared/lib/unifiedDiff.js";
import { codeLanguageId } from "../shared/lib/codeLanguage.js";
import { language as typescript } from "monaco-editor/languages/definitions/typescript/typescript.js";
import { language as javascript } from "monaco-editor/languages/definitions/javascript/javascript.js";
import { applyMonacoTheme } from "./monacoTheme.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import "./monacoLanguages.js";
// The composer is a TypeScript editor. Monaco fires `requestRichLanguageFeatures`
// synchronously from `createModel`, so the TypeScript contribution's
// `onLanguage("typescript", ...)` listener must already exist when the first
// composer model is created: importing it here, before any editor is built,
// guarantees that. The values are read lazily by `./monacoTypescript.js`.
import "monaco-editor/languages/features/typescript/register.js";
import "monaco-editor/editor/browser/coreCommands.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/snippet/browser/snippetController2.js";
import "monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands.js";
import "monaco-editor/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js";
import "monaco-editor/editor/contrib/gotoError/browser/gotoError.js";
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/indentation/browser/indentation.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import "monaco-editor/editor/contrib/placeholderText/browser/placeholderText.contribution.js";
import "monaco-editor/editor/contrib/tokenization/browser/tokenization.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
// A form can create a second standalone editor after the composer has already
// initialized services. Register these dependencies before the first editor.
import "monaco-editor/editor/contrib/codelens/browser/codeLensCache.js";
import "monaco-editor/editor/common/services/treeViewsDndService.js";
// Diff breadcrumbs need the outline service before the first standalone editor starts.
import "monaco-editor/editor/contrib/documentSymbols/browser/outlineModel.js";

export { monaco };
export { initializeMonacoWorkers } from "./monacoWorkers.js";

// The composer's TS worker eagerly syncs all TypeScript models. Hunk fragments
// need only the tokenizer, and must not introduce globals into its workspace.
function diffLanguage(path: string): string {
  const language = codeLanguageId(path.split(".").at(-1)!) ?? "plaintext";
  if (language !== "javascript" && language !== "typescript") return language;
  const id = "diff-" + language;
  if (!monaco.languages.getLanguages().some(item => item.id === id)) {
    monaco.languages.register({ id });
    monaco.languages.setMonarchTokensProvider(id, language === "typescript" ? typescript : javascript);
  }
  return id;
}

/** A hunk has its own coordinate system on each side of the comparison. */
export function DiffEditor(parent: HTMLElement, path: string, block: DiffBlock, split: boolean) {
  const editor = monaco.editor.createDiffEditor(parent, {
    originalAriaLabel: path + " before", modifiedAriaLabel: path + " after",
    readOnly: true, originalEditable: false, renderMarginRevertIcon: false,
    automaticLayout: true, editContext: false, tabFocusMode: true, links: false,
    renderSideBySide: split, useInlineViewWhenSpaceIsLimited: false, diffAlgorithm: "advanced",
    ignoreTrimWhitespace: false, hideUnchangedRegions: { enabled: true, contextLineCount: 3 },
    renderOverviewRuler: false, renderValidationDecorations: "off", renderLineHighlight: "none",
    scrollBeyondLastLine: false, scrollbar: { alwaysConsumeMouseWheel: false },
    padding: { top: 6, bottom: 6 }
  });
  const before = editor.getOriginalEditor(), after = editor.getModifiedEditor();
  const language = diffLanguage(path);
  function model(view: monaco.editor.IStandaloneCodeEditor, lines: string[], start: number, side: "original" | "modified") {
    applyMonacoTheme(view);
    view.updateOptions({
      lineNumbersMinChars: Math.max(2, String(start + lines.length - 1).length),
      lineNumbers: n => n <= lines.length ? String(start + n - 1) : ""
    });
    // Preserve a changed final newline and distinguish a single blank line from an empty side.
    const newline = block.noNewline ? block.noNewline !== side && block.noNewline !== "both" : lines.length === 1 && !lines[0];
    return monaco.editor.createModel(lines.join("\n") + (lines.length && newline ? "\n" : ""), language);
  }
  const original = model(before, block.original, block.originalStart, "original");
  const modified = model(after, block.modified, block.modifiedStart, "modified");
  editor.setModel({ original, modified });
  const resize = () => {
    const height = Math.max(before.getContentHeight(), after.getContentHeight());
    if (height) parent.style.height = Math.min(420, height) + "px";
  };
  before.onDidContentSizeChange(resize);
  after.onDidContentSizeChange(resize);
  resize();
  const leftHighlight = before.createDecorationsCollection(), rightHighlight = after.createDecorationsCollection();
  return {
    setSplit(value: boolean) { editor.updateOptions({ renderSideBySide: value }); },
    clearHighlight() { leftHighlight.clear(); rightHighlight.clear(); },
    reveal(change: DiffBlock["changes"][number]) {
      const mark = (line: number) => ({
        range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: "diff-current" }
      });
      if (change.removed) leftHighlight.set([mark(change.original)]);
      if (change.added) rightHighlight.set([mark(change.modified)]);
      const line = Math.min(change.modified, modified.getLineCount());
      after.setPosition({ lineNumber: line, column: 1 });
      after.revealLineInCenter(line);
    },
    dispose() {
      editor.setModel(null);
      editor.dispose();
      original.dispose();
      modified.dispose();
    }
  };
}

/** Use the same settings on creation and in-place text/code switches. */
export function editorOptions(node: UiEditor): monaco.editor.IStandaloneEditorConstructionOptions & { language: string } {
  const code = node.mode === "code";
  return {
    language: code ? node.language ?? "plaintext" : "plaintext", ariaLabel: node.label, readOnly: !!node.readOnly,
    wordWrap: (node.wordWrap ?? !code) ? "on" : "off",
    lineNumbers: (node.lineNumbers ?? code) ? "on" : "off",
    ...(node.placeholder && { placeholder: node.placeholder }),
    ...(node.tabSize && { tabSize: node.tabSize, detectIndentation: false })
  };
}

/** Shared editable surface. Callers own commands, references and the model's lifetime. */
export function Editor(parent: HTMLElement, node: UiEditor, options: monaco.editor.IStandaloneEditorConstructionOptions & {
  autoHeight?: boolean;
} = {}): monaco.editor.IStandaloneCodeEditor {
  const { autoHeight, ...settings } = options;
  const editor = monaco.editor.create(parent, {
    // Keep the textarea input path for Webview clipboard and IME events.
    automaticLayout: true, editContext: false, minimap: { enabled: false },
    scrollBeyondLastLine: false, folding: false, stickyScroll: { enabled: false },
    glyphMargin: false, renderLineHighlight: "none", hideCursorInOverviewRuler: true,
    wordBasedSuggestions: "off", lineNumbersMinChars: 3,
    ...(autoHeight && { lineHeight: 24, padding: { top: 8, bottom: 8 } }),
    ...settings, ...editorOptions(node)
  });
  if (autoHeight) {
    // Monaco reports content without the border. The surface CSS sets the floor and cap.
    const resize = (height: number) => {
      const next = (height + 2) + "px";
      if (height > 0 && parent.style.height !== next) parent.style.height = next;
    };
    editor.onDidContentSizeChange(event => resize(event.contentHeight));
    resize(editor.getContentHeight());
  } else if (node.height) parent.style.height = node.height + "px";
  applyMonacoTheme(editor);
  return editor;
}
