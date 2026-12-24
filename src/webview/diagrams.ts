import "../platform/browser/webviewValidation.js";
import { renderMarkdownDiagrams, rerenderMarkdownDiagrams } from "../platform/browser/markdownDiagrams.js";
import { registerMarkdownImages } from "../platform/browser/markdownImages.js";
import { writeOutputClipboard } from "../features/conversations/browser/outputClipboard.js";

/**
 * Entry for host-rendered pages (History) that have no bundle of their own. Its
 * inline script calls this after inserting Markdown that may contain Mermaid
 * fences, so the shared lazy loader is used instead of a second copy. The
 * re-render entry recolours diagrams already on screen after an appearance
 * change.
 */
(globalThis as typeof globalThis & { dextRenderDiagrams?: typeof renderMarkdownDiagrams }).dextRenderDiagrams = renderMarkdownDiagrams;
(globalThis as typeof globalThis & { dextRerenderDiagrams?: typeof rerenderMarkdownDiagrams }).dextRerenderDiagrams = rerenderMarkdownDiagrams;
(globalThis as typeof globalThis & { dextRegisterMarkdownImages?: typeof registerMarkdownImages }).dextRegisterMarkdownImages = registerMarkdownImages;
(globalThis as typeof globalThis & { dextWriteOutputClipboard?: typeof writeOutputClipboard }).dextWriteOutputClipboard = writeOutputClipboard;
