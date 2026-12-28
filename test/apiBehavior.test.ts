import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compareApiBehavior } from "../src/features/resources/host/apiBehavior.js";

const name = "docs.review";
const path = "docs/review.ts";
const api = (body: string) => `export async function review(count: number) {\n  ${body}\n}`;

describe("static API behavior comparison", () => {
  const wrappers = `
    import { terminal } from "dext";
    const TAG = "list";
    async function first(command: string) { return terminal({ command, timeout_ms: 100 }); }
    async function second(command: string) { return terminal({ command, timeout_ms: 100 }); }
    async function list() { return terminal({ command: TAG, timeout_ms: 100 }); }
    export async function review(x: string) {
      await first(prepare(x));
      await second(x ? next() : fallback());
      return await list();
    }`;
  const merged = `
    import { terminal } from "dext";
    const TAG = "list";
    async function run(command: string) { return terminal({ command, timeout_ms: 100 }); }
    export async function review(x: string) {
      await run(prepare(x));
      await run(x ? next() : fallback());
      return await run(TAG);
    }`;

  it("merges equivalent async wrappers including constant arguments and conditional input", () => {
    expect(compareApiBehavior(ts, { name, path, content: wrappers }, { name, content: merged })).toEqual([]);
  });

  it.each([
    ["argument", "run(TAG)", "run('other')"],
    ["call count", "prepare(x)", "prepare(prepare(x))"],
    ["timeout", "timeout_ms: 100", "timeout_ms: 10"],
    ["await", "await run(prepare", "run(prepare"],
    ["async boundary", "async function run", "function run"],
    ["callee", "return terminal", "return write"],
    ["extra side effect", "return terminal", "log(); return terminal"],
    ["argument evaluation order", "x ? next() : fallback()", "x ? fallback() : next()"]
  ])("rejects merging wrappers with changed %s", (_, before, after) => {
    const draft = { name, content: merged.replace(before, after) };
    expect(compareApiBehavior(ts, { name, path, content: wrappers }, draft)[0]).toContain("API behavior differs");
  });

  it("compares extracted inputs and reports with callbacks, including the final value of a local flag", () => {
    const body = "{ items: data.filter(item => item.ok).map(item => item.id) }";
    const report = "{ written, labels: data.map(item => item.label) }";
    const target = { name, path, content: api(`const data = read(count); send(${body}); let written = false; if (count) written = await save(); return ${report};`) };
    const content = api("const data = read(count); send(input(data)); let written = false; if (count) written = await save(); return result(data, written);")
      + `function input(data) { return ${body}; } function result(data, written) { return ${report}; }`;
    expect(compareApiBehavior(ts, target, { name, content })).toEqual([]);
    for (const changed of [content.replace("item.ok", "!item.ok"), content.replace("item.label", "item.id"),
      content.replace("item.id", "log(item.id)"), content.replace("result(data, written)", "result(data, false)")]) {
      expect(compareApiBehavior(ts, target, { name, content: changed })[0]).toContain("API behavior differs");
    }
  });

  it.each([
    ["condition", "if (count >= 10) send();", "if (count > 10) send();"],
    ["constant", "return count + 1;", "return count + 2;"],
    ["operator", "return -count;", "return +count;"],
    ["prompt", "return ask({ input: 'Review' });", "return ask({ input: 'Publish' });"],
    ["rules", "return ask({ rules: ['a.md'] });", "return ask({ rules: ['b.md'] });"],
    ["template", "return template({ source: 'a' });", "return template({ source: 'b' });"],
    ["argument", "write(count, 1);", "write(1, count);"],
    ["order", "read(); write();", "write(); read();"],
    ["await", "await run();", "run();"],
    ["catch", "try { run(); } catch (e) { throw e; }", "try { run(); } catch (e) {}"],
    ["cancellation", "if (cancelled) return; run();", "run();"],
    ["confirmation", "if ((await ui.confirm()).confirmed) run();", "await ui.confirm(); run();"],
    ["mutation", "save();", "state.count++; save();"],
    ["computed key", "return { count };", "return { other: count };"],
    ["callback", "return items.map(x => x + 1);", "return items.map(x => x - 1);"]
  ])("reports the original and draft locations when %s changes", (_, before, after) => {
    const errors = compareApiBehavior(ts, { path, name, content: api(before) }, { name, content: api(after) });
    expect(errors[0]).toMatch(/Original: api\/docs\/review.ts:.*Draft: api\/docs\/review.ts:/);
  });

  it("allows local renames, removal of unused private functions and synchronous extraction", () => {
    const target = { name, path, content: "function unused() { return 0; }\n" + api("const value = count + 1; if (value >= 10) send(value);") };
    const draft = { name, content: api("const n = count + 1; submit(n);") + "\nfunction submit(total: number) { if (total >= 10) send(total); }" };
    expect(compareApiBehavior(ts, target, draft)).toEqual([]);
  });

  it("allows a wrapper around a call without changing its await or its argument", () => {
    const target = { name, path, content: api("return await ask({ input: count });") };
    const content = api("return await send(count);") + "\nfunction send(x: number) { return ask({ input: x }); }";
    expect(compareApiBehavior(ts, target, { name, content })).toEqual([]);
  });

  it("allows a sequence of statements to be extracted at the return site", () => {
    const body = "const limit = count + 1; if (limit > 10) throw Error('limit'); return limit;";
    const target = { name, path, content: api(body) };
    const content = api("return check(count);") + "\nfunction check(count: number) { " + body + " }";
    expect(compareApiBehavior(ts, target, { name, content })).toEqual([]);
  });

  const original = { name, path, content: api(`const data = read(count);
    const text = data.text.trim();
    if (!text) { throw Error("empty"); }
    if (text.length > 80) throw Error("long");
    const report = { count, text };
    return report;`) };
  const extracted = api(`const data = read(count);
    const text = validate(data);
    const report = build();
    return report;
    function build() { return { count, text }; }`) + `
    function validate(input) {
      const value = input.text.trim();
      if (!value) { throw Error("empty"); }
      if (value.length > 80) throw Error("long");
      return value;
    }`;

  it("compares a validated const and a single-use nested report at their original sites", () => {
    expect(compareApiBehavior(ts, original, { name, content: extracted })).toEqual([]);
  });

  it.each([
    ["initializer", ".trim()", ".toLowerCase()"],
    ["guard", "> 80", ">= 80"],
    ["error", '"empty"', '"blank"'],
    ["early return", 'throw Error("empty")', "return value"],
    ["result", "return value;", "return input.text;"],
    ["async boundary", "function validate", "async function validate"],
    ["captured value", "{ count, text }", "{ count, text: data.text }"],
    ["side effect", "return { count", "send(); return { count"],
    ["extra call", "return report;", "build(); return report;"],
    ["escaping reference", "return report;", "save(build); return report;"],
    ["mutation", "return { count", "count++; return { count"],
    ["receiver", "{ count, text }", "{ count: this.count, text }"]
  ])("rejects a changed %s inside a validator or nested helper", (_, before, after) => {
    const content = extracted.replace(before, after);
    expect(compareApiBehavior(ts, original, { name, content })[0]).toContain("API behavior differs");
  });

  it("keeps mutable input reads at their evaluation sites even in a matching validator", () => {
    const content = api("let data = read(count); const n = data.size; if (data.bad) throw Error(); return n;");
    const draft = api("let data = read(count); const n = check(data); return n;")
      + "function check(data) { const n = data.size; if (data.bad) throw Error(); return n; }";
    expect(compareApiBehavior(ts, { name, path, content }, { name, content: draft })[0]).toContain("API behavior differs");
  });

  it("rejects a guard that would read its caller's uninitialized const through a callback", () => {
    const content = api("const probe = () => n; const n = 1; if (probe()) throw Error(); return n;");
    const draft = api("const probe = () => n; const n = check(probe); return n;")
      + "function check(read) { const x = 1; if (read()) throw Error(); return x; }";
    expect(compareApiBehavior(ts, { name, path, content }, { name, content: draft })[0]).toContain("API behavior differs");
  });

  it("reports multiple unsupported helpers even after an earlier temporary shifts the comparison", () => {
    const content = api("const x = await read({ count }); const n = x.size; return n;");
    const draft = api(`const parts = { count };
      const x = await read(parts);
      const n = size(x);
      const report = wrap(n);
      return report;
      function wrap(n) { return n; }`) + "function size(x) { const { size } = x; return size; }";
    const errors = compareApiBehavior(ts, { name, path, content }, { name, content: draft });
    expect(errors[0]).toContain("Do not hoist inline arguments");
    expect(errors[1]).toContain("api/docs/review.ts:4 cannot expand size().");
    expect(errors[1]).toContain("api/docs/review.ts:5 cannot expand wrap().");
  });

  it("rejects a cancellation that now exits a helper instead of the API", () => {
    const target = { name, path, content: api("if (count === 0) return; send();") };
    const content = api("check(count); send();") + "\nfunction check(n: number) { if (n === 0) return; }";
    expect(compareApiBehavior(ts, target, { name, content })[0]).toContain("API behavior differs");
  });

  it("retains async and recursive boundaries and catches a change within them", () => {
    const content = api("return await walk(count);") + "\nasync function walk(n: number) { if (n > 0) return walk(n - 1); return 1; }";
    const target = { name, path, content };
    expect(compareApiBehavior(ts, target, { name, content: content.replaceAll("walk", "visit") })).toEqual([]);
    expect(compareApiBehavior(ts, target, { name, content: content.replace("n - 1", "n - 2") })[0]).toContain("API behavior differs");
  });

  it("checks an existing helper against its own snapshot even if the entry did not change", () => {
    const content = 'import { value } from "./review/data.ts";\n' + api("return value;");
    const file = { path: "api/docs/review/data.ts", content: "export const value = 42;" };
    const target = { name, path, content, files: [file] };
    const draft = { name, content, files: [{ ...file, content: "export const value = 43;" }] };
    expect(compareApiBehavior(ts, target, draft)[0]).toContain("review/data.ts:1");
    expect(compareApiBehavior(ts, { name, path, content: api("return 42;") }, target)).toEqual([]);
  });

  it("detects a changed imported method and an added module side effect", () => {
    const content = 'import { ask as run } from "dext";\n' + api("return run(count);");
    const target = { name, path, content };
    for (const updated of [content.replace("ask", "agent"), content + "\nwrite();"]) {
      expect(compareApiBehavior(ts, target, { name, content: updated })[0]).toContain("API behavior differs");
    }
  });
});
