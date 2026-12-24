export type ResourceKind = "api" | "mcp" | "rule" | "skill";
export type ResourceScope = "project" | "global";
/** A Resources page: the two file scopes, plus the built-in APIs Dext ships itself. */
export type ResourcePage = ResourceScope | "builtin";

export const RESOURCE_PAGE_LABELS: Record<ResourcePage, string> = { project: "Project", global: "Global", builtin: "Dext" };

export const RESOURCE_LABELS: Record<ResourceKind, string> = { api: "API", mcp: "MCP", rule: "Rule", skill: "Skill" };
export const RESOURCE_ICONS: Record<ResourceKind, string> = { api: "symbol-method", mcp: "plug", rule: "law", skill: "book" };
export const RESOURCE_DIRECTORIES: Record<ResourceKind, string> = { api: "api", mcp: "mcp", rule: "rules", skill: "skills" };

export interface ResourceDocument {
  name: string;
  content: string;
  files?: ResourceFile[];
}

export interface ResourceFile {
  /** Relative to .dext/ (Project) or the global resource root. */
  path: string;
  content: string;
}

export interface ResourceTarget extends ResourceDocument {
  /** Path relative to the resource type's project/global directory. */
  path: string;
}

export interface ResourceSession {
  type: ResourceKind;
  scope: ResourceScope;
  target?: ResourceTarget;
  draft?: ResourceDocument;
  saved?: boolean;
  /** The last operation created these files in this conversation. */
  created?: boolean;
  /** How a new Skill draft was produced. Imported packs are the only drafts
   * allowed to write below `skill-packs/`, and their targets are preflighted. */
  origin?: "describe" | "import";
}

export function resourceFileName(type: ResourceKind, name: string): string {
  if (type === "api") {
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/.test(name)) throw new Error("Invalid API name.");
    return `${name.replaceAll(".", "/")}.ts`;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) throw new Error("Invalid resource name.");
  return type === "skill" ? `${name}/SKILL.md` : type === "mcp" ? `${name}.jsonc` : name.endsWith(".md") ? name : `${name}.md`;
}

/** A path below a resource root, rejected before it can reach the filesystem. */
function pathSegments(path: string): string[] {
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part) || Array.from(part).some((character) => character.charCodeAt(0) < 32))) throw new Error("Invalid resource path.");
  return parts;
}

/** A supporting file path: relative to `.dext/` or the global root, any extension. */
export function resourceFilePathSegments(path: string): string[] {
  return pathSegments(path);
}

export function resourcePathSegments(type: ResourceKind, path: string): string[] {
  const parts = pathSegments(path);
  const valid = type === "api" ? path.endsWith(".ts") : type === "mcp" ? /\.jsonc?$/.test(path)
    : type === "skill" ? parts.length >= 2 && parts.at(-1) === "SKILL.md" : path.endsWith(".md");
  if (!valid) throw new Error("The selected file does not match the resource type.");
  return parts;
}

/** The labels a resource's own files are shown by, below `.dext/` or the global root. */
export function resourceFileLabels(resource: Pick<ResourceSession, "type" | "scope" | "target">, draft: ResourceDocument): string[] {
  const root = resource.scope === "project" ? ".dext/" : "";
  const primary = resource.target?.path ?? resourceFileName(resource.type, draft.name);
  return [`${root}${RESOURCE_DIRECTORIES[resource.type]}/${primary}`, ...(draft.files ?? []).map((file) => `${root}${file.path}`)];
}

/** Directories a resource lives in, below its kind's root. A rule or MCP manifest
 * owns one file, while a skill owns its whole directory including SKILL.md. */
export function resourceDirectorySegments(type: ResourceKind, path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, Math.max(0, parts.length - (type === "skill" ? 2 : 1)));
}

export const RESOURCE_DRAFT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["name", "content"],
  properties: {
    name: { type: "string" }, content: { type: "string" },
    files: { type: "array", items: { type: "object", additionalProperties: false, required: ["path", "content"],
      properties: { path: { type: "string" }, content: { type: "string" } } } }
  }
};

