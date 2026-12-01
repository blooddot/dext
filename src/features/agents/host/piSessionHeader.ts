import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

/** A session header is one short JSON line; a larger first line means this is
 * not a header we understand, and reading further would load session content. */
const MAX_HEADER_BYTES = 64 * 1024;

/** Reads the workspace recorded on the first line of a Pi session file without
 * loading the session itself, which can reach hundreds of megabytes. Anything
 * unreadable or unexpected returns `undefined` so the caller keeps Pi's own
 * behavior instead of guessing why a session cannot be resumed. */
export async function piSessionCwd(path: string): Promise<string | undefined> {
  const line = await firstLine(path);
  if (!line) return undefined;
  try {
    const header: unknown = JSON.parse(line);
    if (!header || typeof header !== "object" || Array.isArray(header)) return undefined;
    const cwd = (header as { cwd?: unknown }).cwd;
    return typeof cwd === "string" && cwd.trim() ? cwd : undefined;
  } catch { return undefined; }
}

export async function validatePiSessionCwd(path: string, expected?: string): Promise<void> {
  const cwd = await piSessionCwd(path);
  if (!cwd) return;
  const exists = await stat(cwd).then((entry) => entry.isDirectory(), (error: NodeJS.ErrnoException) =>
    error.code === "ENOENT" || error.code === "ENOTDIR" ? false : undefined);
  if (exists === false) {
    throw new Error(`The workspace recorded by this Pi session no longer exists (${cwd}), so the session cannot be resumed. It was moved or deleted. Start a new conversation, or start again in the new location.`);
  }
  if (expected && (!isAbsolute(cwd) || relative(await realpath(cwd), await realpath(expected)))) {
    throw new Error(`This Pi session recorded "${cwd}", which does not match its conversation worktree "${expected}". Start a new conversation in that worktree.`);
  }
}

async function firstLine(path: string): Promise<string | undefined> {
  let handle;
  try { handle = await open(path, "r"); } catch { return undefined; }
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < MAX_HEADER_BYTES) {
      const chunk = Buffer.alloc(Math.min(8192, MAX_HEADER_BYTES - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) return chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
      const newline = chunk.subarray(0, bytesRead).indexOf(10);
      if (newline !== -1) { chunks.push(chunk.subarray(0, newline)); return Buffer.concat(chunks).toString("utf8"); }
      chunks.push(chunk.subarray(0, bytesRead)); total += bytesRead;
    }
    // No newline within the cap: this is not a header we can trust.
    return undefined;
  } catch { return undefined; }
  finally { await handle.close().catch(() => {}); }
}
