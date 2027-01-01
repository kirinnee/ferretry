import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import type { CarrierSocketEvents } from '../../../src/session/session-transport.ts';
import { SessionTransport } from '../../../src/session/session-transport.ts';
import { decodeFrame, FRAME_KINDS, MAX_PLAINTEXT_BYTES, SESSION_PROTOCOL_ID } from '../../../src/session/wire/index.ts';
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
import { CORE, inventoryOf, surface } from '../client/fixtures.ts';

/**
 * The generated client over a REAL sealed session: real handshake, real seal, real device proof. A scripted daemon
 * answers each request record, so the test proves the shell's whole path — guard, transport, session — end to end.
 */

const device = await testDevice('fy_dev_transport');
const board = surface('board', { routes: ['GET /v1/board'] });
const compiled = [...CORE, board];

type Answer = (record: { method: string; path: string }) => { status: number; body: unknown };

async function scriptedDaemon(
  answer: Answer,
  options: {
    readonly spoof?: boolean;
    readonly closes?: readonly number[];
    /** The first session answers nothing, and is cut once it holds this many requests. */
    readonly cutHolding?: number;
  } = {},
) {
  const identity = await newDaemonIdentity();
  const seen: string[] = [];
  /** Each request's `presence` mark, in arrival order: `true` or `undefined`. */
  const presences: unknown[] = [];
  let dials = 0;
  let requests = 0;
  const dial = (events: CarrierSocketEvents) => {
    dials += 1;
    // Two sessions may be dialled in one turn: each keeps its own id.
    const sessionId = testSessionId(dials);
    const daemon = new ScriptedDaemon(identity, sessionId);
    let queue = Promise.resolve();
    const deliver = async (frame: Uint8Array) => events.onBinary(frame);
    // The rendezvous (or the daemon on a direct carrier) says the session is ready.
    queueMicrotask(() => void deliver(readyFrame(sessionId)));
    let keyed = false;
    return {
      send(bytes: Uint8Array) {
        const copy = Uint8Array.from(bytes);
        queue = queue.then(async () => {
          const decoded = decodeFrame(copy);
          if (!decoded.ok) return;
          if (decoded.frame.kind === FRAME_KINDS.handshake && !keyed) {
            keyed = true;
            await deliver(options.spoof === true ? await daemon.spoof(copy) : await daemon.answer(copy));
            return;
          }
          if (decoded.frame.kind !== FRAME_KINDS.data) return;
          const record = (await daemon.receive(copy)) as Record<string, unknown>;
          if (record.t === 'auth') {
            seen.push(`auth ${String(record.deviceId)} proved=${await daemon.proves(record, device.publicKey)}`);
            await deliver(
              await daemon.record({ t: 'authenticated', protocol: SESSION_PROTOCOL_ID, accessExpiresAt: LEASE_ENDS }),
            );
            return;
          }
          if (record.t === 'req') {
            const request = { method: String(record.method), path: String(record.path) };
            seen.push(`${request.method} ${request.path}`);
            presences.push(record.presence);
            if (requests < (options.cutHolding ?? 0)) {
              requests += 1;
              if (requests === options.cutHolding) events.onClose(1006, 'the link was cut');
              return;
            }
            const code = options.closes?.[requests++];
            if (code !== undefined) {
              if (code >= 4000)
                await deliver(
                  await daemon.record({
                    t: 'session-end',
                    protocol: SESSION_PROTOCOL_ID,
                    code,
                    reason: 'the session ended',
                  }),
                );
              events.onClose(code >= 4000 ? 4440 : code, 'the session ended');
              return;
            }
            const { status, body } = answer(request);
            await deliver(
              await daemon.record({ t: 'res', id: record.id, status, headers: {}, body: JSON.stringify(body) }),
            );
          }
        });
      },
      sendText() {},
      close() {},
    };
  };
  return { identity, dial, seen, presences, dials: () => dials };
}

