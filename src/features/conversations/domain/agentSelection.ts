import type { AgentSelection } from "../../agents/contracts/agent.js";
import { harnessPresetOrDefault } from "../../agents/domain/harnessPresetDefault.js";
import { isRuleId, MAX_SELECTED_RULES } from "../../workflow/contracts/rule.js";
import { isSkillId } from "../../workflow/contracts/skill.js";

/** A conversation may select at most this many skills. The cap bounds the
 * prompt prefix and the composer menu at the same time. */
export const MAX_SELECTED_SKILLS = 64;

/** Trims, validates, dedupes and caps a selection list. Unknown ids are not
 * rejected here: the host cross-checks them against the installed catalog. */
export function dedupeSkillIds(values: readonly unknown[] | undefined): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const value of values ?? []) {
    if (typeof value !== "string") continue;
    const id = value.trim();
    if (!isSkillId(id) || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
    if (next.length >= MAX_SELECTED_SKILLS) break;
  }
  return next;
}

export function normalizeAgentSelection(selection: AgentSelection): AgentSelection {
  const skills = dedupeSkillIds(selection.skills);
  const rules = [...new Set(selection.rules?.filter(isRuleId))].slice(0, MAX_SELECTED_RULES);
  const { piPlugins: rawPlugins, ...rest } = withoutConversationResources(selection);
  // An absent list means every installed Pi package, so only an explicit list
  // is stored; an empty one still means "none".
  const piPlugins = rawPlugins === undefined ? undefined : [...new Set(rawPlugins.filter((id): id is string => typeof id === "string" && Boolean(id.trim())).map((id) => id.trim()))].slice(0, 32);
  return {
    ...rest,
    ...(piPlugins ? { piPlugins } : {}),
    ...(rules.length ? { rules } : {}),
    ...(skills.length ? { skills } : {})
  };
}

/** A new tab starts with no rules or skills: the user opts in for every conversation. */
export function withoutConversationResources(selection: AgentSelection): AgentSelection {
  const { skills: _ignored, rules: _rules, ...rest } = selection;
  void _ignored;
  void _rules;
  if ("skillLoading" in rest) delete rest.skillLoading;
  return rest;
}

/** New conversations keep provider controls and start with empty Rule and Skill selections. */
export function defaultConversationSelection(previous: AgentSelection): AgentSelection {
  return {
    ...withoutConversationResources(previous),
    mode: "agent",
    ...(previous.profileId === "deepseek-harness" ? { agentPreset: harnessPresetOrDefault(previous.agentPreset) } : {})
  };
}
