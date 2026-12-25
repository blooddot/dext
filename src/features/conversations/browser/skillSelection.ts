import type { RuleSummary } from "../../dextApi/contracts/rule.js";
import type { SkillCommandSummary, SkillSummary } from "../../dextApi/contracts/skill.js";
import { dedupeSkillIds, MAX_SELECTED_SKILLS } from "../domain/agentSelection.js";

export type PackCheckState = "checked" | "mixed" | "unchecked";

/** One installed pack as the composer tree renders it. */
export interface SkillSelectionGroup {
  packId: string;
  name: string;
  skills: SkillSummary[];
  commands: SkillCommandSummary[];
}

export function groupSkills(
  skills: readonly SkillSummary[],
  commands: readonly SkillCommandSummary[],
  selected: readonly string[] = []
): SkillSelectionGroup[] {
  const groups = new Map<string, SkillSelectionGroup>();
  // A hidden Skill only keeps its row while it is already selected, so the
  // user can still clear it instead of it vanishing from the menu.
  for (const skill of [...skills].sort((left, right) => left.id.localeCompare(right.id))) {
    if (!skill.packId || (skill.hidden && !selected.includes(skill.id))) continue;
    const group = groups.get(skill.packId) ?? {
      packId: skill.packId,
      name: skill.packName ?? skill.packId,
      skills: [],
      commands: []
    };
    group.skills.push(skill);
    groups.set(skill.packId, group);
  }
  for (const command of commands) {
    if (command.packId) groups.get(command.packId)?.commands.push(command);
  }
  return [...groups.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function packCheckState(memberIds: readonly string[], selected: readonly string[]): PackCheckState {
  if (!memberIds.length) return "unchecked";
  const chosen = new Set(selected);
  const count = memberIds.filter((id) => chosen.has(id)).length;
  return count === 0 ? "unchecked" : count === memberIds.length ? "checked" : "mixed";
}

/** Pack members come from the installed catalog, in display order. */
export function togglePack(selected: readonly string[], memberIds: readonly string[], next: boolean, limit = MAX_SELECTED_SKILLS): string[] {
  if (next) {
    return [...new Set([...selected, ...memberIds])].slice(0, limit);
  }
  const remove = new Set(memberIds);
  return selected.filter((id) => !remove.has(id));
}

/** Commands the slash menu may offer for the current skill selection. */
export function commandsForSelection(
  commands: readonly SkillCommandSummary[],
  selected: readonly string[]
): SkillCommandSummary[] {
  const chosen = new Set(selected);
  return commands.filter((command) => chosen.has(command.skillId));
}

/** A lone item is named; a selection that stays inside one pack reads as its
 * count plus the pack name (`2 demo`). Ids the catalog no longer knows fall
 * back to the count. */
export function selectionLabel(selected: readonly string[], items: readonly (SkillSummary | RuleSummary)[] = [], kind: "skill" | "rule" = "skill"): string {
  const count = `${selected.length} ${kind}${selected.length === 1 ? "" : "s"}`;
  if (!selected.length) return `No ${kind}s`;
  const chosen = new Set(selected);
  const named = items.filter((item) => chosen.has(item.id));
  if (named.length !== selected.length) return count;
  if (named.length === 1) return named[0]!.title;
  const packId = named[0]!.packId;
  return packId && named.every((skill) => skill.packId === packId)
    ? `${named.length} ${named[0]!.packName ?? packId}`
    : count;
}

/** The slash menu appears only while the first token on the line is the
 * command itself; a slash inside prose or arguments is ordinary text. */
export function isSlashCommandPrefix(text: string): boolean {
  return /^\/[A-Za-z0-9_.-]*$/.test(text);
}

export { dedupeSkillIds };
