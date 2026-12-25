import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { createReadStream, type BigIntStats } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import type * as vscode from "vscode";
import {
  DEFAULT_HISTORY_LIMITS, historySessionOf, historySummaryOf, legacyHistorySession,
  type DextHistoryLimits, type DextHistoryRecord, type DextHistorySession, type DextHistorySummary, type HistoryBackend,
  type HistorySearchTurn, type HistorySpillPart, type SpillLines, type ResourceSessionRef
} from "../contracts/history.js";
import type { ResourceSession } from "../../resources/contracts/resourceSession.js";
import { compactAgentEvents } from "../domain/agentEventLog.js";
import { turnSearchText } from "../domain/historyResponse.js";
import { normalizeInputReferenceSource, referencedAttachmentNames } from "../../workspace/domain/fileReference.js";
import { DextHistoryStore } from "./historyStore.js";

const HISTORY_KEY = "dext.history";
const SESSION_PREFIX = "dext.history.session:";
const ORDER_KEY = "dext.history.order";
const IMPORTED_KEY = "dext.history.imported";
const INDEX_FILE = "index.json";
const BODY_SUFFIX = ".jsonl";
const RESOURCE_SUFFIX = ".resource.json";
const DAY_MS = 24 * 60 * 60 * 1000;
const BACKUP_MAX_AGE_MS = 7 * DAY_MS;
const OVERFLOW_MAX_AGE_MS = DAY_MS;
const REFERENCE_FILE_BATCH = 12;

function isHistoryContentFile(name: string): boolean {
  return name.endsWith(BODY_SUFFIX) || name.endsWith(RESOURCE_SUFFIX);
}

function historyKey(key: string): boolean {
  return key === HISTORY_KEY || key === ORDER_KEY || key === IMPORTED_KEY || key.startsWith(SESSION_PREFIX);
}

/** `<sha>.json` files are the per-key Memento dump this store migrated from. */
function isLegacyFile(name: string): boolean {
  return /^[a-f0-9]{64}\.json$/.test(name);
}

function legacyFilePath(directory: string, key: string): string {
  return join(directory, `${createHash("sha256").update(key).digest("hex")}.json`);
}

/** The body file name encodes the conversation id instead of hashing it, so a
 * lost index can be rebuilt from the bodies alone. Ids are short and ASCII. */
function bodyPath(directory: string, sessionId: string): string {
  return join(directory, `${Buffer.from(sessionId, "utf8").toString("hex")}${BODY_SUFFIX}`);
}

function bodySessionId(name: string): string {
  return Buffer.from(name.slice(0, -BODY_SUFFIX.length), "hex").toString("utf8");
}

/** A resource draft or document is the one part of a conversation's metadata
 * that can be megabytes, so it lives in a file of its own. */
function resourcePath(directory: string, sessionId: string): string {
  return join(directory, `${Buffer.from(sessionId, "utf8").toString("hex")}${RESOURCE_SUFFIX}`);
}

function richResource(resource: ResourceSession): boolean {
  return Boolean(resource.draft || resource.target?.content || resource.target?.files?.length);
}

function resourceRef(resource: ResourceSession): ResourceSessionRef {
  return {
    type: resource.type,
    scope: resource.scope,
    ...(resource.target ? { target: { name: resource.target.name, path: resource.target.path } } : {}),
    ...(resource.draft ? { draft: { name: resource.draft.name } } : {}),
    ...(resource.saved !== undefined ? { saved: resource.saved } : {}),
    ...(resource.created ? { created: true } : {}),
    ...(resource.origin ? { origin: resource.origin } : {})
  };
}

/** Write the old Memento array one session at a time: backing up a 450 MB
 * Memento must not require another 450 MB string. Rename only after a durable
 * write. */
