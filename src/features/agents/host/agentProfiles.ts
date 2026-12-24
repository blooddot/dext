import type { AgentDiscovery } from "../contracts/agentRunner.js";
import type * as vscode from "vscode";
import type { AgentModelOption, AgentProfile, AgentSelection, StoredAgentProfile } from "../contracts/agent.js";
import { SUPPORTED_AGENT_PROFILE_IDS } from "../contracts/agent.js";
export { AGENT_PERMISSIONS, SUPPORTED_AGENT_PROFILE_IDS } from "../contracts/agent.js";
export type { AgentModelOption, AgentPermission, AgentProfile, AgentProvider, AgentSelection, HarnessPresetOption, StoredAgentProfile, WritableAgentPermission } from "../contracts/agent.js";

const STORAGE_KEY = "dext.agentProfiles";
const SELECTION_KEY = "dext.agentSelection";

const CLAUDE_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const CLAUDE_MODELS: AgentModelOption[] = [
  { id: "opus", label: "Opus", reasoningEfforts: CLAUDE_REASONING_EFFORTS, speedTiers: [], serviceTiers: [] },
  { id: "sonnet", label: "Sonnet", reasoningEfforts: CLAUDE_REASONING_EFFORTS, speedTiers: [], serviceTiers: [] }
];
const DEFAULT_PROFILES: readonly AgentProfile[] = [
  { id: "codex", label: "Codex CLI", provider: "codex", command: "codex", models: [] },
  { id: "claude", label: "Claude CLI", provider: "claude", command: "claude", models: CLAUDE_MODELS.map((model) => model.id), modelOptions: CLAUDE_MODELS },
  { id: "deepseek-harness", label: "DeepSeek Harness", provider: "deepseek-harness", command: "dsh", models: [] },
  { id: "pi", label: "Pi CLI", provider: "pi", command: "pi", models: [], writablePermissions: ["full-access"] }
];

function mergeProfiles(stored: readonly StoredAgentProfile[] | undefined): AgentProfile[] {
  const normalizedStored = stored?.filter((profile) => SUPPORTED_AGENT_PROFILE_IDS.includes(profile.provider) && profile.id === profile.provider);
  return DEFAULT_PROFILES.map((defaults) => {
    const saved = normalizedStored?.find((profile) => profile.id === defaults.id);
    const savedOptions = saved?.modelOptions ?? [];
    const modelOptions = [...defaults.modelOptions ?? [], ...savedOptions]
      .filter((candidate, index, all) => all.findIndex((item) => item.id === candidate.id) === index);
    const knownModels = modelOptions.map((model) => model.id);
    const models = [...new Set([...(saved?.models ?? []), ...defaults.models, ...knownModels])];
    return {
      ...defaults,
      ...saved,
      ...(defaults.writablePermissions ? { writablePermissions: [...defaults.writablePermissions] } : {}),
      models,
      ...(modelOptions.length ? { modelOptions } : {})
    };
  }).concat(
    (normalizedStored ?? [])
      .filter((profile) => !DEFAULT_PROFILES.some((defaults) => defaults.id === profile.id))
      .map((profile) => ({ ...profile, models: [...profile.models] }))
  );
}

export class AgentProfileStore {
  private readonly discoveries = new Map<string, AgentDiscovery>();
  private profiles: AgentProfile[];
  private selection: AgentSelection = {};

  constructor(private readonly state?: vscode.Memento) {
    const stored = state?.get<StoredAgentProfile[]>(STORAGE_KEY);
    this.profiles = mergeProfiles(stored);
    const storedSelection = state?.get<AgentSelection>(SELECTION_KEY) ?? {};
    const { mode, skills: storedSkills, rules: storedRules, ...globalSelection } = storedSelection;
    void mode;
    void storedSkills;
    void storedRules;
    if ("skillLoading" in globalSelection) delete globalSelection.skillLoading;
    this.selection = globalSelection.profileId && !this.profiles.some((profile) => profile.id === globalSelection.profileId)
      ? { ...globalSelection, profileId: this.profiles[0]?.id ?? "codex", model: "", reasoningEffort: "", speed: "", serviceTier: "" }
      : globalSelection;
  }