describe('the generated client over a sealed session', () => {
  test('bootstraps, proves the device and carries a guarded call', async () => {
    const daemon = await scriptedDaemon(({ path }) => {
      if (path === '/v1/plugins') return { status: 200, body: inventoryOf(compiled) };
      if (path === '/v1/health') return { status: 200, body: { protocol: 1, version: '5.0.0' } };
      if (path === '/v1/board') return { status: 200, body: { cards: ['F1'] } };
      return { status: 404, body: { error: 'none', code: 'not_found' } };
    });
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const client = new DaemonClient({ transport, surfaces: compiled });
    await client.start();
    expect(await client.forPackage('board').call('GET /v1/board')).toEqual({ cards: ['F1'] });
    await settle();
    expect(daemon.seen).toEqual([
      'auth fy_dev_transport proved=true',
      'GET /v1/plugins',
      'GET /v1/health',
      'GET /v1/board',
    ]);
    // One request session carried every call; the second session is the event stream (opened after the bootstrap).
    expect(daemon.dials()).toBe(2);
  });

  test('a request made while the tab is visible is marked presence; one from a hidden tab is not', async () => {
    const daemon = await scriptedDaemon(({ path }) =>
      path === '/v1/plugins' ? { status: 200, body: inventoryOf(compiled) } : { status: 200, body: { ok: path } },
    );
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const show = (state: string): void => {
      Object.defineProperty(globalThis, 'document', { value: { visibilityState: state }, configurable: true });
    };
    try {
      show('hidden');
      await transport.request({ method: 'GET', path: '/v1/hidden' });
      show('visible');
      await transport.request({ method: 'GET', path: '/v1/visible' });
      await transport.request({ method: 'POST', path: '/v1/visible-write', body: {} });
    } finally {
      if (before === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', before);
    }
    expect(daemon.seen.filter(line => line.includes('/v1/hidden') || line.includes('visible'))).toEqual([
      'GET /v1/hidden',
      'GET /v1/visible',
      'POST /v1/visible-write',
    ]);
    expect(daemon.presences).toEqual([undefined, true, true]);
  });

  /** What `many` requests leave of forty an opening app makes and then `last`, on a page at `address`; this daemon returns no credit. */
  const askedOnPage = async (address: (daemonId: string) => string, last: string, many: number, body?: string) => {
    const daemon = await scriptedDaemon(({ path }) => ({ status: 200, body: { ok: path } }));
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    const before = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'location', {
      value: { pathname: address(encodeURIComponent(daemon.identity.daemonId)) },
      configurable: true,
    });
    const asked: Promise<unknown>[] = [];
    try {
      for (let index = 0; index < 40; index += 1)
        asked.push(
          transport
            .request({
              path: `/v1/other/${index}`,
              ...(body === undefined ? { method: 'GET' } : { method: 'POST', body }),
            })
            .catch(() => undefined),
        );
      asked.push(transport.request({ method: 'GET', path: last }).catch(() => undefined));
      const left = (): number => daemon.seen.filter(line => !line.startsWith('auth')).length;
      for (let turn = 0; turn < 600 && left() < many; turn += 1) await new Promise(next => setTimeout(next, 5));
      await settle();
    } finally {
      if (before === undefined) Reflect.deleteProperty(globalThis, 'location');
      else Object.defineProperty(globalThis, 'location', before);
    }
    transport.close();
    await Promise.all(asked);
    return daemon.seen.filter(line => !line.startsWith('auth'));
  };

  test('the page of a ferret has what it waits for before the other things an opening app asks for', async () => {
    const seen = await askedOnPage(id => `/d/${id}/ferrets/f1/chat`, '/v1/ferrets/f1/conversation-rows', 22);
    expect(seen).toContain('GET /v1/ferrets/f1/conversation-rows');
    // It took one of the 22 places the others may use, and seven of the eight kept for the page are still free.
    expect(seen.filter(line => line.includes('/v1/other/'))).toHaveLength(21);
    expect(await askedOnPage(id => `/d/${id}/ferrets/f1/chat`, '/v1/ferrets/f2/prompt', 22)).not.toContain(
      'GET /v1/ferrets/f2/prompt',
    );
  });

  test('every other page, and the page of another machine, uses the whole window for what is asked', async () => {
    for (const address of ['/', '/d/other/ferrets/f1/chat'])
      expect(await askedOnPage(() => address, '/v1/ferrets/f1/prompt', 30)).toHaveLength(30);
    expect(await askedOnPage(id => `/d/${id}/agenda`, '/v1/ferrets/f1/prompt', 30)).toHaveLength(30);
  });

  test('the session that carries large bodies keeps no place back, on the page of a ferret either', async () => {
    const seen = await askedOnPage(
      id => `/d/${id}/ferrets/f1/chat`,
      '/v1/ferrets/f1/prompt',
      31,
      'x'.repeat(MAX_PLAINTEXT_BYTES * 0.6),
    );
    expect(seen.filter(line => line.startsWith('POST'))).toHaveLength(30);
  });

  test('a session to a daemon that is not the pinned one never sends a request', async () => {
    // A carrier that introduced another daemon: its hello is validly signed, by the WRONG key.
    const daemon = await scriptedDaemon(() => ({ status: 200, body: {} }), { spoof: true });
    const other = await newDaemonIdentity();
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: other.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    await expect(transport.request({ method: 'GET', path: '/v1/plugins' })).rejects.toThrow();
    await settle();
    expect(daemon.seen).toEqual([]);
  });
});

