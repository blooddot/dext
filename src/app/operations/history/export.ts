import type { OperationCall } from "../../codeOperations.js";
import type { OperationResult } from "../../../shared/contracts/operationResults.js";
import { conversationMarkdown, historyTurnMarkdown } from "../../../features/conversations/presentation/historyRender.js";
import { actionForm, submit } from "../../../features/conversations/presentation/operationForms.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { selection } from "./shared/selection.js";

export async function exportHistory(context: OperationCall): Promise<OperationResult<"historyExport">> {
  const target = await selection(context);
  const cancelled = { kind: "historyExport", sessionId: "", ...target?.ids, status: "cancelled", markdown: "" } as const;
  if (!target) return cancelled;
  const { session, turn, host, label, ids } = target;
  const { arguments: args, metadata } = context.call;
  const markdown = turn ? historyTurnMarkdown(turn, session.turns.indexOf(turn)) : conversationMarkdown(session);
  let save = args.save === true;
  if (args.echo || save) {
    const preview = markdown.length > 4000 ? markdown.slice(0, 4000) + "\n… [preview truncated]" : markdown;
    const response = await submit(metadata, { ...actionForm("Export Markdown", [
      ui.Text({ text: label }), ui.CodeBlock({ code: preview })
    ], "Save as…", false, "Close preview"), id: "history-export-preview" });
    if (!response && save) return cancelled;
    save = !!response;
  }
  const result = { kind: "historyExport", ...ids, status: "completed", markdown } as const;
  if (!save) return result;
  context.app.requireTrustedRoot();
  const path = await host.save(markdown, metadata.signal);
  return path ? { ...result, path } : cancelled;
}
