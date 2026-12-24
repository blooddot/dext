import { domUiAdapter } from "../platform/browser/domUiAdapter.js";
import type { CodeEditorFactory } from "../platform/browser/ui/interactionControls.js";
import { createTokenizationSupport } from "monaco-editor/languages/features/json/tokenization.js";
import { createMonacoEditor, monaco } from "./monacoEnvironment.js";

/** Literal source, without composer reference projection or execution commands. */
export const createMonacoField: CodeEditorFactory = (field, initial, change) => {
  // Register after the editor contributions have loaded. Calling setTokensProvider
  // during language imports initializes services before Suggest is registered.
  if (field.editor?.language === "json" && !monaco.languages.getLanguages().some(language => language.id === "json")) {
    monaco.languages.register({ id: "json" });
    monaco.languages.setTokensProvider("json", createTokenizationSupport(false));
  }
  const element = domUiAdapter(document).element("div", { class: "interaction-code-editor" }, []);
  const editor = createMonacoEditor(element, {
    value: initial, language: field.editor?.language ?? "plaintext", readOnly: !!field.editor?.readOnly,
    ariaLabel: field.label, ...(field.placeholder && { placeholder: field.placeholder }),
    tabFocusMode: true, lineNumbersMinChars: 3, links: false, wordWrap: "on"
  });
  let writing = false;
  const edits = editor.onDidChangeModelContent(() => { if (!writing) change(); });
  return {
    element,
    read: () => ({ type: "input", value: editor.getValue() }),
    setText(value) {
      if (editor.getValue() === value) return;
      writing = true;
      try { editor.setValue(value); } finally { writing = false; }
    },
    clearSecret: () => {},
    disable: () => { edits.dispose(); editor.dispose(); }
  };
};
