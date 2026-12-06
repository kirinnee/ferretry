/**
 * A pong the daemon could not write. Bun's `ServerWebSocket.send` answers 0 for a DROPPED message (the connection is
 * closed or holds more than `backpressureLimit` bytes) and -1 for one QUEUED under backpressure, which is still delivered
 * (https://bun.com/docs/runtime/http/websockets#backpressure). A client pairs each pong with its oldest unanswered ping, so
 * a dropped pong would leave every later round trip measured against an older ping for as long as the socket lived: the
 * daemon closes the socket on a drop, and the client's next session starts with an empty queue. Driven clock throughout.
 */
import { describe, expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '@ferretry/app';
import type { CarrierKey, SessionLayer, SocketDownstream } from '@ferretry/kernel/contract';
import { HEARTBEAT_REQUEST, HEARTBEAT_RESPONSE, SESSION_CLOSE_CODES } from '@ferretry/kernel/wire';
import type { RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import {
  KEEPALIVE_INTERVAL_MS,
  type ScopedSocket,
  walkingDial,
  type WalkObserver,
} from '../../../app/carriers/carrier-socket.ts';
import { DirectSession } from '../../../daemon/lib/relay/direct-carrier.ts';
import { FakeSessions } from '../../support/sessions.ts';

const DAEMON_ID = 'fy_daemon_' + 'a'.repeat(43);
const RTT = 100;

/** What a session's socket write answers, in order; once spent, the bytes written (a normal send). */
type Write = 'sent' | 'dropped' | 'backpressure';

/** One daemon-side session on a socket whose pong writes follow `writes`. */
function daemonSession(carrier: 'direct' | 'tunnel', writes: Write[]) {
  const layer = new FakeSessions();
  const closes: { code: number; reason: string }[] = [];
  const pongs: string[] = [];
  let nextId = 0;
  const downstream: SocketDownstream = {
    send: frame => {
      if (frame === HEARTBEAT_RESPONSE) {
        const next = writes.shift() ?? 'sent';
        if (next === 'dropped') return 0;
        pongs.push(frame);
        return next === 'backpressure' ? -1 : frame.length;
      }
      return typeof frame === 'string' ? frame.length : frame.byteLength;
    },
    close: (code, reason) => void closes.push({ code, reason }),
    bufferedBytes: () => 0,
  };
  const session = new DirectSession(
    {
      identity: { daemonId: DAEMON_ID },
      clock: { now: () => 0 },
      scheduler: { after: () => ({ cancel: () => undefined }) },
      randomBytes: (n: number) => new Uint8Array(n).fill(++nextId),
      sessions: (): SessionLayer => layer,
      openSession: (sessions, key, peer) => sessions.open(key, peer),
    },
    carrier as CarrierKey,
    '198.51.100.2',
    downstream,
    () => undefined,
  );
  return { session, closes, pongs };
}

/** The browser's walking dial on a socket that talks to a daemon session through a link with a fixed round trip. */
async function clientOver(carrier: 'direct' | 'tunnel', writes: Write[]) {
  const daemon = daemonSession(carrier, writes);
  await daemon.session.open();
  const clock = { at: 0 };
  const armed: { delay: number; run: () => void; ran: boolean }[] = [];
  const rtts: number[] = [];
  const closes: number[] = [];
  const socket: RelayCarrierSocket & { replies: (() => void)[] } = {
    onOpen: null,
    onText: null,
    onBinary: null,
    onClose: null,
    replies: [],
    send: () => undefined,
    sendText: text => {
      // A ping reaches the daemon at once; what the daemon writes back reaches the browser one round trip later.
      const before = daemon.pongs.length;
      const closedBefore = daemon.closes.length;
      daemon.session.fromClient(text);
      if (daemon.pongs.length > before) socket.replies.push(() => socket.onText?.(HEARTBEAT_RESPONSE));
      if (daemon.closes.length > closedBefore) {
        const { code, reason } = daemon.closes[closedBefore]!;
        socket.onClose?.(code, reason);
      }
    },
    close: () => undefined,
  };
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
  const held: ScopedSocket[] = [];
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
  socket.onText?.(HEARTBEAT_RESPONSE);
  adapted.accepted?.();
  // The first frame is not an answer to a ping of ours.
  rtts.length = 0;
  /** One keepalive tick: the browser pings, and every pong the daemon wrote lands a round trip later. */
  const tick = (): void => {
    clock.at += KEEPALIVE_INTERVAL_MS;
    const entry = [...armed].reverse().find(item => item.delay === KEEPALIVE_INTERVAL_MS && !item.ran);
    if (entry === undefined) throw new Error('no armed keepalive timer');
    entry.ran = true;
    entry.run();
    clock.at += RTT;
    for (const reply of socket.replies.splice(0)) reply();
  };
  return { daemon, rtts, closes, tick };
}

describe('a pong the daemon could not write', () => {
  for (const carrier of ['direct', 'tunnel'] as const) {
    test(`${carrier}: a dropped pong closes the socket, and the reconnect measures honestly`, async () => {
      // One drop, then the link is perfectly healthy at 100 ms.
      const first = await clientOver(carrier, ['dropped']);
      first.tick();
      expect(first.daemon.closes).toEqual([{ code: SESSION_CLOSE_CODES.relayInternal, reason: expect.any(String) }]);
      expect(first.closes).toEqual([SESSION_CLOSE_CODES.relayInternal]);
      expect(first.rtts).toEqual([]);

      // The client reconnects: a fresh session, an empty queue. Thirty pings later every sample is still 100 ms.
      const second = await clientOver(carrier, []);
      for (let n = 0; n < 30; n += 1) second.tick();
      expect(second.rtts).toEqual(Array.from({ length: 30 }, () => RTT));
      expect(second.daemon.closes).toEqual([]);
    });
  }

  test('a pong queued under backpressure (-1) is still delivered, so the socket stays open and the sample is honest', async () => {
    const h = await clientOver('direct', ['backpressure', 'backpressure', 'sent']);
    for (let n = 0; n < 3; n += 1) h.tick();
    expect(h.daemon.closes).toEqual([]);
    expect(h.closes).toEqual([]);
    expect(h.rtts).toEqual([RTT, RTT, RTT]);
  });

  test('a socket the transport already closed (no answer at all) is not closed twice', () => {
    const closes: unknown[] = [];
    const layer = new FakeSessions();
    const session = new DirectSession(
      {
        identity: { daemonId: DAEMON_ID },
        clock: { now: () => 0 },
        scheduler: { after: () => ({ cancel: () => undefined }) },
        randomBytes: (n: number) => new Uint8Array(n).fill(1),
        sessions: (): SessionLayer => layer,
        openSession: (sessions, key, peer) => sessions.open(key, peer),
      },
      'direct' as CarrierKey,
      undefined,
      { send: () => undefined, close: (code, reason) => void closes.push({ code, reason }), bufferedBytes: () => 0 },
      () => undefined,
    );
    session.fromClient(HEARTBEAT_REQUEST);
    expect(closes).toEqual([]);
  });
});
