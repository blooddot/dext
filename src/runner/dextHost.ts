/**
 * The extension-host side of the kernel conversation.
 *
 * `DextKernelHost` owns the child process, the handshake, the dispatch queue and
 * crash recovery. It never runs user code itself: it turns every kernel
 * `request` into an ordinary `InvocationAst`, executes it through the injected
 * runtime (so contract validation, MCP, `ui.*` and the Agent CLIs are reused
 * unchanged) and answers with the resulting `RuntimeResponse`.
 *
 * The kernel is started with the Electron binary in VS Code's extension host, so
 * `ELECTRON_RUN_AS_NODE=1` is what makes `process.execPath` behave as Node.
 * `docs/development.md` records the measured runtime facts.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DextRunError, ExecutionCancelledError } from "../shared/protocol/executionErrors.js";
import { dextWireStepSchema } from "../shared/contracts/schemas.js";
import { toBoundaryJson } from "../shared/protocol/resultSerialization.js";
import type {
  CodeCallTiming,
  CodeRef,
  ExecutionMetadata,
  InputExecutionResponse,
  InvocationAst,
  InvocationValue,
  RuntimeResponse,
  WorkflowStepResponse
} from "../shared/contracts/types.js";
import type { ResolvedRef } from "../shared/contracts/fileReference.js";
import type { DextHostMessage, DextKernelMessage, DextWireStep } from "./dextProtocol.js";
import { DextLiveViews } from "./dextLiveViews.js";
import type { UiNode, UiViewResult } from "../shared/ui/contracts/uiView.js";
import { DEXT_KERNEL_PROTOCOL } from "./dextProtocol.js";
import serializationLimits from "../shared/contracts/dextSerializationLimits.json";

/** How many kernel requests may be in flight at once. User code can call
 * `Promise.all`, so the limit belongs here rather than in the language. */
export const DEFAULT_DISPATCH_CONCURRENCY = 4;

/** How long the kernel may take to answer the handshake. */
const READY_TIMEOUT_MS = 20_000;

/** Run buffers kept in the runs directory. The kernel needs the file it is running
 * and nothing else: a rerun writes a new buffer, so an old one is only ever a
 * curiosity. */
const RETAINED_RUN_BUFFERS = 20;

/** A run buffer's name as `[timestamp, sequence]`, for ordering by age. */
function runBufferAge(name: string): [number, number] {
  const match = /^run-(\d+)-(\d+)\.ts$/.exec(name);
  return match ? [Number(match[1]), Number(match[2])] : [0, 0];
}

/** Drop the oldest run buffers so the directory cannot grow without bound.
 * `current` is the file this run is about to import and is never deleted. */
async function pruneRunBuffers(directory: string, current: string): Promise<void> {
  try {
    const names = (await readdir(directory)).filter((name) => /^run-\d+-\d+\.ts$/.test(name) && name !== current);
    names.sort((left, right) => {
      const [leftTime, leftId] = runBufferAge(left);
      const [rightTime, rightId] = runBufferAge(right);
      return leftTime - rightTime || leftId - rightId;
    });
    // The current buffer is not in the list, so keeping `N` files means keeping
    // `N - 1` of these.
    for (const name of names.slice(0, Math.max(0, names.length - (RETAINED_RUN_BUFFERS - 1)))) {
      await rm(path.join(directory, name), { force: true });
    }
  } catch {
    // Housekeeping must never fail a run: a missing or unreadable directory is the
    // kernel's problem to report, not this helper's.
  }
}

export interface DextKernelReady {
  node: string;
  execPath: string;
  nativeTypescript: boolean;
  protocol: number;
}

export interface DextKernelRunMetadata {
  /** Carried into every API invocation the run makes. */
  execution?: Readonly<ExecutionMetadata>;
  signal?: AbortSignal;
  /** Directories `dext/api/<id>` resolves against, most specific first. */
  apiRoots?: readonly string[];
  /** Optional supplemental context supplied by an embedding caller. */
  context?: readonly CodeRef[];
}

