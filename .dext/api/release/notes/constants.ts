// 结构由 .dext/templates/release/notes.md 决定，模型只填字段，代码不拼 markdown。
export const PACKAGE_PATH = 'package.json';
export const CHANGELOG_PATH = 'CHANGELOG.md';
export const NOTES_DIR = 'docs/releases';
export const NOTES_TEMPLATE = '.dext/templates/release/notes.md';
export const RULES = ['release/notes.md'];
export const GIT_TIMEOUT_MS = 60_000;
export const STAT_CHAR_LIMIT = 20_000;
export const PATCH_CHAR_LIMIT = 120_000;
/** terminal 只给 256 KiB，超预算的 patch 会被从中间截断；此时改用同样体积很小的 commit 列表。 */
export const LARGE_CHANGE_LINES = 2_000;
export const SECTION_CHAR_LIMIT = 24_000;
export const CHURN = /(\d+) (?:insertion|deletion)s?\([+-]\)/gu;
export const PLACEHOLDER_LEFT = /\{\{[^}]+\}\}/u;
export const SAFE_SINCE = /^[A-Za-z0-9._/@{}~^+-]+$/u;
export const ANSI = /\u001b\[[0-9;]*[a-z]/giu;
export const VERSION_HEADING = /^##\s+(.+?)\s*$/u;
export const VERSION_IN_HEADING = /^v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(?=$|[\s(])/u;
