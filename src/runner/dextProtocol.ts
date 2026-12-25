/**
 * The single source of truth for the parent/kernel conversation.
 *
 * The parent is the extension host (`src/runner/dextHost.ts`); the kernel is a
 * long-lived Node child (`src/runner/dextKernel.mjs`) that runs real TypeScript
 * with the same APIs a user's module imports from `dext`. Both sides are plain
 * JSON over the child's IPC channel, so the message shapes here are mirrored in
 * JavaScript by `dextKernel.mjs` / `dextRuntime.mjs` — change them together.
 *
 * Nothing in this file may import `vscode` or Node built-ins: the kernel side is
 * plain ESM and reads these shapes by convention.
 */

import { z } from "zod";
import { actionPatch, uiFieldPatches, type UiChangeEvent, type UiComponentEvent, type UiOpenResult } from "../shared/ui/contracts/uiLive.js";

const sequence = z.int().positive();
/** The shared openUi boundary validates the entire surface before publishing it. */
export const uiRequestSchema = z.strictObject({
  type: z.literal("uiRequest"), runId: sequence, id: sequence, viewId: sequence,
  command: z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("open"), view: z.unknown(), watchChanges: z.boolean(), watchEvents: z.boolean().optional(), watchOpen: z.boolean().optional() }),
    z.strictObject({ op: z.literal("content"), content: z.unknown() }),
    z.strictObject({ op: z.literal("component"), id: z.string().min(1).max(128), patch: z.record(z.string(), z.unknown()) }),
    z.strictObject({ op: z.literal("update"), action: z.string(), props: actionPatch }),
    z.strictObject({ op: z.literal("status"), text: z.string() }),
    z.strictObject({ op: z.literal("errors"), errors: z.record(z.string(), z.string()) }),
    z.strictObject({ op: z.literal("fields"), fields: uiFieldPatches }),
    z.strictObject({ op: z.enum(["values", "validate"]) }),
    z.strictObject({ op: z.enum(["focus", "validateField"]), name: z.string().min(1).max(128) }),
    z.strictObject({ op: z.literal("resetFields"), names: z.array(z.string().min(1).max(128)).min(1).max(32).optional() }),
    z.strictObject({ op: z.literal("reset") }),
    z.strictObject({ op: z.literal("close") }),
    z.strictObject({ op: z.literal("complete"), actionId: sequence, submit: z.boolean(), error: z.string().optional() })
  ])
});
export type UiRequest = z.infer<typeof uiRequestSchema>;

/** Protocol revision. Bump when a message shape changes incompatibly. */
export const DEXT_KERNEL_PROTOCOL = 1;

export type DextJson =
  | null
  | boolean
  | number
  | string
  | DextJson[]
  | { [key: string]: DextJson };

/** `stdout` / `stderr` written by user code. Not an API result: it carries no
 * invocation and no duration, so it cannot be mistaken for a Dext result kind. */
export interface DextStreamStep {
  channel: "stdout" | "stderr";
  text: string;
}

export type DextStepState = "success" | "failed" | "cancelled";

/**
 * One recorded step. `response` is a `RuntimeResponse` produced by the parent's
 * runtime and `stream` is process output; at most one of the two is present.
 */
export interface DextWireStep {
  method: string;
  state: DextStepState;
  /** The call did not pass `echo: true`: its result still reaches the caller, but it is
   * kept out of Output. */
  quiet?: boolean;
  response?: unknown;
  stream?: DextStreamStep;
  error?: string;
  assignment?: string;
}

/** Kernel → parent. */
export type DextKernelMessage =
  | UiRequest
  | {
    type: "ready";
    /** Runtime facts documented in `docs/development.md`. */
    node: string;
    execPath: string;
    /** Whether the kernel can strip TypeScript natively. */
    nativeTypescript: boolean;
    protocol: number;
  }
  /** The loader and runtime are ready to evaluate the user's module. */
  | { type: "scriptStart"; id: number }
  /** An API call that only the extension host can perform. */
  | { type: "request"; id: number; method: string; arguments: Record<string, DextJson> }
  /** A recorded step, sent as it happens so Output can follow along. */
  | { type: "step"; step: DextWireStep; viewId?: number }
  | { type: "runDone"; id: number; ok: boolean; result?: DextJson; error?: string }
  /** The kernel is unusable (bad handshake, internal failure). */
  | { type: "fatal"; message: string };

/** Parent → kernel. */
export type DextHostMessage =
  | { type: "uiAction"; runId: number; viewId: number; actionId: number; event: UiOpenResult | UiChangeEvent | UiComponentEvent | { type: "open" } }
  | { type: "uiClosed"; runId: number; viewId: number; result?: UiOpenResult; error?: string }
  | {
    type: "run";
    id: number;
    file: string;
    /** Directories `dext/api/<id>` resolves against, most specific first. The
     * workspace's own `.dext/api` is always first, so a configured directory can
     * never shadow a project API. */
    apiRoots?: readonly string[];
  }
  | { type: "response"; requestId: number; response?: unknown; error?: string }
  | { type: "shutdown" };
