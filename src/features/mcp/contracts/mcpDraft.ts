import { z } from "zod";

/** HTTP MCP credentials are never written to a manifest: bearer uses the
 * SecretStorage token in an Authorization header, query attaches it to the
 * request URL under the declared parameter name. */
const mcpHttpAuthSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bearer") }).strict(),
  z.object({
    type: z.literal("query"),
    name: z.string().min(1).max(64).regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/)
  }).strict()
]);

export const mcpDraftSchema = z.discriminatedUnion("transport", [
  z.object({
    name: z.string().min(1).max(80), transport: z.literal("stdio"),
    command: z.string().min(1).max(512), args: z.array(z.string().max(512)).max(32).optional(),
    auth: z.object({ type: z.literal("token"), env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) }).optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional()
  }).strict(),
  z.object({
    name: z.string().min(1).max(80), transport: z.literal("http"),
    url: z.string().min(1).max(2048), auth: mcpHttpAuthSchema.optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional()
  }).strict()
]);
