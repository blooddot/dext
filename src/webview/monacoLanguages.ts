import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";
import "monaco-editor/languages/definitions/python/register.js";
// The composer's language id has to exist before a model can use it: an unregistered id
// is silently replaced with `plaintext` (`LanguageService._createAndGetLanguageIdentifier`),
// and then rich language features are requested for `plaintext` instead — no tokenizer, no
// TypeScript, and the TypeScript contribution's `onLanguage("typescript", …)` never fires,
// so `getTypeScriptWorker()` rejects with "TypeScript not registered!". This is the
// monarch grammar and the language registration; `languages/features/typescript` below is
// the language service that runs on top of it.
import "monaco-editor/languages/definitions/typescript/register.js";
