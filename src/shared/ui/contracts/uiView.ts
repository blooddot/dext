import type { Arrangement } from "./motionSpec.js";
import { motionSchema } from "./uiMotion.js";
import { z } from "zod";
import serializationLimits from "../../contracts/dextSerializationLimits.json";

export const UI_VIEW_MAX_DEPTH = 32;
export const UI_VIEW_MAX_NODES = serializationLimits.uiRenderMaxNodes;
export const UI_VIEW_MAX_BYTES = serializationLimits.uiRenderMaxBytes;
export const UI_VIEW_STATUSES = ["pending", "in_progress", "completed", "skipped", "failed", "paused", "waiting", "blocked"] as const;
export const UI_VIEW_TONES = ["normal", "muted", "info", "warning", "error", "success"] as const;
export const UI_VIEW_GAPS = ["sm", "md", "lg"] as const;
export const UI_VIEW_LAYOUT_DEFAULTS = { Stack: { gap: "md" }, Inline: { gap: "sm", wrap: true } } as const;
export const UI_VIEW_ICONS = [
  "check", "terminal", "diff", "file-media", "circle-small-filled", "chevron-right",
  "checklist", "debug-pause", "circle-large-outline", "info", "warning", "error", "globe", "plug", "fold"
] as const;

export const uiId = z.string().min(1).max(128).refine(value => value.trim() === value, "Invalid component id.").optional();
const status = z.enum(UI_VIEW_STATUSES).optional();
const tone = z.enum(UI_VIEW_TONES).optional();
const text = z.string();
const traceLeaves = [
  z.strictObject({ type: z.literal("TraceIcon"), id: uiId, icon: z.enum(UI_VIEW_ICONS) }),
  z.strictObject({ type: z.literal("TraceTitle"), id: uiId, text }),
  z.strictObject({ type: z.literal("TraceDescription"), id: uiId, text, tone })
] as const;
const mediaPath = (extension: RegExp) => z.string().trim().min(1).max(8192)
  .refine(path => !Array.from(path).some(char => char.charCodeAt(0) < 32) && !/^(?![a-z]:[\\/])[a-z][a-z0-9+.-]*:|^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path)
    && extension.test(path), "Expected a local workspace or Dext attachment path.");
const caption = z.string().regex(/\S/).max(2000);
const size = z.int().min(1).max(2048);
const coordinate = z.number().min(-8192).max(8192);
const shape = { x: coordinate, y: coordinate, color: z.string().regex(/^#[\da-f]{6}([\da-f]{2})?$/i) };
const drawing = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("rect"), ...shape, width: size, height: size }),
  z.strictObject({ type: z.literal("circle"), ...shape, radius: size }),
  z.strictObject({ type: z.literal("line"), ...shape, x2: coordinate, y2: coordinate, width: size.optional() }),
  z.strictObject({ type: z.literal("text"), ...shape, text: caption, fontSize: z.int().min(6).max(128).optional() })
]);
export const canvasSchema = z.strictObject({
  type: z.literal("Canvas"), id: uiId, label: caption, width: size, height: size, shapes: z.array(drawing).max(512)
});
const cell = z.union([z.string(), z.number(), z.boolean()]);
const key = caption.refine(key => !["__proto__", "constructor", "prototype"].includes(key));
export const tableColumn = z.strictObject({ key, title: caption, sortable: z.boolean().optional() });
export const tablePage = z.strictObject({
  pageSize: z.int().min(1).max(500), total: z.int().nonnegative().optional(), value: z.int().positive().optional()
});
function validDataPage(node: { id?: string | undefined; pagination?: z.infer<typeof tablePage> | undefined;
  dataSource?: unknown[] | undefined }): boolean {
  const page = node.pagination;
  if (!page || page.total === undefined) return page?.value === undefined;
  if (!node.id || !node.dataSource || !page.value) return false;
  return validPageSize(page.total, page.value, page.pageSize, node.dataSource.length);
}

function validPageSize(total: number, current: number, size: number, count: number): boolean {
  const start = (current - 1) * size;
  return current <= Math.max(1, Math.ceil(total / size)) && count <= Math.min(size, total - start);
}
export const filterOption = z.strictObject({ label: caption, value: cell });
export const dataFilter = z.strictObject({
  field: key, label: caption, multiple: z.boolean().optional(),
  options: z.array(filterOption).min(1).max(200)
}).refine(filter => new Set(filter.options.map(option => option.value)).size === filter.options.length, "Duplicate filter option.");
export const dataSort = z.strictObject({ field: key, label: caption });
export const dataQuery = z.strictObject({
  page: z.int().positive(), pageSize: z.int().positive().max(500),
  search: z.string().max(2000),
  filters: z.array(z.strictObject({ field: key, values: z.array(cell).min(1).max(200) })).max(32),
  sort: z.strictObject({ field: key, direction: z.enum(["asc", "desc"]) }).optional()
});
export type UiDataQuery = z.infer<typeof dataQuery>;

