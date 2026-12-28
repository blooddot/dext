import { apiIndexChange, apiIndexPath } from "./apiIndex.js";
import { createHash } from "node:crypto";
import type { ApiReferenceCatalog, ApiReferenceModule } from "../../dextApi/contracts/apiReference.js";
import { CONVERSATION_METHODS, formatFieldType, formatMethodParameter, methodReturnType } from "../../dextApi/domain/methodSignature.js";
import { editorTabKey } from "../../../platform/editor-tabs/editorTabTypes.js";
import type { ApiCallable, ApiDataSourceOptions, FileResourceDataSourceOptions, ResourceEditorDataSource, ResourceEditorProviderOptions, ResourceEditorShowResult, ResourceEntry } from "../contracts/resourceDocuments.js";
import { RESOURCE_DIRECTORIES, resourceDirectorySegments, type ResourceKind, type ResourceScope } from "../contracts/resourceSession.js";
import { filterResourceEntries, resourceEntryId } from "../presentation/resourceDocuments.js";
import { uiDisplaySchemas } from "../../../shared/ui/contracts/uiView.js";

const UI_RENDER_TYPES = new Set(["UiView", "UiRenderView", "UiDataList", "UiItemTemplate", "UiFieldReference", "UiDataFilter", "UiFilterOption", "UiDataSort",
  "UiNode", "UiLayoutChild", "UiTraceLineChild", "UiGap", "UiTableColumn", "UiTablePage",
  ...uiDisplaySchemas.map(schema => `Ui${schema.shape.type.value}`)]);


/**
 * Editor-tab behavior shared by the Resources pages: the stable key and the message routing.
 * A page decides what its list and its detail show.
 */
export abstract class ResourceEditorProvider {
  protected readonly listKey: string;

  constructor(protected readonly options: ResourceEditorProviderOptions) {
    this.listKey = editorTabKey("globalResources", options.scopeKey ? { scope: options.scopeKey } : {});
  }

  get listTabKey(): string {
    return this.listKey;
  }

  abstract showList(query?: string): Promise<ResourceEditorShowResult>;

  abstract showDetail(id: string): Promise<ResourceEditorShowResult>;

  /** Handles list search, open, refresh and toolbar commands routed by the shared manager. */
  async handleMessage(key: string, message: unknown): Promise<void> {
    if (key !== this.listKey && this.options.manager.get(key)?.kind !== "globalResources") return;
    const payload = (message ?? {}) as { type?: unknown; id?: unknown; kind?: unknown; path?: unknown; query?: unknown; text?: unknown };
    if (payload.type === "resourceCopy" && typeof payload.text === "string") {
      await this.options.copyText?.(payload.text);
      return;
    }
    if (payload.type === "resourceSearch" && typeof payload.query === "string" && key === this.listKey) {
      await this.showList(payload.query);
      return;
    }
    if (payload.type === "refresh" && key === this.listKey) {
      await this.showList();
      return;
    }
    if (payload.type === "resourceOpen" && typeof payload.id === "string") {
      await this.showDetail(payload.id);
      return;
    }
    if (payload.type === "resourceCommand") {
      const command = (payload as { command?: unknown }).command;
      if (typeof command !== "string") return;
      const changed = await this.options.onCommand?.(command, {
        ...(typeof payload.id === "string" ? { id: payload.id } : {}),
        ...(typeof payload.kind === "string" ? { kind: payload.kind } : {}),
        ...(typeof payload.path === "string" ? { path: payload.path } : {}),
        ...(typeof payload.query === "string" ? { query: payload.query } : {})
      });
      if (command === `${this.options.commandPrefix ?? "dext"}.reloadMethods` || (changed === true && command.endsWith(".deleteResource"))) {
        await this.showList();
      }
    }
  }

  protected primaryKind(): ResourceKind {
    return "api";
  }

  /** Kinds shown by the list page. A page that lists several categories overrides this. */
  protected listKinds(): readonly ResourceKind[] {
    return [this.primaryKind()];
  }
}


