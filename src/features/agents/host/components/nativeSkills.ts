import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentProvider, AgentSkill } from "../../contracts/agent.js";

export interface NativeSkills {
  files: AgentSkill[];
  plugin?: string;
  command?: string;
  dispose(): Promise<void>;
}

/** Native command tokens are interpreted by the CLI before model dispatch. */
export function skillInput(skills: NativeSkills | undefined, input: string): string {
  return skills?.command ? `${skills.command} ${input}` : input;
}

async function copyPackage(source: string, destination: string): Promise<void> {
  await cp(source, destination, {
    recursive: true, force: false, errorOnExist: true,
    async filter(path) {
      const name = basename(path);
      if (path !== source && (name === ".git" || name === "node_modules")) return false;
      const stat = await lstat(path);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
        throw new Error(`Unsupported Skill resource: ${path}`);
      }
      return true;
    }
  });
}

function nativeName(skill: AgentSkill): string {
  const name = skill.name.toLowerCase();
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) return name;
  const id = skill.id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!id) throw new Error(`Invalid native Skill name: ${skill.id}`);
  return id;
}

const header = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

function packageText(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n${body}`;
}

/** Claude and Pi expand a single leading slash command. Package simultaneous
 * explicit selections as a single native entry, keeping each resource base. */
async function explicitPackage(files: AgentSkill[], root: string): Promise<AgentSkill> {
  const name = `dext-selection-${randomUUID()}`;
  const directory = join(root, name);
  await mkdir(directory, { recursive: true });
  const path = join(directory, "SKILL.md");
  const sections = await Promise.all(files.map(async (file) => {
    const body = (await readFile(file.path, "utf8")).replace(header, "");
    return `## ${file.name}\n\nBase directory: ${dirname(file.path)}\n\n${body}`;
  }));
  await writeFile(path, packageText(name, "Selected skills for this invocation.", sections.join("\n\n")));
  return { id: name, name, path, revision: name, explicit: true };
}

/** Each running CLI owns its temporary files. Never write to discovery
 * directories shared by other sessions or load an entire Dext pack. */
export async function prepareNativeSkills(provider: AgentProvider, selected: readonly AgentSkill[]): Promise<NativeSkills> {
  const files: AgentSkill[] = [];
  let temporary: string | undefined;
  const result: NativeSkills = {
    files,
    async dispose() {
      if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
  };
  if (!selected.length) return result;
  const bundled = (provider === "pi" || provider === "claude") && selected.filter((item) => item.explicit).length > 1;
  try {
    const staged = provider === "claude" || provider === "deepseek-harness";
    const needsPackage = (item: AgentSkill) => item.needsMetadata || (provider === "pi" && !/^[a-zA-Z0-9_.-]+$/.test(item.name));
    if (staged || bundled || selected.some(needsPackage)) {
      temporary = await mkdtemp(join(tmpdir(), "dext-skills-"));
      result.plugin = join(temporary, "dext");
    }
    const names = new Set<string>();
    for (const skill of selected) {
      const name = staged || needsPackage(skill) ? nativeName(skill) : skill.name;
      if (names.has(name)) throw new Error(`Duplicate native Skill name: ${name}`);
      names.add(name);
      if (!staged && !needsPackage(skill)) {
        files.push({ ...skill });
        continue;
      }
      const directory = join(result.plugin!, "skills", name);
      const path = join(directory, "SKILL.md");
      await copyPackage(dirname(skill.path), directory);
      if (needsPackage(skill) || skill.name !== name || provider === "claude") {
        const body = (await readFile(path, "utf8")).replace(header, "");
        // Dext imports inert text. Do not enable Claude shell pre-processing
        // or grant tools and hooks from an imported front matter block.
        if (provider === "claude" && /(?:^\s*!\s|!\x60)/m.test(body)) throw new Error(`Unsupported dynamic Claude Skill content: ${skill.id}`);
        await writeFile(path, packageText(name, skill.description ?? name, body));
      }
      files.push({ ...skill, name, path });
    }
    const explicit = files.filter((file) => file.explicit);
    if (explicit.length && provider !== "codex") {
      let name = explicit[0]!.name;
      if (bundled) {
        const bundle = await explicitPackage(explicit, join(result.plugin!, "skills"));
        files.push(bundle);
        name = bundle.name;
      }
      if (provider === "deepseek-harness") result.command = explicit.map((skill) => `/${skill.name}`).join(" ");
      else result.command = provider === "pi" ? `/skill:${name}` : `/dext:${name}`;
    }
    return result;
  } catch (error) {
    await result.dispose();
    throw error;
  }
}
