import { javascriptDefaults, typescriptDefaults } from "monaco-editor/languages/features/typescript/register.js";
import { mountUiGallery } from "../features/resources/browser/uiGallery.js";
import { registerEditor } from "../platform/browser/ui/interactionControls.js";
import { ui } from "../shared/ui/api/uiComponents.js";
import { createMonacoField } from "./codeEditorField.js";
import "./monacoDiff.js";
import { Editor, initializeMonacoWorkers } from "./monacoEnvironment.js";
import { setEditorTokenTheme } from "./monacoTheme.js";
import type { EditorTokenTheme } from "../shared/contracts/theme.js";

// This Webview only needs syntax highlighting. The gallery validates component
// calls itself and has no access to the composer's workspace types or commands.
typescriptDefaults.setModeConfiguration({});
javascriptDefaults.setModeConfiguration({});
const workers = initializeMonacoWorkers(new URL("editor.worker.js", (document.currentScript as HTMLScriptElement).src).href);
window.addEventListener("pagehide", () => workers.dispose(), { once: true });
registerEditor(createMonacoField);
const gallery = document.querySelector<HTMLMetaElement>('meta[name="dext-ui-gallery"]')!;
const updateTheme = () => setEditorTokenTheme(JSON.parse(gallery.dataset.tokenTheme ?? "{}") as EditorTokenTheme);
updateTheme();
new MutationObserver(updateTheme).observe(gallery, { attributes: true, attributeFilter: ["data-token-theme"] });

window.dextMountUiGallery = (root, post) => mountUiGallery(root, post, parent =>
  Editor(parent, ui.Editor({
    mode: "code", name: "example", label: "TypeScript example", language: "typescript", tabSize: 2
  }), { autoHeight: true, links: false, fixedOverflowWidgets: true }));
