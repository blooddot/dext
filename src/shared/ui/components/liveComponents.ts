import { motionSchema } from "../contracts/uiMotion.js";
import { z } from "zod";
import { uiActionMenu, uiButton, uiTreeLimits, type UiSlot, type TabPanel } from "../contracts/uiComposition.js";
import { uiComponentResponseSchema, UI_LIMITS, type UiFormDefinition } from "../contracts/uiForm.js";
import { actionPatch, updateUiAction, type UiComponentEvent } from "../contracts/uiLive.js";
import { dataList, layoutChild, table, tableKeys, groupSchemas, tabsSchema, uiDisplaySchemas, type UiDataQuery, type UiDataView, type UiNode } from "../contracts/uiView.js";

export type LayoutNode = UiSlot | UiNode | TabPanel<{ type: "Field"; name: string }>;

/** Visit only component edges, never table rows, options or canvas shapes. */
export function* layoutNodes(nodes: LayoutNode[]): Generator<LayoutNode> {
  for (const node of nodes) {
    yield node;
    if ("children" in node) yield* layoutNodes(node.children);
  }
}

/** Only ancestors of the patched node need copies. Keep large sibling tables and drawings shared. */
function copyPath<T extends LayoutNode>(nodes: T[], id: string): { nodes: T[]; target: LayoutNode } | undefined {
  for (const [index, node] of nodes.entries()) {
    if ("id" in node && node.id === id) {
      const target = { ...node };
      const copy = nodes.slice();
      copy[index] = target;
      return { nodes: copy, target };
    }
    if ("children" in node) {
      const child = copyPath<LayoutNode>(node.children, id);
      if (child) {
        const copy = nodes.slice();
        copy[index] = { ...node, children: child.nodes };
        return { nodes: copy, target: child.target };
      }
    }
  }
  return undefined;
}

const tabs = tabsSchema(z.looseObject({ value: z.string().optional() }));
const groups = groupSchemas(z.array(z.unknown()), true);
const disclosure = groups.find(schema => schema.shape.type.value === "Disclosure")!;
const pages = groups.find(schema => schema.shape.type.value === "Pagination")!;
const pageContent = z.array(layoutChild);

function validDataQuery(node: UiDataView, query: UiDataQuery): boolean {
  const page = node.pagination;
  if (page?.total === undefined || page.pageSize !== query.pageSize ||
      query.page > Math.max(1, Math.ceil(page.total / page.pageSize))) return false;
  if (query.search && !(node.searchable || node.searchFields)) return false;
  if (query.sort) {
    const field = query.sort.field;
    const sortable = node.type === "Table"
      ? node.columns.some(column => typeof column !== "string" && column.sortable && column.key === field)
      : node.sortOptions?.some(option => option.field === field);
    if (!sortable) return false;
  }
  const active = new Set<string>();
  for (const { field, values } of query.filters) {
    const filter = node.filters?.find(option => option.field === field);
    if (!filter || active.has(field) || (!filter.multiple && values.length > 1) ||
        new Set(values).size !== values.length || !values.every(value => filter.options.some(option => option.value === value))) return false;
    active.add(field);
  }
  return true;
}

