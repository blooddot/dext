import { domUiAdapter } from "../platform/browser/ui/domUiAdapter.js";
import type { EditorFactory } from "../platform/browser/ui/interactionControls.js";
import { createTokenizationSupport } from "monaco-editor/languages/features/json/tokenization.js";
import { Editor, monaco } from "./monacoEnvironment.js";

/** Literal source, without composer reference projection or execution commands. */
export const createMonacoField: EditorFactory = (node, initial, change) => {
  // Register after the editor contributions have loaded. Calling setTokensProvider
  // during language imports initializes services before Suggest is registered.
  if (node.mode === "code" && node.language === "json" && !monaco.languages.getLanguages().some(language => language.id === "json")) {
    monaco.languages.register({ id: "json" });
    monaco.languages.setTokensProvider("json", createTokenizationSupport(false));
  }
  const element = domUiAdapter(document).element("div", {
    class: "interaction-code-editor", "data-readonly": node.readOnly ?? false
  }, []);
  const editor = Editor(element, node, { value: initial, tabFocusMode: true, links: false });
  let writing = false;
  const edits = editor.onDidChangeModelContent(() => { if (!writing) change(); });
  return {
    element, focus: () => editor.focus(),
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
