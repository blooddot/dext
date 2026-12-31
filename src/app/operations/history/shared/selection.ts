import type { OperationCall } from "../../../codeOperations.js";
import { summaries } from "../../../../features/conversations/host/historyOperations.js";
import { chooseOne } from "../../../../features/conversations/presentation/operationForms.js";

export function historyHost({ app }: OperationCall) {
  app.requireTrustedRoot();
  if (!app.historyOperations) throw new Error("Workspace history unavailable.");
  return app.historyOperations;
}

export async function selection(context: OperationCall) {
  const host = historyHost(context);
  const { arguments: args, metadata } = context.call;
  const choices = summaries(host);
  const sessionId = args.sessionId ?? await chooseOne(metadata, "Choose conversation", "Conversation", choices.map(item =>
    ({ value: item.id, label: item.title + " · " + item.turnCount + " turns · " + new Date(item.updatedAt).toLocaleString() })));
  if (sessionId === undefined) return;
  const item = choices.find(choice => choice.id === sessionId);
  if (!item) throw new Error("Conversation not found in workspace.");
  const session = await host.store.session(item.id);
  if (!session || session.id !== item.id) throw new Error("Conversation no longer available.");
  const turn = session.turns.find(record => record.id === args.turnId);
  if (args.turnId !== undefined && !turn) throw new Error("Turn not found in the selected conversation.");
  const label = item.title + " · " + (turn ? "Turn " + (session.turns.indexOf(turn) + 1) : session.turns.length + " turns");
  return { host, session, turn, label, ids: { sessionId: item.id, ...(turn && { turnId: turn.id }) } };
}
