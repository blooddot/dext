import type { UiComponentResponse } from "../../../shared/ui/contracts/uiForm.js";
import { tableKeys, tableRows, type UiTable } from "../../../shared/ui/contracts/uiView.js";
import { Button, Checkbox } from "../../../shared/ui/components/input/nativeControls.js";
import { Navigation } from "../../../shared/ui/components/navigation/navigationComponents.js";
import { domUiAdapter } from "./domUiAdapter.js";

type RowKey = string | number;
type Notify = (event: NonNullable<UiComponentResponse["event"]>, value?: UiComponentResponse["value"], direction?: "asc" | "desc") => void;

/** Only the visible page needs row elements. Sorting never changes row identity. */
export function bindTable(root: HTMLElement, node: UiTable, notify: Notify, signal: AbortSignal): void {
  const adapter = domUiAdapter(root.ownerDocument);
  const rows = tableRows(node);
  const keys = tableKeys(node);
  const order = rows.map((_, index) => index);
  const selected = new Set<RowKey>();
  const body = root.querySelector("tbody")!;
  const header = root.querySelector("thead tr")!;
  const size = node.pagination?.pageSize ?? 500;
  const pages = Math.ceil(rows.length / size);
  let page = 1;
  const previous = Button(adapter, { "aria-label": "Previous page" }, ["‹"]) as HTMLButtonElement;
  const next = Button(adapter, { "aria-label": "Next page" }, ["›"]) as HTMLButtonElement;
  const status = adapter.element("span", { "aria-live": "polite" }, []);
  function refresh(): void {
    previous.disabled = page <= 1;
    next.disabled = page >= pages;
    status.textContent = page + " / " + pages;
    const start = (page - 1) * size;
    body.replaceChildren(...order.slice(start, start + size).map(index => {
      const cells = rows[index]!.map(cell => adapter.element("td", {}, [String(cell)]));
      const key = keys[index]!;
      if (node.selectable) {
        const checkbox = Checkbox(adapter, { checked: selected.has(key), "aria-label": "Select " + key });
        cells.unshift(adapter.element("td", {}, [checkbox]));
      }
      return adapter.element("tr", { "data-row": String(index), ...(node.id && { tabindex: "0" }) }, cells);
    }));
  }
  body.addEventListener("change", event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const key = keys[Number(input.closest("tr")!.dataset.row)]!;
    if (input.checked) selected.add(key);
    else selected.delete(key);
    notify("selectionChange", [...selected]);
  }, { signal });
  const click = (event: Event): void => {
    if (!(event.target instanceof HTMLElement) || event.target instanceof HTMLInputElement) return;
    const row = event.target.closest("tr");
    if (row) notify("rowClick", keys[Number(row.dataset.row)]);
  };
  if (node.id) {
    body.addEventListener("click", click, { signal });
    body.addEventListener("keydown", event => {
      if (event.key === "Enter" && event.target instanceof HTMLTableRowElement) {
        event.preventDefault();
        click(event);
      }
    }, { signal });
  }
  const headers = header.querySelectorAll("th");
  node.columns.forEach((column, index) => {
    if (typeof column === "string" || !column.sortable) return;
    const th = headers[index]!;
    const sort = Button(adapter, {}, [column.title]);
    th.replaceChildren(sort);
    sort.addEventListener("click", () => {
      const asc = th.getAttribute("aria-sort") !== "ascending";
      headers.forEach(header => header.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", asc ? "ascending" : "descending");
      order.sort((a, b) => {
        const left = rows[a]![index]!;
        const right = rows[b]![index]!;
        const diff = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
        return (asc ? diff : -diff) || a - b;
      });
      page = 1;
      refresh();
      notify("sort", column.key, asc ? "asc" : "desc");
    }, { signal });
  });
  if (node.selectable) header.prepend(adapter.element("th", { scope: "col", "aria-label": "Selection" }, []));
  if (pages > 1) {
    root.append(Navigation(adapter, node.label, {}, [previous, status, next]));
    for (const button of [previous, next]) button.addEventListener("click", () => {
      page += button === previous ? -1 : 1;
      refresh();
      if (button.disabled) (button === previous ? next : previous).focus();
      notify("pageChange", page);
    }, { signal });
  }
  refresh();
}
