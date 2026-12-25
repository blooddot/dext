import type { Range } from "../../../shared/contracts/types.js";
import type {
  ContextReferenceOccurrence,
  DextFileReference,
  InputReferenceDisplayPart,
  InputReferenceProjection,
  ParsedFileReference
} from "../../../shared/contracts/fileReference.js";

export type {
  ContextReferenceOccurrence,
  DextFileReference,
  FileReferenceOccurrence,
  InputReferenceDisplayPart,
  InputReferenceProjection,
  ParsedFileReference
} from "../../../shared/contracts/fileReference.js";

const RANGE_FRAGMENT = /#L(\d+),(\d+)-L(\d+),(\d+)$/;
const AT_TOKEN_CANDIDATE = /@[^\s@#"'`(){}[\],]+(?:#L\d+,\d+-L\d+,\d+)?/g;
const INPUT_REFERENCE_OPEN = "\uE000";
const INPUT_REFERENCE_CLOSE = "\uE001";

interface LegacyMarker {
  kind: "file" | "dir" | "symbol" | "selection" | "activeFile";
  payload: string;
}

function decodeReferenceString(value: string): string | undefined {
  let decoded = "";
  let escaped = false;
  for (const character of value) {
    if (!escaped) {
      if (character === "\\") escaped = true;
      else decoded += character;
      continue;
    }
    const replacement = ({ "\\": "\\", "'": "'", '"': '"', n: "\n", r: "\r", t: "\t" } as const)[character];
    if (replacement === undefined) return undefined;
    decoded += replacement;
    escaped = false;
  }
  return escaped ? undefined : decoded;
}

function comparePositions(left: Range["start"], right: Range["start"]): number {
  return left.line === right.line
    ? left.character - right.character
    : left.line - right.line;
}

export function parseFileReference(value: string): ParsedFileReference {
  const match = RANGE_FRAGMENT.exec(value);
  if (!match) return { path: value };
  const values = match.slice(1).map(Number);
  const [startLine, startCharacter, endLine, endCharacter] = values;
  if (
    startLine === undefined
    || startCharacter === undefined
    || endLine === undefined
    || endCharacter === undefined
    || values.some((entry) => !Number.isSafeInteger(entry) || entry < 1)
  ) {
    return { path: value };
  }
  const range: Range = {
    start: { line: startLine - 1, character: startCharacter - 1 },
    end: { line: endLine - 1, character: endCharacter - 1 }
  };
  if (comparePositions(range.start, range.end) > 0) {
    throw new Error("ref.file range start must not be after its end.");
  }
  return { path: value.slice(0, match.index), range };
}

function validFileReferencePath(path: string, directory = false): boolean {
  if (!path) return false;
  // External files are represented as encoded file URIs so spaces and other
  // path characters cannot split an inline @ token.
  if (/^file:\/\//i.test(path)) return true;
  if (path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  // Non-ASCII characters are always path text; only ASCII punctuation is
  // reserved for Dext syntax, so names like "虚天秘境（蛮荒妖域）" stay readable.
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || !/^(?:[^\p{ASCII}]|[\p{L}\p{N}_.-])+$/u.test(segment))) return false;
  const name = segments.at(-1)!;
  // A trailing slash already distinguishes a root directory from @mentions.
  // Files still require a root-level extension or a nested workspace path.
  return directory || segments.length > 1 || /\.[\p{L}\p{N}_-]+$/u.test(name);
}

/** Finds legal readable @path#range references. A trailing slash identifies a
 * directory; it stays in the source expression but not in the reference
 * payload passed to the chip. Explicit local external files use @file:///...
 * URIs. The boundary check intentionally rejects emails and ordinary mentions. */
export function atReferenceOccurrences(source: string): ContextReferenceOccurrence[] {
  const values: ContextReferenceOccurrence[] = [];
  for (const match of source.matchAll(AT_TOKEN_CANDIDATE)) {
    const start = match.index ?? 0;
    const previous = source[start - 1] ?? "";
    const expression = match[0];
    if (!expression) continue;
    const candidate = expression.slice(1);
    // Dext attachment references are unambiguous even when directly adjacent
    // to prose (for example, "错误了@.dext-global/attachments/...log").
    // Keep the boundary guard for ordinary references so email addresses and
    // @mentions are not turned into chips.
    const attachment = /^\.dext(?:-global)?\/attachments\//i.test(candidate);
    if (previous && /[\p{L}\p{N}_.+-]/u.test(previous) && !attachment) continue;
    const directory = candidate.endsWith("/");
    const payload = directory ? candidate.slice(0, -1) : candidate;
    let parsed: ParsedFileReference;
    try {
      parsed = parseFileReference(payload);
    } catch {
      continue;
    }
    if (!validFileReferencePath(parsed.path, directory)) continue;
    // Do not silently chip only the path portion of a malformed #range.
    if (source[start + expression.length] === "#") continue;
    values.push({ kind: directory ? "dir" : "file", start, end: start + expression.length, expression, payload });
  }
  return values;
}

/** @deprecated Kept as a stable editor integration name. */
export function inputReferenceProjections(source: string): InputReferenceProjection[] {
  return contextReferenceOccurrences(source).map((reference) => ({
    reference,
    interpolationStart: reference.start,
    interpolationEnd: reference.end
  }));
}

/** A review chip carries the exact selected lines in readable Markdown. Its
 * comment follows the closing fence and stays editable as ordinary text. */
export function formatReviewSnapshot(path: string, range: Range, side: "before" | "after", code: string, turn?: string): string {
  const { payload } = formatDextFileReference(path, range);
  let fence = "```";
  for (const match of code.matchAll(/`{3,}/g)) {
    if (match[0].length >= fence.length) fence = match[0] + "`";
  }
  return [fence + "dext-review " + side + " " + payload + (turn ? " (turn " + turn + ")" : ""),
    code.replace(/\r\n?/g, "\n"), fence, ""].join("\n");
}

function reviewSnapshots(source: string): ContextReferenceOccurrence[] {
  const snapshots: ContextReferenceOccurrence[] = [];
  if (!source.includes("```dext-review ")) return snapshots;
  const header = /^(`{3,})dext-review (before|after) ([^\r\n]+#L\d+,\d+-L\d+,\d+)(?: \(turn [^\r\n]+\))?\n/gm;
  let match;
  while ((match = header.exec(source))) {
    const [, fence, side, payload] = match;
    const close = "\n" + fence + "\n";
    const end = source.indexOf(close, header.lastIndex);
    if (end < 0 || !payload) continue;
    // Malformed pasted ranges stay visible as plain text.
    let label: string;
    try { label = compactFileReferenceLabel(payload); } catch { continue; }
    header.lastIndex = end + close.length;
    snapshots.push({
      kind: "file", start: match.index, end: header.lastIndex, payload,
      expression: source.slice(match.index, header.lastIndex),
      label: label + " (" + side + ")"
    });
  }
  return snapshots;
}

/** Preserve offsets while excluding quoted code from file and attachment discovery. */
export function maskReviewSnapshots(source: string, snapshots = reviewSnapshots(source)): string {
  if (!snapshots.length) return source;
  let result = "";
  let offset = 0;
  for (const snapshot of snapshots) {
    result += source.slice(offset, snapshot.start) + " ".repeat(snapshot.end - snapshot.start);
    offset = snapshot.end;
  }
  return result + source.slice(offset);
}

export function contextReferenceOccurrences(source: string): ContextReferenceOccurrence[] {
  const snapshots = reviewSnapshots(source);
  const references = atReferenceOccurrences(maskReviewSnapshots(source, snapshots));
  return snapshots.length ? references.concat(snapshots).sort((a, b) => a.start - b.start) : references;
}

export function contextReferenceLabel(reference: ContextReferenceOccurrence): string {
  return reference.label ?? compactFileReferenceLabel(reference.payload);
}

/** Presentation extracts real @tokens from readable source. Historical marker
 * data is normalized first so old entries remain viewable without generating
 * new private markers. */
export function inputReferenceDisplayParts(source: string): InputReferenceDisplayPart[] {
  const normalized = normalizeInputReferenceSource(source);
  const parts: InputReferenceDisplayPart[] = [];
  let cursor = 0;
  for (const occurrence of contextReferenceOccurrences(normalized)) {
    if (cursor < occurrence.start) parts.push({ kind: "text", value: normalized.slice(cursor, occurrence.start) });
    parts.push({ kind: "ref", reference: occurrence });
    cursor = occurrence.end;
  }
  if (cursor < normalized.length || !parts.length) parts.push({ kind: "text", value: normalized.slice(cursor) });
  return parts;
}

export function inputReferenceDisplayText(source: string): string {
  return inputReferenceDisplayParts(source)
    .map((part) => part.kind === "text" ? part.value : contextReferenceLabel(part.reference))
    .join("");
}

export function compactFileReferenceLabel(value: string): string {
  const parsed = parseFileReference(value);
  const normalized = parsed.path.replaceAll("\\", "/");
  const name = normalized.split("/").at(-1) || normalized;
  if (!parsed.range) return name;
  const start = parsed.range.start.line + 1;
  const end = parsed.range.end.line + 1;
  return `${name} ${start === end ? start : `${start}-${end}`}`;
}

function parseLegacyMarkerPayload(value: string): LegacyMarker | undefined {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<LegacyMarker>;
    return (parsed.kind === "file" || parsed.kind === "dir" || parsed.kind === "symbol" || parsed.kind === "selection" || parsed.kind === "activeFile") && typeof parsed.payload === "string"
      ? { kind: parsed.kind, payload: parsed.payload }
      : undefined;
  } catch {
    return undefined;
  }
}

function legacyMarkerTokens(value: string): string {
  let normalized = "";
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf(INPUT_REFERENCE_OPEN, cursor);
    if (start < 0) return normalized + value.slice(cursor);
    normalized += value.slice(cursor, start);
    const end = value.indexOf(INPUT_REFERENCE_CLOSE, start + INPUT_REFERENCE_OPEN.length);
    if (end < 0) return normalized + value.slice(start);
    const marker = parseLegacyMarkerPayload(value.slice(start + INPUT_REFERENCE_OPEN.length, end));
    normalized += marker ? `@${marker.payload}` : value.slice(start, end + INPUT_REFERENCE_CLOSE.length);
    cursor = end + INPUT_REFERENCE_CLOSE.length;
  }
  return normalized;
}

/** Migrates only old ask/agent inline-reference encodings. New source is always
 * a normal string containing readable @path tokens. */
export function normalizeInputReferenceSource(source: string): string {
  let normalized = legacyMarkerTokens(source);
  normalized = normalized.replace(
    /(\b(?:ask|agent)\s*\([\s\S]*?\binput\s*=\s*)[fF](["'])((?:\\.|(?!\2)[\s\S])*?)\2/g,
    (whole, prefix: string, quote: string, body: string) => {
      if (!/\{\s*ref\.(?:file|dir|symbol)\s*\(|\{\s*ref\.(?:selection|active_file)\s*\}/.test(body)) return whole;
      const migrated = body
        .replace(/\{\s*ref\.(?:file|dir|symbol)\s*\(\s*(['"])((?:\\.|(?!\1)[\s\S])*)\1\s*\)\s*\}/g,
          (_match: string, _innerQuote: string, payload: string) => `@${decodeReferenceString(payload) ?? payload}`)
        .replace(/\{\s*ref\.selection\s*\}/g, "@selection")
        .replace(/\{\s*ref\.active_file\s*\}/g, "@active_file")
        .replace(/{{/g, "{")
        .replace(/}}/g, "}");
      return `${prefix}${quote}${migrated}${quote}`;
    }
  );
  // Repair the broken `input="text ref.file("path") text"` representation
  // produced by the previous drag/drop attempt. The scope is deliberately
  // limited to ask/agent input values.
  return normalized.replace(
    /(\b(?:ask|agent)\s*\([\s\S]*?\binput\s*=\s*)"([^"\\]*)\bref\.(?:file|dir|symbol)\s*\(\s*"((?:\\.|[^"\\])*)"\s*\)([^"\\]*)"/g,
    (_whole, prefix: string, before: string, payload: string, after: string) => (
      `${prefix}"${before}@${decodeReferenceString(payload) ?? payload}${after}"`
    )
  );
}

export function formatDextFileReference(relativePath: string, range: Range): DextFileReference {
  const normalizedPath = relativePath.replaceAll("\\", "/");
  const fragment = `#L${range.start.line + 1},${range.start.character + 1}`
    + `-L${range.end.line + 1},${range.end.character + 1}`;
  const payload = `${normalizedPath}${fragment}`;
  return { payload, expression: `@${payload}` };
}

export function formatDextFilePathReference(relativePath: string): DextFileReference {
  const payload = relativePath.replaceAll("\\", "/");
  return { payload, expression: `@${payload}` };
}

export function formatDextDirectoryReference(relativePath: string): DextFileReference {
  const payload = relativePath.replaceAll("\\", "/");
  return { payload, expression: `@${payload}/` };
}

export const ATTACHMENT_FILE = /^(?:[a-f0-9]{24}\.(?:png|jpg|gif|webp|bmp|mp4|m4v|mov|webm)|terminal-[a-f0-9]{24}\.log|(?:conversation|context|review)-[a-f0-9]{24}\.md)$/i;
export const ATTACHMENT_REFERENCE = /@((?:\.dext-global|\.dext)\/attachments\/(?:[a-f0-9]{24}\.(?:png|jpg|gif|webp|bmp|mp4|m4v|mov|webm)|terminal-[a-f0-9]{24}\.log|(?:conversation|context|review)-[a-f0-9]{24}\.md))/gi;

/** Attachment file names a history text still references, so pruning keeps them. */
export function referencedAttachmentNames(text: string): ReadonlySet<string> {
  const names = [...maskReviewSnapshots(text).matchAll(ATTACHMENT_REFERENCE)]
    .map((match) => (match[1] ?? "").split("/").at(-1) ?? "")
    .filter((name) => ATTACHMENT_FILE.test(name));
  return new Set(names);
}
