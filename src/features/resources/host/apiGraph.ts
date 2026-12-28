import { posix } from "node:path";
import type { Node } from "web-tree-sitter";
import { parserFor } from "../../../platform/node/syntaxParser.js";
import { apiSnapshot, resourceFiles, type ResourceDocument, type ResourceTarget, type ApiRefactorRange, type ModuleOptions } from "../contracts/resourceSession.js";

function modulePath(path: string, specifier: string, paths: Set<string>) {
  const base = specifier.startsWith(".") ? posix.join(posix.dirname(path), specifier)
    : specifier.startsWith("dext/api/") ? specifier.slice(9) : undefined;
  return base && [base, base + ".ts", base + "/index.ts"].find(candidate => paths.has(candidate));
}

function valueSpecifiers(statement: Node, type: string) {
  return statement.children.some(child => child.type === "type") ? []
    : statement.descendantsOfType(type).filter(item => !item.children.some(child => child.type === "type"));
}

/** Only statically registered bindings are public. An import alone never registers an API. */
function readIndex(root: Node, path: string, paths: Set<string>, entries: Set<string>) {
  const namespace = posix.dirname(path);
  const bindings = new Map<string, string>();
  const members = new Map<string, string>();
  for (const statement of root.namedChildren) {
    const source = statement.childForFieldName("source");
    if (source) {
      const file = modulePath(path, source.text.slice(1, -1), paths);
      if (!file || posix.dirname(file) !== namespace) continue;
      const leaf = posix.basename(file, ".ts");
      const importing = statement.type === "import_statement";
      for (const item of valueSpecifiers(statement, importing ? "import_specifier" : "export_specifier")) {
        const name = item.childForFieldName("name")?.text;
        if (name !== leaf) continue;
        const alias = item.childForFieldName("alias")?.text ?? name;
        if (importing) bindings.set(alias, file);
        else if (alias === name) entries.add(file);
      }
    } else if (statement.type === "export_statement") {
      const declaration = statement.childForFieldName("declaration");
      for (const variable of declaration?.namedChildren ?? []) {
        if (variable.childForFieldName("name")?.text !== posix.basename(namespace)) continue;
        let object = variable.childForFieldName("value");
        while (object && ["as_expression", "satisfies_expression", "parenthesized_expression"].includes(object.type)) object = object.firstNamedChild;
        if (object?.type !== "object") continue;
        for (const member of object.namedChildren) {
          if (member.type === "shorthand_property_identifier") members.set(member.text, member.text);
          const key = member.childForFieldName("key");
          const value = member.childForFieldName("value");
          if (key && value?.type === "identifier") members.set(key.text, value.text);
        }
      }
    }
  }
  for (const [name, local] of members) {
    const file = bindings.get(local);
    if (file && posix.basename(file, ".ts") === name) entries.add(file);
  }
}

function closure(paths: Iterable<string>, edges: Map<string, Set<string>>, stop?: Set<string>) {
  const found = new Set(paths);
  for (const path of found) {
    for (const next of edges.get(path) ?? []) if (!stop?.has(next)) found.add(next);
  }
  return found;
}

/** Use whole directory segments so sibling names such as dev and devTools never overlap. */
function sharedDirectory(callers: string[]) {
  if (callers.length < 2) return undefined;
  const parts = callers[0]!.split("/").slice(0, -1);
  const shared = parts.indexOf("shared");
  if (shared >= 0) parts.length = shared;
  for (const caller of callers.slice(1)) {
    while (parts.length && !caller.startsWith(parts.join("/") + "/")) parts.pop();
  }
  return posix.join("api", ...parts, "shared") + "/";
}

