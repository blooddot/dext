import { basename, dirname } from "node:path";
import { isSkillCommandId, isSkillId } from "../../workflow/contracts/skill.js";
import { parseSkillMetadata, type SkillMetadata } from "../../workflow/domain/skillMetadata.js";
import { parseCommandSource, type ParsedSkillCommand } from "../../workflow/domain/skillCommand.js";
import type { ResourceDocument, ResourceFile } from "../contracts/resourceSession.js";
import { parseGithubUrl, githubTreeUrl, type GithubSource } from "../domain/skillSource.js";
import {
  SKILL_PACK_COMMANDS_DIRECTORY,
  SKILL_PACK_MANIFEST_FILE,
  SKILL_PACK_SOURCE_FILE,
  SKILL_PACK_UPSTREAM_DIRECTORY,
  SKILLS_DIRECTORY,
  SKILL_PACKS_DIRECTORY,
  formatSkillPackReport,
  skillPackId,
  type SkillPackAnalysis,
  type SkillPackCommandRecord,
  type SkillPackManifest,
  type SkillPackSkillRecord
} from "../domain/skillPack.js";
import {
  skillCandidateDirectory,
  validateSkillImportSelection,
  type SkillCandidateSummary,
  type SkillImportAnalyzer
} from "../domain/skillImportAnalysis.js";
import type { FetchedArchive } from "./githubArchive.js";
import { fetchGithubSkillSnapshot } from "./githubSkillSnapshot.js";
import { PLUGIN_MANIFEST, collectSkillVariants, fileHash, logicalSkillDirectory, skillSourceDeclarations, sourceAgent, type SkillSourceDeclarations } from "./skillVariants.js";
import { hookUpstreamPaths, readSkillPackHooks } from "./skillHooks.js";

/** Published Skills may ship a substantial runtime alongside SKILL.md. Keep a
 * finite cap, but leave room for packs such as Archify while the 50 MiB byte
 * budget remains the primary bound. */
export const SKILL_PACK_MAX_FILES = 1000;
export const SKILL_PACK_MAX_BYTES = 50 * 1024 * 1024;
export const SKILL_FILE_MAX_BYTES = 1024 * 1024;
export const SKILL_SUPPORT_FILE_MAX_BYTES = 25 * 1024 * 1024;
const MAX_COMMAND_BYTES = 200_000;
const DENYLISTED_SEGMENTS = new Set([
  ".git", "node_modules", "test", "tests", "fixtures", "examples", "docs", "vendor", ".github",
  ".idea", ".vscode", "dist", "build", "coverage"
]);
const COMMAND_ROOTS = [
  ".claude/commands",
  ".opencode/command",
  ".opencode/commands",
  ".codex/commands",
  "commands",
  ".github/commands"
];
const LICENSE_NAME = /^(?:licen[cs]e|copying)(?:\.(?:md|txt))?$/i;
/** Root metadata that declares the repository's own release version. */
const VERSION_MANIFEST_PATHS = [
  "package.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".openclaw-plugin/plugin.json",
  ".opencode-plugin/plugin.json"
];

export interface SkillCandidate {
  /** Repository-relative directory; empty for a root SKILL.md. */
  directory: string;
  id: string;
  skillPath: string;
  metadata: SkillMetadata;
  /** Every repository-relative file owned by this skill. */
  files: string[];
  shallow: { ok: boolean; reason?: string };
}

export interface SkillImportChoice {
  id: string;
  name: string;
  description: string;
  paths: string[];
  picked: boolean;
  reason: string;
}

export interface SkillPackDraft {
  draft: ResourceDocument;
  report: string;
  manifest: SkillPackManifest;
  primarySkillId: string;
}

export interface ImportSkillPackOptions {
  analyzer?: SkillImportAnalyzer;
  chooseSkills?: (choices: SkillImportChoice[], skipped: SkillPackAnalysis["skipped"]) => Promise<readonly string[] | undefined>;
  overrides?: SkillPackAnalysis["overrides"];
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  /** Pre-fetched archive, used by tests and by a retry that already downloaded it. */
  archive?: FetchedArchive;
  limits?: { maxCompressedBytes?: number; maxExpandedBytes?: number; timeoutMs?: number };
}

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function isBinary(bytes: Uint8Array): boolean {
  return bytes.includes(0);
}

/** The repository's declared release, preferring a package version over plugin
 * metadata. A repository that ships neither keeps only its commit pin. */
