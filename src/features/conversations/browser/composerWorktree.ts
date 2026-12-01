import type { ComposerWorktreeAction, ComposerWorktreeStatus } from "../contracts/worktree.js";
import { composerMenuEmpty, composerMenuItem } from "./composerMenu.js";

export function composerWorktreeOptions(status: ComposerWorktreeStatus | undefined, running: boolean) {
  const unavailable = status?.unavailable ?? (!status ? "Checking Git worktree availability…" : undefined);
  return {
    label: status?.branch ?? "Current Workspace",
    reason: unavailable ?? (status?.locked ? "Worktree locked for this conversation." : undefined),
    items: [
      { action: "select", label: "Select Existing Worktree", reason: unavailable ?? (status?.locked || running ? "Start a new conversation to change worktrees." : undefined) },
      { action: "create", label: "Create Worktree", reason: unavailable },
      { action: "review", label: "Review and Merge", reason: unavailable },
      { action: "manage", label: "Manage Worktrees", reason: unavailable }
    ] as const
  };
}

export function renderComposerWorktree(
  control: HTMLButtonElement, value: HTMLElement, menu: HTMLElement, status: ComposerWorktreeStatus | undefined,
  running: boolean, activate: (action: ComposerWorktreeAction) => void
): void {
  const { label, reason, items } = composerWorktreeOptions(status, running);
  value.textContent = label;
  control.title = [label, status?.path, reason].filter(Boolean).join(" — ");
  control.setAttribute("aria-label", `Worktree, ${control.title}`);
  const activeAction = (document.activeElement as HTMLElement | null)?.dataset.worktreeAction;
  menu.replaceChildren(composerMenuEmpty(control.title));
  for (const item of items) {
    const text = document.createElement("span");
    text.textContent = item.label;
    const button = composerMenuItem({
      "data-worktree-action": item.action, ...(item.reason ? { disabled: true, title: item.reason } : {})
    }, [text], () => activate(item.action));
    menu.append(button);
    if (activeAction === item.action && !button.disabled) button.focus();
  }
}