export async function apiGraph(paths: Set<string>, read: (path: string) => Promise<string | undefined>,
  assets?: string, links = true) {
  const entries = new Set<string>();
  const imports = new Map<string, Set<string>>();
  const callers = new Map<string, Set<string>>();
  const dynamic = new Set<string>();
  const sources = new Map<string, string>();
  const bodies = new Map<string, { path: string; name: string }[]>();
  const parser = await parserFor("typescript", assets);
  try {
    for (const path of paths) {
      const index = posix.basename(path) === "index.ts";
      if (!links && !index) continue;
      const content = await read(path);
      if (content === undefined) continue;
      sources.set(path, content);
      const tree = parser.parse(content);
      if (!tree) continue;
      try {
        const root = tree.rootNode;
        if (index && !root.hasError) readIndex(root, path, paths, entries);
        if (!links) continue;
        for (const statement of root.namedChildren) {
          const declaration = statement.childForFieldName("declaration") ?? statement;
          const items = declaration.type === "lexical_declaration" ? declaration.namedChildren : [declaration];
          for (const item of items) {
            const fn = item.childForFieldName("value") ?? item;
            if (!["function_declaration", "arrow_function", "function_expression"].includes(fn.type)) continue;
            const body = fn.childForFieldName("body");
            const name = item.childForFieldName("name");
            if (!body || !name || body.text.length < 12) continue;
            const key = body.text.trim();
            if (!bodies.has(key)) bodies.set(key, []);
            bodies.get(key)!.push({ path, name: name.text });
          }
        }
        const deps = new Set<string>();
        imports.set(path, deps);
        for (const node of root.descendantsOfType(["import_statement", "export_statement", "import"])) {
          const source = node.type === "import" ? node.parent?.childForFieldName("arguments")?.firstNamedChild : node.childForFieldName("source");
          if (source?.type !== "string" && !(source?.type === "template_string" && !source.descendantsOfType("template_substitution").length)) {
            if (node.type === "import" && source) dynamic.add(path);
            continue;
          }
          const file = modulePath(path, source.text.slice(1, -1), paths);
          if (!file) continue;
          deps.add(file);
          if (!callers.has(file)) callers.set(file, new Set());
          callers.get(file)!.add(path);
        }
      } finally { tree.delete(); }
    }
  } finally { parser.delete(); }

  function namespace(path: string) {
    let directory = posix.dirname(path);
    while (directory !== "." && !paths.has(directory + "/index.ts")) directory = posix.dirname(directory);
    return directory;
  }

  function selection(path: string, range: ApiRefactorRange) {
    if (!sources.has(path) || posix.basename(path) === "index.ts") throw new Error("Select an existing API or module.");
    const group = namespace(path);
    const directory = typeof range === "object" ? range.directory : undefined;
    if (directory !== undefined && (!directory || !path.startsWith(directory + "/")
      || (group !== "." && !directory.startsWith(group + "/")))) throw new Error("Invalid module directory.");
    const candidates = range === "namespace" || directory
      ? [...sources.keys()].filter(file => namespace(file) === group && posix.basename(file) !== "index.ts"
        && (!directory || file.startsWith(directory + "/")))
      : range === "dependencies"
      ? [...closure([path], imports, entries)].filter(file => posix.basename(file) !== "index.ts") : [path];
    const shared: string[] = [];
    const writable: string[] = [];
    for (const file of candidates) {
      const users = closure([file], callers);
      const external = [...users].some(user => namespace(user) !== group);
      const sharedEntry = [...users].filter(user => entries.has(user)).length > 1;
      if (!entries.has(file) && (external || (range !== "namespace" && sharedEntry))) shared.push(file);
      else writable.push(file);
    }
    return { writable, shared };
  }

  const affected = (files: string[]) => [...closure(files, callers)].sort();
  function duplicates(paths: Set<string>) {
    const matches: string[] = [];
    for (const sites of bodies.values()) {
      const selected = sites.filter(site => paths.has(site.path));
      if (new Set(selected.map(site => site.path)).size > 1) matches.push(selected.map(site => site.path + "#" + site.name).join(" = "));
    }
    return matches;
  }

  function target(path: string, range: ApiRefactorRange, shared: boolean, options?: ModuleOptions): ResourceTarget {
    const selected = selection(path, range);
    const writable = shared ? [...selected.writable, ...selected.shared] : selected.writable;
    const primary = writable.includes(path) ? path : range === "namespace" || typeof range === "object" ? writable[0] : undefined;
    if (!primary) throw new Error("The selected module is shared. Include shared modules to refactor it.");
    const content = sources.get(primary)!;
    if (content.length > 200_000) throw new Error("This resource is too large to edit in a conversation.");
    const group = namespace(primary);
    const root = group !== "." ? group : typeof range === "object" ? range.directory : posix.dirname(primary);
    const importsOnly = options ? [...new Set(writable.flatMap(file => [...callers.get(file) ?? []]))].filter(file =>
      !writable.includes(file) && !selected.shared.includes(file) && posix.basename(file) !== "index.ts" && (shared || namespace(file) === group)) : [];
    const impacted = affected(writable);
    const roots = impacted.filter(file => entries.has(file) || (posix.basename(file) !== "index.ts" && !callers.get(file)?.size));
    const publicEntries = impacted.filter(file => entries.has(file));
    const localRoot = "api/" + (root === "." ? posix.basename(primary, ".ts") : root) + "/";
    const additionalRoots = new Set<string>();
    if (options && (shared || group === ".")) {
      // Adjacent sorted entries expose every branch point, including nested namespaces.
      for (let i = 1; i < publicEntries.length; i++) {
        const directory = sharedDirectory([publicEntries[i - 1]!, publicEntries[i]!])!;
        if (!directory.startsWith(localRoot)) additionalRoots.add(directory);
      }
      // A formerly shared module may now belong to just one public entry.
      if (shared && publicEntries.length === 1 && writable.some(file => file.split("/").includes("shared"))) {
        const dedicated = "api/" + publicEntries[0]!.slice(0, -3) + "/";
        if (!dedicated.startsWith(localRoot)) additionalRoots.add(dedicated);
      }
    }
    const modules = options ? { roots, root: localRoot, additionalRoots: [...additionalRoots],
      cleanup: options.cleanup, importsOnly, duplicates: duplicates(new Set(writable)) } : undefined;
    const files = [...writable, ...importsOnly].filter(file => file !== primary).map(file => ({ path: "api/" + file, content: sources.get(file)! }));
    const reachable = closure(entries, imports);
    return {
      name: primary.slice(0, -3).replaceAll("/", "."), path: primary, content,
      selection: { range, shared, ...(modules ? { modules } : {}), affected: impacted, entries: publicEntries,
        readOnly: shared ? [] : selected.shared, unreferenced: writable.filter(file => !reachable.has(file)) },
      ...(files.length ? { files: resourceFiles(files, { apiHelpers: "api/", maxFiles: files.length }) } : {})
    };
  }

  return { entries, namespace, selection, target, affected, sources, imports, duplicates, dynamic,
    callers: (path: string) => [...callers.get(path) ?? []]
  };
}

