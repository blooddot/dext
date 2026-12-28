import { apiSnapshot, resourceFiles, type ResourceDocument, type ResourceFile, type ResourceTarget } from "./resourceSession.js";

function pathList(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error("Expected module paths.");
  return value as string[];
}

/** Materialize every revision against the original snapshot. Omission never implies deletion. */
export function moduleDraft(target: ResourceTarget, value: Record<string, unknown>): ResourceDocument {
  const selection = target.selection;
  const modules = selection?.modules;
  if (!selection || !modules) throw new Error("Select modules to reorganize first.");
  const original = new Map(apiSnapshot(target).map(file => [file.path, file.content]));
  const files = new Map(original);
  const removed = new Set<string>();
  const limits = { apiHelpers: modules.root, apiFiles: new Set(original.keys()), apiAdditionalRoots: modules.additionalRoots,
    maxFiles: original.size + 32, maxTotalBytes: 1_200_000 };
  function remove(path: string) {
    const relative = path.slice(4);
    if (!original.has(path) || removed.has(path) || selection!.entries.includes(relative)
      || modules!.importsOnly.includes(relative)) throw new Error(`Cannot remove or move ${path}.`);
    removed.add(path);
    files.delete(path);
    return original.get(path)!;
  }
  if (!Array.isArray(value.files)) throw new Error("Expected module files.");
  const deletes = pathList(value.deletes);
  if (deletes.length && !modules.cleanup) throw new Error("Module deletion was not selected.");
  deletes.forEach(remove);
  if (!Array.isArray(value.moves)) throw new Error("Expected module moves.");
  const moves = value.moves.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("from" in item) || !("to" in item)
      || typeof item.from !== "string" || typeof item.to !== "string") throw new Error("A move requires from and to paths.");
    const { from, to } = item;
    if (original.has(to) || files.has(to)) throw new Error(`Move destination already exists: ${to}`);
    files.set(to, remove(from));
    return { from, to };
  });
  for (const file of resourceFiles(value.files, limits)) {
    if (removed.has(file.path)) throw new Error(`Cannot write removed module ${file.path}.`);
    files.set(file.path, file.content);
  }
  const final = resourceFiles([...files].map(([path, content]) => ({ path, content })), limits);
  const first = "api/" + target.path;
  const primary = moves.find(move => move.from === first)?.to ?? (files.has(first) ? first : final[0]?.path);
  if (!primary) throw new Error("Keep at least one module. Select a larger scope to remove the last file.");
  return { name: target.name, content: files.get(primary)!, files: final.filter(file => file.path !== primary),
    layout: { primary, moves, deletes } };
}

export function moduleChanges(target: ResourceTarget, draft: ResourceDocument) {
  const before = new Map(apiSnapshot(target).map(file => [file.path, file.content]));
  const after = new Map(apiSnapshot(target, draft).map(file => [file.path, file.content]));
  const moves = new Map(draft.layout!.moves.map(move => [move.to, move.from]));
  const changes: { path: string; from?: string; before?: string; after?: string }[] = [];
  for (const [path, content] of after) {
    const from = moves.get(path);
    const previous = before.get(from ?? path);
    if (from || previous !== content) changes.push({ path, ...(from ? { from } : {}),
      ...(previous !== undefined ? { before: previous } : {}), after: content });
  }
  for (const path of draft.layout!.deletes) changes.push({ path, before: before.get(path)! });
  return changes;
}

export function moduleResponse(target: ResourceTarget, draft: ResourceDocument) {
  const files: ResourceFile[] = [];
  for (const change of moduleChanges(target, draft)) {
    if (change.after !== undefined && change.after !== change.before) files.push({ path: change.path, content: change.after });
  }
  return { files, moves: draft.layout!.moves, deletes: draft.layout!.deletes };
}
