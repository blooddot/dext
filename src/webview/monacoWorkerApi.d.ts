declare module "monaco-editor/languages/features/typescript/ts.worker.js" {
  import type tsApi from "typescript";
  export const ts: { typescript: typeof tsApi };
  export function initialize(factory: (context: unknown, options: unknown) => TypeScriptWorker): void;
  export class TypeScriptWorker {
    constructor(context: unknown, options: unknown);
    getLanguageService(): tsApi.LanguageService;
    getScriptVersion(file: string): string;
    getScriptSnapshot(file: string): tsApi.IScriptSnapshot | undefined;
  }
}
