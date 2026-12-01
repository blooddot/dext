import type { WorktreeFileVersion, WorktreeReviewFile } from "./worktreeDelivery.js";

export function worktreeDiffSides(file: WorktreeReviewFile, group: "staged" | "working" | "untracked") {
  const { change, versions } = file;
  const current = versions.find(({ path }) => path === change.path);
  const source = (group === "staged" ? change.index : change.worktree) === "R"
    ? versions.find(({ path }) => path === change.originalPath) : current;
  return {
    before: group === "staged" ? source?.head : group === "working" ? source?.index : undefined,
    after: group === "staged" ? current?.index : current?.working
  };
}

export function worktreeFileText(
  before: WorktreeFileVersion | undefined, after: WorktreeFileVersion | undefined
): { before: string; after: string } | { note: string } {
  const sides = [before?.bytes, after?.bytes];
  if (sides.some((bytes) => bytes?.includes(0))) return { note: "Binary file changed." };
  if (sides.some((bytes) => bytes && bytes.length > 512 * 1024)) return { note: "This file is too large for the inline diff." };
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const original = decoder.decode(before?.bytes);
  const modified = decoder.decode(after?.bytes);
  if (original !== modified && original.replace(/\r\n/g, "\n") === modified.replace(/\r\n/g, "\n")) {
    return { note: "Line endings changed." };
  }
  if (original !== modified) return { before: original, after: modified };
  if (before && after && before.mode !== after.mode) return { note: `File mode changed from ${before.mode} to ${after.mode}.` };
  return { note: before && after ? "No text changes." : after ? "Empty file added." : "Empty file removed." };
}