describe('R244 the app session lease retry', () => {
  const transportFor = async (closes: readonly number[]) => {
    const daemon = await scriptedDaemon(() => ({ status: 200, body: { read: true } }), { closes });
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    return { daemon, transport };
  };

  test('R244 retries a read once silently on a fresh proved session after 4441', async () => {
    for (const method of ['GET', 'HEAD']) {
      const { daemon, transport } = await transportFor([4441]);
      let reconnected = 0;
      transport.onReconnect(() => {
        reconnected += 1;
      });
      expect(await transport.request({ method, path: '/v1/health' })).toEqual({
        status: 200,
        headers: {},
        body: { read: true },
      });
      expect(daemon.dials()).toBe(2);
      expect(daemon.seen).toEqual([
        'auth fy_dev_transport proved=true',
        `${method} /v1/health`,
        'auth fy_dev_transport proved=true',
        `${method} /v1/health`,
      ]);
      expect(reconnected).toBe(1);
      transport.close();
    }
  });

  test('R244 a read whose second session also lapses fails without a third attempt', async () => {
    const { daemon, transport } = await transportFor([4441, 4441]);
    await expect(transport.request({ method: 'GET', path: '/v1/health' })).rejects.toMatchObject({ code: 4441 });
    expect(daemon.dials()).toBe(2);
    expect(daemon.seen.filter(item => item.startsWith('GET'))).toHaveLength(2);
    transport.close();
  });

  test('R244 never replays a write after 4441 or any request after 4403', async () => {
    for (const [method, code] of [
      ['POST', 4441],
      ['PUT', 4441],
      ['PATCH', 4441],
      ['DELETE', 4441],
      ['GET', 4403],
      ['HEAD', 4403],
      ['POST', 1006],
    ] as const) {
      const { daemon, transport } = await transportFor([code]);
      await expect(transport.request({ method, path: '/v1/health' })).rejects.toMatchObject({ code });
      expect(daemon.dials()).toBe(1);
      expect(daemon.seen).toEqual(['auth fy_dev_transport proved=true', `${method} /v1/health`]);
      transport.close();
    }
  });
});

