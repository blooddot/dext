import { builtinActionCode } from "../../../shared/lib/builtinActionCode.js";
import { API_REFACTOR_RULES } from "./apiRefactorRules.js";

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
  /** Snapshot of a reviewed module reorganization. Paths are relative to the resource root. */
  layout?: { primary: string; moves: { from: string; to: string }[]; deletes: string[] };
  /** Computed by the host. Never accept index changes from a model response. */
  apiIndex?: ResourceFile & { previous?: string };
}

export interface ResourceFile {
  /** Relative to .dext/ (Project) or the global resource root. */
  path: string;
  content: string;
}

export type ApiRefactorRange = "single" | "dependencies" | "namespace" | { directory: string };

export interface ModuleOptions {
  cleanup: boolean;
}

export interface ApiSelection {
  range: ApiRefactorRange;
  modules?: ModuleOptions & {
    root: string;
    additionalRoots: string[];
    importsOnly: string[];
    duplicates: string[];
    roots: string[];
  };
  shared: boolean;
  /** Paths relative to api/. Only the primary and target.files are writable. */
  entries: string[];
  affected: string[];
  readOnly: string[];
  unreferenced: string[];
}

export interface ResourceTarget extends ResourceDocument {
  selection?: ApiSelection;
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
  /** Only an explicit refactor of an existing API can include private TypeScript modules. */
  refactor?: "single" | "split" | "modules";
  /** How a new Skill draft was produced. Imported packs are the only drafts
   * allowed to write below `skill-packs/`, and their targets are preflighted. */
  origin?: "describe" | "import";
}

/** Generate runnable Code from the selected scope without embedding source files. */
export function refactorCode(resource: ResourceSession, input: string): string {
  const { target, scope, refactor } = resource;
  if (!target || !refactor) throw new Error("Select an API to refactor.");
  const selection = target.selection;
  const range = selection?.range;
  return refactorStartCode(target.path, scope, range, {
    ...(selection?.shared && { shared: true }),
    ...(refactor !== "single" && { mode: refactor }),
    ...(selection?.modules?.cleanup && { cleanup: true }),
    input
  });
}

export function refactorStartCode(path: string, scope: ResourceScope, range: ApiRefactorRange = "single",
  settings: { shared?: boolean; mode?: ResourceSession["refactor"]; cleanup?: boolean; input?: string } = {}): string {
  const options = {
    path, ...(scope === "global" && { scope }),
    ...(typeof range === "object" ? { directory: range.directory } : range !== "single" ? { range } : {}),
    ...settings, echo: true
  };
  const fields = Object.entries(options).map(([key, value]) => {
    if (key === "input" && typeof value === "string" && value.includes("\n")) {
      return '  input: [\n' + value.split("\n").map(line => "    " + JSON.stringify(line)).join(",\n") + '\n  ].join("\\n")';
    }
    return `  ${key}: ${JSON.stringify(value)}`;
  });
  return 'import { api } from "dext";\n\nawait api.refactor({\n' + fields.join(",\n") + "\n});";
}

export function resourceActionCode(action: "list" | "check" | "flow" | "references" | "format" | "edit" | "delete",
  options: { scope: ResourceScope; path?: string; type?: ResourceKind; namespace?: string; range?: "namespace"; open?: boolean; query?: string }) {
  return builtinActionCode(`api.${action}`, options);
}

export function createResourceCode(type: Exclude<ResourceKind, "mcp">, scope: ResourceScope, input?: string): string {
  const args = [type, ...(scope !== "project" || input !== undefined ? [scope] : []), ...(input !== undefined ? [input] : [])];
  return `import { api } from "dext";\n\nawait api.create(${args.map(value => JSON.stringify(value)).join(", ")});`;
}

