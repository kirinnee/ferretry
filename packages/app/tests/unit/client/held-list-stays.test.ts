/**
 * A machine that goes away just after a new session was opened to it: to the page that is a reconnect, so the plugin list is
 * read again, and that read fails for as long as the machine is away. The list that was read stays what the page draws from.
 */
import { describe, expect, test } from 'bun:test';
import { PluginsChanged } from '@ferretry/kernel/contract';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { inventoryFromAnswer } from '../../../src/client/inventory.ts';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { holdPageTime } from '../../support/page-time.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

const { wait, until } = holdPageTime();

/** The middle of every jittered wait, for the rows that count the asks: real draws gave another count each run, now and then over the limit. */
const MIDDLE = (): number => 0.5;

const board = surface('board', { routes: ['GET /v1/board', 'POST /v1/board'], sockets: ['GET /v1/board/stream'] });
const compiled = [...CORE, board];
const lost = (): never => {
  throw new RelaySessionError('the connection was lost', 1006);
};

/** A page whose list was read; `machine.list` answers every later ask. `random` is the draw behind the jitter of a re-read. */
async function open(random?: () => number) {
  const machine: { list: () => TransportAnswer } = { list: () => json(inventoryOf(compiled)) };
  let asks = 0;
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path === '/v1/board') return json({ cards: [] });
    if (request.path !== '/v1/plugins') return json({}, 404);
    asks += 1;
    return machine.list();
  });
  const client = new DaemonClient({ transport, surfaces: compiled, ...(random === undefined ? {} : { random }) });
  /** Every verdict the app was told, in order. */
  const told: (string | undefined)[] = [];
  client.onChange(() => told.push(client.inventory?.kind));
  void client.start();
  await until(() => client.inventory?.kind === 'read', 'the plugin list');
  return { client, transport, machine, told, asks: () => asks };
}

