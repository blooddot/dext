import type { ApiReferenceMember, ApiReferenceModule } from "../../workflow/contracts/apiReference.js";
import type { ApiFlow } from "../../workflow/contracts/apiFlow.js";
import { skillEntryId, type ResourceDefinitionDocument, type ResourceEntry, type ResourceListDocument, type ResourcePackRef, type ResourcePanelOptions, type ResourceTreeNode } from "../contracts/resourceDocuments.js";
import { RESOURCE_LABELS, RESOURCE_PAGE_LABELS, resourceDirectorySegments, type ResourceKind, type ResourcePage } from "../contracts/resourceSession.js";
import { renderApiFlow } from "./apiFlowDiagram.js";
import { escapeHtml as escapeResourceHtml } from "../../../shared/lib/html.js";
import { htmlUiAdapter, type HtmlFragment } from "../../../shared/lib/ui/htmlUiAdapter.js";
import { Code, CodeBlock, DefinitionList } from "../../../shared/lib/ui/content/contentComponents.js";
import { Section, Toolbar } from "../../../shared/lib/ui/layout/layoutComponents.js";
import { Alert, Badge, Empty } from "../../../shared/lib/ui/feedback/feedbackComponents.js";
import { Button, Checkbox, IconButton } from "../../../shared/lib/ui/input/nativeControls.js";
import { Input } from "../../../shared/lib/ui/input/formComponents.js";
import { Navigation } from "../../../shared/lib/ui/navigation/navigationComponents.js";
import type { ComponentAttributes } from "../../../shared/lib/ui/renderAdapter.js";
import { Trace, TraceCollapsible, TraceCollapsibleTrigger, TraceIcon, TraceLine } from "../../../shared/lib/ui/content/traceComponents.js";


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

export function renderResourceNavigation(options: ResourcePanelOptions): string {
  const navigation = options.navigation;
  if (!navigation) return "";
  const adapter = htmlUiAdapter;
  const scope = options.scope && options.availableScopes?.length
    ? [adapter.element("span", { class: "resource-scope-switch", role: "group", "aria-label": "Resource scope" },
      options.availableScopes.map((value) => Button(adapter, {
        "data-resource-scope": value, class: value === options.scope ? "is-active" : "", "aria-pressed": String(value === options.scope)
      }, [RESOURCE_PAGE_LABELS[value]])))] : [];
  return Navigation(adapter, "Resource navigation", {
    class: "resource-navigation", "data-resource-scroll": String(navigation.scrollTop),
    "data-resource-state": options.tabState ? JSON.stringify(options.tabState) : false
  }, [
    Button(adapter, { "data-resource-navigate": "back", "aria-label": "Back", title: "Back", disabled: !navigation.canGoBack }, ["←"]),
    Button(adapter, { "data-resource-navigate": "forward", "aria-label": "Forward", title: "Forward", disabled: !navigation.canGoForward }, ["→"]),
    Button(adapter, { class: "resource-navigation-home", "data-resource-navigate": "home" }, [options.title === "Resources" ? "Resources" : "APIs"]),
    ...(navigation.label ? [adapter.element("span", { "aria-hidden": "true" }, ["/"]),
      adapter.element("span", { class: "resource-navigation-current", "aria-current": "page" }, [navigation.label])] : []),
    ...scope
  ]).html;
}

interface ResourceGroup {
  path: string;
  label: string;
  type: string;
  count: number;
  entries: string;
  namespace?: boolean;
  pack?: { id: string; version: string; controls: HtmlFragment[] };
}

/** Search and expansion use the same node key for categories, namespaces and packs. */
function renderResourceGroup(group: ResourceGroup, collapsed: Set<string>): string {
  const { path, label, type, count, pack, namespace } = group;
  const adapter = htmlUiAdapter;
  const summary = TraceCollapsibleTrigger(adapter, [
    adapter.element("span", { class: "resource-group-toggle", "data-resource-toggle": path }, [label]),
    ...(pack?.version ? [Badge(adapter, pack.version, { class: "resource-pack-version" })] : []),
    Badge(adapter, String(count), { class: "resource-count" }),
    ...(pack?.controls ?? []),
    adapter.element("span", { class: "resource-group-chevron", "aria-hidden": "true" }, [TraceIcon(adapter, "chevron-down")])
  ]);
  const body = [Trace(adapter, [{ html: group.entries }])];
  if (!namespace && !pack && !count) body.push(Empty(adapter, `No ${path} resources found.`, { class: "resource-empty" }));
  return TraceCollapsible(adapter, summary, body, {
    class: pack ? "resource-group resource-pack" : namespace ? "resource-group resource-api-node" : "resource-group",
    "data-resource-group": pack ? "Skill" : path, "data-resource-node": path, "data-resource-type": type,
    "data-resource-pack": pack?.id ?? false, open: !collapsed.has(path)
  }).html;
}