function repositoryVersion(files: ReadonlyMap<string, Uint8Array>): string | undefined {
  for (const path of VERSION_MANIFEST_PATHS) {
    const bytes = files.get(path);
    const text = bytes ? decodeText(bytes) : undefined;
    if (!text) continue;
    try {
      const value = JSON.parse(text) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const version = (value as Record<string, unknown>).version;
        if (typeof version === "string" && version.trim()) return version.trim();
      }
    } catch { /* A malformed metadata file is not a reason to reject the pack. */ }
  }
  return undefined;
}

function hasDenylistedSegment(path: string): boolean {
  return path.split("/").some((segment) => DENYLISTED_SEGMENTS.has(segment));
}

function repositoryName(source: GithubSource): string {
  const generic = new Set(["skills", ".claude", ".opencode", ".codex", "commands", "plugins"]);
  return source.path && !generic.has(basename(source.path)) ? basename(source.path) : source.repo;
}

/** Keep nested references with their owner. A repository-level SKILL.md
 * can also ship standalone directories and conventional/plugin Skill roots. */
function discoverSkillCandidates(
  files: ReadonlyMap<string, Uint8Array>,
  repository: string,
  indexedPaths: readonly string[],
  declarations: SkillSourceDeclarations
) {
  const skillPaths = [...files.keys()].filter((path) => /(?:^|\/)SKILL\.md$/i.test(path))
    .sort((left, right) => left.split("/").length - right.split("/").length || left.localeCompare(right));
  const owners = new Map<string, SkillCandidate>();
  const candidates: SkillCandidate[] = [];
  for (const skillPath of skillPaths) {
    const directory = dirname(skillPath) === "." ? "" : dirname(skillPath);
    const id = directory ? basename(directory) : repository;
    const source = files.get(skillPath)!;
    const text = decodeText(source);
    const metadata = text === undefined ? undefined : parseSkillMetadata(text, id);
    // Nested examples stay with the parent, but an internal Skill and its
    // supporting tree must never slip through as another Skill's attachments.
    if (!isInternal(metadata)) {
      if (owners.has("") && directory.includes("/") && basename(dirname(logicalSkillDirectory(directory, declarations))) !== "skills") continue;
      if (candidates.some((owner) => owner.directory && directory.startsWith(`${owner.directory}/`))) continue;
    }
    let reason: string | undefined;
    if (!isSkillId(id)) reason = `Invalid skill id '${String(id)}'.`;
    else if (source.byteLength > SKILL_FILE_MAX_BYTES) reason = `SKILL.md is larger than ${SKILL_FILE_MAX_BYTES} bytes.`;
    else if (isBinary(source)) reason = "Invalid binary SKILL.md.";
    else if (!text || !metadata) reason = "SKILL.md is not valid UTF-8.";
    else if (metadata.diagnostics.some((diagnostic) => /Invalid YAML|must be a/.test(diagnostic))) {
      reason = metadata.diagnostics.join(" ");
    } else if (!metadata.body) reason = "SKILL.md has no body.";
    const candidate: SkillCandidate = {
      directory, id, skillPath,
      metadata: metadata ?? parseSkillMetadata("", id),
      files: [],
      shallow: reason ? { ok: false, reason } : { ok: true }
    };
    candidates.push(candidate);
    owners.set(directory, candidate);
  }
  const commandFiles: string[] = [];
  for (const path of indexedPaths) {
    let directory = dirname(path);
    while (directory !== "." && !owners.has(directory)) directory = dirname(directory);
    // Root command templates go through command validation, never straight
    // into the root Skill's supporting files.
    if (directory === "." && /\.md$/i.test(path) && COMMAND_ROOTS.some((root) => path.startsWith(`${root}/`))) {
      commandFiles.push(path);
    } else {
      owners.get(directory === "." ? "" : directory)?.files.push(path);
    }
  }
  for (const candidate of candidates) candidate.files.sort();
  candidates.sort((left, right) => left.directory.localeCompare(right.directory));
  return { candidates, commandFiles };
}

function isInternal(skill: SkillMetadata | undefined): boolean {
  const metadata = skill?.frontMatter.metadata;
  if (!metadata || typeof metadata !== "object" || !("internal" in metadata)) return false;
  return metadata.internal === true || metadata.internal === "true";
}

/** Agent mirrors have the same logical parent. Direct siblings can form a
 * collection at the repository root just as they can under skills/. */
