export interface DiffBlock {
  original: string[];
  modified: string[];
  originalStart: number;
  modifiedStart: number;
  /** One-based positions of contiguous edits within this hunk. */
  changes: { original: number; modified: number; added: number; removed: number }[];
  noNewline?: "original" | "modified" | "both";
}

export interface DiffFile {
  path: string;
  blocks: DiffBlock[];
}

/** Git quotes UTF-8 path bytes as octal escapes when core.quotePath is on. */
function filePath(header: string): string {
  let path = header.slice(4).split("\t")[0]!;
  if (path.startsWith('"') && path.endsWith('"')) {
    path = path.slice(1, -1).replace(/\\["\\]|(?:\\[0-7]{3})+/g, value => {
      if (value.length === 2) return value[1]!;
      const bytes = value.slice(1).split("\\").map(octal => parseInt(octal, 8));
      return new TextDecoder().decode(Uint8Array.from(bytes));
    });
  }
  return path.replace(/^[ab]\//, "");
}

/** Never compare across a gap or invent missing lines. Unrecognized or truncated
 * patches stay readable in their original form instead of silently losing edits. */
export function parseUnifiedDiff(patch: string, label: string): DiffFile[] {
  const lines = patch.split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let block: DiffBlock | undefined;
  let left = 0, right = 0;
  let changing = false;
  let previous = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const next = lines[index + 1];
    if (line.startsWith("\\ ") && block) {
      const side = previous === "-" ? "original" : previous === "+" ? "modified" : "both";
      block.noNewline = block.noNewline && block.noNewline !== side ? "both" : side;
      continue;
    }
    if (!left && !right) {
      if (line.startsWith("diff --git ")) {
        file = undefined;
        block = undefined;
        continue;
      }
      if (line.startsWith("--- ") && next?.startsWith("+++ ")) {
        const path = filePath(next.startsWith("+++ /dev/null") ? line : next);
        file = { path, blocks: [] };
        files.push(file);
        block = undefined;
        index++;
        continue;
      }
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (header) {
        const originalStart = Number(header[1]), modifiedStart = Number(header[3]);
        left = Number(header[2] ?? 1);
        right = Number(header[4] ?? 1);
        if (![originalStart + left, modifiedStart + right].every(Number.isSafeInteger)
          || (!originalStart && left) || (!modifiedStart && right)) return [];
        if (!file) {
          file = { path: label, blocks: [] };
          files.push(file);
        }
        block = { originalStart, modifiedStart, original: [], modified: [], changes: [] };
        file.blocks.push(block);
        changing = false;
        continue;
      }
      if (!line || /^(index |(?:new|deleted) file mode |(?:old|new) mode |(?:dis)?similarity index |(?:rename|copy) (from|to) )/.test(line)) continue;
      return [];
    }
    // Only a hunk header can set either remaining count above zero.
    if (!block) return [];
    const sign = line[0] ?? " ";
    if (sign !== " " && sign !== "-" && sign !== "+") return [];
    if (sign !== " " && !changing) {
      block.changes.push({ original: block.original.length + 1, modified: block.modified.length + 1, removed: 0, added: 0 });
    }
    changing = sign !== " ";
    if (sign === "+") block.changes.at(-1)!.added++;
    if (sign === "-") block.changes.at(-1)!.removed++;
    if (sign !== "+") { block.original.push(line.slice(1)); left--; }
    if (sign !== "-") { block.modified.push(line.slice(1)); right--; }
    if (left < 0 || right < 0) return [];
    previous = sign;
  }
  return left || right || files.some(item => !item.blocks.length) ? [] : files;
}