type Graph = Awaited<ReturnType<typeof apiGraph>>;

/** Compare module resolution before and after, including callers outside the editable selection. */
export async function reviewModuleGraph(graph: Graph, target: ResourceTarget, draft: ResourceDocument, assets?: string) {
  const selection = target.selection!;
  const modules = selection.modules!;
  const original = new Set(apiSnapshot(target).map(file => file.path.slice(4)));
  const next = new Map(graph.sources);
  const names = new Set([...next.keys()].map(path => path.toLowerCase()));
  for (const path of original) next.delete(path);
  const changed = new Set<string>();
  for (const file of apiSnapshot(target, draft)) {
    const path = file.path.slice(4);
    if (!original.has(path)) {
      if (names.has(path.toLowerCase())) throw new Error(`Existing module outside this refactor: ${path}`);
      const owner = graph.namespace(path);
      const allowed = modules.additionalRoots.some(root => file.path.startsWith(root)
        && owner === graph.namespace(posix.dirname(root.slice(4)) + "/index.ts"));
      if (owner !== graph.namespace(target.path) && !allowed) {
        throw new Error(`Destination belongs to another namespace: ${path}`);
      }
    }
    next.set(path, file.content);
    if (graph.sources.get(path) !== file.content) changed.add(path);
  }
  const after = await apiGraph(new Set(next.keys()), path => Promise.resolve(next.get(path)), assets);
  const errors: string[] = [];
  if (graph.entries.size !== after.entries.size || [...graph.entries].some(path => !after.entries.has(path))) {
    errors.push("Do not change index.ts registrations or shadow a public API.");
  }
  const removed = [...original].filter(path => !next.has(path));
  if (removed.length) {
    const owners = new Set(removed.map(graph.namespace));
    for (const file of graph.dynamic) {
      if (owners.has(graph.namespace(file)) || selection.affected.includes(file)) {
        errors.push(`Cannot verify dynamic imports in ${file}. Keep the original module paths.`);
      }
    }
  }
  for (const [file, dependencies] of graph.imports) {
    if (!next.has(file)) continue;
    for (const dependency of dependencies) {
      if (!next.has(dependency) && !changed.has(file)) errors.push(`${file} still references removed module ${dependency}.`);
      else if (!changed.has(file) && !after.imports.get(file)?.has(dependency)) errors.push(`Module resolution changed in ${file} for ${dependency}.`);
    }
  }
  for (const file of changed) {
    const added = !original.has(file);
    if (added) {
      const callers = after.callers(file);
      const consumers = after.affected([file]).filter(path => after.entries.has(path));
      const crossesNamespaces = new Set(consumers.map(after.namespace)).size > 1;
      const directory = sharedDirectory(crossesNamespaces ? consumers : callers);
      if (!callers.length && !draft.layout!.moves.some(move => move.to === "api/" + file)) {
        errors.push(`New private module is not linked: ${file}.`);
      } else if (directory && !("api/" + file).startsWith(directory)) {
        errors.push(`Place ${file} under ${directory} for its callers.`);
      } else if (!directory && file.split("/").includes("shared")) {
        errors.push(`Keep ${file} local until multiple callers reuse it.`);
      }
    }
    for (const dependency of after.imports.get(file) ?? []) {
      if (!graph.imports.get(file)?.has(dependency) && closure([dependency], after.imports).has(file)) {
        errors.push(`New dependency cycle: ${file} → ${dependency}.`);
      }
    }
  }
  const paths = new Set(apiSnapshot(target, draft).map(file => file.path.slice(4)).filter(path => !modules.importsOnly.includes(path)));
  const duplicates = after.duplicates(paths);
  return { errors, duplicates };
}
