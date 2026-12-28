import { posix } from "node:path";
import type ts from "typescript";
import { API_REFACTOR_RULES } from "../contracts/apiRefactorRules.js";
import type { ResourceDocument, ResourceTarget } from "../contracts/resourceSession.js";

type Compiler = typeof ts;
interface Step { key: string; node: ts.Node }
interface ConstSite { output: ts.Identifier; block: ts.Block }

/** Bind each snapshot separately. A draft helper must never resolve in the original graph. */
function snapshot(t: Compiler, path: string, document: ResourceDocument) {
  const files = new Map([{ path, content: document.content }, ...(document.files ?? [])].map(file => {
    const name = "/" + file.path;
    return [name, t.createSourceFile(name, file.content, t.ScriptTarget.Latest, true)];
  }));
  const options = { noLib: true, noResolve: true, types: [] };
  const program = t.createProgram([...files.keys()], options, {
    ...t.createCompilerHost(options),
    getCurrentDirectory: () => "/",
    getSourceFile: name => files.get(name),
    fileExists: name => files.has(name),
    readFile: name => files.get(name)?.text
  });
  const checker = program.getTypeChecker();
  const exportsOf = (source: ts.SourceFile) => {
    const symbol = checker.getSymbolAtLocation(source);
    return symbol ? checker.getExportsOfModule(symbol) : [];
  };
  return { files, checker, exportsOf };
}

function moduleName(node: ts.StringLiteral): string {
  return node.text.startsWith(".") ? posix.join(posix.dirname(node.getSourceFile().fileName), node.text) : node.text;
}

