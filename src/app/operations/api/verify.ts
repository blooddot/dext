import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { chooseOne } from "../../../features/conversations/presentation/operationForms.js";
import { withProgress } from "../../../features/conversations/presentation/operationProgress.js";

const safeName = /^[a-zA-Z0-9_.-]+$/;
function diagnosis(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/auth|credential|token|401|403/i.test(message)) return "authentication · Check the server credentials.";
  if (/timeout|timed out/i.test(message)) return "timeout · Check server availability.";
  return "unavailable · Check the server configuration and connectivity.";
}

type Result = OperationResult<"apiVerify">;
export async function verify({ app, call }: OperationCall): Promise<Result> {
  app.requireTrustedRoot();
  const { arguments: args, metadata } = call;
  if (Object.keys(args).some(key => !["mcp", "echo"].includes(key)) ||
    (args.mcp !== undefined && (typeof args.mcp !== "string" || !safeName.test(args.mcp)))) throw new Error("Expected one valid MCP name.");
  const choices = app.mcpServerChoices().filter(item => safeName.test(item.name));
  const options = choices.filter(item => !item.reason).map(item => ({ label: item.name, value: item.name }));
  const target = typeof args.mcp === "string" ? args.mcp : options.length ? await chooseOne(metadata, "Verify MCP server", "Server", options) : "";
  const start = Date.now();
  function receipt(status: Result["status"], diagnostics?: string): Result {
    return { kind: "apiVerify", type: "mcp", target: target ?? "", status, durationMs: Date.now() - start, ...(diagnostics && { diagnostics }) };
  }
  if (target === undefined) return receipt("cancelled");
  const choice = choices.find(item => item.name === target);
  if (!choice) return receipt("unavailable", "missing · Configure an MCP server first.");
  if (choice.reason) return receipt("unavailable", "rejected · Check the MCP manifest.");
  return withProgress(metadata, "Verify " + target, ["Connect"], async () => {
    try {
      await app.verifyMcpServer(target, metadata.signal);
      return receipt(metadata.signal?.aborted ? "cancelled" : "passed");
    } catch (error) {
      if (metadata.signal?.aborted) return receipt("cancelled");
      const hint = diagnosis(error);
      return receipt(hint.startsWith("unavailable") ? "unavailable" : "failed", hint);
    }
  });
}
