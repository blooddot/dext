export type AgentProvider = typeof SUPPORTED_AGENT_PROFILE_IDS[number];

/** Profile IDs accepted by the `dext.agentCli` setting. Keep this separate
 * from the settings manifest so the runtime can validate hand-entered IDs. */
export const SUPPORTED_AGENT_PROFILE_IDS = ["codex", "claude", "deepseek-harness", "pi"] as const;

/** Per-call model choices used by both the API signature and runtime validation. */
export type ModelSelection =
  | { kind: "choice"; values: readonly string[] }
  | {
    kind: "options";
    model: string;
    reasoning: string;
    /** Constrain model IDs to the discovered catalog when one is available. */
    catalog?: true;
    reasoningLevels?: readonly string[];
    speeds?: readonly string[];
    shapeType?: string;
    validateId?: (value: string) => void;
  };

export const AGENT_MODELS = {
  codex: {
    kind: "options", catalog: true, shapeType: "agent.ModelOptions", model: "Model ID from the Codex model list.",
    reasoning: "Reasoning effort for this call.", reasoningLevels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    speeds: ["standard", "fast"]
  },
  claude: { kind: "choice", values: ["sonnet", "opus"] },
  "deepseek-harness": { kind: "options", model: "Opaque Harness model option from Configure Agent.", reasoning: "Advertised Harness reasoning effort." },
  pi: {
    kind: "options", shapeType: "agent.PiModelOptions", model: "Pi provider/modelId from Configure Agent.",
    reasoning: "Advertised Pi thinking level."
  }
} as const satisfies Record<AgentProvider, ModelSelection>;

type ModelOption<T extends ModelSelection> =
  T extends { kind: "choice" } ? T["values"][number] :
  { model: string; reasoning?: T extends { reasoningLevels: readonly (infer R)[] } ? R : string }
    & (T extends { speeds: readonly (infer S)[] } ? { speed?: S } : { speed?: never });

type Models = typeof AGENT_MODELS;

/** An omitted CLI inherits the current selection, checked when the call starts. */
export type AgentCallOptions =
  | { cli?: undefined; model?: ModelOption<Models[AgentProvider]> }
  | { [K in AgentProvider]: { cli: K; model?: ModelOption<Models[K]> } }[AgentProvider];