async function writeLegacyValue(path: string, key: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const file = await open(temporary, "wx");
    try {
      await file.writeFile(`{"key":${JSON.stringify(key)},"value":`);
      if (Array.isArray(value)) {
        await file.writeFile("[");
        for (let index = 0; index < value.length; index++) {
          await file.writeFile(`${index ? "," : ""}${JSON.stringify(value[index])}`);
        }
        await file.writeFile("]");
      } else await file.writeFile(JSON.stringify(value));
      await file.writeFile("}");
      await file.sync();
    } finally { await file.close(); }
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

/** Replacing a file is atomic, but Windows still refuses the rename for a
 * moment: a scanner, the indexer or the handle of the read that just finished
 * holds the target. Retry the same rename instead of failing the write. */
async function renameOver(temporary: string, path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt === 4 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
      await delay(20 * (attempt + 1));
    }
  }
}

async function writeDurable(path: string, text: string): Promise<string> {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const file = await open(temporary, "wx");
    let stamp: string;
    try {
      await file.writeFile(text);
      await file.sync();
      stamp = fileStamp(await file.stat({ bigint: true }));
    } finally { await file.close(); }
    await renameOver(temporary, path);
    return stamp;
  } finally { await rm(temporary, { force: true }); }
}

function searchTurn(turn: DextHistoryRecord): HistorySearchTurn {
  return { id: turn.id, content: turnSearchText({ ...turn, input: normalizeInputReferenceSource(turn.input) }) };
}

function searchVersion(summary: DextHistorySummary): string {
  return summary.contentVersion ?? `${summary.updatedAt}:${summary.turnCount}`;
}

/** A complete projection starts a chain. Appending a turn adds just its new
 * text. A missed write or an interrupted body/index commit forces a rebuild. */
interface SearchPage {
  previous?: string;
  version: string;
  bodyStamp: string;
  turns: HistorySearchTurn[];
}

async function bodyStamp(path: string): Promise<string> {
  return fileStamp(await stat(path, { bigint: true }));
}

function fileStamp(file: BigIntStats): string {
  return `${file.ino}:${file.size}:${file.mtimeNs}`;
}

async function readSearchFile(path: string, version: string, stamp: string, count: number): Promise<HistorySearchTurn[] | undefined> {
  try {
    const turns: HistorySearchTurn[] = [];
    let last: SearchPage | undefined;
    for (const line of (await readFile(path, "utf8")).trimEnd().split("\n")) {
      const page = JSON.parse(line) as SearchPage;
      if (page.previous !== last?.version || typeof page.version !== "string" || !Array.isArray(page.turns)) return undefined;
      for (const turn of page.turns) {
        if (typeof turn.id !== "string" || typeof turn.content !== "string") return undefined;
        turns.push(turn);
      }
      last = page;
    }
    if (last?.version === version && last.bodyStamp === stamp && turns.length === count) return turns;
  } catch { /* Missing or damaged derived data can always be rebuilt. */ }
  return undefined;
}

/** Decode each JSONL record only once: one old record can contain tens of
 * megabytes of attachment data mixed with non-ASCII text. */
async function* historyLines(path: string): AsyncGenerator<string> {
  const parts: Buffer[] = [];
  for await (const chunk of createReadStream(path, { highWaterMark: 256 * 1024 })) {
    const bytes = chunk as Buffer;
    let start = 0;
    for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
      const part = bytes.subarray(start, end);
      if (parts.length) {
        parts.push(part);
        const line = Buffer.concat(parts).toString("utf8");
        parts.length = 0;
        yield line;
      } else yield part.toString("utf8");
      start = end + 1;
    }
    if (start < bytes.length) parts.push(bytes.subarray(start));
  }
  if (parts.length) yield Buffer.concat(parts).toString("utf8");
}

function compactSession(session: DextHistorySession): DextHistorySession {
  return {
    ...session,
    turns: session.turns.map((turn) => ({ ...turn, process: compactAgentEvents(turn.process) }))
  };
}

interface AttachmentRecord {
  stamp: string;
  names: string[];
}

function turnAttachments(text: string, input: string): ReadonlySet<string> {
  // Older composer inputs encoded references inside ref.file(...) markers.
  const normalized = normalizeInputReferenceSource(input);
  return referencedAttachmentNames(normalized === input ? text : text + "\n" + normalized);
}

function metadataAttachments(summary: DextHistorySummary): string[] {
  return [...referencedAttachmentNames(JSON.stringify(historySessionOf(summary, [])))];
}

