import { AGENT_METHODS } from "../../../shared/lib/dextApi.js";
import { SUPPORTED_AGENT_PROFILE_IDS, type AgentProfile, type AgentSelection } from "../contracts/agent.js";
import type { ModelSelection } from "../../../shared/contracts/agentModels.js";
import { agentCapabilities, selectedPreset } from "./agentCapabilities.js";
import { isRecord } from "../../../shared/lib/record.js";
import type { CallableDefinition, ExecutionMetadata, FieldDefinition } from "../../../shared/contracts/types.js";

export const CLI_BUILTIN_IDS = new Set([...AGENT_METHODS, "create"]);
const selections = SUPPORTED_AGENT_PROFILE_IDS.map(provider => agentCapabilities(provider).model);
const choices = selections.flatMap(options => options.kind === "choice" ? options.values : []);
const objects = selections.filter(options => options.kind === "options");
const catalog = objects.find(options => options.catalog);

function modelProperties(options: Extract<ModelSelection, { kind: "options" }>, models: string[] = []): FieldDefinition[] {
  const fields: FieldDefinition[] = [
    { name: "model", type: models.length ? "enum" : "string", ...(models.length ? { values: models } : {}),
      required: true, description: options.model },
    { name: "reasoning", description: options.reasoning, ...(options.reasoningLevels
      ? { type: "enum", values: [...options.reasoningLevels] } : { type: "string" }) }
  ];
  if (options.speeds) fields.push({ name: "speed", type: "enum", values: [...options.speeds], description: "Standard or Fast processing for this call." });
  return fields;
}

/** Named object types exposed in the generated declaration and API reference. */
export function modelOptionTypes() {
  return objects.flatMap(options => options.shapeType
    ? [{ name: options.shapeType, properties: modelProperties(options) }] : []);
}

export function builtinCliFields(profiles: readonly AgentProfile[] = []): FieldDefinition[] {
  const profile = profiles.find(item => {
    const options = agentCapabilities(item.provider).model;
    return options.kind === "options" && options.catalog;
  });
  const models = [...new Set([...(profile?.models ?? []), ...(profile?.modelOptions?.map((model) => model.id) ?? [])])];
  return [
    { name: "cli", type: "enum", values: [...SUPPORTED_AGENT_PROFILE_IDS], description: "CLI for this call. When set, omitted model options use CLI defaults, not Input settings. Omit both cli and model to use the current Input selection." },
    {
      name: "model", type: "enum", values: [...choices], accepts: ["object"],
      shapeType: objects.flatMap(options => options.shapeType ?? []).join(" | "),
      description: 'Claude: "sonnet" or "opus". Codex: {"model": "model-id", "reasoning": "high", "speed": "standard"}. Harness: {"model": "opaque-option-id", "reasoning": "high"}. Pi: {"model": "provider/modelId", "reasoning": "high"}. Optional; without cli, uses the CLI selected in Input.',
      properties: catalog ? modelProperties(catalog, models) : []
    }
  ];
}

/** The same provider-dependent contract is used by compilation, completion,
 * and execution; callers with a dynamic CLI retain the union until runtime. */
export function specializeBuiltinCli<T extends CallableDefinition>(method: T, cli: unknown): T {
  const provider = SUPPORTED_AGENT_PROFILE_IDS.find(id => id === cli);
  if (!CLI_BUILTIN_IDS.has(method.id) || !provider) return method;
  const options = agentCapabilities(provider).model;
  return {
    ...method,
    input: method.input.map((field): FieldDefinition => {
      if (field.name !== "model") return field;
      const model = { name: field.name, accepts: [], ...(field.description ? { description: field.description } : {}) };
      if (options.kind === "choice") return { ...model, type: "enum", values: [...options.values] };
      const models = field.properties?.find(property => property.name === "model")?.values;
      return { ...model, type: "object", ...(options.shapeType ? { shapeType: options.shapeType } : {}),
        properties: modelProperties(options, options.catalog ? models : undefined) };
    })
  };
}

/** Explicit per-call selection wins over decorator and composer settings.
 * Never carry a Codex model/effort into Claude (or vice versa). */
export function builtinCliMetadata(
  args: Record<string, unknown>, profiles: readonly AgentProfile[],
  selection: AgentSelection, metadata: Readonly<ExecutionMetadata>
): ExecutionMetadata {
  if (args.cli === undefined && args.model === undefined) return metadata;
  const cli = args.cli;
  const explicitCli = typeof cli === "string";
  const id = explicitCli ? cli : selection.profileId ?? metadata.agent;
  const profile = profiles.find((candidate) => candidate.id === id);
  if (!profile) throw new Error(`CLI '${id ?? "default"}' is not configured. Choose a configured CLI from ${SUPPORTED_AGENT_PROFILE_IDS.join(", ")}.`);
  const sameSelection = id === selection.profileId;
  const inheritedModel = !explicitCli && sameSelection ? selection.model ?? "" : "";
  let model = inheritedModel;
  let reasoning: string | undefined;
  let speed: string | undefined;
  if (args.model !== undefined) {
    const options = agentCapabilities(profile.provider).model;
    // The specialized input schema already checked field types and enum values.
    if (options.kind === "choice") {
      if (typeof args.model !== "string") throw new Error("Expected a model name.");
      model = args.model;
    } else {
      if (!isRecord(args.model) || typeof args.model.model !== "string" || !args.model.model.trim()) {
        throw new Error(profile.label + " requires a non-empty model ID.");
      }
      const allowed = modelProperties(options).map(field => field.name);
      const extra = Object.keys(args.model).find(key => !allowed.includes(key));
      if (extra) throw new Error("Unknown " + profile.label + " model option '" + extra + "'.");
      model = args.model.model;
      options.validateId?.(model);
      if (typeof args.model.reasoning === "string") reasoning = args.model.reasoning;
      if (typeof args.model.speed === "string") speed = args.model.speed;
    }
  }
  const inherit = !explicitCli && sameSelection && model === inheritedModel;
  return {
    ...metadata, agent: profile.id, model,
    agentPreset: !explicitCli && sameSelection ? selectedPreset(profile.provider, selection.agentPreset) ?? "" : "",
    reasoningEffort: reasoning ?? (inherit ? selection.reasoningEffort ?? "" : ""),
    speed: speed ?? (inherit ? selection.speed ?? "" : ""),
    serviceTier: speed ? "" : inherit ? selection.serviceTier ?? "" : ""
  };
}