const dataOptions = {
  searchable: z.boolean().optional(), searchFields: z.array(key).min(1).max(33).optional(),
  filters: z.array(dataFilter).max(32).optional(), pagination: tablePage.optional()
};
type DataRow = Record<string, z.infer<typeof cell>>;
function validRecords(options: { searchFields?: string[] | undefined; filters?: { field: string }[] | undefined;
  sortOptions?: { field: string }[] | undefined }, rows: DataRow[], rowKey: string, required: string[] = []): boolean {
  const filters = (options.filters ?? []).map(item => item.field);
  const sorts = (options.sortOptions ?? []).map(item => item.field);
  if (new Set(filters).size !== filters.length || new Set(sorts).size !== sorts.length) return false;
  const fields = new Set([...required, ...filters, ...(options.searchFields ?? []), ...sorts]);
  const ids = new Set<string | number>();
  let cells = 0;
  return rows.every(row => {
    const id = row[rowKey];
    const size = Object.keys(row).length;
    cells += size;
    if (size > 33 || cells > 4096 || !Object.hasOwn(row, rowKey) ||
        !(typeof id === "number" || (typeof id === "string" && id.trim() && id.length <= 2000)) || ids.has(id)) return false;
    ids.add(id);
    for (const field of fields) if (!Object.hasOwn(row, field)) return false;
    return true;
  });
}

export const table = z.strictObject({
  type: z.literal("Table"), id: uiId, motion: motionSchema("Table"), label: caption, columns: z.array(z.union([caption, tableColumn])).min(1).max(32),
  rows: z.array(z.array(cell).max(32)).max(500).optional(),
  rowKey: key.optional(), dataSource: z.array(z.record(key, cell)).max(500).optional(),
  selectable: z.boolean().optional(),
  selectedRowKeys: z.array(z.union([z.string().max(2000), z.number()])).optional(),
  ...dataOptions
}).refine(options => {
  const { columns, rows, rowKey, dataSource, selectedRowKeys } = options;
  if (!validDataPage(options)) return false;
  if (selectedRowKeys && (!options.selectable || new Set(selectedRowKeys).size !== selectedRowKeys.length)) return false;
  if (rows) return !selectedRowKeys && !dataSource && !rowKey && !options.filters?.length && !options.searchFields &&
    columns.every(column => typeof column === "string") && rows.length * columns.length <= 4096 &&
    rows.every(row => row.length === columns.length);
  if (!dataSource || !rowKey || !columns.every(column => typeof column !== "string")) return false;
  if (selectedRowKeys && options.pagination?.total === undefined) {
    const current = new Set(dataSource.map(row => row[rowKey]));
    if (!selectedRowKeys.every(id => current.has(id))) return false;
  }
  const keys = columns.map(column => column.key);
  return new Set(keys).size === keys.length && validRecords(options, dataSource, rowKey, keys);
}, "Table rows must match the columns and contain at most 4096 cells in total. Use unique column and row keys with dataSource.");
export type UiTable = z.infer<typeof table>;

export function tableKeys(table: UiTable): (string | number)[] {
  return table.dataSource?.map(row => row[table.rowKey!] as string | number) ?? table.rows!.map((_, index) => index);
}

export function tableRows(table: UiTable) {
  return table.rows ?? table.dataSource!.map(row => table.columns.map(column => row[typeof column === "string" ? column : column.key]!));
}

