import type { ResolvedOutputLanguage } from "../../../shared/contracts/conversationInstructions.js";
import { PLAN_FALLBACK_CONVERSATION, type PlanResponse } from "./planResponse.js";
import { PLAN_LABELS, planLanguage, planSection } from "./planSections.js";
import { planAcceptanceItems, planTodoItems } from "./planTodoProgress.js";

const savedMessages = {
  en: ["Plan created.", "Plan updated."],
  "zh-CN": ["已生成计划。", "已更新计划。"],
  "zh-TW": ["已建立計畫。", "已更新計畫。"],
  ja: ["計画を作成しました。", "計画を更新しました。"],
  ko: ["계획을 작성했습니다.", "계획을 수정했습니다."]
} as const;

/** A custom outline may group paths or use a table. Count only an explicit list of paths. */
function fileCount(document: string): number {
  const paths = new Set<string>();
  for (const { line, title } of planSection(document, "files")) {
    if (title || !line.trim()) continue;
    const path = /^\s*[-*+]\s+`([^`]+)`/.exec(line)?.[1];
    if (!path) return 0;
    paths.add(path);
  }
  return paths.size;
}

/** Counts come from the saved task and acceptance sections, never model estimates. */
export function planSummary(plan: PlanResponse, previous?: string, language?: ResolvedOutputLanguage | null): string {
  const locale = language ?? planLanguage(plan.document) ?? "en";
  const labels = PLAN_LABELS[locale];
  const tasks = planTodoItems(plan.document);
  const oldTasks = previous === undefined ? undefined : planTodoItems(previous).length;
  const phases = new Set(tasks.map(task => task.group).filter(Boolean)).size;
  const files = fileCount(plan.document);
  const acceptance = planAcceptanceItems(plan.document).length;
  const counts = [
    phases && `${labels.phases} ${phases}`,
    oldTasks !== undefined && oldTasks !== tasks.length
      ? `${labels.tasks} ${oldTasks} → ${tasks.length}` : tasks.length && `${labels.tasks} ${tasks.length}`,
    files && `${labels.files} ${files}`,
    acceptance && `${labels.acceptance} ${acceptance}`
  ].filter(Boolean);
  const summary = plan.conversation === PLAN_FALLBACK_CONVERSATION || plan.conversation === plan.document
    ? savedMessages[locale][previous === undefined ? 0 : 1] : plan.conversation;
  return counts.length ? `${summary}\n\n${counts.join(" · ")}` : summary;
}
