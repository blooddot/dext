import { syncMotion } from "./motionEngine.js";
import { measureRows } from "./motion.js";
import type { UiComponentResponse } from "../../../shared/ui/contracts/uiForm.js";
import { listItem, uiViewResultSchema, type UiDataView, type UiTable } from "../../../shared/ui/contracts/uiView.js";
import { dataRows, initialBrowseState, visibleRows, type BrowseState, type DataRow, type RowKey } from "../../../shared/ui/rendering/dataRows.js";
import { renderUiNode } from "../../../shared/ui/rendering/uiViewPresentation.js";
import { Table } from "../../../shared/ui/components/content/contentComponents.js";
import { Button, Checkbox, Label } from "../../../shared/ui/components/input/nativeControls.js";
import { NativeOption, NativeSelect } from "../../../shared/ui/components/input/formComponents.js";
import { renderTextControl } from "../../../shared/ui/components/pageControls.js";
import { Navigation } from "../../../shared/ui/components/navigation/navigationComponents.js";
import { domUiAdapter } from "./domUiAdapter.js";

type Notify = (event: NonNullable<UiComponentResponse["event"]>, value?: UiComponentResponse["value"], direction?: "asc" | "desc") => void;
const mounted = new WeakMap<HTMLElement, DataViewController>();
const restored = new WeakMap<HTMLElement, BrowseState>();

/** History HTML and output DOM hydrate locally. Only a live form can supply an event channel. */
export function registerDataViews(): void {
  if (customElements.get("dext-ui-data")) return;
  customElements.define("dext-ui-data", class extends HTMLElement {
    connectedCallback(): void {
      if (mounted.has(this) || !this.dataset.model) return;
      let model: unknown;
      try { model = JSON.parse(this.dataset.model); } catch { return; }
      const parsed = uiViewResultSchema.safeParse({ kind: "view", nodes: [model] }, { jitless: true });
      const node = parsed.data?.nodes[0];
      if (node?.type === "Table" || (node?.type === "List" && "dataSource" in node)) {
        mounted.set(this, new DataViewController(this, node));
      }
    }
  });
}

export function bindData(root: HTMLElement, node: UiDataView, notify: Notify, signal: AbortSignal): void {
  mounted.set(root, new DataViewController(root, node, (...args) => {
    if (!signal.aborted) notify(...args);
  }));
}

export function updateData(root: HTMLElement, node: UiDataView | undefined, reset: boolean): boolean {
  const controller = mounted.get(root);
  if (!controller) return false;
  controller.update(node, reset);
  return true;
}

/** Form layout is immutable over a request. Carry only local browsing state into its answer. */
export function captureBrowsing(root: HTMLElement): (target: HTMLElement) => void {
  const states = [...root.querySelectorAll<HTMLElement>("dext-ui-data")].map(element => mounted.get(element)?.snapshot());
  return target => target.querySelectorAll<HTMLElement>("dext-ui-data").forEach((element, index) => {
    const state = states[index];
    if (state) restored.set(element, state);
  });
}

function tableSettingsChanged(node: UiTable, previous: UiTable): boolean {
  function settings(table: UiTable) {
    const pagination = table.pagination?.total === undefined ? table.pagination : { pageSize: table.pagination.pageSize };
    return { ...table, motion: undefined, dataSource: undefined, rows: undefined, selectedRowKeys: undefined, pagination };
  }
  return JSON.stringify(settings(node)) !== JSON.stringify(settings(previous));
}

class DataViewController {
  private readonly adapter;
  private readonly selected = new Set<RowKey>();
  private readonly children: HTMLElement[];
  private readonly headers = new Map<string, HTMLElement>();
  private readonly results = new Map<RowKey, { element: HTMLElement; data: DataRow }>();
  private state: BrowseState;
  private rows: DataRow[] = [];
  private body!: HTMLElement;
  private status!: HTMLElement;
  private empty!: HTMLElement;
  private previous!: HTMLButtonElement;
  private next!: HTMLButtonElement;
  private nav!: HTMLElement;

  constructor(private readonly root: HTMLElement, private node: UiDataView, private readonly notify?: Notify) {
    this.adapter = domUiAdapter(root.ownerDocument);
    this.children = [...root.querySelectorAll<HTMLElement>(":scope > [data-ui=list] > li")];
    this.state = restored.get(root) ?? initialBrowseState();
    restored.delete(root);
    delete root.dataset.model;
    // A children-based list already has safe display markup. Index it once, including folded details.
    if (node.type === "List" && this.children.length) {
      this.node = { ...node, dataSource: this.children.map(child => child.textContent) };
    }
    this.update(this.node, false, true);
  }

  snapshot(): BrowseState {
    if (this.node.type === "List") {
      for (const [key, { element }] of this.results) {
        this.state.expanded.set(key, [...element.querySelectorAll("details")].map(details => details.open));
      }
    }
    return this.state;
  }