export function tableTitles(table: UiTable) {
  return table.columns.map(column => typeof column === "string" ? column : column.title);
}
export const stepItem = z.strictObject({ title: caption, status });
const steps = z.strictObject({
  type: z.literal("Steps"), id: uiId, motion: motionSchema("Steps"), task: caption.optional(), statusLabel: caption.optional(),
  orientation: z.enum(["auto", "horizontal", "vertical"]).optional(),
  items: z.array(stepItem).min(1).max(128)
});
const progress = z.strictObject({
  type: z.literal("Progress"), id: uiId, motion: motionSchema("Progress"), label: caption, value: z.number().nonnegative().optional(), max: z.number().positive().optional()
}).refine(p => p.value === undefined || p.value <= (p.max ?? 100), "Progress exceeds max.");
const fileTree = z.strictObject({
  type: z.literal("FileTree"), id: uiId, motion: motionSchema("FileTree"), label: caption,
  selectable: z.boolean().optional(), paths: z.array(caption).max(500)
}).refine(tree => {
  let segments = 0;
  return tree.paths.every(path => {
    const parts = path.split(/[\\/]/);
    segments += parts.length;
    return parts.length <= 32 && segments <= 2048 && parts.every(part => !!part.trim() && part !== "." && part !== "..");
  });
}, "Use relative file paths with up to 32 levels and 2048 segments in total.");
const contentLeaves = [
  fileTree,
  z.strictObject({ type: z.literal("KeyValue"), id: uiId, motion: motionSchema("KeyValue"), label: caption, value: cell, variant: z.enum(["default", "metric"]).optional() }),
  z.strictObject({ type: z.literal("Toast"), id: uiId, motion: motionSchema("Toast"), text: caption, tone,
    placement: z.enum(["inline", "floating"]).optional(), durationMs: z.int().min(0).max(60000).optional() }),
  z.strictObject({ type: z.literal("Loading"), id: uiId, motion: motionSchema("Loading"), label: caption }),
  z.strictObject({ type: z.literal("Skeleton"), id: uiId, motion: motionSchema("Skeleton"), label: caption, lines: z.int().min(1).max(12).optional() }),
  z.strictObject({ type: z.literal("Diff"), id: uiId, label: caption, mode: z.enum(["inline", "side-by-side"]).optional(),
    patch: text.refine(patch => patch.split("\n").length <= 4096) }),
  z.strictObject({ type: z.literal("TerminalOutput"), id: uiId, label: caption, text }),
  table, progress, steps, z.strictObject({ type: z.literal("Tooltip"), id: uiId, motion: motionSchema("Tooltip"), label: caption, text: caption }),
  z.strictObject({ type: z.literal("Image"), id: uiId, motion: motionSchema("Image"), src: mediaPath(/\.(png|jpe?g|gif|webp|bmp)$/i), alt: caption, preview: z.boolean().optional() }),
  z.strictObject({ type: z.literal("Video"), id: uiId, src: mediaPath(/\.(mp4|webm|ogv)$/i), label: caption }),
  canvasSchema,
  z.strictObject({ type: z.literal("Text"), id: uiId, motion: motionSchema("Text"), text, tone }),
  z.strictObject({ type: z.literal("Markdown"), id: uiId, source: text }),
  z.strictObject({ type: z.literal("Code"), id: uiId, text }),
  z.strictObject({ type: z.literal("CodeBlock"), id: uiId, code: text }),
  z.strictObject({ type: z.literal("Separator"), id: uiId }),
  z.strictObject({ type: z.literal("Badge"), id: uiId, motion: motionSchema("Badge"), text, status, tone }),
  z.strictObject({ type: z.literal("Spinner"), id: uiId, motion: motionSchema("Spinner"), label: z.string().regex(/\S/, "A Spinner requires a visible name.") }),
  z.strictObject({ type: z.literal("Alert"), id: uiId, motion: motionSchema("Alert"), text, tone })
] as const;
const empty = z.strictObject({ type: z.literal("Empty"), id: uiId, text: text.regex(/\S/, "An Empty requires visible text.") });
const leaves = [...traceLeaves, ...contentLeaves] as const;

export const FLEX_DIRECTIONS = ["row", "column", "row-reverse", "column-reverse"] as const;
export const FLEX_ALIGN = ["start", "center", "end", "stretch", "baseline"] as const;
export const FLEX_JUSTIFY = ["start", "center", "end", "space-between", "space-around", "space-evenly"] as const;
const spacing = z.enum(UI_VIEW_GAPS);
const gap = spacing.optional();
const flexSettings = z.strictObject({
  direction: z.enum(FLEX_DIRECTIONS).optional(), wrap: z.boolean().optional(),
  align: z.enum(FLEX_ALIGN).optional(), justify: z.enum(FLEX_JUSTIFY).optional(),
  gap: z.union([spacing, z.number().min(0).max(128)]).optional()
});
const itemSettings = z.strictObject({
  grow: z.number().min(0).max(100).optional(), shrink: z.number().min(0).max(100).optional(),
  basis: z.union([z.literal("auto"), z.number().min(0).max(8192), z.string().regex(/^(?:100|[1-9]?\d)%$/)]).optional(),
  alignSelf: z.enum(FLEX_ALIGN).optional()
});

