import { milliseconds } from '@ferretry/std';
import type { BusApi, BusPeer, ProcessState, SendableApi } from '../../../contract/bus/index.ts';
import type { Cancel, Clock } from '../../../contract/ports/clock.ts';
import type { OnDemandTimes } from './kinds.ts';
import type { RegisteredSupervisor } from './registry.ts';
import type { HostedSupervisor } from './supervisor.ts';

/** The states in which waiting for a start is over: it is up, or it is failing and the asker should not wait for the retry. */
const DECIDED: ReadonlySet<ProcessState> = new Set(['up', 'parked', 'restarting']);

/**
 * A HOSTED PROCESS THAT RUNS ONLY WHILE IT IS USED. The first call starts it and waits until it is up; once no call has been in
 * flight for `idleMs` it is stopped as an owner's stop is (drained, never counted as a crash), and the next call starts it again.
 * The caller keeps one peer and never learns of it, but for the time a start takes.
 *
 * A call never waits for a process that is failing: while it is being started again after a crash, or is parked, the call gets
 * the bus's closed or parked answer at once. Nor does it wait longer than `startMs` for a start. Events and streams do not
 * start it and do not keep it: a kind that needs them is not one that ends by itself.
 */
export class OnDemandHost implements RegisteredSupervisor {
  private inFlight = 0;
  private idle: Cancel | undefined;
  /** Until {@link allow}: nothing starts it before the boot is over. */
  private ended = true;
  private readonly waiting = new Set<() => void>();

  constructor(
    private readonly supervisor: Pick<HostedSupervisor, 'peer' | 'status' | 'start' | 'stop'>,
    private readonly clock: Clock,
    private readonly times: OnDemandTimes,
    /** Told when ending an idle process failed: nobody waits for that stop. */
    private readonly failed: (error: unknown) => void,
  ) {}

  status(): ReturnType<HostedSupervisor['status']> {
    return this.supervisor.status();
  }

  peer<Remote extends SendableApi<Remote>>(who: Parameters<HostedSupervisor['peer']>[0]): BusPeer<Remote> {
    const now = (): BusPeer<BusApi> => this.supervisor.peer<Remote>(who) as unknown as BusPeer<BusApi>;
    const peer: BusPeer<BusApi> = {
      call: async (id, method, body, ...rest) => {
        this.inFlight += 1;
        this.idle?.();
        try {
          await this.ready();
          return await now().call(id, method, body, ...rest);
        } finally {
          this.inFlight -= 1;
          this.rest();
        }
      },
      cancel: id => now().cancel(id),
      open: (topic, from, listener) => now().open(topic, from, listener),
      onEvent: (topic, listener) => now().onEvent(topic, listener),
    };
    return peer as unknown as BusPeer<Remote>;
  }

  /** The supervisor's state moved. */
  moved(state: ProcessState): void {
    if (DECIDED.has(state)) this.release();
    // Also after a start nobody asked for (the supervisor's own retry): a process no one uses does not stay.
    this.rest();
  }

  /** May be used (again): the plugin that owns it is serving. */
  allow(): void {
    this.ended = false;
  }

  /** Ends it, and starts it for nobody until {@link allow}: the daemon is stopping, or its owner no longer serves. */
  async stop(): Promise<void> {
    this.ended = true;
    this.idle?.();
    this.release();
    await this.supervisor.stop();
  }

  private release(): void {
    for (const go of [...this.waiting]) go();
  }

  /** Counts the idle time from now, if nothing is in flight and there is a process to end. */
  private rest(): void {
    this.idle?.();
    this.idle = undefined;
    if (this.inFlight > 0 || this.ended || this.supervisor.status().state !== 'up') return;
    this.idle = this.clock.after(milliseconds(this.times.idleMs), () => {
      this.idle = undefined;
      if (this.inFlight === 0 && !this.ended) void this.supervisor.stop().catch(this.failed);
    });
  }

  private async ready(): Promise<void> {
    if (this.ended || DECIDED.has(this.supervisor.status().state)) return;
    await new Promise<void>(resolve => {
      const over = (): void => {
        giveUp();
        this.waiting.delete(over);
        resolve();
      };
      const giveUp = this.clock.after(milliseconds(this.times.startMs), over);
      this.waiting.add(over);
      // A start that ends without ever being up (the owner stopped it meanwhile) is over too.
      void this.supervisor.start().then(() => {
        if (this.supervisor.status().state === 'stopped') over();
      }, over);
    });
  }
}
