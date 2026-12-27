import { initialize, ts as services, TypeScriptWorker } from "monaco-editor/languages/features/typescript/ts.worker.js";
import type ts from "typescript";
import type { ReferencePlan, StructuredChip, ReferenceMethod } from "./referencePlan.js";

const api = services.typescript;

function dextRef(checker: ts.TypeChecker): ts.Symbol | undefined {
  const module = checker.getAmbientModules().find(entry => entry.name === '"dext"');
  return module && checker.getExportsOfModule(module).find(entry => entry.name === "ref");
}

function original(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  return symbol && symbol.flags & api.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function binding(checker: ts.TypeChecker, node: ts.Node, ref: ts.Symbol) {
  const names = checker.getSymbolsInScope(node, api.SymbolFlags.Value | api.SymbolFlags.Alias);
  for (const symbol of names) {
    if (original(checker, symbol) !== ref) continue;
    const declaration = symbol.declarations?.[0];
    if (declaration && api.isImportSpecifier(declaration) && !declaration.isTypeOnly && !declaration.parent.parent.isTypeOnly) {
      return { name: symbol.name };
    }
  }
  let name = "ref", suffix = 0;
  while (names.some(symbol => symbol.name === name)) name = "dextRef" + (suffix++ ? suffix : "");
  return { name, header: 'import { ' + (name === "ref" ? "ref" : "ref as " + name) + ' } from "dext";\n' };
}

function literalAt(source: ts.SourceFile, from: number, to: number): string | undefined {
  function visit(node: ts.Node): string | undefined {
    if (node.pos > from || node.end < to) return;
    if (api.isStringLiteralLike(node) || api.isTemplateLiteralToken(node)) {
      const start = node.getStart(source);
      if (from > start && to < node.end) return api.isStringLiteral(node) ? source.text[start] : "\x60";
    }
    return api.forEachChild(node, visit);
  }
  return visit(source);
}

function candidateTypes(checker: ts.TypeChecker, node: ts.Identifier): ts.Type[] {
  const call = node.parent;
  if (api.isCallExpression(call)) {
    const index = call.arguments.indexOf(node);
    const signatures = checker.getTypeAtLocation(call.expression).getCallSignatures();
    if (index >= 0 && signatures.length > 1) {
      return signatures.flatMap(signature => {
        const params = signature.getParameters();
        const param = params[index];
        if (!param || call.arguments.some((arg, i) => i !== index &&
          (!params[i] || !checker.isTypeAssignableTo(checker.getTypeAtLocation(arg), checker.getTypeOfSymbolAtLocation(params[i], arg))))) return [];
        return [checker.getTypeOfSymbolAtLocation(param, node)];
      });
    }
  }
  const type = checker.getContextualType(node);
  return type ? [type] : [];
}

function insertionPlan(checker: ts.TypeChecker, node: ts.Identifier, methods: ReferenceMethod[]): ReferencePlan {
  const ref = dextRef(checker);
  if (!ref) return {};
  const parent = node.parent;
  if (api.isCallExpression(parent) && api.isPropertyAccessExpression(parent.expression)
    && original(checker, checker.getSymbolAtLocation(parent.expression.expression)) === ref
    && ["file", "dir", "attachment"].includes(parent.expression.name.text)) return { kind: "string", payload: true };
  const builders = checker.getTypeOfSymbolAtLocation(ref, node);
  const inputs = methods.map(name => {
    const method = builders.getProperty(name);
    return method && checker.getTypeOfSymbolAtLocation(method, node).getCallSignatures()[0]?.getReturnType();
  });
  const inArray = api.isArrayLiteralExpression(node.parent);
  const accepts = (target: ts.Type) => !(target.flags & (api.TypeFlags.Any | api.TypeFlags.Unknown | api.TypeFlags.TypeParameter))
    && (target.isUnion() ? target.types : [target]).some(type => !!type.getProperty("kind"))
    && inputs.every(type => type && checker.isTypeAssignableTo(type, target));
  const decisions = candidateTypes(checker, node).map(type => {
    if (type.flags & (api.TypeFlags.Any | api.TypeFlags.Unknown | api.TypeFlags.TypeParameter)) return "unknown";
    const alternatives = type.isUnion() ? type.types : [type];
    const array = alternatives.some(alt => {
      const element = checker.isArrayType(alt) && alt.getNumberIndexType();
      return element && accepts(element);
    });
    if ((inArray || inputs.length === 1) && accepts(type)) return "ref";
    if (array) return "array";
    if (checker.isTypeAssignableTo(checker.getStringType(), type)) return "string";
    return "incompatible";
  });
  const kind = decisions[0];
  if (!kind || kind === "unknown" || decisions.some(other => other !== kind)) return {};
  if (kind === "string" || kind === "incompatible") return { kind };
  return { kind, ...binding(checker, node, ref) };
}

/** SyntaxList includes the actual separators and skips commas inside comments or expressions. */
function arrayTokens(array: ts.ArrayLiteralExpression, source: ts.SourceFile): readonly ts.Node[] {
  return array.getChildren(source).find(child => child.kind === api.SyntaxKind.SyntaxList)?.getChildren(source) ?? [];
}

function arraySeparators(source: ts.SourceFile, from: number, to: number) {
  function visit(node: ts.Node): { prefix: string; suffix: string } | undefined {
    if (node.pos > from || node.end < to) return;
    if (api.isArrayLiteralExpression(node) && node.getStart(source) < from && to < node.end) {
      let prefix = "", suffix = "";
      for (const token of arrayTokens(node, source)) {
        const comma = token.kind === api.SyntaxKind.CommaToken;
        if (token.end <= from) prefix = comma ? "" : ", ";
        else if (token.getStart(source) >= to) {
          suffix = comma ? "" : ", ";
          break;
        } else if (token.getStart(source) < from || token.end > to) {
          return api.forEachChild(node, visit);
        }
      }
      return { prefix, suffix };
    }
    return api.forEachChild(node, visit);
  }
  return visit(source) ?? { prefix: "", suffix: "" };
}

/** Probe an incomplete call in the same language service as completion and diagnostics.
 * The alternate snapshot exists only for the synchronous checker query. */
class ReferenceWorker extends TypeScriptWorker {
  private probe: { file: string; text: string; version: string } | undefined;
  private sequence = 0;

  override getScriptVersion(file: string): string {
    return this.probe?.file === file ? this.probe.version : super.getScriptVersion(file);
  }

  override getScriptSnapshot(file: string) {
    return this.probe?.file === file ? api.ScriptSnapshot.fromString(this.probe.text) : super.getScriptSnapshot(file);
  }

  referencePlan(file: string, from: number, to: number, methods: ReferenceMethod[]): ReferencePlan {
    const service = this.getLanguageService();
    const source = service.getProgram()?.getSourceFile(file);
    if (!source) return {};
    const quote = literalAt(source, from, to);
    if (quote) {
      const checker = service.getProgram()?.getTypeChecker();
      const ref = checker && dextRef(checker);
      function payload(node: ts.Node): boolean | undefined {
        if (node.pos > from || node.end < to) return;
        if (api.isStringLiteralLike(node) && api.isCallExpression(node.parent) && api.isPropertyAccessExpression(node.parent.expression)) {
          return !!checker && !!ref && original(checker, checker.getSymbolAtLocation(node.parent.expression.expression)) === ref
            && ["file", "dir", "attachment"].includes(node.parent.expression.name.text);
        }
        return api.forEachChild(node, payload);
      }
      return { quote, payload: !!payload(source) };
    }
    const marker = "__dext_reference_target";
    const { prefix, suffix } = arraySeparators(source, from, to);
    const offset = from + prefix.length;
    const text = source.text.slice(0, from) + prefix + marker + suffix + source.text.slice(to);
    this.probe = { file, text, version: "probe-" + ++this.sequence };
    try {
      const program = service.getProgram();
      const draft = program?.getSourceFile(file);
      if (!program || !draft) return {};
      const checker = program.getTypeChecker();
      function visit(node: ts.Node): ReferencePlan | undefined {
        if (node.pos > offset || node.end <= offset) return;
        if (api.isIdentifier(node) && node.text === marker && draft) return insertionPlan(checker, node, methods);
        return api.forEachChild(node, visit);
      }
      return { ...visit(draft), prefix, suffix };
    } finally {
      this.probe = undefined;
    }
  }

  referenceChips(file: string): StructuredChip[] {
    const program = this.getLanguageService().getProgram();
    const source = program?.getSourceFile(file);
    if (!program || !source) return [];
    const checker = program.getTypeChecker();
    const ref = dextRef(checker);
    if (!ref) return [];
    const chips: StructuredChip[] = [];
    const separators = new Map<ts.Node, number>();
    function visit(node: ts.Node): void {
      if (api.isArrayLiteralExpression(node) && source) {
        const tokens = arrayTokens(node, source);
        for (const [index, token] of tokens.entries()) {
          if (!api.isCallExpression(token)) continue;
          const next = tokens[index + 1], previous = tokens[index - 1];
          const comma = next?.kind === api.SyntaxKind.CommaToken ? next : previous;
          if (comma?.kind === api.SyntaxKind.CommaToken) separators.set(token, comma.getStart(source));
        }
      }
      if (api.isCallExpression(node) && api.isPropertyAccessExpression(node.expression)
        && !node.questionDotToken && !node.expression.questionDotToken && !node.typeArguments
        && original(checker, checker.getSymbolAtLocation(node.expression.expression)) === ref) {
        const method = node.expression.name.text;
        const arg = node.arguments[0];
        const comma = separators.get(node);
        const span = { start: node.getStart(source), end: node.end, ...(comma === undefined ? {} : { comma }) };
        if (node.getText(source).endsWith(")") && !/[\r\n]/.test(node.getText(source)) && node.arguments.length === 1 && arg && api.isStringLiteralLike(arg)
          && (method === "file" || method === "dir" || method === "snapshot" || method === "attachment" || method === "symbol")) {
          chips.push({ ...span, method, value: arg.text });
        } else if (node.getText(source).endsWith(")") && !node.arguments.length && (method === "selection" || method === "activeFile")) {
          chips.push({ ...span, method, value: method });
        }
      }
      api.forEachChild(node, visit);
    }
    visit(source);
    return chips;
  }
}

self.onmessage = () => initialize((context, options) => new ReferenceWorker(context, options));