  setDiscovery(id: string, discovery: AgentDiscovery): void {
    if (discovery.options.length) this.discoveries.set(id, discovery);
  }

  clearDiscovery(): void {
    this.discoveries.clear();
  }

  configured(id: string): AgentProfile | undefined {
    const profile = this.profiles.find((item) => item.id === id);
    return profile && structuredClone(profile);
  }

  list(enabledIds?: readonly string[]): AgentProfile[] {
    const enabled = enabledIds ? new Set(enabledIds) : undefined;
    return this.profiles
      .filter((profile) => !enabled || enabled.has(profile.id))
      .map((saved) => {
        const discovery = this.discoveries.get(saved.id);
        if (!discovery) return saved;
        const custom = saved.models.filter((id) => !discovery.options.some((item) => item.id === id)
          && !CLAUDE_MODELS.some((item) => item.id === id && saved.provider === "claude"));
        return { ...saved, defaults: discovery.defaults,
          models: [...discovery.options.map((item) => item.id), ...custom],
          modelOptions: [...discovery.options, ...(saved.modelOptions ?? []).filter((item) => custom.includes(item.id))] };
      })
      .map((profile) => ({
        ...profile,
        defaults: { ...profile.defaults },
        models: [...profile.models],
        ...(profile.writablePermissions ? { writablePermissions: [...profile.writablePermissions] } : {}),
        ...(profile.presets ? { presets: profile.presets.map((preset) => ({ ...preset })) } : {}),
        ...(profile.modelOptions ? { modelOptions: profile.modelOptions.map((model) => ({ ...model, reasoningEfforts: [...model.reasoningEfforts], speedTiers: [...model.speedTiers], serviceTiers: [...model.serviceTiers] })) } : {})
      }));
  }

  currentSelection(): AgentSelection {
    return { ...this.selection };
  }

  setSelection(selection: AgentSelection): void {
    // The sidebar supplies the complete active-tab selection. Preserve empty
    // strings as intentional resets (for example when changing model).
    this.selection = {
      ...(selection.mode !== undefined ? { mode: selection.mode } : {}),
      ...(selection.permission !== undefined ? { permission: selection.permission } : {}),
      ...(selection.profileId !== undefined ? { profileId: selection.profileId } : {}),
      ...(selection.model !== undefined ? { model: selection.model } : {}),
      ...(selection.agentPreset !== undefined ? { agentPreset: selection.agentPreset } : {}),
      ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
      ...(selection.speed !== undefined ? { speed: selection.speed } : {}),
      ...(selection.serviceTier !== undefined ? { serviceTier: selection.serviceTier } : {}),
      ...(selection.rules !== undefined ? { rules: [...selection.rules] } : {}),
      ...(selection.skills !== undefined ? { skills: [...selection.skills] } : {}),
      ...(selection.piPlugins !== undefined ? { piPlugins: [...selection.piPlugins] } : {})
    };
    // Rules and Skills belong to one conversation, so they stay in memory and never leak
    // into the global (new-tab) selection. A Pi package list does the same: a
    // new tab starts on every installed package.
    const { mode, skills, rules, piPlugins, ...globalSelection } = this.selection;
    void mode;
    void skills;
    void rules;
    void piPlugins;
    void this.state?.update(SELECTION_KEY, globalSelection);
  }

  update(profile: AgentProfile): void {
    if (!SUPPORTED_AGENT_PROFILE_IDS.includes(profile.provider) || profile.id !== profile.provider) throw new Error(`Unsupported Agent backend: ${profile.id}`);
    const modelOptions = profile.modelOptions ? [...profile.modelOptions] : [];
    for (const id of profile.models) {
      if (!modelOptions.some((model) => model.id === id)) {
        modelOptions.push({ id, label: id, reasoningEfforts: [], speedTiers: [], serviceTiers: [] });
      }
    }
    const normalized = {
      ...profile,
      models: [...new Set(profile.models)],
      ...(modelOptions.length ? { modelOptions } : {})
    };
    const index = this.profiles.findIndex((candidate) => candidate.id === profile.id);
    if (index < 0) this.profiles.push(normalized);
    else this.profiles[index] = normalized;
    void this.state?.update(STORAGE_KEY, this.profiles);
  }
}
