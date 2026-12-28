export function asRecord(value: unknown): Record<string, unknown> {
  const usable = typeof value === 'object' && value !== null && !Array.isArray(value);
  return usable ? (value as Record<string, unknown>) : {};
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