export interface DextKernelHostOptions {
  /** Workspace root: `dext/api/*` and `.dext/api/*` resolve below it. */
  workspaceRoot: string;
  /** Executes one API call with any explicitly supplied context. */
  execute: (
    invocation: InvocationAst,
    metadata: Readonly<ExecutionMetadata>,
    context: readonly CodeRef[]
  ) => Promise<RuntimeResponse>;
  resolveRefs?: (refs: unknown) => Promise<ResolvedRef[]>;
  /** Directory holding `dextKernel.mjs` and `dextLoader.mjs`. */
  runnerDirectory?: string;
  /** Node (or Electron-as-Node) executable. Defaults to the current process. */
  nodeExecPath?: string;
  /** In-flight limit for kernel requests. */
  maxConcurrency?: number;
  /** Where `runSource` writes the buffer it executes. The extension points this at
   * its own storage, so running Code leaves nothing in the repository; it defaults
   * to the workspace's `.dext/runs`. */
  runsDirectory?: string;
}

interface PendingRun {
  controller: AbortController;
  displayCount: number;
  views: DextLiveViews;
  id: number;
  steps: WorkflowStepResponse[];
  resolve: (value: InputExecutionResponse) => void;
  reject: (error: Error) => void;
}

interface DispatchState {
  active: number;
  waiting: (() => void)[];
}

