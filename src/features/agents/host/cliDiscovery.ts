import type { AgentModelOption, AgentProfile } from "../contracts/agent.js";
import { object } from "../domain/codexConversationEvents.js";
import type { CodexConversationConnection } from "./codexConversationConnection.js";

export interface CliDiscovery {
  options: AgentModelOption[];
  defaults: NonNullable<AgentProfile["defaults"]>;
}

function strings(value: unknown, field?: string): string[] {
  if (!Array.isArray(value)) return [];
  const items = value.map((item: unknown) => field ? object(item)[field] : item);
  return [...new Set(items.filter((item): item is string => typeof item === "string" && !!item))];
}

/** Keep only picker fields. Provider configuration may contain credentials. */
export async function codexDiscovery(connection: Pick<CodexConversationConnection, "request">, cwd: string): Promise<CliDiscovery> {
  const { config } = await connection.request("config/read", { cwd, includeLayers: false });
  const settings = object(config);
  const options: AgentModelOption[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await connection.request("model/list", { limit: 100, ...(cursor ? { cursor } : {}) });
    if (!Array.isArray(page.data)) throw new Error("Invalid Codex model list.");
    for (const entry of page.data) {
      const model = object(entry);
      const id = model.model ?? model.id;
      if (model.hidden || typeof id !== "string" || !id) continue;
      options.push({ id, label: typeof model.displayName === "string" ? model.displayName : id,
        reasoningEfforts: strings(model.supportedReasoningEfforts, "reasoningEffort"),
        ...(typeof model.defaultReasoningEffort === "string" ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
        isDefault: model.isDefault === true,
        ...(Array.isArray(model.inputModalities) ? { supportsImages: model.inputModalities.includes("image") } : {}),
        speedTiers: ["standard", ...strings(model.additionalSpeedTiers)],
        serviceTiers: ["default", ...strings(model.serviceTiers, "id")] });
    }
    cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    if (cursor && seen.has(cursor)) throw new Error("Repeated Codex model cursor.");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { options, defaults: {
    ...(typeof settings.model === "string" ? { model: settings.model } : {}),
    ...(typeof settings.model_reasoning_effort === "string" ? { reasoningEffort: settings.model_reasoning_effort } : {}),
    speed: settings.service_tier === "priority" || settings.service_tier === "fast" ? "fast" : "standard"
  } };
}

export function claudeDiscovery(stdout: string): CliDiscovery {
  const options: AgentModelOption[] = [];
  let settings: Record<string, unknown> = {};
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const frame = object(JSON.parse(line));
    const response = object(frame.response);
    if (frame.type !== "control_response" || response.subtype !== "success") continue;
    const data = object(response.response);
    if (response.request_id === "get_settings") settings = object(data.effective);
    if (response.request_id !== "initialize" || !Array.isArray(data.models)) continue;
    for (const entry of data.models) {
      const model = object(entry);
      const id = model.value;
      if (typeof id !== "string" || !id || id === "default") continue;
      options.push({ id, label: typeof model.displayName === "string" ? model.displayName : id,
        reasoningEfforts: strings(model.supportedEffortLevels), speedTiers: [], serviceTiers: [] });
    }
  }
  const env = object(settings.env);
  const model = process.env.ANTHROPIC_MODEL || settings.model || env.ANTHROPIC_MODEL;
  const effort = process.env.CLAUDE_CODE_EFFORT_LEVEL || settings.effortLevel || env.CLAUDE_CODE_EFFORT_LEVEL;
  return { options, defaults: {
    ...(typeof model === "string" ? { model: options.find((item) => model.split(/[-_.]/).includes(item.id))?.id ?? model } : {}),
    ...(typeof effort === "string" ? { reasoningEffort: effort } : {})
  } };
}