function selectionAmbiguity(candidates: SkillCandidate[], declarations: SkillSourceDeclarations): string | undefined {
  const directories = candidates.map(({ directory }) => logicalSkillDirectory(directory, declarations));
  if (directories.some(hasDenylistedSegment)) {
    return "A candidate is inside a documentation, test, or example directory.";
  }
  if (candidates.every(({ id }) => id === candidates[0]!.id)) return undefined;
  const parents = new Set(directories.map((path) => dirname(path)));
  if (parents.size > 1) return "The candidates are spread across unrelated directories.";
  return undefined;
}

function candidateSummary(candidate: SkillCandidate): SkillCandidateSummary {
  return {
    directory: candidate.directory,
    id: candidate.id,
    ...(candidate.metadata.name ? { name: candidate.metadata.name } : {}),
    description: candidate.metadata.description,
    fileCount: candidate.files.length,
    shallow: candidate.shallow.ok ? "ok" : "invalid",
    ...(candidate.shallow.reason ? { shallowReason: candidate.shallow.reason } : {})
  };
}

function candidateChoices(source: GithubSource, candidates: readonly SkillCandidate[]): string {
  return candidates.map((candidate) => `- ${candidate.directory || "."}: ${githubTreeUrl(source, candidate.directory)}`).join("\n");
}

function ambiguityFailure(source: GithubSource, candidates: readonly SkillCandidate[], detail?: string): Error {
  return new Error([
    detail ?? "This repository contains several unrelated skills, so Dext will not guess which pack to install.",
    "Import one of these directories instead:",
    candidateChoices(source, candidates)
  ].join("\n"));
}

function explicitlyLinked(source: GithubSource, candidate: SkillCandidate): boolean {
  return source.skillFile === candidate.skillPath || (source.kind === "tree" && Boolean(source.path) && source.path === candidate.directory);
}

