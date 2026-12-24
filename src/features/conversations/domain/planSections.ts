import type { ResolvedOutputLanguage } from "../../../shared/contracts/conversationInstructions.js";

/** The document writer, task panel and acceptance tracker share this vocabulary. */
export const PLAN_LABELS = {
  en: {
    overview: "Overview", goal: "Goal", context: "Context", design: "Design", changes: "Key changes",
    decisions: "Key decisions", questions: "Open questions", files: "Files", tasks: "Tasks", verification: "Verification",
    acceptance: "Acceptance", risks: "Risks and rollback", scope: "Out of scope", verify: "verify:", phases: "Phases"
  },
  "zh-CN": {
    overview: "方案概览", goal: "目标", context: "现状与背景", design: "设计方案", changes: "核心变更",
    decisions: "关键决策", questions: "待确认事项", files: "变更文件", tasks: "任务", verification: "自动验证",
    acceptance: "用户验收", risks: "风险与回退", scope: "不在本次范围内", verify: "验证：", phases: "阶段"
  },
  "zh-TW": {
    overview: "方案概覽", goal: "目標", context: "現況與背景", design: "設計方案", changes: "主要變更",
    decisions: "關鍵決策", questions: "待確認事項", files: "變更檔案", tasks: "任務", verification: "自動驗證",
    acceptance: "使用者驗收", risks: "風險與回復", scope: "不在本次範圍內", verify: "驗證：", phases: "階段"
  },
  ja: {
    overview: "概要", goal: "目標", context: "現状と背景", design: "設計", changes: "主な変更点",
    decisions: "重要な決定", questions: "確認事項", files: "変更ファイル", tasks: "タスク", verification: "自動検証",
    acceptance: "ユーザー受け入れ確認", risks: "リスクとロールバック", scope: "対象外", verify: "検証：", phases: "フェーズ"
  },
  ko: {
    overview: "개요", goal: "목표", context: "현황과 배경", design: "설계", changes: "주요 변경 사항",
    decisions: "주요 결정", questions: "확인 사항", files: "변경 파일", tasks: "작업", verification: "자동 검증",
    acceptance: "사용자 승인", risks: "위험 및 롤백", scope: "범위 제외", verify: "검증:", phases: "단계"
  }
} satisfies Record<ResolvedOutputLanguage, Record<string, string>>;

type TrackedSection = "tasks" | "acceptance" | "files";
const languages = Object.keys(PLAN_LABELS) as ResolvedOutputLanguage[];
const aliases: Record<TrackedSection, RegExp> = {
  tasks: /^(?:todos?|任务列表|任務列表|待办(?:事项|列表)?|待辦(?:事項|列表)?)$/i,
  acceptance: /^(?:user acceptance|验收|驗收|用戶驗收|用户验收清单)$/i,
  files: /^changed files$/i
};

function matchesSection(title: string, section: TrackedSection): boolean {
  return aliases[section].test(title) || languages.some(language => PLAN_LABELS[language][section].toLowerCase() === title.toLowerCase());
}

/** Ignore examples, including headings inside a fenced Markdown sample. */
function* planLines(document: string) {
  let fence: string | undefined;
  for (const line of document.split(/\r?\n/)) {
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    yield { line, level: heading?.[1]?.length, title: heading?.[2] };
  }
}

export function* planSection(document: string, section: TrackedSection) {
  let level: number | undefined;
  for (const row of planLines(document)) {
    if (row.level && row.title) {
      if (level && row.level <= level) break;
      if (!level && matchesSection(row.title, section)) {
        level = row.level;
        continue;
      }
    }
    if (level) yield row;
  }
}

/** Prefer the task heading, which also exists in older plans. */
export function planLanguage(document: string): ResolvedOutputLanguage | undefined {
  let fallback: ResolvedOutputLanguage | undefined;
  for (const { title } of planLines(document)) {
    if (!title) continue;
    const language = languages.find(lang => PLAN_LABELS[lang].tasks.toLowerCase() === title.toLowerCase());
    if (language) return language;
    fallback ??= languages.find(lang => [PLAN_LABELS[lang].overview, PLAN_LABELS[lang].acceptance, PLAN_LABELS[lang].files].includes(title));
  }
  return fallback;
}

const markers = languages.map(lang => PLAN_LABELS[lang].verify.slice(0, -1));
export const TASK_VERIFY = new RegExp(`^(.*\\S)\\s*((?:${markers.join("|")})[:：]\\s*\\S.*)$`, "is");
