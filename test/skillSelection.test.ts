import { describe, expect, it } from "vitest";
import {
  commandsForSelection,
  dedupeSkillIds,
  groupSkills,
  isSlashCommandPrefix,
  packCheckState,
  selectionLabel,
  togglePack
} from "../src/features/conversations/browser/skillSelection.js";
import type { SkillCommandSummary, SkillSummary } from "../src/features/dextApi/contracts/skill.js";

const skill = (id: string, packId?: string): SkillSummary => ({
  id, title: id, description: `${id} description`, commandIds: [],
  ...(packId ? { packId, packName: packId } : {})
});
const command = (id: string, skillId: string, packId?: string): SkillCommandSummary => ({
  id, title: id, description: "", skillId, syntax: `/${id}`,
  ...(packId ? { packId, packName: packId } : {})
});

describe("skill selection tree", () => {
  it("shows only packed skills and their commands even for a previous loose selection", () => {
    const groups = groupSkills(
      [skill("loose"), skill("review", "demo"), skill("audit", "demo")],
      [command("review", "review", "demo"), command("loose-command", "loose")],
      ["loose"]
    );
    expect(groups.map((group) => [group.packId, group.name, group.skills.map((item) => item.id)])).toEqual([
      ["demo", "demo", ["audit", "review"]]
    ]);
    expect(groups[0]?.commands.map((item) => item.id)).toEqual(["review"]);
  });

  it("keeps hidden skills out of the menu unless they are selected", () => {
    const skills = [skill("loose"), { ...skill("api-only", "demo"), hidden: true }, skill("review", "demo")];
    expect(groupSkills(skills, []).map((group) => [group.packId, group.skills.map((item) => item.id)])).toEqual([
      ["demo", ["review"]]
    ]);
    expect(groupSkills(skills, [], ["api-only"]).flatMap((group) => group.skills.map((item) => item.id)))
      .toEqual(["api-only", "review"]);
  });

  it("computes tri-state packs and toggles every member", () => {
    expect(packCheckState(["a", "b"], [])).toBe("unchecked");
    expect(packCheckState(["a", "b"], ["a"])).toBe("mixed");
    expect(packCheckState(["a", "b"], ["a", "b"])).toBe("checked");
    expect(togglePack(["x"], ["a", "b"], true)).toEqual(["x", "a", "b"]);
    expect(togglePack(["x", "a", "b"], ["a", "b"], false)).toEqual(["x"]);
    expect(togglePack(["project:a.md"], ["global:b.md"], true)).toEqual(["project:a.md", "global:b.md"]);
    expect(togglePack(["project:a.md"], ["global:b.md"], false)).toEqual(["project:a.md"]);
  });

  it("dedupes, caps and labels the selection", () => {
    expect(dedupeSkillIds(["a", "a", " bad/id ", "b"])).toEqual(["a", "b"]);
    expect(dedupeSkillIds(Array.from({ length: 70 }, (_, index) => `skill-${index}`))).toHaveLength(64);
    expect(selectionLabel([])).toBe("No skills");
    expect(selectionLabel(["a"])).toBe("1 skill");
    expect(selectionLabel(["a", "b"])).toBe("2 skills");
    const skills = [skill("review", "demo"), skill("audit", "demo"), skill("loose")];
    expect(selectionLabel(["review"], skills)).toBe("review");
    expect(selectionLabel(["review", "audit"], skills)).toBe("2 demo");
    expect(selectionLabel(["review", "loose"], skills)).toBe("2 skills");
    expect(selectionLabel(["loose", "gone"], skills)).toBe("2 skills");
    expect(selectionLabel(["gone"], skills)).toBe("1 skill");
  });

  it("offers commands only for selected skills", () => {
    const commands = [command("review", "review"), command("deploy", "deploy")];
    expect(commandsForSelection(commands, ["review"]).map((item) => item.id)).toEqual(["review"]);
    expect(commandsForSelection(commands, [])).toEqual([]);
  });

  it("recognizes only a first-token slash prefix", () => {
    expect(isSlashCommandPrefix("/")).toBe(true);
    expect(isSlashCommandPrefix("/demo-review")).toBe(true);
    expect(isSlashCommandPrefix("/review src/a.ts")).toBe(false);
    expect(isSlashCommandPrefix("please /review")).toBe(false);
    expect(isSlashCommandPrefix("/review/deeper")).toBe(false);
  });
});
