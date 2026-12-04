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

async function openSession() {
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
    rtt: (_method, ms) => void rtts.push(ms),
  };
  const events: CarrierSocketEvents = {
    onText: () => undefined,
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
