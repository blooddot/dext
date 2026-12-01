const DEXT_RANGE_FRAGMENT = /#L\d+,\d+-L\d+,\d+$/;
const ABSOLUTE_PATH = /^[A-Za-z]:[\\/]|^\/(?![\\/])/;

/**
 * Links in a VS Code Webview cannot navigate themselves: the Webview CSP
 * deliberately disallows it. Only let the extension host hand off schemes
 * which VS Code can safely open outside the Webview.
 */
export function outputExternalLink(href: string): string | undefined {
  const value = href.trim();
  try {
    const url = new URL(value);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Converts a Markdown link destination into a file reference understood by the host.
 */
export function outputLinkReference(href: string): string | undefined {
  // Dext renders attachment tokens as `@.dext-global/...`; Markdown treats
  // the leading @ as part of the destination, but the host resolver expects
  // the storage reference without it.
  const value = href.trim().replace(/^@(?=\.dext(?:-global)?\/)/i, "");
  if (!value || value.startsWith("#")) return undefined;
  if (value.toLowerCase().startsWith("file:")) return value;
  // Codex links source files as `C:/workspace/file.ts:42` on Windows or
  // `/Users/name/workspace/file.ts:42` on macOS/Linux. Treat these as local
  // file paths, not as URI schemes or unsafe relative references.
  // Markdown encodes Windows path separators as %5C in the rendered href.
  if (ABSOLUTE_PATH.test(value) || /^[A-Za-z]:%(?:5c|2f)/i.test(value)) {
    try {
      const decoded = decodeURIComponent(value);
      return ABSOLUTE_PATH.test(decoded) ? decoded : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || value.startsWith("//")) return undefined;

  const hash = value.indexOf("#");
  const path = value.slice(0, hash < 0 ? value.length : hash).split("?", 1)[0] ?? "";
  const fragment = hash < 0 ? "" : value.slice(hash);
  let decoded: string;
  try {
    decoded = decodeURIComponent(path).replaceAll("\\", "/");
  } catch {
    return undefined;
  }
  const normalized = decoded.replace(/^\.\/+/, "");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return undefined;
  if (normalized.split("/").some((segment) => !segment || segment === "." || segment === "..")) return undefined;
  // A normal Markdown heading is not a text range. It should still open the
  // linked file, while Dext's explicit source range remains intact.
  return `${normalized}${DEXT_RANGE_FRAGMENT.test(fragment) ? fragment : ""}`;
}