export function componentEvent(form: UiFormDefinition, input: unknown): UiComponentEvent {
  const { id, value, event, direction } = uiComponentResponseSchema.parse(input, { jitless: true });
  for (const node of layoutNodes(form.layout ?? [])) {
    if (event || direction) {
      if (!("id" in node) || node.id !== id || !event || (direction && event !== "sort")) continue;
      if ((node.type === "Table" || node.type === "List") && "dataSource" in node &&
          event === "queryChange" && value && typeof value === "object" && !Array.isArray(value) &&
          validDataQuery(node, value)) {
        return { type: event, component: node.type, id, value };
      }
      if (node.type === "Table") {
        const component = node.type;
        if (event === "sort" && node.pagination?.total === undefined && direction && typeof value === "string" &&
            node.columns.some(column => typeof column !== "string" && column.sortable && column.key === value)) {
          return { type: event, component, id, value, direction };
        }
        const keys = new Set(tableKeys(node));
        if (event === "rowClick" && (typeof value === "string" || typeof value === "number") && keys.has(value))
          return { type: event, component, id, value };
        if (event === "selectionChange" && node.selectable && Array.isArray(value) &&
            new Set(value).size === value.length && value.every(key => keys.has(key))) {
          const retained = node.pagination?.total !== undefined
            ? node.selectedRowKeys?.filter(key => !keys.has(key)) ?? [] : [];
          return { type: event, component, id, value: [...retained, ...value] };
        }
        if (event === "pageChange" && node.pagination && node.pagination.total === undefined && typeof value === "number" && Number.isInteger(value) &&
            value >= 1 && value <= Math.ceil(keys.size / node.pagination.pageSize)) return { type: event, component, id, value };
      }
      if (event === "select" && typeof value === "string" &&
          ((node.type === "Tree" && node.selectable && value === node.title) ||
           (node.type === "FileTree" && node.selectable && node.paths.includes(value)))) {
        return { type: event, component: node.type, id, value };
      }
      if (node.type === "Tree" && event === "expand" && typeof value === "boolean")
        return { type: event, component: node.type, id, value };
      if (node.type === "Menu" && event === "action" && typeof value === "string" &&
          node.items.some(item => item.action === value && !item.disabled))
        return { type: event, component: node.type, id, action: value };
      if (node.type === "Image" && node.preview && event === "preview" && value === undefined)
        return { type: event, component: node.type, id };
      if (node.type === "Video" && (event === "play" || event === "pause" || event === "ended") && value === undefined)
        return { type: event, component: node.type, id };
      break;
    }
    if (node.type === "Button" && node.intent === "action" && (node.id ?? node.action) === id && value === undefined &&
        !node.disabled && !node.loading) {
      return { type: "click", component: "Button", id, action: node.action };
    }
    if (node.type === "Tabs" && node.id === id && typeof value === "string" &&
        node.children.some((tab, index) => (tab.value ?? String(index)) === value)) {
      return { type: "change", component: "Tabs", id, value };
    }
    if (node.type === "Pagination" && node.id === id && typeof value === "number" &&
        Number.isInteger(value) && value > 0 && value <= Math.ceil((node.total ?? node.children.length) / (node.pageSize ?? 10))) {
      return { type: "change", component: "Pagination", id, value };
    }
  }
  throw new Error("Invalid component event target or value.");
}

export function checkComponentSize(form: UiFormDefinition, fieldUpdates: unknown): void {
  if (new TextEncoder().encode(JSON.stringify({ form, fieldUpdates })).length > UI_LIMITS.bytes) {
    throw new Error("UI interaction exceeds the size limit.");
  }
}

/** Keep the original tree for reset. Revalidate merged props with the construction schema. */
export function patchComponent(form: UiFormDefinition, id: string, patch: Record<string, unknown>): UiFormDefinition {
  const replacingPage = Object.hasOwn(patch ?? {}, "children");
  validatePatch(id, patch, replacingPage);
  if (replacingPage) {
    const path = copyPath(form.layout ?? [], id);
    const node = path?.target;
    if (!path || node?.type !== "Pagination" || node.total === undefined) throw new Error("Invalid component update.");
    if (Object.keys(patch).some(key => key !== "value" && key !== "children" && key !== "total" && key !== "motion") || patch.value === undefined) {
      throw new Error("Update the page value and children together.");
    }
    Object.assign(node, patch);
    const footer = form.actions.filter(action => !action.inline).map(action => ({ id: action.componentId }));
    uiTreeLimits.parse({ id: form.componentId, children: path.nodes, footer }, { jitless: true });
    pages.parse(node, { jitless: true });
    node.children = pageContent.parse(node.children, { jitless: true });
    return { ...form, layout: path.nodes };
  }
  const action = form.actions.find(item => item.componentId === id);
  if (action) return updateUiAction(form, action.id, patch);
  if (form.cancelButton?.id === id) {
    const props = actionPatch.parse(patch, { jitless: true });
    const cancelButton = { ...form.cancelButton, ...props, label: props.label ?? form.cancelButton.label };
    return { ...form, cancelButton, cancel_label: cancelButton.label };
  }
  return { ...form, layout: patchLayout(form.layout ?? [], id, patch) };
}

