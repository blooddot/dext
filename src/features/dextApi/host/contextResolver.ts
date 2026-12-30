import type {
  CodeRef,
  ContextReference,
  DirectoryReference,
  DirRef,
  InvocationValue,
  RegisteredCallable,
  ResolvedInvocation,
  InvocationAst
} from "../../../shared/contracts/types.js";
import type { FileRef, Ref, ResolvedRef } from "../../../shared/contracts/fileReference.js";
import { atReferenceOccurrences, attachmentPath, isRef, normalizeFileRef, parseRefs, refText } from "../../../shared/lib/fileReference.js";
import type { ContextHost, TextSnapshot } from "../../../shared/contracts/context.js";
import { toCodeRef } from "../../../platform/node/codeRef.js";
import { isRecord as isRecordValue } from "../../../shared/lib/record.js";

function isContextReference(value: InvocationValue): value is ContextReference {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && "kind" in value
    && typeof value.kind === "string"
    && ["selection", "activeFile", "file", "symbol"].includes(value.kind);
}

function isCodeRef(value: InvocationValue): value is CodeRef {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "kind" in value && value.kind === "codeRef";
}

function isDirectoryReference(value: InvocationValue): value is DirectoryReference {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && "kind" in value && value.kind === "dir";
}

function isDirRef(value: InvocationValue): value is DirRef {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && "kind" in value && value.kind === "dirRef";
}

function isRecord(value: InvocationValue): value is { [key: string]: InvocationValue } {
  return isRecordValue(value);
}

export class ContextResolver {
  constructor(
    private readonly host: ContextHost,
    private readonly attachmentPrompt?: (input: string) => string
  ) {}

  async resolveRefs(values: unknown): Promise<ResolvedRef[]> {
    if (!Array.isArray(values)) throw new Error("Expected an array of references.");
    const results: ResolvedRef[] = [];
    for (const [index, value] of values.entries()) {
      if (!isRef(value)) throw new Error("Invalid reference at index " + index + ".");
      try {
        results.push(await this.read(value.kind === "file" ? normalizeFileRef(value) : value));
      } catch (error) {
        const target = "path" in value ? value.path : "name" in value ? value.name : value.kind;
        throw new Error("ref.resolve[" + index + "] " + target + ": " + (error instanceof Error ? error.message : String(error)), { cause: error });
      }
    }
    return results;
  }

  private async read(ref: Ref): Promise<ResolvedRef> {
    if (ref.kind === "review" || ref.kind === "output") return ref;
    if (ref.kind === "dir") return this.resolveDirectory(ref);
    if (ref.kind !== "file" && ref.kind !== "attachment" && this.host.locate) {
      const target = await this.host.locate(ref);
      if (!target) throw new Error("No accessible workspace target for ref." + ref.kind + ".");
      const code = await this.read(target);
      if (code.kind !== "codeRef") throw new Error("Expected a text document.");
      return ref.kind === "symbol" ? { ...code, symbol: ref.name } : code;
    }
    if (ref.kind === "file" || ref.kind === "attachment") {
      if (this.host.resource) {
        const resource = await this.host.resource(ref);
        if (!resource) throw new Error("File missing or outside the permitted roots.");
        return "kind" in resource ? resource : toCodeRef(resource);
      }
      if (ref.kind === "attachment") throw new Error("Attachment storage unavailable.");
    }
    return this.resolveReference(ref);
  }

  async resolveReference(reference: ContextReference): Promise<CodeRef> {
    let snapshot: TextSnapshot | undefined;
    switch (reference.kind) {
      case "selection":
        snapshot = await this.host.selection();
        break;
      case "activeFile":
        snapshot = await this.host.activeFile();
        break;
      case "file":
        snapshot = await this.host.file(refText(reference).slice(1));
        break;
      case "symbol":
        snapshot = await this.host.symbol(reference.name);
        break;
    }
    if (!snapshot) {
      throw new Error(`Unable to resolve ref.${reference.kind === "activeFile" ? "active_file" : reference.kind}.`);
    }
    return toCodeRef(snapshot);
  }

