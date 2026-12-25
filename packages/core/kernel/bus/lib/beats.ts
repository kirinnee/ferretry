import { milliseconds } from '@ferretry/std';
import {
  CRASH_BUDGET,
  type BusApi,
  type BusPeer,
  type CrashBudgetState,
  type KindHeartbeat,
  type SendableApi,
} from '../../contract/bus/index.ts';
import type { Cancel, Clock } from '../../contract/ports/clock.ts';
import { fail } from './answers.ts';

/**
 * THE BEAT, process side: a rising number every `heartbeatMs` (docs/process-bus.md "Limits"). `send` is told to DROP a
 * beat the transport cannot take (`full`): a process that cannot write is already late, and a held beat would only
 * arrive stale.
 */
export function startBeating(clock: Clock, beat: KindHeartbeat, send: (n: number) => void): Cancel {
  let n = 0;
  return clock.every(milliseconds(beat.heartbeatMs), () => {
    n += 1;
    send(n);
  });
}

/**
 * THE BEAT, host side. Every `heartbeatMs` it asks "did a NEW beat arrive since the last look?"; `missedBeats` looks
 * in a row without one and the process is dead (`onMissed`, the host ends it and counts a crash). A beat counts only
 * when its number rises, so a replayed or stuck number cannot keep a hung process alive. Any OTHER frame counts as one
 * (`heard`): a beat is dropped while other frames wait to go out, so a process with much to say sends none for seconds.
 */
export class BeatWatch {
  private last = 0;
  private seen = true;
  private missed = 0;
  private readonly cancel: Cancel;

  constructor(
    clock: Clock,
    beat: KindHeartbeat,
    private readonly onMissed: () => void,
  ) {
    this.cancel = clock.every(milliseconds(beat.heartbeatMs), () => {
      this.missed = this.seen ? 0 : this.missed + 1;
      this.seen = false;
      if (this.missed >= beat.missedBeats) {
        this.cancel();
        this.onMissed();
      }
    });
  }

  beat(n: number): void {
    if (n <= this.last) return;
    this.last = n;
    this.seen = true;
  }

  /** A frame that is not a beat arrived: the process is running and its pipe moves. */
  heard(): void {
    this.seen = true;
  }

  stop(): void {
    this.cancel();
  }
}

/**
 * THE CRASH BUDGET: `CRASH_BUDGET.crashes` crashes inside `windowMs` and the host PARKS it. Only a crash is
 * recorded (an exit nobody asked for, missed beats, `unwell`); a drain, idle stop or owner stop never calls `record`.
 * The host's supervisor owns one per process; `parked` is the signal to stop restarting.
 */
export class CrashBudget {
  private crashes: number[] = [];

  constructor(
    private readonly nowMs: () => number,
    private readonly budget: { readonly crashes: number; readonly windowMs: number } = CRASH_BUDGET,
  ) {}

  record(): CrashBudgetState {
    this.crashes.push(this.nowMs());
    return this.state();
  }

  state(): CrashBudgetState {
    const since = this.nowMs() - this.budget.windowMs;
    this.crashes = this.crashes.filter(at => at > since);
    return { crashes: this.crashes.length, of: this.budget.crashes, windowMs: this.budget.windowMs };
  }

  get parked(): boolean {
    return this.state().crashes >= this.budget.crashes;
  }

  /** The owner started it again: the slate is clean. */
  reset(): void {
    this.crashes = [];
  }
}

/** What every call to a PARKED process gets: `parked`, at once, never a wait (the types are the peer's own). */
export function parkedPeer<Remote extends SendableApi<Remote>>(): BusPeer<Remote> {
  const parked = fail('parked');
  const peer: BusPeer<BusApi> = {
    call: () => Promise.resolve(parked),
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: (_topic, _from, listener) => {
      listener({ kind: 'end', error: parked.error });
      return () => undefined;
    },
  };
  return peer as unknown as BusPeer<Remote>;
}
