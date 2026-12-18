import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Keep Markdown out of process arguments and preserve newlines through batch launchers. */
export async function nativeRuleFile(text: string): Promise<{ path: string; dispose(): Promise<void> }> {
  const path = join(tmpdir(), `dext-rules-${randomUUID()}.md`);
  await writeFile(path, text, { flag: "wx", mode: 0o600 });
  return { path, dispose: () => rm(path, { force: true, maxRetries: 3 }) };
}