export function apiEntry(method: ApiCallable): ResourceEntry {
  const scope: ResourceScope = method.source === "project" ? "project" : "global";
  const path = `${method.id.replaceAll(".", "/")}.ts`;
  const input = method.input ?? [];
  const fields = input.filter((field) => !field.internal || CONVERSATION_METHODS.has(method.id));
  const returnType = method.output ? methodReturnType(method) : "Result";
  return {
    id: resourceEntryId({ kind: "api", scope, path }),
    kind: "api",
    scope,
    name: method.id,
    path,
    group: method.id.includes(".") ? method.id.slice(0, method.id.lastIndexOf(".")) : ".",
    ...(method.title || method.description ? { description: method.title || method.description } : {}),
    api: {
      signature: `${method.id}(${fields.map(formatMethodParameter).join(", ")}) -> ${returnType}`,
      parameters: fields.map((field) => ({
        name: field.name,
        type: formatFieldType(field),
        required: field.required ?? true,
        ...(field.default !== undefined ? { defaultValue: JSON.stringify(field.default) } : {}),
        ...(field.description ? { description: field.description } : {})
      })),
      returnType
    },
    // Callable contracts describe runtime capabilities, not resource source files.
    source: { kind: "directory" }
  };
}


/** A one-line summary for a reference module's list row: the declaration's own
 * first paragraph, or how many members it carries. The row's signature lines
 * already cover a module with a single member. */
export function referenceSummary(module: ApiReferenceModule): string {
  const text = module.documentation?.split("\n\n")[0]?.replace(/\s+/g, " ").trim();
  if (text) return text.length > 200 ? `${text.slice(0, 199).trimEnd()}…` : text;
  return module.members.length > 1 ? `${module.members.length} members from the TypeScript declaration` : "";
}


/** A Node module or JavaScript global as a read-only entry. It is an API page row
 * with no callable contract, so it carries the declaration's own documentation. */
export function apiReferenceEntry(module: ApiReferenceModule): ResourceEntry {
  const path = `${module.id}.json`;
  const summary = referenceSummary(module);
  return {
    id: resourceEntryId({ kind: "api", scope: "global", path }),
    kind: "api",
    scope: "global",
    name: module.id,
    displayName: module.name,
    path,
    group: module.family,
    ...(summary ? { description: summary } : {}),
    reference: module,
    // A reference entry ships inside the extension's own declarations rather than
    // in a resource directory, so it is listed but not editable or openable.
    source: { kind: "directory" }
  };
}


/** The Node and JavaScript reference the APIs page lists beside the callable APIs:
 * one entry per Node built-in module and per language global. */
export function apiReferenceEntries(catalog: ApiReferenceCatalog | undefined): ResourceEntry[] {
  return (catalog?.modules ?? []).map(apiReferenceEntry);
}


