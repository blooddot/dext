import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { insideRealRoot } from "../../../platform/node/insideRoot.js";
import type { ResourceScope } from "../../resources/contracts/resourceSession.js";
import { isRuleId, MAX_SELECTED_RULES, type RuleSummary } from "../contracts/rule.js";

const manifest = z.object({
  name: z.string().trim().min(1).optional(),
  rules: z.array(z.string().startsWith("rules/")).min(1)
});

/** Only installed rules listed in a pack in the same scope appear in the composer. */
export async function catalogRules(
  entries: readonly { name: string; scope: ResourceScope; path: string }[],
  roots: Record<ResourceScope, string>
): Promise<RuleSummary[]> {
  const available = new Map<string, string>();
  for (const { name, scope, path } of entries) {
    const id = `${scope}:${path}`;
    if (isRuleId(id)) available.set(id, name);
  }
  const result: RuleSummary[] = [];
  for (const scope of ["project", "global"] as const) {
    const base = roots[scope];
    const directory = join(base, "rule-packs");
    if (!await insideRealRoot(base, directory)) continue;
    const packs = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return [];
      throw error;
    });
    for (const pack of packs.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!pack.isDirectory()) continue;
      const path = join(directory, pack.name, "pack.json");
      let parsed;
      try {
        if (!await insideRealRoot(directory, path)) continue;
        parsed = manifest.safeParse(JSON.parse(await readFile(path, "utf8")) as unknown);
      } catch {
        continue;
      }
      if (!parsed.success) continue;
      for (const file of parsed.data.rules) {
        const id = `${scope}:${file.slice("rules/".length)}`;
        const title = available.get(id);
        if (title === undefined) continue;
        result.push({ id, title, packId: `${scope}:${pack.name}`, packName: parsed.data.name ?? pack.name });
        available.delete(id);
      }
    }
  }
  return result;
}

/** Read the exact scope selected, even if a namesake appears in the other scope. */
export async function conversationRules(
  ids: readonly string[], workspace: string, globalRoot?: string
): Promise<string[]> {
  const instructions: string[] = [];
  if (ids.length > MAX_SELECTED_RULES) throw new Error("Too many conversation rules.");
  for (const id of new Set(ids)) {
    if (!isRuleId(id)) throw new Error(`Invalid conversation rule '${id}'.`);
    const project = id.startsWith("project:");
    const root = project ? workspace : globalRoot;
    if (!root) throw new Error("Global rule directory is unavailable.");
    const directory = project ? join(root, ".dext", "rules") : join(root, "rules");
    const path = join(directory, id.slice(id.indexOf(":") + 1));
    if (!await insideRealRoot(root, path) || !await insideRealRoot(directory, path)) {
      throw new Error(`Rule '${id}' must stay inside its rules directory.`);
    }
    try {
      instructions.push(await readFile(path, "utf8"));
    } catch (error) {
      throw new Error(`Unable to read rule '${id}': ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return instructions;
}