function resourceEmpty(message: string, attributes: ComponentAttributes = {}): string {
  return Empty(htmlUiAdapter, message, { class: "resource-empty", ...attributes }).html;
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
  return Button(htmlUiAdapter, {
    class: "resource-icon-button", ...attributes, "data-resource-toggle-label": label, title, "aria-label": title, "aria-expanded": String(expanded)
  }, [
    htmlUiAdapter.element("span", { "data-resource-icon": "collapse-all", hidden: !expanded }, [TraceIcon(htmlUiAdapter, "collapse-all")]),
    htmlUiAdapter.element("span", { "data-resource-icon": "expand-all", hidden: expanded }, [TraceIcon(htmlUiAdapter, "expand-all")])
  ]);
}


function resourceRefreshButton(prefix: string): HtmlFragment {
  return resourceIconButton(`${prefix}.reloadMethods`, "Refresh", "refresh");
}


/** Opens the resource directory for the scope the page is currently showing. */
function resourceDirectoryButton(prefix: string, scope?: ResourcePage): HtmlFragment {
  const label = scope === "project" ? "Open project resources folder" : scope === "global" ? "Open global resources folder" : "Open resources folder";
  return resourceIconButton(`${prefix}.openResourceDirectory`, label, "folder-opened");
}

function resourceIconButton(command: string, label: string, icon: string, attributes: ComponentAttributes = {}): HtmlFragment {
  return IconButton(htmlUiAdapter, icon, label, {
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
    resourceIconButton(`${prefix}.${command}`, title, icon, { "data-resource-pack": pack.id, "data-resource-kind": "skill" });
  const buttons = [
    ...(pack.updatable ? [iconButton("upgradeSkillPack", "cloud-download", `Update ${pack.name} to the latest GitHub version`)] : []),
    ...(pack.install ? [iconButton("installSkillPack", "play", `Run install.mjs for ${pack.name}`)] : []),
    ...(pack.update ? [iconButton("updateSkillPack", "refresh", `Run update.mjs for ${pack.name}`)] : [])
  ];
  const controls: HtmlFragment[] = [];
  if (buttons.length) controls.push(Toolbar(htmlUiAdapter, `${pack.name} actions`, { class: "resource-group-actions" }, buttons, "span"));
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
  return node.entries.length + [...node.children.values()].reduce((total, child) => total + countTreeNodeEntries(child), 0);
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

function renderResourceActions(entry: ResourceEntry, prefix: string): HtmlFragment[] {
  if (!editableResource(entry)) return [];
  const actions = [
    ["editResourceDocument", "Edit in Dext", "edit"],
    ["openResourceSource", "Open file", "file"],
    ["openResourceFolder", "Open containing folder", "folder-opened"],
    ["deleteResource", "Delete resource", "trash"]
  ] as const;
  const buttons = actions.map(([command, label, icon]) =>
    resourceIconButton(`${prefix}.${command}`, label, icon, {
      class: `resource-icon-button${command === "deleteResource" ? " resource-delete" : ""}`, "data-resource-id": entry.id
    })
  );
  return [Toolbar(htmlUiAdapter, "Resource actions", { class: "resource-entry-actions" }, buttons, "span")];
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
  const open = Button(adapter, { "data-resource-open": entry.id }, [
    adapter.element("span", { class: "resource-entry-heading" }, [name]),
    ...(signatures.length ? [adapter.markup("code", { class: "resource-entry-signature" }, signatures.join("<br>"), [])] : []),
    ...(entry.description ? [adapter.element("span", { class: "resource-description" }, [entry.description])] : [])
  ]);
  return TraceLine(adapter, [open, ...renderSkillVisibility(entry, prefix), ...renderResourceActions(entry, prefix)], {
    class: "resource-entry", "data-resource-search-text": flat ? `${entry.name} ${entry.description ?? ""}` : resourceSearchText(entry),
    "data-resource-id": entry.id, "data-resource-path": flat ? entry.path : false
  }).html;
}


export function renderTreeContents(node: ResourceTreeNode, collapsed: Set<string>, type: string, prefix = "dext"): string {
  return [...node.entries].sort((left, right) => left.name.localeCompare(right.name)).map((entry) => renderResourceEntry(entry, prefix, "tree")).join("")
    + [...node.children.values()].sort((left, right) => left.label.localeCompare(right.label)).map((child) => renderTreeNode(child, collapsed, type, prefix)).join("");
}


export function renderTreeNode(node: ResourceTreeNode, collapsed: Set<string>, type: string, prefix = "dext"): string {
  return renderResourceGroup({
    path: node.path, label: node.label, type, count: countTreeNodeEntries(node), namespace: true,
    entries: renderTreeContents(node, collapsed, type, prefix)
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
      path: group.label, label: group.label, type, count: group.entries.length,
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
  const toolbar = Toolbar(htmlUiAdapter, "Resource list controls", { class: "resource-toolbar" }, [
    Input(htmlUiAdapter, { type: "search", "data-resource-search": true, value: document.query,
      placeholder: "Search by name or description", "aria-label": "Search resources" }),
    resourceRefreshButton(prefix),
    ...(options.openResourceDirectory ? [resourceDirectoryButton(prefix, document.scope)] : []),
    ...(options.createKinds ? [] : [htmlUiAdapter.element("span", { class: "resource-tree-actions" }, [
      resourceToggleButton({ "data-resource-toggle-all": "toggle" }, "all", true)
    ])]),
    ...(options.createKinds ?? []).map((kind) => Button(htmlUiAdapter, { class: "resource-create", "data-resource-command": `${prefix}.newResource`,
      "data-resource-kind": kind, "data-resource-type": kind }, [`New ${RESOURCE_LABELS[kind]}`]))
  ], "header");
  return htmlUiAdapter.element("div", {
    class: "resource-panel", "data-resource-kind": document.kind, "data-resource-scope": document.scope
  }, [
    { html: renderResourceNavigation(options) },
    htmlUiAdapter.element("h1", {}, [options.title ?? (document.kind === "api" ? "APIs" : RESOURCE_LABELS[document.kind])]),
    toolbar, { html: groups || resourceEmpty(`No ${RESOURCE_LABELS[document.kind]} resources found.`) },
    { html: resourceEmpty("No matching resources.", { "data-resource-no-results": true, hidden: true }) }
  ]).html;
}


/** A resource that disappeared keeps its stable key and shows a recoverable error instead. */
export function renderResourceError(id: string, message: string, options: ResourcePanelOptions = {}): string {
  const prefix = options.commandPrefix ?? "dext";
  return htmlUiAdapter.element("div", { class: "resource-panel resource-error", "data-resource-id": id, "data-resource-error": "1" }, [
    { html: renderResourceNavigation(options) }, Alert(htmlUiAdapter, message, { role: false }), resourceRefreshButton(prefix)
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
      Badge(htmlUiAdapter, "Returns", { class: "resource-api-tag" }), " ", member.returns
    ]));
    if (member.deprecated) content.push(element("p", { class: "resource-api-deprecated" }, [
      Badge(htmlUiAdapter, "Deprecated", { class: "resource-api-tag" }), " ", member.deprecated
    ]));
    if (member.example) content.push(CodeBlock(htmlUiAdapter, member.example, { class: "resource-api-example" }));
    if (member.members?.length) content.push(referenceMembers(member.members));
    return element("li", {
      class: "resource-api-member", "data-resource-member": member.name, id: anchors && "ui-type-" + member.name
    }, content);
  }));
}

function referenceModule(module: ApiReferenceModule): HtmlFragment {
  const { element } = htmlUiAdapter;
  const content = [element("p", { class: "resource-api-specifier" }, [
    Code(htmlUiAdapter, module.id), Button(htmlUiAdapter, { class: "resource-api-copy", "data-resource-copy": module.id }, ["Copy"])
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

function apiDocumentation(item: ResourceEntry): HtmlFragment[] {
  const { api } = item;
  if (!api) return [];
  const { element, markup } = htmlUiAdapter;
  const parameters = api.parameters.length ? DefinitionList(htmlUiAdapter, api.parameters.map(parameter => ({
    term: [
      Code(htmlUiAdapter, parameter.name, { class: "tok-propertyName" }), " ",
      markup("code", { class: "resource-api-type" }, highlightApiType(parameter.type), []),
      ...(parameter.required ? [] : [" ", element("em", {}, ["(optional)"])])
    ],
    description: [
      parameter.description ?? "No description provided.",
      ...(parameter.defaultValue === undefined ? [] : [" ", element("span", { class: "resource-api-default" }, [
        "Default: ", markup("code", {}, highlightResourceSource(parameter.defaultValue), [])
      ])])
    ]
  }))) : element("p", {}, ["This API takes no parameters."]);
  return [element("section", { class: "resource-api-docs" }, [
    ...(item.description ? [element("p", { class: "resource-api-documentation" }, [item.description])] : []),
    element("p", { class: "resource-api-signature" }, [markup("code", {}, renderApiSignature(item), [])]),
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
  const apiDetails = entry.kind === "api" ? apiEntries(entry).flatMap(apiDocumentation) : [];
  const apiTypes = entry.apiTypes?.length
    ? Section(htmlUiAdapter, [
      Navigation(htmlUiAdapter, "Display types", { class: "resource-api-type-index" }, entry.apiTypes.map(({ name }) =>
        htmlUiAdapter.element("a", { href: `#ui-type-${name}` }, [name]))),
      referenceMembers(entry.apiTypes, true)
    ], { title: "Types", attributes: { class: "resource-api-reference" } })
    : "";
  const apiExample = entry.apiExample
    ? Section(htmlUiAdapter, [CodeBlock(htmlUiAdapter, entry.apiExample, { class: "resource-api-example" })],
      { title: "Example", attributes: { class: "resource-api-reference" } })
    : "";
  const referenceDetails = entry.reference ? referenceModule(entry.reference) : "";
  // A flow without source (a built-in or a reference entry) has no module to analyse.
  const flow = entry.apiFlow ? renderApiFlow(entry.apiFlow, entry.name) : "";
  // A managed file can also be revised in Dext: the same conversation layout the
  // Resources panel uses for a new resource, opened on this document.
  const editable = editableResource(entry);
  // A reference entry is documentation rather than a file: it has no Dext call to
  // insert and no source to open, and its own section is the whole page.
  const actions = [];
  if (entry.reference) {
    actions.push(Badge(htmlUiAdapter, "TypeScript declaration", { class: "resource-source" }));
  } else {
    if (entry.source.path) actions.push(Button(htmlUiAdapter, {
      "data-resource-command": `${prefix}.openResourceSource`, "data-resource-path": entry.source.path
    }, ["Open source"]));
    if (editable) actions.push(Button(htmlUiAdapter, {
      "data-resource-command": `${prefix}.editResourceDocument`, "data-resource-id": entry.id
    }, ["Edit in Dext"]));
    actions.push(Button(htmlUiAdapter, {
      "data-resource-command": `${prefix}.insertResourceReference`, "data-resource-id": entry.id
    }, ["Insert reference"]));
  }
  const source = entry.reference || !document.content ? "" : resourceSource("Source", document.content, entry.kind === "api", true);
  const toolbar = Toolbar(htmlUiAdapter, "Resource details", { class: "resource-toolbar" }, [
    htmlUiAdapter.element("h2", {}, [entry.name]), ...actions
  ], "header");
  return htmlUiAdapter.element("div", { class: "resource-definition", "data-resource-id": entry.id }, [
    { html: renderResourceNavigation(options) }, toolbar, ...apiDetails, apiTypes, apiExample,
    { html: flow }, referenceDetails, source
  ]).html;
}

function resourceSource(title: string, content: string, highlight: boolean, exposeSource = false): HtmlFragment {
  const code = highlight ? [htmlUiAdapter.markup("code", {}, highlightResourceSource(content), [])] : content;
  const block = CodeBlock(htmlUiAdapter, code, { class: "resource-content", "data-resource-source": exposeSource ? content : false });
  return Section(htmlUiAdapter, [block], { title, headingAttributes: { class: "resource-source-heading" } });
}

/** A draft's review page: the resource definition page's structure — execution flow,
 * then source — for files that are not on disk yet. It carries no controls, so the
 * tab needs no message routing. */
export function renderResourcePreview(input: {
  kind: ResourceKind;
  /** The primary file's label below `.dext/` or the global resource root. */
  label: string;
  content: string;
  files: ReadonlyArray<{ label: string; content: string }>;
  flow?: ApiFlow;
}): string {
  const toolbar = Toolbar(htmlUiAdapter, "Resource preview", { class: "resource-toolbar" }, [
    htmlUiAdapter.element("h2", {}, [input.label]), Badge(htmlUiAdapter, "Draft", { class: "resource-source" })
  ], "header");
  return htmlUiAdapter.element("div", { class: "resource-definition" }, [
    toolbar, { html: input.flow ? renderApiFlow(input.flow, input.label) : "" },
    resourceSource("Source", input.content, input.kind === "api"),
    ...input.files.map(file => resourceSource(file.label, file.content, false))
  ]).html;
}