/** Compare executable syntax in evaluation order. Keep the source location for actionable diagnostics. */
function behavior(t: Compiler, graph: ReturnType<typeof snapshot>, roots: string[], modules = false) {
  const { files, checker, exportsOf } = graph;
  const steps: Step[] = [];
  const unsupported = new Map<string, string>();
  const localResults = new Set<ts.FunctionDeclaration>();
  const imported = new Map<ts.Symbol, ts.Symbol | string>();
  const bindings = new Map<ts.Symbol, number>();
  const functions = new Set<ts.FunctionDeclaration>();
  const active = new Set<ts.FunctionDeclaration>();
  const evaluating = new Set<ts.Symbol>();
  const argumentsOf = new Map<ts.Symbol, ts.Expression | number>();
  const visited = new Set<string>();
  const emit = (key: string, node: ts.Node) => { steps.push({ key, node }); };
  const binding = (id: ts.Identifier) => {
    const symbol = t.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
    return symbol && (imported.get(symbol) ?? symbol);
  };

  // Only substitute value arguments. Replaying an expression could erase, duplicate or reorder effects.
  const literal = (n: ts.Node) => t.isStringLiteralLike(n) || t.isNumericLiteral(n)
    || n.kind === t.SyntaxKind.TrueKeyword || n.kind === t.SyntaxKind.FalseKeyword || n.kind === t.SyntaxKind.NullKeyword;
  const simpleInput = (arg: ts.Expression) => {
    if (!t.isIdentifier(arg)) return literal(arg);
    const symbol = binding(arg);
    const decl = symbol && typeof symbol !== "string" && symbol.valueDeclaration;
    return !!decl && (t.isParameter(decl) || (t.isVariableDeclaration(decl) && t.isVariableDeclarationList(decl.parent)
      && !!(decl.parent.flags & t.NodeFlags.BlockScoped) && decl.end < arg.pos));
  };
  function collectionCallback(node: ts.Node): boolean {
    if (!t.isArrowFunction(node) || node.modifiers?.length) return false;
    const call = node.parent;
    return t.isCallExpression(call) && call.arguments[0] === node && t.isPropertyAccessExpression(call.expression)
      && ["map", "filter"].includes(call.expression.name.text);
  }
  function sensitive(node: ts.Node): boolean {
    return (t.isFunctionLike(node) && !collectionCallback(node)) || t.isClassLike(node) || node.kind === t.SyntaxKind.ThisKeyword
      || t.isMetaProperty(node) || (t.isIdentifier(node) && ["arguments", "eval"].includes(node.text))
      || (t.isBinaryExpression(node) && node.operatorToken.kind >= t.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= t.SyntaxKind.LastAssignment)
      || t.isPostfixUnaryExpression(node) || t.isPrefixUnaryExpression(node) && [t.SyntaxKind.PlusPlusToken, t.SyntaxKind.MinusMinusToken].includes(node.operator)
      || !!t.forEachChild(node, sensitive);
  }
  function singleConst(statement: ts.Statement) {
    if (!t.isVariableStatement(statement)) return;
    const list = statement.declarationList;
    const item = list.declarations[0];
    if ((list.flags & t.NodeFlags.Const) && !(list.flags & t.NodeFlags.Using) && list.declarations.length === 1
      && item?.initializer && t.isIdentifier(item.name)) return { name: item.name, initializer: item.initializer };
  }

  // Drop a local declaration only when its sole reference is a direct call we can expand.
  function findLocalResults(block: ts.Block) {
    if (!t.isFunctionDeclaration(block.parent) || !t.isSourceFile(block.parent.parent)
      || !block.statements.some(t.isFunctionDeclaration)) return;
    const names = new Map<string, number>();
    function count(node: ts.Node) {
      if (t.isIdentifier(node)) names.set(node.text, (names.get(node.text) ?? 0) + 1);
      t.forEachChild(node, count);
    }
    count(block);
    if (names.has("eval")) return;
    for (const statement of block.statements) {
      const call = singleConst(statement)?.initializer;
      if (!call || !t.isCallExpression(call) || call.questionDotToken || call.arguments.length || !t.isIdentifier(call.expression)
        || names.get(call.expression.text) !== 2) continue;
      const fn = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
      if (!fn || !t.isFunctionDeclaration(fn) || fn.parent !== block || fn.parameters.length || fn.modifiers?.length
        || fn.asteriskToken || !fn.body || fn.body.statements.length !== 1 || sensitive(fn.body)) continue;
      const result = fn.body.statements[0]!;
      if (t.isReturnStatement(result) && result.expression) localResults.add(fn);
    }
  }

  // const out = validate(input) can stand for one const declaration followed by throw guards.
  // Restrict inputs to stable values so evaluating a guard cannot re-read a changed argument.
  function validatedResult(statements: ts.NodeArray<ts.Statement>, call: ts.CallExpression, { output, block }: ConstSite) {
    const first = statements[0] && singleConst(statements[0]);
    const last = statements.at(-1);
    if (!first || !last || statements.length < 3 || !t.isReturnStatement(last) || !last.expression
      || !t.isIdentifier(last.expression)) return;
    const local = checker.getSymbolAtLocation(first.name);
    if (!local || local !== binding(last.expression)) return;
    for (const guard of statements.slice(1, -1)) {
      if (!t.isIfStatement(guard) || guard.elseStatement) return;
      const body = guard.thenStatement;
      if (!t.isThrowStatement(body) && !(t.isBlock(body) && body.statements.length === 1 && t.isThrowStatement(body.statements[0]!))) return;
    }
    for (const arg of call.arguments) {
      if (literal(arg)) continue;
      const decl = checker.getSymbolAtLocation(arg)?.valueDeclaration;
      if (!decl || !t.isVariableDeclaration(decl) || !t.isVariableDeclarationList(decl.parent)
        || !(decl.parent.flags & t.NodeFlags.Const) || decl.parent.parent.parent !== block) return;
    }
    // The caller's const stays uninitialized until the helper returns. A callback
    // created earlier (or a hoisted function) could observe it during a guard.
    const capturesOutput = (node: ts.Node): boolean => (t.isIdentifier(node)
      && (node.text === "eval" || (node.text === output.text && binding(node) === binding(output))))
      || !!t.forEachChild(node, capturesOutput);
    if (block.statements.some(s => (s.end <= output.pos || (t.isFunctionDeclaration(s) && !localResults.has(s))) && capturesOutput(s))) return;
    return local;
  }

  function expand(call: ts.CallExpression, context: "value" | "statement" | "return" | ConstSite): boolean {
    if (!t.isIdentifier(call.expression) || call.questionDotToken) return false;
    const symbol = binding(call.expression);
    const fn = symbol && typeof symbol !== "string" && symbol.valueDeclaration;
    if (!fn || !t.isFunctionDeclaration(fn) || !fn.body || active.has(fn)
      || (fn.getSourceFile() === call.getSourceFile() && call.pos >= fn.pos && call.end <= fn.end)
      || fn.asteriskToken || fn.parameters.length !== call.arguments.length) return false;
    const statements = fn.body.statements;
    const validated = typeof context !== "string" && validatedResult(statements, call, context);
    if (typeof context !== "string" && !validated) return false;
    const value = context === "value";
    function reject(rule: keyof typeof API_REFACTOR_RULES) {
      if (value) {
        const name = call.expression.getText();
        unsupported.set(name, `${locationOf(call)} cannot expand ${name}(). ${API_REFACTOR_RULES[rule]}`);
      }
      return false;
    }
    if (!t.isSourceFile(fn.parent) && !localResults.has(fn)) return reject("nested");
    const first = statements[0];
    const result = first && t.isReturnStatement(first) && statements.length === 1 ? first.expression : undefined;
    const asyncWrapper = fn.modifiers?.some(m => m.kind === t.SyntaxKind.AsyncKeyword);
    if (asyncWrapper) {
      // Preserve the Promise boundary. Compare a forwarding wrapper at each call site,
      // so several identical wrappers can become one without conflating their arguments.
      const forwarded = result && t.isAwaitExpression(result) ? result.expression : result;
      if (!value || !forwarded || !t.isCallExpression(forwarded) || !t.isIdentifier(forwarded.expression)
        || forwarded.questionDotToken || call.arguments.some(t.isSpreadElement)) return reject("async");
      const callee = binding(forwarded.expression);
      if (callee && typeof callee !== "string") return reject("async");
    } else if (!call.arguments.every(simpleInput)) return reject("inputs");
    if (sensitive(fn.body)) return reject("sensitive");
    if (!first) return false;
    if (value && !result) return reject(t.isExpressionStatement(call.parent) ? "statement" : "value");
    if (context === "return" && !t.isReturnStatement(statements[statements.length - 1]!)) return false;
    if (context === "statement" && !statements.every(s => t.isExpressionStatement(s) || t.isIfStatement(s) || t.isThrowStatement(s))) return false;
    // A return inside a newly extracted conditional would exit the helper instead of the API.
    const exits = (node: ts.Node): boolean => t.isReturnStatement(node) || (!t.isFunctionLike(node) && !!t.forEachChild(node, exits));
    if (context === "statement" && statements.some(exits)) return false;
    const parameters = fn.parameters.map(p => t.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken && checker.getSymbolAtLocation(p.name));
    if (parameters.some(p => !p)) return reject("inputs");
    // Evaluate nontrivial arguments exactly once, before the wrapper runs. Inside
    // the body a parameter refers to its value even if used twice or out of order.
    const inputs = call.arguments.map((arg, i) => {
      if (simpleInput(arg)) return arg;
      emit("evaluate argument " + i, arg);
      visit(arg);
      return i;
    });
    if (asyncWrapper) emit("async wrapper", call);
    active.add(fn);
    parameters.forEach((p, i) => { if (p) argumentsOf.set(p, inputs[i]!); });
    if (validated && typeof context !== "string") {
      argumentsOf.set(validated, context.output);
      statements.slice(0, -1).forEach(visit);
      argumentsOf.delete(validated);
    } else if (value && result) visit(result);
    else statements.forEach(visit);
    parameters.forEach(p => { if (p) argumentsOf.delete(p); });
    active.delete(fn);
    if (asyncWrapper) emit("end wrapper", call);
    return true;
  }

  function identifier(node: ts.Identifier) {
    const symbol = binding(node);
    if (typeof symbol === "string") return emit("import " + symbol, node);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration) return emit("name " + node.text, node);
    const argument = argumentsOf.get(symbol);
    if (typeof argument === "number") return emit("argument " + argument, node);
    if (argument && !evaluating.has(symbol)) {
      evaluating.add(symbol);
      visit(argument);
      evaluating.delete(symbol);
      return;
    }
    if (t.isFunctionDeclaration(declaration) && declaration.body) functions.add(declaration);
    else if (t.isVariableDeclaration(declaration) && declaration.initializer && literal(declaration.initializer)
      && t.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & t.NodeFlags.Const)
      && t.isSourceFile(declaration.parent.parent.parent)) return visit(declaration.initializer);
    else if (!t.isParameter(declaration) && !t.isVariableDeclaration(declaration) && !t.isBindingElement(declaration)) {
      return emit("name " + node.text, node);
    }
    if (!bindings.has(symbol)) bindings.set(symbol, bindings.size);
    emit("binding " + bindings.get(symbol), node);
  }

  let budget = 100_000;
  function visit(node: ts.Node): void {
    if (--budget < 0) throw new Error("API behavior comparison exceeded the static analysis limit.");
    if ((t.isTypeNode(node) && !t.isExpressionWithTypeArguments(node)) || t.isInterfaceDeclaration(node) || t.isTypeAliasDeclaration(node) || t.isTypeParameterDeclaration(node)
      || node.kind === t.SyntaxKind.ExportKeyword || node.kind === t.SyntaxKind.DefaultKeyword) return;
    if (t.isAsExpression(node) || t.isTypeAssertionExpression(node) || t.isNonNullExpression(node) || t.isSatisfiesExpression(node)
      || t.isParenthesizedExpression(node)) return visit(node.expression);
    if (t.isIdentifier(node)) return identifier(node);
    if (t.isStringLiteralLike(node)) {
      // A tag can read raw escapes even when the cooked string is unchanged.
      return emit("string " + (t.isTaggedTemplateExpression(node.parent) ? node.getText() : node.text), node);
    }
    if (t.isBlock(node)) findLocalResults(node);
    if (t.isFunctionDeclaration(node) && localResults.has(node)) return;
    if (t.isVariableStatement(node) && !node.modifiers?.length && t.isBlock(node.parent)) {
      const item = singleConst(node);
      if (item && t.isCallExpression(item.initializer) && expand(item.initializer, { output: item.name, block: node.parent })) return;
    }
    if (t.isCallExpression(node) && expand(node, "value")) return;
    if (t.isExpressionStatement(node) && t.isCallExpression(node.expression) && expand(node.expression, "statement")) return;
    if (t.isReturnStatement(node) && node.expression && t.isCallExpression(node.expression) && expand(node.expression, "return")) return;
    if (node.kind === t.SyntaxKind.ImportKeyword) emit(node.getSourceFile().fileName, node);
    if (node.kind <= t.SyntaxKind.LastToken) return emit(node.getText(), node);
    // { command } and { command: TAG_COMMAND } can describe the same forwarded value.
    if ((t.isShorthandPropertyAssignment(node) || t.isPropertyAssignment(node)) && t.isIdentifier(node.name)
      && (t.isShorthandPropertyAssignment(node) ? !node.objectAssignmentInitializer : node.name.text !== "__proto__")) {
      emit("property " + node.name.text, node);
      visit(t.isShorthandPropertyAssignment(node) ? node.name : node.initializer);
      return emit("end", node);
    }
    emit(t.SyntaxKind[node.kind], node);
    if (t.isForStatement(node)) emit([!!node.initializer, !!node.condition, !!node.incrementor].join(","), node);
    if (t.isMetaProperty(node)) emit(node.getSourceFile().fileName, node);
    if (t.isVariableDeclarationList(node)) emit("flags " + (node.flags & t.NodeFlags.BlockScoped), node);
    if (t.isPrefixUnaryExpression(node) || t.isPostfixUnaryExpression(node)) emit(t.SyntaxKind[node.operator], node);
    if (t.isShorthandPropertyAssignment(node)) emit("key " + node.name.text, node);
    if (t.isBindingElement(node) && !node.propertyName && t.isObjectBindingPattern(node.parent)) emit("key " + node.name.getText(), node);
    t.forEachChild(node, visit);
    emit("end", node);
  }

  function load(source: ts.SourceFile) {
    if (visited.has(source.fileName)) return;
    visited.add(source.fileName);
    for (const stmt of source.statements) {
      if (!t.isImportDeclaration(stmt) || !t.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly) continue;
      const clause = stmt.importClause;
      const named = clause?.namedBindings;
      if (named && t.isNamedImports(named) && named.elements.length && named.elements.every(e => e.isTypeOnly) && !clause?.name) continue;
      const name = moduleName(stmt.moduleSpecifier);
      const local = name.startsWith("dext/api/") ? name.slice(4) : name;
      const path = [local, local + ".ts", local + "/index.ts"].find(file => files.has(file)) ?? name;
      const dependency = files.get(path);
      if (dependency) load(dependency);
      else if (!visited.has(path)) {
        visited.add(path);
        emit("load " + path, stmt);
      }
      const register = (id: ts.Identifier, name: string) => {
        const symbol = checker.getSymbolAtLocation(id);
        const resolved = dependency && exportsOf(dependency).find(e => e.name === name);
        if (symbol) imported.set(symbol, resolved ?? path + "#" + name);
      };
      if (clause?.name) register(clause.name, "default");
      if (named && t.isNamespaceImport(named)) {
        register(named.name, "*");
        if (dependency) emit("namespace " + dependency.text, dependency);
      }
      if (named && t.isNamedImports(named)) for (const item of named.elements) register(item.name, (item.propertyName ?? item.name).text);
      if (stmt.attributes) visit(stmt.attributes);
    }
    for (const stmt of source.statements) {
      if (t.isImportDeclaration(stmt) || t.isFunctionDeclaration(stmt)) continue;
      if (t.isVariableStatement(stmt) && (stmt.declarationList.flags & t.NodeFlags.Const)
        && stmt.declarationList.declarations.every(d => t.isIdentifier(d.name) && d.initializer && literal(d.initializer))) continue;
      visit(stmt);
    }
  }
  // Existing modules can be independent roots (including type-only and unreferenced files).
  // Newly extracted files must still be linked from an existing root.
  for (const root of roots) {
    const source = files.get("/" + root);
    if (!source) throw new Error(`Missing behavior root ${root}.`);
    load(source);
    for (const symbol of exportsOf(source)) {
      if (symbol.valueDeclaration) {
        emit("export " + symbol.name, symbol.valueDeclaration);
        if (t.isFunctionDeclaration(symbol.valueDeclaration)) functions.add(symbol.valueDeclaration);
        if (t.isVariableDeclaration(symbol.valueDeclaration)) visit(symbol.valueDeclaration.name);
      }
    }
  }
  // Non-inlineable functions (async, recursive, closures) keep their boundaries and call sites.
  for (const fn of functions) visit(fn);
  for (const file of files.values()) {
    if (!modules && !visited.has(file.fileName)) emit("unlinked module " + file.fileName + " " + file.text, file);
  }
  return { steps, unsupported, visited };
}

