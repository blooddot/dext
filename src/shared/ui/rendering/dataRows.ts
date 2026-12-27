import { tableKeys, tableRows, type UiDataView } from "../contracts/uiView.js";

export type RowKey = string | number;
type Value = string | number | boolean;

export interface DataRow {
  key: RowKey;
  record: Record<string, Value> | string;
  cells: Value[];
  search: string[];
}

export interface BrowseState {
  query: string;
  filters: Map<string, Set<Value>>;
  sort?: { field: string; direction: "asc" | "desc" };
  page: number;
  expanded: Map<RowKey, boolean[]>;
}

export function initialBrowseState(): BrowseState {
  return { query: "", filters: new Map(), page: 1, expanded: new Map() };
}

/** Normalize once per data revision. Search never reads rendered HTML or reparses Markdown. */
export function dataRows(node: UiDataView): DataRow[] {
  const cells = node.type === "Table" ? tableRows(node) : undefined;
  const keys = node.type === "Table" ? tableKeys(node) : undefined;
  return (node.dataSource ?? cells!).map((item, index) => {
    const record = Array.isArray(item) ? "" : item;
    const fields = typeof record === "string" ? cells?.[index] ?? [record] :
      node.searchFields?.map(name => record[name]!) ?? cells?.[index] ?? Object.values(record);
    return {
      key: keys?.[index] ?? (typeof record === "string" ? index : record[node.rowKey!] as RowKey),
      record, cells: cells?.[index] ?? [], search: fields.map(value => String(value).toLowerCase())
    };
  });
}

export function visibleRows(rows: DataRow[], state: BrowseState, size: number, pagination?: UiDataView["pagination"]) {
  if (pagination?.total !== undefined) {
    const page = pagination.value ?? 1;
    return { page, pages: Math.ceil(pagination.total / size), count: pagination.total,
      start: (page - 1) * size, items: rows };
  }
  const term = state.query.trim().toLowerCase();
  const matches = rows.filter(row => {
    if (term && !row.search.some(value => value.includes(term))) return false;
    for (const [field, values] of state.filters) {
      if (values.size && (typeof row.record === "string" || !values.has(row.record[field]!))) return false;
    }
    return true;
  });
  if (state.sort) {
    const { field, direction } = state.sort;
    matches.sort((a, b) => {
      if (typeof a.record === "string" || typeof b.record === "string") return 0;
      const left = a.record[field];
      const right = b.record[field];
      const diff = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
      return direction === "asc" ? diff : -diff;
    });
  }
  const pages = Math.ceil(matches.length / size);
  const page = Math.max(1, Math.min(state.page, pages));
  const start = (page - 1) * size;
  return { page, pages, count: matches.length, start, items: matches.slice(start, start + size) };
}