function validatePatch(id: string, patch: Record<string, unknown>, allowChildren = false): void {
  if (!id || !patch || typeof patch !== "object" || Array.isArray(patch) ||
      !Object.keys(patch).length || (!allowChildren && Object.hasOwn(patch, "children")) ||
      ["id", "type", "action", "intent", "requires", "__proto__"].some(key => Object.hasOwn(patch, key))) {
    throw new Error("Invalid component update.");
  }
}

/** A saved output may have duplicate ids. Only an unambiguous target can be updated. */
export function patchDisplay(nodes: UiNode[], id: string, patch: Record<string, unknown>): UiNode[] {
  validatePatch(id, patch);
  let found = false;
  for (const node of layoutNodes(nodes)) {
    if (!("id" in node) || node.id !== id) continue;
    if (found) throw new Error("Ambiguous UI component: " + id);
    found = true;
  }
  return patchLayout(nodes, id, patch);
}

function patchLayout<T extends LayoutNode>(nodes: T[], id: string, patch: Record<string, unknown>): T[] {
  const path = copyPath(nodes, id);
  if (!path) throw new Error("Unknown UI component: " + id);
  const { nodes: layout, target: node } = path;
  if (node.type === "Field") throw new Error("Use the field update channel.");
  if (node.type === "Tabs" || node.type === "Pagination" || node.type === "Tree" ||
      node.type === "Disclosure" || ((node.type === "List" || node.type === "Table") && "dataSource" in node)) {
    const { motion, ...rest } = patch;
    if (motion !== undefined) {
      Object.assign(node, { motion: motionSchema(node.type).parse(motion, { jitless: true }) });
      if (!Object.keys(rest).length) return layout;
      patch = rest;
    }
  }
  if (node.type === "Button") {
    const props = actionPatch.parse(patch, { jitless: true });
    Object.assign(node, uiButton.parse({ ...node, ...props }, { jitless: true }));
  } else if (node.type === "Tabs" || node.type === "Pagination") {
    if (Object.keys(patch).length !== 1 || patch.value === undefined) throw new Error("Expected a navigation value.");
    if (node.type === "Pagination" && node.total !== undefined) {
      throw new Error("Update the page value and children together.");
    }
    delete node.defaultValue;
    if (node.type === "Tabs") delete node.selected;
    Object.assign(node, patch);
    (node.type === "Tabs" ? tabs : pages).parse(node, { jitless: true });
  } else if (node.type === "Disclosure") {
    if (Object.keys(patch).some(key => key !== "open" && key !== "meta" && key !== "title"))
      throw new Error("Invalid disclosure update.");
    disclosure.parse({ ...node, ...patch }, { jitless: true });
    Object.assign(node, patch);
  } else if (node.type === "Tree") {
    if (Object.keys(patch).length !== 1 || typeof patch.open !== "boolean") throw new Error("Expected a tree open state.");
    node.open = patch.open;
  } else if (node.type === "Menu") {
    Object.assign(node, uiActionMenu.parse({ ...node, ...patch }, { jitless: true }));
  } else if ((node.type === "Table" || node.type === "List") && "dataSource" in node && node.pagination?.total !== undefined) {
    const allowed = node.type === "Table" ? ["dataSource", "pagination", "selectedRowKeys"] : ["dataSource", "pagination"];
    if (Object.keys(patch).some(key => !allowed.includes(key))) throw new Error("Invalid data page update.");
    if (Object.hasOwn(patch, "pagination") && !Array.isArray(patch.dataSource)) {
      throw new Error("Update pagination and dataSource together.");
    }
    const next = { ...node, ...patch };
    const schema = node.type === "List" ? dataList : table;
    const parsed = schema.parse(next, { jitless: true });
    if (parsed.pagination?.total === undefined) throw new Error("Expected on-demand pagination.");
    Object.assign(node, parsed);
  } else if (node.type === "List" && "dataSource" in node) {
    if (Object.keys(patch).length !== 1 || !Array.isArray(patch.dataSource)) throw new Error("Expected List dataSource.");
    Object.assign(node, dataList.parse({ ...node, ...patch }, { jitless: true }));
  } else if ("children" in node) {
    throw new Error("Cannot replace a component container.");
  } else {
    const schema = uiDisplaySchemas.find(item => item.shape.type.value === node.type)!;
    Object.assign(node, schema.parse({ ...node, ...patch }, { jitless: true }));
  }
  return layout;
}
