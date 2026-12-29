import { expect, it, vi } from "vitest";
import { approveToolCall } from "../src/features/agents/host/components/toolApproval.js";
import type { AgentConversationRequest } from "../src/features/agents/contracts/agentRunner.js";
import { UI_LIMITS, type UiFormDefinition, type UiFormResult } from "../src/shared/ui/contracts/uiForm.js";
import { dextMarkdown } from "../src/shared/lib/markdown.js";

function setup() {
  const form = vi.fn<(_form: UiFormDefinition) => Promise<UiFormResult>>(async () =>
    ({ kind: "ui", type: "form", status: "submitted", answers: {} }));
  const request: AgentConversationRequest = {
    mode: "ask", workspaceTrusted: true, allowWorkspaceWrite: false, input: "Inspect", cwd: process.cwd(),
    profile: { id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] },
    metadata: { ui: { form }, interactiveAsk: true }
  };
  return { form, request };
}

it("shows a multiline command and a provider reason as inert text in an Ask approval", async () => {
  const { request, form } = setup();
  const command = "git status\r\n~~~\n![link](https://example.org/)";
  expect(await approveToolCall(request, "Approve", { Command: command, Reason: { text: "# Title" } })).toBe(true);
  expect(form.mock.calls[0]![0]).toMatchObject({
    presentation: "inline", title: "Approve", notify: true, cancel_label: "Deny", submit_label: "Allow once",
    fields: [], actions: [{ id: "submit", label: "Allow once", primary: true }]
  });
  const html = dextMarkdown().render(form.mock.calls[0]![0].description);
  expect(html).toContain(command.replace("\r\n", "\n"));
  expect(html).not.toMatch(/<img|<a |<h1/);
});

it.each([
  { status: "submitted", action: "unknown" }, { status: "cancelled", action: undefined }
] as const)("denies an approval with $status and $action and clears the wait", async response => {
  const { request, form } = setup();
  const onTurnWait = vi.fn();
  request.metadata = { ...request.metadata, onTurnWait };
  form.mockResolvedValueOnce({ kind: "ui", type: "form", answers: {}, ...response });
  expect(await approveToolCall(request, "Approve", { Command: "git status" })).toBe(false);
  const id = onTurnWait.mock.calls[0]![0];
  expect(onTurnWait.mock.calls).toEqual([[id, "approval", true], [id, "approval", false]]);
});

it.each(["", "a".repeat(UI_LIMITS.text), "git\u202estatus"])("denies an empty, oversized or misleading Ask command without a card %#", async command => {
  const { request, form } = setup();
  expect(await approveToolCall(request, "Approve", { Command: command })).toBe(false);
  expect(form).not.toHaveBeenCalled();
});

it("keeps internal Ask calls read-only even when a form is available", async () => {
  const { request, form } = setup();
  request.metadata = { ui: { form } };
  expect(await approveToolCall(request, "Approve", { Command: "git status" })).toBe(false);
  expect(form).not.toHaveBeenCalled();
});

it.each([
  ["agent", true, true, true], ["plan", true, true, true],
  ["ask", false, true, false], ["plan", false, true, false], ["agent", true, false, false]
] as const)("checks the write gate and trust for Full access in %s (write %s, trusted %s)", async (mode, allowWorkspaceWrite, workspaceTrusted, expected) => {
  const { request, form } = setup();
  const result = await approveToolCall({ ...request, mode, allowWorkspaceWrite, workspaceTrusted,
    metadata: { ui: { form } }, permission: "full-access" }, "Approve", { Command: "git status" });
  expect(result).toBe(expected);
  expect(form).not.toHaveBeenCalled();
});
it("ignores a late Full access request after cancellation", async () => {
  const { request, form } = setup();
  const result = await approveToolCall({ ...request, mode: "agent", allowWorkspaceWrite: true, permission: "full-access",
    signal: AbortSignal.abort() }, "Approve", { Command: "git status" });
  expect(result).toBe(false);
  expect(form).not.toHaveBeenCalled();
});