export function resourcePrompt(resource: ResourceSession, input: string, structured = false): string {
  const current = resource.draft ?? resource.target;
  return [
    `Generate one complete Dext ${RESOURCE_LABELS[resource.type]} resource and its supporting files. Return the files as data. Only Dext may save them.`,
    structured ? "Use name and content for the primary resource and files only for supporting files." :
    'Return exactly one JSON object with string fields name and content, and an optional files array of { "path": "rules/example.md", "content": "complete file content" }, without markdown fences or commentary. name/content describe the primary resource; files contains only supporting files.',
    `Save scope: ${resource.scope}. Supporting paths are relative to ${resource.scope === "project" ? ".dext/" : "the global resource root"}, without that prefix. Only rules/, templates/, and skills/ paths are allowed. Return complete contents for every new or changed supporting file. Preserve existing supporting files; omitting one does not delete it.`,
    'Extract reusable policies and operation-specific instructions into rules/*.md instead of embedding long rule strings in API input. Reference these through rules: ["example.md"] (relative to the rules directory, not ".dext/rules/example.md"). Include each new rule in files. Reuse existing rules only after verifying they exist; do not overwrite unrelated rules.',
    'Include static templates and skill supporting documents in files when needed. Do not generate code that creates or rewrites these files at runtime. Keep ordinary task input and dynamic values in the API.',
    resource.scope === "project"
      ? 'Reference template files by workspace-relative source paths, e.g. source: ".dext/templates/example.md".'
      : 'Rules, skills and templates can be resolved from global resources: a global API keeps its template in the global templates/ directory and names it with the same source path, e.g. source: ".dext/templates/example.md". The workspace file wins when both exist.',
    resource.type === "api" ? [
        "name is a dotted API id. content is a TypeScript module exporting one function named after the id's last segment (for api/dev/fix.ts: export async function fix). Result types such as AskResult are exported by the dext module rather than declared globally, so import the ones the signature uses as types.",
        "Give every function exactly one responsibility. A function that calls ask, agent, plan, skill, template, or terminal must be a named wrapper containing only that one top-level API call: no second top-level API and no local helper call.",
        "Keep each wrapper to its one call: take an already-built input, return the result. Build that input in the entry function or in an ordinary helper the entry calls, since a wrapper cannot call a local helper.",
        "Make a step return what the next step needs, and judge in the entry function on what it returned. Compare booleans (if (round.approved), if (source.ready)) rather than status or action strings, and never write a double negative. Bind the decision to a const (const approved = await confirmPlan(plan)) and test that; never test a call expression inside the if.",
        "Entry functions only compose named wrappers and ordinary helpers; each function node in the Execution flow is labelled with the top-level API it wraps (· ask, · agent, and so on).",
        "When the API's output is a document — release notes, reports, changelog entries, generated scaffolds — render it with template() from a template file instead of hand-assembling headings, sections or list markers around an ask result. Fixed values such as titles and ids go through values, so the template owns the structure.",
        "Example:",
        "import { ask, agent, ui, type AskResult, type AgentResult } from \"dext\";\n\nasync function askForPlan(input: string): Promise<AskResult> {\n  return ask({ input: `Plan: ${input}` });\n}\n\nasync function runAgent(input: string): Promise<AgentResult> {\n  return agent({ input });\n}\n\nasync function confirmPlan(plan: string): Promise<boolean> {\n  return (await ui.confirm({ message: plan, confirmLabel: \"Run the plan\", cancelLabel: \"Cancel\" })).confirmed;\n}\n\nexport async function <leaf>(input: string): Promise<string> {\n  const plan = await askForPlan(input);\n  const approved = await confirmPlan(plan.text);\n  if (approved) {\n    return (await runAgent(input)).text;\n  }\n  console.log(\"Cancelled, nothing ran.\");\n  return plan.text;\n}"
      ].join("\n\n")
      : resource.type === "mcp" ? "content is a complete JSONC MCP manifest with name, transport (stdio or http), command/args or url, and a tools allowlist array. Preserve existing tool schemas, auth and other settings unless the user requests changes. Credentials must be environment/SecretStorage references."
        : resource.type === "skill" ? "name is a safe directory name. content is a complete SKILL.md."
          : "name is a safe markdown filename. content is policy markdown.",
    ...(resource.target ? [`Keep the existing resource name exactly: ${resource.target.name}`] : []),
    ...(current ? ["Current draft/document:", JSON.stringify(current)] : []),
    "This resource selection and current document take precedence over earlier resources discussed in this conversation.",
    "User request:", input
  ].join("\n\n");
}

/** Validate model output before any path reaches the filesystem. */
export interface ResourceFileLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  /** Imported Skill packs are the only drafts allowed below skill-packs/. */
  allowSkillPacks?: boolean;
}

export function resourceFiles(value: unknown, limits: ResourceFileLimits = {}): ResourceFile[] {
  if (value === undefined) return [];
  const maxFiles = limits.maxFiles ?? 32;
  const maxFileBytes = limits.maxFileBytes ?? 200_000;
  const maxTotalBytes = limits.maxTotalBytes ?? 1_000_000;
  if (!Array.isArray(value) || value.length > maxFiles) throw new Error(`A resource may include up to ${maxFiles} supporting files.`);
  const allowed = new Set(["rules", "templates", "skills", ...(limits.allowSkillPacks ? ["skill-packs"] : [])]);
  const paths = new Set<string>();
  let size = 0;
  return value.map((file: unknown) => {
    if (!file || typeof file !== "object" || !("path" in file) || typeof file.path !== "string"
      || !("content" in file) || typeof file.content !== "string") throw new Error("Supporting files need a path and content.");
    const parts = resourceFilePathSegments(file.path);
    if (parts.length < 2 || !allowed.has(parts[0]!)
      || (parts[0] === "rules" && !file.path.endsWith(".md"))
      || parts.some((part) => /[<>"|?*]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw new Error(`Invalid supporting file path: ${file.path}`);
    }
    const key = file.path.toLowerCase();
    if (paths.has(key)) throw new Error(`Duplicate supporting file: ${file.path}`);
    paths.add(key);
    const bytes = new TextEncoder().encode(file.content).byteLength;
    size += bytes;
    const emptyAllowed = limits.allowSkillPacks === true;
    if ((!emptyAllowed && !file.content.trim()) || bytes > maxFileBytes || size > maxTotalBytes) throw new Error("Supporting files are empty or too large.");
    return { path: file.path, content: file.content };
  });
}

/** Older single-file responses and partial revisions retain their companions. */
export function mergeResourceFiles(current: ResourceFile[] | undefined, next: unknown, limits: ResourceFileLimits = {}): ResourceFile[] {
  const merged = new Map(resourceFiles(current, limits).map((file) => [file.path.toLowerCase(), file]));
  for (const file of resourceFiles(next, limits)) {
    const key = file.path.toLowerCase();
    merged.set(key, { ...file, path: merged.get(key)?.path ?? file.path });
  }
  return resourceFiles([...merged.values()], limits);
}
