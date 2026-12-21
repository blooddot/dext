import { randomUUID } from "node:crypto";
import * as vscode from "vscode";

interface PendingNotice {
  resolve: (open: boolean) => void;
  closeWorkbench?: () => void;
}

/** Keep each pending notice on one surface as the user shows or hides the sidebar. */
export class InputNotificationPresenter {
  static readonly openCommand = "dext.openInputNotification";
  private readonly pending = new Map<string, PendingNotice>();

  constructor(
    private readonly sidebarVisible: () => boolean,
    private readonly showInSidebar: (ids: string[]) => void
  ) {}

  async notify(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const id = randomUUID();
    const action = new Promise<boolean>((resolve) => this.pending.set(id, { resolve }));
    const dismiss = () => this.respond(id, false);
    signal.addEventListener("abort", dismiss, { once: true });
    try {
      this.refresh();
      return await action;
    } finally {
      signal.removeEventListener("abort", dismiss);
    }
  }

  respond(id: string, open: boolean): void {
    const notice = this.pending.get(id);
    if (!notice) return;
    this.pending.delete(id);
    notice.closeWorkbench?.();
    notice.resolve(open);
    if (this.sidebarVisible()) this.showInSidebar([...this.pending.keys()]);
  }

  refresh(): void {
    if (this.sidebarVisible()) {
      for (const notice of this.pending.values()) {
        notice.closeWorkbench?.();
        delete notice.closeWorkbench;
      }
      this.showInSidebar([...this.pending.keys()]);
      return;
    }
    for (const [id, notice] of this.pending) {
      if (!notice.closeWorkbench) this.showInWorkbench(id, notice);
    }
  }

  private showInWorkbench(id: string, notice: PendingNotice): void {
    // A progress notification can be closed individually when its question is
    // answered or the sidebar takes over, even if the user never clicks it.
    const closed = new Promise<void>((resolve) => { notice.closeWorkbench = resolve; });
    const close = notice.closeWorkbench;
    const dismiss = () => { if (notice.closeWorkbench === close) this.respond(id, false); };
    const args = encodeURIComponent(JSON.stringify([id]));
    void Promise.resolve(vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, cancellable: true,
      title: `Dext: AI needs your response. [View question](command:${InputNotificationPresenter.openCommand}?${args})`
    }, async (_progress, token) => {
      const subscription = token.onCancellationRequested(dismiss);
      try { await closed; } finally { subscription.dispose(); }
    })).catch(dismiss);
  }
}
