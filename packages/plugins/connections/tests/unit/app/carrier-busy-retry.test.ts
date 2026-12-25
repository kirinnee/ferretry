/**
 * A link that says it is FULL (`4429`: too many sessions awaiting a credential) is dialled again on the same leg, after a
 * jittered wait, before the walk counts the leg as failed (`app/carriers/carrier-socket.ts`; protocol §14 asks for it and
 * §13 declared the gap). A scripted leg and an ordered clock: the retries and their waits are read, never waited for.
 */
import { describe, expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '@ferretry/app';
import type { RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { walkingDial, type LegFailure, type WalkObserver } from '../../../app/carriers/carrier-socket.ts';
import { BUSY_RETRIES_MAX, busyRetryDelayMs } from '../../../app/lib/keepalive-timing.ts';
import { OrderedClock } from '../../support/ordered-clock.ts';

const FULL = 'too many sessions are awaiting a credential';
/** Long enough that no test reaches it, and far above any retry wait, so a wait is told from the leg's deadline. */
const LEG_DEADLINE_MS = 3_600_000;
const waits = (clock: OrderedClock): number[] => clock.pendingDelays().filter(delay => delay < LEG_DEADLINE_MS);
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/** One socket the leg opens: it is refused `4429` before it carries anything, or carries a first frame (and may then close 4429). */
class Socket implements RelayCarrierSocket {
  onOpen: (() => void) | null = null;
  onText: ((text: string) => void) | null = null;
  onBinary: ((bytes: Uint8Array) => void) | null = null;
  onClose: ((code: number, reason: string) => void) | null = null;
  send(): void {}
  sendText(): void {}
  close(): void {}
  constructor(script: 'refused' | 'carries' | 'carries-then-full', says = FULL) {
    queueMicrotask(() => {
      if (script === 'refused') this.onClose?.(4429, says);
      else this.onText?.('fy-pong');
      if (script === 'carries-then-full') this.onClose?.(4429, says);
    });
  }
}

async function walk(options: {
  readonly script: (open: number) => 'refused' | 'carries' | 'carries-then-full';
  readonly stream?: true;
  readonly extra?: true;
  readonly says?: string;
  readonly random?: () => number;
}) {
  const clock = new OrderedClock();
  const opens: number[] = [];
  const failures: LegFailure[] = [];
  const closes: number[] = [];
  const observer: WalkObserver = {
    untried: () => undefined,
    failed: failure => void failures.push(failure),
    committed: () => undefined,
    exhausted: () => ({ code: 4400, reason: 'exhausted' }),
  };
  const events: CarrierSocketEvents = {
    onText: () => undefined,
    onBinary: () => undefined,
    onClose: code => void closes.push(code),
    ...(options.stream === true ? { stream: true as const } : {}),
    ...(options.extra === true ? { extra: true as const } : {}),
  };
  const dial = walkingDial(
    { after: clock.after, now: clock.now, random: options.random ?? (() => 0.5) },
    async function* () {
      yield {
        kind: 'leg' as const,
        leg: {
          method: { kind: 'direct' as const, daemonUrl: 'https://laptop.example.test' },
          deadlineMs: LEG_DEADLINE_MS,
          open: () => new Socket(options.script(opens.push(opens.length) - 1), options.says),
        },
      };
    },
    observer,
    { stale: () => undefined, pairingEnded: () => undefined, track: () => () => undefined },
  );
  const adapted = dial(events);
  /** Lets the walk run, then moves the clock past every wait it armed. */
  const settle = async (steps = 20): Promise<void> => {
    for (let step = 0; step < steps; step += 1) {
      await tick();
      clock.runTo(clock.at + 5_000);
    }
    await tick();
  };
  return { adapted, dial, clock, opens, failures, closes, settle, events };
}

describe('a link that says it is full is dialled again', () => {
  test('a refused leg is dialled again after a jittered wait, and carries; the walk never saw a failure', async () => {
    const w = await walk({ script: open => (open < 2 ? 'refused' : 'carries') });
    await tick();
    // The first refusal arms the first wait: 0.5 s, equal jitter, here the middle of 250-500 ms.
    expect(waits(w.clock)).toEqual([busyRetryDelayMs(0, 0.5)]);
    // One 5 s step per wait; the leg that carries has not yet had a ping go unanswered.
    await w.settle(2);
    expect(w.opens).toHaveLength(3);
    expect(w.failures).toEqual([]);
    expect(w.closes).toEqual([]);
  });

  test('the waits double from half a second to a cap, and the jitter keeps two tabs apart', () => {
    expect([0, 1, 2, 3, 4, 9].map(attempt => busyRetryDelayMs(attempt, 0))).toEqual([
      250, 500, 1_000, 2_000, 2_000, 2_000,
    ]);
    expect([0, 1, 2, 3, 4, 9].map(attempt => busyRetryDelayMs(attempt, 1))).toEqual([
      500, 1_000, 2_000, 4_000, 4_000, 4_000,
    ]);
    expect(busyRetryDelayMs(0, 0.1)).not.toBe(busyRetryDelayMs(0, 0.9));
  });

  test('the random number is the jitter: the same refusal waits less for 0 than for a number near 1', async () => {
    const low = await walk({ script: () => 'refused', random: () => 0 });
    const high = await walk({ script: () => 'refused', random: () => 0.999 });
    await tick();
    expect(waits(low.clock)).toEqual([250]);
    expect(waits(high.clock)).toEqual([500]);
  });

  test('a leg that stays full is tried BUSY_RETRIES_MAX more times, then fails with 4429 as it always did', async () => {
    const w = await walk({ script: () => 'refused' });
    await w.settle();
    expect(w.opens).toHaveLength(1 + BUSY_RETRIES_MAX);
    expect(w.failures.map(failure => failure.code)).toEqual([4429]);
    expect(w.closes).toEqual([4400]);
  });

  test('a live stream retries too, and after the tries the stream ends with 4429 itself, as before', async () => {
    const w = await walk({ script: () => 'refused', stream: true });
    await w.settle();
    expect(w.opens).toHaveLength(1 + BUSY_RETRIES_MAX);
    expect(w.closes).toEqual([4429]);
  });

  test('a stream the page can do without is dialled once: each refused dial counts for everybody', async () => {
    const w = await walk({ script: () => 'refused', stream: true, extra: true });
    await w.settle();
    expect(w.opens).toHaveLength(1);
    expect(w.closes).toEqual([4429]);
    const later = await walk({ script: () => 'carries-then-full', stream: true, extra: true });
    await later.settle();
    expect(later.adapted.onward?.()).toBeUndefined();
    expect(later.opens).toHaveLength(1);
  });

  test('every place of the machine taken is told at the first refusal: only a page that closes changes it', async () => {
    const says = 'session limit reached';
    for (const stream of [undefined, true] as const) {
      const w = await walk({ script: () => 'refused', says, ...(stream === undefined ? {} : { stream }) });
      await tick();
      expect(w.opens).toHaveLength(1);
      expect(w.closes).toHaveLength(1);
    }
    const late = await walk({ script: () => 'carries-then-full', says });
    await late.settle();
    late.adapted.onward?.()?.(late.events);
    await late.settle();
    expect(late.opens).toHaveLength(1);
  });

  test('a session refused after its first frame asks for the same leg again, not the next one', async () => {
    const w = await walk({ script: open => (open === 0 ? 'carries-then-full' : 'carries') });
    await w.settle();
    expect(w.closes).toEqual([4429]);
    const onward = w.adapted.onward?.();
    expect(onward).toBeDefined();
    // The fresh session opens the same leg after its wait.
    onward?.(w.events);
    await w.settle();
    expect(w.opens).toHaveLength(2);
    expect(w.failures).toEqual([]);
  });
});
