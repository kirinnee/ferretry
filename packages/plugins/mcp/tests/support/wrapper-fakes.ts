import type { McpWrapperCommand, McpWrapperEvent } from '../../contract/index.ts';
import type { WrapperLauncher, WrapperProcess } from '../../daemon/lib/wrapper/lane.ts';
import type { WrapperClock } from '../../daemon/lib/wrapper/proxy.ts';

/** A clock the test moves: timers fire, in order, only when `advance` passes them. */
export class FakeClock implements WrapperClock {
  private now = 1_000_000;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  private next = 0;

  nowMs(): number {
    return this.now;
  }

  after(delayMs: number, fn: () => void): () => void {
    const id = this.next++;
    this.timers.set(id, { at: this.now + delayMs, fn });
    return () => void this.timers.delete(id);
  }

  pending(): number {
    return this.timers.size;
  }

  /** Moves time forward, firing every timer that falls due on the way (a timer set by a timer is fired too). */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.timers.delete(due[0]);
      this.now = Math.max(this.now, due[1].at);
      due[1].fn();
      await settle();
    }
    this.now = end;
    await settle();
  }
}

/** Lets promise chains that are already resolvable finish. */
export const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
};

/** One fake wrapper process: it records what it was sent and lets the test say what it did. */
export class FakeWrapperProcess implements WrapperProcess {
  readonly sent: McpWrapperCommand[] = [];
  killed = 0;
  /** `true`: a kill does not end the process; the test ends it (`crash`) when it wants. */
  holdKill = false;
  private finish!: (code: number | null) => void;
  readonly exited = new Promise<number | null>(resolve => (this.finish = resolve));

  constructor(readonly emit: (event: McpWrapperEvent) => void) {}

  send(command: McpWrapperCommand): void {
    this.sent.push(command);
  }

  kill(): void {
    this.killed += 1;
    if (!this.holdKill) this.finish(null);
  }

  /** The process ends by itself. */
  crash(code: number | null = 1): void {
    this.finish(code);
  }

  ofType<T extends McpWrapperCommand['type']>(type: T): Extract<McpWrapperCommand, { type: T }>[] {
    return this.sent.filter((command): command is Extract<McpWrapperCommand, { type: T }> => command.type === type);
  }
}

/** Starts fake processes. `autoReady` answers each `configure` with `ready` on the port it was asked for (or `portFor`). */
export class FakeLauncher implements WrapperLauncher {
  readonly processes: FakeWrapperProcess[] = [];
  failWith: Error | undefined;
  autoReady = true;
  private nextPort = 41_000;

  start(onEvent: (event: McpWrapperEvent) => void): WrapperProcess {
    if (this.failWith !== undefined) throw this.failWith;
    const process = new FakeWrapperProcess(onEvent);
    const send = process.send.bind(process);
    process.send = command => {
      send(command);
      if (command.type === 'configure' && this.autoReady)
        queueMicrotask(() => onEvent({ type: 'ready', port: command.port === 0 ? this.nextPort++ : command.port }));
    };
    this.processes.push(process);
    return process;
  }
}
