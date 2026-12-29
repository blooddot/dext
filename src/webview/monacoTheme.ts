import * as monaco from "monaco-editor/editor/editor.api.js";
import type { EditorTokenTheme } from "../shared/contracts/theme.js";
import { MONACO_COLOR_IDS, mixDefaultForeground, monacoColor, monacoThemeRules, paletteTokenTheme } from "./monacoThemeRules.js";

/** The Monaco theme the composer and the conversation both paint code with. */
export const DEXT_MONACO_THEME = "dext";

/** The Monaco token rules of the last call: a surface that only wants the colors
 * refreshed (a form field) must not drop them for every other surface. */
let appliedTheme: EditorTokenTheme | undefined;
let themeKey: string | undefined;

/** Host updates also arrive before the first input editor mounts. */
export function setEditorTokenTheme(theme: EditorTokenTheme | undefined): void {
  appliedTheme = theme;
  applyMonacoTheme();
}

function applyEditorFont(editor: monaco.editor.ICodeEditor, css: CSSStyleDeclaration): void {
  const field = editor.getContainerDomNode().classList.contains("interaction-reference-field");
  editor.updateOptions({
    fontFamily: field ? css.getPropertyValue("--vscode-font-family").trim() || "sans-serif"
      : css.getPropertyValue("--vscode-editor-font-family").trim() || "Consolas, monospace",
    fontSize: parseFloat(css.getPropertyValue(field ? "--dext-font-control" : "--vscode-editor-font-size")) || 13
  });
}

export function applyMonacoTheme(editor?: monaco.editor.IStandaloneCodeEditor, theme: EditorTokenTheme | undefined = appliedTheme): void {
  appliedTheme = theme;
  const css = getComputedStyle(document.body);
  if (editor) applyEditorFont(editor, css);
  const appearance = document.body.dataset.dextTheme;
  const contrast = document.body.className.includes("high-contrast");
  const workbenchLight = document.body.classList.contains("vscode-light") || document.body.classList.contains("vscode-high-contrast-light");
  // Light and Dark are self-contained palettes, so Monaco cannot infer its base
  // from the workbench classes alone. High contrast still wins over both.
  const light = appearance === "light" ? true : appearance === "dark" ? false : workbenchLight;
  // Light and Dark paint their own syntax palette; Auto keeps the workbench theme.
  const palette = appearance === "light" || appearance === "dark";
  const colors: Record<string, string> = {};
  for (const name of MONACO_COLOR_IDS) {
    const value = css.getPropertyValue(`--vscode-${name.replaceAll(".", "-")}`).trim();
    const color = monacoColor(value);
    if (color) colors[name] = `#${color}`;
  }
  // Plain composer text follows the conversation's softened foreground; high
  // contrast keeps the theme's own full-strength text.
  const defaultText = contrast ? undefined : mixDefaultForeground(
    css.getPropertyValue("--vscode-foreground"), css.getPropertyValue("--vscode-editor-background"), 0.92);
  const definition: monaco.editor.IStandaloneThemeData = {
    base: contrast ? light ? "hc-light" : "hc-black" : light ? "vs" : "vs-dark",
    inherit: true,
    rules: [...(defaultText ? [{ token: "", foreground: defaultText }] : []), ...monacoThemeRules(palette ? paletteTokenTheme(css, theme) : theme)],
    colors
  };
  const key = JSON.stringify(definition);
  if (key === themeKey) return;
  if (themeKey === undefined) {
    new MutationObserver(() => {
      applyMonacoTheme();
      const style = getComputedStyle(document.body);
      for (const view of monaco.editor.getEditors()) applyEditorFont(view, style);
    }).observe(document.body, { attributes: true, attributeFilter: ["class", "style", "data-dext-theme"] });
  }
  themeKey = key;
  monaco.editor.defineTheme(DEXT_MONACO_THEME, definition);
  monaco.editor.setTheme(DEXT_MONACO_THEME);
  document.dispatchEvent(new Event("dext-code-theme-change"));
}

export function ensureMonacoTheme(): void {
  if (themeKey === undefined) applyMonacoTheme();
}
