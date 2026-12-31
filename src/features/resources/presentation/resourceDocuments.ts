import type { ApiReferenceMember, ApiReferenceModule } from "../../dextApi/contracts/apiReference.js";
import { UI_GALLERY_ID, skillEntryId, type ResourceDefinitionDocument, type ResourceEntry, type ResourceListDocument, type ResourcePackRef, type ResourcePanelOptions, type ResourceTreeNode } from "../contracts/resourceDocuments.js";
import { RESOURCE_LABELS, RESOURCE_PAGE_LABELS, resourceDirectorySegments, type ResourceKind, type ResourcePage } from "../contracts/resourceSession.js";
import { renderApiFlow } from "./apiFlowDiagram.js";
import { escapeHtml as escapeResourceHtml } from "../../../shared/lib/html.js";
import { htmlUiAdapter, type HtmlFragment } from "../../../shared/ui/rendering/htmlUiAdapter.js";
import { Table, Code, CodeBlock, DefinitionList } from "../../../shared/ui/components/content/contentComponents.js";
import { Section } from "../../../shared/ui/components/layout/layoutComponents.js";
import { Alert, renderFeedback } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { Checkbox } from "../../../shared/ui/components/input/nativeControls.js";
import { renderTextControl, renderToolbar, renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { Menu, MenuItem, MenuTrigger, Navigation } from "../../../shared/ui/components/navigation/navigationComponents.js";
import type { ComponentAttributes } from "../../../shared/ui/rendering/renderAdapter.js";
import { Trace, TraceCollapsible, TraceCollapsibleTrigger, TraceIcon, TraceLine } from "../../../shared/ui/components/content/traceComponents.js";


export function resourceEntryId(entry: Pick<ResourceEntry, "kind" | "scope" | "path">): string {
  return `${entry.kind}:${entry.scope}:${entry.path}`;
}


/** An MCP tool is registered as the `mcp.<server>.<tool>` API, so its id starts with the MCP root. */
export function isMcpApiId(id: string): boolean {
  return /^mcp\.[^.]+\./.test(id);
}


/**
 * The category an entry belongs to on the Resources page. MCP tools are callable APIs, but they
 * belong to the MCP category rather than the API directory.
 */
export function resourceCategory(entry: Pick<ResourceEntry, "kind" | "name">): ResourceKind {
  return entry.kind === "api" && isMcpApiId(entry.name) ? "mcp" : entry.kind;
}


/** Maps a rendered category label back to its resource kind. */
export function resourceKindForLabel(label: string): ResourceKind | undefined {
  return (Object.keys(RESOURCE_LABELS) as ResourceKind[]).find((kind) => RESOURCE_LABELS[kind] === label);
}


/**
 * Tree levels for one entry inside a category. APIs nest by their dotted namespace;
 * file resources nest by the directories they live in, so `rules/git/commit.md` reads
 * as `git` with `commit` beneath it. An MCP tool drops the `mcp` root the category names.
 */
export function categoryTreePath(entry: ResourceEntry, kind: ResourceKind | undefined): string[] {
  if (entry.kind !== "api") return resourceDirectorySegments(entry.kind, entry.path);
  if (entry.apiModule) {
    const parts = entry.apiModule.namespace === "." ? [] : entry.apiModule.namespace.split("/");
    return kind === "mcp" && parts[0] === "mcp" ? parts.slice(1) : parts;
  }
  const namespace = entry.name.split(".").slice(0, -1);
  return kind === "mcp" && namespace[0] === "mcp" ? namespace.slice(1) : namespace;
}


/** Groups entries by their category or parent directory so nested namespaces stay readable. */
export function groupResourceEntries(entries: readonly ResourceEntry[], groupBy: "directory" | "kind" = "directory"): Array<{ label: string; entries: ResourceEntry[] }> {
  const groups = new Map<string, ResourceEntry[]>();
  for (const entry of entries) {
    const label = groupBy === "kind" ? RESOURCE_LABELS[resourceCategory(entry)] : entry.group;
    groups.set(label, [...(groups.get(label) ?? []), entry]);
  }
  return [...groups.entries()]
    .map(([label, value]) => ({ label, entries: [...value].sort((left, right) => left.name.localeCompare(right.name)) }))
    .sort((left, right) => left.label.localeCompare(right.label));
}


/** Search matches the name and the declared description; an empty query keeps every entry. */
export function filterResourceEntries(entries: readonly ResourceEntry[], query: string): ResourceEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) =>
    entry.name.toLocaleLowerCase().includes(needle)
    || (entry.description ?? "").toLocaleLowerCase().includes(needle)
    || (entry.apiFunctions?.map(item => item.api.signature).join(" ") ?? entry.api?.signature ?? "").toLocaleLowerCase().includes(needle));
}


export function buildResourceList(input: {
  kind: ResourceKind;
  scope: ResourcePage;
  entries: readonly ResourceEntry[];
  query?: string;
  groupBy?: "directory" | "kind";
}): ResourceListDocument {
  const filtered = filterResourceEntries(input.entries, input.query ?? "");
  return {
    kind: input.kind,
    scope: input.scope,
    entries: filtered,
    groups: groupResourceEntries(filtered, input.groupBy ?? "directory"),
    query: input.query ?? ""
  };
}


export function buildResourceDefinition(entry: ResourceEntry, content: string): ResourceDefinitionDocument {
  return { entry, content, source: entry.source };
}


export { escapeResourceHtml };

