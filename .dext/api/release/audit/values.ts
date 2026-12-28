export function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function asObject(value: unknown): Record<string, unknown> {
  const object = typeof value === "object" && value !== null && Array.isArray(value) === false;
  return object ? (value as Record<string, unknown>) : {};
}

export function lineOf(text: string, pattern: RegExp): number {
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    if (pattern.test(lines[index] ?? "")) return index + 1;
  }
  return 1;
}