/** Resources are discovered from disk on each list/detail request, independently of callables. */
export function createFileResourceDataSource(options: FileResourceDataSourceOptions): ResourceEditorDataSource {
  const entries = async (kinds: readonly ResourceKind[]): Promise<ResourceEntry[]> => {
    const roots = options.roots();
    const files = await Promise.all((["api", "mcp", "rule", "skill"] as const).filter(kind => kinds.includes(kind)).map(async (kind) =>
      (await options.listFiles(kind)).flatMap((file): ResourceEntry[] => {
        const directory = roots[file.scope];
        if (!directory || (kind === "api" && file.path.endsWith(".d.ts"))) return [];
        return [{
          ...file, kind, id: resourceEntryId({ kind, ...file }),
          group: kind === "api"
            ? file.name.split(".").slice(0, -1).join(".") || "."
            : resourceDirectorySegments(kind, file.path).join("/") || ".",
          source: { kind: file.scope, path: `${directory}/${RESOURCE_DIRECTORIES[kind]}/${file.path}` }
        }];
      })
    ));
    return files.flat();
  };
  // Store only a fingerprint and count. Opening the list never re-parses a flow.
  const checks = new Map<string, { hash: string; count: number | "unavailable" }>();
  const documentApi = async (entry: ResourceEntry, content: string, includeFlow = false,
    indexes = new Map<string, string | undefined>()): Promise<ResourceEntry> => {
    if (entry.kind !== "api") return entry;
    const functions = options.describeApi ? await options.describeApi(content) : [];
    const leaf = entry.name.split(".").at(-1);
    const listed = functions.some(item => item.name === leaf || item.name === "default");
    const apiFlow = includeFlow && listed && options.describeApiFlow ? await options.describeApiFlow(content, leaf) : undefined;
    if (apiFlow || checks.has(entry.id)) {
      const key = entry.scope + "/" + apiIndexPath(entry.path);
      if (!indexes.has(key)) indexes.set(key, await options.readApiIndex?.(entry.scope, entry.path));
      const index = indexes.get(key);
      const hash = createHash("sha256").update(content).update("\0").update(index ?? "").digest("hex");
      if (apiFlow?.entry && options.readApiIndex) {
        let message = "";
        try {
          if (apiIndexChange(entry.path, index)) message = "Missing namespace export.";
        } catch { message = "Cannot verify this namespace export."; }
        if (message) apiFlow.issues.push({
          rule: "namespace-export", severity: "warning", function: entry.name, line: apiFlow.entry.line,
          message, suggestion: `Check ${apiIndexPath(entry.path)} and expose only the public entry.`
        });
      }
      if (apiFlow) checks.set(entry.id, { hash, count: apiFlow.entry ? apiFlow.issues.length : "unavailable" });
      const cached = checks.get(entry.id);
      if (cached?.hash === hash) entry = { ...entry, apiCheck: cached.count };
      else checks.delete(entry.id);
    }
    if (!functions.length) return apiFlow ? { ...entry, apiFlow } : entry;
    const apiFunctions = functions.map(item => ({ ...item,
      name: [leaf, "default"].includes(item.name) ? entry.name : `${entry.name}.${item.name}`
    }));
    const primary = apiFunctions.find(item => item.name === entry.name) ?? apiFunctions[0]!;
    return { ...entry, api: primary.api, apiFunctions, ...(primary.description ? { description: primary.description } : {}), ...(apiFlow ? { apiFlow } : {}) };
  };
  return {
    list: async (kinds, query, checkScope) => {
      const result: ResourceEntry[] = [];
      const indexes = new Map<string, string | undefined>();
      for (const entry of await entries(kinds)) {
        // Only API lists need source metadata. Read sequentially to bound memory and I/O.
        const content = entry.kind === "api" && options.describeApi ? await options.readFile(entry) : undefined;
        if (content === undefined) { result.push(entry); continue; }
        const documented = await documentApi(entry, content, entry.scope === checkScope, indexes);
        // A Dext API exports the function its file names; a module that exports only
        // helpers is imported rather than run, so the page lists APIs only.
        if (!documented.apiFunctions?.some(item => item.name === entry.name)) continue;
        result.push(documented);
      }
      return filterResourceEntries(result, query);
    },
    definition: async (id) => {
      const entry = (await entries(["api", "mcp", "rule", "skill"])).find(candidate => candidate.id === id);
      if (!entry) return undefined;
      const content = await options.readFile(entry);
      return content === undefined ? undefined : { entry: await documentApi(entry, content, true), content };
    }
  };
}


/** ui.open keeps local callbacks in the kernel, so it has a TypeScript
 * declaration but no serializable built-in invocation. */
function liveUiEntry(reference: ApiReferenceCatalog | undefined): ResourceEntry[] {
  const open = reference?.dext?.find(member => member.name === "ui")?.members?.find(member => member.name === "open");
  if (!open) return [];
  const path = "ui/open.ts";
  return [{
    id: resourceEntryId({ kind: "api", scope: "global", path }),
    kind: "api", scope: "global", path, group: "ui", name: "ui.open", source: { kind: "directory" },
    ...(open.documentation && { description: open.documentation }),
    api: {
      signature: `ui.${open.signature}`, typeParameters: "<const T extends UiSurface>",
      parameters: [
        { name: "view", type: "T", required: true, description: "A ui.Form or ui.Dialog with named fields and actions." },
        { name: "handlers", type: "UiOpenHandlers<T>", required: false, description: 'Use onEvent for component interactions, onChange for field drafts and onOpen/onClose for lifecycle callbacks. Return "submit" from onAction to finish. Without onAction, the first valid action submits. onCancel runs only on user cancellation.' }
      ],
      returnType: "Promise<UiOpenView<T>>"
    },
    ...(open.example && { apiExample: open.example })
  }];
}

