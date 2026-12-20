import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { type ChildMessage, MAX_BODY_BYTES, type PluginChannel } from './channel.ts';

/** What the daemon asks a plugin's route, already stripped of every credential. */
export interface ProxyRequest {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface ProxyResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface RunningOptions {
  /** How long a new version may take to say `ready`. */
  readonly startMs: number;
  /** How long one request may take. */
  readonly requestMs: number;
  /** How long a stopping process may take to end before it is killed. */
  readonly stopMs: number;
  /** Lines of the plugin's output kept for `fy plugin logs`. */
  readonly logLines: number;
}

const DEFAULT_RUNNING: RunningOptions = { startMs: 10_000, requestMs: 30_000, stopMs: 3_000, logLines: 500 };

/**
 * ONE RUNNING VERSION of an added plugin: a channel, the requests in flight on it and the lines it printed. It answers
 * three questions: did it come up (`ready`), when did it end (`ended`) and what does it say to this request (`request`).
 * It never decides anything about the plugin's life: that is the supervisor's.
 */
export class RunningVersion {
  readonly #channel: PluginChannel;
  readonly #clock: Pick<Clock, 'after'>;
  readonly #options: RunningOptions;
  readonly #pending = new Map<number, (response: ProxyResponse | Error) => void>();
  readonly #log: string[] = [];
  #next = 1;
  #endedReason: string | undefined;
  readonly #started: Promise<void>;
  readonly ended: Promise<string>;

  constructor(channel: PluginChannel, clock: Pick<Clock, 'after'>, options: RunningOptions = DEFAULT_RUNNING) {
    this.#channel = channel;
    this.#clock = clock;
    this.#options = options;
    let readied: () => void = () => undefined;
    let failed: (error: Error) => void = () => undefined;
    this.#started = new Promise<void>((resolve, reject) => {
      readied = resolve;
      failed = reject;
    });
    // A start nobody awaits (a version that ends while another is switched in) must not be an unhandled rejection.
    this.#started.catch(() => undefined);
    let ended: (reason: string) => void = () => undefined;
    this.ended = new Promise<string>(resolve => {
      ended = resolve;
    });
    channel.listen({
      message: message => this.#heard(message, readied),
      closed: reason => {
        this.#endedReason = reason;
        failed(new Error(`the plugin ended before it was ready: ${reason}`));
        for (const settle of this.#pending.values()) settle(new Error(`the plugin ended: ${reason}`));
        this.#pending.clear();
        ended(reason);
      },
    });
  }

  #heard(message: ChildMessage, readied: () => void): void {
    if (message.t === 'ready') readied();
    else if (message.t === 'log') {
      this.#log.push(message.line);
      if (this.#log.length > this.#options.logLines) this.#log.splice(0, this.#log.length - this.#options.logLines);
    } else if (message.t === 'res') {
      const settle = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      settle?.({ status: message.status, headers: message.headers, body: message.body });
    }
  }

  /** Resolves when the plugin said `ready`; rejects when it ended first or took longer than `startMs`. */
  async ready(): Promise<void> {
    let cancel: Cancel = () => undefined;
    const timeout = new Promise<never>((_, reject) => {
      cancel = this.#clock.after(milliseconds(this.#options.startMs), () =>
        reject(new Error(`the plugin did not say ready within ${String(this.#options.startMs / 1000)} seconds`)),
      );
    });
    try {
      await Promise.race([this.#started, timeout]);
    } finally {
      cancel();
    }
  }

  get running(): boolean {
    return this.#endedReason === undefined;
  }

  get endedReason(): string | undefined {
    return this.#endedReason;
  }

  logs(): readonly string[] {
    return [...this.#log];
  }

  async request(request: ProxyRequest): Promise<ProxyResponse> {
    if (this.#endedReason !== undefined) throw new Error(`the plugin ended: ${this.#endedReason}`);
    const id = this.#next;
    this.#next += 1;
    let cancel: Cancel = () => undefined;
    const answer = new Promise<ProxyResponse>((resolve, reject) => {
      this.#pending.set(id, response => (response instanceof Error ? reject(response) : resolve(response)));
      cancel = this.#clock.after(milliseconds(this.#options.requestMs), () => {
        this.#pending.delete(id);
        reject(new Error(`the plugin did not answer within ${String(this.#options.requestMs / 1000)} seconds`));
      });
    });
    try {
      this.#channel.send({
        t: 'req',
        id,
        method: request.method,
        path: request.path,
        query: request.query,
        headers: { ...request.headers },
        ...(request.body === undefined ? {} : { body: request.body.slice(0, MAX_BODY_BYTES) }),
      });
      return await answer;
    } finally {
      cancel();
    }
  }

  /** Asks the plugin to finish and end; kills it when it has not ended by `stopMs`. Resolves when it has ended. */
  async stop(): Promise<void> {
    if (this.#endedReason === undefined) {
      this.#channel.send({ t: 'stop' });
      const cancel = this.#clock.after(milliseconds(this.#options.stopMs), () => this.#channel.close());
      await this.ended;
      cancel();
    }
  }

  /** Ends it at once (a failed start, a removal). */
  kill(): void {
    this.#channel.close();
  }
}
