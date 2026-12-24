import { stat } from "node:fs/promises";
import { ExecutionCancelledError } from "../../../../../shared/protocol/executionErrors.js";
import type { AgentPermission, AgentProfile } from "../../../contracts/agent.js";
import { nativeRuleFile } from "../../components/nativeRuleFile.js";
import { prepareNativeSkills, skillInput, type NativeSkills } from "../../components/nativeSkills.js";
import { claudeDiscovery } from "../cli/cliDiscovery.js";
import { conversationInstructionDelivery } from "../../../domain/conversationInstructions.js";
import { structuredApiInstructions } from "../../../domain/structuredInstructions.js";
import type { AgentDiscovery, AgentConversationRequest } from "../../../contracts/agentRunner.js";
import { bootstrappedConversationInput } from "../../components/agentInput.js";
import { resolveCliCommand } from "../../components/cliCommand.js";
import { extractClaudeResult, extractClaudeSessionId, ClaudeStreamState, parseClaudeStreamEvents, claudeFailure, claudeCliArguments, claudeConversationArguments, claudeControlArguments, claudeAppendArguments, runClaudeConversation, claudeConversationText } from "./claudeConversationRunner.js";
import { CliAgentRunner, cliCommand, schemaInput, type SchemaCall } from "../cli/cliAgentRunner.js";

export class ClaudeAgentRunner extends CliAgentRunner {
  protected readonly provider = "claude";
  protected readonly conversationText = claudeConversationText;

  protected repairArguments(args: readonly string[]) {
    return claudeConversationArguments({ permission: "read-only" }, args);
  }

  protected readonly sessionId = extractClaudeSessionId;
  protected readonly failure = claudeFailure;
  private readonly claudeCapabilities = new Map<string, { identity: string; supportsAppend: boolean }>();

  protected streamParser() {
    const state = new ClaudeStreamState();
    return (line: string) => parseClaudeStreamEvents(line, state);
  }

  private environment(): NodeJS.ProcessEnv {
    return { ...process.env, CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" };
  }

  async discoverModels(profile: AgentProfile, cwd: string, args: readonly string[]): Promise<AgentDiscovery> {
    const command = resolveCliCommand(profile.command ?? "", profile.provider);
    if (!command) throw new Error("Agent CLI is unavailable.");
    const signal = AbortSignal.timeout(15_000);
    const env = this.environment();
    const input = ["initialize", "get_settings"].map((subtype) =>
      JSON.stringify({ type: "control_request", request_id: subtype, request: { subtype } })).join("\n") + "\n";
    // Carry only settings flags into a metadata-only handshake. Positional
    // arguments would make discovery submit an unsolicited prompt.
    const settings: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      if (/^--(?:settings|setting-sources)=/.test(arg)) settings.push(arg);
      else if ((arg === "--settings" || arg === "--setting-sources") && args[index + 1]) settings.push(arg, args[++index]!);
    }
    const result = await this.processRunner(command, ["-p", "--input-format", "stream-json", "--output-format",
      "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", ...settings], input, cwd, signal, undefined, env);
    if (result.code !== 0) throw new Error("Claude model discovery failed.");
    return claudeDiscovery(result.stdout);
  }

  private async claudeSupportsNativeInstructions(command: string, cwd: string, signal?: AbortSignal): Promise<boolean> {
    if (/\.(cmd|bat)$/i.test(command)) return false;
    try {
      const info = await stat(command);
      const identity = `${info.size}:${info.mtimeMs}`;
      const cached = this.claudeCapabilities.get(command);
      if (cached?.identity === identity) return cached.supportsAppend;
      const timeout = AbortSignal.timeout(10_000);
      const result = await this.processRunner(command, ["--help"], "", cwd, signal ? AbortSignal.any([signal, timeout]) : timeout);
      const supportsAppend = result.code === 0 && /^\s*--append-system-prompt\s/m.test(result.stdout);
      this.claudeCapabilities.set(command, { identity, supportsAppend });
      return supportsAppend;
    } catch {
      if (signal?.aborted) throw new ExecutionCancelledError();
      return false;
    }
  }

  protected async schemaTurn(request: SchemaCall, outputSchema: object, permission: AgentPermission): Promise<unknown> {
    const command = cliCommand(request);
    const extraArguments = request.cliArguments ?? [];
    const api = "method" in request;
    let skills: NativeSkills | undefined;
    try {
      if (api && request.skills?.length) {
        request.metadata.onTurnPhase?.("skills");
        skills = await prepareNativeSkills("claude", request.skills);
        request.metadata.onTurnPhase?.("startup");
      }
      const fixed = api && request.structuredApi ? structuredApiInstructions("provider-schema") : undefined;
      const appended = fixed &&
        !extraArguments.some((arg) => /^--(?:json-schema|output-format|input-format|session-id)(?:=|$)/.test(arg))
        ? claudeAppendArguments(extraArguments, fixed) : undefined;
      const native = appended && await this.claudeSupportsNativeInstructions(command, request.cwd, request.signal);
      const input = skillInput(skills, schemaInput(request, permission, native, "Dext JSON payload:\n"));
      const args = claudeCliArguments({ ...request, permission }, outputSchema, native ? appended : extraArguments);
      if (skills?.plugin) args.push("--plugin-dir", skills.plugin);
      const output = await this.print(request, command, args, input, this.environment());
      return api ? extractClaudeResult(output) : claudeConversationText(output);
    } finally {
      await skills?.dispose();
    }
  }

