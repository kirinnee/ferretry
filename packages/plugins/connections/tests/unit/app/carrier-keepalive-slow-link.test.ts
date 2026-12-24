/**
 * The keepalive on a SLOW link (`app/carriers/carrier-socket.ts`, `app/lib/keepalive-timing.ts`): a socket whose pongs are
 * late but alive is kept, and a socket that is dead is still found within the cap. A scripted socket, and a clock that
 * runs timers in order of their absolute time (`OrderedClock`), so no test names the number of a deadline — it names a link.
 */
import { describe, expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '@ferretry/app';
import type { RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import {
  KEEPALIVE_DEADLINE_MS,
  KEEPALIVE_INTERVAL_MS,
  type ScopedSocket,
  walkingDial,
  type WalkObserver,
} from '../../../app/carriers/carrier-socket.ts';
import { KEEPALIVE_DEADLINE_CAP_MS } from '../../../app/lib/keepalive-timing.ts';
import { OrderedClock } from '../../support/ordered-clock.ts';

/** A socket whose pong for ping number n comes `pongDelays[n]` ms after it (none when that is `undefined`). */
class Link implements RelayCarrierSocket {
  onOpen: (() => void) | null = null;
  onText: ((text: string) => void) | null = null;
  onBinary: ((bytes: Uint8Array) => void) | null = null;
  onClose: ((code: number, reason: string) => void) | null = null;
  pings = 0;
  closedAt: number | undefined;
  closedWith: number | undefined;
  /** When the last pong arrived: a reliable, ordered stream delivers a later pong no earlier than an earlier one. */
  #lastArrival = 0;
  constructor(
    private readonly clock: OrderedClock,
    private readonly pongDelays: (ping: number) => number | undefined,
  ) {}
  send(): void {}
  sendText(text: string): void {
    if (text !== 'fy-ping') return;
    const delay = this.pongDelays(this.pings++);
    if (delay === undefined) return;
    const arrival = Math.max(this.clock.at + delay, this.#lastArrival);
    this.#lastArrival = arrival;
    this.clock.after(arrival - this.clock.at, () => this.closedAt === undefined && this.onText?.('fy-pong'));
  }
  close(code: number): void {
    this.closedAt ??= this.clock.at;
    this.closedWith ??= code;
  }
}

async function session(
  pongDelays: (ping: number) => number | undefined,
  knownRtt?: number | (() => number),
  /** The page's wall clock, read off the clock timers run on, when a test sets it apart from it. */
  wall?: (clock: OrderedClock) => () => number,
) {
  const clock = new OrderedClock();
  const link = new Link(clock, pongDelays);
  const closes: number[] = [];
  const observer: WalkObserver = {
    untried: () => undefined,
    failed: () => undefined,
    committed: () => undefined,
    exhausted: () => ({ code: 4400, reason: 'exhausted' }),
    ...(knownRtt === undefined ? {} : { knownRtt: typeof knownRtt === 'number' ? () => knownRtt : knownRtt }),
  };
  const held: ScopedSocket[] = [];
  const events: CarrierSocketEvents = {
    onText: () => undefined,
    onBinary: () => undefined,
    onClose: code => void closes.push(code),
  };
  const adapted = walkingDial(
    // `monotonic` is the clock timers run on; `now` is the wall clock, which the person's system may set back.
    wall === undefined ? clock : { after: clock.after, now: wall(clock), monotonic: clock.now },
    async function* () {
      yield {
        kind: 'leg' as const,
        leg: { method: { kind: 'webrtc' as const }, open: () => link, deadlineMs: 30_000 },
      };
    },
    observer,
    {
      stale: () => undefined,
      pairingEnded: () => undefined,
      track: socket => {
        held.push(socket);
        return () => undefined;
      },
    },
  )(events);
  await new Promise(resolve => setTimeout(resolve, 0));
  link.onText?.('fy-pong');
  adapted.accepted?.();
  return { clock, link, closes, held };
}

describe('the keepalive on a slow link', () => {
  test('a 2 s link whose pong is 3 s late is not closed', async () => {
    const { clock, link, closes } = await session(() => 3_000);
    clock.runTo(120_000);
    expect(link.closedAt).toBeUndefined();
    expect(closes).toEqual([]);
  });

  test('a 2 s link that loses a segment (one pong 8 s after its ping) is not closed once its median is known', async () => {
    // Three answers at 2 s make 2 s the median; the fourth pong is 8 s late, past the old 5 s deadline.
    const { clock, link, closes } = await session(ping => (ping === 3 ? 8_000 : 2_000));
    clock.runTo(120_000);
    expect(link.closedAt).toBeUndefined();
    expect(closes).toEqual([]);
  });

  test('asked for a sign of life because another session was lost, a 3 s link may take 5 s once', async () => {
    // Pings 0-2 are answered in 3 s; the one it is asked for out of turn takes 5 s.
    const { clock, link, closes, held } = await session(ping => (ping === 3 ? 5_000 : 3_000));
    clock.runTo(19_000);
    expect(link.pings).toBe(3);
    held[0]?.askForLife();
    expect(link.pings).toBe(4);
    clock.runTo(120_000);
    expect(link.closedAt).toBeUndefined();
    expect(closes).toEqual([]);
  });

  test('a link nobody has measured is closed at the old 5 s deadline: 10 s after the socket went quiet', async () => {
    const { clock, link, closes } = await session(() => undefined);
    clock.runTo(60_000);
    expect(link.closedAt).toBe(KEEPALIVE_INTERVAL_MS + KEEPALIVE_DEADLINE_MS);
    expect(link.closedWith).toBe(4408);
    expect(closes).toEqual([4408]);
  });

  test('a socket that dies on a 2 s link is found 4 x RTT + 2 s after its last unanswered ping', async () => {
    // Pings 0-2 are answered in 2 s; from ping 3 on the socket is dead.
    const { clock, link } = await session(ping => (ping < 3 ? 2_000 : undefined));
    clock.runTo(120_000);
    expect(link.closedAt).toBe(4 * KEEPALIVE_INTERVAL_MS + 4 * 2_000 + 2_000);
    expect(link.closedWith).toBe(4408);
  });

  test('a dead socket is found within the cap, however huge the round trips it was measured at', async () => {
    // A new session starts from the last round trip the machine had (an absurd 90 s) and never hears a pong.
    const { clock, link } = await session(() => undefined, 90_000);
    clock.runTo(300_000);
    expect(link.closedAt).toBe(KEEPALIVE_INTERVAL_MS + KEEPALIVE_DEADLINE_CAP_MS);
    expect(KEEPALIVE_DEADLINE_CAP_MS).toBe(20_000);
  });

  test('a later, longer deadline never pushes back a close already due: a silent socket closes at its first due time', async () => {
    // The machine is known at 60 s, so the first ping (t = 5 s) waits the 20 s cap: due at 25 s. Another lane then
    // records 4.25 s before the ping at t = 10 s, whose own wait is 19 s (due 29 s): it must not replace the one armed.
    let known = 60_000;
    const { clock, link } = await session(
      () => undefined,
      () => known,
    );
    clock.runTo(7_000);
    known = 4_250;
    clock.runTo(300_000);
    expect(link.closedAt).toBe(KEEPALIVE_INTERVAL_MS + KEEPALIVE_DEADLINE_CAP_MS);
    expect(link.closedWith).toBe(4408);
  });

  test('a session measured at huge round trips is still closed within the cap once the socket goes quiet', async () => {
    // Two answers at 30 s each (a ping every 5 s, so they overlap), then silence.
    const { clock, link } = await session(ping => (ping < 2 ? 30_000 : undefined), 30_000);
    clock.runTo(300_000);
    expect(link.closedAt).toBeDefined();
    // The last ping was sent at most one interval before the close was due, and waited at most the cap.
    const lastPing = link.pings * KEEPALIVE_INTERVAL_MS;
    expect(link.closedAt as number).toBeLessThanOrEqual(lastPing + KEEPALIVE_DEADLINE_CAP_MS);
  });

  test('a wall clock set back 10 s while a close is due does not move it later: the heartbeat reads the monotonic clock', async () => {
    // The machine is known at 60 s, so the first ping (t = 5 s) waits the 20 s cap: due at 25 s. The wall clock is then
    // set back 10 s; on it, the ping at t = 10 s falls due at wall 20 s — "earlier" than the 25 s armed — and would
    // replace the close with one at 30 s of real time.
    let setBack = 0;
    const { clock, link } = await session(
      () => undefined,
      60_000,
      clock => () => clock.at - setBack,
    );
    clock.runTo(7_000);
    setBack = 10_000;
    clock.runTo(300_000);
    expect(link.closedAt).toBe(KEEPALIVE_INTERVAL_MS + KEEPALIVE_DEADLINE_CAP_MS);
    expect(link.closedWith).toBe(4408);
  });
});

describe('a session first measures its link by its own handshake, not by a round trip taken over another link', () => {
  /** A session whose carrier's first frame arrives at `firstFrameAt` and which the daemon accepts at `acceptAt`. */
  async function slowHandshake(
    pongDelays: (ping: number) => number | undefined,
    knownRtt: number,
    firstFrameAt: number,
    acceptAt: number,
  ) {
    const clock = new OrderedClock();
    const link = new Link(clock, pongDelays);
    const observer: WalkObserver = {
      untried: () => undefined,
      failed: () => undefined,
      committed: () => undefined,
      exhausted: () => ({ code: 4400, reason: 'exhausted' }),
      knownRtt: () => knownRtt,
    };
    const adapted = walkingDial(
      clock,
      async function* () {
        yield {
          kind: 'leg' as const,
          leg: {
            method: { kind: 'direct' as const, daemonUrl: 'https://laptop.example.test' },
            open: () => link,
            deadlineMs: 15_000,
          },
        };
      },
      observer,
      { stale: () => undefined, pairingEnded: () => undefined, track: () => () => undefined },
    )({ onText: () => undefined, onBinary: () => undefined, onClose: () => undefined });
    await new Promise(resolve => setTimeout(resolve, 0));
    clock.runTo(firstFrameAt);
    link.onText?.('fy-pong');
    clock.runTo(acceptAt);
    adapted.accepted?.();
    return { clock, link };
  }

  test('profile B after a clean visit (5 ms remembered): a 9 s handshake keeps a pong delayed 6 s by one lost segment', async () => {
    // B: first frame at ~5 s, accepted at ~9 s. The first ping's pong takes 2 s + a 4 s loss hold; the rest take 2 s.
    const { clock, link } = await slowHandshake(ping => (ping === 0 ? 6_000 : 2_000), 5, 5_000, 9_000);
    clock.runTo(120_000);
    expect(link.closedAt).toBeUndefined();
  });

  test('a clean link that handshakes in 10 ms still closes a silent socket at the 5 s floor', async () => {
    const { clock, link } = await slowHandshake(() => undefined, 5, 5, 10);
    clock.runTo(60_000);
    expect(link.closedAt).toBe(5 + KEEPALIVE_INTERVAL_MS + KEEPALIVE_DEADLINE_MS);
  });

  test('a dead socket after a slow handshake is still found within the cap', async () => {
    const { clock, link } = await slowHandshake(() => undefined, 5, 5_000, 9_000);
    clock.runTo(300_000);
    expect(link.closedAt).toBe(5_000 + KEEPALIVE_INTERVAL_MS + KEEPALIVE_DEADLINE_CAP_MS);
  });
});
