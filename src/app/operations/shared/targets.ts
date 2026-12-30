import type { InvocationValue } from "../../../shared/contracts/types.js";

export function targets<T extends { id: string }>(items: T[], ids: InvocationValue | undefined): T[] {
  if (ids === undefined) return items;
  const selected = new Set(Array.isArray(ids) ? ids : [ids]);
  return items.filter(item => selected.has(item.id));
}

export function pageNumber(value: InvocationValue | undefined, fallback: number, min = 1) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw new Error("Invalid page or limit.");
  return value;
}
