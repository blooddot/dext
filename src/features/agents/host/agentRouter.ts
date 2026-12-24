import type { AgentTokenUsage } from "../../../shared/contracts/types.js";
import { CodexAgentRunner } from "./adapters/codex/codexAgentRunner.js";
import { ClaudeAgentRunner } from "./adapters/claude/claudeAgentRunner.js";
import type { AgentAdapter, AgentRepairRequest, AgentConversationRequest, AgentExecutionRequest, AgentRunner, AgentStructuredRequest } from "../contracts/agentRunner.js";
import { DeepSeekHarnessRunner } from "./adapters/deepseek/deepseekHarnessRunner.js";
import { PiAgentRunner } from "./adapters/pi/piAgentRunner.js";
import type { AgentProvider } from "../contracts/agent.js";
import { agentCapabilities } from "../domain/agentCapabilities.js";

export class DefaultAgentRunner implements AgentRunner {
  private readonly adapters: Readonly<Record<AgentProvider, AgentAdapter>>;
  private readonly transports: ReadonlySet<AgentAdapter>;

  constructor(readonly harness = new DeepSeekHarnessRunner(), readonly pi = new PiAgentRunner()) {
    this.adapters = { codex: new CodexAgentRunner(), claude: new ClaudeAgentRunner(), "deepseek-harness": harness, pi };
    this.transports = new Set(Object.values(this.adapters));
  }

  supportsConversationSchema(provider: AgentProvider): boolean {
    return agentCapabilities(provider).structuredOutput === "native" && !!this.adapter(provider).runStructured;
  }

  setTimeouts(timeouts: { agentTimeoutMs?: number; agentIdleTimeoutMs?: number }): void {
    for (const adapter of this.transports) {
      if (timeouts.agentTimeoutMs !== undefined) adapter.setTimeoutMs(timeouts.agentTimeoutMs);
      if (timeouts.agentIdleTimeoutMs !== undefined) adapter.setIdleTimeoutMs(timeouts.agentIdleTimeoutMs);
    }
  }

  adapter(provider: AgentProvider): AgentAdapter {
    if (!Object.hasOwn(this.adapters, provider)) throw new Error("Unsupported Agent backend: " + provider);
    return this.adapters[provider];
  }

  run(request: AgentExecutionRequest): Promise<unknown> { return this.adapter(request.profile.provider).run(request); }
  runConversation(request: AgentConversationRequest): Promise<string> {
    return this.adapter(request.profile.provider).runConversation(request);
  }

  /** Strict requests cannot silently switch to a tool or plain text. */
  runStructured(request: AgentStructuredRequest): Promise<string> {
    const runner = this.adapter(request.profile.provider);
    if (!runner.runStructured || agentCapabilities(request.profile.provider).structuredOutput !== "native") {
      throw new Error(`Agent '${request.profile.label}' does not support the provider's native structured output.`);
    }
    return runner.runStructured(request);
  }

  /** Result repair always runs in a fresh read-only turn with no chat history. */
  async repair(request: AgentRepairRequest): Promise<{ text: string; usage?: AgentTokenUsage }> {
    const adapter = this.adapter(request.profile.provider);
    if (adapter.repair) return adapter.repair(request);
    const preset = agentCapabilities(request.profile.provider).preset;
    let usage: AgentTokenUsage | undefined;
    const text = await adapter.runConversation({
      profile: request.profile, cwd: request.cwd, input: request.prompt,
      mode: "ask", allowWorkspaceWrite: false, permission: "read-only",
      metadata: { piPlugins: [] },
      ...(preset ? { agentPreset: preset.resolve(request.profile, "", true) } : {}),
      ...(request.cliArguments ? { cliArguments: request.cliArguments } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
      onEvent: event => { if (event.usage) usage = event.usage; }
    });
    return { text, ...(usage ? { usage } : {}) };
  }

  endSession(sessionId: string): void {
    for (const adapter of this.transports) adapter.endSession?.(sessionId);
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.transports].map(async adapter => adapter.dispose?.()));
  }
}
