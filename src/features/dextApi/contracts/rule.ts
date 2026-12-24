import { resourcePathSegments } from "../../resources/contracts/resourceSession.js";

export const MAX_SELECTED_RULES = 64;

export interface RuleSummary {
  id: string;
  title: string;
  packId: string;
  packName: string;
}

export function isRuleId(id: unknown): boolean {
  if (typeof id !== "string" || id.length > 1024 || !/^(project|global):/.test(id)) return false;
  try {
    resourcePathSegments("rule", id.slice(id.indexOf(":") + 1));
    return true;
  } catch {
    return false;
  }
}
