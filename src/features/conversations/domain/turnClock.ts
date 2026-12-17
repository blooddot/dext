import type { AgentStreamEvent, AgentToolKind, TurnPhase, TurnTiming, TurnWaitReason } from "../../../shared/contracts/types.js";

interface ToolCall {
  kind: AgentToolKind;
  label: string;
  start: number;
}

function toolKind(event: AgentStreamEvent): AgentToolKind {
  if (event.toolKind && event.toolKind !== "step") return event.toolKind;
  // Some CLIs supply a tool name without a kind. Never infer it from output.
  const name = event.title?.toLowerCase() ?? "";
  if (name.startsWith("mcp__")) return "mcp";
  if (["bash", "powershell", "shell"].includes(name)) return "command";
  if (["read", "edit", "write", "multiedit", "glob", "grep"].includes(name)) return "file";
  if (["websearch", "webfetch", "web_search", "web_fetch"].includes(name)) return "web";
  return "step";
}

/** One elapsed-time ledger. Charge each interval once, prioritizing a
 * blocking wait over tools, and tools over agent or local processing. */
export class TurnClock {
  private readonly totals: TurnTiming = { agentMs: 0, toolMs: 0, waitingMs: 0, localMs: 0 };
  private readonly tools = new Map<string, ToolCall>();
  private readonly completed = new Set<string>();
  private readonly waiting = new Map<string, TurnWaitReason>();
  private readonly messages = new Map<string, number>();
  private readonly compacting = new Set<string>();
  private readonly compactionResults = new Map<string, number>();
  private readonly calls = new Map<string, { phase: TurnPhase; agent: boolean }>();
  private phase: TurnPhase = "other";
  private last: number;

  constructor(private readonly start: number, model?: string) {
    this.last = start;
    if (model) this.totals.model = model;
  }

  private tick(): void {
    const now = Math.max(this.last, Date.now());
    const elapsed = now - this.last;
    if (!elapsed) return;
    this.last = now;
    const totals = this.totals;
    if (this.waiting.size) {
      // A permission dialog also produces a generic form event.
      const reasons = [...this.waiting.values()];
      const reason = reasons.includes("approval") ? "approval" : reasons.includes("input") ? "input"
        : reasons.includes("form") ? "form" : "retry";
      totals.waitingMs += elapsed;
      totals.waits ??= {};
      totals.waits[reason] = (totals.waits[reason] ?? 0) + elapsed;
    } else if (this.tools.size) {
      totals.toolMs += elapsed;
    } else {
      const phase = this.activePhase();
      if (phase === "startup" || phase === "agent") {
        totals.agentMs += elapsed;
        if (phase === "startup") totals.startupMs = (totals.startupMs ?? 0) + elapsed;
        else if (this.compacting.size) totals.compactions!.ms += elapsed;
      } else {
        totals.localMs += elapsed;
        totals.local ??= {};
        totals.local[phase] = (totals.local[phase] ?? 0) + elapsed;
      }
    }
  }

  /** Parallel requests share wall time. A running agent takes precedence
   * over another agent starting up or a local API preparing its context. */
  private activePhase(): TurnPhase {
    let phase = this.phase;
    for (const call of this.calls.values()) {
      if (call.phase === "agent") return "agent";
      if (phase !== "startup" && call.phase !== "script") phase = call.phase;
    }
    return phase;
  }

  codePhase(scope: string, phase: TurnPhase): void {
    this.tick();
    const call = this.calls.get(scope) ?? { phase, agent: false };
    if (!call.agent && (phase === "startup" || phase === "agent")) {
      call.agent = true;
      this.totals.agentCalls = (this.totals.agentCalls ?? 0) + 1;
    }
    call.phase = phase;
    this.calls.set(scope, call);
  }

  finishCodeCall(scope: string): void {
    this.tick();
    this.calls.delete(scope);
    // A failed provider can leave a tool or retry open while its siblings run.
    for (const [id, tool] of this.tools) {
      if (!id.startsWith(scope)) continue;
      this.finishTool(tool, false);
      this.tools.delete(id);
    }
    for (const id of this.waiting.keys()) if (id.startsWith(scope)) this.waiting.delete(id);
    for (const id of this.messages.keys()) if (id.startsWith(scope)) this.messages.delete(id);
    for (const id of this.compacting) if (id.startsWith(scope)) this.compacting.delete(id);
  }

  enter(phase: TurnPhase): void {
    this.tick();
    this.phase = phase;
  }

