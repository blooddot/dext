import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { catalogRules, conversationRules } from "../src/features/workflow/host/ruleCatalog.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dext-rule-catalog-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("leaves the composer empty when rule files exist without packs", async () => {
  const project = join(root, ".dext");
  await mkdir(join(project, "rules"), { recursive: true });
  await writeFile(join(project, "rules", "internal.md"), "API only");
  const rules = await catalogRules([{ name: "internal", scope: "project", path: "internal.md" }],
    { project, global: join(root, "global") });
  expect(rules).toEqual([]);
});

it("lists only installed rules from valid packs in manifest order and in the matching scope", async () => {
  const project = join(root, ".dext");
  const packs = join(project, "rule-packs");
  await mkdir(join(packs, "docs"), { recursive: true });
  await mkdir(join(packs, "bad"));
  const global = join(root, "global");
  await mkdir(join(global, "rule-packs", "shared"), { recursive: true });
  await writeFile(join(global, "rule-packs", "shared", "pack.json"), JSON.stringify({ rules: ["rules/review.md"] }));
  await writeFile(join(packs, "bad", "pack.json"), "{");
  await writeFile(join(packs, "docs", "pack.json"), JSON.stringify({
    name: "Docs", rules: ["rules/style.md", "rules/audit.md", "rules/style.md", "rules/gone.md", "rules/../other.md"]
  }));
  const rules = await catalogRules([
    { name: "audit", scope: "project", path: "audit.md" },
    { name: "internal", scope: "project", path: "internal.md" },
    { name: "review", scope: "global", path: "review.md" },
    { name: "style", scope: "global", path: "style.md" },
    { name: "style", scope: "project", path: "style.md" }
  ], { project, global });
  expect(rules).toEqual([
    { id: "project:style.md", title: "style", packId: "project:docs", packName: "Docs" },
    { id: "project:audit.md", title: "audit", packId: "project:docs", packName: "Docs" },
    { id: "global:review.md", title: "review", packId: "global:shared", packName: "shared" }
  ]);
});

it.each(["project:../escape.md", "global:/absolute.md", "global:sub\\rule.md", "project:secret.json", "other:file.md"])(
  "rejects invalid rule id %s before loading", async (id) => {
    await expect(conversationRules([id], root)).rejects.toThrow("Invalid conversation rule");
  }
);

it("rejects a linked directory escaping the rule root", async () => {
  const rules = join(root, ".dext", "rules");
  await mkdir(rules, { recursive: true });
  await symlink(root, join(rules, "outside"), "junction");
  await expect(conversationRules(["project:outside/file.md"], root)).rejects.toThrow("must stay inside its rules directory");
});
