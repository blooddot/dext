import { nativeRuleFile } from "./nativeRuleFile.js";
import { imageInput } from "./imageInput.js";
import { createHash, randomUUID } from "node:crypto";
import { constants, copyFile, open, mkdir, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AgentModelOption, AgentProfile } from "../contracts/agent.js";
import { piObject, piText, type PiBridgeRequest, type PiRecord, type PiState } from "../contracts/pi.js";
import type { AgentWakeReport } from "../../../shared/contracts/types.js";
import { PiEvents } from "../domain/piEvents.js";
import { decodePiSession, encodePiSession, parsePiModelId, piModelId, piModelOptions, piModels, piThinkingLevels } from "../domain/piModels.js";
import { agentTimeout, DEFAULT_AGENT_IDLE_TIMEOUT_MS, DEFAULT_AGENT_TIMEOUT_MS, type AgentTimeout } from "../domain/agentTimeout.js";
import { ExecutionCancelledError } from "../../../shared/protocol/executionErrors.js";
import { formatDiagnostics, stripNullProperties } from "../../../shared/protocol/resultBoundary.js";
import { insideRoot } from "../../../platform/node/localPath.js";
import { resultToolParameters } from "../domain/harnessResultTool.js";
import { agentPayload, bootstrappedConversationInput, type AgentConversationRequest, type AgentExecutionRequest, type AgentRunner } from "./agentRunner.js";
import { prepareNativeSkills, skillInput, type NativeSkills } from "./nativeSkills.js";
import { piAppendArguments, piArguments, piCommand, piPermission, piTools, checkPiVersion, piSupportsAppend } from "./piCommand.js";
import { installedPiPlugins, type PiPlugin } from "./piPlugins.js";
import { piFetch } from "./piFetch.js";
import { interactiveAsk } from "./toolApproval.js";
import { piSandboxCommand, runPiSandbox } from "./piSandbox.js";
import { PiBridge } from "./piBridge.js";
import { piQuestion, piUi } from "./piInteractions.js";
import { PiRpcTransport } from "./piRpcTransport.js";
import { validatePiSessionCwd } from "./piSessionHeader.js";
import { conversationInstructionDelivery } from "../domain/conversationInstructions.js";
import type { NativeConversationBaseline } from "../../../shared/contracts/conversationInstructions.js";
import { structuredApiInput, structuredApiInstructions } from "../domain/structuredInstructions.js";

type TurnRequest = AgentConversationRequest & { contract?: AgentExecutionRequest["contract"]; structuredInstruction?: string };
export interface PiDiscovery { options: AgentModelOption[]; defaults: { model?: string; reasoningEffort?: string } }
export interface PiRunnerOptions {
  extensionPath?: string; sessionDirectory?: string;
  /** Installed Pi packages; absent means the user's real Pi settings. */
  plugins?: () => readonly PiPlugin[];
  transportFactory?: (command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => PiRpcTransport;
  appendProbe?: typeof piSupportsAppend;
  versionProbe?: (command: string, cwd: string, signal?: AbortSignal) => Promise<string | void>;
}
interface Active {
  sandbox?: string;
  request: TurnRequest; controller: AbortController; timeout: AgentTimeout; events: PiEvents;
  submitted?: string; resolve(): void; reject(error: Error): void; done: boolean; retryError?: string;
  uiIds: Set<string>;
}
interface Session { ruleText?: string; language: TurnRequest["conversationInstructions"]; skillKey: string; skills: NativeSkills; binding: string; transport: PiRpcTransport; bridge: PiBridge; state: PiState; fresh: boolean; active?: Active | undefined;
  baseline?: NativeConversationBaseline;
  nativeStructured?: boolean;
  /** Pi keeps running after `agent_settled` when a plugin wakes it; this reports
   * those runs so the host records them instead of dropping their output. */
  wake?: ((report: AgentWakeReport) => void) | undefined; wakeRun?: { events: PiEvents } | undefined }
interface Queued { key: string; controller: AbortController }
interface PiLaunch {
  sandbox?: string;
  resume?: string;
  ephemeral?: boolean;
  extra?: readonly string[];
  baseline?: NativeConversationBaseline;
  nativeStructured?: boolean;
}
/** A finished turn keeps its Pi process warm for the next turn. An idle process
 * only holds memory, and Pi has already written the conversation to its session
 * file, which the next turn resumes from. */
const SESSION_RECYCLE_MS = 10 * 60_000;
const PI_SESSION_KEEP_BYTES = 512 * 1024 * 1024;
/** Pi appends to one session file per conversation and never removes them, so
 * Dext bounds the directory it owns, oldest first. A conversation whose file
 * was pruned says so instead of resuming someone else's session. */
export async function prunePiSessions(directory: string, keepBytes = PI_SESSION_KEEP_BYTES): Promise<void> {
  const files: { path: string; size: number; mtimeMs: number }[] = [];
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(directory, name), info = await stat(path).catch(() => undefined);
    if (info?.isFile()) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
  }
  files.sort((left, right) => right.mtimeMs - left.mtimeMs);
  let total = 0;
  for (const file of files) {
    total += file.size;
    // A running Pi process holds its own file open, so a failed unlink stays put.
    if (total > keepBytes) await rm(file.path, { force: true }).catch(() => {});
  }
}
async function piRevision(path: string): Promise<string> {
  const file = await stat(path);
  return [file.size, file.mtimeMs].join(":");
}