  agent(active: boolean): void {
    this.enter(active ? "agent" : "other");
    if (active) {
      this.totals.rounds = (this.totals.rounds ?? 0) + 1;
      delete this.totals.finalAnswerMs;
    } else {
      // A cancelled call still contributed elapsed time, but has no measured end.
      for (const call of this.tools.values()) this.finishTool(call, false);
      this.tools.clear();
      this.calls.clear();
      this.completed.clear();
      this.waiting.clear();
      this.messages.clear();
      this.compacting.clear();
      this.compactionResults.clear();
    }
  }

  input(id: string, waiting: boolean, reason: TurnWaitReason = "input"): void {
    this.tick();
    if (waiting) this.waiting.set(id, reason);
    else this.waiting.delete(id);
  }

  private finishTool(call: ToolCall, done: boolean): void {
    const stats = this.totals.tools!;
    // While this call was active the tool clock advanced on every non-wait
    // interval. No per-event iteration over concurrent calls is needed.
    const ms = this.totals.toolMs - call.start;
    stats.groups[call.kind]!.ms += ms;
    if (!done || !ms) return;
    stats.slowest.push({ label: call.label, ms });
    stats.slowest.sort((a, b) => b.ms - a.ms);
    stats.slowest.length = Math.min(3, stats.slowest.length);
  }

  private tool(id: string, event: AgentStreamEvent): void {
    if (this.completed.has(id)) return;
    const call = this.tools.get(id);
    if (event.done) {
      this.completed.add(id);
      if (call) {
        this.finishTool(call, true);
        this.tools.delete(id);
      }
    } else if (!call) {
      const kind = toolKind(event);
      const label = event.title?.trim().split(/\r?\n/, 1)[0]?.slice(0, 100) || "Tool";
      this.tools.set(id, { kind, label, start: this.totals.toolMs });
      const stats = this.totals.tools ??= { groups: {}, peak: 0, slowest: [] };
      const group = stats.groups[kind] ??= { calls: 0, ms: 0 };
      group.calls++;
      stats.peak = Math.max(stats.peak, this.tools.size);
    }
  }

  /** A script's own terminal or MCP call is independent of Agent response milestones. */
  codeTool(id: string, toolKind: AgentToolKind, title: string, done: boolean): void {
    this.tick();
    this.tool(id, { phase: "tool", toolKind, title, done, text: "" });
  }

  private compaction(id: string, event: AgentStreamEvent): void {
    this.tick();
    if (event.done) {
      this.compacting.delete(id);
      if (!event.compactionResult) return;
    }
    const stats = this.totals.compactions ??= { timed: 0, ms: 0, completed: [] };
    const index = this.compactionResults.get(id);
    if (event.compactionResult) {
      // A late usage snapshot can enrich an already counted completion.
      if (index === undefined) {
        this.compactionResults.set(id, stats.completed.length);
        stats.completed.push(event.compactionResult);
      } else if (event.compactionResult.before !== undefined) {
        stats.completed[index] = event.compactionResult;
      }
    } else if (index === undefined && !this.compacting.has(id)) {
      this.compacting.add(id);
      stats.timed++;
    }
  }

  observe(event: AgentStreamEvent): void {
    if (event.phase === "compaction" && event.id) return this.compaction(event.id, event);
    if (event.phase === "input") {
      const form = event.uiInteraction;
      if (form) this.input("form:" + form.requestId, form.status === "waiting", "form");
      return;
    }
    if (event.phase !== "message" && event.phase !== "reasoning" && event.phase !== "tool") return;
    this.tick();
    const text = event.text.trim().length > 0;
    if ((this.totals.rounds || this.totals.agentCalls) && (text || (event.phase === "tool" && event.id))) {
      this.totals.firstResponseMs ??= this.last - this.start;
    }
    if (event.phase === "tool" && event.id) this.tool(event.id, event);
    if (event.phase !== "message") return;
    if (text) this.totals.firstTextMs ??= this.last - this.start;
    if (!event.id) return;
    if (event.done) {
      const first = this.messages.get(event.id);
      if (event.finalAnswer && first !== undefined) this.totals.finalAnswerMs = this.last - first;
      this.messages.delete(event.id);
    } else if (text && !this.messages.has(event.id)) {
      this.messages.set(event.id, this.last);
    }
  }

  snapshot(): TurnTiming {
    this.tick();
    const result = structuredClone(this.totals);
    if (result.tools) {
      for (const call of this.tools.values()) result.tools.groups[call.kind]!.ms += result.toolMs - call.start;
    }
    return result;
  }

  /** Use the same last tick for the end time and the elapsed-time breakdown. */
  finalSnapshot(): TurnTiming {
    const timing = this.snapshot();
    return { ...timing, startedAt: this.start, endedAt: this.last };
  }
}
