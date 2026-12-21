export class PublicWebBusy extends Error {}

interface Waiting {
  readonly signal: AbortSignal;
  readonly resolve: (release: () => void) => void;
  readonly reject: (error: unknown) => void;
  readonly abort: () => void;
}

/** One gate per machine's publicWeb port. Only physical operation completion may return a permit. */
export class PublicWebAdmission {
  private active = 0;
  private readonly waiting: Waiting[] = [];

  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.active < 4) return Promise.resolve(this.take());
    if (this.waiting.length >= 16) return Promise.reject(new PublicWebBusy());
    return new Promise((resolve, reject) => {
      const entry: Waiting = {
        signal,
        resolve,
        reject,
        abort: () => {
          const at = this.waiting.indexOf(entry);
          if (at >= 0) this.waiting.splice(at, 1);
          signal.removeEventListener('abort', entry.abort);
          reject(signal.reason);
        },
      };
      this.waiting.push(entry);
      signal.addEventListener('abort', entry.abort, { once: true });
    });
  }

  private take(): () => void {
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const next = this.waiting.shift();
      if (next === undefined) return;
      next.signal.removeEventListener('abort', next.abort);
      next.resolve(this.take());
    };
  }
}