interface HistoryIndex {
  metadataAttachments: Record<string, string[]>;
  imported: boolean;
  order: string[];
  sessions: Record<string, DextHistorySummary>;
}

function emptyIndex(): HistoryIndex {
  return { metadataAttachments: {}, imported: false, order: [], sessions: {} };
}

function orderIndex(order: readonly string[], sessions: Record<string, DextHistorySummary>, saved?: Record<string, string[]>): HistoryIndex {
  const known = new Set(Object.keys(sessions));
  const listed = [...new Set(order.filter((id) => known.has(id)))];
  const missing = [...known].filter((id) => !listed.includes(id))
    .sort((left, right) => (sessions[left]?.createdAt ?? 0) - (sessions[right]?.createdAt ?? 0));
  const refs = Object.fromEntries(Object.entries(sessions).map(([id, summary]) => {
    const names = saved?.[id];
    return [id, Array.isArray(names) && names.every(name => typeof name === "string") ? names : metadataAttachments(summary)];
  }));
  return { ...emptyIndex(), metadataAttachments: refs, order: [...listed, ...missing], sessions };
}

async function writeIndexFile(directory: string, index: HistoryIndex): Promise<void> {
  await writeDurable(join(directory, INDEX_FILE), JSON.stringify(index));
}

async function readIndex(directory: string): Promise<HistoryIndex | undefined> {
  let parsed: { metadataAttachments?: Record<string, string[]>; imported?: unknown; order?: unknown; sessions?: unknown };
  try { parsed = JSON.parse(await readFile(join(directory, INDEX_FILE), "utf8")) as typeof parsed; }
  catch { return undefined; }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.order)
    || !parsed.sessions || typeof parsed.sessions !== "object") return undefined;
  const sessions: Record<string, DextHistorySummary> = {};
  for (const [id, summary] of Object.entries(parsed.sessions as Record<string, DextHistorySummary>)) {
    if (summary && typeof summary.id === "string" && typeof summary.turnCount === "number") sessions[id] = summary;
  }
  return { ...orderIndex(parsed.order.filter((id): id is string => typeof id === "string"), sessions, parsed.metadataAttachments),
    imported: parsed.imported === true };
}

/** A migrated history opens from metadata. Legacy bodies get one reference projection on upgrade. */
export class HistoryFiles implements HistoryBackend {
  private readonly attachmentFiles = new Map<string, AttachmentRecord>();
  private constructor(private readonly directory: string, private index: HistoryIndex) {}

  /** Skipped files stay on disk; the callback lets activation tell the user
   * which conversations the History page cannot show. */
  static async open(directory: string, onSkipped?: (names: readonly string[]) => void): Promise<HistoryFiles> {
    await mkdir(directory, { recursive: true });
    const entries = await readdir(directory);
    const legacy = entries.filter(isLegacyFile);
    const stored = await readIndex(directory);
    const skipped = new Set<string>();
    const files = stored
      ? new HistoryFiles(directory, stored)
      : legacy.length
        ? new HistoryFiles(directory, await migrateLegacyFiles(directory, legacy, (names) => {
          for (const name of names) skipped.add(name);
          onSkipped?.(names);
        }))
        // No index and no old files: rebuild from the bodies before assuming the
        // user's history is gone.
        : new HistoryFiles(directory, await rebuildFromBodies(directory));
    // Both are superseded now: the index holds their content and the bodies hold
    // the turns. The backup directory keeps the rollback path; an unreadable
    // file stays where the user was told to find it.
    await files.backup(legacy.filter((name) => !skipped.has(name)));
    await files.pruneOverflow();
    await files.migrateResources();
    // Upgrade only old files that lack a projection. Healthy histories open from metadata alone.
    const existing = new Set(entries);
    const missing = entries.filter(name => isHistoryContentFile(name) &&
      !existing.has(name + ".attachments"));
    for (let i = 0; i < missing.length; i += REFERENCE_FILE_BATCH) {
      await Promise.all(missing.slice(i, i + REFERENCE_FILE_BATCH).map(name =>
        files.fileAttachments(join(directory, name), name.endsWith(BODY_SUFFIX)).catch(() => {
          // Retry during pruning. A temporarily unreadable history must still open.
        })));
    }
    return files;
  }