async function analyzeSkills(
  valid: SkillCandidate[], source: GithubSource, input: string, ambiguity: string, options: ImportSkillPackOptions
) {
  if (!options.analyzer) throw ambiguityFailure(source, valid, ambiguity);
  const request = {
    repository: source.repositoryUrl,
    sourceUrl: input.trim(),
    candidates: valid.map(candidateSummary),
    ...(options.signal ? { signal: options.signal } : {})
  };
  let repair: string | undefined;
  for (;;) {
    if (options.signal?.aborted) throw new Error("Skill import stopped by user.");
    let response: unknown;
    try {
      response = await options.analyzer(repair ? { ...request, repair } : request);
    } catch (error) {
      if (options.signal?.aborted) throw new Error("Skill import stopped by user.");
      throw ambiguityFailure(source, valid, `Dext could not analyze this repository: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      return validateSkillImportSelection(response, request.candidates);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (repair) throw ambiguityFailure(source, valid, message);
      repair = message;
    }
  }
}

function defaultSelectionReason(candidate: SkillCandidate, source: GithubSource, count: number): string {
  if (explicitlyLinked(source, candidate)) return "Explicitly linked Skill.";
  if (candidate.id === source.repo) return "Matches the repository name.";
  return count === 1 ? "Only eligible Skill." : "Public Skill in the same collection.";
}

async function selectSkills(
  candidates: SkillCandidate[], source: GithubSource, input: string, declarations: SkillSourceDeclarations,
  options: ImportSkillPackOptions, hash: (path: string) => string | undefined
) {
  const analysis: SkillPackAnalysis = { mode: "deterministic", selected: [], excluded: [], skipped: [] };
  const eligible = candidates.filter((candidate) => {
    const path = skillCandidateDirectory(candidate.directory);
    if (!candidate.shallow.ok) {
      analysis.excluded.push({ path, reason: `Invalid Skill: ${candidate.shallow.reason}` });
    } else if (isInternal(candidate.metadata) && !explicitlyLinked(source, candidate)) {
      analysis.skipped.push({ path, reason: "Internal Skill (metadata.internal: true)." });
    } else {
      return true;
    }
    return false;
  });
  if (!eligible.length) {
    throw new Error([
      analysis.excluded.length === candidates.length ? "No candidate skill passed validation:" : "No public Skill is available in this scope:",
      ...[...analysis.excluded, ...analysis.skipped].map(({ path, reason }) => `- ${path}: ${reason}`)
    ].join("\n"));
  }
  const variants = collectSkillVariants(eligible, hash, declarations);
  const valid = variants.candidates;
  analysis.skipped.push(...analysis.excluded, ...variants.skipped);
  const ambiguity = valid.length === 1 && explicitlyLinked(source, valid[0]!) ? undefined : selectionAmbiguity(valid, declarations);
  const selection = ambiguity ? await analyzeSkills(valid, source, input, ambiguity, options) : undefined;
  if (selection) {
    analysis.mode = "ai";
    if (selection.summary) analysis.summary = selection.summary;
    if (selection.confidence !== "low") analysis.confidence = selection.confidence;
  }

  // A single choice controls all public variants of an id. Keep the decision
  // per directory so the report can distinguish AI suggestions from mirrors.
  const choices = new Map<string, SkillImportChoice>();
  const recommended = new Set(selection?.skillDirectories);
  const excluded = new Map(selection?.excluded.map(({ path, reason }) => [path, reason]));
  const reasons = new Map<string, string>();
  for (const candidate of valid) {
    const { id, metadata, directory, skillPath } = candidate;
    const path = skillCandidateDirectory(directory);
    const picked = !selection || recommended.has(path);
    let reason = defaultSelectionReason(candidate, source, valid.length);
    if (selection) reason = picked ? "AI selected this Skill for the pack." : `AI excluded: ${excluded.get(path) ?? "Not in the proposed pack."}`;
    reasons.set(directory, reason);
    const choice = choices.get(id);
    if (!choice) {
      choices.set(id, { id, name: metadata.name ?? id, description: metadata.description, paths: [skillPath], picked, reason });
    } else {
      choice.paths.push(skillPath);
      if (picked && !choice.picked) {
        choice.picked = true;
        choice.reason = reason;
      }
    }
  }

  let overrides = options.overrides;
  if (choices.size > 1 && options.chooseSkills) {
    if (options.signal?.aborted) throw new Error("Skill import stopped by user.");
    const picked = await options.chooseSkills([...choices.values()], analysis.skipped);
    if (!picked || options.signal?.aborted) throw new Error("Skill import stopped by user.");
    if (picked.some((id) => !choices.has(id))) throw new Error("Unknown Skill selection.");
    const ids = new Set(picked);
    overrides = { included: [], excluded: [] };
    for (const { id, picked: suggested } of choices.values()) {
      if (!suggested && ids.has(id)) overrides.included.push(id);
      if (suggested && !ids.has(id)) overrides.excluded.push(id);
    }
  }
  if (overrides && (overrides.included.length || overrides.excluded.length)) analysis.overrides = overrides;
  const selected = valid.filter(({ id, directory }) => {
    const path = skillCandidateDirectory(directory);
    const included = overrides?.included.includes(id);
    const omitted = overrides?.excluded.includes(id);
    if (omitted || (!included && !choices.get(id)!.picked)) {
      analysis.skipped.push({ path, reason: omitted ? "Not selected by the user." : reasons.get(directory)! });
      return false;
    }
    if (included) reasons.set(directory, "Selected by the user.");
    else if (selection && !recommended.has(path)) reasons.set(directory, "Agent variant of an AI-selected Skill.");
    analysis.selected.push(directory);
    return true;
  });
  if (!selected.length) throw new Error("Select at least one Skill to import.");
  return { selected, analysis, reasons };
}

/** Indexes the repository, chooses a pack, fetches and validates selected files and
 * returns a reviewable draft. No file is written here. */
export async function importSkillPack(input: string, options: ImportSkillPackOptions = {}): Promise<SkillPackDraft> {
  const parsed = parseGithubUrl(input);
  if ("error" in parsed) throw new Error(parsed.error);
  const source = parsed.source;
  const snapshot = options.archive ? undefined : await fetchGithubSkillSnapshot(source, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.limits ? { limits: options.limits } : {})
  });
  const archive = options.archive ?? snapshot!;
  if (options.signal?.aborted) throw new Error("Skill import stopped by user.");
  const allFiles = archive.files;
  // Report links carry the ref actually used (HEAD for repository roots).
  const reportSource: GithubSource = { ...source, ref: source.ref ?? archive.ref };
  // A tree link imports only the subtree it points at; a blob or raw link only
  // its own skill directory. Root LICENSE files stay visible for provenance.
  const prefix = source.kind === "blob" || source.kind === "tree" || source.kind === "raw" ? source.path : "";
  const paths = (snapshot?.paths ?? [...allFiles.keys()]).filter((path) => {
    const rootLicense = !path.includes("/") && LICENSE_NAME.test(path);
    return !prefix || path === prefix || path.startsWith(`${prefix}/`) || rootLicense;
  });
  const files = new Map<string, Uint8Array>();
  const loadFiles = async (requested: readonly string[]): Promise<void> => {
    if (options.signal?.aborted) throw new Error("Skill import stopped by user.");
    await snapshot?.loadFiles(requested);
    for (const path of requested) {
      const bytes = allFiles.get(path);
      if (bytes) files.set(path, bytes);
    }
  };
  // Discovery reads only SKILL.md contents; supporting names come from the index.
  await loadFiles(paths.filter((path) => /(?:^|\/)SKILL\.md$/i.test(path)
    && !path.split("/").some((segment) => segment === ".git" || segment === "node_modules")));
  await loadFiles((snapshot?.paths ?? [...allFiles.keys()]).filter((path) => PLUGIN_MANIFEST.test(path)));
  // A version manifest belongs to the repository, not the linked subtree, so it
  // is read even for a tree or blob import. It is optional metadata: a missing,
  // linked or oversized file must not make an otherwise valid pack unimportable.
  try {
    await loadFiles((snapshot?.paths ?? [...allFiles.keys()]).filter((path) => VERSION_MANIFEST_PATHS.includes(path)));
  } catch (error) {
    if (options.signal?.aborted) throw error;
    /* Keep the commit pin when the release metadata is unavailable. */
  }
  const upstreamVersion = repositoryVersion(files);
  const declarations = skillSourceDeclarations(allFiles);
  if (source.skillFile && !files.has(source.skillFile)) {
    throw new Error(`The linked SKILL.md was not found in the downloaded archive: ${source.skillFile}.`);
  }
  const packName = repositoryName(source);
  const { candidates, commandFiles: commandPaths } = discoverSkillCandidates(files, packName, paths, declarations);
  if (!candidates.length) {
    if (commandPaths.length) {
      throw new Error("This repository contains commands but no SKILL.md. Dext imports skill packs, not command-only repositories.");
    }
    throw new Error("No SKILL.md was found in the linked repository directory. Dext will not generate a skill from a README.");
  }
  const scoped = source.skillFile ? candidates.filter((candidate) => candidate.skillPath === source.skillFile) : candidates;
  const { selected, analysis, reasons } = await selectSkills(scoped, reportSource, input, declarations, options,
    (path) => snapshot?.fileHashes?.get(path) ?? (allFiles.has(path) ? fileHash(allFiles.get(path)!) : undefined));

  // A hook configuration is fetched only after a plugin manifest names it, and
  // the files a hook reads are mirrored so `__dirname/..` and the plugin root
  // resolve exactly as they do upstream. Nothing is executed here.
  const omitted = new Set(candidates.filter((candidate) => !selected.includes(candidate)).flatMap((candidate) => candidate.files));
  const present = new Set(paths.filter((path) => !omitted.has(path)));
  const upstreamPaths = hookUpstreamPaths(declarations.plugins, present);
  let upstreamError: string | undefined;
  if (upstreamPaths.length) {
    try {
      await loadFiles(upstreamPaths);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // The download budget refused the hook files: the pack still installs,
      // its hooks do not, and the report says why rather than going quiet.
      upstreamError = error instanceof Error ? error.message : String(error);
    }
  }
  const hookDeclarations = upstreamError
    ? { hooks: [], notes: [] }
    : readSkillPackHooks({ plugins: declarations.plugins, files, present });

  await loadFiles([
    ...selected.flatMap((candidate) => candidate.files),
    ...commandPaths,
    ...paths.filter((path) => !path.includes("/") && LICENSE_NAME.test(path))
  ]);

  // Full validation of the selected set: any failure aborts the whole pack.
  const packId = skillPackId(packName);
  const baseVariants = new Map<string, SkillCandidate>();
  for (const candidate of selected) {
    const previous = baseVariants.get(candidate.id);
    if (!previous || sourceAgent(candidate.directory, declarations) === "shared") baseVariants.set(candidate.id, candidate);
  }
  const records: SkillPackSkillRecord[] = [];
  const packFiles: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const candidate of [...selected].sort((left, right) => left.directory.localeCompare(right.directory))) {
    const agent = sourceAgent(candidate.directory, declarations);
    const installedRoot = candidate === baseVariants.get(candidate.id) ? `${SKILLS_DIRECTORY}/${candidate.id}`
      : `${SKILL_PACKS_DIRECTORY}/${packId}/variants/${agent}/skills/${candidate.id}`;
    const warnings: string[] = [];
    const metadata = candidate.metadata;
    const diagnostics = metadata.diagnostics.filter((diagnostic) => /Invalid YAML|must be a/.test(diagnostic));
    if (diagnostics.length) throw new Error(`Skill '${candidate.id}' is invalid: ${diagnostics.join(" ")}`);
    if (!metadata.description.trim()) throw new Error(`Skill '${candidate.id}' has no description.`);
    if (!metadata.body) throw new Error(`Skill '${candidate.id}' has no body.`);
    if (!metadata.hasFrontMatter) warnings.push("SKILL.md has no YAML front matter.");
    if (metadata.name && metadata.name !== candidate.id) warnings.push(`Front matter name '${metadata.name}' differs from the directory id '${candidate.id}'.`);
    if (!candidate.files.some((path) => LICENSE_NAME.test(basename(path)))) warnings.push("No LICENSE file was found beside SKILL.md.");
    for (const file of candidate.files) {
      const bytes = files.get(file)!;
      const relative = candidate.directory === ""
        ? file
        : file === candidate.skillPath ? "SKILL.md" : file.slice(candidate.directory.length + 1);
      // JavaScript template literals can contain NUL without being binary data.
      if (isBinary(bytes) && !(/\.(?:js|mjs|cjs)$/i.test(relative) && decodeText(bytes) !== undefined)) {
        if (relative === "SKILL.md") throw new Error(`Skill '${candidate.id}' has a binary SKILL.md.`);
        warnings.push(`Skipped binary supporting file '${relative}'.`);
        continue;
      }
      const maxBytes = /(?:^|\/)SKILL\.md$/i.test(relative) ? SKILL_FILE_MAX_BYTES : SKILL_SUPPORT_FILE_MAX_BYTES;
      if (bytes.byteLength > maxBytes) throw new Error(`'${relative}' in skill '${candidate.id}' is larger than ${maxBytes} bytes.`);
      if (decodeText(bytes) === undefined) {
        if (relative === "SKILL.md") throw new Error(`Skill '${candidate.id}' has a SKILL.md that is not valid UTF-8.`);
        warnings.push(`Skipped non-UTF-8 supporting file '${relative}'.`);
        continue;
      }
      if (bytes[0] === 0x23 && bytes[1] === 0x21) warnings.push(`Supporting file '${relative}' is executable text; it is copied but never run.`);
      packFiles.push({ path: `${installedRoot}/${relative}`, bytes });
    }
    records.push({
      id: candidate.id,
      name: metadata.name ?? candidate.id,
      description: metadata.description,
      directory: candidate.directory,
      selectionReason: reasons.get(candidate.directory)!,
      agent,
      file: `${installedRoot}/SKILL.md`,
      commands: [],
      warnings
    });
  }

  // A declared hook is only useful with the files it reads, mirrored at their
  // repository paths under `upstream/`.
  const upstreamRoot = `${SKILL_PACKS_DIRECTORY}/${packId}/${SKILL_PACK_UPSTREAM_DIRECTORY}`;
  const upstreamNotes: string[] = [];
  const upstreamFiles: Array<{ path: string; content: string }> = [];
  for (const path of upstreamPaths) {
    const bytes = files.get(path);
    if (!bytes) continue;
    const content = decodeText(bytes);
    if (content === undefined) {
      upstreamNotes.push(`Skipped non-UTF-8 hook supporting file '${path}'.`);
      continue;
    }
    if (bytes.byteLength > SKILL_SUPPORT_FILE_MAX_BYTES) {
      upstreamNotes.push(`Skipped hook supporting file '${path}' larger than ${SKILL_SUPPORT_FILE_MAX_BYTES} bytes.`);
      continue;
    }
    upstreamFiles.push({ path: `${upstreamRoot}/${path}`, content });
  }

  // Commands are copied only when their syntax is a plain prompt template and
  // they map to a selected skill. Everything else is reported, never written.
  const commands: SkillPackCommandRecord[] = [];
  const commandFiles = new Map<string, Uint8Array>();
  const validCommands: Array<{ path: string; agent: string; id: string; identity: string; bytes: Uint8Array; parsed: ParsedSkillCommand; mapping: string }> = [];
  const selectedIds = new Set(selected.map((candidate) => candidate.id));
  for (const path of commandPaths.sort()) {
    if (!/\.md$/i.test(path) || !files.has(path)) continue;
    const bytes = files.get(path)!;
    const id = basename(path).replace(/\.md$/i, "");
    if (bytes.byteLength > MAX_COMMAND_BYTES) {
      commands.push({ id, title: id, description: "", skillId: "unmapped", source: path, status: "unavailable", reason: "Command file is too large." });
      continue;
    }
    const text = decodeText(bytes);
    if (text === undefined) {
      commands.push({ id, title: id, description: "", skillId: "unmapped", source: path, status: "unavailable", reason: "Command file is not valid UTF-8." });
      continue;
    }
    const parsedCommand = parseCommandSource(id, text);
    const mapping = parsedCommand.skillId ?? (selectedIds.has(id) ? id : undefined);
    if (!mapping || !selectedIds.has(mapping)) {
      commands.push({
        id, title: parsedCommand.title, description: parsedCommand.description, skillId: mapping ?? "",
        source: path, status: "unavailable", reason: "Command does not map to a selected skill."
      });
      continue;
    }
    if (!parsedCommand.supported) {
      commands.push({
        id, title: parsedCommand.title, description: parsedCommand.description, skillId: mapping,
        source: path, status: "unavailable", reason: parsedCommand.diagnostics.join(" ")
      });
      continue;
    }
    if (!isSkillCommandId(id)) {
      commands.push({
        id, title: parsedCommand.title, description: parsedCommand.description, skillId: mapping,
        source: path, status: "unavailable", reason: `Invalid command id '${String(id)}'.`
      });
      continue;
    }
    validCommands.push({ path, agent: sourceAgent(path, declarations), id, identity: fileHash(bytes), bytes, parsed: parsedCommand, mapping });
  }
  const commandVariants = new Map<string, typeof validCommands[number]>();
  for (const candidate of validCommands) {
    // OpenCode prompt templates accepted by our parser are portable Dext
    // commands. Preserve the original adapter in sourceAgent for provenance.
    const agent = candidate.agent === "opencode" ? "shared" : candidate.agent;
    const key = `${agent}:${candidate.id.toLowerCase()}`;
    const previous = commandVariants.get(key);
    if (previous) {
      if (previous.identity !== candidate.identity || previous.mapping !== candidate.mapping) {
        throw new Error(`Different ${agent} variants of command '${candidate.id}' have the same id. Import a specific directory instead.`);
      }
      continue;
    }
    commandVariants.set(key, candidate);
  }
  for (const candidate of commandVariants.values()) {
    const { id, path, bytes, parsed: parsedCommand, mapping } = candidate;
    const agent = candidate.agent === "opencode" ? "shared" : candidate.agent;
    const installed = `${SKILL_PACKS_DIRECTORY}/${packId}/${SKILL_PACK_COMMANDS_DIRECTORY}/${agent}/${id}.md`;
    commandFiles.set(installed, bytes);
    const record: SkillPackCommandRecord = {
      id, title: parsedCommand.title, description: parsedCommand.description, skillId: mapping,
      source: path, agent, sourceAgent: candidate.agent, file: installed, status: "available",
      warnings: [
        ...(candidate.agent === "opencode" ? ["Adapted a compatible OpenCode prompt template as a shared Dext command."] : []),
        ...(parsedCommand.ignoredKeys.length ? [`Ignored routing fields: ${parsedCommand.ignoredKeys.join(", ")}; the conversation's Agent is used.`] : [])
      ]
    };
    commands.push(record);
    for (const skill of records.filter((item) => item.id === mapping)) if (!skill.commands.includes(id)) skill.commands.push(id);
  }

  const licenses = [...allFiles.keys()].filter((path) => !path.includes("/") && LICENSE_NAME.test(path)).sort();
  const licenseBytes = licenses[0] ? allFiles.get(licenses[0]) : undefined;
  const notes = [...declarations.notes, ...hookDeclarations.notes, ...upstreamNotes];
  if (upstreamError) notes.push(`Hooks were not installed: ${upstreamError}`);
  if (!source.ref && !archive.releaseTag) {
    notes.push("No published GitHub release was found; the default branch was imported.");
  }
  const manifest: SkillPackManifest = {
    name: packName,
    version: 2,
    source: input.trim(),
    ...(upstreamVersion ? { upstreamVersion } : {}),
    ...(archive.releaseTag ? { releaseTag: archive.releaseTag } : {}),
    notes,
    ...(archive.commit ? { commit: archive.commit } : {}),
    ...(licenses[0] ? { license: licenses[0] } : {}),
    importedAt: new Date().toISOString(),
    skills: records,
    commands,
    ...(hookDeclarations.hooks.length ? { hooks: hookDeclarations.hooks } : {}),
    analysis
  };
  const report = formatSkillPackReport(manifest);
  const primaryId = records.find((record) => record.id.toLowerCase() === packId)?.id ?? records[0]!.id;
  const primaryCandidate = baseVariants.get(primaryId)!;
  const primary = records.find((record) => record.id === primaryId && record.directory === primaryCandidate.directory)!;
  const primarySource = files.get(primaryCandidate.skillPath);
  const primaryContent = primarySource ? decodeText(primarySource) : undefined;
  if (!primaryContent) throw new Error(`Skill '${primary.id}' has no readable SKILL.md.`);

  const manifestPath = `${SKILL_PACKS_DIRECTORY}/${packId}/${SKILL_PACK_MANIFEST_FILE}`;
  const sourcePath = `${SKILL_PACKS_DIRECTORY}/${packId}/${SKILL_PACK_SOURCE_FILE}`;
  const generated: ResourceFile[] = [
    ...packFiles.filter((file) => file.path !== `${SKILLS_DIRECTORY}/${primary.id}/SKILL.md`).map((file) => ({
      path: file.path,
      content: decodeText(file.bytes)!
    })),
    ...(licenseBytes ? [{ path: `${SKILL_PACKS_DIRECTORY}/${packId}/LICENSE`, content: decodeText(licenseBytes) ?? "" }] : []),
    ...[...commandFiles].map(([path, bytes]) => ({ path, content: decodeText(bytes)! })),
    ...upstreamFiles,
    { path: manifestPath, content: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: sourcePath, content: `${report}\n` }
  ];
  const deduped = new Map<string, ResourceFile>();
  for (const file of generated) {
    const key = file.path.toLowerCase();
    if (deduped.has(key)) throw new Error(`The imported pack writes '${file.path}' twice.`);
    if (typeof file.content !== "string") throw new Error(`The imported pack would write an unreadable file: ${file.path}`);
    deduped.set(key, file);
  }
  const filesList = [...deduped.values()];
  const totalFiles = filesList.length + 1;
  const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength;
  const totalBytes = filesList.reduce((sum, file) => sum + byteLength(file.content), 0) + byteLength(primaryContent);
  if (totalFiles > SKILL_PACK_MAX_FILES) throw new Error(`The pack has ${totalFiles} files; the limit is ${SKILL_PACK_MAX_FILES}.`);
  if (totalBytes > SKILL_PACK_MAX_BYTES) throw new Error(`The pack is ${totalBytes} bytes; the limit is ${SKILL_PACK_MAX_BYTES}.`);

  return {
    draft: { name: primary.id, content: primaryContent, files: filesList },
    report,
    manifest,
    primarySkillId: primary.id
  };
}