  async resolveDirectory(reference: DirectoryReference): Promise<DirRef> {
    const directory = await this.host.dir(reference.path);
    if (!directory) throw new Error("Unable to resolve ref.dir.");
    return directory;
  }

  private async resolveValue(value: InvocationValue, context: CodeRef[]): Promise<InvocationValue> {
    if (isCodeRef(value)) {
      context.push(value);
      return value;
    }
    if (isContextReference(value)) {
      const resolved = await this.resolveReference(value);
      context.push(resolved);
      return resolved;
    }
    if (isDirectoryReference(value)) return this.resolveDirectory(value);
    if (isDirRef(value)) return value;
    if (Array.isArray(value)) {
      return Promise.all(value.map((entry) => this.resolveValue(entry, context)));
    }
    if (isRecord(value)) {
      const entries = await Promise.all(Object.entries(value).map(async ([key, entry]) => [
        key,
        await this.resolveValue(entry, context)
      ] as const));
      return Object.fromEntries(entries);
    }
    return value;
  }

  /** Only references passed to this call can contribute context. */
  private async modelInput(value: InvocationValue, context: CodeRef[], attach: boolean): Promise<string> {
    const parts: string[] = [];
    const targets = new Map<string, FileRef | CodeRef>();
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string") {
        parts.push(item);
        if (attach) {
          for (const { ref, expression } of parseRefs(item)) {
            if (ref.kind === "file") targets.set(expression, ref);
          }
        }
        continue;
      }
      if (!isRef(item)) throw new Error("Expected a Dext reference.");
      let ref = item.kind === "file" ? normalizeFileRef(item) : item;
      if (ref.kind === "selection" || ref.kind === "activeFile" || ref.kind === "symbol") {
        if (!this.host.locate) {
          const code = await this.resolveReference(ref);
          const expression = refText({ kind: "file", path: code.uri, ...(code.range ? { range: code.range } : {}) });
          parts.push(expression);
          if (attach) targets.set(expression, code);
          continue;
        }
        const target = await this.host.locate(ref);
        if (!target) throw new Error("No accessible workspace target for ref." + ref.kind + ".");
        ref = target;
      }
      // Encode non-token paths for display only. Reads keep the original path and range.
      let expression = refText(ref);
      if ((ref.kind === "file" || ref.kind === "dir") && atReferenceOccurrences(expression)[0]?.expression !== expression) {
        const uri = this.host.referenceUri?.(ref.path);
        if (uri) expression = refText({ ...ref, path: uri });
      }
      parts.push(expression);
      if (attach && ref.kind === "file" && !attachmentPath(ref.path)) targets.set(expression, ref);
    }
    for (const target of targets.values()) {
      try {
        const code = target.kind === "codeRef" ? target : await this.read(target);
        if (code.kind === "codeRef") context.push(code);
      } catch {
        // Legacy model inputs keep inaccessible tokens as readable text.
      }
    }
    return parts.join("\n");
  }

  async resolve(
    invocation: InvocationAst,
    method: RegisteredCallable,
    literalInput = false
  ): Promise<ResolvedInvocation> {
    const args: ResolvedInvocation["arguments"] = {};
    const context: CodeRef[] = [];
    for (const field of method.input) {
      const provided = invocation.arguments.find((argument) => argument.name === field.name)?.value;
      const value = provided ?? field.default;
      if (value === undefined) {
        continue;
      }
      if (literalInput && field.name === "input" && typeof value === "string") {
        args[field.name] = value;
      } else if (field.acceptsRefs && invocation.source === "code") {
        const input = await this.modelInput(value, context, method.id === "plan" || method.id === "template");
        args[field.name] = this.attachmentPrompt?.(input) ?? input;
      } else {
        args[field.name] = await this.resolveValue(value, context);
      }
    }
    return { invocation, method, arguments: args, context, metadata: {} };
  }
}
