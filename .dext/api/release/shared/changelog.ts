const VERSION_HEADING = /^##\s+(.+?)\s*$/u;
const VERSION_IN_HEADING = /^v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(?=$|[\s(])/u;

export interface VersionHeading {
  version: string;
  line: number;
  endLine: number;
  text: string;
}

export function versionHeadings(text: string): VersionHeading[] {
  const lines = text.split(/\r?\n/u);
  const headings: VersionHeading[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const heading = VERSION_HEADING.exec(lines[index] ?? '');
    if (heading === null) continue;
    const version = versionFromHeading(heading[1] ?? '');
    if (version === '') continue;
    const end = sectionEnd(lines, index);
    headings.push({ version, line: index + 1, endLine: end, text: lines.slice(index, end).join('\n') });
  }
  return headings;
}

function versionFromHeading(heading: string): string {
  const match = VERSION_IN_HEADING.exec(heading.trim());
  return match === null ? '' : (match[1] ?? '');
}

function sectionEnd(lines: string[], start: number): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (/^#{1,2}\s+/u.test(line)) return index;
  }
  return lines.length;
}