/** The built-in callable APIs and language references Dext ships its own page from. */
export function createApiDataSource(options: ApiDataSourceOptions): ResourceEditorDataSource {
  const entries = (reference: ApiReferenceCatalog | undefined): ResourceEntry[] => [
    ...options.methods().filter((method) => method.source === "builtin").map(apiEntry),
    ...liveUiEntry(reference),
    ...apiReferenceEntries(reference)
  ];
  return {
    list: async (kinds, query) => kinds.includes("api") ? filterResourceEntries(entries(await options.reference?.()), query) : [],
    definition: async (id) => {
      const reference = await options.reference?.();
      const entry = entries(reference).find(candidate => candidate.id === id);
      if (!entry) return undefined;
      if (entry.name === "ui.render" || entry.name === "ui.show" || entry.name === "ui.open") {
        entry.description = [
          entry.description,
          "UI trees and updates omit undefined object properties. Required properties and array elements must be defined.",
          entry.name !== "ui.show" && "Patches keep omitted values unchanged.",
          entry.name === "ui.open" && "Use null in updateField or setValues to clear a field."
        ].filter(Boolean).join(" ");
      }
      if (entry.name === "ui.open") {
        const apiTypes = reference?.dext?.filter(({ name }) => name.startsWith("Ui")) ?? [];
        return { entry: { ...entry, apiTypes }, content: "" };
      }
      if (entry.name === "ui.show") {
        const apiTypes = reference?.dext?.filter(({ name }) => name.startsWith("Ui"));
        const apiExample = [
          'import { ui } from "dext";',
          "",
          'const result = await ui.show(ui.Dialog({',
          '  title: "Project settings",',
          '  children: [',
          '    ui.Grid({ minColumnWidth: 180, children: [',
          '      ui.Input({ name: "task", label: "Task name" }),',
          '      ui.NumberInput({ name: "workers", label: "Workers", min: 1, max: 16, step: 1, defaultValue: 2 })',
          '    ] }),',
          '    ui.Flex({ gap: "md", wrap: true, align: "center", children: [',
          '      ui.FlexItem({ grow: 1, basis: 180, children: [',
          '        ui.Menu({ name: "scope", label: "Scope", options: ["Project", "Global"] })',
          '      ] }),',
          '      ui.Switch({ name: "checks", label: "Run checks", defaultValue: true })',
          '    ] })',
          '  ]',
          '}));',
          'if (result.status === "submitted") {',
          '  await ui.render(ui.Text({ text: result.values.task }));',
          '}',
          '',
          '// Replace these workspace paths with your files.',
          'await ui.show(ui.Dialog({ title: "Preview", children: [',
          '  ui.Image({ src: "assets/cover.png", alt: "Cover" }),',
          '  ui.Video({ src: "assets/demo.mp4", label: "Demo" })',
          '] }));'
        ].join("\n");
        return { entry: { ...entry, ...(apiTypes?.length ? { apiTypes } : {}), apiExample }, content: "" };
      }
      if (entry.name !== "ui.render") return { entry, content: "" };
      // The interactive Table example is specific to ui.open, not read-only rendering.
      const apiTypes = reference?.dext?.filter(({ name }) => UI_RENDER_TYPES.has(name) || name.startsWith("UiCanvas"))
        .map(member => {
          if (member.name !== "UiTable" || !member.example) return member;
          const display = { ...member };
          delete display.example;
          return display;
        });
      return {
        entry: {
          ...entry,
          ...(apiTypes?.length ? { apiTypes } : {}),
          apiExample: [
            'import { ui } from "dext";',
            "",
            "const report = await ui.render({ nodes: [",
            '  { type: "Text", id: "heading", text: "Config preview" },',
            '  { type: "CodeBlock", code: "{}" },',
            '  { type: "Stack", children: [',
            '    { type: "Section", title: "Summary", children: [',
            '      { type: "Inline", children: [',
            '        { type: "Text", text: "package.json" },',
            '        { type: "Badge", text: "Ready", tone: "info" }',
            '      ] }',
            '    ] },',
            '    { type: "Section", title: "Details", children: [',
            '      { type: "Empty", text: "No fixes needed" },',
            '      { type: "Alert", text: "The report is read-only" }',
            '    ] }',
            '  ] },',
            '  { type: "Trace", children: [',
            '    { type: "TraceLine", status: "completed", children: [',
            '      { type: "TraceIcon", icon: "check" },',
            '      { type: "TraceTitle", text: "Checked the configuration" }',
            '    ] }',
            '  ] }',
            "] });",
            'await report.updateComponent("heading", { text: "Config checked" });'
          ].join("\n")
        },
        content: ""
      };
    }
  };
}