function resourceScopeSwitch(options: ResourcePanelOptions): HtmlFragment[] {
  if (!options.navigation || !options.scope || !options.availableScopes?.length) return [];
  return [htmlUiAdapter.element("span", { class: "resource-scope-switch", role: "group", "aria-label": "Resource scope" },
    options.availableScopes.map(value => renderUiButton(htmlUiAdapter, ui.Button({ action: value, label: RESOURCE_PAGE_LABELS[value] }), {
      "data-resource-scope": value, class: value === options.scope ? "is-active" : "", "aria-pressed": String(value === options.scope)
    })))];
}

function renderResourceNavigation(options: ResourcePanelOptions, page: "list" | "detail" | "gallery"): string {
  const navigation = options.navigation;
  if (!navigation) return "";
  const adapter = htmlUiAdapter;
  return Navigation(adapter, "Resource navigation", {
    class: "resource-navigation", "data-resource-scroll": String(navigation.scrollTop),
    "data-resource-state": options.tabState ? JSON.stringify(options.tabState) : false
  }, [
    adapter.element("span", { class: "resource-history" }, [
      ui.Button({ action: "back", label: "Back", disabled: !navigation.canGoBack }),
      ui.Button({ action: "forward", label: "Forward", disabled: !navigation.canGoForward })
    ].map(button => renderUiButton(adapter, button, {
      class: "resource-icon-button", "data-resource-navigate": button.action, "aria-label": button.label, title: button.label
    }, [button.action === "back" ? "←" : "→"], "navigation"))),
    adapter.element("span", { class: "resource-pages" }, [
      renderUiButton(adapter, ui.Button({ action: "home", label: "Resources", disabled: page === "list" }), {
        "data-resource-navigate": "home", "aria-current": page === "list" ? "page" : page === "detail" ? "location" : false
      }),
      renderUiButton(adapter, ui.Button({ action: "gallery", label: "UI Kit", disabled: page === "gallery" }), {
        "data-resource-open": UI_GALLERY_ID, title: "Browse UI components", "aria-current": page === "gallery" ? "page" : false
      })
    ])
  ]).html;
}

export function renderGalleryPage(options: ResourcePanelOptions): string {
  return htmlUiAdapter.element("div", { class: "resource-definition gallery-page" }, [
    { html: renderResourceNavigation(options, "gallery") },
    htmlUiAdapter.element("div", { "data-ui-gallery": true }, [
      renderFeedback(htmlUiAdapter, ui.Loading({ label: "Loading components…" }))
    ])
  ]).html;
}

interface ResourceGroup {
  path: string;
  label: string;
  type: string;
  count: number;
  entries: string;
  namespace?: boolean;
  controls?: HtmlFragment[];
  pack?: { id: string; version: string; controls: HtmlFragment[] };
}

/** Search and expansion use the same node key for categories, namespaces and packs. */
function renderResourceGroup(group: ResourceGroup, collapsed: Set<string>): string {
  const { path, label, type, count, pack, namespace } = group;
  const adapter = htmlUiAdapter;
  const summary = TraceCollapsibleTrigger(adapter, [
    adapter.element("span", { class: "resource-group-toggle", "data-resource-toggle": path }, [label]),
    ...(pack?.version ? [renderFeedback(adapter, ui.Badge({ text: pack.version }), { class: "resource-pack-version" })] : []),
    renderFeedback(adapter, ui.Badge({ text: String(count) }), { class: "resource-count" }),
    ...(group.controls ?? pack?.controls ?? []),
    adapter.element("span", { class: "resource-group-chevron", "data-ui-motion": "transition", "aria-hidden": "true" }, [TraceIcon(adapter, "chevron-down")])
  ]);
  const body = [Trace(adapter, [{ html: group.entries }])];
  if (!namespace && !pack && !count && !group.entries) body.push(renderFeedback(adapter, ui.Empty({ text: `No ${path} resources found.` }), { class: "resource-empty" }));
  return TraceCollapsible(adapter, summary, body, {
    class: pack ? "resource-group resource-pack" : namespace ? "resource-group resource-api-node" : "resource-group",
    "data-resource-group": pack ? "Skill" : path, "data-resource-node": path, "data-resource-type": type,
    "data-resource-pack": pack?.id ?? false, open: !collapsed.has(path)
  }).html;
}

function resourceEmpty(message: string, attributes: ComponentAttributes = {}): string {
  return renderFeedback(htmlUiAdapter, ui.Empty({ text: message }), { class: "resource-empty", ...attributes }).html;
}


/**
 * Lightweight lexical colouring for the read-only source preview, shared by both pages.
 * A declaration also colours the two positions that make it read as a signature — the
 * called name and the name before its type — so a reference row matches the API rows
 * beside it instead of staying flat.
 */
export function highlightResourceSource(source: string, declaration = false): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\b[A-Za-z_$][\w$]*\b|\b\d+(?:\.\d+)?\b|[^A-Za-z_$\d"'`/]+|./g, (token: string, offset: number) => {
    const name = declaration && /^[A-Za-z_$][\w$]*$/.test(token);
    const rest = name ? source.slice(offset + token.length) : "";
    const kind = token.startsWith("//") || token.startsWith("/*") ? "comment"
      : /^["'`]/.test(token) ? "string"
      : /^(?:import|from|export|default|async|await|function|return|const|let|var|if|else|throw|new|type|interface|extends|typeof|keyof|as|class|namespace|static|readonly|declare|abstract|implements|enum)$/.test(token) ? "keyword"
      : /^(?:true|false|null|undefined)$/.test(token) ? "bool"
      : name && /^\s*\(/.test(rest) ? "function"
      : name && /^\s*\??\s*:/.test(rest) ? "propertyName"
      : /^(?:string|number|boolean|void|unknown|never|any|bigint|[A-Z][\w$]*)$/.test(token) ? "typeName"
      : /^\d/.test(token) ? "number" : undefined;
    const text = escapeResourceHtml(token);
    return kind ? `<span class="tok-${kind}">${text}</span>` : text;
  });
}


