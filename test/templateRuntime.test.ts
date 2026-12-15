import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identifyGitWorktree } from "../src/platform/node/worktreeGit.js";
import { createWorktreeRepository } from "./fixtures/worktreeRepository.js";
import { BUILTIN_METHODS } from "../src/features/workflow/domain/builtins.js";
import { ContextResolver } from "../src/features/workflow/host/contextResolver.js";
import type { ContextHost } from "../src/shared/contracts/context.js";
import { MethodRegistry } from "../src/features/workflow/domain/registry.js";
import { DextRuntime } from "../src/features/workflow/host/runtime.js";
import { parseAgentResult } from "../src/shared/protocol/resultBoundary.js";
import type { AgentResult, InvocationValue } from "../src/shared/contracts/types.js";

const host: ContextHost = {
  selection: async () => ({ uri: "file:///x.ts", content: "const x = 1;", version: 1 }),
  activeFile: async () => ({ uri: "file:///x.ts", content: "const x = 1;", version: 1 }),
  file: async (path) => ({ uri: `file:///${path}`, content: "export const y = 2;", version: 1 }),
  symbol: async () => undefined,
  dir: async (path) => ({ kind: "dirRef", uri: `file:///${path}`, path })
};

const TEMPLATE = `---
dext-template:
  format: markdown
  number: 四位数字编号
  title: 简短标题
  status:
    type: enum
    values: [accepted, rejected]
  context: 背景
  positive:
    type: lines
    description: 正面后果
  sources:
    type: lines
    optional: true
---

# ADR-{{number}}: {{title}}

## 状态

{{status}}

## 背景

{{context}}

## 后果

### 正面

- {{positive}}

## 参考资料

- {{sources}}
`;

const JSON_TEMPLATE = `---
dext-template:
  format: json
  name: 包名，kebab-case
  version: 版本号
  keywords:
    type: lines
    separator: ",\\n"
    description: 关键词，每个写成带双引号的 JSON 字符串
---

{
  "name": "{{name}}",
  "version": "{{version}}",
  "keywords": [
    {{keywords}}
  ]
}
`;

function setup() {
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  return new DextRuntime(registry, new ContextResolver(host));
}

function selectAgent(runtime: DextRuntime): void {
  runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
  runtime.setAgentSelection({ profileId: "codex" });
}

