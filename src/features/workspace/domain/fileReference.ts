import { historyReferenceCalls } from "./structuredReferences.js";
import {
  compactFileReferenceLabel, contextReferenceOccurrences, referenceSnapshots,
  type ContextReferenceOccurrence, type InputReferenceDisplayPart
} from "../../../shared/lib/fileReference.js";

export * from "../../../shared/lib/fileReference.js";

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

export function contextReferenceLabel(reference: ContextReferenceOccurrence): string {
  return reference.label ?? compactFileReferenceLabel(reference.payload);
}

export function contextReferenceIcon(reference: ContextReferenceOccurrence): string {
  if (reference.kind === "output") return "quote";
  if (reference.kind === "dir") return "folder";
  if (reference.kind === "symbol") return "symbol-method";
  return "file";
}

/** Presentation extracts real @tokens from readable source. Historical marker
 * data is normalized first so old entries remain viewable without generating
 * new private markers. */
export function inputReferenceDisplayParts(source: string): InputReferenceDisplayPart[] {
  const normalized = normalizeInputReferenceSource(source);
  const parts: InputReferenceDisplayPart[] = [];
  let cursor = 0;
  const calls = historyReferenceCalls(normalized);
  const occurrences = contextReferenceOccurrences(normalized).concat(calls).sort((a, b) => a.start - b.start);
  for (const occurrence of occurrences) {
    if (occurrence.start < cursor) continue;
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

/** Migrate old ask/agent syntax only outside verbatim snapshots. */
export function normalizeInputReferenceSource(source: string): string {
  const snapshots = referenceSnapshots(source);
  if (!snapshots.length) return migrateLegacyReferences(source);
  let result = "", offset = 0;
  for (const snapshot of snapshots) {
    result += migrateLegacyReferences(source.slice(offset, snapshot.start)) + snapshot.expression;
    offset = snapshot.end;
  }
  return result + migrateLegacyReferences(source.slice(offset));
}

function migrateLegacyReferences(source: string): string {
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