// Pi's append-only session lets us locate the next user entry without
// copying the whole conversation (including images) across RPC.
async function piBoundary(path: string, offset: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const tail = Buffer.alloc(Math.min(offset, 4096));
    const { bytesRead } = await file.read(tail, 0, tail.length, offset - tail.length);
    if (bytesRead !== tail.length) throw new Error("Pi session changed while reading its boundary.");
    return createHash("sha256").update(tail).digest("hex");
  } finally { await file.close(); }
}

/** Pi forks BEFORE a user entry. Never silently include a later assistant
 * response, or a branch whose saved boundary no longer matches. */
async function piForkEntry(path: string, position: string): Promise<string | undefined> {
  const [size, , digest] = position.split(":");
  const offset = Number(size);
  if (!digest || !Number.isSafeInteger(offset) || offset <= 0 || offset >= (await stat(path)).size
    || await piBoundary(path, offset) !== digest) return undefined;
  const file = await open(path, "r");
  try {
    for await (const line of file.readLines({ start: offset, autoClose: false })) {
      if (!line.trim()) continue;
      const entry = piObject(JSON.parse(line));
      if (entry.type === "model_change" || entry.type === "thinking_level_change") continue;
      if (entry.type === "message" && piObject(entry.message).role === "user" && typeof entry.id === "string") return entry.id;
      break;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  } finally { await file.close(); }
  return undefined;
}

const stateFrom = (value: unknown): PiState => {
  const raw = piObject(value);
  return { ...(raw.model ? { model: piModels([raw.model])[0]! } : {}),
    ...(typeof raw.thinkingLevel === "string" ? { thinkingLevel: raw.thinkingLevel } : {}),
    ...(typeof raw.sessionFile === "string" ? { sessionFile: raw.sessionFile } : {}),
    ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}) };
};

