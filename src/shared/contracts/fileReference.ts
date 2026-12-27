import type { Range, ContextReference, DirectoryReference, CodeRef, DirRef } from "./types.js";

export interface DextFileReference {
  expression: string;
  payload: string;
}

export interface ParsedFileReference {
  path: string;
  range?: Range;
}

export interface FileReferenceOccurrence {
  start: number;
  end: number;
  expression: string;
  payload: string;
}

export interface ContextReferenceOccurrence extends FileReferenceOccurrence {
  kind: "file" | "dir" | "symbol" | "selection" | "activeFile" | "output";
  label?: string;
  snapshot?: ReviewRef | OutputRef;
}

/** Project a readable path or a fenced snapshot as one editor token. */
export interface InputReferenceProjection {
  reference: ContextReferenceOccurrence;
  interpolationStart: number;
  interpolationEnd: number;
}

export type InputReferenceDisplayPart =
  | { kind: "text"; value: string }
  | { kind: "ref"; reference: ContextReferenceOccurrence };

export type FileRef = Extract<ContextReference, { kind: "file" }>;
export interface AttachmentRef { kind: "attachment"; path: string; range?: Range }
export interface ReviewRef {
  kind: "review";
  path: string;
  range: Range;
  side: "before" | "after";
  content: string;
  turn?: string;
  comment?: string;
}
export interface OutputRef { kind: "output"; content: string }
export type Ref = ContextReference | DirectoryReference | AttachmentRef | ReviewRef | OutputRef;
export interface RefOccurrence {
  expression: string;
  start: number;
  end: number;
  ref: Ref;
}
export interface MediaRef {
  kind: "media";
  mediaType: "image" | "video";
  uri: string;
  path: string;
}
export type ResolvedRef = CodeRef | DirRef | MediaRef | ReviewRef | OutputRef;
