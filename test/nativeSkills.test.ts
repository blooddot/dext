import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareNativeSkills, skillInput, type NativeSkills } from "../src/features/agents/host/components/nativeSkills.js";
import type { AgentSkill } from "../src/features/agents/contracts/agent.js";

const roots: string[] = [];
const mounts: NativeSkills[] = [];

async function source(id: string, explicit = true): Promise<AgentSkill> {
  const root = await mkdtemp(join(tmpdir(), "dext-package-test-"));
  roots.push(root);
  const path = join(root, id, "SKILL.md");
  await mkdir(dirname(path));
  await writeFile(path, `---\nname: ${id}\ndescription: Test\n---\nBody of ${id}.\n`);
  return { id, name: id, path, explicit, revision: "1" };
}

afterEach(async () => {
  for (const mount of mounts.splice(0)) await mount.dispose();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("native Skill registration", () => {
  it.each(["pi", "claude"] as const)("uses a single %s invocation for multiple explicit Skills, excluding lazy bodies", async (provider) => {
    const selected = [await source("first"), await source("second"), await source("optional", false)];
    const mount = await prepareNativeSkills(provider, selected);
    mounts.push(mount);
    const bundle = mount.files.at(-1)!;
    const prefix = provider === "pi" ? "/skill:" : "/dext:";
    expect(skillInput(mount, "Review the change")).toBe(`${prefix}${bundle.name} Review the change`);
    const text = await readFile(bundle.path, "utf8");
    expect(text).toMatch(/Body of first\.[\s\S]*Body of second\./);
    expect(text).not.toContain("Body of optional");
    expect(text).toContain(dirname(mount.files[0]!.path));
  });

  it("supplies native metadata for a plain Markdown skill without modifying its source", async () => {
    const file = await source("plain", false);
    await writeFile(file.path, "# Plain Markdown");
    const mount = await prepareNativeSkills("codex", [{ ...file, needsMetadata: true }]);
    mounts.push(mount);
    expect(await readFile(mount.files[0]!.path, "utf8")).toMatch(/^---\nname: plain\ndescription: .+\n---\n# Plain Markdown$/);
    expect(await readFile(file.path, "utf8")).toBe("# Plain Markdown");
    expect(skillInput(mount, "Task")).toBe("Task");
  });

  it("registers separate Harness entries with slash gestures only for explicit selections", async () => {
    const mount = await prepareNativeSkills("deepseek-harness", [await source("one"), await source("two", false), await source("three")]);
    mounts.push(mount);
    expect((await readdir(join(mount.plugin!, "skills"))).sort()).toEqual(["one", "three", "two"]);
    expect(skillInput(mount, "Task")).toBe("/one /three Task");
  });

  it("reports conflicting names before launching a provider", async () => {
    const first = await source("one");
    await expect(prepareNativeSkills("pi", [first, { ...first, id: "other" }])).rejects.toThrow("Duplicate native Skill name: one");
  });
});