describe('a plugin list that was read, while a later read gets no answer', () => {
  test('stays: 90 seconds away replace nothing, and the machine is asked seldom', async () => {
    const p = await open(MIDDLE);
    p.machine.list = lost;
    const before = p.asks();
    p.transport.reconnect();
    await wait(90_000);
    expect(p.told).toEqual(['read']);
    expect(p.client.standing('board').state).toBe('allowed');
    // The quick asks of the first ten seconds, then the slow pace.
    expect(p.asks() - before).toBeLessThanOrEqual(25);
    // Calls are still sent, as in any other absence: what they meet is theirs to say.
    expect(await p.client.forPackage('board').call('GET /v1/board')).toEqual({ cards: [] });
    p.client.stop();
  }, 60_000);

  test('a socket waits for the read that answers, and opens then', async () => {
    const p = await open();
    p.machine.list = lost;
    p.transport.reconnect();
    const closed: string[] = [];
    p.client
      .forPackage('board')
      .socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: reason => closed.push(reason) });
    await wait(20_000);
    expect(p.transport.sockets).toHaveLength(0);
    p.machine.list = () => json(inventoryOf(compiled));
    p.transport.reconnect();
    await until(() => p.transport.sockets.length === 1, 'the socket', 50);
    expect(closed).toEqual([]);
    p.client.stop();
  }, 60_000);

  test('the browser saying the network is back asks at once, and a plugin turned off meanwhile is off', async () => {
    const p = await open();
    p.machine.list = lost;
    p.transport.reconnect();
    await wait(40_000);
    p.machine.list = () => json(inventoryOf(compiled, { board: { on: false } }));
    p.client.retryNow();
    await until(() => p.client.standing('board').state === 'blocked', 'the new list', 50);
    expect(p.client.standing('board')).toMatchObject({ reason: 'off' });
    p.client.stop();
  }, 60_000);

  test('a socket that waits is answered too when the machine says meanwhile that its plugins changed', async () => {
    const p = await open();
    p.machine.list = lost;
    p.transport.reconnect();
    p.client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
    await wait(20_000);
    p.machine.list = () => json(inventoryOf(compiled));
    p.transport.emit({ name: 'kernel.plugins-changed', payload: { generation: 2 } });
    await until(() => p.transport.sockets.length === 1, 'the socket', 50);
    p.client.stop();
  }, 60_000);

  test('a page with no live list still has its ten seconds of loading after a new session', async () => {
    // The verdict at ten seconds plans the next ask after a random wait: a short draw would tell a second verdict inside the window below.
    const p = await open(() => 0.99);
    p.machine.list = () => json({ error: 'no', code: 'forbidden' }, 403);
    p.transport.reconnect();
    await wait(20);
    expect(p.told).toEqual(['read', 'unreadable']);
    p.machine.list = lost;
    p.transport.reconnect();
    await wait(9_000);
    expect(p.client.inventory).toBeUndefined();
    await wait(1_500);
    expect(p.told).toEqual(['read', 'unreadable', 'unreadable']);
    p.client.stop();
  }, 60_000);

  test.each([
    ['session limit reached', 'Too many pages of this machine are open'],
    ['too many connections', 'was lost before it answered'],
  ])(
    'a list only remembered stays while the relay refuses the page (%s): the rows stand, reads and sockets wait, a write is answered',
    async (reason, sentence) => {
      const full = (): never => {
        throw new RelaySessionError(reason, RELAY_CLOSE_CODES.rendezvousBusy);
      };
      let list: () => TransportAnswer = full;
      const transport = new FakeTransport((request: TransportRequest) =>
        request.path === '/v1/plugins' || request.path === '/v1/board' ? list() : json({}, 404),
      );
      const remembered = inventoryFromAnswer({ status: 200, body: inventoryOf(compiled) });
      if (remembered.kind !== 'read') throw new Error('not a list');
      const client = new DaemonClient({ transport, surfaces: compiled, remembered });
      const told: (string | undefined)[] = [];
      client.onChange(() => told.push(client.inventory?.kind));
      void client.start();
      // What a page asks once, as it opens: failed now, its error would stand there for good.
      const once = client.forPackage('board').call('GET /v1/board');
      const early = client.forPackage('board').call('POST /v1/board');
      const pressed = early.then(
        () => 'sent',
        (error: Error) => error.message,
      );
      await wait(40_000);
      expect(told).toEqual([]);
      expect(client.standing('board').state).toBe('allowed');
      // A write is not held until a page closes: not the one that waited, not a new one, not one the outbox sends by itself.
      expect(await pressed).toContain(sentence);
      await expect(client.forPackage('board').call('POST /v1/board')).rejects.toThrow(sentence);
      const outbox = client.forPackage('board', { origin: 'background' });
      await expect(outbox.call('POST /v1/board')).rejects.toThrow(sentence);
      expect(transport.requests.filter(sent => sent.path === '/v1/board').map(sent => sent.method)).toEqual([
        'POST',
        'POST',
        'POST',
      ]);
      client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
      await wait(1_000);
      expect(transport.sockets).toHaveLength(0);
      list = () => json(inventoryOf(compiled));
      await until(() => transport.sockets.length === 1, 'the stream, once the list was read', 40_000);
      expect(client.inventory?.kind).toBe('read');
      expect(await once).toEqual(inventoryOf(compiled));
      client.stop();
    },
    60_000,
  );

  test('an ask on its way as the ten seconds end lets the waiting sockets go when it answers', async () => {
    const remembered = inventoryFromAnswer({ status: 200, body: inventoryOf(compiled) });
    if (remembered.kind !== 'read') throw new Error('not a list');
    let asks = 0;
    let answer: (list: TransportAnswer) => void = () => {};
    const transport = new FakeTransport((request: TransportRequest) => {
      if (request.path !== '/v1/plugins') return json({}, 404);
      asks += 1;
      if (asks > 1) return new Promise<TransportAnswer>(resolve => (answer = resolve));
      throw new RelaySessionError('session limit reached', RELAY_CLOSE_CODES.rendezvousBusy);
    });
    // Its own deadline is longer than the ten seconds: it is still on its way when they end.
    const client = new DaemonClient({ transport, surfaces: compiled, remembered, bootstrapDeadlineMs: 30_000 });
    void client.start();
    client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
    await wait(10_500);
    expect(asks).toBe(2);
    expect(transport.sockets).toHaveLength(0);
    answer(json(inventoryOf(compiled)));
    await until(() => transport.sockets.length === 1, 'the stream');
    client.stop();
  }, 60_000);

  test('a stream that waited for the list is dialled before the feed, also when a subscriber comes the moment it answers', async () => {
    const remembered = inventoryFromAnswer({ status: 200, body: inventoryOf(compiled) });
    if (remembered.kind !== 'read') throw new Error('not a list');
    const dialled: string[] = [];
    class Ordered extends FakeTransport {
      override events(...asked: Parameters<FakeTransport['events']>): () => void {
        dialled.push('feed');
        return super.events(...asked);
      }
      override socket(...asked: Parameters<FakeTransport['socket']>) {
        dialled.push(asked[0]);
        return super.socket(...asked);
      }
    }
    const transport = new Ordered((request: TransportRequest) =>
      request.path === '/v1/plugins' ? json(inventoryOf(compiled)) : json({}, 404),
    );
    const client = new DaemonClient({ transport, surfaces: compiled, remembered });
    client.onChange(() => void client.forPackage('board').subscribe(PluginsChanged, () => {}));
    client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
    void client.start();
    await until(() => dialled.length === 2, 'the stream and the feed');
    expect(dialled).toEqual(['/v1/board/stream', 'feed']);
    client.stop();
  });

  test('and stays when the machine then goes away too', async () => {
    let failure = (): never => {
      throw new RelaySessionError('too many connections', RELAY_CLOSE_CODES.rendezvousBusy);
    };
    const remembered = inventoryFromAnswer({ status: 200, body: inventoryOf(compiled) });
    if (remembered.kind !== 'read') throw new Error('not a list');
    const client = new DaemonClient({ transport: new FakeTransport(() => failure()), surfaces: compiled, remembered });
    void client.start();
    await wait(12_000);
    failure = lost;
    await wait(60_000);
    expect(client.inventory?.kind).toBe('read');
    client.stop();
  }, 60_000);

  /** A page opened from what the device remembers, on a machine that answers every request with `machine.answer`. */
  const reopened = (random?: () => number) => {
    const remembered = inventoryFromAnswer({ status: 200, body: inventoryOf(compiled) });
    if (remembered.kind !== 'read') throw new Error('not a list');
    const machine: { answer: (request: TransportRequest) => TransportAnswer | Promise<TransportAnswer> } = {
      answer: lost,
    };
    const transport = new FakeTransport((request: TransportRequest) => machine.answer(request));
    const client = new DaemonClient({
      transport,
      surfaces: compiled,
      remembered,
      ...(random === undefined ? {} : { random }),
    });
    void client.start();
    return { client, transport, machine };
  };
  const writes = (transport: FakeTransport): number =>
    transport.requests.filter(sent => sent.path === '/v1/board' && sent.method === 'POST').length;

  test.each([
    ['the connection is lost', lost],
    ['the machine is starting', () => json({}, 503)],
  ])(
    'a list only remembered stays while nobody answers (%s), and the live one takes over',
    async (_name, answer) => {
      const { client, transport, machine } = reopened();
      machine.answer = answer;
      const once = client.forPackage('board').call('GET /v1/board');
      client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
      await wait(90_000);
      expect(client.inventory?.kind).toBe('read');
      expect(client.standing('board').state).toBe('allowed');
      expect(transport.requests.some(sent => sent.path === '/v1/board')).toBe(false);
      expect(transport.sockets).toHaveLength(0);
      machine.answer = request => (request.path === '/v1/plugins' ? json(inventoryOf(compiled)) : json({ cards: [] }));
      await until(() => transport.sockets.length === 1, 'the stream, once the list was read', 40_000);
      expect(await once).toEqual({ cards: [] });
      client.stop();
    },
    200_000,
  );

  /** A computer that sleeps: the ask goes out and nothing ever comes, so only the list's own deadline ends it. */
  const hangs = (): Promise<never> => new Promise(() => {});
  test.each<[string, readonly (() => TransportAnswer | Promise<TransportAnswer>)[]]>([
    ['every ask hangs', [hangs]],
    ['the first ask hangs, the later ones are lost', [hangs, lost]],
    ['the first ask is lost, the later ones hang', [lost, hangs]],
  ])(
    'a list only remembered stays while %s, and the live one takes over',
    async (_name, answers) => {
      const { client, machine } = reopened();
      let asks = 0;
      machine.answer = request => {
        if (request.path !== '/v1/plugins') return hangs();
        const answer = answers[Math.min(asks, answers.length - 1)] ?? hangs;
        asks += 1;
        return answer();
      };
      await wait(12_000);
      expect(client.inventory?.kind).toBe('read');
      await wait(78_000);
      expect(client.inventory?.kind).toBe('read');
      expect(client.away).toBe(true);
      expect(asks).toBeGreaterThan(1);
      machine.answer = request => (request.path === '/v1/plugins' ? json(inventoryOf(compiled)) : json({ cards: [] }));
      await until(() => !client.away, 'the live list', 130_000);
      expect(client.standing('board').state).toBe('allowed');
      client.stop();
    },
    300_000,
  );

  test('a write to a machine that is away is not held: a press is dialled once, the outbox is told "not sent" without a dial', async () => {
    const { client, transport } = reopened(MIDDLE);
    const early = client
      .forPackage('board')
      .call('POST /v1/board')
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await wait(12_000);
    expect(await early).toMatchObject({ code: 'carrier_outage', carrier: true });
    expect(writes(transport)).toBe(1);
    const outbox = client.forPackage('board', { origin: 'background' });
    for (let minute = 0; minute < 5; minute += 1) {
      await expect(outbox.call('POST /v1/board')).rejects.toMatchObject({ code: 'carrier_outage', delivery: 'unsent' });
      await wait(60_000);
    }
    expect(writes(transport)).toBe(1);
    // The page itself, left open for five minutes, asks for the list seldom.
    expect(transport.requests.filter(sent => sent.path === '/v1/plugins').length).toBeLessThan(40);
    client.stop();
  }, 400_000);

  test.each([
    [
      'this device has no key',
      () => {
        throw new Error('this device holds no key for that machine');
      },
    ],
    [
      'another protocol',
      () => {
        throw new RelaySessionError('update this app', RELAY_CLOSE_CODES.versionUnsupported);
      },
    ],
    ['a refusal', () => json({ error: 'no', code: 'forbidden' }, 403)],
    ['a damaged list', () => json({ plugins: 'x' })],
  ])(
    'a list only remembered goes at once on what is no absence: %s',
    async (_name, answer) => {
      const { client, machine } = reopened();
      machine.answer = answer;
      await wait(12_000);
      expect(client.inventory?.kind).toBe('unreadable');
      client.stop();
    },
    60_000,
  );

  test('a plugin turned off while the machine was away is off with the first answer', async () => {
    const { client, machine } = reopened();
    await wait(30_000);
    machine.answer = request =>
      request.path === '/v1/plugins' ? json(inventoryOf(compiled, { board: { on: false } })) : json({}, 404);
    await until(() => client.standing('board').state === 'blocked', 'the plugin that is off', 40_000);
    client.stop();
  }, 120_000);

  test('stays when the machine answers that it is busy', async () => {
    const p = await open();
    p.machine.list = () => json({ error: 'starting', code: 'starting' }, 503);
    p.transport.reconnect();
    await wait(15_000);
    expect(p.told).toEqual(['read']);
    p.client.stop();
  }, 60_000);

  for (const [what, list, kind] of [
    ['a refusal', () => json({ error: 'no', code: 'forbidden' }, 403), 'unreadable'],
    ['another protocol', () => json({ protocol: 9, plugins: [] }), 'protocol-mismatch'],
    ['a list nobody can read', () => json({ protocol: 1, plugins: 'none' }), 'unreadable'],
    ['no plugin list at all', () => json({ error: 'no', code: 'unknown_route' }, 404), 'unreadable'],
    [
      'an app that is too old',
      () => {
        throw new RelaySessionError('update this app', RELAY_CLOSE_CODES.versionUnsupported);
      },
      'unreadable',
    ],
  ] as const)
    test(`what the machine says replaces it at once: ${what}`, async () => {
      const p = await open();
      p.machine.list = list;
      p.transport.reconnect();
      await wait(20);
      expect(p.told).toEqual(['read', kind]);
      p.client.stop();
    });
});
