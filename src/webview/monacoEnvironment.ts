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

export { monaco };
export { initializeMonacoWorkers } from "./monacoWorkers.js";

export function createMonacoEditor(parent: HTMLElement, options: monaco.editor.IStandaloneEditorConstructionOptions): monaco.editor.IStandaloneCodeEditor {
  return monaco.editor.create(parent, {
    // Keep the textarea input path for Webview clipboard and IME events.
    automaticLayout: true, editContext: false, minimap: { enabled: false },
    scrollBeyondLastLine: false, folding: false, ...options
  });
}