export class PiAgentRunner implements AgentRunner {
  private options: PiRunnerOptions;
  private timeoutMs = DEFAULT_AGENT_TIMEOUT_MS;
  private idleTimeoutMs = DEFAULT_AGENT_IDLE_TIMEOUT_MS;
  private recycleMs = SESSION_RECYCLE_MS;
  private disposed = false;
  private readonly sessions = new Map<string, Session>();
  private readonly recycles = new Map<string, NodeJS.Timeout>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly controllers = new Set<Queued>();
  private readonly defaults = new Map<string, PiState>();
  private readonly modelDefaults = new Map<string, string>();
  private readonly discoveries = new Map<string, Promise<PiDiscovery>>();
  private readonly cleanups = new Set<Promise<void>>();
  onModels?: ((profile: AgentProfile, discovery: PiDiscovery, discoveryKey: string) => void) | undefined;
  constructor(options: PiRunnerOptions = {}) { this.options = options; }
  configure(options: PiRunnerOptions): void { this.options = { ...this.options, ...options }; }
  setTimeoutMs(value: number): void { this.timeoutMs = value; }
  setIdleTimeoutMs(value: number): void { this.idleTimeoutMs = value; }
  setSessionRecycleMs(value: number): void { this.recycleMs = value; }
  private resources(): { extensionPath: string; sessionDirectory: string } {
    const { extensionPath, sessionDirectory } = this.options;
    if (!extensionPath || !sessionDirectory) throw new Error("Pi runtime resources are not configured by the Dext host.");
    return { extensionPath, sessionDirectory };
  }
  /** A turn's plugin selection is a list of settings entries; an absent list
   * loads every installed package, which is the default a new tab starts on. */
  private pluginPaths(request: TurnRequest): string[] {
    const catalog = (this.options.plugins ?? installedPiPlugins)();
    const selected = request.metadata.piPlugins;
    return catalog.filter((plugin) => !selected || selected.includes(plugin.id)).map((plugin) => plugin.path);
  }
  private async binding(request: TurnRequest, command: string, sandbox?: string): Promise<string> {
    const root = await realpath(request.cwd), home = resolve(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"));
    const files = [this.resources().extensionPath, ...["settings.json", "models.json", "mcp.json", "AGENTS.md"].map((name) => join(home, name))];
    for (let directory = root; ; directory = dirname(directory)) {
      files.push(...["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"].map((name) => join(directory, name)));
      files.push(...["settings.json", "mcp.json"].map((name) => join(directory, ".pi", name)));
      if (dirname(directory) === directory) break;
    }
    const digest = createHash("sha256");
    if (sandbox) digest.update(JSON.stringify({ sandbox }));
    // History becomes available mid-session. Its rule changes the live process
    // prompt, but the saved Pi conversation must remain eligible for resume.
    const servers = request.mcpServers?.filter(server => server.name !== "dext_history") ?? [];
    digest.update(JSON.stringify([root, request.workspaceTrusted === true, piPermission(request.allowWorkspaceWrite, request.permission, request.workspaceTrusted), command, request.cliArguments ?? [], servers, home, this.pluginPaths(request)]));
    const identity = await stat(command); digest.update(`${identity.size}:${identity.mtimeMs}`);
    for (const file of files) { try { digest.update(file).update(await readFile(file)); } catch { /* Optional Pi configuration or text context. */ } }
    return digest.digest("hex");
  }
  private async validateSession(path: string): Promise<string> {
    const root = await realpath(this.resources().sessionDirectory);
    const canonical = await realpath(path).catch(() => { throw new Error("The stored Pi session is missing. Start a new conversation."); });
    if (!insideRoot(root, canonical, { allowRoot: false })) throw new Error("The stored Pi session is outside Dext's session directory.");
    return canonical;
  }
  /** Pi reports a catalog entry it no longer offers as a bare `set_model`
   * failure, so point at the one place that fixes a stale model ID. */
  private async setModel(session: Session, provider: string, id: string, signal: AbortSignal): Promise<unknown> {
    try { return await session.transport.request("set_model", { provider, modelId: id }, 30000, signal); }
    catch (error) {
      if (signal.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${reason} The model may no longer be offered by Pi; refresh the model catalog in Dext: Configure Agent.`);
    }
  }
  private async open(request: TurnRequest, command: string, binding: string, signal: AbortSignal, launch: PiLaunch = {}): Promise<Session> {
    const resources = this.resources(); await mkdir(resources.sessionDirectory, { recursive: true });
    const permission = piPermission(request.allowWorkspaceWrite, request.permission, request.workspaceTrusted);
    const plugins = this.pluginPaths(request);
    let session: Session | undefined;
    const bridge = new PiBridge({ permission, tools: piTools(permission, Boolean(request.contract), process.platform, request.workspaceTrusted === true, !!launch.sandbox), mcpServers: request.mcpServers ?? [],
      ...(plugins.length ? { plugins: true } : {}),
      ...(request.contract ? { resultSchema: resultToolParameters(request.contract.outputJsonSchema) } : {}) }, (frame) => this.bridgeRequest(session, frame));
    let transport: PiRpcTransport | undefined;
    let skills: NativeSkills | undefined;
    try {
      skills = await prepareNativeSkills("pi", request.skills ?? []);
      const extra = launch.extra ?? request.cliArguments;
      const args = piArguments({ ...resources, skills: skills.files.map((item) => item.path), trusted: request.workspaceTrusted === true, permission, result: Boolean(request.contract), ephemeral: Boolean(launch.ephemeral), plugins,
        mcpServers: request.mcpServers ?? [], sandbox: !!launch.sandbox,
        ...(launch.resume ? { sessionPath: launch.resume } : {}), ...(extra ? { extra } : {}) });
      transport = (this.options.transportFactory ?? ((program, argv, cwd, env) => new PiRpcTransport(program, argv, cwd, env)))(command, args, request.cwd,
        { ...process.env, DEXT_PI_BRIDGE: bridge.endpoint, DEXT_PI_BRIDGE_TOKEN: bridge.token });
      session = { binding, ...(request.ruleText ? { ruleText: request.ruleText } : {}), language: request.conversationInstructions, skills, skillKey: JSON.stringify(request.skills ?? []), transport, bridge, state: {}, fresh: !launch.resume, ...(launch.baseline ? { baseline: launch.baseline } : {}),
        ...(launch.nativeStructured ? { nativeStructured: true } : {}) };
      const current = session;
      transport.onRecord = (frame) => this.record(current, frame);
      transport.onFailure = (error) => current.active?.reject(error);
      const [state] = await Promise.all([transport.request("get_state", {}, 30000, signal), bridge.ready(signal)]);
      session.state = stateFrom(state);
      if (skills.files.length) {
        const { commands } = piObject(await transport.request("get_commands", {}, 30000, signal));
        const names = new Set((Array.isArray(commands) ? commands : []).map((item) => piObject(item).name));
        for (const file of skills.files) {
          if (!names.has(`skill:${file.name}`)) throw new Error(`Pi did not register Skill '${file.id}' from ${file.path}.`);
        }
      }
      return session;
    } catch (error) { bridge.dispose(); await transport?.close(); await skills?.dispose(); throw error; }
  }
  private async bridgeRequest(session: Session | undefined, frame: PiBridgeRequest): Promise<unknown> {
    const active = session?.active;
    if (!active || active.done || active.controller.signal.aborted) return { status: "unavailable" };
    if (frame.kind === "question") return piQuestion(active.request, frame.id, frame.questions, active.controller.signal, active.timeout);
    if (frame.kind === "fetch") return piFetch(frame.url, active.controller.signal);
    if (frame.kind === "shell") {
      if (!active.sandbox || !interactiveAsk(active.request) || active.request.contract) return { status: "unavailable" };
      if (active.done || active.controller.signal.aborted) return { status: "unavailable" };
      return runPiSandbox(active.sandbox, active.request.cwd, frame.command, active.controller.signal);
    }
    if (frame.kind === "plan_todo") {
      if (!active.request.planTodo) return { status: "rejected", diagnostics: "This turn does not execute a Dext plan, so there is no task list to update." };
      active.request.planTodo(frame.report); return { status: "accepted" };
    }
    // A strict tool schema marks an optional field required-but-nullable, exactly as
    // Codex's `--output-schema` does, so an explicit null still means "absent".
    const parsed = active.request.contract?.outputSchema.safeParse(stripNullProperties(frame.args));
    if (!parsed) return { status: "unavailable" };
    if (!parsed.success) return { status: "rejected", diagnostics: formatDiagnostics(parsed.error) };
    active.submitted = JSON.stringify(parsed.data); return { status: "accepted" };
  }
  private emit(active: Active, frame: PiRecord): void {
    for (const event of active.events.consume(frame)) {
      if (event.phase === "tool" && event.id) { if (event.done) active.timeout.toolFinished(event.id); else active.timeout.toolStarted(event.id); }
      active.request.onEvent?.(event);
    }
  }
  private record(session: Session, frame: PiRecord): void {
    const active = session.active;
    if (!active || active.done || active.controller.signal.aborted) return this.recordWake(session, frame);
    active.timeout.activity();
    if (frame.type === "extension_ui_request" && typeof frame.id === "string" && typeof frame.method === "string") {
      if (active.uiIds.has(frame.id)) return; active.uiIds.add(frame.id);
      void piUi(active.request, { ...frame, type: "extension_ui_request", id: frame.id, method: frame.method }, active.controller.signal, active.timeout).then(async (reply) => {
        if (reply && session.active === active && !active.done && !active.controller.signal.aborted) await session.transport.write(reply);
      }).catch((error: unknown) => active.reject(error instanceof Error ? error : new Error(String(error))));
      return;
    }
    if (frame.type === "message_start") delete active.retryError;
    if (frame.type === "auto_retry_start" || frame.type === "auto_retry_end") {
      active.request.metadata.onTurnWait?.("pi:retry", "retry", frame.type === "auto_retry_start");
    }
    if (frame.type === "auto_retry_end" && frame.success === false) active.retryError = piText(frame.finalError, "Pi retries exhausted.");
    this.emit(active, frame);
    if (frame.type === "agent_settled") {
      active.done = true;
      if (frame.aborted === true) active.reject(new ExecutionCancelledError());
      else if (active.events.error || active.retryError) active.reject(new Error(active.events.error ?? active.retryError));
      // An accepted submission already ended this turn on Pi's side, but Pi still
      // reports the batch's last assistant message as a tool-use stop.
      else if (!active.submitted && ["toolUse", "pending"].includes(active.events.stopReason)) active.reject(new Error("Pi stopped before producing a final response."));
      else active.resolve();
    }
  }
  /** Collects a run Pi started on its own after the turn settled. The turn is
   * over, so nothing else will consume these frames. */
  private recordWake(session: Session, frame: PiRecord): void {
    const report = session.wake;
    if (!report) return;
    if (!session.wakeRun) {
      if (frame.type !== "agent_start") return;
      session.wakeRun = { events: new PiEvents(`wake:${randomUUID()}`) };
    }
    const run = session.wakeRun, message = piObject(frame.message);
    if (frame.type === "message_start" && message.role === "custom" && typeof message.content === "string") report({ state: "notice", text: message.content });
    for (const event of run.events.consume(frame)) report({ state: "event", event });
    if (frame.type !== "agent_settled") return;
    session.wakeRun = undefined;
    report({ state: "end", text: run.events.finalText,
      ...(frame.aborted === true ? { error: "Pi stopped the background run." } : run.events.error ? { error: run.events.error } : {}) });
  }
  private async stop(session: Session): Promise<void> {
    for (const command of ["clear_queue", "abort_retry", "abort"]) {
      if (!session.transport.alive) break;
      try { await session.transport.request(command, {}, 250); } catch { /* Force-close below if the CLI does not cooperate. */ }
    }
    await this.close(session);
  }
  private async close(session: Session): Promise<void> {
    session.bridge.dispose();
    try { await session.transport.close(); }
    finally { await session.skills.dispose(); }
  }
  private release(key: string, session: Session): void {
    this.forgetRecycle(key); this.sessions.delete(key);
    const cleanup = this.stop(session); this.cleanups.add(cleanup);
    void cleanup.finally(() => this.cleanups.delete(cleanup)).catch(() => {});
  }
  private forgetRecycle(key: string): void {
    const timer = this.recycles.get(key);
    if (timer) { clearTimeout(timer); this.recycles.delete(key); }
  }
  private recycle(key: string, session: Session): void {
    this.forgetRecycle(key);
    // Without a session file the next turn could not resume this conversation.
    if (!session.state.sessionFile) return;
    const timer = setTimeout(() => {
      this.recycles.delete(key);
      if (this.sessions.get(key) !== session) return;
      // A settled turn can still leave Pi running for a plugin's own work.
      if (session.active || session.wakeRun) { this.recycle(key, session); return; }
      this.release(key, session);
    }, this.recycleMs);
    timer.unref(); this.recycles.set(key, timer);
  }
  private async select(session: Session, request: TurnRequest, defaults: PiState, signal: AbortSignal): Promise<void> {
    const model = request.model ? parsePiModelId(request.model) : defaults.model;
    if (!model) throw new Error("No Pi model is configured. Configure a model and authentication in Pi, then refresh Dext.");
    const selected = stateFrom({ model: await this.setModel(session, model.provider, model.id, signal) }).model;
    if (!selected || piModelId(selected) !== piModelId(model)) throw new Error("Pi did not select the requested model.");
    const levels = piThinkingLevels(piObject(await session.transport.request("get_available_thinking_levels", {}, 30000, signal)).levels);
    const modelKey = `${session.binding}:${piModelId(model)}`;
    const before = stateFrom(await session.transport.request("get_state", {}, 30000, signal));
    if (!this.modelDefaults.has(modelKey) && before.thinkingLevel) this.modelDefaults.set(modelKey, before.thinkingLevel);
    const effort = request.reasoningEffort || (defaults.model && piModelId(defaults.model) === piModelId(model) ? defaults.thinkingLevel : this.modelDefaults.get(modelKey));
    if (effort && !levels.includes(effort)) throw new Error("The selected Pi model does not support the requested reasoning effort.");
    if (effort) await session.transport.request("set_thinking_level", { level: effort }, 30000, signal);
    session.state = stateFrom(await session.transport.request("get_state", {}, 30000, signal));
    if (effort && session.state.thinkingLevel !== effort) throw new Error("Pi silently changed the requested reasoning effort.");
    const models = piModels(piObject(await session.transport.request("get_available_models", {}, 30000, signal)).models);
    this.onModels?.(request.profile, { options: piModelOptions(models, defaults, new Map([[piModelId(model), levels]])), defaults: this.presentDefaults(defaults) }, piDiscoveryIdentity(request.cwd, request.workspaceTrusted === true, request.profile.command, request.cliArguments ?? []));
  }
  private presentDefaults(state: PiState): PiDiscovery["defaults"] {
    return { ...(state.model ? { model: piModelId(state.model) } : {}), ...(state.thinkingLevel ? { reasoningEffort: state.thinkingLevel } : {}) };
  }
  discoverModels(profile: AgentProfile, cwd: string, args: readonly string[] = [], model?: string, trusted = false): Promise<PiDiscovery> {
    const key = JSON.stringify([profile.command, cwd, args, model, trusted]);
    const prior = this.discoveries.get(key); if (prior) return prior;
    const operation = this.discover(profile, cwd, args, model, trusted);
    this.discoveries.set(key, operation);
    void operation.finally(() => { if (this.discoveries.get(key) === operation) this.discoveries.delete(key); }).catch(() => {});
    return operation;
  }
  private async discover(profile: AgentProfile, cwd: string, args: readonly string[], model: string | undefined, trusted: boolean): Promise<PiDiscovery> {
    if (this.disposed) throw new ExecutionCancelledError();
    const controller = new AbortController(), queued = { key: randomUUID(), controller }; this.controllers.add(queued);
    let session: Session | undefined;
    try {
      // Model discovery loads no packages: it only asks Pi which models exist.
      const request: TurnRequest = { profile, cwd, mode: "ask", input: "", metadata: { piPlugins: [] }, allowWorkspaceWrite: false, workspaceTrusted: trusted, cliArguments: args };
      const command = piCommand(profile); await (this.options.versionProbe ?? checkPiVersion)(command, cwd, controller.signal);
      const binding = await this.binding(request, command);
      session = await this.open(request, command, binding, controller.signal, { ephemeral: true });
      const defaults = session.state; this.defaults.set(binding, defaults);
      const models = piModels(piObject(await session.transport.request("get_available_models", {}, 30000, controller.signal)).models);
      const levels = new Map<string, string[]>();
      if (model) { const selected = parsePiModelId(model); await this.setModel(session, selected.provider, selected.id, controller.signal); }
      const current = model || (defaults.model ? piModelId(defaults.model) : undefined);
      if (current) levels.set(current, piThinkingLevels(piObject(await session.transport.request("get_available_thinking_levels", {}, 30000, controller.signal)).levels));
      const result = { options: piModelOptions(models, defaults, levels), defaults: this.presentDefaults(defaults) };
      return result;
    } finally { this.controllers.delete(queued); if (session) await this.close(session); }
  }
  run(request: AgentExecutionRequest): Promise<unknown> {
    const metadata = { ...request.metadata };
    delete metadata.agentSessionId; delete metadata.conversationProviderSessionId; delete metadata.conversationForkFrom; delete metadata.onAgentSessionId;
    delete metadata.conversationInstructionBaseline;
    const write = request.allowWorkspaceWrite === true;
    const patch = request.includePatch === false ? "Do not include a patch; report conclusions in text only." : write ? "Include an auditable patch when possible." : "Return a complete applicable patch for requested edits without editing files.";
    const label = request.structuredApi ? "Dext JSON payload" : "Dext payload";
    const data = `${write ? "Execute the requested task with the granted write scope." : "This is a read-only API call."} ${patch}\n${label}:\n${agentPayload(request)}`;
    return this.runConversation({ ...request, input: data, metadata, mode: "ask", allowWorkspaceWrite: write,
      ...(request.structuredApi ? { structuredInstruction: structuredApiInstructions("result-tool") } : {}) });
  }
  runConversation(request: TurnRequest): Promise<string> {
    if (this.disposed) return Promise.reject(new ExecutionCancelledError());
    const key = request.metadata.agentSessionId ?? randomUUID(), controller = new AbortController(), queued = { key, controller };
    const cancel = (): void => controller.abort(new ExecutionCancelledError());
    request.signal?.addEventListener("abort", cancel, { once: true }); if (request.signal?.aborted) cancel();
    this.controllers.add(queued);
    const prior = this.queues.get(key) ?? Promise.resolve();
    const operation = prior.catch(() => {}).then(() => this.execute(key, request, controller));
    this.queues.set(key, operation);
    void operation.finally(() => { request.signal?.removeEventListener("abort", cancel); this.controllers.delete(queued); if (this.queues.get(key) === operation) this.queues.delete(key); }).catch(() => {});
    return operation;
  }
  private async execute(key: string, request: TurnRequest, controller: AbortController): Promise<string> {
    if (this.disposed || controller.signal.aborted) throw new ExecutionCancelledError();
    piPermission(request.allowWorkspaceWrite, request.permission, request.workspaceTrusted);
    if (request.speed || request.serviceTier) throw new Error("Pi does not support Dext speed or service-tier overrides.");
    const timeout = agentTimeout(controller, this.timeoutMs, this.idleTimeoutMs); timeout.toolStarted("startup");
    let session: Session | undefined;
    let active: Active | undefined;
    let forkCopy: string | undefined;
    let file: Awaited<ReturnType<typeof nativeRuleFile>> | undefined;
    const onAbort = (): void => active?.reject(controller.signal.reason instanceof Error ? controller.signal.reason : new ExecutionCancelledError());
    controller.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const command = piCommand(request.profile);
      const sandbox = interactiveAsk(request) && !request.contract ? piSandboxCommand() : undefined;
      const binding = await this.binding(request, command, sandbox);
      session = this.sessions.get(key);
      if (session) this.forgetRecycle(key);
      // Pi reads the appended prompt at startup. A language change can reuse
      // the persisted session without keeping the old process prompt.
      const languageChanged = session?.state.sessionFile && session.language?.outputLanguage !== request.conversationInstructions?.outputLanguage;
      let resume: string | undefined;
      if (session && session.binding === binding && (languageChanged || session.ruleText !== request.ruleText || session.skillKey !== JSON.stringify(request.skills ?? []))) {
        if (session.state.sessionFile && !request.metadata.conversationForkFrom) {
          resume = await this.validateSession(session.state.sessionFile);
          await validatePiSessionCwd(resume);
        }
        await this.close(session); this.sessions.delete(key); session = undefined;
      }
      if (session && (session.binding !== binding || !session.transport.alive)) { await this.close(session); this.sessions.delete(key); session = undefined; }
      const revision = request.metadata.conversationForkAt;
      const fork = revision && request.metadata.conversationForkFrom;
      let forkEntry: string | undefined;
      let sourceRevision: string | undefined;
      const source = fork || (!request.metadata.conversationForkFrom && request.metadata.conversationProviderSessionId);
      if (!session && !resume && source) {
        const stored = decodePiSession(source);
        if (stored.binding === binding) {
          const path = await this.validateSession(stored.path);
          await validatePiSessionCwd(path);
          sourceRevision = await piRevision(path);
          if (!fork || revision?.split(":").slice(0, 2).join(":") === sourceRevision) resume = path;
          else if (revision) {
            forkEntry = await piForkEntry(path, revision);
            if (forkEntry) resume = path;
          }
        }
      }
      if (!session) {
        await (this.options.versionProbe ?? checkPiVersion)(command, request.cwd, controller.signal);
        if (resume && !this.defaults.has(binding)) {
          const clean = await this.open(request, command, binding, controller.signal, { ephemeral: true });
          try { this.defaults.set(binding, clean.state); await this.select(clean, request, clean.state, controller.signal); }
          finally { await this.close(clean); }
        }
        const launch: PiLaunch = resume ? { resume } : {};
        if (sandbox) launch.sandbox = sandbox;
        // Installed Pi packages are passed as extra `--extension` arguments, so
        // they do not replace `--append-system-prompt` and the fixed rules can
        // still be installed once instead of travelling with every message.
        const canAppend = (request.ruleText || request.structuredInstruction || request.conversationInstructions?.outputLanguage)
          && await (this.options.appendProbe ?? piSupportsAppend)(command, request.cwd, controller.signal);
        if (request.ruleText) {
          if (!canAppend) throw new Error("Conversation rules require Pi --append-system-prompt support.");
          const delivery = conversationInstructionDelivery(request.input, request.conversationInstructions, "install");
          file = await nativeRuleFile([request.ruleText, delivery.nativeInstructions].filter(Boolean).join("\n\n"));
          const extra = await piAppendArguments(request.cliArguments ?? [], file.path);
          if (!extra) throw new Error("Pi cannot preserve the configured system prompt while adding conversation rules.");
          launch.extra = extra;
          if (delivery.baseline) launch.baseline = delivery.baseline;
        } else if (canAppend && request.structuredInstruction) {
          const extra = await piAppendArguments(request.cliArguments ?? [], request.structuredInstruction);
          if (extra) { launch.extra = extra; launch.nativeStructured = true; }
        } else if (canAppend && request.conversationInstructions) {
          const delivery = conversationInstructionDelivery(request.input, request.conversationInstructions, "install");
          if (delivery.nativeInstructions && delivery.baseline) {
            const extra = await piAppendArguments(request.cliArguments ?? [], delivery.nativeInstructions);
            if (extra) { launch.extra = extra; launch.baseline = delivery.baseline; }
          }
        }
        if (fork && resume) {
          // Pi can append model or thinking-level changes just by opening a
          // session. Never let the fork process write to the original file.
          const copy = join(dirname(resume), randomUUID() + ".jsonl");
          await copyFile(resume, copy, constants.COPYFILE_EXCL);
          forkCopy = copy;
          launch.resume = copy;
        }
        session = await this.open(request, command, binding, controller.signal, launch);
        if (fork && resume && forkCopy) {
          const result = piObject(await session.transport.request(forkEntry ? "fork" : "clone", forkEntry ? { entryId: forkEntry } : {}, 30000, controller.signal).catch((error: unknown) => {
            if (error instanceof Error && /unknown command|unsupported command|not supported/i.test(error.message)) return { cancelled: true };
            throw error;
          }));
          const state = stateFrom(await session.transport.request("get_state", {}, 30000, controller.signal));
          const branch = state.sessionFile && await this.validateSession(state.sessionFile);
          if (result.cancelled !== false || !branch || branch === resume || branch === await realpath(forkCopy)
            || await piRevision(resume) !== sourceRevision) {
            await this.close(session);
            delete launch.resume;
            session = await this.open(request, command, binding, controller.signal, launch);
          } else session.state = state;
        }
      }
      this.sessions.set(key, session);
      const defaults = this.defaults.get(binding) ?? session.state; this.defaults.set(binding, defaults);
      await this.select(session, request, defaults, controller.signal);
      let resolveTurn!: () => void, rejectTurn!: (error: Error) => void;
      const completed = new Promise<void>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; }); void completed.catch(() => {});
      active = { request, controller, timeout, events: new PiEvents(`${key}:${randomUUID()}`), resolve: resolveTurn, reject: rejectTurn, done: false, uiIds: new Set() };
      session.active = active; session.transport.onActivity = timeout.activity; session.bridge.beginTurn();
      session.wake = request.metadata.onAgentWake; session.wakeRun = undefined;
      if (!request.allowWorkspaceWrite && request.mcpServers?.length) request.onEvent?.({ phase: "status", text: "The configured MCP servers stay off for this read-only turn; Dext's own MCP tools remain available. Code MCP calls remain available through Dext." });
      try { active.events.setBaseline(await session.transport.request("get_session_stats", {}, 1000, controller.signal)); } catch { /* Message-level usage remains available. */ }
      if (controller.signal.aborted) throw controller.signal.reason;
      const media = await imageInput(request, session.state.model?.supportsImages === true);
      const message = request.structuredInstruction
        ? structuredApiInput(request.input, session.nativeStructured ? undefined : request.structuredInstruction)
        : conversationInstructionDelivery(media.text, request.conversationInstructions, session.baseline).input;
      const input = session.fresh ? bootstrappedConversationInput(request.metadata.conversationContext, message) : message;
      if (sandbox) active.sandbox = sandbox;
      session.fresh = false; timeout.toolFinished("startup");
      request.metadata.onTurnPhase?.("agent");
      const accepted = piObject(await session.transport.request("prompt", { message: skillInput(session.skills, input), ...(media.images.length ? { images: media.images } : {}) }, 30000, controller.signal));
      if (accepted.disposition === "handled") { active.done = true; throw new Error("Pi handled this input without starting a Dext conversation turn."); }
      if (accepted.disposition !== "started") throw new Error("Pi unexpectedly queued this Dext turn.");
      const running = session;
      request.metadata.registerSteer?.(async (message, imagePaths = []) => {
        const extra = await imageInput(request, running.state.model?.supportsImages === true, false, message, imagePaths);
        if (running.active !== active || active?.done || controller.signal.aborted) throw new Error("This Pi turn has ended.");
        await running.transport.request("steer", { message: extra.text, ...(extra.images.length ? { images: extra.images } : {}) }, 30000, controller.signal);
      });
      await completed;
      try { active.events.setStats(await session.transport.request("get_session_stats", {}, 1000, controller.signal)); } catch { /* Do not lose a completed answer because optional statistics failed. */ }
      session.state = stateFrom(await session.transport.request("get_state", {}, 1000, controller.signal));
      const usage = active.events.usage(); if (usage) request.onEvent?.({ phase: "status", text: "", usage });
      const text = active.submitted ?? active.events.finalText;
      if (!text.trim()) throw new Error("Pi returned no final response.");
      if (session.state.sessionFile && request.metadata.agentSessionId) {
        const path = await this.validateSession(session.state.sessionFile);
        const id = encodePiSession({ path, binding });
        if (request.metadata.onAgentTurnId) {
          const position = await piRevision(path);
          const digest = await piBoundary(path, Number(position.split(":")[0]));
          request.metadata.onAgentTurnId("pi", id, position + ":" + digest);
        }
        if (session.baseline) request.metadata.onAgentSessionId?.("pi", id, session.baseline);
        else request.metadata.onAgentSessionId?.("pi", id);
      }
      return text;
    } catch (error) {
      // Frames still in flight during shutdown are not a new run to record.
      if (session) { session.wake = undefined; this.sessions.delete(key); await this.stop(session); }
      throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
      if (forkCopy) await rm(forkCopy, { force: true }).catch(() => {});
      if (active) active.done = true;
      timeout.dispose(); controller.signal.removeEventListener("abort", onAbort); controller.abort(new ExecutionCancelledError());
      if (session) { session.active = undefined; session.transport.onActivity = undefined; session.bridge.clearTurn(); }
      if (session && !request.metadata.agentSessionId) { this.sessions.delete(key); await this.close(session); }
      else if (session && this.sessions.get(key) === session) this.recycle(key, session);
      await file?.dispose();
    }
  }
  endSession(key: string): void {
    for (const queued of this.controllers) if (queued.key === key) queued.controller.abort(new ExecutionCancelledError());
    this.forgetRecycle(key);
    const session = this.sessions.get(key);
    if (session) this.release(key, session);
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const key of [...this.recycles.keys()]) this.forgetRecycle(key);
    for (const queued of this.controllers) queued.controller.abort(new ExecutionCancelledError());
    await Promise.allSettled([...this.queues.values(), ...this.discoveries.values()]);
    await Promise.allSettled([...this.sessions.values()].map((session) => this.close(session))); this.sessions.clear();
    await Promise.allSettled(this.cleanups);
  }
}

export function piDiscoveryIdentity(cwd: string, trusted: boolean, command: string | undefined, args: readonly string[]): string {
  return JSON.stringify([cwd, trusted, command, args, process.env.PI_CODING_AGENT_DIR ?? ""]);
}
