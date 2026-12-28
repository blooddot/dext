import { parentPort, workerData } from "node:worker_threads";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import type ts from "typescript";
import { localPathKey } from "../../../platform/node/localPath.js";
import type { ResourceDocument, ResourceTarget } from "../contracts/resourceSession.js";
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
  const host = typescript.createCompilerHost(options);
  const files = [{ path: "api/" + target.path, content: draft.content }, ...(draft.files ?? []), ...(draft.apiIndex ? [draft.apiIndex] : [])];
  const overlay = new Map(files.map(file => [localPathKey(join(root, file.path)), file.content]));
  const baseline = join(root, "api", target.path + ".before.ts");
  overlay.set(localPathKey(baseline), target.content);
  const directories = new Set<string>();
  for (const file of overlay.keys()) {
    for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) directories.add(dir);
  }
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const directoryExists = host.directoryExists?.bind(host);
  host.readFile = path => overlay.get(localPathKey(path)) ?? readFile(path);
  host.fileExists = path => overlay.has(localPathKey(path)) || fileExists(path);
  host.directoryExists = path => directories.has(localPathKey(path)) || Boolean(directoryExists?.(path));
  const program = typescript.createProgram([baseline, ...fileNames, ...files.map(file => join(root, file.path))], options, host);
  const diagnostics = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
  let syntaxValid = true;
  for (const file of files) {
    const source = program.getSourceFile(join(root, file.path));
    if (!source) throw new Error(`Cannot check ${file.path}`);
    const syntax = program.getSyntacticDiagnostics(source);
    if (syntax.length) syntaxValid = false;
    diagnostics.push(...syntax, ...program.getSemanticDiagnostics(source));
  }
  const checker = program.getTypeChecker();
  const entryType = (path: string) => {
    const source = program.getSourceFile(path);
    const module = source && checker.getSymbolAtLocation(source);
    const entry = module && checker.getExportsOfModule(module).find(symbol => symbol.name === target.name.split(".").at(-1));
    return entry && checker.getTypeOfSymbol(entry);
  };
  const before = entryType(baseline);
  const after = entryType(join(root, "api", target.path));
  const errors = diagnostics.slice(0, 15).map(issue => {
    const location = issue.file ? `${relative(root, issue.file.fileName)}:${issue.file.getLineAndCharacterOfPosition(issue.start ?? 0).line + 1} ` : "";
    return `${location}TS${issue.code} ${typescript.flattenDiagnosticMessageText(issue.messageText, "\n")}`;
  });
  if (!before || !after || !checker.isTypeAssignableTo(before, after) || !checker.isTypeAssignableTo(after, before)
      || before.getCallSignatures().map(call => call.parameters.length).join() !== after.getCallSignatures().map(call => call.parameters.length).join()) {
    errors.push("The public API signature changed. Restore the original parameters and result type.");
  }
  if (syntaxValid) errors.push(...compareApiBehavior(typescript, target, draft));
  return errors;
}

const request = workerData as (ApiRefactorCheck & { kind: string }) | undefined;
if (parentPort && request?.kind === "api-refactor") parentPort.postMessage(checkApiRefactor(request));
