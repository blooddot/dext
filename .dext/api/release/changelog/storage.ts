/// <reference types="node" />
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { describeError } from './shared/values.ts';

export const CHANGELOG_PATH = 'CHANGELOG.md';

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function writeChangelog(text: string): Promise<void> {
  const directory = path.dirname(CHANGELOG_PATH);
  const temporary = path.join(directory, `.${path.basename(CHANGELOG_PATH)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, 'utf8');
    await rename(temporary, CHANGELOG_PATH);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

export async function persist(text: string, problems: string[]): Promise<boolean> {
  try {
    await writeChangelog(text);
    return true;
  } catch (error) {
    problems.push(`写入 CHANGELOG.md 失败：${describeError(error)}`);
    return false;
  }
}
