import { z } from "zod";
import { mcpDraftSchema } from "../features/mcp/contracts/mcpDraft.js";
import type { McpDiscoveredTool, McpServerConfig } from "../features/mcp/contracts/mcp.js";
import type { AgentStreamEvent, RegisteredCallable } from "../shared/contracts/types.js";
import type { AgentProfile, AgentSelection } from "../features/agents/contracts/agent.js";
import type { RuleSummary } from "../features/dextApi/contracts/rule.js";
import type { SkillCommandSummary, SkillSummary } from "../features/dextApi/contracts/skill.js";
import {
  conversationRequestSchemas,
  type ConversationSummary as ConversationSummaryContract,
  type ConversationWebviewResponse
} from "../features/conversations/contracts/protocol.js";
import { fileSearchRequestSchema, type FileSearchResponse } from "../features/workspace/contracts/fileSearch.js";
import type { EditorTokenTheme } from "./vscode/theme.js";
import { isDextAppearance, type DextAppearance } from "../shared/contracts/appearance.js";

/** The appearance decision is host-level, so every webview request that changes
 * it uses this one shape and every surface receives the matching response. */
export const setDextAppearanceRequestSchema = z.object({
  type: z.literal("setDextAppearance"),
  theme: z.enum(["auto", "light", "dark"])
});

export function parseDextAppearanceRequest(value: unknown): DextAppearance | undefined {
  const parsed = setDextAppearanceRequestSchema.safeParse(value);
  return parsed.success && isDextAppearance(parsed.data.theme) ? parsed.data.theme : undefined;
}

export type ConversationSummary = ConversationSummaryContract;

export interface AgentSettingsOption {
  id: string;
  label: string;
  command: string;
  /** Profiles with CLI discovery do not have an editable model list. */
  models?: string;
}

const settingText = z.string().max(20000).refine(text => !/[\r\n]/.test(text) && !text.includes("\0"));
const agentSettingsSchema = z.strictObject({
  id: z.string().min(1).max(128),
  command: settingText,
  models: settingText.optional()
});
export type AgentSettings = z.infer<typeof agentSettingsSchema>;

/** The host's whole request union. Conversation, workspace and resource messages
 * keep their schema in the feature that owns them; this list only composes
 * them, so a new conversation action does not edit every other feature. */