function timelineTargets(group: { children?: unknown; motion?: unknown }, context: z.RefinementCtx): void {
  if (!group.motion || typeof group.motion !== "object" || !("timeline" in group.motion) || !Array.isArray(group.children)) return;
  const ids = group.children.map((child: unknown) => child && typeof child === "object" && "id" in child ? child.id : undefined);
  const { timeline } = group.motion as Arrangement;
  if (!Array.isArray(timeline) || timeline.some(item => !item || typeof item.id !== "string")) return;
  timeline.forEach(({ id }, i) => {
    if (ids.filter(value => value === id).length !== 1 || timeline.some((other, j) => j < i && other.id === id)) {
      context.addIssue({ code: "custom", path: ["motion", "timeline", i, "id"], message: "Choose a unique direct child id." });
    }
  });
}

/** The display and form trees share container settings, with different child schemas. */
export function groupSchemas<T extends z.ZodType>(children: T, live = false) {
  return [
    z.strictObject({ type: z.literal("Grid"), id: uiId, motion: motionSchema("Grid"), columns: z.int().min(1).max(12).optional(),
      minColumnWidth: z.int().min(1).max(2048).optional(), gap, children }).superRefine(timelineTargets)
      .refine(grid => grid.columns === undefined || grid.minColumnWidth === undefined, "Choose columns or minColumnWidth."),
    z.strictObject({ type: z.literal("Box"), id: uiId, motion: motionSchema("Box"), padding: gap, gap, border: z.boolean().optional(), children }),
    z.strictObject({ type: z.literal("Card"), id: uiId, motion: motionSchema("Card"), title: caption, description: text.optional(), children }),
    z.strictObject({ type: z.literal("ScrollArea"), id: uiId, label: caption, maxHeight: z.int().min(32).max(4096).optional(), children }),
    z.strictObject({ type: z.literal("List"), id: uiId, motion: motionSchema("List"), ordered: z.boolean().optional(), children,
      searchable: z.boolean().optional(), pagination: tablePage.optional() })
      .refine(list => list.pagination?.total === undefined && list.pagination?.value === undefined,
        "On-demand List paging requires dataSource."),
    z.strictObject({ type: z.literal("Tree"), id: uiId, motion: motionSchema("Tree"), title: caption, selectable: z.boolean().optional(), open: z.boolean().optional(), children }),
    z.strictObject({ type: z.literal("Pagination"), id: uiId, motion: motionSchema("Pagination"), label: caption, pageSize: z.int().min(1).max(500).optional(),
      total: z.int().nonnegative().optional(), value: z.int().positive().optional(), defaultValue: z.int().positive().optional(), children })
      .refine(group => {
        if (group.value !== undefined && group.defaultValue !== undefined) return false;
        const count = "children" in group && Array.isArray(group.children) ? group.children.length : 0;
        const size = group.pageSize ?? 10;
        const current = group.value ?? group.defaultValue ?? 1;
        if (group.total === undefined) return current <= Math.max(1, Math.ceil(count / size));
        return live && !!group.id && group.value !== undefined && validPageSize(group.total, current, size, count);
      }, "Choose one valid page."),
    z.strictObject({ type: z.literal("Popover"), id: uiId, motion: motionSchema("Popover"), label: caption, children }),
    z.strictObject({ type: z.literal("Drawer"), id: uiId, motion: motionSchema("Drawer"), label: caption, children }),
    z.strictObject({ type: z.literal("Stack"), id: uiId, motion: motionSchema("Stack"), gap, children }).superRefine(timelineTargets),
    z.strictObject({ type: z.literal("Inline"), id: uiId, motion: motionSchema("Inline"), gap, wrap: z.boolean().optional(), children }).superRefine(timelineTargets),
    z.strictObject({
      type: z.literal("Section"), id: uiId, motion: motionSchema("Section"),
      title: text.regex(/\S/, "A Section requires a visible title."),
      description: text.optional(),
      children
    }),
    flexSettings.extend({ type: z.literal("Flex"), id: uiId, motion: motionSchema("Flex"), children }).superRefine(timelineTargets),
    itemSettings.extend({ type: z.literal("FlexItem"), id: uiId, children }),
    z.strictObject({ type: z.literal("Toolbar"), id: uiId, label: caption,
      compact: z.boolean().optional(), trailing: z.boolean().optional(), children }),
    z.strictObject({ type: z.literal("Disclosure"), id: uiId, motion: motionSchema("Disclosure"), title: caption, meta: text.max(2000).optional(), open: z.boolean().optional(), children })
  ] as const;
}
export function tabSchema<T extends z.ZodType>(children: T) {
  return z.strictObject({ type: z.literal("Tab"), id: uiId, value: caption.optional(), title: caption, children });
}
export function tabsSchema<T extends z.ZodType<{ value?: string | undefined }>>(panel: T) {
  return z.strictObject({
    type: z.literal("Tabs"), id: uiId, motion: motionSchema("Tabs"), label: caption, selected: z.int().nonnegative().optional(),
    value: caption.optional(), defaultValue: caption.optional(), children: z.array(panel).min(1).max(32)
  }).refine(group => {
    const keys = group.children.map((tab, index) => tab.value ?? String(index));
    const key = group.value ?? group.defaultValue;
    return new Set(keys).size === keys.length && (group.selected ?? 0) < keys.length &&
      [group.value, group.defaultValue, group.selected].filter(item => item !== undefined).length <= 1 &&
      (key === undefined || keys.includes(key));
  }, "Use unique tab values and one valid value, defaultValue or selected index.");
}
export type UiGap = typeof UI_VIEW_GAPS[number];
type GroupOptions = z.infer<ReturnType<typeof groupSchemas<z.ZodUnknown>>[number]>;
export type UiGroup = GroupOptions & { children: UiLayoutChild[] };
export type UiGroupProps<T extends UiGroup["type"]> = Omit<Extract<UiGroup, { type: T }>, "type" | "children">;
export type UiTab = z.infer<ReturnType<typeof tabSchema<z.ZodUnknown>>> & { children: UiLayoutChild[] };
export type UiTabs = Omit<z.infer<ReturnType<typeof tabsSchema<z.ZodType<{ value?: string | undefined }>>>>, "children"> & { children: UiTab[] };
const traceProps = z.strictObject({ type: z.literal("Trace"), id: uiId, ordered: z.boolean().optional() });
const lineProps = z.strictObject({ type: z.literal("TraceLine"), id: uiId, status, tone });
export type UiTraceLineChild = UiTrace | z.infer<typeof leaves[number]>;
export type UiTraceLine = z.infer<typeof lineProps> & { children: UiTraceLineChild[] };
export type UiTrace = z.infer<typeof traceProps> & { children: UiTraceLine[] };
export type UiLayoutChild = UiDataList | UiGroup | UiTabs | z.infer<typeof uiContent[number]>;
export type UiNode = UiLayoutChild | UiTraceLine | z.infer<typeof traceLeaves[number]>;

