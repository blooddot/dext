import "../platform/browser/webviewValidation.js";
import { renderMarkdownDiagrams, rerenderMarkdownDiagrams } from "../platform/browser/markdownDiagrams.js";
import { registerMarkdownImages } from "../platform/browser/markdownImages.js";
import { writeOutputClipboard } from "../features/conversations/browser/outputClipboard.js";

// History invokes these hooks after hydrating Markdown and when the theme changes.
(globalThis as typeof globalThis & { dextRenderDiagrams?: typeof renderMarkdownDiagrams }).dextRenderDiagrams = renderMarkdownDiagrams;
(globalThis as typeof globalThis & { dextRerenderDiagrams?: typeof rerenderMarkdownDiagrams }).dextRerenderDiagrams = rerenderMarkdownDiagrams;
(globalThis as typeof globalThis & { dextRegisterMarkdownImages?: typeof registerMarkdownImages }).dextRegisterMarkdownImages = registerMarkdownImages;
(globalThis as typeof globalThis & { dextWriteOutputClipboard?: typeof writeOutputClipboard }).dextWriteOutputClipboard = writeOutputClipboard;
