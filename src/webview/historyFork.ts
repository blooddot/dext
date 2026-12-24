import { openForkMenu, selectForkTurns } from "../features/conversations/browser/forkMenu.js";
import type { ForkChoices } from "../features/conversations/contracts/protocol.js";

interface HistoryApi { postMessage(message: unknown): void }

function dextHistoryFork(button: HTMLElement, api: HistoryApi): void {
  const { sessionId, turnId, historyCommand } = button.dataset;
  if (!sessionId) return;
  openForkMenu(button, sessionId, turnId, () => api.postMessage({
    type: "historyCommand", command: historyCommand, sessionId, turnId
  }), request => api.postMessage(request));
}

Object.assign(window, {
  dextHistoryFork,
  dextSelectFork: (choices: ForkChoices, api: HistoryApi) => selectForkTurns(choices, request => api.postMessage(request))
});
