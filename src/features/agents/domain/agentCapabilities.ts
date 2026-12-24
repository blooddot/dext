import { AGENT_MODELS } from "../../../shared/contracts/agentModels.js";
import { SUPPORTED_AGENT_PROFILE_IDS, type AgentProfile, type AgentProvider } from "../contracts/agent.js";
import type { AgentCapabilities, PlanReporting } from "../contracts/agentRunner.js";
import { commentReporting, schemaReporting, toolReporting } from "./planReporting.js";
import { parsePiModelId } from "./piModels.js";
import { DEFAULT_HARNESS_PRESET, harnessPresetOrDefault } from "./harnessPresetDefault.js";

/** Every Harness conversation runs a preset from the installed catalog. A
 * preset whose tools run outside the Harness sandbox cannot be applied to a
 * read-only turn: the sandbox policy would not confine it. Substitute the
 * confined Harness default so plan generation, and typed previews, stay
 * read-only, while the writable turn (Agent, building a plan, or an applying
 * API call) gets the preset the user selected. */
function harnessPreset(profile: AgentProfile, requested: string, readOnly: boolean): string {
  const presets = profile.presets ?? [];
  // An installed Harness without the preset catalog has no preset to mount,
  // and its own ACP profile composition is the only configuration left.
  if (!presets.length) return "";
  const selected = harnessPresetOrDefault(requested);
  if (!readOnly) return selected;
  const option = presets.find((preset) => preset.id === selected);
  if (!(option?.writableTurnsOnly ?? option?.requiresFullAccess)) return selected;
  return presets.some((preset) => preset.id === DEFAULT_HARNESS_PRESET) ? DEFAULT_HARNESS_PRESET : "";
}

const nativeCli: Omit<AgentCapabilities, "model"> = {
  reasoningDefault: "cli", structuredOutput: "native", planReport: schemaReporting, planDraft: "selected",
  fork: "native", steering: "native", questions: "native", discovery: "cli"
};

const capabilities: Record<AgentProvider, AgentCapabilities> = {
  codex: {
    ...nativeCli,
    model: AGENT_MODELS.codex
  },
  claude: { ...nativeCli, model: AGENT_MODELS.claude },
  "deepseek-harness": {
    reasoningDefault: "model", structuredOutput: "provided", planReport: commentReporting, planDraft: "read-only",
    fork: "provided", steering: "unsupported", questions: "native", discovery: "selection",
    emptyModelsHint: "No models discovered. Using the Harness configuration; run Dext: Configure Agent to refresh this list.",
    preset: { defaultId: DEFAULT_HARNESS_PRESET, resolve: harnessPreset },
    model: AGENT_MODELS["deepseek-harness"]
  },
  pi: {
    reasoningDefault: "model", structuredOutput: "provided", planReport: toolReporting, planDraft: "read-only",
    fork: "native", steering: "native", questions: "provided", discovery: "model",
    plugins: true,
    emptyModelsHint: "No Pi models discovered. Associate an installed Pi CLI using Dext: Configure Agent; configure models and authentication in Pi.",
    model: { ...AGENT_MODELS.pi, validateId: parsePiModelId }
  }
};

export function agentCapabilities(provider: AgentProvider): Readonly<AgentCapabilities> {
  if (!Object.hasOwn(capabilities, provider)) throw new Error("Unsupported Agent backend: " + provider);
  return capabilities[provider];
}

/** The live runner can lack a native schema channel even for a schema-capable CLI. */
export function planReporting(provider: AgentProvider, supportsSchema: boolean): PlanReporting {
  const reporting = agentCapabilities(provider).planReport;
  return reporting.final && !supportsSchema ? commentReporting : reporting;
}

/** Resolve the default before a turn snapshot can be affected by another tab. */
export function selectedPreset(profileId: string | undefined, requested: string | undefined): string | undefined {
  const provider = SUPPORTED_AGENT_PROFILE_IDS.find(id => id === profileId);
  const preset = provider && agentCapabilities(provider).preset;
  return preset ? requested || preset.defaultId : undefined;
}