const traceChildren: z.ZodType<UiTraceLine[]> = z.lazy(() => z.array(traceLine));
const lineChildren: z.ZodType<UiTraceLineChild[]> = z.lazy(() => z.array(lineChild));
const layoutChildren: z.ZodType<UiLayoutChild[]> = z.lazy(() => z.array(layoutChild));
const trace = traceProps.extend({ children: traceChildren });
const traceLine = lineProps.extend({ children: lineChildren });
const tab = tabSchema(layoutChildren);
const lineChild = z.discriminatedUnion("type", [trace, ...leaves]);
export const uiGroups = groupSchemas(layoutChildren);
const containers = [...uiGroups, tabsSchema(tab)] as const;
export const uiContent = [empty, trace, ...contentLeaves] as const;


export const TEMPLATE_TYPES = ["Text", "Markdown", "Badge", "Code", "CodeBlock", "KeyValue", "Alert", "Separator",
  "Disclosure", "Stack", "Inline", "Box", "Card", "Section", "Flex", "FlexItem", "Grid"] as const;
export const TEMPLATE_FIELDS = ["title", "description", "meta", "text", "tone", "status", "source", "code", "label", "value"] as const;
export interface UiFieldReference { $field: string }
type TemplateNode<N> = N extends { type: typeof TEMPLATE_TYPES[number] } ? {
  [P in keyof N as P extends "id" ? never : P]: P extends "children" ? UiItemTemplate[]
    : P extends typeof TEMPLATE_FIELDS[number] ? N[P] | UiFieldReference : N[P]
} : never;
export type UiItemTemplate = TemplateNode<GroupOptions | z.infer<typeof contentLeaves[number]>>;
// Validate the bounded template before traversing it with the recursive display schemas.
export const templateSchema: z.ZodType<UiItemTemplate> = z.looseObject({ type: z.enum(TEMPLATE_TYPES) })
  .refine((value): value is UiItemTemplate => validTemplate(value, []), "Invalid list template.");

