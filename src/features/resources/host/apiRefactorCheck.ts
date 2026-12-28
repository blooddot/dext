import { parentPort, workerData } from "node:worker_threads";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import type ts from "typescript";
import { insideRoot, localPathKey } from "../../../platform/node/localPath.js";
import { apiSnapshot, type ResourceDocument, type ResourceTarget } from "../contracts/resourceSession.js";
import { compareApiBehavior } from "./apiBehavior.js";

export interface ApiRefactorCheck {
  compiler: string;
  root: string;
  target: ResourceTarget;
  draft: ResourceDocument;
}

/** Type-check a draft over the real project without loading, emitting or running its modules. */
export function checkApiRefactor({ compiler, root, target, draft }: ApiRefactorCheck): string[] {
  // Only the host's compiler is trusted. Never require TypeScript from a workspace.
  const typescript = createRequire(compiler)(compiler) as typeof ts;
  const configPath = join(root, "tsconfig.json");
  const config = typescript.readConfigFile(configPath, path => typescript.sys.readFile(path));
  if (config.error) throw new Error(typescript.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const { options, fileNames } = typescript.parseJsonConfigFileContent(config.config, typescript.sys, root);
  if (draft.layout) options.noUncheckedSideEffectImports = true;
  const files = apiSnapshot(target, draft);
  const removed = new Set(apiSnapshot(target).filter(item => !files.some(file => file.path === item.path))
    .map(file => localPathKey(join(root, file.path))));
  const affected = target.selection?.affected ?? [target.path];
  const callers = affected.filter(path => !removed.has(localPathKey(join(root, "api", path))) && !files.some(file => file.path === "api/" + path)).map(path => {
    const content = typescript.sys.readFile(join(root, "api", path));
    if (content === undefined) throw new Error(`Cannot check ${path}`);
    return { path: "api/" + path, content };
  });
  const original = [{ path: "api/" + target.path, content: target.content }, ...(target.files ?? []), ...callers];
  // Give the original files a separate directory tree. Baseline imports must resolve
  // against original helpers even when only the helper's inferred result type changed.
  const baseline = join(root, ".dext-refactor-before");
  const host = typescript.createCompilerHost(options);
  const overlay = new Map([...files, ...callers].map(file => [localPathKey(join(root, file.path)), file.content]));
  for (const file of original) overlay.set(localPathKey(join(baseline, file.path)), file.content);
  const originalPath = (file: string) => insideRoot(baseline, file) ? join(root, relative(baseline, file)) : file;
  const directories = new Set<string>();
  for (const file of overlay.keys()) {
    for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) directories.add(dir);
  }
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const directoryExists = host.directoryExists?.bind(host);
  host.readFile = path => removed.has(localPathKey(path)) ? undefined : overlay.get(localPathKey(path)) ?? readFile(originalPath(path));
  host.fileExists = path => !removed.has(localPathKey(path)) && (overlay.has(localPathKey(path)) || fileExists(originalPath(path)));
  host.directoryExists = path => directories.has(localPathKey(path)) || Boolean(directoryExists?.(originalPath(path)));
  host.resolveModuleNameLiterals = (literals, containingFile, _redirect, settings, source) => literals.map(literal => {
    const mode = typescript.getModeForUsageLocation(source, literal, settings);
    const result = typescript.resolveModuleName(literal.text, containingFile, settings, insideRoot(baseline, containingFile)
      ? { ...host, fileExists: path => removed.has(localPathKey(path)) || host.fileExists(path) } : host, undefined, undefined, mode);
    const resolved = result.resolvedModule;
    if (resolved && literal.text.startsWith("dext/api/") && insideRoot(baseline, containingFile)
        && insideRoot(join(root, "api"), resolved.resolvedFileName)) {
      return { ...result, resolvedModule: { ...resolved, resolvedFileName: join(baseline, relative(root, resolved.resolvedFileName)) } };
    }
    return result;
  });
  const program = typescript.createProgram([...fileNames.filter(path => !removed.has(localPathKey(path))), ...[...files, ...callers].map(file => join(root, file.path)),
    ...original.map(file => join(baseline, file.path))], options, host);
  const diagnostics = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
  let syntaxValid = true;
  for (const file of [...files, ...callers]) {
    const source = program.getSourceFile(join(root, file.path));
    if (!source) throw new Error(`Cannot check ${file.path}`);
    if (target.selection?.modules?.importsOnly.includes(file.path.slice(4))) {
      const old = program.getSourceFile(join(baseline, file.path))!;
      const body = (module: ts.SourceFile) => module.statements.filter(statement => !typescript.isImportDeclaration(statement))
        .map(statement => statement.getText(module)).join("\n");
      if (body(old) !== body(source)) return [`Only import declarations may change in ${file.path}.`];
    }
    const syntax = program.getSyntacticDiagnostics(source);
    if (syntax.length) syntaxValid = false;
    diagnostics.push(...syntax, ...program.getSemanticDiagnostics(source));
  }
  const checker = program.getTypeChecker();
  const entryType = (directory: string, path: string) => {
    const source = program.getSourceFile(join(directory, "api", path));
    const module = source && checker.getSymbolAtLocation(source);
    const name = path.split("/").at(-1)!.slice(0, -3);
    const entry = module && checker.getExportsOfModule(module).find(symbol => symbol.name === name);
    return entry && checker.getTypeOfSymbol(entry);
  };
  const errors = diagnostics.slice(0, 15).map(issue => {
    const location = issue.file ? `${relative(root, issue.file.fileName)}:${issue.file.getLineAndCharacterOfPosition(issue.start ?? 0).line + 1} ` : "";
    return `${location}TS${issue.code} ${typescript.flattenDiagnosticMessageText(issue.messageText, "\n")}`;
  });
  for (const path of target.selection?.entries ?? [target.path]) {
    const before = entryType(baseline, path);
    const after = entryType(root, path);
    if (!before || !after || !before.getCallSignatures().length
        || !checker.isTypeAssignableTo(before, after) || !checker.isTypeAssignableTo(after, before)
        || before.getCallSignatures().map(call => call.parameters.length).join() !== after.getCallSignatures().map(call => call.parameters.length).join()) {
      errors.push(`${path}: The public API signature changed. Restore the original parameters and result type.`);
    }
  }
  if (syntaxValid) errors.push(...compareApiBehavior(typescript,
    { ...target, files: [...target.files ?? [], ...callers] },
    { ...draft, files: [...draft.files ?? [], ...callers] }));
  return errors;
}

const request = workerData as (ApiRefactorCheck & { kind: string }) | undefined;
if (parentPort && request?.kind === "api-refactor") parentPort.postMessage(checkApiRefactor(request));