export function resourceFileName(type: ResourceKind, name: string): string {
  if (type === "api") {
    if (/(^|\.)index$/i.test(name)) throw new Error("index.ts is reserved for namespace exports.");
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
  return [`${root}${RESOURCE_DIRECTORIES[resource.type]}/${primary}`, ...(draft.files ?? []).map((file) => `${root}${file.path}`),
    ...(draft.apiIndex ? [root + draft.apiIndex.path] : [])];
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

export const MODULE_DRAFT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["files", "moves", "deletes"],
  properties: {
    files: RESOURCE_DRAFT_SCHEMA.properties.files,
    moves: { type: "array", items: { type: "object", additionalProperties: false, required: ["from", "to"],
      properties: { from: { type: "string" }, to: { type: "string" } } } },
    deletes: { type: "array", items: { type: "string" } }
  }
};

/** Shared by the generated handbook and resource generation, including global APIs. */
export const API_GUIDANCE = {
  en: {
    entry: [
      "One public API per file. For team/review.ts, team/index.ts imports { review } from './review.ts' and exports const team = { review }. Preserve siblings. Never expose private helpers in the index.",
      "Give each API one business goal. Export a named entry matching the filename. Keep simple APIs simple.",
      "Prefer a single lowercase word for a new public method. Use arguments for targets. Compose steps in the entry, keep transformations pure and isolate side effects."
    ],
    shared: [
      "Each named wrapper may call only one of ask, agent, plan, skill, template or terminal once, without local helper calls. Compose wrappers and helpers in the entry function or in focused business steps.",
      "Separate independent preparation, parsing and validation. Reuse identical wrappers. Keep helpers private unless imported elsewhere. Keep dedicated logic with its entry. Put reused helpers in shared/ under the nearest common parent of their callers, such as api/team/shared/ or api/shared/.",
      "Preserve public paths, signatures, results, prompts, rules, ordering, confirmations, cancellation, errors and side effects when refactoring. Review the diff and types without running the workflow."
    ]
  },
  zh: {
    entry: [
      "一个公开 API 一个文件，由命名空间根目录的 index.ts 聚合导出。例如 team/review.ts 由 team/index.ts 导入 review，并导出 export const team = { review }。保留其他入口，不聚合内部辅助模块。",
      "每个 API 完成一个业务目标，具名导出与文件同名的入口函数。简单流程可以直接在入口完成。",
      "新公开方法优先用单个小写英文单词，目标通过参数表达。入口函数编排步骤，数据转换使用纯函数，副作用放在独立步骤中。"
    ],
    shared: [
      "直接调用 ask、agent、plan、skill、template 或 terminal 的函数只调用其中一个一次，且不调用本地辅助函数。由入口或职责明确的业务步骤组合这些调用。",
      "按需分离参数准备、解析和校验，复用相同包装函数。仅导出入口和跨文件使用的符号。专用逻辑就近放在入口或入口同名子目录。复用逻辑放在调用方最近的公共父目录下的 shared/ 中，例如 api/team/shared/ 或 api/shared/。",
      "重构时保留公开路径、签名、结果、提示词、规则、执行顺序、确认、取消、错误处理和副作用。检查差异和类型，避免自动运行工作流。"
    ]
  },
};

export function apiGuidance(language: keyof typeof API_GUIDANCE, internal = false) {
  const rules = API_GUIDANCE[language];
  return internal ? rules.shared : [...rules.entry, ...rules.shared];
}

export function apiHelperDirectory(resource: Pick<ResourceSession, "type" | "refactor" | "target">): string | undefined {
  if (resource.type !== "api" || resource.refactor !== "split" || !resource.target) return undefined;
  resourcePathSegments("api", resource.target.path);
  return "api/" + resource.target.path.slice(0, -3) + "/";
}

export function resourcePrompt(resource: ResourceSession, input: string, structured = false): string {
  const current = resource.draft ?? resource.target;
  const helpers = apiHelperDirectory(resource);
  const selection = resource.target?.selection;
  const modules = selection?.modules;
  if (resource.refactor === "modules" && modules && resource.target) {
    return [
      "Reorganize Dext TypeScript modules as a single reviewed change. Never execute the API or write files.",
      'Return only one JSON object {"files":[{"path":"api/team/shared/example.ts","content":"complete final source"}],"moves":[{"from":"api/team/a.ts","to":"api/team/b.ts"}],"deletes":[]}. Use empty arrays for unused operations.',
      "All operation paths start with api/. Return the full set of changes against the original snapshot, including earlier changes to retain. Omit unchanged files. For a move, include a file at the destination only if its contents change. Update every affected import, including relative imports inside moved files.",
      "Only edit existing files included in the snapshot. Use relative .ts imports. Files marked importsOnly may change import declarations only. Do not move or delete them, public entries, declarations or index.ts. Never overwrite another file with a move.",
      `New files belong under ${[modules.root, ...modules.additionalRoots].join(" or ")}. ${modules.cleanup ? "Use deletes for obsolete private modules after verifying all consumers. Absence of references alone is insufficient." : "Keep deletes empty."}`,
      "Group shared functions by business responsibility. Check actual callers after moving code. Move helpers back next to the caller if only one remains. Check bindings, effects and signatures before merging similar bodies. Avoid new cycles.",
      "Preserve public paths, signatures, results, prompts, confirmations, cancellation, effects, ordering and errors. Keep independent modules usable. Preserve all imports outside the selected scope.",
      ...apiGuidance("en", true), ...Object.values(API_REFACTOR_RULES),
      "Selection paths are relative to api/ except modules.root and modules.additionalRoots. Original files and scope:",
      JSON.stringify({ selection, files: apiSnapshot(resource.target) }),
      ...(resource.draft ? ["Current proposed files and operations:", JSON.stringify({
        files: apiSnapshot(resource.target, resource.draft), moves: resource.draft.layout?.moves, deletes: resource.draft.layout?.deletes
      })] : []),
      "User request:", input
    ].join("\n\n");
  }
  const primaryModule = selection && !selection.entries.includes(resource.target!.path);
  const allowed = selection ? [
    "You may edit the primary file and existing files listed in files. Preserve every public entry and all exports of standalone modules. Never promote modules to entries or delete files.",
    "The selection contains paths relative to api/. affected and readOnly describe callers and dependencies, not write permissions.",
    "Files in unreferenced have no known public caller. Review their purpose and preserve their exports. They may be imported directly.",
    helpers ? `New private .ts modules may only be created under ${helpers}. Use relative .ts imports.` : "Do not create files."
  ].join(" ") : helpers ? `Only helper .ts modules under ${helpers} are allowed. Import them by relative paths with .ts extensions.`
    : resource.refactor ? "Keep all changes in the primary file. Return no supporting files."
    : "Only rules/, templates/, and skills/ paths are allowed.";
  return [
    `Generate one complete Dext ${RESOURCE_LABELS[resource.type]} resource and its supporting files. Return the files as data. Only Dext may save them.`,
    structured ? "Use name and content for the primary resource and files only for supporting files." :
    'Return exactly one JSON object with string fields name and content, and an optional files array of { "path": "rules/example.md", "content": "complete file content" }, without markdown fences or commentary. name/content describe the primary resource; files contains only supporting files.',
    `Save scope: ${resource.scope}. Supporting paths are relative to ${resource.scope === "project" ? ".dext/" : "the global resource root"}, without that prefix. ${allowed} Return complete contents for every new or changed supporting file. Preserve existing supporting files; omitting one does not delete it.`,
    resource.type === "api" ? [
      primaryModule ? "The primary file is a private module. Preserve its existing exports and filename." :
      "Use a dotted id and export a TypeScript function named after its last segment. Import built-ins and result types from dext.",
      ...apiGuidance("en", Boolean(primaryModule)),
      "Dext manages the namespace index.ts. Do not return it in files.",
      resource.refactor ? [
        "Refactor without changing behavior. Preserve executable expressions, branches, constants, prompts, call arguments, order, await and error handling. Never execute the API or write files.",
        "Consolidate duplicate bodies. Keep the entry within 40 lines and other functions within 50. Do not introduce new structure warnings or compress statements to bypass the limits.",
        helpers ? "Keep each file within 300 lines. Move focused implementation steps into private modules as needed."
          : "An existing file over 300 lines may stay in one file. Focus on function boundaries and duplicate implementations.",
        "Use only transformations the static behavior checker can compare. Check each extraction against these constraints before returning the draft:",
        ...Object.values(API_REFACTOR_RULES)
      ].join("\n") : 'Use rules: ["example.md"] for reusable policy and template() with source ".dext/templates/example.md" for documents. Include new files in files.'
    ].join("\n")
      : resource.type === "mcp" ? "content is a complete JSONC MCP manifest with name, transport (stdio or http), command/args or url, and a tools allowlist array. Preserve existing tool schemas, auth and other settings unless the user requests changes. Credentials must be environment/SecretStorage references."
        : resource.type === "skill" ? "name is a safe directory name. content is a complete SKILL.md."
          : "name is a safe markdown filename. content is policy markdown.",
    ...(resource.target ? [`Keep the existing resource name exactly: ${resource.target.name}`] : []),
    ...(current ? ["Current draft/document:", JSON.stringify(current)] : []),
    "This resource selection and current document take precedence over earlier resources discussed in this conversation.",
    "User request:", input
  ].join("\n\n");
}

export function apiSnapshot(target: ResourceTarget, document: ResourceDocument = target): ResourceFile[] {
  return [{ path: document.layout?.primary ?? "api/" + target.path, content: document.content }, ...document.files ?? []];
}

/** Validate model output before any path reaches the filesystem. */
export interface ResourceFileLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  /** Imported Skill packs are the only drafts allowed below skill-packs/. */
  allowSkillPacks?: boolean;
  /** New .ts helpers must use this prefix. An empty prefix disables creation. */
  apiHelpers?: string;
  /** Existing files explicitly selected by the host, including other public entries. */
  apiFiles?: Set<string>;
  apiAdditionalRoots?: readonly string[];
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
    const { path } = file;
    const parts = resourceFilePathSegments(path);
    const supported = limits.apiHelpers === undefined ? allowed.has(parts[0]!)
      : (limits.apiFiles?.has(path) || limits.apiAdditionalRoots?.some(root => path.startsWith(root)) || (Boolean(limits.apiHelpers) && path.startsWith(limits.apiHelpers)))
        && file.path.endsWith(".ts") && !file.path.endsWith(".d.ts") && !/\/index\.ts$/i.test(file.path);
    if (parts.length < 2 || !supported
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