async function withTemplate(
  run: (root: string, runtime: DextRuntime) => Promise<void>
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "dext-template-"));
  try {
    await mkdir(join(root, "templates"), { recursive: true });
    await writeFile(join(root, "templates", "adr.md"), TEMPLATE, "utf8");
    await writeFile(join(root, "templates", "package.json.tpl"), JSON_TEMPLATE, "utf8");
    const runtime = setup();
    runtime.setWorkspaceRoot(root);
    runtime.setWorkspaceTrusted(true);
    selectAgent(runtime);
    await run(root, runtime);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function templateCall(arguments_: { name: string; value: InvocationValue }[]) {
  return { kind: "invocation" as const, method: "template", source: "code" as const, arguments: arguments_ };
}

const FIELD_VALUES = {
  kind: "template",
  number: "0081",
  title: "多轮搜索选择 Medoid",
  status: "accepted",
  context: "逐字段聚合会拼出从未共同出现过的参数。",
  positive: "保留参数联动关系\n不增加 trial 成本"
};

describe("template API", () => {
  it("loads a same-named template from the captured worktree", { tags: "worktree-integration" }, async () => {
    const repo = await createWorktreeRepository();
    const external = join(repo.directory, "task");
    try {
      await repo.git("worktree", "add", "-b", "task", external);
      for (const [root, title] of [[repo.root, "Window"], [external, "Task"]] as const) {
        const templates = join(root, ".dext", "templates");
        await mkdir(templates, { recursive: true });
        await writeFile(join(templates, "adr.md"), TEMPLATE.replace("# ADR-", `# ${title}-`));
      }
      const runtime = setup();
      runtime.setWorkspaceRoot(repo.root);
      runtime.setWorkspaceTrusted(true);
      selectAgent(runtime);
      runtime.setAgentRunner({ run: async () => FIELD_VALUES });
      const identity = await identifyGitWorktree(repo.root, external);
      const invocation = templateCall([
        { name: "input", value: "Record a decision" },
        { name: "source", value: ".dext/templates/adr.md" }
      ]);
      const [primary, task] = await Promise.all([
        runtime.execute(invocation),
        runtime.execute(invocation, [], { worktree: { identity } })
      ]);
      expect(primary.result).toMatchObject({ text: expect.stringContaining("# Window-0081") });
      expect(task.result).toMatchObject({ text: expect.stringContaining("# Task-0081") });
    } finally {
      await repo.cleanup();
    }
  });

  it("renders the template from the model's field values and never from its prose", async () => {
    await withTemplate(async (_root, runtime) => {
      const seen: { outputSchema: unknown; allowWorkspaceWrite: boolean | undefined; includePatch: boolean | undefined }[] = [];
      runtime.setAgentRunner({
        run: async (request) => {
          seen.push({
            outputSchema: request.contract.outputJsonSchema,
            allowWorkspaceWrite: request.allowWorkspaceWrite,
            includePatch: request.includePatch
          });
          return FIELD_VALUES;
        }
      });

      const response = await runtime.execute(templateCall([
        { name: "input", value: "记录这次决策" },
        { name: "source", value: "templates/adr.md" }
      ]));

      expect(response.result).toEqual({
        kind: "template",
        text: [
          "# ADR-0081: 多轮搜索选择 Medoid",
          "",
          "## 状态",
          "",
          "accepted",
          "",
          "## 背景",
          "",
          "逐字段聚合会拼出从未共同出现过的参数。",
          "",
          "## 后果",
          "",
          "### 正面",
          "",
          "- 保留参数联动关系",
          "- 不增加 trial 成本",
          ""
        ].join("\n")
      });
      // Text only: the call never declares or returns a destination.
      expect(Object.keys(response.result as object)).toEqual(["kind", "text"]);
      // An empty optional field removed its section, heading included.
      expect((response.result as { text: string }).text).not.toContain("参考资料");
      // Read-only, and a template call never asks for a patch.
      expect(seen[0]).toMatchObject({ allowWorkspaceWrite: false, includePatch: false });
    });
  });

  it("sends the template's own fields to the provider as the structured-output schema", async () => {
    await withTemplate(async (_root, runtime) => {
      let schema: { properties: Record<string, unknown>; required: string[] } | undefined;
      runtime.setAgentRunner({
        run: async (request) => {
          expect(request).toMatchObject({ structuredApi: true, allowWorkspaceWrite: false, permission: "read-only" });
          expect(request.metadata.instruction).toContain("Dext renders your field values");
          schema = request.contract.outputJsonSchema as typeof schema;
          return FIELD_VALUES;
        }
      });

      await runtime.execute(templateCall([
        { name: "input", value: "记录这次决策" },
        { name: "source", value: "templates/adr.md" }
      ]));

      expect(Object.keys(schema!.properties)).toEqual(["kind", "number", "title", "status", "context", "positive", "sources"]);
      expect(schema!.properties["status"]).toMatchObject({ enum: ["accepted", "rejected"] });
      expect(schema!.required).toContain("positive");
      expect(schema!.required).not.toContain("sources");
    });
  });

  it("keeps Dext-owned preset values out of the model contract and out of the model's reach", async () => {
    await withTemplate(async (_root, runtime) => {
      let schema: { properties: Record<string, unknown> } | undefined;
      runtime.setAgentRunner({
        run: async (request) => {
          schema = request.contract.outputJsonSchema as typeof schema;
          return { ...FIELD_VALUES, number: "9999" };
        }
      });

      const response = await runtime.execute(templateCall([
        { name: "input", value: "记录这次决策" },
        { name: "source", value: "templates/adr.md" },
        { name: "values", value: { number: "0082", status: "rejected" } }
      ]));

      expect(Object.keys(schema!.properties)).not.toContain("number");
      expect(Object.keys(schema!.properties)).not.toContain("status");
      expect((response.result as { text: string }).text).toContain("# ADR-0082");
      expect((response.result as { text: string }).text).toContain("## 状态\n\nrejected");
    });
  });

  it("rejects a model answer that breaks the template contract", async () => {
    await withTemplate(async (_root, runtime) => {
      runtime.setAgentRunner({ run: async () => ({ ...FIELD_VALUES, status: "maybe" }) });
      await expect(runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "templates/adr.md" }
      ]))).rejects.toThrow(/status/);
    });
  });

  it("reads a template from the global templates directory when the workspace has none", async () => {
    await withTemplate(async (root, runtime) => {
      const globalRoot = await mkdtemp(join(tmpdir(), "dext-global-"));
      try {
        await mkdir(join(globalRoot, "templates"), { recursive: true });
        await writeFile(join(globalRoot, "templates", "release.md"), TEMPLATE, "utf8");
        runtime.setTemplateRoot(globalRoot);
        runtime.setAgentRunner({ run: async () => FIELD_VALUES });

        const source = ".dext/templates/release.md";
        const global = await runtime.execute(templateCall([
          { name: "input", value: "x" },
          { name: "source", value: source }
        ]));
        expect((global.result as { text: string }).text).toContain("# ADR-0081");

        // 工作区同名文件优先：放一个改过标题的模板，渲染结果随之变化。
        await mkdir(join(root, ".dext", "templates"), { recursive: true });
        await writeFile(join(root, ".dext", "templates", "release.md"), TEMPLATE.replace("# ADR-", "# Local-"), "utf8");
        const local = await runtime.execute(templateCall([
          { name: "input", value: "x" },
          { name: "source", value: source }
        ]));
        expect((local.result as { text: string }).text).toContain("# Local-0081");
      } finally {
        await rm(globalRoot, { recursive: true, force: true });
      }
    });
  });

  it("repairs an invalid answer against the template's field contract", async () => {
    await withTemplate(async (_root, runtime) => {
      runtime.setAgentRunner({ run: async () => ({ kind: "template", number: "0081" }) });
      let outputFieldSchema: unknown;
      runtime.setResultRepair({
        parse: parseAgentResult,
        repair: async (request) => {
          outputFieldSchema = request.contract?.outputSchema;
          return { result: FIELD_VALUES as unknown as AgentResult };
        }
      });

      const response = await runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "templates/adr.md" }
      ]));

      expect(outputFieldSchema).toBeDefined();
      expect((response.result as { text: string }).text).toContain("# ADR-0081: 多轮搜索选择 Medoid");
    });
  });

  it("requires a trusted workspace and a workspace template", async () => {
    await withTemplate(async (_root, runtime) => {
      runtime.setAgentRunner({ run: async () => FIELD_VALUES });
      runtime.setWorkspaceTrusted(false);
      await expect(runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "templates/adr.md" }
      ]))).rejects.toThrow(/trusted local workspace/);

      runtime.setWorkspaceTrusted(true);
      await expect(runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "../outside.md" }
      ]))).rejects.toThrow(/inside the workspace/);

      await expect(runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "templates/missing.md" }
      ]))).rejects.toThrow(/Unable to read the template/);

      await expect(runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "   " }
      ]))).rejects.toThrow(/template path/);
    });
  });

  it("fails without a configured Agent profile instead of rendering an empty result", async () => {
    await withTemplate(async (_root, runtime) => {
      runtime.setAgentProfiles([]);
      runtime.setAgentSelection({});
      await expect(runtime.execute(templateCall([
        { name: "input", value: "x" },
        { name: "source", value: "templates/adr.md" }
      ]))).rejects.toThrow(/configured Agent profile/);
    });
  });
});

