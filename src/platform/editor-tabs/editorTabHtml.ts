import { randomBytes } from "node:crypto";
import { escapeHtml as escapeAttribute } from "../../shared/lib/html.js";
import type { DextAppearance } from "../../shared/contracts/appearance.js";
import type { EditorTokenTheme } from "../../shared/contracts/theme.js";

export interface EditorTabHtmlOptions {
  /** Local Mermaid bundle; its SVG styles require inline styles, but no frames or network. */
  scriptUri?: string;
  galleryUri?: string;
  editorTokenTheme?: EditorTokenTheme | undefined;
  /** Shared Mermaid bundle loaded on demand by `main.js` or `apiFlow.js`. */
  mermaidUri?: string;
  /** Codicon font stylesheet, needed by pages that draw toolbar glyphs from the font. */
  codiconStylesheetUri?: string;
  /** Shared appearance stylesheet and host-theme sync bundle. The choice itself
   * is made from the sidebar's view title, so editor pages only need the shell
   * attribute (to avoid a first-paint flash) and the broadcast listener. */
  appearance?: {
    theme: DextAppearance;
    stylesheetUri: string;
    scriptUri: string;
    /** The user's own `workbench.colorCustomizations` for the two palettes. */
    colorStyle?: string;
  };
}

/** Shared document shell for new and restored resource editor pages. */
export function renderEditorTabHtml(body: string, stylesheetUri: string, cspSource: string, options: EditorTabHtmlOptions = {}): string {
  const nonce = randomBytes(16).toString("hex");
  const appearance = options.appearance;
  const colorStyle = appearance?.colorStyle ?? "";
  const galleryPolicy = options.galleryUri ? ` img-src blob:; media-src blob:; worker-src blob:; connect-src ${escapeAttribute(cspSource)};` : "";
  const policy = `default-src 'none'; style-src ${escapeAttribute(cspSource)}${options.scriptUri || colorStyle ? " 'unsafe-inline'" : ""};${options.codiconStylesheetUri ? ` font-src ${escapeAttribute(cspSource)};` : ""}${galleryPolicy} script-src 'nonce-${nonce}';`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1.0">`
    + `<meta http-equiv="Content-Security-Policy" content="${policy}">`
    + `<meta name="dext-script-nonce" content="${nonce}">`
    + (options.galleryUri ? `<meta name="dext-ui-gallery" content="${escapeAttribute(options.galleryUri)}" data-token-theme="${escapeAttribute(JSON.stringify(options.editorTokenTheme ?? {}))}">` : "")
    + (options.mermaidUri ? `<meta name="dext-mermaid" content="${escapeAttribute(options.mermaidUri)}">` : "")
    + (options.codiconStylesheetUri ? `<link rel="stylesheet" href="${escapeAttribute(options.codiconStylesheetUri)}">` : "")
    + `<link rel="stylesheet" href="${escapeAttribute(stylesheetUri)}">`
    + (appearance ? `<link rel="stylesheet" href="${escapeAttribute(appearance.stylesheetUri)}">` : "")
    + (colorStyle ? `<style>${colorStyle}</style>` : "")
    + `</head><body class="editor-tab"${appearance ? ` data-dext-theme="${appearance.theme}"` : ""}>`
    + body.replaceAll("<script>", `<script nonce="${nonce}">`)
    + (appearance ? `<script nonce="${nonce}" src="${escapeAttribute(appearance.scriptUri)}"></script>` : "")
    + (options.scriptUri ? `<script nonce="${nonce}" src="${escapeAttribute(options.scriptUri)}"></script>` : "") + `</body></html>`;
}