/** Resolve plain scalar bindings only. No expressions, event targets or media paths. */
function resolveTemplate(template: UiItemTemplate, row: DataRow): UiLayoutChild {
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(template)) {
    if (name === "children" && "children" in template) result.children = template.children.map(child => resolveTemplate(child, row));
    else if (name !== "motion" && plainRecord(value)) result[name] = row[String(value.$field)];
    else result[name] = value;
  }
  return result as UiLayoutChild;
}

function validTemplate(template: unknown, rows: DataRow[]): boolean {
  let count = 0;
  let expandedCharacters = 0;
  const visit = (value: unknown, depth: number): boolean => {
    if (++count > 64 || depth > 12 || !plainRecord(value) || typeof value.type !== "string" ||
      !TEMPLATE_TYPES.some(type => type === value.type) || Object.hasOwn(value, "id")) return false;
    const schema = uiDisplaySchemas.find(item => item.shape.type.value === value.type)!;
    const props: Record<string, unknown> = {};
    for (const [name, prop] of Object.entries(value)) {
      if (!Object.hasOwn(schema.shape, name)) return false;
      if (name === "children") {
        if (!Array.isArray(prop) || !prop.every(child => visit(child, depth + 1))) return false;
        props.children = [];
      } else if (name !== "motion" && plainRecord(prop)) {
        const field = prop.$field;
        if (!TEMPLATE_FIELDS.some(item => item === name) || Object.keys(prop).length !== 1 ||
            typeof field !== "string" || !key.safeParse(field).success) return false;
        const validator: z.ZodType = (schema.shape as Record<string, z.ZodType>)[name]!;
        for (const row of rows) {
          if (!Object.hasOwn(row, field) || !validator.safeParse(row[field], { jitless: true }).success) return false;
          expandedCharacters += String(row[field]).length;
        }
        props[name] = name === "tone" ? "normal" : name === "status" ? "completed" : "x";
      } else {
        props[name] = prop;
        if (typeof prop === "string") expandedCharacters += prop.length * rows.length;
      }
      if (expandedCharacters > UI_VIEW_MAX_BYTES * 4) return false;
    }
    return schema.safeParse(props, { jitless: true }).success;
  };
  return visit(template, 1) && count * rows.length <= 10000;
}

export const dataList = z.strictObject({
  type: z.literal("List"), id: uiId, motion: motionSchema("List"), ordered: z.boolean().optional(), label: caption.optional(),
  ...dataOptions, sortOptions: z.array(dataSort).max(32).optional(),
  rowKey: key.optional(), itemTemplate: templateSchema.optional(),
  dataSource: z.array(z.union([z.string(), z.record(key, cell)])).max(500)
}).refine((options): boolean => {
  if (!validDataPage(options)) return false;
  const { rowKey, itemTemplate, dataSource } = options;
  if (!itemTemplate) return !rowKey && !options.filters?.length && !options.searchFields && !options.sortOptions?.length &&
    dataSource.every(row => typeof row === "string");
  if (!rowKey || !dataSource.every(row => typeof row !== "string")) return false;
  return validRecords(options, dataSource, rowKey) && validTemplate(itemTemplate, dataSource);
}, "List requires strings or records with unique row keys, matching fields and a valid display template.");
export type UiDataList = z.infer<typeof dataList>;
export type UiDataView = UiTable | UiDataList;

export function listItem(node: UiDataList, row: string | DataRow): UiLayoutChild {
  return typeof row === "string" ? { type: "Text", text: row } : resolveTemplate(node.itemTemplate!, row);
}

// Only List has two shapes. Dispatch on type first to retain exact error paths in all other nodes.
const list = uiGroups.find((group): group is Extract<typeof group, { shape: { type: z.ZodLiteral<"List"> } }> =>
  group.shape.type.value === "List")!;
const listVariants = z.looseObject({ type: z.literal("List") }).pipe(z.union([list, dataList]));
const layouts = [listVariants, ...containers.filter(group => group !== list)] as const;
export const layoutChild = z.discriminatedUnion("type", [...layouts, ...uiContent]);
const node = z.discriminatedUnion("type", [trace, traceLine, ...leaves, ...layouts, empty]);
const displayNodes = [trace, traceLine, ...leaves, ...containers, empty] as const;
export const UI_VIEW_NODE_TYPES = displayNodes.map((option) => option.shape.type.value);
export const UI_VIEW_LINE_CHILD_TYPES = lineChild.options.map((option) => option.shape.type.value);
export const UI_VIEW_LAYOUT_CHILD_TYPES = [...containers, ...uiContent].map((option) => option.shape.type.value);
export const uiDisplaySchemas = [...displayNodes, tab] as const;
export const uiDisplayReferences = { spacing, layoutChildren, traceChildren, lineChildren, drawing, tab };
const dataListFields = new Set(Object.keys(dataList.shape));
const nodeFields = new Map<string, Set<string>>(uiDisplaySchemas.map((option) => [
  option.shape.type.value, new Set(Object.keys(option.shape))
]));

