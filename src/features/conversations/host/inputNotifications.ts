export interface InputNotificationTarget {
  sessionId: string;
  turnId: string;
  requestId: string;
  kind: "agent" | "ui";
}

/** Track live requests independently of which conversation the Webview shows. */
export class InputNotifications {
  private readonly requests = new Map<string, { target: InputNotificationTarget; lifetime: AbortController }>();
  private disposed = false;

  constructor(
    private readonly notify: (signal: AbortSignal) => PromiseLike<boolean>,
    private readonly open: (target: InputNotificationTarget) => Promise<void>
  ) {}

  private key(target: InputNotificationTarget): string {
    return JSON.stringify([target.sessionId, target.turnId, target.kind, target.requestId]);
  }

  isWaiting(target: InputNotificationTarget): boolean {
    return this.requests.get(this.key(target))?.lifetime.signal.aborted === false;
  }

  observe(target: InputNotificationTarget, waiting: boolean, notify = true): void {
    if (this.disposed) return;
    const key = this.key(target);
    const previous = this.requests.get(key);
    if (previous) {
      if (!waiting) previous.lifetime.abort();
      return;
    }
    const request = { target, lifetime: new AbortController() };
    this.requests.set(key, request);
    if (!waiting) {
      request.lifetime.abort();
      return;
    }
    // Silent requests still wait for a response and retain their identity across updates.
    if (!notify) return;
    // A toast must never block execution or propagate notification errors.
    void (async () => {
      if (await this.notify(request.lifetime.signal) && !request.lifetime.signal.aborted) {
        await this.open(target);
      }
    })().catch(() => undefined);
  }

  clearTurn(sessionId: string, turnId: string): void {
    for (const [key, { target, lifetime }] of this.requests) {
      if (target.sessionId === sessionId && target.turnId === turnId) {
        lifetime.abort();
        this.requests.delete(key);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const { lifetime } of this.requests.values()) lifetime.abort();
    this.requests.clear();
  }
}
