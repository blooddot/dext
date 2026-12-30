import { join } from "node:path";
import { lstat, readFile } from "node:fs/promises";
import { contentHash } from "../../../platform/node/hash.js";
import { insideRealRoot } from "../../../platform/node/localPath.js";
import { execute } from "../../../platform/vscode/terminalHost.js";
import { isSkillPackId } from "../domain/skillPack.js";

export async function inspectScript(root: string, id: string, action: "install" | "update") {
  if (!isSkillPackId(id) || !["install", "update"].includes(action)) throw new Error("Invalid pack script.");
  const dir = join(root, "skill-packs", id);
  const file = join(dir, action + ".mjs");
  if (!await insideRealRoot(root, file) || !(await lstat(dir)).isDirectory() || !(await lstat(file)).isFile()) {
    throw new Error("Select a regular script inside the installed pack.");
  }
  return { file, hash: contentHash(await readFile(file)) };
}

export async function runScript(file: string, cwd: string, signal?: AbortSignal) {
  let verified = true;
  const result = await execute("node", cwd, 180_000, {}, { args: [file], ...(signal && { signal }), onUnverified() { verified = false; } });
  const output = (result.stdout + "\n" + result.stderr).trim();
  const status = !verified ? "unverified" : signal?.aborted ? "cancelled" :
    result.status === "timed_out" ? "timeout" : result.status === "succeeded" ? "succeeded" : "failed";
  return { status, output: output.length > 8000 ? "… [truncated]\n" + output.slice(-8000) : output } as const;
}