type NodeIssue = { path: (string | number)[]; message: string };

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

// Inspect untrusted row descriptors before Zod or JSON serialization can read getters.
function denseItems(value: unknown, limit: number): unknown[] | undefined {
  if (!Array.isArray(value) || value.length > limit || Object.getPrototypeOf(value) !== Array.prototype
    || Reflect.ownKeys(value).length !== value.length + 1) return undefined;
  const items: unknown[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(value, i);
    if (!entry?.enumerable || !("value" in entry)) return undefined;
    items.push(entry.value);
  }
  return items;
}

/** Bound the walk before Zod recurses and before serializing a malformed value. */
function inspectNodes(nodes: unknown): NodeIssue | undefined {
  let count = 0;
  let characters = 0;
  const issue = (path: NodeIssue["path"], message: string): NodeIssue => ({ path, message });
  const tooLarge = (path: NodeIssue["path"]): NodeIssue => issue(path, `UI tree exceeds ${UI_VIEW_MAX_BYTES} UTF-8 bytes.`);
  const visit = (items: unknown, depth: number, path: NodeIssue["path"]): NodeIssue | undefined => {
    if (!Array.isArray(items) || Object.getPrototypeOf(items) !== Array.prototype) return issue(path, "Expected an array of UI nodes.");
    if (count + items.length > UI_VIEW_MAX_NODES) return issue(path, `UI tree exceeds ${UI_VIEW_MAX_NODES} nodes.`);
    if (Reflect.ownKeys(items).length !== items.length + 1) return issue(path, "Expected a dense JSON array.");
    for (let index = 0; index < items.length; index++) {
      const nodePath = [...path, index];
      const item = Object.getOwnPropertyDescriptor(items, index)?.value as unknown;
      if (depth > UI_VIEW_MAX_DEPTH) return issue(nodePath, `UI tree exceeds ${UI_VIEW_MAX_DEPTH} levels.`);
      if (++count > UI_VIEW_MAX_NODES) return issue(nodePath, `UI tree exceeds ${UI_VIEW_MAX_NODES} nodes.`);
      if (!plainRecord(item)) return issue(nodePath, "Expected a plain JSON UI node.");
      const type: unknown = Object.getOwnPropertyDescriptor(item, "type")?.value;
      const allowed = type === "List" && Object.hasOwn(item, "dataSource") ? dataListFields : typeof type === "string" ? nodeFields.get(type) : undefined;
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== "string") return issue(nodePath, "UI nodes accept only JSON keys.");
        if (allowed && !allowed.has(key)) return issue(nodePath, `Unrecognized key: ${JSON.stringify(key)}`);
        const fieldPath = [...nodePath, key];
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
        if (!descriptor.enumerable || !("value" in descriptor)) return issue(fieldPath, "Expected a JSON value.");
        const value: unknown = descriptor.value;
        // Local views bypass kernel serialization. Leave missing required fields to the schema.
        if (value === undefined) continue;
        characters += key.length + (typeof value === "string" ? value.length : 0);
        if (characters > UI_VIEW_MAX_BYTES) return tooLarge(fieldPath);
        if (key === "selectedRowKeys" && type === "Table") {
          const keys = denseItems(value, UI_VIEW_MAX_NODES);
          if (!keys || !keys.every(id => typeof id === "number" || typeof id === "string")) {
            return issue(fieldPath, "Invalid table selection.");
          }
        } else if (key === "children") {
          const nested = visit(value, depth + 1, fieldPath);
          if (nested) return nested;
        } else if (type === "FileTree" && key === "paths") {
          const paths = denseItems(value, 500);
          if (!paths) return issue(fieldPath, "Invalid file paths.");
          for (const path of paths) {
            if (typeof path !== "string") return issue(fieldPath, "Expected a file path.");
            characters += path.length;
            if (characters > UI_VIEW_MAX_BYTES) return tooLarge(fieldPath);
          }
        } else if (key === "motion" || (type === "Steps" && key === "items") || ((type === "Table" || type === "List") &&
            ["filters", "searchFields", "sortOptions", "itemTemplate"].includes(key))) {
          const inspect = (entry: unknown, depth: number): boolean => {
            if (depth > 28 || ++characters > UI_VIEW_MAX_BYTES) return false;
            if (typeof entry === "string") return (characters += entry.length) <= UI_VIEW_MAX_BYTES;
            if (typeof entry === "number" || typeof entry === "boolean") return true;
            if (Array.isArray(entry)) return !!denseItems(entry, 200)?.every(child => inspect(child, depth + 1));
            if (!plainRecord(entry)) return false;
            return Reflect.ownKeys(entry).every(name => {
              const prop = Object.getOwnPropertyDescriptor(entry, name)!;
              if (typeof name !== "string" || !prop.enumerable || !("value" in prop)) return false;
              if (prop.value === undefined) return true;
              characters += name.length;
              return characters <= UI_VIEW_MAX_BYTES && inspect(prop.value, depth + 1);
            });
          };
          if (!inspect(value, 0)) return issue(fieldPath, "Invalid data configuration.");
        } else if ((type === "Table" || type === "List") && ["columns", "rows", "dataSource", "pagination"].includes(key)) {
          const rows = key === "pagination" ? [value] : denseItems(value, key === "columns" ? 32 : 500);
          if (!rows) return issue(fieldPath, "Invalid table rows.");
          for (const row of rows) {
            let cells: unknown[] | undefined;
            if (key === "rows") cells = denseItems(row, 32);
            else if ((key === "columns" || type === "List") && typeof row === "string") cells = [row];
            else if (plainRecord(row)) {
              cells = [];
              for (const name of Reflect.ownKeys(row)) {
                const prop = Object.getOwnPropertyDescriptor(row, name)!;
                if (typeof name !== "string" || !prop.enumerable || !("value" in prop))
                  return issue(fieldPath, "Invalid table property.");
                if (prop.value === undefined) continue;
                if (cells.length >= 33) return issue(fieldPath, "Invalid table property.");
                cells.push(prop.value);
                characters += name.length;
              }
            }
            if (!cells) return issue(fieldPath, "Invalid table row.");
            for (const cell of cells) {
              if (typeof cell !== "string" && typeof cell !== "number" && typeof cell !== "boolean") return issue(fieldPath, "Invalid cell.");
              characters += typeof cell === "string" ? cell.length : 1;
              if (characters > UI_VIEW_MAX_BYTES) return tooLarge(fieldPath);
            }
          }
        } else if (type === "Canvas" && key === "shapes") {
          if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
            || value.length > 512 || Reflect.ownKeys(value).length !== value.length + 1) return issue(fieldPath, "Invalid canvas shapes.");
          for (let i = 0; i < value.length; i++) {
            const item: unknown = Object.getOwnPropertyDescriptor(value, i)?.value;
            if (!plainRecord(item)) return issue(fieldPath, "Invalid canvas shape.");
            for (const name of Reflect.ownKeys(item)) {
              const property = Object.getOwnPropertyDescriptor(item, name)!;
              if (typeof name !== "string" || !property.enumerable || !("value" in property)) return issue(fieldPath, "Invalid canvas property.");
              if (property.value === undefined) continue;
              if (!["string", "number"].includes(typeof property.value)) return issue(fieldPath, "Invalid canvas property.");
              characters += name.length + (typeof property.value === "string" ? property.value.length : 0);
              if (characters > UI_VIEW_MAX_BYTES) return tooLarge(fieldPath);
            }
          }
        } else if (typeof value !== "string" && typeof value !== "boolean" && typeof value !== "number") {
          return issue(fieldPath, "Expected a scalar UI field.");
        }
      }
    }
    return undefined;
  };
  const invalid = visit(nodes, 1, []);
  if (invalid) return invalid;
  return new TextEncoder().encode(JSON.stringify(nodes)).length > UI_VIEW_MAX_BYTES ? tooLarge([]) : undefined;
}

const nodesSchema = z.unknown().superRefine((input, context) => {
  const issue = inspectNodes(input);
  if (issue) context.addIssue({ code: "custom", ...issue });
}).pipe(z.array(node).max(UI_VIEW_MAX_NODES));

export const uiRenderArgumentsSchema = z.unknown().superRefine((input, context) => {
  if (!plainRecord(input)) {
    context.addIssue({ code: "custom", message: "Expected a plain JSON options object." });
    return;
  }
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
    if (key !== "nodes" || !descriptor.enumerable || !("value" in descriptor)) {
      context.addIssue({ code: "custom", message: `Invalid ui.render option: ${String(key)}` });
    }
  }
}).pipe(z.strictObject({ nodes: nodesSchema }));
export const uiViewResultSchema = z.strictObject({ kind: z.literal("view"), nodes: nodesSchema });
export type UiViewResult = z.infer<typeof uiViewResultSchema>;
