import { posix } from "node:path";
import type ts from "typescript";
import type { ResourceDocument, ResourceTarget } from "../contracts/resourceSession.js";

type Compiler = typeof ts;
interface Step { key: string; node: ts.Node }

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
  const entry = files.get("/" + path)!;
  return { files, entry, checker, exportsOf };
}

function moduleName(node: ts.StringLiteral): string {
  return node.text.startsWith(".") ? posix.join(posix.dirname(node.getSourceFile().fileName), node.text) : node.text;
}

/** Compare executable syntax in evaluation order. Keep the source location for actionable diagnostics. */
function behavior(t: Compiler, path: string, document: ResourceDocument): Step[] {
  const { files, entry, checker, exportsOf } = snapshot(t, path, document);
  const steps: Step[] = [];
  const imported = new Map<ts.Symbol, ts.Symbol | string>();
  const bindings = new Map<ts.Symbol, number>();
  const functions = new Set<ts.FunctionDeclaration>();
  const active = new Set<ts.FunctionDeclaration>();
  const evaluating = new Set<ts.Symbol>();
  const argumentsOf = new Map<ts.Symbol, ts.Expression>();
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
      && !!(decl.parent.flags & t.NodeFlags.Const) && decl.end < arg.pos));
  };
  function sensitive(node: ts.Node): boolean {
    return t.isFunctionLike(node) || t.isClassLike(node) || node.kind === t.SyntaxKind.ThisKeyword
      || t.isMetaProperty(node) || (t.isIdentifier(node) && ["arguments", "eval"].includes(node.text))
      || (t.isBinaryExpression(node) && node.operatorToken.kind >= t.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= t.SyntaxKind.LastAssignment)
      || t.isPostfixUnaryExpression(node) || t.isPrefixUnaryExpression(node) && [t.SyntaxKind.PlusPlusToken, t.SyntaxKind.MinusMinusToken].includes(node.operator)
      || !!t.forEachChild(node, sensitive);
  }
  function expand(call: ts.CallExpression, context: "value" | "statement" | "return"): boolean {
    if (!t.isIdentifier(call.expression) || call.questionDotToken || !call.arguments.every(simpleInput)) return false;
    const symbol = binding(call.expression);
    const fn = symbol && typeof symbol !== "string" && symbol.valueDeclaration;
    if (!fn || !t.isFunctionDeclaration(fn) || !fn.body || !t.isSourceFile(fn.parent) || active.has(fn)
      || (fn.getSourceFile() === call.getSourceFile() && call.pos >= fn.pos && call.end <= fn.end)
      || fn.asteriskToken || fn.modifiers?.some(m => m.kind === t.SyntaxKind.AsyncKeyword)
      || fn.parameters.length !== call.arguments.length || sensitive(fn.body)) return false;
    const statements = fn.body.statements;
    const first = statements[0];
    const result = first && t.isReturnStatement(first) && statements.length === 1 ? first.expression : undefined;
    if (!first) return false;
    if (context === "value" && !result) return false;
    if (context === "return" && !t.isReturnStatement(statements[statements.length - 1]!)) return false;
    if (context === "statement" && !statements.every(s => t.isExpressionStatement(s) || t.isIfStatement(s) || t.isThrowStatement(s))) return false;
    // A return inside a newly extracted conditional would exit the helper instead of the API.
    const exits = (node: ts.Node): boolean => t.isReturnStatement(node) || !!t.forEachChild(node, exits);
    if (context === "statement" && statements.some(exits)) return false;
    const parameters = fn.parameters.map(p => t.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken && checker.getSymbolAtLocation(p.name));
    if (parameters.some(p => !p)) return false;
    active.add(fn);
    parameters.forEach((p, i) => { if (p) argumentsOf.set(p, call.arguments[i]!); });
    if (context === "value" && result) visit(result);
    else statements.forEach(visit);
    parameters.forEach(p => { if (p) argumentsOf.delete(p); });
    active.delete(fn);
    return true;
  }

  function identifier(node: ts.Identifier) {
    const symbol = binding(node);
    if (typeof symbol === "string") return emit("import " + symbol, node);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration) return emit("name " + node.text, node);
    const argument = argumentsOf.get(symbol);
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
    if (t.isCallExpression(node) && expand(node, "value")) return;
    if (t.isExpressionStatement(node) && t.isCallExpression(node.expression) && expand(node.expression, "statement")) return;
    if (t.isReturnStatement(node) && node.expression && t.isCallExpression(node.expression) && expand(node.expression, "return")) return;
    if (node.kind === t.SyntaxKind.ImportKeyword) emit(node.getSourceFile().fileName, node);
    if (node.kind <= t.SyntaxKind.LastToken) return emit(node.getText(), node);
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
      const path = moduleName(stmt.moduleSpecifier);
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
  load(entry);
  for (const symbol of exportsOf(entry)) {
    if (symbol.valueDeclaration) {
      emit("export " + symbol.name, symbol.valueDeclaration);
      if (t.isFunctionDeclaration(symbol.valueDeclaration)) functions.add(symbol.valueDeclaration);
      if (t.isVariableDeclaration(symbol.valueDeclaration)) visit(symbol.valueDeclaration.name);
    }
  }
  // Non-inlineable functions (async, recursive, closures) keep their boundaries and call sites.
  for (const fn of functions) visit(fn);
  for (const file of files.values()) {
    if (!visited.has(file.fileName)) emit("unlinked module " + file.fileName + " " + file.text, file);
  }
  return steps;
}

function describe(step: Step | undefined) {
  if (!step) return "end of API";
  const source = step.node.getSourceFile();
  const start = step.node.getStart(source);
  const { line } = source.getLineAndCharacterOfPosition(start);
  return `${source.fileName.slice(1)}:${line + 1} ${step.key.slice(0, 100)} near ${source.text.slice(start, start + 100).split("\n")[0]!.trim()}`;
}

/** A mismatch is evidence to repair or simplify the draft, never a reason to execute a user workflow. */
export function compareApiBehavior(t: Compiler, target: ResourceTarget, draft: ResourceDocument): string[] {
  const path = "api/" + target.path;
  const before = behavior(t, path, target);
  const after = behavior(t, path, draft);
  const errors: string[] = [];
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i]?.key === after[i]?.key) continue;
    errors.push(`API behavior differs. Original: ${describe(before[i])}. Draft: ${describe(after[i])}. Restore the original operation and its order, or use a smaller extraction.`);
    // Once the trees no longer align, downstream offsets give misleading diagnostics.
    if (before.length !== after.length || errors.length === 5) break;
  }
  return errors;
}