export function apiEntries(entry: ResourceEntry): ResourceEntry[] {
  return entry.apiFunctions?.length ? entry.apiFunctions.map(item => ({ ...entry, ...item, displayName: item.name.split(".").at(-1)! })) : [entry];
}


export function apiDisplayName(entry: ResourceEntry): string {
  if (entry.displayName) return entry.displayName;
  return entry.kind === "api" ? entry.name.split(".").at(-1)! : entry.name;
}


export function highlightApiType(type: string): string {
  return [...type.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_][\w.]*|[^A-Za-z_'"]+/g)]
    .map(([token]) => /^['"]/.test(token) ? `<span class="tok-string">${escapeResourceHtml(token)}</span>`
      : /^[A-Za-z_]/.test(token) ? `<span class="tok-typeName">${escapeResourceHtml(token)}</span>` : escapeResourceHtml(token)).join("");
}


/** Both pages render signatures from callable or statically extracted file metadata. */
export function renderApiSignature(entry: ResourceEntry, shortName = false): string {
  const api = entry.api;
  if (!api) return escapeResourceHtml(entry.name);
  return `<span class="tok-function">${escapeResourceHtml(shortName ? apiDisplayName(entry) : entry.name)}</span>${api.typeParameters ? highlightApiType(api.typeParameters) : ""}(`
    + api.parameters.map((parameter) => `<span class="tok-propertyName">${escapeResourceHtml(parameter.name)}</span>${parameter.required ? "" : "?"}: ${highlightApiType(parameter.type)}`
      + (parameter.defaultValue === undefined ? "" : ` = ${highlightResourceSource(parameter.defaultValue)}`)).join(", ")
    + `) -&gt; ${highlightApiType(api.returnType)}`;
}


function resourceToggleButton(attributes: ComponentAttributes, label: string, expanded: boolean): HtmlFragment {
  const title = `${expanded ? "Collapse" : "Expand"} ${label}`;
  return renderUiButton(htmlUiAdapter, ui.Button({ action: "toggle", label: title }), {
    class: "resource-icon-button", ...attributes, "data-resource-toggle-label": label, title, "aria-label": title, "aria-expanded": String(expanded)
  }, [
    htmlUiAdapter.element("span", { "data-resource-icon": "collapse-all", hidden: !expanded }, [TraceIcon(htmlUiAdapter, "collapse-all")]),
    htmlUiAdapter.element("span", { "data-resource-icon": "expand-all", hidden: expanded }, [TraceIcon(htmlUiAdapter, "expand-all")])
  ]);
}


function resourceRefreshButton(prefix: string): HtmlFragment {
  return resourceIconButton(prefix + ".reloadMethods", "Refresh", "refresh");
}

function resourceIconButton(command: string, label: string, icon: string, attributes: ComponentAttributes = {}): HtmlFragment {
  return renderUiButton(htmlUiAdapter, ui.Button({ action: command, icon, label, iconOnly: true }), {
    class: "resource-icon-button", "data-resource-command": command, ...attributes
  });
}


/** The installed release line shown beside a pack name. */
export function resourcePackVersion(pack: Pick<ResourcePackRef, "upstreamVersion" | "releaseTag" | "commit">): string {
  if (pack.releaseTag) return pack.releaseTag;
  if (pack.upstreamVersion) return `v${pack.upstreamVersion.replace(/^v/i, "")}`;
  return pack.commit ? `@${pack.commit.slice(0, 7)}` : "";
}


function renderSkillPack(pack: ResourcePackRef, entries: readonly ResourceEntry[], collapsed: Set<string>, prefix: string): string {
  const node = `Skill/${pack.id}`;
  const version = resourcePackVersion(pack);
  const iconButton = (command: string, icon: string, title: string) =>
    ui.Button({ action: `${prefix}.${command}`, label: title, icon, iconOnly: true });
  const buttons = [
    ...(pack.updatable ? [iconButton("checkSkillPack", "search", "Check for updates"), iconButton("upgradeSkillPack", "cloud-download", `Update ${pack.name} to the latest GitHub version`)] : []),
    ...(pack.install ? [iconButton("installSkillPack", "play", `Run install.mjs for ${pack.name}`)] : []),
    ...(pack.update ? [iconButton("updateSkillPack", "refresh", `Run update.mjs for ${pack.name}`)] : [])
  ];
  const controls: HtmlFragment[] = [];
  if (buttons.length) controls.push(renderToolbar(htmlUiAdapter, ui.Toolbar({ label: `${pack.name} actions`, children: buttons }),
    { class: "resource-group-actions" }, button => renderUiButton(htmlUiAdapter, button, {
      class: "resource-icon-button", "data-resource-command": button.action, "data-resource-pack": pack.id, "data-resource-kind": "skill"
    }), "span"));
  const skills = entries.flatMap((entry) => (skillEntryId(entry) ? [entry] : []));
  const shown = skills.filter((entry) => !entry.hidden).length;
  controls.push(Checkbox(htmlUiAdapter, {
    class: "resource-pack-visibility", "data-resource-command": `${prefix}.toggleSkillPackVisibility`,
    "data-resource-pack": pack.id, "data-resource-kind": "skill",
    title: "Show this pack's Skills in the Input skills menu", "aria-label": "Show this pack's Skills in the Input skills menu",
    checked: skills.length > 0 && shown === skills.length, disabled: !skills.length,
    "data-resource-indeterminate": shown > 0 && shown < skills.length ? "1" : false
  }));
  return renderResourceGroup({
    path: node, label: pack.name, type: "skill", count: entries.length,
    pack: { id: pack.id, version, controls },
    entries: [...entries].sort((left, right) => left.name.localeCompare(right.name))
      .map(entry => renderResourceEntry(entry, prefix, "tree")).join("")
  }, collapsed);
}


export function countTreeNodeEntries(node: ResourceTreeNode): number {
  return node.entries.filter(entry => entry.apiModule?.public !== false).length + [...node.children.values()].reduce((total, child) => total + countTreeNodeEntries(child), 0);
}


export function newTreeNode(label: string, path: string): ResourceTreeNode {
  return { label, path, entries: [], children: new Map() };
}


/** Entries sharing a namespace branch are nested, so a dotted name becomes collapsible levels. */
export function buildResourceTree(root: ResourceTreeNode, entries: ReadonlyArray<{ entry: ResourceEntry; parts: readonly string[] }>): ResourceTreeNode {
  for (const { entry, parts } of entries) {
    let node = root;
    for (const part of parts) {
      // A "." root is the API page's top level, so its namespaces are not prefixed with it.
      const path = node.path === "." ? part : `${node.path}.${part}`;
      node.children.set(part, node.children.get(part) ?? newTreeNode(part, path));
      node = node.children.get(part)!;
    }
    node.entries.push(entry);
  }
  return root;
}


/** Every member name a reference module documents, nested members included, so a
 * search for `readFile` finds `node:fs/promises` rather than nothing. */
export function referenceMemberNames(members: readonly ApiReferenceMember[], names: string[] = []): string[] {
  for (const member of members) {
    names.push(member.name);
    if (member.members) referenceMemberNames(member.members, names);
  }
  return names;
}


/** The text one row is searched by. */
export function resourceSearchText(entry: ResourceEntry): string {
  return [entry.name, entry.description ?? "", entry.apiFunctions?.map(item => item.api.signature).join(" ") ?? entry.api?.signature ?? "", ...(entry.reference ? referenceMemberNames(entry.reference.members) : [])].join(" ");
}


/** Only a managed file on disk can be revised in Dext; built-in and read-only
 * reference entries have nothing to rewrite. */
export function editableResource(entry: ResourceEntry): boolean {
  return !entry.reference && Boolean(entry.source.path) && entry.source.kind === entry.scope;
}

const API_ACTIONS = [
  { action: "openResourceSource", label: "Open source", icon: "file-code" },
  { action: "editResourceDocument", label: "Edit in Dext", icon: "edit", description: "Describe changes to this API" },
  { action: "refactorApi", label: "Refactor", icon: "wand", description: "Reorganize the API while preserving its behavior" },
  { action: "apiFlow", label: "Flow in Code", icon: "type-hierarchy" }
] as const;

const MODULE_ACTIONS = [
  API_ACTIONS[0],
  { action: "apiReferences", label: "Find references", icon: "references" },
  { action: "formatApi", label: "Format module", icon: "indent" },
  API_ACTIONS[2], API_ACTIONS[3]
] as const;

function renderResourceActions(entry: ResourceEntry, prefix: string): HtmlFragment[] {
  if (!editableResource(entry)) return [];
  const actions = [
    ...(entry.kind === "api" ? [
      ...(entry.apiModule?.public === false ? MODULE_ACTIONS : API_ACTIONS),
      { action: "checkApi", label: "Check API structure", icon: "checklist" }
    ] : [
      { action: "editResourceDocument", label: "Edit in Dext", icon: "edit" },
      { action: "openResourceSource", label: "Open file", icon: "file" }
    ]),
    { action: "openResourceFolder", label: "Open containing folder", icon: "folder-opened" },
    ...(entry.apiModule?.public === false ? [] : [{ action: "deleteResource", label: "Delete resource", icon: "trash" }])
  ];
  const buttons = actions.map(({ action, label, icon }) =>
    ui.Button({ action: prefix + "." + action, label, icon, iconOnly: true }));
  return [renderToolbar(htmlUiAdapter, ui.Toolbar({ label: "Resource actions", children: buttons }),
    { class: "resource-entry-actions" }, button => renderUiButton(htmlUiAdapter, button, {
      class: button.action.endsWith(".deleteResource") ? "resource-icon-button resource-delete" : "resource-icon-button",
      "data-resource-command": button.action, "data-resource-id": entry.id
    }), "span")];
}

/** A Skill's Input-menu visibility. Always visible, unlike the hover toolbar,
 * so its state reads at a glance. */
function renderSkillVisibility(entry: ResourceEntry, prefix: string): HtmlFragment[] {
  if (!skillEntryId(entry)) return [];
  const label = "Show in the Input skills menu";
  return [Checkbox(htmlUiAdapter, {
    class: "resource-entry-visibility", "data-resource-command": `${prefix}.toggleSkillVisibility`,
    "data-resource-id": entry.id, title: label, "aria-label": label, checked: !entry.hidden
  })];
}

/** The declarations a reference row shows, the way a callable row shows its own
 * signature: a module's own functions, or the constructor and methods beneath a
 * class or namespace global, which is where that name is actually called. */
export function referenceSignatures(module: ApiReferenceModule, limit = 3): string[] {
  const callable = (member: ApiReferenceMember) => member.kind === "function" || member.kind === "method" || member.kind === "constructor";
  return module.members.flatMap((member) => callable(member) ? [member] : (member.members ?? []).filter(callable))
    .slice(0, limit)
    .map((member) => member.signature.split("\n")[0]!);
}


function renderResourceEntry(entry: ResourceEntry, prefix: string, layout: "flat" | "tree"): string {
  const flat = layout === "flat";
  const signatures = flat ? [] : entry.api ? apiEntries(entry).map(item => renderApiSignature(item, true))
    : entry.reference ? referenceSignatures(entry.reference).map((signature) => highlightResourceSource(signature, true))
    : [];
  const adapter = htmlUiAdapter;
  const name = adapter.element("span", { class: "resource-name" }, [flat ? entry.name : apiDisplayName(entry)]);
  const status = entry.apiCheck;
  const badges = status === undefined ? [] : [renderFeedback(adapter, ui.Badge({
    text: status === "unavailable" ? "Check unavailable" : status ? `${status} findings` : "Checked ✓"
  }))];
  const open = renderUiButton(adapter, ui.Button({ action: "open", label: entry.name }), { "data-resource-open": entry.id }, [
    adapter.element("span", { class: "resource-entry-heading" }, [name, ...badges]),
    ...(signatures.length ? [adapter.markup("code", { class: "resource-entry-signature" }, signatures.join("<br>"), [])] : []),
    ...(entry.description ? [adapter.element("span", { class: "resource-description" }, [entry.description])] : [])
  ], "navigation");
  return TraceLine(adapter, [open, ...renderSkillVisibility(entry, prefix), ...renderResourceActions(entry, prefix)], {
    class: "resource-entry", "data-resource-search-text": entry.apiModule?.public === false ? false : flat ? `${entry.name} ${entry.description ?? ""}` : resourceSearchText(entry),
    "data-resource-id": entry.id, "data-resource-path": flat ? entry.path : false
  }).html;
}


function namespaceActions(node: ResourceTreeNode, prefix: string): HtmlFragment[] {
  const entry = node.entries.find(item => item.apiModule?.public) ?? node.entries.find(item => item.apiModule);
  if (!entry || entry.apiModule?.namespace === ".") return [];
  const attrs = { "data-resource-id": entry.id, "data-resource-path": entry.apiModule!.namespace };
  return [htmlUiAdapter.element("span", { class: "resource-group-actions" }, [
    resourceIconButton(prefix + ".checkNamespace", "Check namespace", "checklist", attrs),
    resourceIconButton(prefix + ".formatNamespace", "Format namespace", "indent", attrs),
    resourceIconButton(prefix + ".refactorNamespace", "Refactor namespace", "wand", attrs)
  ])];
}

function renderModules(modules: ResourceEntry[], prefix: string) {
  if (!modules.length) return "";
  const adapter = htmlUiAdapter;
  const group = modules[0]!.apiModule!.namespace;
  const tree = buildResourceTree(newTreeNode("Modules", "."), modules.map(entry => ({
    entry, parts: resourceDirectorySegments("api", entry.path).slice(group === "." ? 0 : group.split("/").length)
  })));
  function folder(node: ResourceTreeNode, directory: string): HtmlFragment {
    const rows = node.entries.map(entry => ({ html: renderResourceEntry({ ...entry, displayName: entry.path.split("/").at(-1)! }, prefix, "tree") }));
    const children = [...node.children.values()].map(child => folder(child, directory ? directory + "/" + child.label : child.label));
    const member = node !== tree && modules.find(entry => entry.path.startsWith(directory + "/"));
    const actions = member ? [resourceIconButton(prefix + ".refactorDirectory", "Refactor directory", "wand",
      { "data-resource-id": member.id, "data-resource-path": directory })] : [];
    const findings = node === tree ? modules.reduce((sum, entry) => sum + (typeof entry.apiCheck === "number" ? entry.apiCheck : 0), 0) : 0;
    const label = node === tree ? `Modules (${modules.length})${findings ? ` · ${findings} findings` : ""}` : node.label;
    return TraceCollapsible(adapter, TraceCollapsibleTrigger(adapter, [label, ...actions]),
      [...(rows.length ? [Trace(adapter, rows)] : []), ...children],
      { class: "resource-modules", "data-api-modules": node === tree });
  }
  return folder(tree, group === "." ? "" : group).html;
}

export function renderTreeContents(node: ResourceTreeNode, collapsed: Set<string>, type: string, prefix = "dext"): string {
  return node.entries.filter(entry => entry.apiModule?.public !== false).sort((left, right) => left.name.localeCompare(right.name)).map((entry) => renderResourceEntry(entry, prefix, "tree")).join("")
    + renderModules(node.entries.filter(entry => entry.apiModule?.public === false), prefix)
    + [...node.children.values()].sort((left, right) => left.label.localeCompare(right.label)).map((child) => renderTreeNode(child, collapsed, type, prefix)).join("");
}


export function renderTreeNode(node: ResourceTreeNode, collapsed: Set<string>, type: string, prefix = "dext"): string {
  return renderResourceGroup({
    path: node.path, label: node.label, type, count: countTreeNodeEntries(node), namespace: true,
    controls: namespaceActions(node, prefix), entries: renderTreeContents(node, collapsed, type, prefix)
  }, collapsed);
}

export function renderApiTree(document: ResourceListDocument, collapsed: Set<string>, prefix = "dext"): string {
  const root = buildResourceTree(newTreeNode("", "."),
    document.groups.flatMap((group) => group.entries.map((entry) => ({ entry, parts: group.label === "." ? [] : group.label.split(".") }))));
  // Keep the synthetic Top level group limited to APIs without a namespace. Namespace
  // groups such as node and ui are siblings of it, rather than nested beneath it.
  const topLevel = renderResourceGroup({
    path: ".", label: "Top level", type: "api", count: root.entries.length, namespace: true,
    entries: root.entries.sort((left, right) => left.name.localeCompare(right.name))
      .map(entry => renderResourceEntry(entry, prefix, "tree")).join("")
  }, collapsed);
  return topLevel + [...root.children.values()].sort((left, right) => left.label.localeCompare(right.label)).map((node) => renderTreeNode(node, collapsed, "api", prefix)).join("");
}


/**
 * The Resources page keeps one category per kind and nests each category's own namespaces, so
 * `dev.feat` reads as `dev` with `feat` beneath it instead of one flat list.
 */
export function renderCategoryTree(document: ResourceListDocument, collapsed: Set<string>, prefix = "dext"): string {
  return document.groups.map((group) => {
    const kind = resourceKindForLabel(group.label);
    const type = kind ?? "";
    const packs = new Map<string, { pack: ResourcePackRef; entries: ResourceEntry[] }>();
    const loose: ResourceEntry[] = [];
    for (const entry of group.entries) {
      if (kind === "skill" && entry.pack) {
        const current = packs.get(entry.pack.id) ?? { pack: entry.pack, entries: [] };
        current.entries.push(entry);
        packs.set(entry.pack.id, current);
      } else loose.push(entry);
    }
    const root = buildResourceTree(newTreeNode("", group.label),
      loose.map((entry) => ({ entry, parts: categoryTreePath(entry, kind) })));
    const packHtml = kind === "skill"
      ? [...packs.values()].sort((left, right) => left.pack.name.localeCompare(right.pack.name))
        .map(({ pack, entries }) => renderSkillPack(pack, entries, collapsed, prefix)).join("")
      : "";
    return renderResourceGroup({
      path: group.label, label: group.label, type, count: countTreeNodeEntries(root) + (group.entries.length - loose.length), controls: namespaceActions(root, prefix),
      entries: packHtml + renderTreeContents(root, collapsed, type, prefix)
    }, collapsed);
  }).join("");
}


/** Renders the list page for API or Global Resources, preserving search, grouping and refresh. */
export function renderResourceList(document: ResourceListDocument, options: ResourcePanelOptions = {}): string {
  const prefix = options.commandPrefix ?? "dext";
  const collapsed = new Set(options.collapsed ?? []);
  const groups = options.apiTree ? renderApiTree(document, collapsed, prefix)
    : options.categoryTree ? renderCategoryTree(document, collapsed, prefix)
    : document.groups.map(group => renderResourceGroup({
      path: group.label, label: group.label === "." ? "Top level" : group.label, count: group.entries.length,
      type: document.kind === "api" ? "api" : options.createKinds?.find(kind => RESOURCE_LABELS[kind] === group.label) ?? "",
      entries: group.entries.map(entry => renderResourceEntry(entry, prefix, "flat")).join("")
    }, collapsed)).join("");
  const directory = document.scope === "project" ? "Open project resources folder"
    : document.scope === "global" ? "Open global resources folder" : "Open resources folder";
  const controls = ui.Toolbar({ label: "Resource list controls", children: [
    ui.SearchInput({ name: "query", label: "Search resources", required: false,
      defaultValue: document.query, placeholder: "Search by name or description" }),
    ui.Button({ action: prefix + ".reloadMethods", label: "Refresh", icon: "refresh", iconOnly: true }),
    ...(document.groups.some(group => group.entries.some(entry => entry.kind === "api" && editableResource(entry)))
      ? [ui.Button({ action: prefix + ".checkApis", label: "Check all APIs", icon: "checklist", iconOnly: true })] : []),
    ...(options.openResourceDirectory ? [ui.Button({ action: prefix + ".listResources", label: "List resources in Code", icon: "code", iconOnly: true }),
      ui.Button({ action: prefix + ".openResourceDirectory",
      label: directory, icon: "folder-opened", iconOnly: true })] : []),
    ...(options.createKinds?.length ? [ui.Menu({ id: "resource-create-menu", label: "New resource", items: options.createKinds.map(kind =>
      ({ action: kind, label: "New " + RESOURCE_LABELS[kind] })) })] : []),
    ...(!options.createKinds ? [ui.Button({ action: "toggle", label: "all" })] : [])
  ] });
  const toolbar = renderToolbar(htmlUiAdapter, controls, { class: "resource-toolbar" }, node => {
    if (node.type === "SearchInput") return renderTextControl(htmlUiAdapter, node, { "data-resource-search": true });
    if (node.type === "Menu") return htmlUiAdapter.element("div", { class: "resource-create" }, [
      MenuTrigger(htmlUiAdapter, node.id, {
        class: "resource-icon-button", popovertarget: node.id, "aria-label": node.label, title: node.label
      }, [TraceIcon(htmlUiAdapter, "add")]),
      Menu(htmlUiAdapter, node.label, { id: node.id, popover: "auto", hidden: false },
        node.items.map((item, index) => MenuItem(htmlUiAdapter, {
          autofocus: index === 0, "data-resource-command": prefix + ".newResource",
          "data-resource-kind": item.action, "data-resource-type": item.action
        }, [item.label])))
    ]);
    if (node.action === "toggle") return htmlUiAdapter.element("span", { class: "resource-tree-actions" }, [
      resourceToggleButton({ "data-resource-toggle-all": "toggle" }, node.label, true)
    ]);
    return renderUiButton(htmlUiAdapter, node, { class: "resource-icon-button", "data-resource-command": node.action });
  }, "header", resourceScopeSwitch(options));
  const heading = htmlUiAdapter.element("h1", {}, [options.title ?? (document.kind === "api" ? "APIs" : RESOURCE_LABELS[document.kind])]);
  return htmlUiAdapter.element("div", {
    class: "resource-panel", "data-resource-kind": document.kind, "data-resource-scope": document.scope
  }, [
    { html: renderResourceNavigation(options, "list") },
    ...(!options.navigation ? [heading, toolbar] : options.title === "Resources" ? [toolbar] : [toolbar, heading]),
    { html: groups || resourceEmpty(`No ${RESOURCE_LABELS[document.kind]} resources found.`) },
    { html: resourceEmpty("No matching resources.", { "data-resource-no-results": true, hidden: true }) }
  ]).html;
}


/** A resource that disappeared keeps its stable key and shows a recoverable error instead. */
export function renderResourceError(id: string, message: string, options: ResourcePanelOptions = {}): string {
  const prefix = options.commandPrefix ?? "dext";
  return htmlUiAdapter.element("div", { class: "resource-panel resource-error", "data-resource-id": id, "data-resource-error": "1" }, [
    { html: renderResourceNavigation(options, "detail") },
    htmlUiAdapter.element("header", { class: "resource-toolbar" }, [
      htmlUiAdapter.element("h2", { "aria-current": "page" }, [id]), ...(id.startsWith("api:") ? [] : resourceScopeSwitch(options)), resourceRefreshButton(prefix)
    ]),
    Alert(htmlUiAdapter, message, { role: false })
  ]).html;
}


/** The sections a reference module's own members are grouped into, in reading order. */
export const REFERENCE_MEMBER_GROUPS: ReadonlyArray<{ label: string; kinds: readonly string[] }> = [
  { label: "Functions", kinds: ["function", "method"] },
  { label: "Classes", kinds: ["class"] },
  { label: "Namespaces and objects", kinds: ["namespace"] },
  { label: "Values", kinds: ["variable"] },
  { label: "Types", kinds: ["interface", "type", "enum"] }
];


function referenceMembers(members: readonly ApiReferenceMember[], anchors = false): HtmlFragment {
  const { element, markup } = htmlUiAdapter;
  return element("ul", { class: "resource-api-members" }, members.map(member => {
    const content = [markup("code", { class: "resource-api-member-signature" }, highlightResourceSource(member.signature, true), [])];
    if (member.documentation) content.push(element("div", { class: "resource-api-documentation" }, [member.documentation]));
    if (member.params?.length) content.push(DefinitionList(htmlUiAdapter, member.params.map(parameter => ({
      term: [Code(htmlUiAdapter, parameter.name)], description: [parameter.text]
    })), { class: "resource-api-params" }));
    if (member.returns) content.push(element("p", { class: "resource-api-returns" }, [
      renderFeedback(htmlUiAdapter, ui.Badge({ text: "Returns" }), { class: "resource-api-tag" }), " ", member.returns
    ]));
    if (member.deprecated) content.push(element("p", { class: "resource-api-deprecated" }, [
      renderFeedback(htmlUiAdapter, ui.Badge({ text: "Deprecated" }), { class: "resource-api-tag" }), " ", member.deprecated
    ]));
    if (member.example) content.push(CodeBlock(htmlUiAdapter, ui.CodeBlock({ code: member.example }), { class: "resource-api-example" }));
    if (member.members?.length) content.push(referenceMembers(member.members));
    return element("li", {
      class: "resource-api-member", "data-resource-member": member.name, id: anchors && "ui-type-" + member.name
    }, content);
  }));
}

function referenceModule(module: ApiReferenceModule): HtmlFragment {
  const { element } = htmlUiAdapter;
  const content = [element("p", { class: "resource-api-specifier" }, [
    Code(htmlUiAdapter, module.id), renderUiButton(htmlUiAdapter, ui.Button({ action: "copy", label: "Copy" }), { class: "resource-api-copy", "data-resource-copy": module.id })
  ])];
  if (module.documentation) content.push(element("div", { class: "resource-api-documentation" }, [module.documentation]));
  // A global with one namesake declaration needs no group heading.
  if (module.members.length === 1 && module.members[0]!.name === module.name) {
    content.push(referenceMembers(module.members));
  } else {
    for (const group of REFERENCE_MEMBER_GROUPS) {
      const entries = module.members.filter(member => group.kinds.includes(member.kind));
      if (entries.length) content.push(element("h3", {}, [group.label]), referenceMembers(entries));
    }
  }
  return element("section", { class: "resource-api-reference" }, content);
}

function apiDocumentation(item: ResourceEntry, insert?: HtmlFragment): HtmlFragment[] {
  const { api } = item;
  if (!api) return [];
  const { element, markup } = htmlUiAdapter;
  const parameters = api.parameters.length ? Table(htmlUiAdapter, ui.Table({
    label: "Parameters", columns: ["Parameter", "Description"],
    rows: api.parameters.map(parameter => [parameter.name, parameter.description ?? "No description provided."])
  }), {
    cell: (value, row, column) => {
      const parameter = api.parameters[row]!;
      if (column === 0) return [
        Code(htmlUiAdapter, value, { class: "tok-propertyName" }), " ",
        markup("code", { class: "resource-api-type" }, highlightApiType(parameter.type), []),
        ...(parameter.required ? [] : [" ", element("em", {}, ["(optional)"])])
      ];
      return parameter.defaultValue === undefined ? [value] : [value, " ", element("span", { class: "resource-api-default" }, [
        "Default: ", markup("code", {}, highlightResourceSource(parameter.defaultValue), [])
      ])];
    }
  }) : element("p", {}, ["This API takes no parameters."]);
  return [element("section", { class: "resource-api-docs" }, [
    ...(item.description ? [element("p", { class: "resource-api-documentation" }, [item.description])] : []),
    element("p", { class: "resource-api-signature" }, [markup("code", {}, renderApiSignature(item), []), ...(insert ? [insert] : [])]),
    element("h3", {}, ["Parameters"]), parameters,
    element("h3", {}, ["Returns"]), element("p", {}, [
      markup("code", { class: "resource-result-type", title: "Returned by " + api.signature }, highlightApiType(api.returnType), [])
    ])
  ])];
}

/** Renders one resource definition with its originating file for the source jump. */
export function renderResourceDefinition(document: ResourceDefinitionDocument, options: ResourcePanelOptions = {}): string {
  const prefix = options.commandPrefix ?? "dext";
  const { entry } = document;
  const editable = editableResource(entry);
  const managedApi = editable && entry.kind === "api";
  const helper = entry.apiModule?.public === false;
  const insert = managedApi && !helper ? resourceIconButton(prefix + ".insertResourceReference", "Insert reference", "insert", {
    "data-resource-id": entry.id
  }) : undefined;
  const apiDetails = entry.kind === "api" ? apiEntries(entry).flatMap(item =>
    apiDocumentation(item, item.name === entry.name ? insert : undefined)) : [];
  const apiTypes = entry.apiTypes?.length
    ? Section(htmlUiAdapter, [
      Navigation(htmlUiAdapter, "Display types", { class: "resource-api-type-index" }, entry.apiTypes.map(({ name }) =>
        htmlUiAdapter.element("a", { href: `#ui-type-${name}` }, [name]))),
      referenceMembers(entry.apiTypes, true)
    ], { title: "Types", attributes: { class: "resource-api-reference" } })
    : "";
  const apiExample = entry.apiExample
    ? Section(htmlUiAdapter, [CodeBlock(htmlUiAdapter, ui.CodeBlock({ code: entry.apiExample }), { class: "resource-api-example" })],
      { title: "Example", attributes: { class: "resource-api-reference" } })
    : "";
  const referenceDetails = entry.reference ? referenceModule(entry.reference) : "";
  // A flow without source (a built-in or a reference entry) has no module to analyse.
  const flow = entry.apiFlow ? renderApiFlow(entry.apiFlow, entry.name, managedApi ? { id: entry.id, prefix, module: helper } : undefined) : "";
  // A reference entry is documentation rather than a file: it has no Dext call to
  // insert and no source to open, and its own section is the whole page.
  const controls = ui.Toolbar({ label: "Resource details", children: entry.reference
    ? [ui.Badge({ text: "TypeScript declaration" })]
    : managedApi ? (helper ? MODULE_ACTIONS : API_ACTIONS).map(action => ui.Button(action)) : [
      ...(entry.source.path ? [ui.Button({ action: "openResourceSource", label: "Open source" })] : []),
      ...(editable ? [ui.Button({ action: "editResourceDocument", label: "Edit in Dext" })] : []),
      ui.Button({ action: "insertResourceReference", label: "Insert reference" })
    ] });
  const source = entry.reference || !document.content ? "" : resourceSource("Source", document.content, entry.kind === "api", true);
  const toolbar = renderToolbar(htmlUiAdapter, controls, { class: "resource-toolbar" }, node => node.type === "Badge"
    ? renderFeedback(htmlUiAdapter, node, { class: "resource-source" })
    : renderUiButton(htmlUiAdapter, node, { "data-resource-command": prefix + "." + node.action,
      ...(node.action === "openResourceSource" ? { "data-resource-path": entry.source.path! } : { "data-resource-id": entry.id })
    }), "header", [htmlUiAdapter.element("h2", { "aria-current": options.navigation ? "page" : false }, [entry.name]),
      ...(entry.kind === "api" ? [] : resourceScopeSwitch(options))], managedApi ? { class: "resource-api-actions" } : undefined);
  return htmlUiAdapter.element("div", { class: "resource-definition", "data-resource-id": entry.id }, [
    { html: renderResourceNavigation(options, "detail") }, toolbar, ...apiDetails, ...(!apiDetails.length && insert ? [insert] : []), apiTypes, apiExample,
    { html: flow }, referenceDetails, source
  ]).html;
}

function resourceSource(title: string, content: string, highlight: boolean, exposeSource = false): HtmlFragment {
  const code = highlight ? [htmlUiAdapter.markup("code", {}, highlightResourceSource(content), [])] : ui.CodeBlock({ code: content });
  const block = CodeBlock(htmlUiAdapter, code, { class: "resource-content", "data-resource-source": exposeSource ? content : false });
  return Section(htmlUiAdapter, [block], { title, headingAttributes: { class: "resource-source-heading" } });
}