function locationOf(node: ts.Node) {
  const source = node.getSourceFile();
  return `${source.fileName.slice(1)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
}

function describe(step: Step | undefined) {
  if (!step) return "end of API";
  const source = step.node.getSourceFile();
  const start = step.node.getStart(source);
  return `${locationOf(step.node)} ${step.key.slice(0, 100)} near ${source.text.slice(start, start + 100).split("\n")[0]!.trim()}`;
}

/** A mismatch is evidence to repair or simplify the draft, never a reason to execute a user workflow. */
export function compareApiBehavior(t: Compiler, target: ResourceTarget, draft: ResourceDocument): string[] {
  const path = "api/" + target.path;
  const modules = target.selection?.modules;
  const beforeGraph = snapshot(t, path, target);
  const afterGraph = snapshot(t, draft.layout?.primary ?? path, draft);
  if (!modules || !draft.layout) {
    const roots = [path, ...target.files?.map(file => file.path) ?? []];
    return compareSteps(behavior(t, beforeGraph, roots), behavior(t, afterGraph, roots));
  }
  // Evaluate each contract independently. Moving a private function must not hide
  // changes to a second caller, or force preservation of the old module's exports.
  const errors: string[] = [];
  const moves = new Map(draft.layout.moves.map(move => [move.from, move.to]));
  const visited = new Set<string>();
  const compare = (from: string) => {
    const before = behavior(t, beforeGraph, [from], true);
    const after = behavior(t, afterGraph, [moves.get(from) ?? from], true);
    for (const file of before.visited) visited.add(file);
    const differences = compareSteps(before, after);
    if (differences.length) errors.push(`${from}: ${differences.join("\n")}`);
  };
  const deleted = new Set(draft.layout.deletes);
  for (const root of modules.roots) {
    const from = "api/" + root;
    if (!deleted.has(from)) compare(from);
  }
  // A re-export, dynamic import or disconnected cycle may not have been traversed.
  // Compare these modules independently rather than losing their exported behavior.
  for (const [name, source] of beforeGraph.files) {
    const from = name.slice(1);
    if (visited.has(name) || from.endsWith("/index.ts")) continue;
    if (!deleted.has(from)) compare(from);
    else if (source.statements.some(stmt => !t.isFunctionDeclaration(stmt) && !t.isTypeAliasDeclaration(stmt)
      && !t.isInterfaceDeclaration(stmt) && !(t.isImportDeclaration(stmt) && stmt.importClause?.isTypeOnly))) {
      errors.push(`Cannot verify side effects of removing ${from}.`);
    }
  }
  return errors;
}

function compareSteps({ steps: before, unsupported: original }: ReturnType<typeof behavior>,
  { steps: after, unsupported }: ReturnType<typeof behavior>) {
  const errors: string[] = [];
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i]?.key === after[i]?.key) continue;
    errors.push(`API behavior differs. Original: ${describe(before[i])}. Draft: ${describe(after[i])}.`);
    // Once the trees no longer align, downstream offsets give misleading diagnostics.
    if (before.length !== after.length || errors.length === 5) break;
  }
  if (errors.length) {
    errors[0] += before.length !== after.length ? " " + API_REFACTOR_RULES.order : " Restore the original expression and its inputs.";
    // These call sites remain reliable even when the first difference shifted every following step.
    const hints = [...unsupported].filter(([name]) => !original.has(name)).slice(0, 5);
    if (hints.length) errors.push("Review new unexpanded calls. Inline them if needed:\n" + hints.map(([, hint]) => hint).join("\n"));
  }
  return errors;
}