function defaultRunnerDirectory(): string {
  if (typeof __dirname === "string") return __dirname;
  throw new Error("DextKernelHost needs runnerDirectory when it is not loaded as a CommonJS bundle.");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toStep(wire: DextWireStep): WorkflowStepResponse {
  const parsed = dextWireStepSchema.parse(wire);
  const step: WorkflowStepResponse = { method: parsed.method, state: parsed.state };
  if (parsed.quiet) step.quiet = true;
  if (parsed.response !== undefined) step.response = parsed.response as RuntimeResponse;
  if (parsed.stream) step.stream = parsed.stream;
  if (parsed.error) step.error = parsed.error;
  if (parsed.assignment) step.assignment = parsed.assignment;
  return step;
}

function workflowResponse(steps: WorkflowStepResponse[]): InputExecutionResponse {
  return {
    kind: "workflow",
    executions: steps.flatMap((step) => step.response ? [step.response] : []),
    steps
  };
}

function recordedOutput(steps: readonly WorkflowStepResponse[]): InputExecutionResponse | undefined {
  const visible = steps.filter((step) => !step.quiet && step.state === "success" &&
    (step.stream || (step.method === "ui.render" && step.response?.result.kind === "view")));
  return visible.length ? workflowResponse(visible) : undefined;
}

function runFailure(message: string, steps: readonly WorkflowStepResponse[]): Error {
  const response = recordedOutput(steps);
  return response ? new DextRunError(message, response) : new Error(message);
}

export class DextKernelHost {
  private readonly options: DextKernelHostOptions;
  private readonly runnerDirectory: string;
  private child: ChildProcess | undefined;
  private readyPromise: Promise<DextKernelReady> | undefined;
  private ready: DextKernelReady | undefined;
  private pending: PendingRun | undefined;
  private nextRunId = 1;
  private dispatchState: DispatchState = { active: 0, waiting: [] };
  private maxConcurrency: number;
  private disposed = false;
  /** Metadata applied to every API call the current run makes. */
  private currentMetadata: Readonly<ExecutionMetadata> = {};
  /** Explicit supplemental context for the run in flight. */
  private currentContext: readonly CodeRef[] = [];

  constructor(options: DextKernelHostOptions) {
    this.options = options;
    this.runnerDirectory = options.runnerDirectory ?? defaultRunnerDirectory();
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_DISPATCH_CONCURRENCY);
  }

  /** The measured capabilities of the running kernel, once it has handshaken. */
  get capabilities(): DextKernelReady | undefined {
    return this.ready;
  }

  /** The folder this kernel was built around, so a folder switch can replace it. */
  get workspaceRoot(): string {
    return this.options.workspaceRoot;
  }

  /** Whether a run is in flight — or the kernel is still starting one — so the
   * workspace root and run directory it was built with are still in use. */
  busy(): boolean {
    return this.pending !== undefined || (this.readyPromise !== undefined && this.ready === undefined);
  }

  setMaxConcurrency(value: number): void {
    this.maxConcurrency = Math.max(1, Math.floor(value));
    this.drain(this.dispatchState);
  }

  /** Starts the kernel if needed and resolves when the child has handshaken. */
  async start(): Promise<DextKernelReady> {
    if (this.ready) return this.ready;
    this.readyPromise ??= this.spawnKernel();
    return this.readyPromise;
  }

  private spawnKernel(): Promise<DextKernelReady> {
    if (this.disposed) return Promise.reject(new Error("The Dext kernel host has been disposed."));
    const nodeExecPath = this.options.nodeExecPath ?? process.execPath;
    const loaderPath = path.join(this.runnerDirectory, "dextLoader.mjs");
    const kernelPath = path.join(this.runnerDirectory, "dextKernel.mjs");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DEXT_WORKSPACE_ROOT: this.options.workspaceRoot,
      DEXT_LOADER_AUTOREGISTER: "1"
    };
    // Inside VS Code the extension host runs on Electron, so the executable has
    // to be told to behave as Node before it can run the kernel.
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    else delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(nodeExecPath, ["--import", pathToFileURL(loaderPath).href, kernelPath], {
      cwd: this.options.workspaceRoot,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
    this.child = child;
    // The kernel captures output over IPC but also writes to its original streams.
    // Drain both pipes for this child's entire lifetime: unread pipes can block
    // Windows console writes. IPC remains the only source of displayed log steps.
    child.stdout?.resume();
    child.stderr?.resume();
    return new Promise<DextKernelReady>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new Error(`The Dext kernel did not start within ${READY_TIMEOUT_MS} ms.`));
      }, READY_TIMEOUT_MS);
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          this.readyPromise = undefined;
          reject(error);
        } else {
          resolve(this.ready!);
        }
      };
      child.on("message", (message: unknown) => {
        if (this.child !== child) return;
        const parsed = message as DextKernelMessage;
        if (!parsed || typeof parsed !== "object") return;
        if (parsed.type === "ready") {
          if (parsed.protocol !== DEXT_KERNEL_PROTOCOL) {
            finish(new Error(
              `The Dext kernel speaks protocol ${parsed.protocol}, but this extension needs ${DEXT_KERNEL_PROTOCOL}. Rebuild the extension.`
            ));
            return;
          }
          this.ready = {
            node: parsed.node,
            execPath: parsed.execPath,
            nativeTypescript: parsed.nativeTypescript,
            protocol: parsed.protocol
          };
          finish();
          return;
        }
        void this.onMessage(parsed);
      });
      child.on("error", (error) => {
        finish(new Error(`Cannot start the Dext kernel (${nodeExecPath}): ${error.message}`));
      });
      child.on("exit", (code, signal) => {
        // An older child may exit after its replacement was spawned (a cancel
        // kills and the next run restarts), so only the current child may clear
        // the host's state.
        if (this.child === child) this.handleExit(code, signal);
        finish(new Error(`The Dext kernel stopped before it was ready (code ${code ?? "null"}).`));
      });
    });
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.child = undefined;
    this.ready = undefined;
    this.readyPromise = undefined;
    const pending = this.pending;
    pending?.controller.abort();
    this.pending = undefined;
    this.dispatchState = { active: 0, waiting: [] };
    if (pending) {
      pending.views.dispose();
      pending.reject(runFailure(`The Dext kernel stopped (code ${code ?? "null"}${signal ? `, signal ${signal}` : ""}).`, pending.steps));
    }
  }

  private async onMessage(message: DextKernelMessage): Promise<void> {
    switch (message.type) {
      case "scriptStart":
        if (this.pending?.id === message.id) this.currentMetadata.onTurnPhase?.("script");
        return;
      case "uiRequest":
        this.pending?.views.request(message);
        return;
      case "request":
        await this.onRequest(message.id, message.method, message.arguments);
        return;
      case "step": {
        if (!this.pending) return;
        const step = toStep(message.step);
        this.pending.steps.push(step);
        if (!step.quiet && step.state === "success" && step.method === "ui.render" && step.response?.result.kind === "view") {
          const update = this.publishDisplay(this.pending, step);
          if (message.viewId !== undefined) {
            this.pending.views.registerDisplay(message.viewId, step.response.result, update);
          }
        }
        return;
      }
      case "runDone": {
        const pending = this.pending;
        if (!pending || pending.id !== message.id) return;
        this.currentMetadata.onTurnPhase?.("result");
        this.pending = undefined;
        pending.views.dispose();
        if (!message.ok) {
          pending.reject(runFailure(message.error ?? "The Dext run failed.", pending.steps));
          return;
        }
        pending.resolve(workflowResponse(pending.steps));
        return;
      }
      case "fatal":
        this.child?.kill();
        return;
      default:
        return;
    }
  }

  private async onRequest(id: number, method: string, args: Record<string, unknown>): Promise<void> {
    const child = this.child;
    const run = this.pending;
    if (!child || !run) return;
    const metadata = this.currentMetadata;
    const context = this.currentContext;
    const isCurrent = (): boolean => this.child === child && this.pending === run;
    let reply: DextHostMessage;
    let call: CodeCallTiming | undefined;
    try {
      const response = await this.dispatch<RuntimeResponse | ResolvedRef[]>(() => {
        if (!isCurrent()) throw new ExecutionCancelledError();
        if (method === "ref.resolve") {
          if (!this.options.resolveRefs) throw new Error("Reference reads are unavailable.");
          return this.options.resolveRefs(args.refs);
        }
        call = metadata.startCodeCall?.(id);
        return this.options.execute(this.invocation(method, args), {
          ...metadata, ...call?.metadata, renderDisplay: node => this.renderDisplay(run, node)
        }, context);
      });
      if (!isCurrent()) return;
      // The kernel receives JSON, so a result that cannot cross that boundary is
      // refused here with a readable message instead of degrading silently.
      const maxDepth = method === "ui.render" || method === "ui.show" ? serializationLimits.uiRenderDepth : undefined;
      const boundaryResponse = toBoundaryJson(response, `The result of ${method}()`, maxDepth);
      reply = {
        type: "response",
        requestId: id,
        response: boundaryResponse
      };
    } catch (error) {
      reply = { type: "response", requestId: id, error: errorMessage(error) };
    } finally {
      call?.finish();
    }
    this.sendToRun(child, run.id, reply);
  }

  private publishDisplay(run: PendingRun, step: WorkflowStepResponse) {
    const index = run.displayCount++;
    const publish = this.currentMetadata.onDisplay;
    publish?.({ ...step }, index);
    return (result: UiViewResult, componentId?: string) => {
      if (this.pending !== run) return;
      const invocation = this.invocation("ui.render", { nodes: result.nodes });
      step.response = { ...step.response!, invocation, result };
      publish?.({ ...step }, index, componentId);
    };
  }

  /** A host-backed Code method shares the script's display ordering and history. */
  private renderDisplay(run: PendingRun, node: UiNode) {
    if (this.pending !== run) throw new ExecutionCancelledError();
    const result: UiViewResult = { kind: "view", nodes: [node] };
    const step: WorkflowStepResponse = { method: "ui.render", state: "success", response: {
      invocation: this.invocation("ui.render", { nodes: result.nodes }), result,
      method: { id: "ui.render", title: "Render UI", kind: "command", source: "builtin" }, durationMs: 0
    } };
    run.steps.push(step);
    const update = this.publishDisplay(run, step);
    return (next: UiNode) => update({ kind: "view", nodes: [next] });
  }

  private sendToRun(child: ChildProcess, id: number, message: DextHostMessage): void {
    try {
      if (this.child === child && this.pending?.id === id && child.connected) child.send(message);
    } catch {
      // The kernel died while the call was in flight; the exit handler reports it.
    }
  }

  private invocation(method: string, args: Record<string, unknown>): InvocationAst {
    return {
      kind: "invocation",
      method,
      // Kernel arguments are JSON by construction (`dextSerialization.mjs`), which
      // is the same shape `InvocationValue` describes.
      arguments: Object.entries(args).map(([name, value]) => ({ name, value: value as InvocationValue })),
      source: "code"
    };
  }

  private async dispatch<T>(task: () => Promise<T>): Promise<T> {
    const state = this.dispatchState;
    await this.acquire(state);
    try {
      return await task();
    } finally {
      state.active -= 1;
      this.drain(state);
    }
  }

  private acquire(state: DispatchState): void | Promise<void> {
    if (state.active < this.maxConcurrency) {
      state.active += 1;
      return;
    }
    // The admitted waiter takes the slot itself in `drain`; incrementing here
    // would admit every waiter at once.
    return new Promise<void>((resolve) => state.waiting.push(resolve));
  }

  private drain(state: DispatchState): void {
    while (state.active < this.maxConcurrency && state.waiting.length) {
      const admit = state.waiting.shift()!;
      state.active += 1;
      admit();
    }
  }

  /** Runs one TypeScript entry file and collects its steps. */
  async run(file: string, metadata: DextKernelRunMetadata = {}): Promise<InputExecutionResponse> {
    if (this.pending) throw new Error("A Dext run is already in progress.");
    const signal = metadata.signal;
    if (signal?.aborted) throw new ExecutionCancelledError();
    const controller = new AbortController();
    const callSignal = metadata.execution?.signal;
    const stopCalls = () => controller.abort(callSignal?.reason);
    if (callSignal && callSignal !== signal) {
      if (callSignal.aborted) stopCalls();
      else callSignal.addEventListener("abort", stopCalls, { once: true });
    }
    // Listening before the handshake means a cancel during startup is not lost:
    // `kill` stops the kernel and the aborted check below reports the run.
    const onAbort = (): void => {
      this.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      try {
        await this.start();
      } catch (error) {
        // A cancel during the handshake kills the kernel, so report the cancel
        // rather than the death it caused.
        if (signal?.aborted) throw new ExecutionCancelledError();
        throw error;
      }
      if (signal?.aborted) throw new ExecutionCancelledError();
      const child = this.child;
      if (!child?.connected) throw new Error("The Dext kernel is not running.");
      const id = this.nextRunId++;
      this.currentMetadata = { ...metadata.execution, signal: controller.signal };
      this.currentContext = metadata.context ?? [];
      const promise = new Promise<InputExecutionResponse>((resolve, reject) => {
        const views = new DextLiveViews(id, this.currentMetadata.ui, this.currentMetadata.signal ?? signal,
          message => this.sendToRun(child, id, message));
        this.pending = { id, views, controller, displayCount: 0, steps: [], resolve, reject };
      });
      try {
        const message: DextHostMessage = {
          type: "run",
          id,
          file,
          ...(metadata.apiRoots?.length ? { apiRoots: metadata.apiRoots } : {})
        };
        child.send(message);
      } catch (error) {
        this.pending = undefined;
        throw error instanceof Error ? error : new Error(String(error));
      }
      return await promise;
    } finally {
      this.currentMetadata = {};
      this.currentContext = [];
      callSignal?.removeEventListener("abort", stopCalls);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Writes a composer buffer to disk and runs it.
   *
   * The kernel imports the file, so it has to exist as a real path. It is not a
   * source of truth: a finished run keeps no further use for its buffer, so the
   * directory is pruned to the newest few.
   */
  async runSource(source: string, metadata: DextKernelRunMetadata = {}): Promise<InputExecutionResponse> {
    const directory = this.options.runsDirectory ?? path.join(this.options.workspaceRoot, ".dext", "runs");
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, `run-${Date.now()}-${this.nextRunId}.ts`);
    await writeFile(file, source, "utf8");
    await pruneRunBuffers(directory, path.basename(file));
    return this.run(file, metadata);
  }

  /** Kills the kernel. The next run starts a fresh one. */
  kill(): void {
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.readyPromise = undefined;
    this.dispatchState = { active: 0, waiting: [] };
    child?.kill();
    const pending = this.pending;
    pending?.controller.abort();
    this.pending = undefined;
    pending?.views.dispose();
    if (pending) pending.reject(new ExecutionCancelledError(undefined, recordedOutput(pending.steps)));
  }

  dispose(): void {
    this.disposed = true;
    this.kill();
  }
}
