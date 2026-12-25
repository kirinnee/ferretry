import { describe, expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '../../../src/session/session-transport.ts';
import { SessionTransport } from '../../../src/session/session-transport.ts';
import { decodeFrame, FRAME_KINDS, SESSION_PROTOCOL_ID } from '../../../src/session/wire/index.ts';
import { settleUntil } from '../../../src/testing/settle.ts';
import {
  LEASE_ENDS,
  newDaemonIdentity,
  readyFrame,
  relayCrypto,
  ScriptedDaemon,
  settle,
  testDevice,
  testSessionId,
} from '../../support/relay.ts';

/**
 * A page's stream socket over a REAL sealed session. The socket says it is open only once the daemon ACCEPTED the
 * stream, and it ends carrying the close code the daemon sent: a caller decides to reconnect on that code, so a
 * `1008` (a refusal) must not read as a drop.
 */

const device = await testDevice('fy_dev_socket');

async function streamDaemon() {
  const identity = await newDaemonIdentity();
  let daemon: ScriptedDaemon | undefined;
  let deliver: ((frame: Uint8Array) => Promise<void>) | undefined;
  let accept: (() => Promise<void>) | undefined;
  let carrierClosed = false;
  let closeCarrier: ((code: number, reason: string) => void) | undefined;
  const sent: string[] = [];
  const dial = (events: CarrierSocketEvents) => {
    closeCarrier = (code, reason) => events.onClose(code, reason);
    const scripted = new ScriptedDaemon(identity, testSessionId(1));
    daemon = scripted;
    deliver = async frame => events.onBinary(frame);
    queueMicrotask(() => void deliver?.(readyFrame(testSessionId(1))));
    let queue = Promise.resolve();
    let keyed = false;
    return {
      send(bytes: Uint8Array) {
        const copy = Uint8Array.from(bytes);
        queue = queue.then(async () => {
          const decoded = decodeFrame(copy);
          if (!decoded.ok) return;
          if (decoded.frame.kind === FRAME_KINDS.handshake && !keyed) {
            keyed = true;
            await deliver?.(await scripted.answer(copy));
            return;
          }
          if (decoded.frame.kind !== FRAME_KINDS.data) return;
          const record = (await scripted.receive(copy)) as Record<string, unknown>;
          sent.push(String(record.t));
          if (record.t === 'stream') {
            accept = async () =>
              deliver?.(
                await scripted.record({
                  t: 'stream-opened',
                  protocol: SESSION_PROTOCOL_ID,
                  accessExpiresAt: LEASE_ENDS,
                }),
              );
          }
        });
      },
      sendText() {},
      close() {
        carrierClosed = true;
      },
    };
  };
  /** The page has asked for its stream: the real handshake before it takes a busy machine longer than a fixed count of turns. */
  const asked = () =>
    settleUntil(
      () => sent.includes('stream'),
      'the stream request',
      work => work(),
    );
  return {
    identity,
    dial,
    asked,
    /** Whether the session closed the carrier, and the sealed record kinds it sent before that. */
    carrier: () => ({ closed: carrierClosed, sent: [...sent] }),
    /** The daemon's `stream-opened`, delivered whether or not the session is still waiting for it. */
    acceptLate: async () => {
      await accept?.();
      await settle();
    },
    /** A text frame the daemon pushes down its stream. */
    push: async (text: string) => {
      await deliver?.(await (daemon as ScriptedDaemon).record({ t: 'data', text }));
      await settle();
    },
    accept: async () => {
      await asked();
      await accept?.();
      await settle();
    },
    refuse: async (status: number, body: string) => {
      await asked();
      await deliver?.(
        await (daemon as ScriptedDaemon).record({ t: 'stream-refused', protocol: SESSION_PROTOCOL_ID, status, body }),
      );
      await settle();
    },
    close: async (code: number, reason: string) => {
      await deliver?.(
        await (daemon as ScriptedDaemon).record({ t: 'stream-close', protocol: SESSION_PROTOCOL_ID, code, reason }),
      );
      await settle();
    },
    end: async (code: number, reason: string, sealed: boolean) => {
      if (sealed)
        await deliver?.(
          await (daemon as ScriptedDaemon).record({ t: 'session-end', protocol: SESSION_PROTOCOL_ID, code, reason }),
        );
      // Land the outer close before the delivered terminal record finishes decrypting.
      closeCarrier?.(sealed ? 4440 : code, sealed ? 'the session concluded' : reason);
      await settle();
    },
  };
}

describe('a stream socket over a sealed session', () => {
  for (const sealed of [true, false]) {
    for (const code of [4403, 4405, 4441, 4500]) {
      test(`R4-2 an open stream preserves ${sealed ? 'sealed' : 'raw carrier'} ${code} as ${sealed ? code : 1006}`, async () => {
        const daemon = await streamDaemon();
        const transport = new SessionTransport({
          crypto: relayCrypto,
          daemonId: daemon.identity.daemonId,
          device: device.claim,
          dial: daemon.dial,
        });
        const closes: [string, number | undefined][] = [];
        let opened = false;
        transport.socket('/v1/browsers/stream', {
          onOpen: () => {
            opened = true;
          },
          onFrame: () => {},
          onClose: (reason, code) => closes.push([reason, code]),
        });
        try {
          await daemon.accept();
          expect(opened).toBe(true);
          await daemon.end(code, 'authenticated terminal verdict', sealed);
          expect(closes).toEqual([
            [sealed ? 'authenticated terminal verdict' : 'the connection was lost', sealed ? code : 1006],
          ]);
        } finally {
          transport.close();
        }
      });
    }
  }
  test('D-87 preserves a sealed refusal status and parsed body for the shell, without interpreting the sentence', async () => {
    const daemon = await streamDaemon();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const closes: unknown[] = [];
    transport.socket('/v1/browsers/stream', { onFrame: () => {}, onClose: (...args) => closes.push(args) });
    await daemon.refuse(
      403,
      JSON.stringify({ code: 'grant_step_up_required', demand: { capability: 'browser', axis: 'use' } }),
    );
    expect(closes).toEqual([
      [
        'the daemon refused this stream: 403',
        undefined,
        {
          status: 403,
          body: { code: 'grant_step_up_required', demand: { capability: 'browser', axis: 'use' } },
        },
      ],
    ]);
    transport.close();
  });
  test('it opens when the daemon accepts the stream, not when the carrier connects', async () => {
    const daemon = await streamDaemon();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const seen: string[] = [];
    transport.socket('/v1/browsers/stream', {
      onOpen: () => seen.push('open'),
      onFrame: () => {},
      onClose: reason => seen.push(`close ${reason}`),
    });
    await settle();
    expect(seen).toEqual([]);
    await daemon.accept();
    expect(seen).toEqual(['open']);
  });

  test('it says how many bytes it has accepted that have not left, and none before it has a session', async () => {
    const daemon = await streamDaemon();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const socket = transport.socket('/v1/browsers/stream', { onFrame: () => {}, onClose: () => {} });
    expect(socket.queued?.()).toBe(0);
    await settle();
    await daemon.accept();
    expect(socket.queued?.()).toBe(0);
    socket.send(new Uint8Array(500));
    expect(socket.queued?.()).toBeGreaterThan(500);
    await settle();
    expect(socket.queued?.()).toBe(0);
  });

  test('it ends with the close code the daemon sent', async () => {
    const daemon = await streamDaemon();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const closes: [string, number | undefined][] = [];
    transport.socket('/v1/browsers/stream', {
      onFrame: () => {},
      onClose: (reason, code) => closes.push([reason, code]),
    });
    await daemon.accept();
    await daemon.close(1008, 'invalid browser input');
    expect(closes).toEqual([['invalid browser input', 1008]]);
  });
});

describe('a stream the rendezvous refuses for its session ceiling', () => {
  /** A carrier that refuses the stream before a byte of the session is carried: the rendezvous's `4429`. */
  const refusing = (reason: string) => {
    const dials: number[] = [];
    const dial = (events: CarrierSocketEvents) => {
      dials.push(dials.length + 1);
      queueMicrotask(() => events.onClose(4429, reason));
      return { send() {}, sendText() {}, close() {} };
    };
    return { dial, dials };
  };

  /** A refused stream ends the page's socket with the close code the session carried, so a ceiling never reads as a drop. */
  test('R567 the stream socket hands the page the 4429 code with its reason, and does not dial again', async () => {
    const reason = 'this daemon is carrying as many sessions as it allows';
    const carrier = refusing(reason);
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: (await newDaemonIdentity()).daemonId,
      device: device.claim,
      dial: carrier.dial,
    });
    const closes: [string, number | undefined][] = [];
    transport.socket('/v1/browsers/stream', { onFrame: () => {}, onClose: (why, code) => closes.push([why, code]) });
    await settle();
    expect(closes).toHaveLength(1);
    expect(closes[0]?.[0]).toContain(reason);
    expect(closes[0]?.[1]).toBe(4429);
    expect(carrier.dials).toEqual([1]);
  });
});

