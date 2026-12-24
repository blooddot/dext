import type { AgentProfile, AgentProvider } from "../contracts/agent.js";
import type { AgentCapabilities } from "../contracts/agentRunner.js";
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

const nativeCli: AgentCapabilities = {
  structuredOutput: "native", planReport: "schema", planDraft: "selected",
  fork: "native", steering: "native", questions: "native", discovery: "cli"
};

const capabilities: Record<AgentProvider, AgentCapabilities> = {
  codex: nativeCli,
  claude: nativeCli,
  "deepseek-harness": {
    structuredOutput: "provided", planReport: "comment", planDraft: "read-only",
    fork: "provided", steering: "unsupported", questions: "native", discovery: "selection",
    preset: harnessPreset
  },
  pi: {
    structuredOutput: "provided", planReport: "tool", planDraft: "read-only",
    fork: "native", steering: "native", questions: "provided", discovery: "model"
  }
};

export function agentCapabilities(provider: AgentProvider): Readonly<AgentCapabilities> {
  if (!Object.hasOwn(capabilities, provider)) throw new Error("Unsupported Agent backend: " + provider);
  return capabilities[provider];
}
