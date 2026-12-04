/**
 * The round trip the link-quality signal is fed (`app/carriers/carrier-socket.ts`): the time from a `fy-ping` this side sent
 * to the `fy-pong` that answers it. A ping with no pong is a drop, never a long round trip.
 */
import { expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '@ferretry/app';
import type { RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import {
  KEEPALIVE_DEADLINE_MS,
  KEEPALIVE_INTERVAL_MS,
  type ScopedSocket,
  walkingDial,
  type WalkObserver,
} from '../../../app/carriers/carrier-socket.ts';

class Socket implements RelayCarrierSocket {
  onOpen: (() => void) | null = null;
  onText: ((text: string) => void) | null = null;
  onBinary: ((bytes: Uint8Array) => void) | null = null;
  onClose: ((code: number, reason: string) => void) | null = null;
  readonly texts: string[] = [];
  send(): void {}
  sendText(text: string): void {
    this.texts.push(text);
  }
  close(): void {}
}

async function openSession(overrides: { rtt?: (ms: number) => void; onText?: (text: string) => void } = {}) {
  const held: ScopedSocket[] = [];
  const clock = { at: 0 };
  const armed: { delay: number; run: () => void; ran: boolean }[] = [];
  const socket = new Socket();
  const rtts: number[] = [];
  const closes: number[] = [];
  const observer: WalkObserver = {
    untried: () => undefined,
    failed: () => undefined,
    committed: () => undefined,
    exhausted: () => ({ code: 4400, reason: 'exhausted' }),
    rtt: (_method, ms) => {
      rtts.push(ms);
      overrides.rtt?.(ms);
    },
  };
  const events: CarrierSocketEvents = {
    onText: text => overrides.onText?.(text),
    onBinary: () => undefined,
    onClose: code => void closes.push(code),
  };
  const dial = walkingDial(
    { after: (delay, run) => void armed.push({ delay, run, ran: false }), now: () => clock.at },
    async function* () {
      yield {
        kind: 'leg' as const,
        leg: { method: { kind: 'webrtc' as const }, open: () => socket, deadlineMs: 30_000 },
      };
    },
    observer,
    { stale: () => undefined, pairingEnded: () => undefined, track: s => (held.push(s), () => undefined) },
  );
  const adapted = dial(events);
  await new Promise(resolve => setTimeout(resolve, 0));
  socket.onText?.('fy-pong');
  adapted.accepted?.();
  // The first frame is not an answer to a ping of ours.
  rtts.length = 0;
  const fire = (delay: number, which: 'newest' | 'oldest'): void => {
    const ordered = which === 'newest' ? [...armed].reverse() : armed;
    const entry = ordered.find(item => item.delay === delay && !item.ran);
    if (entry === undefined) throw new Error(`no armed ${String(delay)} ms timer`);
    entry.ran = true;
    entry.run();
  };
  return { socket, clock, rtts, closes, fire };
}

test('an answered ping reports its round trip in ms', async () => {
  const { socket, clock, rtts, fire } = await openSession();
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  expect(socket.texts.at(-1)).toBe('fy-ping');
  clock.at += 1_800;
  socket.onText?.('fy-pong');
  expect(rtts).toEqual([1_800]);
});

test('a ping with no pong reports no round trip: it is a drop, and the socket closes 4408', async () => {
  const { socket, clock, rtts, closes, fire } = await openSession();
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  expect(socket.texts.at(-1)).toBe('fy-ping');
  clock.at += KEEPALIVE_DEADLINE_MS;
  fire(KEEPALIVE_DEADLINE_MS, 'oldest');
  expect(rtts).toEqual([]);
  expect(closes).toEqual([4408]);
});

test('other traffic after a ping proves life but is not a round trip', async () => {
  const { socket, clock, rtts, fire } = await openSession();
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  clock.at += 400;
  socket.onBinary?.(new Uint8Array([1]));
  expect(rtts).toEqual([]);
});

test('overlapping pings are matched oldest-first: each pong is the round trip of the oldest ping unanswered', async () => {
  const { socket, clock, rtts, fire } = await openSession();
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  // The first ping is still unanswered when the next one goes out.
  clock.at = 2 * KEEPALIVE_INTERVAL_MS + 100;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  expect(socket.texts.filter(text => text === 'fy-ping')).toHaveLength(2);
  clock.at += 100;
  socket.onText?.('fy-pong');
  clock.at += 50;
  socket.onText?.('fy-pong');
  // ping 1 left at 5000, ping 2 at 10100; the pongs came at 10200 and 10250.
  expect(rtts).toEqual([5_200, 150]);
});

test('a link slower than the ping interval still measures: every ping answered, always another ping out', async () => {
  const RTT = 6_000;
  const { socket, clock, rtts, closes, fire } = await openSession();
  // Five-second cadence, six-second round trip: each pong lands after the next ping has gone out, for as long as it lasts.
  const events = Array.from({ length: 6 }, (_, k) => k + 1).flatMap(tick => [
    { at: tick * KEEPALIVE_INTERVAL_MS, kind: 'ping' as const },
    { at: tick * KEEPALIVE_INTERVAL_MS + RTT, kind: 'pong' as const },
  ]);
  events.sort((a, b) => a.at - b.at || (a.kind === 'ping' ? -1 : 1));
  for (const event of events) {
    clock.at = event.at;
    if (event.kind === 'ping') fire(KEEPALIVE_INTERVAL_MS, 'newest');
    else socket.onText?.('fy-pong');
  }
  expect(socket.texts.filter(text => text === 'fy-ping')).toHaveLength(6);
  expect(rtts).toEqual([RTT, RTT, RTT, RTT, RTT, RTT]);
  expect(closes).toEqual([]);
});

test('a pong for a ping given up on is read and never measured', async () => {
  const { socket, clock, rtts, fire } = await openSession();
  // Nine pings with no pong at all: the queue holds eight, so the oldest is given up.
  for (let tick = 1; tick <= 9; tick += 1) {
    clock.at = tick * KEEPALIVE_INTERVAL_MS;
    fire(KEEPALIVE_INTERVAL_MS, 'newest');
  }
  // The pongs answer pings 1..9 in order: ping 1's is skipped, and every other keeps its own ping's time.
  clock.at = 9 * KEEPALIVE_INTERVAL_MS + 100;
  for (let pong = 1; pong <= 9; pong += 1) socket.onText?.('fy-pong');
  expect(rtts).toEqual(
    [2, 3, 4, 5, 6, 7, 8, 9].map(ping => 9 * KEEPALIVE_INTERVAL_MS + 100 - ping * KEEPALIVE_INTERVAL_MS),
  );
});

test('a ping sent after an overlap measures its own pong', async () => {
  const { socket, clock, rtts, fire } = await openSession();
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  clock.at += 100;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  clock.at += 100;
  socket.onText?.('fy-pong');
  socket.onText?.('fy-pong');
  rtts.length = 0;
  clock.at += 5_000;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  clock.at += 120;
  socket.onText?.('fy-pong');
  expect(rtts).toEqual([120]);
});

test('an observer that throws never touches the socket: the pong is delivered and the carrier lives', async () => {
  const delivered: string[] = [];
  const { socket, clock, closes, fire } = await openSession({
    rtt: () => {
      throw new Error('observer broke');
    },
    onText: text => void delivered.push(text),
  });
  delivered.length = 0;
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  clock.at += 200;
  socket.onText?.('fy-pong');
  expect(delivered).toEqual(['fy-pong']);
  // The pong cancelled the deadline: running it now must find nothing armed to close the carrier.
  clock.at += KEEPALIVE_DEADLINE_MS;
  fire(KEEPALIVE_DEADLINE_MS, 'oldest');
  expect(closes).toEqual([]);
});

test('the observer runs after the frame is delivered', async () => {
  const order: string[] = [];
  const { socket, clock, fire } = await openSession({
    rtt: () => void order.push('rtt'),
    onText: () => void order.push('frame'),
  });
  order.length = 0;
  clock.at = KEEPALIVE_INTERVAL_MS;
  fire(KEEPALIVE_INTERVAL_MS, 'newest');
  clock.at += 50;
  socket.onText?.('fy-pong');
  expect(order).toEqual(['frame', 'rtt']);
});