describe("template formats at runtime", () => {
  it("renders valid JSON, keeps the option out of the contract and states the format in the instruction", async () => {
    await withTemplate(async (_root, runtime) => {
      runtime.setAgentSelection({ profileId: "codex", skillLoading: "on-demand", skills: ["conversation-only"] });
      runtime.setConversationSkillLookup(async (id) => ({ id, title: id, path: `skills/${id}/SKILL.md`, revision: "v1", description: id, changed: false }));
      runtime.setRuleLoader(async (path) => path.endsWith("first.md") ? "RULE_FIRST" : "RULE_SECOND");
      let instruction: string | undefined;
      let schema: { properties: Record<string, unknown> } | undefined;
      runtime.setAgentRunner({
        run: async (request) => {
          expect(request.skills).toMatchObject([{ id: "first", explicit: true }, { id: "second", explicit: true }]);
          instruction = request.metadata?.instruction;
          schema = request.contract.outputJsonSchema as typeof schema;
          return { kind: "template", name: "pkg", version: "0.1.0", keywords: '"a"\n"b"' };
        }
      });

      const response = await runtime.execute(templateCall([
        { name: "input", value: "写一个 package.json" },
        { name: "source", value: "templates/package.json.tpl" },
        { name: "skills", value: ["first", "second"] },
        { name: "rules", value: ["first.md", "second.md"] }
      ]));

      expect(response.result).toMatchObject({ kind: "template" });
      expect(JSON.parse((response.result as { text: string }).text))
        .toEqual({ name: "pkg", version: "0.1.0", keywords: ["a", "b"] });
      // `format` is a template option, so it never becomes a model field.
      expect(Object.keys(schema!.properties)).toEqual(["kind", "name", "version", "keywords"]);
      // The format requirement reaches the model as its own instruction.
      expect(instruction).toContain("as JSON");
      expect(instruction).toContain("must parse as valid JSON");
      expect(instruction).toMatch(/RULE_FIRST[\s\S]*RULE_SECOND[\s\S]*as JSON/);
      expect(instruction).not.toContain("conversation-only");
    });
  });

  it("repairs an answer whose fields do not render to valid JSON", async () => {
    await withTemplate(async (_root, runtime) => {
      const attempts: string[] = [];
      runtime.setAgentRunner({
        run: async () => {
          attempts.push("run");
          return { kind: "template", name: 'a"b', version: "0.1.0", keywords: '"x"' };
        }
      });
      let diagnostics: string | undefined;
      runtime.setResultRepair({
        parse: parseAgentResult,
        repair: async (request) => {
          diagnostics = request.diagnostics;
          return { result: { kind: "template", name: "pkg", version: "0.1.0", keywords: '"x"' } as unknown as AgentResult };
        }
      });

      const response = await runtime.execute(templateCall([
        { name: "input", value: "写一个 package.json" },
        { name: "source", value: "templates/package.json.tpl" }
      ]));

      // One model turn, then one repair: the render failure is the diagnostic.
      expect(attempts).toHaveLength(1);
      expect(diagnostics).toContain("Rendered JSON is invalid");
      expect(JSON.parse((response.result as { text: string }).text)).toMatchObject({ name: "pkg" });
    });
  });
});
