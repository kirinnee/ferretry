/**
 * What a session reports for the live connection stats (`app/carriers/carrier-socket.ts`): every `fy-ping` it sends, and
 * the bytes it carries in and out — only once the daemon accepted it, and never into the carrier's own path.
 */
import { expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '@ferretry/app';
import type { RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import {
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
  send(): void {}
  sendText(): void {}
  close(): void {}
}

async function openSession(observed: Partial<WalkObserver>) {
  const held: ScopedSocket[] = [];
  const clock = { at: 0 };
  const armed: { delay: number; run: () => void; ran: boolean }[] = [];
  const socket = new Socket();
  const observer: WalkObserver = {
    untried: () => undefined,
    failed: () => undefined,
    committed: () => undefined,
    exhausted: () => ({ code: 4400, reason: 'exhausted' }),
    ...observed,
  };
  const events: CarrierSocketEvents = { onText: () => undefined, onBinary: () => undefined, onClose: () => undefined };
  const dial = walkingDial(
    { after: (delay, run) => void armed.push({ delay, run, ran: false }), now: () => clock.at },
    async function* () {
      yield {
        kind: 'leg' as const,
        leg: {
          method: { kind: 'tunnel' as const, tunnelUrl: 'https://t.example' },
          open: () => socket,
          deadlineMs: 30_000,
        },
      };
    },
    observer,
    { stale: () => undefined, pairingEnded: () => undefined, track: s => (held.push(s), () => undefined) },
  );
  const adapted = dial(events);
  await new Promise(resolve => setTimeout(resolve, 0));
  return { socket, adapted, armed, accept: () => adapted.accepted?.() };
}

test('a session reports bytes in and out, text by its UTF-8 size, once it is accepted — not before', async () => {
  const carried: string[] = [];
  const { socket, adapted, accept } = await openSession({
    carried: (method, direction, bytes) => void carried.push(`${method.kind} ${direction} ${String(bytes)}`),
  });
  // The first inbound frame carries the leg; the handshake is not the session's traffic yet.
  socket.onBinary?.(new Uint8Array(7));
  adapted.send?.(new Uint8Array(3));
  expect(carried).toEqual([]);
  accept();
  socket.onBinary?.(new Uint8Array(40));
  socket.onText?.('héllo');
  adapted.send?.(new Uint8Array(9));
  adapted.sendText?.('日本');
  expect(carried).toEqual(['tunnel in 40', 'tunnel in 6', 'tunnel out 9', 'tunnel out 6']);
});

test('every ping the session sends is reported, so an unanswered one can be counted as missed', async () => {
  const pings: string[] = [];
  const { socket, armed, accept } = await openSession({ pinged: method => void pings.push(method.kind) });
  // The first inbound frame carries the leg, which starts the keepalive.
  socket.onText?.('fy-pong');
  accept();
  const tick = armed.find(item => item.delay === KEEPALIVE_INTERVAL_MS && !item.ran);
  if (tick === undefined) throw new Error('no keepalive armed');
  tick.ran = true;
  tick.run();
  expect(pings).toEqual(['tunnel']);
});

test('a failing stats reader never reaches the session', async () => {
  const { socket, adapted, accept } = await openSession({
    carried: () => {
      throw new Error('reader failed');
    },
  });
  accept();
  expect(() => socket.onBinary?.(new Uint8Array(1))).not.toThrow();
  expect(() => adapted.send?.(new Uint8Array(1))).not.toThrow();
});