  update(node = this.node, reset = false, initial = false): void {
    if (!initial && !reset && node === this.node) return;
    const previous = this.node;
    const changed = node.type !== previous.type || (node.type === "Table" && previous.type === "Table" &&
      tableSettingsChanged(node, previous));
    this.node = node;
    if (reset || changed) {
      this.state = initialBrowseState();
      this.selected.clear();
    }
    if (initial || changed || reset) this.build();
    this.rows = dataRows(node);
    const keys = new Set(this.rows.map(row => row.key));
    for (const key of this.selected) if (!keys.has(key)) this.selected.delete(key);
    if (node.type === "Table" && node.selectedRowKeys !== undefined) {
      this.selected.clear();
      for (const key of node.selectedRowKeys) if (keys.has(key)) this.selected.add(key);
    }
    this.refresh(!initial && !reset && !changed);
    for (const key of this.state.expanded.keys()) if (!keys.has(key)) this.state.expanded.delete(key);
  }

  private build(): void {
    const { adapter, node, root, state } = this;
    const { element } = adapter;
    this.results.clear();
    this.headers.clear();
    const tools = element("div", { class: "data-tools" }, []);
    if (node.searchable || node.searchFields) {
      const input = renderTextControl(adapter, { type: "SearchInput", label: "Search", placeholder: "Search…",
        defaultValue: state.query }, { autocomplete: "off" }) as HTMLInputElement;
      if (node.pagination?.total !== undefined) input.maxLength = 2000;
      input.oninput = event => {
        if (!(event instanceof InputEvent && event.isComposing)) this.search(input.value);
      };
      input.addEventListener("compositionend", () => this.search(input.value));
      input.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === "Enter") event.preventDefault();
        if (event.key === "Escape") {
          event.preventDefault();
          input.value = "";
          this.search("");
        }
      };
      tools.append(input);
    }
    const option = (title: string, selected: boolean) => NativeOption(adapter, title, selected);
    for (const filter of node.filters ?? []) {
      const values = state.filters.get(filter.field);
      const select = NativeSelect(adapter, { "aria-label": filter.label, multiple: !!filter.multiple }, [
        option("All", !values?.size), ...filter.options.map(item => option(item.label, !!values?.has(item.value)))
      ]) as HTMLSelectElement;
      select.onchange = () => {
        const all = select.options[0]!;
        if (all.selected && state.filters.get(filter.field)?.size) select.selectedIndex = 0;
        else if (select.selectedOptions.length > 1) all.selected = false;
        const selected = [...select.selectedOptions].flatMap(choice => choice.index ? [filter.options[choice.index - 1]!.value] : []);
        if (!selected.length) all.selected = true;
        state.filters.set(filter.field, new Set(selected));
        this.requestPage(1);
      };
      tools.append(Label(adapter, {}, [filter.label, select]));
    }
    if (node.type === "List" && node.sortOptions?.length) {
      const sorts = node.sortOptions.flatMap(({ label, field }) =>
        (["asc", "desc"] as const).map(direction => ({ field, direction, title: label + (direction === "asc" ? " ↑" : " ↓") })));
      const select = NativeSelect(adapter, { "aria-label": "Sort" }, [option("Original order", !state.sort),
        ...sorts.map(item => option(item.title, state.sort?.field === item.field && item.direction === state.sort.direction))
      ]) as HTMLSelectElement;
      select.onchange = () => {
        const sort = sorts[select.selectedIndex - 1];
        if (sort) state.sort = sort;
        else delete state.sort;
        this.requestPage(1);
      };
      tools.append(select);
    }
    const content = node.type === "Table" ? Table(adapter, node, { live: true }) :
      element(node.ordered ? "ol" : "ul", { "data-ui": "list" }, []);
    this.body = content.querySelector("tbody") ?? content;
    if (node.type === "Table") {
      const header = content.querySelector("thead tr")!;
      const headers = header.querySelectorAll("th");
      node.columns.forEach((column, index) => {
        if (typeof column === "string" || !column.sortable) return;
        const th = headers[index]!;
        this.headers.set(column.key, th);
        const sort = Button(adapter, {}, [column.title]);
        sort.onclick = () => {
          const direction = state.sort?.field === column.key && state.sort.direction === "asc" ? "desc" : "asc";
          state.sort = { field: column.key, direction };
          this.requestPage(1);
          if (node.pagination?.total === undefined) this.notify?.("sort", column.key, direction);
        };
        th.replaceChildren(sort);
      });
      if (this.notify && node.selectable) header.prepend(element("th", { scope: "col", "aria-label": "Selection" }, []));
    }
    this.empty = element("div", { "data-ui": "empty", role: "status" }, []);
    this.previous = Button(adapter, { "aria-label": "Previous page" }, ["‹"]) as HTMLButtonElement;
    this.next = Button(adapter, { "aria-label": "Next page" }, ["›"]) as HTMLButtonElement;
    this.status = element("span", { "aria-live": "polite" }, []);
    this.nav = Navigation(adapter, node.label ?? "Results", {}, node.pagination ? [this.previous, this.status, this.next] : [this.status]);
    for (const button of [this.previous, this.next]) button.onclick = () => {

      this.requestPage(state.page + (button === this.previous ? -1 : 1));
      if (button.disabled) (button === this.previous ? this.next : this.previous).focus();
      if (node.type === "Table" && node.pagination?.total === undefined) this.notify?.("pageChange", state.page);
    };
    root.replaceChildren(...(tools.childElementCount ? [tools] : []), content, this.empty, ...(node.pagination || tools.childElementCount ? [this.nav] : []));
  }

  private requestPage(page: number): void {
    const pagination = this.node.pagination;
    if (pagination?.total !== undefined && this.notify) {
      const { query, filters, sort } = this.state;
      this.notify("queryChange", {
        page, pageSize: pagination.pageSize, search: query,
        filters: [...filters].flatMap(([field, values]) => values.size ? [{ field, values: [...values] }] : []),
        ...(sort && { sort })
      });
      return;
    }
    this.state.page = page;
    this.refresh();
  }

  private search(value: string): void {
    if (value === this.state.query) return;
    this.state.query = value;
    this.requestPage(1);
  }

  private refresh(animate = true): void {
    const { node, rows, body, state } = this;
    const remote = node.pagination?.total !== undefined;
    const { items, page, pages, count, start } = visibleRows(rows, state, node.pagination?.pageSize ?? Math.max(1, rows.length), node.pagination);
    const motion = node.motion !== "none" && !!node.rowKey;
    syncMotion(this.root, node.type, node.motion);
    this.root.toggleAttribute("data-row-motion", motion);
    const play = motion && animate ? measureRows(this.root, this.results, items.length) : undefined;
    state.page = page;
    this.previous.disabled = page <= 1;
    this.next.disabled = page >= pages;
    this.previous.hidden = this.next.hidden = pages <= 1;
    // Keep the match count when filtering, including an empty result. A single page needs no navigation.
    const filtered = state.query.trim() !== "" || [...state.filters.values()].some(values => values.size);
    this.nav.hidden = pages <= 1 && !filtered;
    this.status.textContent = (remote ? String(count) : count + " of " + rows.length) + (pages > 1 ? " · " + page + " / " + pages : "");
    this.empty.hidden = !!count;
    this.empty.textContent = rows.length ? "No matching results" : "No results";
    body.hidden = !count;
    if (body instanceof HTMLOListElement) body.start = start + 1;
    for (const [field, th] of this.headers) {
      if (state.sort?.field === field) th.setAttribute("aria-sort", state.sort.direction === "asc" ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    }
    this.snapshot();
    const visible = new Set(items.map(row => row.key));
    for (const [key, entry] of this.results) {
      if (!visible.has(key)) {
        entry.element.remove();
        this.results.delete(key);
      }
    }
    items.forEach((row, index) => {
      const existing = this.results.get(row.key);
      if (!existing || (row !== existing.data && (JSON.stringify(row.record) !== JSON.stringify(existing.data.record) ||
          JSON.stringify(row.cells) !== JSON.stringify(existing.data.cells)))) {
        const element = this.render(row);
        existing?.element.replaceWith(element);
        this.results.set(row.key, { element, data: row });
      } else existing.data = row;
      const element = this.results.get(row.key)!.element;
      const current = body.children[index];
      if (current !== element) body.insertBefore(element, current ?? null);
    });
    play?.();
    if (node.type === "Table" && node.selectable) {
      for (const [key, row] of this.results) {
        const box = row.element.querySelector<HTMLInputElement>('input[type="checkbox"]');
        if (box) box.checked = this.selected.has(key);
      }
    }
  }

  private render(row: DataRow): HTMLElement {
    const { adapter, node, notify, selected } = this;
    const { key } = row;
    if (node.type === "List") {
      const item = this.children[Number(key)] ?? adapter.element("li", {}, [
        renderUiNode(adapter, listItem(node, row.record))
      ]);
      const open = this.state.expanded.get(key);
      if (open) item.querySelectorAll("details").forEach((details, i) => { details.open = open[i] ?? details.open; });
      return item;
    }
    const cells = row.cells.map(value => adapter.element("td", {}, [String(value)]));
    if (notify && node.selectable) {
      const checkbox = Checkbox(adapter, { checked: selected.has(key), "aria-label": "Select " + key }) as HTMLInputElement;
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(key);
        else selected.delete(key);
        notify("selectionChange", [...selected]);
      };
      cells.unshift(adapter.element("td", {}, [checkbox]));
    }
    const tr = adapter.element("tr", { "data-row": String(key) }, cells);
    if (notify && node.id) {
      tr.tabIndex = 0;
      tr.onclick = event => { if (!(event.target instanceof HTMLInputElement)) notify("rowClick", key); };
      tr.onkeydown = event => {
        if (event.key === "Enter" && event.target === tr) {
          event.preventDefault();
          notify("rowClick", key);
        }
      };
    }
    return tr;
  }
}
