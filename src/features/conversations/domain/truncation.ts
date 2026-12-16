/** Marks where a value was cut. A command's conclusion matters as much as its
 * start, so both ends are kept. */
export const TRUNCATION_MARKER = "\n... output truncated ...\n";

/** The marker shares the preview budget with the first and last characters. */
export function truncateMiddle(value: string, maxLength: number, marker = TRUNCATION_MARKER): string {
  if (value.length <= maxLength) return value;
  if (marker.length > maxLength) marker = "…";
  const remaining = maxLength - marker.length;
  return value.slice(0, Math.ceil(remaining / 2)) + marker + value.slice(value.length - Math.floor(remaining / 2));
}
