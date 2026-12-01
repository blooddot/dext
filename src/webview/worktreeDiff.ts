import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/features/diffEditor/register.js";
import "monaco-editor/features/find/register.js";
import "./monacoLanguages.js";
import { applyMonacoTheme } from "./monacoTheme.js";
import { initializeMonacoWorkers } from "./monacoWorkers.js";

const DIFF_COLORS = [
  "diffEditor.insertedLineBackground", "diffEditor.removedLineBackground",
  "diffEditor.insertedTextBackground", "diffEditor.removedTextBackground",
  "diffEditor.insertedTextBorder", "diffEditor.removedTextBorder", "diffEditor.border"
];

function createWorktreeDiff(container: HTMLElement, workerUri: string) {
  const workers = initializeMonacoWorkers(workerUri);
  applyMonacoTheme(undefined, DIFF_COLORS);
  const editor = monaco.editor.createDiffEditor(container, {
    automaticLayout: true,
    readOnly: true,
    renderSideBySide: true,
    useInlineViewWhenSpaceIsLimited: false,
    diffWordWrap: "on",
    ignoreTrimWhitespace: false,
    hideUnchangedRegions: { enabled: true },
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    originalAriaLabel: "Original file",
    modifiedAriaLabel: "Modified file"
  });
  const theme = new MutationObserver(() => applyMonacoTheme(undefined, DIFF_COLORS));
  theme.observe(document.body, { attributes: true, attributeFilter: ["class", "data-dext-theme", "style"] });

  function clear() {
    const model = editor.getModel();
    editor.setModel(null);
    model?.original.dispose();
    model?.modified.dispose();
  }

  return {
    clear,
    show(path: string, before: string, after: string) {
      clear();
      const uri = monaco.Uri.from({ scheme: "dext-diff", path: "/" + path });
      editor.setModel({
        original: monaco.editor.createModel(before, undefined, uri.with({ authority: "original" })),
        modified: monaco.editor.createModel(after, undefined, uri.with({ authority: "modified" }))
      });
      editor.getOriginalEditor().setScrollTop(0);
      editor.getModifiedEditor().setScrollTop(0);
      editor.layout();
    },
    dispose() {
      theme.disconnect();
      clear();
      editor.dispose();
      workers.dispose();
    }
  };
}

Object.assign(globalThis, { dextCreateWorktreeDiff: createWorktreeDiff });
