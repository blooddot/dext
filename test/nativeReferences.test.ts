import { describe, expect, it, vi } from "vitest";
import { inputReferenceDisplayParts } from "../src/features/workspace/domain/fileReference.js";
import { ContextResolver } from "../src/features/dextApi/host/contextResolver.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { MethodRegistry } from "../src/features/dextApi/domain/registry.js";
import { AxAdapter } from "../src/features/agents/domain/axAdapter.js";
import { formatReviewSnapshot, formatOutputSnapshot, refBuilders as ref, referencedAttachmentNames } from "../src/shared/lib/fileReference.js";
import type { ContextHost } from "../src/shared/contracts/context.js";

const range = { start: { line: 9, character: 0 }, end: { line: 29, character: 0 } };
const review = formatReviewSnapshot("src/A.ts", range, "before", "old @src/inner.ts", "turn1");
const output = formatOutputSnapshot("result @src/nested.ts");
const log = "terminal-0123456789abcdef01234567.log";
const path = ".dext-global/attachments/" + log;

function fixture() {
  const file = vi.fn(async (path: string) => path === "missing.ts" ? undefined : { uri: path, content: "live", version: 1 });
  const host: ContextHost = {
    referenceUri: path => "file:///workspace/" + encodeURI(path),
    file, dir: async path => ({ kind: "dirRef", path, uri: path }),
    selection: async () => undefined, activeFile: async () => undefined, symbol: async () => undefined,
    locate: async () => ({ kind: "file", path: "src/A.ts", range })
  };
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  return { file, registry, resolver: new ContextResolver(host) };
}

describe("native references", () => {
  it.each(["", "src/A.ts", "user@example.com", "https://example.org/@src/A.ts", "@a.ts#L3,1-L1,2", "@a.ts#L0,1-L2,1"])(
    "leaves non-chip input %j alone", input => expect(ref.parse(input)).toEqual([]));

  it("keeps offsets, ranges, repeated references and both kinds of snapshots", async () => {
    const source = "📍 @src/A.ts#L10,1-L30,1 @src/\n" + review + output + "@src/A.ts#L10,1-L30,1";
    const { file, resolver } = fixture();
    const entries = ref.parse(source);
    expect(entries.map(item => source.slice(item.start, item.end))).toEqual(entries.map(item => item.expression));
    expect(entries[0]).toMatchObject({ start: 3, ref: { kind: "file", path: "src/A.ts", range } });
    expect(file).not.toHaveBeenCalled();
    const results = await resolver.resolveRefs(entries.map(item => item.ref));
    expect(results).toMatchObject([
      { kind: "codeRef", content: "live" }, { kind: "dirRef", path: "src" },
      { kind: "review", content: "old @src/inner.ts", side: "before", turn: "turn1", range },
      { kind: "output", content: "result @src/nested.ts" }, { kind: "codeRef", content: "live" }
    ]);
    expect(file.mock.calls).toEqual([["src/A.ts#L10,1-L30,1"], ["src/A.ts#L10,1-L30,1"]]);
  });

  it("retains structured attachment paths across JSON history and ignores nested snapshot paths", () => {
    expect(ref.parse("@" + path)[0]?.ref).toEqual(ref.attachment(path));
    expect(referencedAttachmentNames(JSON.stringify({ input: 'ref.attachment("' + path + '")' }))).toEqual(new Set([log]));
    expect(referencedAttachmentNames(formatOutputSnapshot("@" + path))).toEqual(new Set());
    expect(() => ref.attachment("../" + path)).toThrow("Invalid reference");
  });

  it("displays imported literal calls in history while keeping source and local bindings intact", () => {
    const source = 'import { ref as r } from "dext"; await run(r.file("src/A.ts#L1,1-L2,1"), r.selection());';
    const parts = inputReferenceDisplayParts(source);
    expect(parts.filter(part => part.kind === "ref").map(part => part.reference.kind)).toEqual(["file", "selection"]);
    expect(parts.map(part => part.kind === "text" ? part.value : part.reference.expression).join("")).toBe(source);
    const shadow = source + ' function f(r) { return r.file("local.ts"); }';
    expect(inputReferenceDisplayParts(shadow)).toEqual([{ kind: "text", value: shadow }]);
  });

  it("rejects invalid values and reports the failed read index", async () => {
    const { resolver } = fixture();
    expect(ref.isRef({ kind: "file", path: "a.ts", range: { start: range.end, end: range.start } })).toBe(false);
    expect(() => ref.file("a.ts#L0,1-L1,1")).toThrow("Invalid ref.file range");
    await expect(resolver.resolveRefs([{}])).rejects.toThrow("Invalid reference at index 0");
    await expect(resolver.resolveRefs([ref.dir("src"), ref.file("missing.ts")])).rejects.toThrow("ref.resolve[1] missing.ts");
  });

  it.each(["ask", "agent", "plan", "template"])("keeps non-token paths intact in %s without reading a prefix", async method => {
    const { resolver, registry, file } = fixture();
    const target = "src/A B.ts#L10,1-L30,1";
    const input = [ref.file(target), { kind: "file" as const, path: target }, ref.dir("other files")];
    const result = await resolver.resolve({ method, kind: "invocation", source: "code", arguments: [{ name: "input", value: input }] }, registry.get(method)!);
    const text = result.arguments.input;
    if (typeof text !== "string") throw new Error("Expected model input text.");
    expect(ref.parse(text).map(item => item.ref)).toEqual([
      ref.file("file:///workspace/src/A%20B.ts#L10,1-L30,1"), ref.file("file:///workspace/src/A%20B.ts#L10,1-L30,1"),
      ref.dir("file:///workspace/other%20files")
    ]);
    expect(file.mock.calls).toEqual(method === "plan" || method === "template" ? [[target]] : []);
  });

  it("rejects malformed or conflicting inline ranges before reading any file", async () => {
    const { resolver, file } = fixture();
    await expect(resolver.resolveRefs([{ kind: "file", path: "a.ts#L0,1-L2,4" }])).rejects.toThrow("Invalid ref.file range");
    await expect(resolver.resolveRefs([{ kind: "file", path: "a.ts#L1,1-L2,4", range }])).rejects.toThrow("Conflicting ref.file ranges");
    expect(file).not.toHaveBeenCalled();
  });

  it.each(["ask", "agent", "plan", "template"])("binds %s input without reading snapshots or injecting unrelated context", async method => {
    const { resolver, registry, file } = fixture();
    const definition = registry.get(method)!;
    const input = [ref.selection(), ref.snapshot(review + " note"), ref.snapshot(output)];
    const ax = new AxAdapter();
    ax.validateInput(ax.compile(definition), { input, ...(method === "template" ? { source: "a.md" } : {}) });
    const result = await resolver.resolve({ method, kind: "invocation", source: "code", arguments: [{ name: "input", value: input }] }, definition);
    expect(result.arguments.input).toBe("@src/A.ts#L10,1-L30,1\n" + review + " note\n" + output);
    expect(file).toHaveBeenCalledTimes(method === "ask" || method === "agent" ? 0 : 1);
  });
});