export interface SkillPackPreflight {
  /** Resolves a path relative to `.dext/` (or the global root) in the target scope. */
  exists: (relative: string) => Promise<boolean>;
  /** Same lookup in the other scope, used only for a shadowing warning. */
  otherScopeExists?: (relative: string) => Promise<boolean>;
}

/** Re-checks every target before Create. Nothing is staged on failure. */
export async function preflightSkillPack(
  draft: ResourceDocument,
  options: SkillPackPreflight
): Promise<{ warnings: string[] }> {
  const paths = draft.files ?? [];
  const pack = paths.map((file) => /^skill-packs\/([^/]+)\//.exec(file.path)?.[1]).find(Boolean);
  if (!pack) throw new Error("An imported Skill pack is missing its pack manifest path.");
  if (await options.exists(`${SKILL_PACKS_DIRECTORY}/${pack}`)) {
    throw new Error(`Skill pack '${pack}' is already installed. Remove it before importing again.`);
  }
  const ids = new Map<string, string>();
  for (const id of [draft.name, ...paths.flatMap((file) => {
    const match = /^skills\/([^/]+)\//.exec(file.path);
    return match ? [match[1]!] : [];
  })]) {
    const folded = id.toLowerCase();
    const existing = ids.get(folded);
    if (existing !== undefined && existing !== id) throw new Error(`The pack declares both '${existing}' and '${id}'.`);
    ids.set(folded, id);
  }
  const warnings: string[] = [];
  for (const id of [...ids.values()].sort()) {
    if (!isSkillId(id)) throw new Error(`Invalid skill id '${String(id)}'.`);
    if (await options.exists(`${SKILLS_DIRECTORY}/${id}`)) {
      throw new Error(`Skill '${id}' already exists. Remove it before importing this pack.`);
    }
    if (options.otherScopeExists && await options.otherScopeExists(`${SKILLS_DIRECTORY}/${id}`)) {
      warnings.push(`Skill '${id}' also exists in the other scope; the local copy will take precedence.`);
    }
  }
  return { warnings };
}