  async runConversation(request: AgentConversationRequest): Promise<string> {
    if (request.skills?.length || request.ruleText) {
      let skills: NativeSkills | undefined;
      let file: Awaited<ReturnType<typeof nativeRuleFile>> | undefined;
      try {
        if (request.skills?.length) {
          request.metadata.onTurnPhase?.("skills");
          skills = await prepareNativeSkills("claude", request.skills);
          request.metadata.onTurnPhase?.("startup");
        }
        if (!request.ruleText) return await this.runConversationNow(request, skills);
        // Some Claude versions reject using both append flags. Preserve any
        // configured appendix and the language in the same native prompt file.
        const delivery = conversationInstructionDelivery(request.input, request.conversationInstructions, "install");
        const text = [request.ruleText, delivery.nativeInstructions].filter(Boolean).join("\n\n");
        const args = claudeAppendArguments(request.cliArguments ?? [], text);
        if (!args) throw new Error("Claude cannot combine conversation rules with the configured system prompt arguments.");
        const index = args.indexOf("--append-system-prompt");
        file = await nativeRuleFile(args[index + 1]!);
        args.splice(index, 2, "--append-system-prompt-file", file.path);
        return await this.runConversationNow({ ...request, cliArguments: args }, skills);
      } finally {
        await Promise.all([file?.dispose(), skills?.dispose()]);
      }
    }
    return this.runConversationNow(request);
  }

  private async runConversationNow(request: AgentConversationRequest, skills?: NativeSkills): Promise<string> {
    const command = cliCommand(request);
    const permission = request.allowWorkspaceWrite ? request.permission ?? "workspace-write" : "read-only";
    const { conversationKey, providerSessions, resumeId, forkFromId } = this.session(request);
    const extraArguments = request.cliArguments ?? [];
    const sourceId = resumeId ?? forkFromId;
    // Claude rebuilds the print-mode system prompt on every launch, including resume and fork.
    const proposed = conversationInstructionDelivery(request.input, request.conversationInstructions, "install");
    const appended = !request.ruleText && proposed.nativeInstructions
      ? claudeAppendArguments(extraArguments, proposed.nativeInstructions)
      : undefined;
    const native = appended && await this.claudeSupportsNativeInstructions(command, request.cwd, request.signal);
    const delivery = request.ruleText || native ? proposed : conversationInstructionDelivery(request.input, request.conversationInstructions);
    const cliArguments = skills?.plugin ? [...(native ? appended : extraArguments), "--plugin-dir", skills.plugin]
      : native ? appended : extraArguments;
    const reportSession = (id: string): void => {
      if (conversationKey) providerSessions.set(conversationKey, id);
      if (delivery.baseline) request.metadata.onAgentSessionId?.(request.profile.provider, id, delivery.baseline);
      else request.metadata.onAgentSessionId?.(request.profile.provider, id);
    };
    const input = skillInput(skills, sourceId ? delivery.input : bootstrappedConversationInput(request.metadata.conversationContext, delivery.input));
    const claudeOptions = {
      ...request, permission, ...(sourceId ? { resumeId: sourceId } : {}),
      forkSession: Boolean(forkFromId), ...(forkFromId && request.metadata.conversationForkAt ? { forkAt: request.metadata.conversationForkAt } : {})
    };
    // The control protocol needs a Dext surface to answer with; without one the
    // CLI keeps its own print-mode behaviour rather than being denied everything.
    if ((request.metadata.requestAgentInput && request.metadata.ui) || request.metadata.imagePaths?.length || request.outputSchema) {
      return runClaudeConversation({ ...request, input }, {
        command,
        args: claudeControlArguments(claudeOptions, !request.outputSchema && request.metadata.registerSteer
          ? [...cliArguments, "--replay-user-messages"] : cliArguments),
        env: this.environment(),
        timeoutMs: this.timeoutMs, idleTimeoutMs: this.idleTimeoutMs,
        onSession: reportSession
      });
    }
    return this.printConversation(request, command, claudeConversationArguments(claudeOptions, cliArguments),
      input, this.environment(), id => { if (conversationKey) reportSession(id); });
  }
}