describe('a stream closed before the daemon accepts it', () => {
  const opening = async (how: 'transport' | 'page') => {
    const daemon = await streamDaemon();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const seen: string[] = [];
    const socket = transport.socket('/v1/browsers/stream', {
      onOpen: () => seen.push('open'),
      onFrame: frame => seen.push(`frame ${String(frame)}`),
      onClose: (reason, code) => seen.push(`close ${code ?? ''} ${reason}`),
    });
    // The `stream` record has left; the daemon has not answered it yet.
    await daemon.asked();
    await settle();
    if (how === 'transport') transport.close();
    else socket.close(1000, 'the viewer left');
    await settle();
    return { daemon, seen, socket };
  };

  for (const how of ['transport', 'page'] as const) {
    test(`R568 a stream closed by the ${how} during the handshake is closed after accept, answers nothing and holds no session`, async () => {
      const { daemon, seen, socket } = await opening(how);
      expect(daemon.carrier().sent).toContain('stream');
      // Closing ends the opening session at once, and the carrier with it.
      expect(daemon.carrier().closed).toBe(true);
      await daemon.acceptLate();
      await daemon.push('late');
      // Nothing opened, nothing was delivered, and the session refuses a frame.
      expect(seen.filter(line => line === 'open' || line.startsWith('frame'))).toEqual([]);
      expect(() => socket.send('x')).toThrow();
      expect(daemon.carrier().sent).not.toContain('data');
      expect(daemon.carrier().sent).not.toContain('renew');
    });
  }

  test('R568 the page is told once, with the code the close carried', async () => {
    const { seen } = await opening('transport');
    expect(seen.filter(line => line.startsWith('close'))).toEqual(['close 1000 the transport was closed']);
  });
});

describe('who owns a stream session', () => {
  /** The transport owns every stream it opened: closing it ends them too, and tells each page. */
  test('R568 closing the transport ends the stream sessions it opened, not only its request session', async () => {
    const daemon = await streamDaemon();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const closes: string[] = [];
    transport.socket('/v1/browsers/stream', { onFrame: () => {}, onClose: reason => closes.push(reason) });
    await daemon.accept();
    expect(closes).toEqual([]);
    transport.close();
    await settle();
    expect(closes).toHaveLength(1);
  });
});
