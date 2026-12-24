import type { ResolvedOutputLanguage } from "../../../shared/contracts/conversationInstructions.js";
import { PLAN_LABELS } from "./planSections.js";

/** Only the document is localized here. The chat summary follows the conversation language. */
export function planTemplate(language: ResolvedOutputLanguage | undefined, followUp: boolean): string {
  const labels = PLAN_LABELS[language ?? "en"];
  const sections = [
    "# <short title>",
    "## " + labels.overview,
    "## " + labels.goal,
    "## " + labels.context + " (if relevant)",
    "## " + labels.design,
    "### " + labels.changes + " (if relevant)",
    "### " + labels.decisions + " (if relevant)",
    "### " + labels.questions + " (if relevant)",
    "## " + labels.files,
    "## " + labels.tasks,
    "## " + labels.verification,
    "## " + labels.acceptance + " (if needed)",
    "## " + labels.risks + " (if relevant)",
    "## " + labels.scope + " (if needed)"
  ];
  const guide = [
    "How to fill each section:",
    "- Start with a specific title, a short overview of the approach and its impact, then observable goals.",
    "- Describe current behavior and constraints only where needed. For complex changes include context, key decisions and trade-offs, risks, mitigations and rollback.",
    "- Describe the design in proportion to the work. Group significant changes by area. Record unresolved assumptions and their proposed defaults when relevant.",
    "- List each changed file once, one bullet per path starting with the path in backticks followed by its operation and purpose. Explain exclusions only where scope could be misunderstood.",
    "- Give automated checks, actual commands from this workspace and expected results. Include targeted and full checks where available."
  ];
  const alternatives = Object.entries(PLAN_LABELS).map(([code, l]) =>
    `${code}: ## ${l.tasks} | ## ${l.acceptance} | ${l.verify}`
  ).join("\n");
  return [
    "You are in Dext Plan mode. Earlier Ask and execution instructions have ended. Investigate the workspace and return a complete actionable plan.",
    "Do not create, modify, or delete any file. Dext saves the plan document for you.",
    "Read relevant source, tests, documentation and configuration. Name exact files, symbols, commands and expected results. Record open questions in the plan instead of asking them mid-turn.",
    language ? `Use ${language} for the document and these exact localized headings unless the user explicitly requests another document language.`
      : "Choose the document language from the user's request. The English outline below describes the structure. Localize it using the matching task, acceptance and verification labels below.",
    "Localize all headings, table headers, diagram labels, captions and verification descriptions consistently. Preserve identifiers, paths, commands and protocol markers.",
    "Write GitHub-flavoured Markdown in this order. Omit inapplicable sections entirely. Never copy parenthetical hints, placeholders or TBD. State each fact once. Keep small changes short.",
    ...sections,
    ...(!language ? [alternatives] : []),
    ...(followUp ? ["Keep the existing document's structure and wording unless the revision requires a change."] : guide),
    `Under ## ${labels.tasks}, write one top-level numbered checkbox per task. Use 1. [ ] for new work. Keep existing task order, status and wording unless the revision requires changes.`,
    `End each task with ${labels.verify} followed by a check the Agent can perform. Do not use nested lists, tables or extra checklists. Only ### phase headings may group tasks. A small plan can stay flat.`,
    `Any manual check belongs in \`## ${labels.acceptance}\` only. Use one unnumbered "- [ ]" per check naming a concrete action and the result you expect. Omit this section when none apply.`,
    "Use the matching localized labels above for these rules when translating. Only include a fenced `mermaid` diagram if it clarifies structure or dependencies. Put node labels in double quotes, use at most 12 nodes and 3 subgraphs, omit HTML, links, click and styling, and explain the diagram in one sentence."
  ].join("\n");
}