describe('what a device’s sessions to one daemon do', () => {
  const transportFor = async (closes: readonly number[]) => {
    const daemon = await scriptedDaemon(() => ({ status: 200, body: { read: true } }), { closes });
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    return { daemon, transport };
  };

  /** Two identical reads in flight are one record on the wire; nothing is cached (the unit suite is shared-reads.test.ts). */
  test('R519 identical in-flight reads are sent once and the answer is shared, never cached', async () => {
    const { daemon, transport } = await transportFor([]);
    const [first, second] = await Promise.all([
      transport.request({ method: 'GET', path: '/v1/health' }),
      transport.request({ method: 'GET', path: '/v1/health' }),
    ]);
    expect(first).toEqual(second);
    expect(daemon.seen.filter(item => item === 'GET /v1/health')).toHaveLength(1);
    // Nothing is cached: a read after the answer is sent afresh.
    await transport.request({ method: 'GET', path: '/v1/health' });
    expect(daemon.seen.filter(item => item === 'GET /v1/health')).toHaveLength(2);
    transport.close();
  });

  /** A body that travels in parts has a request session of its own, so the reads every panel polls never wait behind it. */
  test('R532 a read keeps the request session when a body in parts is on the other, and the second lane is no reconnect', async () => {
    const { daemon, transport } = await transportFor([]);
    let reconnects = 0;
    transport.onReconnect(() => (reconnects += 1));
    await transport.request({ method: 'GET', path: '/v1/health' });
    const upload = transport.request({ method: 'POST', path: '/v1/upload', body: 'x'.repeat(300_000) });
    upload.catch(() => undefined);
    await settle();
    await transport.request({ method: 'GET', path: '/v1/health' });
    await settle();
    // Two sessions in all: the reads' and the upload's. The second read rode the first.
    expect(daemon.dials()).toBe(2);
    expect(reconnects).toBe(0);
    transport.close();
  });

  test('reads that waited on a session that was cut share ONE new session, and it is one reconnect', async () => {
    const paths = Array.from({ length: 13 }, (_, index) => `/v1/read-${index}`);
    const daemon = await scriptedDaemon(() => ({ status: 200, body: {} }), { cutHolding: paths.length });
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: daemon.identity.daemonId,
      device: device.claim,
      dial: daemon.dial,
    });
    let reconnects = 0;
    transport.onReconnect(() => (reconnects += 1));
    const answers = await Promise.all(paths.map(path => transport.request({ method: 'GET', path })));
    expect(answers.map(answer => answer.status)).toEqual(paths.map(() => 200));
    await settle();
    // The one that was cut and the one after it: not one for each read.
    expect(daemon.dials()).toBe(2);
    expect(reconnects).toBe(1);
    transport.close();
  });

  test('R568 closing the transport ends every request session it owns, the bulk lane too', async () => {
    const { daemon, transport } = await transportFor([]);
    await transport.request({ method: 'GET', path: '/v1/health' });
    transport.request({ method: 'POST', path: '/v1/upload', body: 'x'.repeat(300_000) }).catch(() => undefined);
    await settle();
    expect(daemon.dials()).toBe(2);
    transport.close();
    await settle();
    await transport.request({ method: 'GET', path: '/v1/health' });
    transport.request({ method: 'POST', path: '/v1/upload', body: 'x'.repeat(300_000) }).catch(() => undefined);
    await settle();
    // Both lanes opened a session of their own again: neither closed one was reused.
    expect(daemon.dials()).toBe(4);
    transport.close();
  });

  test('the carrier is told what a session is opened for: a press, a read or a stream', async () => {
    const told: { readonly act?: boolean; readonly stream?: boolean }[] = [];
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: 'fy_daemon_absent',
      device: device.claim,
      dial: events => {
        told.push({
          ...(events.act === undefined ? {} : { act: events.act }),
          ...(events.stream === undefined ? {} : { stream: events.stream }),
        });
        queueMicrotask(() => events.onClose(4404, 'no daemon holds this rendezvous'));
        return { send() {}, sendText() {}, close() {} };
      },
    });
    for (const method of ['POST', 'GET', 'DELETE', 'HEAD'])
      await transport.request({ method, path: '/v1/projects' }).catch(() => undefined);
    transport.socket('/v1/events', { onFrame: () => undefined, onClose: () => undefined });
    await settle();
    expect(told).toEqual([{ act: true }, {}, { act: true }, {}, { stream: true }]);
    transport.close();
  });
});
