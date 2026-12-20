import type { SocketListeners, TransportSocket } from '../../../src/client/transport.ts';
import type { SyncTransport, TimerPort, WakePort } from '../../../src/sync/resume.ts';

/** A clock a test turns by hand: one-shot timers that run when `advance` passes them. */
export class ManualTimers implements TimerPort {
  now = 0;
  readonly #timers = new Map<number, { at: number; run: () => void }>();
  #next = 0;

  after(ms: number, run: () => void): () => void {
    this.#next += 1;
    const id = this.#next;
    this.#timers.set(id, { at: this.now + ms, run });
    return () => this.#timers.delete(id);
  }

  get pending(): number {
    return this.#timers.size;
  }

  /** Move time forward, running every timer that comes due, in order (a timer may arm another). */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.#timers.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.#timers.delete(due[0]);
      this.now = due[1].at;
      due[1].run();
    }
    this.now = until;
  }
}

export class ManualWake implements WakePort {
  readonly listeners = new Set<() => void>();
  onWake(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  fire(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export interface FakeLink {
  readonly sent: string[];
  readonly closed: { code?: number; reason?: string }[];
  listeners: SocketListeners;
  open(): void;
  frame(value: unknown): void;
  drop(reason?: string, code?: number, refusal?: { status: number; body: unknown }): void;
}

/** A transport whose streams a test drives: every `socket` call is one link in `links`. */
export class FakeTransport implements SyncTransport {
  readonly links: FakeLink[] = [];
  readonly paths: string[] = [];

  socket(path: string, listeners: SocketListeners): TransportSocket {
    this.paths.push(path);
    const sent: string[] = [];
    const closed: { code?: number; reason?: string }[] = [];
    this.links.push({
      sent,
      closed,
      listeners,
      open: () => listeners.onOpen?.(),
      frame: value => listeners.onFrame(typeof value === 'string' ? value : JSON.stringify(value)),
      drop: (reason = 'dropped', code, refusal) => listeners.onClose(reason, code, refusal),
    });
    return {
      send: frame => sent.push(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)),
      close: (code, reason) =>
        closed.push({ ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) }),
    };
  }

  get last(): FakeLink {
    const link = this.links.at(-1);
    if (link === undefined) throw new Error('no link was dialled');
    return link;
  }
}
