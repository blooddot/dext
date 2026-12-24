import { describe, expect, it } from "vitest";
import { planLanguage } from "../src/features/conversations/domain/planSections.js";
import { planTemplate } from "../src/features/conversations/domain/planTemplate.js";
import { planSummary } from "../src/features/conversations/domain/planSummary.js";
import { discussionReply, PLAN_FALLBACK_CONVERSATION } from "../src/features/conversations/domain/planResponse.js";
import { planTodoItems, planAcceptanceItems } from "../src/features/conversations/domain/planTodoProgress.js";
import { agentTodoRows } from "../src/features/conversations/presentation/agentTodoPresentation.js";

describe("Plan document language", () => {
  it.each([
    ["zh-CN", "任务", "用户验收", "验证："],
    ["zh-TW", "任務", "使用者驗收", "驗證："],
    ["en", "Tasks", "Acceptance", "verify:"],
    ["ja", "タスク", "ユーザー受け入れ確認", "検証："],
    ["ko", "작업", "사용자 승인", "검증:"]
  ] as const)("tracks %s phases and user checks independently on creation and revision", (language, tasks, acceptance, verify) => {
    const text = `# Cache
~~~md
## Tasks
1. [ ] sample
~~~
## ${tasks}
### API
1. [x] cache.ts ${verify} npm test
## ${acceptance}
- [ ] Open UI
## Other
- [ ] excluded`;

    const items = planTodoItems(text);

    expect(planLanguage(text)).toBe(language);
    for (const followUp of [false, true]) {
      const instruction = planTemplate(language, followUp);
      expect(instruction).toContain("## " + tasks);
      expect(instruction).toContain("## " + acceptance);
      expect(instruction).toContain(verify);
    }
    expect(items).toEqual([{ id: "plan-1", group: "API", text: `cache.ts ${verify} npm test`, status: "completed" }]);
    expect(agentTodoRows(items, false)).toContain(`class="agent-todo-verify">${verify} npm test</div>`);
    expect(planAcceptanceItems(text)).toEqual([expect.objectContaining({ text: "Open UI", checked: false })]);
  });

  it("compares the revised tasks against a legacy document and counts explicit paths only once", () => {
    const plan = {
      conversation: "合并重复操作。",
      document: "## 变更文件\n- `app.ts` 修改\n- `app.ts` 说明\n## 任务\n### 缓存\n1. [ ] 更新\n## 用户验收\n- [ ] 打开"
    };
    const previous = "## TODOs\n1. [ ] first\n2. [ ] second";

    expect(planSummary(plan, previous)).toBe("合并重复操作。\n\n阶段 1 · 任务 2 → 1 · 变更文件 1 · 用户验收 1");
  });

  it("localizes missing chat summaries and avoids echoing the document", () => {
    const document = "## 任务\n1. [ ] 更新";
    expect(planSummary({ conversation: PLAN_FALLBACK_CONVERSATION, document })).toBe("已生成计划。\n\n任务 1");
    expect(planSummary({ conversation: document, document }, document)).toBe("已更新计划。\n\n任务 1");
  });

  it.each([
    ['{"conversation":"Answer","document":"# Body"}', "Answer"],
    ["Answer\n<!-- dext-plan:start -->\n# Body\n<!-- dext-plan:end -->", "Answer"],
    ["# Requested text\n## Tasks\n1. [ ] Read", "# Requested text\n## Tasks\n1. [ ] Read"],
    ["{example}", "{example}"]
  ])("keeps the answer when a resumed provider replies with %s", (input, expected) => {
    expect(discussionReply(input)).toBe(expected);
  });
});
