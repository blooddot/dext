import type { Range, DirectoryReference } from "../contracts/types.js";
import type {
  Ref, RefOccurrence, FileRef, AttachmentRef, ReviewRef, OutputRef,
  ContextReferenceOccurrence,
  DextFileReference,
  InputReferenceProjection,
  ParsedFileReference
} from "../contracts/fileReference.js";

export type {
  ContextReferenceOccurrence,
  DextFileReference,
  FileReferenceOccurrence,
  InputReferenceDisplayPart,
  InputReferenceProjection,
  ParsedFileReference
} from "../contracts/fileReference.js";

const RANGE_FRAGMENT = /#L(\d+),(\d+)-L(\d+),(\d+)$/;
const AT_TOKEN_CANDIDATE = /@[^\s@#"'`(){}[\],]+(?:#L\d+,\d+-L\d+,\d+)?/g;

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

/** Preserve UTF-16 offsets while excluding URL paths and query strings from chip discovery. */
export function maskReferenceUrls(source: string): string {
  return source.replace(/https?:\/\/[^\s"'<>]+/gi, url => " ".repeat(url.length));
}

/** Finds legal readable @path#range references. A trailing slash identifies a
 * directory; it stays in the source expression but not in the reference
 * payload passed to the chip. Explicit local external files use @file:///...
 * URIs. The boundary check intentionally rejects emails and ordinary mentions. */
export function atReferenceOccurrences(source: string): ContextReferenceOccurrence[] {
  const values: ContextReferenceOccurrence[] = [];
  for (const match of maskReferenceUrls(source).matchAll(AT_TOKEN_CANDIDATE)) {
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
    if (!validFileReferencePath(parsed.path, directory) || (directory && parsed.range) || (!parsed.range && payload.includes("#"))) continue;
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

function fencedSnapshot(header: string, code: string): string {
  let fence = "```";
  for (const match of code.matchAll(/`{3,}/g)) {
    if (match[0].length >= fence.length) fence = match[0] + "`";
  }
  return [fence + header, code.replace(/\r\n?/g, "\n"), fence, ""].join("\n");
}

/** A review chip carries the exact selected lines in readable Markdown. Its
 * comment follows the closing fence and stays editable as ordinary text. */
export function formatReviewSnapshot(path: string, range: Range, side: "before" | "after", code: string, turn?: string): string {
  const { payload } = formatDextFileReference(path, range);
  return fencedSnapshot("dext-review " + side + " " + payload + (turn ? " (turn " + turn + ")" : ""), code);
}

/** Keep the selected answer available even after the original turn is gone. */
export function formatOutputSnapshot(text: string): string {
  return fencedSnapshot("dext-output", text);
}

export function referenceSnapshots(source: string): ContextReferenceOccurrence[] {
  const snapshots: ContextReferenceOccurrence[] = [];
  if (!source.includes("```dext-")) return snapshots;
  // Sending a draft trims the final newline after the last chip.
  const terminated = source.endsWith("\n") ? source : source + "\n";
  const header = /^(`{3,})dext-(?:output|review (before|after) ([^\r\n]+#L\d+,\d+-L\d+,\d+)(?: \(turn ([^\r\n]+)\))?)\n/gm;
  let match;
  while ((match = header.exec(source))) {
    const [, fence, side, payload, turn] = match;
    const close = "\n" + fence + "\n";
    const body = header.lastIndex;
    const end = terminated.indexOf(close, body);
    if (end < 0) continue;
    const next = Math.min(source.length, end + close.length);
    if (!side) {
      const text = source.slice(body, end);
      const line = text.trim().replace(/\s+/g, " ");
      if (!line) continue;
      const preview = line.replace(/^(.{32}).+$/u, "$1…");
      snapshots.push({
        kind: "output", snapshot: { kind: "output", content: text }, start: match.index, end: next, payload: text,
        expression: source.slice(match.index, next), label: "Output · " + preview
      });
      header.lastIndex = next;
      continue;
    }
    if (!payload) continue;
    // Malformed pasted ranges stay visible as plain text.
    let label: string;
    try { label = compactFileReferenceLabel(payload); } catch { continue; }
    const { path, range } = parseFileReference(payload);
    if (!range || (side !== "before" && side !== "after")) continue;
    header.lastIndex = next;
    snapshots.push({
      snapshot: { kind: "review", path, range, side, content: source.slice(body, end), ...(turn ? { turn } : {}) },
      kind: "file", start: match.index, end: header.lastIndex, payload,
      expression: source.slice(match.index, header.lastIndex),
      label: label + " (" + side + ")"
    });
  }
  return snapshots;
}

/** Preserve offsets while excluding quoted content from file and attachment discovery. */
export function maskReferenceSnapshots(source: string, snapshots = referenceSnapshots(source)): string {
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
  const snapshots = referenceSnapshots(source);
  const references = atReferenceOccurrences(maskReferenceSnapshots(source, snapshots));
  return snapshots.length ? references.concat(snapshots).sort((a, b) => a.start - b.start) : references;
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
  // Structured Code calls contain a quoted path without an @ prefix.
  const source = maskReferenceUrls(maskReferenceSnapshots(text));
  const names = [...source.matchAll(ATTACHMENT_REFERENCE),
    ...source.matchAll(/["']((?:\.dext-global|\.dext)\/attachments\/[^"'#\s\\]+)/gi)]
    .map((match) => (match[1] ?? "").split("/").at(-1) ?? "")
    .filter((name) => ATTACHMENT_FILE.test(name));
  return new Set(names);
}

export function attachmentPath(path: string): boolean {
  const match = /^\.dext(?:-global)?\/attachments\/([^/]+)$/.exec(path);
  return !!match && ATTACHMENT_FILE.test(match[1]!);
}

function position(value: unknown): value is Range["start"] {
  return typeof value === "object" && value !== null && "line" in value && "character" in value
    && typeof value.line === "number" && Number.isSafeInteger(value.line) && value.line >= 0
    && typeof value.character === "number" && Number.isSafeInteger(value.character) && value.character >= 0;
}

function validRange(value: unknown): value is Range {
  return typeof value === "object" && value !== null && "start" in value && "end" in value
    && position(value.start) && position(value.end) && comparePositions(value.start, value.end) <= 0;
}

function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\0\r\n]/.test(value);
}

export function isRef(value: unknown): value is Ref {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("kind" in value)) return false;
  switch (value.kind) {
    case "selection": case "activeFile": return true;
    case "symbol": return "name" in value && text(value.name);
    case "output": return "content" in value && typeof value.content === "string" && !!value.content.trim();
  }
  if (!("path" in value) || !text(value.path)) return false;
  switch (value.kind) {
    case "file": case "attachment":
      return (value.kind === "file" || attachmentPath(value.path))
        && (!("range" in value) || validRange(value.range));
    case "dir": return !("range" in value);
    case "review": return "range" in value && validRange(value.range) && "side" in value
      && (value.side === "before" || value.side === "after")
      && "content" in value && typeof value.content === "string"
      && (!("turn" in value) || text(value.turn))
      && (!("comment" in value) || typeof value.comment === "string");
    default: return false;
  }
}

function checked<T extends Ref>(value: T): T {
  if (!isRef(value)) throw new Error("Invalid reference.");
  return value;
}

function file(path: string): FileRef {
  if (!text(path)) throw new Error("ref.file requires a path.");
  const parsed = parseFileReference(path.replaceAll("\\", "/"));
  if (!parsed.range && /#L\d/.test(path)) throw new Error("Invalid ref.file range.");
  return checked({ kind: "file", ...parsed });
}

/** Object literals can carry the same range suffix as ref.file(path). */
export function normalizeFileRef(ref: FileRef): FileRef {
  const parsed = file(ref.path);
  if (!ref.range) return parsed;
  if (parsed.range && (comparePositions(parsed.range.start, ref.range.start) || comparePositions(parsed.range.end, ref.range.end))) {
    throw new Error("Conflicting ref.file ranges.");
  }
  return { ...parsed, range: ref.range };
}

function attachment(path: string): AttachmentRef {
  const parsed = file(path.replace(/^@/, ""));
  return checked({ ...parsed, kind: "attachment" });
}

function dir(path: string): DirectoryReference {
  return checked({ kind: "dir", path: path.replaceAll("\\", "/").replace(/\/$/, "") });
}

export function parseRefs(source: string): RefOccurrence[] {
  return contextReferenceOccurrences(source).map(({ expression, start, end, snapshot, kind, payload }) => {
    const ref = snapshot ?? (kind === "dir" ? dir(payload)
      : attachmentPath(parseFileReference(payload).path) ? attachment(payload) : file(payload));
    return { expression, start, end, ref };
  });
}

/** Text for model input or a saved chip. Dynamic editor references are bound by the host. */
export function refText(ref: Exclude<Ref, { kind: "symbol" | "selection" | "activeFile" }>): string {
  switch (ref.kind) {
    case "review": return formatReviewSnapshot(ref.path, ref.range, ref.side, ref.content, ref.turn) + (ref.comment ?? "");
    case "output": return formatOutputSnapshot(ref.content);
    case "dir": return formatDextDirectoryReference(ref.path).expression;
    default: return ref.range ? formatDextFileReference(ref.path, ref.range).expression
      : formatDextFilePathReference(ref.path).expression;
  }
}

export const refBuilders = {
  file, dir, attachment, isRef, parse: parseRefs,
  selection: () => ({ kind: "selection" } as const),
  activeFile: () => ({ kind: "activeFile" } as const),
  symbol: (name: string) => checked({ kind: "symbol", name } as const),
  snapshot(source: string): ReviewRef | OutputRef {
    const entries = referenceSnapshots(source);
    const entry = entries[0];
    if (!entry?.snapshot || entries.length !== 1 || entry.start !== 0) throw new Error("Expected one complete Dext snapshot.");
    if (entry.end < source.length) {
      if (entry.snapshot.kind !== "review") throw new Error("Unexpected text after output snapshot.");
      return { ...entry.snapshot, comment: source.slice(entry.end) };
    }
    return entry.snapshot;
  }
};
