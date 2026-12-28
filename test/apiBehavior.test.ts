import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compareApiBehavior } from "../src/features/resources/host/apiBehavior.js";

const name = "docs.review";
const path = "docs/review.ts";
const api = (body: string) => `export async function review(count: number) {\n  ${body}\n}`;

describe("static API behavior comparison", () => {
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