export const webviewRequestSchema = z.discriminatedUnion("type", [
  ...conversationRequestSchemas,
  z.object({ type: z.literal("ready") }),
  setDextAppearanceRequestSchema,
  // The composer asks for its types rather than only waiting for the host to push
  // them: a Webview that missed the first message still gets its declaration, its
  // API modules and its completion, instead of a silently dumb editor.
  z.object({ type: z.literal("composerTypes") }),
  // …and reports what it applied, so **Dext Input** shows both halves of the exchange.
  z.object({
    type: z.literal("composerTypesApplied"),
    builtins: z.number().int().min(0).max(10000),
    modules: z.number().int().min(0).max(10000),
    nodeTypesVersion: z.number().int().positive().optional()
  }),
  z.object({
    type: z.literal("clipboardWrite"),
    requestId: z.number().int().nonnegative(),
    text: z.string()
  }),
  z.object({
    type: z.literal("clipboardRead"),
    requestId: z.number().int().nonnegative(),
    purpose: z.enum(["code", "text"])
  }),
  z.object({ type: z.literal("openFileReference"), reference: z.string().min(1), sessionId: z.string().min(1).optional(), turnId: z.string().min(1).optional() }),
  z.object({ type: z.literal("openBuiltinApiDefinition"), id: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]*$/) }),
  z.object({ type: z.literal("openExternalLink"), url: z.string().min(1) }),
  fileSearchRequestSchema,
  z.object({ type: z.literal("chooseFiles") }),
  z.object({
    type: z.literal("resolveDroppedFiles"),
    referenceOnly: z.boolean().optional(),
    requestId: z.number().int().nonnegative(),
    paths: z.array(z.string().min(1).max(8192).regex(/^[^\r\n]+$/)).min(1).max(100)
  }),
  z.object({
    type: z.literal("selectDroppedFile"),
    target: z.enum(["plan", "resource"]),
    sessionId: z.string().min(1).optional(),
    path: z.string().min(1).max(8192).regex(/^[^\r\n]+$/)
  }),
  z.object({
    type: z.literal("pasteImage"),
    data: z.string().min(1),
    mimeType: z.string().min(1),
    /** Identifies the paste in the editor that requested it. */
    requestId: z.number().int().nonnegative().optional()
  }),
  z.object({ type: z.literal("deleteImageAttachment"), relativePath: z.string().min(1) }),
  z.object({ type: z.literal("reload") }),
  z.object({ type: z.literal("addMcp") }),
  z.strictObject({
    type: z.literal("agentSettingsResult"), requestId: z.string().length(32),
    settings: agentSettingsSchema.optional(), unavailable: z.literal(true).optional()
  }),
  z.object({ type: z.literal("resourceOptions"), sessionId: z.string().min(1), resourceType: z.enum(["api", "mcp", "rule", "skill"]), scope: z.enum(["project", "global"]) }),
  z.object({ type: z.literal("chooseResource"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("resourceFlow"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("openResource"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("discardResource"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("undoResource"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("saveResource"), sessionId: z.string().min(1) }),
  z.object({ type: z.literal("generateMcp"), requestId: z.string().min(1), document: z.string().min(1).max(80000) }),
  z.object({
    type: z.literal("createMcp"), requestId: z.string().min(1).optional(),
    scope: z.enum(["project", "global"]).optional(),
    selectedTools: z.array(z.string().min(1).max(200)).max(1000).optional(),
    server: mcpDraftSchema
  }),
  z.object({
    type: z.literal("prepareMcp"), requestId: z.string().min(1), scope: z.enum(["project", "global"]).optional(),
    server: mcpDraftSchema
  })
]);

export type WebviewRequest = z.infer<typeof webviewRequestSchema>;

export interface SidebarState {
  theme?: EditorTokenTheme;
  methods: Pick<
    RegisteredCallable,
    "id" | "title" | "description" | "kind" | "source" | "input" | "output"
  >[];
  diagnostics: string[];
  agentProfiles: AgentProfile[];
  agentSelection: AgentSelection;
  /** Installed skills, grouped by pack id. Source paths stay host-side. */
  skills?: SkillSummary[];
  rules?: RuleSummary[];
  /** Pi packages the user installed with `pi install`; the composer lists these
   * as the conversation's plugin selection. */
  piPlugins?: { id: string; label: string }[];
  /** Commands whose skill can be selected in the composer. */
  skillCommands?: SkillCommandSummary[];
  /** Skills and rules are disabled outside a trusted local workspace. */
  skillsEnabled?: boolean;
  skillsDisabledReason?: string;
  settings?: {
    submitOnEnter: boolean;
  };
  mcpServers: McpServerConfig[];
  globalDiagnostics: string[];
  resourceRoots?: { project?: string; global: string };
}

export type WebviewResponse =
  | ConversationWebviewResponse
  | { type: "state"; state: SidebarState }
  | { type: "dextAppearance"; theme: DextAppearance }
  /** The generated `dext` declaration, so Monaco's TypeScript worker completes
   * and diagnoses `import { ask } from "dext"` in the composer — plus the workspace's
   * own API modules, because Monaco has no filesystem and cannot read `.dext/api`.
   * `apiPaths` is the generated project's `dext/api/*` mapping, `path` is where each
   * module lives under the virtual `.dext` root the mapping resolves against, and
   * `specifier` is the `dext/api/<id>` the module answers to. `nodeTypes` is the
   * workspace's installed `@types/node`, keyed by its path below the package, so
   * `import fs from "node:fs/promises"` type-checks in Code mode too. */
  | {
    type: "dextTypes";
    declaration: string;
    apiPaths: string[];
    modules: { path: string; specifier: string; content: string }[];
    nodeTypes?: { path: string; content: string }[];
    /** With nodeTypes omitted, retain only the Node declarations acknowledged for this version. */
    nodeTypesVersion?: number;
  }
  | { type: "agentSettings"; requestId: string; profiles: AgentSettingsOption[] }
  | { type: "mcpAssistant"; scope?: "project" | "global" }
  | { type: "mcpProgress"; requestId: string; event: AgentStreamEvent }
  | { type: "mcpToolsDiscovered"; requestId: string; tools: McpDiscoveredTool[]; warning?: string }
  | { type: "mcpGenerated"; requestId: string; server: McpServerConfig }
  | { type: "mcpCreated"; name: string; requestId?: string }
  | { type: "inputKind"; kind: "empty" | "workflow" | "invalid" }
  | { type: "insertFileReferences"; expressions: string[] }
  | { type: "insertReview"; text: string }
  | { type: "insertOutputSelection"; text: string }
  | { type: "imageAttachment"; relativePath: string; webviewUri: string; name: string; requestId?: number }
  | { type: "attachmentFailed"; requestId: number; message: string }
  /** The image-annotator tab hands the block it composed back to the composer. */
  | { type: "insertUiExample"; code: string; snippet: string }
  | { type: "insertAnnotations"; text: string; previous?: string }
  | { type: "clipboardWriteResult"; requestId: number; success: boolean }
  | {
    type: "clipboardReadResult";
    requestId: number;
    success: boolean;
    text: string;
    contextAttached: boolean;
    codeReference?: { expression: string; payload: string };
    fileReferences?: Array<{ expression: string; payload: string }>;
  }
  | FileSearchResponse
  | { type: "resolveDroppedFilesResult"; requestId: number; expressions: string[]; error?: string }
  | { type: "setInput"; source: string }
  | { type: "focusInput" }
  | { type: "triggerSuggest" }
  | { type: "triggerParameterHints" }
  | { type: "error"; message: string; sessionId?: string; mcpRequestId?: string }
  | { type: "focusEditor" };