  summaries(): DextHistorySummary[] {
    return this.index.order.flatMap((id) => {
      const summary = this.index.sessions[id];
      return summary ? [summary] : [];
    });
  }

  private async attachmentRecord(path: string, stamp: string): Promise<AttachmentRecord | undefined> {
    const cached = this.attachmentFiles.get(path);
    if (cached?.stamp === stamp) return cached;
    try {
      const saved = JSON.parse(await readFile(path + ".attachments", "utf8")) as AttachmentRecord;
      if (saved.stamp === stamp && Array.isArray(saved.names) && saved.names.every(name => typeof name === "string")) {
        this.attachmentFiles.set(path, saved);
        return saved;
      }
    } catch { /* Missing or damaged derived records can be rebuilt from the source file. */ }
    return undefined;
  }

  private async saveAttachments(path: string, stamp: string, names: ReadonlySet<string>): Promise<void> {
    const record = { stamp, names: [...names] };
    this.attachmentFiles.set(path, record);
    // A projection failure cannot roll back committed history. The file stamp makes a retry safe.
    await writeDurable(path + ".attachments", JSON.stringify(record)).catch(() => {});
  }

  private async fileAttachments(path: string, body: boolean): Promise<readonly string[]> {
    let stamp: string;
    try { stamp = await bodyStamp(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const record = await this.attachmentRecord(path, stamp);
    if (record) return record.names;
    const names = new Set<string>();
    if (body) {
      for await (const line of historyLines(path)) {
        if (!line.trim()) continue;
        let turn: DextHistoryRecord;
        try { turn = JSON.parse(line) as DextHistoryRecord; }
        catch { continue; }
        for (const name of turnAttachments(line, turn.input ?? "")) names.add(name);
      }
    } else {
      for (const name of referencedAttachmentNames(await readFile(path, "utf8"))) names.add(name);
    }
    await this.saveAttachments(path, stamp, names);
    return [...names];
  }

  async referencedAttachments(): Promise<ReadonlySet<string>> {
    const names = new Set(Object.values(this.index.metadataAttachments).flat());
    // A crash can leave a committed body that the summary index does not yet list.
    const sources = (await readdir(this.directory)).filter(isHistoryContentFile);
    for (let i = 0; i < sources.length; i += REFERENCE_FILE_BATCH) {
      await Promise.all(sources.slice(i, i + REFERENCE_FILE_BATCH).map(async name => {
        const referenced = await this.fileAttachments(join(this.directory, name), name.endsWith(BODY_SUFFIX));
        for (const attachment of referenced) names.add(attachment);
      }));
    }
    return names;
  }

  async read(sessionId: string): Promise<DextHistorySession | undefined> {
    const summary = this.index.sessions[sessionId];
    if (!summary) return undefined;
    const resource = await this.readResource(sessionId);
    let body: string;
    try {
      body = await readFile(bodyPath(this.directory, sessionId), "utf8");
    } catch (error) {
      // A missing body keeps the entry: the user must still be able to delete
      // the conversation, and a conversation may legitimately have no turns.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return historySessionOf(summary, [], resource);
      throw error;
    }
    const turns: DextHistoryRecord[] = [];
    for (const line of body.split("\n")) {
      if (!line.trim()) continue;
      try { turns.push(JSON.parse(line) as DextHistoryRecord); }
      catch (error) {
        // One damaged line must not hide the rest of the conversation.
        console.warn(`Dext skipped a damaged turn in conversation history: ${sessionId}`, error);
      }
    }
    // The body is the truth: a crash may have landed between the append and the
    // index write. Repairing here keeps the next History list honest.
    if (turns.length !== summary.turnCount) {
      this.put(await this.storedSummary(
        { ...historySummaryOf(historySessionOf(summary, turns, resource)), contentVersion: randomUUID() }, resource));
      await this.writeIndex();
    }
    return historySessionOf(summary, turns, resource);
  }

  async searchTurns(sessionId: string): Promise<HistorySearchTurn[]> {
    const summary = this.index.sessions[sessionId];
    if (!summary) return [];
    const body = bodyPath(this.directory, sessionId);
    const path = body + ".search";
    const stamp = await bodyStamp(body);
    const version = searchVersion(summary);
    const cached = await readSearchFile(path, version, stamp, summary.turnCount);
    if (cached) return cached;

    // Upgrade older histories on demand. Drop each parsed turn, including
    // tool output, as soon as its searchable fields have been extracted.
    const turns: HistorySearchTurn[] = [];
    for await (const line of historyLines(body)) {
      if (!line) continue;
      try { turns.push(searchTurn(JSON.parse(line) as DextHistoryRecord)); }
      catch { /* Skip damaged lines just as the history reader does. */ }
    }
    if (turns.length === summary.turnCount && this.index.sessions[sessionId] === summary) {
      await writeDurable(path, JSON.stringify({ version, bodyStamp: stamp, turns }) + "\n").catch(() => {});
    }
    return turns;
  }

  async appendTurn(sessionId: string, turn: DextHistoryRecord): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const path = bodyPath(this.directory, sessionId);
    const text = JSON.stringify(turn);
    let projection: { stamp: string; names: Set<string> } | undefined;
    const file = await open(path, "a");
    try {
      const before = await file.stat({ bigint: true });
      const previous = before.size ? await this.attachmentRecord(path, fileStamp(before)) : undefined;
      await file.writeFile(text + "\n");
      await file.sync();
      const after = await file.stat({ bigint: true });
      if ((!before.size || previous) && after.size === before.size + BigInt(Buffer.byteLength(text) + 1)) {
        const names = new Set(previous?.names);
        for (const name of turnAttachments(text, turn.input)) names.add(name);
        projection = { stamp: fileStamp(after), names };
      }
    } finally { await file.close(); }
    // shortcut: the count is incremented, not recounted; a crash between this
    // append and the index write is repaired by read() on the next visit.
    const prior = this.index.sessions[sessionId];
    const summary = prior
      ?? { id: sessionId, createdAt: turn.createdAt, updatedAt: turn.createdAt, turnCount: 0 };
    const spills = turn.spillPath ? { ...summary.spills, [turn.id]: turn.spillPath } : summary.spills;
    const version = randomUUID();
    this.put({
      ...summary,
      updatedAt: turn.createdAt,
      turnCount: summary.turnCount + 1,
      contentVersion: version,
      ...(summary.firstInput === undefined ? { firstInput: turn.input } : {}),
      ...(spills && Object.keys(spills).length ? { spills } : {})
    });
    await this.writeIndex();
    if (projection) await this.saveAttachments(path, projection.stamp, projection.names);
    await this.writeSearchPage(sessionId, version, [turn], prior?.turnCount ? searchVersion(prior) : undefined);
  }

  async writeTurns(session: DextHistorySession): Promise<void> {
    const { path, stamp, names } = await writeBody(this.directory, session);
    if (!session.resource && this.index.sessions[session.id]?.resource) await this.removeResource(session.id);
    await this.saveAttachments(path, stamp, names);
    const summary = await this.storedSummary({ ...historySummaryOf(session), contentVersion: randomUUID() }, session.resource);
    this.put(summary);
    await this.writeIndex();
    await this.writeSearchPage(session.id, searchVersion(summary), session.turns);
  }

  private async writeSearchPage(id: string, version: string, turns: readonly DextHistoryRecord[], previous?: string): Promise<void> {
    const body = bodyPath(this.directory, id);
    try {
      const page: SearchPage = { version, bodyStamp: await bodyStamp(body), turns: turns.map(searchTurn) };
      if (previous !== undefined) {
        page.previous = previous;
        await appendFile(body + ".search", JSON.stringify(page) + "\n");
      } else {
        await writeDurable(body + ".search", JSON.stringify(page) + "\n");
      }
    } catch { /* Saving derived text must not turn a committed history write into a failed turn. */ }
  }

  async writeMeta(summary: DextHistorySummary, resource?: ResourceSession): Promise<void> {
    this.put(await this.storedSummary(summary, resource));
    await this.writeIndex();
  }

  async remove(sessionId: string): Promise<void> {
    await rm(bodyPath(this.directory, sessionId), { force: true });
    await rm(bodyPath(this.directory, sessionId) + ".search", { force: true }).catch(() => {});
    await this.removeResource(sessionId);
    const body = bodyPath(this.directory, sessionId);
    this.attachmentFiles.delete(body);
    await rm(body + ".attachments", { force: true }).catch(() => {});
    delete this.index.metadataAttachments[sessionId];
    delete this.index.sessions[sessionId];
    this.index.order = this.index.order.filter((id) => id !== sessionId);
    await this.writeIndex();
  }

  async setOrder(order: readonly string[]): Promise<void> {
    this.index.order = order.filter((id) => this.index.sessions[id]);
    await this.writeIndex();
  }

  /** Re-read the index another window may have committed since this one loaded.
   * Bodies are read from disk every time, so they cannot go stale. */
  async refresh(): Promise<void> {
    const stored = await readIndex(this.directory);
    if (stored) this.index = stored;
  }

  async writeSpill(parts: readonly HistorySpillPart[]): Promise<{ path: string; lines: SpillLines } | undefined> {
    const path = join(this.directory, "overflow", `${randomBytes(8).toString("hex")}.txt`);
    try {
      await mkdir(join(this.directory, "overflow"), { recursive: true });
      const lines: SpillLines = {};
      let line = 0;
      const sections = parts.map(({ source, text }) => {
        lines[source] ??= line;
        const label = typeof source === "number" ? `Process row ${source + 1}` : source;
        const section = `=== ${label} (${text.length} chars) ===\n${text}\n`;
        line += section.match(/\r\n|[\r\n]/g)?.length ?? 0;
        return section;
      });
      await writeDurable(path, sections.join(""));
      return { path, lines };
    } catch {
      return undefined;
    }
  }

  /** A completed Memento import no longer needs its raw copy, but an interrupted
   * one does; the marker lives in the index so no second file can drift. */
  imported(): boolean {
    return this.index.imported;
  }

  async markImported(): Promise<void> {
    this.index.imported = true;
    await this.writeIndex();
  }

  private put(summary: DextHistorySummary): void {
    this.index.metadataAttachments[summary.id] = metadataAttachments(summary);
    this.index.sessions[summary.id] = summary;
    if (!this.index.order.includes(summary.id)) this.index.order.push(summary.id);
  }

  /** Writes the resource document beside the body and keeps only its names in
   * the index. The document goes first, so a crash cannot leave an index that
   * names a resource whose content was never stored. */
  private async storedSummary(summary: DextHistorySummary, resource?: ResourceSession): Promise<DextHistorySummary> {
    const document = resource ?? summary.resource as ResourceSession | undefined;
    const path = resourcePath(this.directory, summary.id);
    if (!document || !richResource(document)) {
      // A new lightweight resource replaces its previous draft. Ordinary metadata writes
      // carry only the summary and must preserve the separate resource document.
      if (resource && this.index.sessions[summary.id]?.resource) {
        await this.removeResource(summary.id);
      }
      return summary;
    }
    const text = JSON.stringify(document);
    const stamp = await writeDurable(path, text);
    await this.saveAttachments(path, stamp, referencedAttachmentNames(text));
    return { ...summary, resource: resourceRef(document) };
  }

  private async removeResource(sessionId: string): Promise<void> {
    const path = resourcePath(this.directory, sessionId);
    await rm(path, { force: true });
    this.attachmentFiles.delete(path);
    await rm(path + ".attachments", { force: true }).catch(() => {});
  }

  private async readResource(sessionId: string): Promise<ResourceSession | undefined> {
    try { return JSON.parse(await readFile(resourcePath(this.directory, sessionId), "utf8")) as ResourceSession; }
    catch { return undefined; }
  }

  /** Indexes written before the split carry the whole document; move it out
   * once, and never overwrite a document another window already wrote. */
  private async migrateResources(): Promise<void> {
    const rich = Object.values(this.index.sessions)
      .filter((summary) => summary.resource && richResource(summary.resource as ResourceSession));
    if (!rich.length) return;
    for (const summary of rich) {
      const resource = summary.resource as ResourceSession;
      const path = resourcePath(this.directory, summary.id);
      try { await stat(path); }
      catch { await writeDurable(path, JSON.stringify(resource)); }
      summary.resource = resourceRef(resource);
      this.index.metadataAttachments[summary.id] = metadataAttachments(summary);
    }
    await this.writeIndex();
  }

  private async writeIndex(): Promise<void> {
    await writeIndexFile(this.directory, this.index);
  }

  private async backup(names: readonly string[]): Promise<void> {
    if (!names.length) return;
    const directory = join(this.directory, "legacy-backup");
    await mkdir(directory, { recursive: true });
    for (const name of names) {
      try { await rename(join(this.directory, name), join(directory, name)); }
      catch { /* another window moved it first */ }
    }
  }

  /** Overflow text is only reachable through a turn's spill path, and those are
   * in the index, so this never reads a body. */
  private async pruneOverflow(): Promise<void> {
    const overflow = join(this.directory, "overflow");
    try {
      const referenced = new Set<string>();
      for (const summary of Object.values(this.index.sessions)) {
        for (const path of Object.values(summary.spills ?? {})) referenced.add(path);
      }
      for (const name of await readdir(overflow)) {
        const path = join(overflow, name);
        if (referenced.has(path)) continue;
        if (Date.now() - (await stat(path)).mtimeMs < OVERFLOW_MAX_AGE_MS) continue;
        await rm(path, { force: true });
      }
    } catch { /* no overflow directory yet */ }
  }
}

async function writeBody(directory: string, session: DextHistorySession) {
  const path = bodyPath(directory, session.id);
  const names = new Set<string>();
  const lines = session.turns.map(turn => {
    const text = JSON.stringify(turn);
    for (const name of turnAttachments(text, turn.input)) names.add(name);
    return text + "\n";
  });
  const stamp = await writeDurable(path, lines.join(""));
  return { path, stamp, names };
}

async function readBody(directory: string, name: string): Promise<DextHistorySession | undefined> {
  try {
    const turns = (await readFile(join(directory, name), "utf8")).split("\n").filter((line) => line.trim())
      .flatMap((line) => {
        try { return [JSON.parse(line) as DextHistoryRecord]; }
        catch { return []; }
      });
    const first = turns[0];
    if (!first) return undefined;
    return { id: bodySessionId(name), createdAt: first.createdAt, updatedAt: turns.at(-1)!.createdAt, turns };
  } catch { return undefined; }
}

/** An index that is lost or damaged is rebuilt from the bodies, one parse per
 * conversation; that is cheap enough to beat keeping a second copy in sync. */
async function rebuildFromBodies(directory: string): Promise<HistoryIndex> {
  const sessions: Record<string, DextHistorySummary> = {};
  const order: string[] = [];
  for (const name of await readdir(directory)) {
    if (!name.endsWith(BODY_SUFFIX)) continue;
    const session = await readBody(directory, name);
    if (!session) continue;
    sessions[session.id] = historySummaryOf(session);
    order.push(session.id);
  }
  if (order.length) {
    const index = orderIndex(order, sessions);
    await writeIndexFile(directory, index);
    console.warn(`Dext rebuilt the conversation index from ${order.length} conversation body file(s).`);
    return index;
  }
  return emptyIndex();
}

/** The obsolete layout stored every Memento key as `<sha>.json`. One pass turns
 * it into bodies plus an index; the files only move once that index is durable,
 * so an interrupted migration re-runs from the same sources. */
async function migrateLegacyFiles(
  directory: string,
  names: readonly string[],
  onSkipped?: (names: readonly string[]) => void
): Promise<HistoryIndex> {
  const sessions = new Map<string, DextHistorySession>();
  const skipped: string[] = [];
  let order: string[] = [];
  let imported = false;
  for (const name of names) {
    try {
      const entry = JSON.parse(await readFile(join(directory, name), "utf8")) as { key: unknown; value: unknown };
      if (typeof entry.key !== "string" || legacyFilePath(directory, entry.key) !== join(directory, name)) {
        throw new Error("the file name does not match the key inside it");
      }
      if (entry.key === HISTORY_KEY) {
        const stored = Array.isArray(entry.value) ? entry.value as (DextHistoryRecord | DextHistorySession)[] : [];
        for (const item of stored) {
          const session = legacyHistorySession(item);
          if (typeof session.id === "string" && Array.isArray(session.turns)) sessions.set(session.id, session);
        }
      } else if (entry.key === ORDER_KEY) {
        order = Array.isArray(entry.value) ? entry.value.filter((id): id is string => typeof id === "string") : [];
      } else if (entry.key === IMPORTED_KEY) {
        imported = entry.value === true;
      } else if (entry.key.startsWith(SESSION_PREFIX)) {
        const session = entry.value as DextHistorySession;
        if (typeof session?.id !== "string" || !Array.isArray(session.turns)) throw new Error("not a conversation");
        sessions.set(session.id, session);
      }
    } catch (error) {
      // One damaged file must not fail activation: skip it, keep every other
      // conversation, and leave the file on disk for the user to inspect.
      skipped.push(name);
      console.warn(`Dext ignored an unreadable conversation history file: ${name}`, error);
    }
  }
  if (skipped.length) onSkipped?.(skipped);
  const index = orderIndex(order, Object.fromEntries([...sessions.values()].map((session) => [session.id, historySummaryOf(session)])));
  for (const session of sessions.values()) {
    const { path, stamp, names } = await writeBody(directory, compactSession(session));
    await writeDurable(path + ".attachments", JSON.stringify({ stamp, names: [...names] })).catch(() => {});
  }
  await writeIndexFile(directory, { ...index, imported });
  return { ...index, imported };
}

/** A completed backup no longer needs its raw copy, but an interrupted one does.
 * A failed cleanup must never block activation. */
async function pruneLegacyBackup(directory: string): Promise<void> {
  const backup = join(directory, "legacy-backup");
  try {
    let newest = 0;
    for (const name of await readdir(backup)) {
      newest = Math.max(newest, (await stat(join(backup, name))).mtimeMs);
    }
    if (Date.now() - newest > BACKUP_MAX_AGE_MS) await rm(backup, { recursive: true, force: true });
  } catch { /* no backup, or another window already removed it */ }
}

/** Import before exposing commands/sidebar. A completion marker makes a crash
 * between disk commit and Memento cleanup retry cleanup without resurrecting
 * deleted turns. Orphan session keys from an interrupted old migration count
 * even when its order key was never written. */
export async function openFileHistoryStore(
  directory: string, legacy: vscode.Memento,
  readLimits: () => DextHistoryLimits = () => DEFAULT_HISTORY_LIMITS,
  onSkipped?: (names: readonly string[]) => void
): Promise<DextHistoryStore> {
  const files = await HistoryFiles.open(directory, onSkipped);
  const keys = legacy.keys().filter(historyKey);
  if (keys.length && !files.imported()) {
    const backup = join(directory, "legacy-backup");
    await mkdir(backup, { recursive: true });
    // Complete every original backup before changing any source key.
    for (const key of keys) {
      const value = legacy.get(key);
      if (value !== undefined) await writeLegacyValue(legacyFilePath(backup, key), key, value);
    }
    const sessions = new Map<string, DextHistorySession>();
    const previous = legacy.get<(DextHistoryRecord | DextHistorySession)[]>(HISTORY_KEY, []);
    for (const item of previous) {
      const session = legacyHistorySession(item);
      sessions.set(session.id, session);
    }
    const indexed = legacy.get<string[]>(ORDER_KEY, []);
    const sessionKeys = [...new Set([
      ...indexed.map((id) => `${SESSION_PREFIX}${id}`), ...keys.filter((key) => key.startsWith(SESSION_PREFIX))
    ])];
    for (const key of sessionKeys) {
      const session = legacy.get<DextHistorySession>(key);
      if (session) sessions.set(session.id, session);
    }
    for (const session of sessions.values()) await files.writeTurns(compactSession(session));
    await files.markImported();
  }
  // VS Code coalesces synchronous Memento.update calls. Delete all history keys
  // in one batch, so even cleanup never sends the old history per session.
  await Promise.all(keys.map((key) => legacy.update(key, undefined)));
  await pruneLegacyBackup(directory);
  return new DextHistoryStore(files, readLimits);
}
