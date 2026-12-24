import type { ModelSelection } from "../../../shared/contracts/agentModels.js";
import type { AgentModelOption, AgentMcpServer, AgentPermission, AgentProfile, AgentSkill } from "./agent.js";
import type { AxMethodContract } from "../domain/axAdapter.js";
import type { AgentTodoItem, AgentStreamEvent, AgentTokenUsage, ExecutionMetadata, RegisteredCallable, ResolvedInvocation } from "../../../shared/contracts/types.js";
import type { ConversationInstructions } from "../domain/conversationInstructions.js";

interface AgentRequest {
  profile: AgentProfile;
  cwd: string;
  model?: string;
  reasoningEffort?: string;
  speed?: string;
  serviceTier?: string;
  /** Host-filtered CLI arguments. */
  cliArguments?: readonly string[];
  onEvent?: (event: AgentStreamEvent) => void;
  signal?: AbortSignal;
}

interface AgentTurn extends AgentRequest {
  skills?: readonly AgentSkill[];
  workspaceTrusted?: boolean;
  agentPreset?: string;
  metadata: Readonly<ExecutionMetadata>;
  /** The selected tier only takes effect when the host also grants writes. */
  permission?: AgentPermission;
}

export interface AgentExecutionRequest extends AgentTurn {
  method: RegisteredCallable;
  resolved: ResolvedInvocation;
  contract: AxMethodContract;
  /** Isolated ask/plan/agent/template API with a Dext-owned instruction. */
  structuredApi?: true;
  allowWorkspaceWrite?: boolean;
  /** When false, the Agent reports conclusions in text and must not produce a
   * patch (agent(patch=false)). Defaults to true. */
  includePatch?: boolean;
}

/** An interactive turn may carry a host-owned schema while retaining session state. */
export interface AgentConversationRequest extends AgentTurn {
  outputSchema?: object;
  /** Explicit task reports from a provider tool or hidden message during plan execution. */
  planTodo?: (report: unknown) => void;
  mode: "agent" | "ask" | "plan";
  input: string;
  conversationInstructions?: Readonly<ConversationInstructions>;
  /** Trusted conversation rules. Only deliver via a native instruction channel. */
  ruleText?: string;
  allowWorkspaceWrite: boolean;
  mcpServers?: readonly AgentMcpServer[];
}

/**
 * One read-only turn whose answer is constrained by the provider's own
 * structured-output channel (Codex App Server or CLI, Claude `--json-schema`).
 * Unlike `run`, the caller owns the contract, so the result is the raw
 * schema-conforming message text rather than a value parsed as a Dext result.
 * A provider without such a channel cannot serve this request.
 */
export interface AgentStructuredRequest extends AgentRequest {
  input: string;
  outputSchema: object;
}

export interface AgentRepairRequest {
  profile: AgentProfile;
  cwd: string;
  /** Complete prompt text; the transport owns no other context. */
  prompt: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  cliArguments?: readonly string[];
}

export interface AgentRunner {
  supportsConversationSchema?(provider: AgentProfile["provider"]): boolean;
  run(request: AgentExecutionRequest): Promise<unknown>;
  runConversation?(request: AgentConversationRequest): Promise<string>;
  runStructured?(request: AgentStructuredRequest): Promise<string>;
  endSession?(sessionId: string): void;
  dispose?(): void | Promise<void>;
}

export interface AgentDiscovery {
  options: AgentModelOption[];
  defaults: NonNullable<AgentProfile["defaults"]>;
}

/** Every installed adapter supports both interactive and isolated turns. */
export interface AgentAdapter extends AgentRunner {
  discoverPresets?(profile: AgentProfile): Promise<NonNullable<AgentProfile["presets"]>>;
  discoverModels(profile: AgentProfile, cwd: string, args: readonly string[], model?: string, trusted?: boolean): Promise<AgentDiscovery>;
  discoveryIdentity?(cwd: string, trusted: boolean, command: string | undefined, args: readonly string[]): string;
  refreshSettings?(): Promise<unknown>;
  repair?(request: AgentRepairRequest): Promise<{ text: string; usage?: AgentTokenUsage }>;
  runConversation(request: AgentConversationRequest): Promise<string>;
  setTimeoutMs(timeoutMs: number): void;
  setIdleTimeoutMs(timeoutMs: number): void;
}

export type CapabilitySource = "native" | "provided" | "unsupported";
export interface PlanReporting {
  instruction(items: readonly AgentTodoItem[]): string;
  final?: {
    schema: object;
    read(text: string, report: (value: unknown) => void): string;
  };
}

/** Static transport guarantees. Live actions still require a turn registration. */
export interface AgentCapabilities {
  model: ModelSelection;
  /** Whether the configured effort follows a model switch. */
  reasoningDefault: "cli" | "model";
  structuredOutput: CapabilitySource;
  planReport: PlanReporting;
  planDraft: "read-only" | "selected";
  fork: CapabilitySource;
  steering: CapabilitySource;
  questions: CapabilitySource;
  discovery: "cli" | "selection" | "model";
  emptyModelsHint?: string;
  plugins?: true;
  preset?: {
    defaultId: string;
    resolve(profile: AgentProfile, requested: string, readOnly: boolean): string;
  };
}
