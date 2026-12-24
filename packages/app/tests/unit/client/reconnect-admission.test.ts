import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { DaemonCallError, type TransportAnswer, type TransportRequest } from '../../../src/client/transport.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { DaemonReplacedError } from '../../../src/session/session-error.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

const board = surface('board', { routes: ['GET /v1/board'], sockets: ['GET /v1/board/stream'] });
const compiled = [...CORE, board];

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const until = async (condition: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited 2000 ms for ${what}`);
    await wait(2);
  }
};

/** A daemon whose plugin list and health reads each wait on a gate the test opens (`undefined`: answer at once). */
function gated() {
  const gate: {
    plugins: Promise<unknown> | undefined;
    health: Promise<unknown> | undefined;
    inventory: unknown;
    healthAnswer: () => TransportAnswer;
  } = {
    plugins: undefined,
    health: undefined,
    inventory: inventoryOf(compiled),
    healthAnswer: () => json({ protocol: 1, version: '5.0.0' }),
  };
  const transport = new FakeTransport(async (request: TransportRequest) => {
    if (request.path === '/v1/plugins') {
      await gate.plugins;
      return json(gate.inventory);
    }
    if (request.path === '/v1/health') {
      await gate.health;
      return gate.healthAnswer();
    }
    if (request.path === '/v1/board') return json({ cards: [] });
    return json({ error: 'No such thing.', code: 'not_found' }, 404);
  });
  const client = new DaemonClient({ transport, surfaces: compiled, openingGraceMs: 0 });
  return { gate, transport, client };
}

const deferred = (): { promise: Promise<void>; open: () => void } => {
  let open: () => void = () => {};
  const promise = new Promise<void>(resolve => {
    open = resolve;
  });
  return { promise, open };
};

describe('a reconnect keeps admitting calls on the held live plugin list while it is re-read; sockets wait for it', () => {
  test('a call made during a reconnect’s inventory read is sent at once', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    const slow = deferred();
    gate.plugins = slow.promise;
    transport.reconnect();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the re-read to be sent');
    // The re-read has NOT answered, and the call is already on the wire.
    expect(await client.forPackage('board').call('GET /v1/board')).toEqual({ cards: [] });
    expect(transport.paths().at(-1)).toBe('GET /v1/board');
    slow.open();
    await client.refresh();
    client.stop();
  });

  test('a socket opened during a reconnect’s re-read waits for it, then opens on a matching build', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    const slow = deferred();
    gate.plugins = slow.promise;
    transport.reconnect();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the re-read to be sent');
    const handle = client
      .forPackage('board')
      .socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
    // Its first frame would reach whichever build answered the reconnect: nothing is dialled, and a frame is dropped.
    handle.send('start');
    await wait(20);
    expect(transport.sockets).toHaveLength(0);
    slow.open();
    await until(() => transport.sockets.length === 1, 'the socket to open on the fresh list');
    expect(transport.sockets[0]?.closed).toBe(false);
    client.stop();
  });

  test('a reconnect to another build: a socket opened while the re-read is held never reaches it', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    const slow = deferred();
    gate.plugins = slow.promise;
    // The daemon restarted as another build of Board: its contract hash moved.
    gate.inventory = inventoryOf(compiled, { board: { contract: 'older' } });
    transport.reconnect();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the re-read to be sent');
    const closes: { reason: string; code: number | undefined }[] = [];
    client
      .forPackage('board')
      .socket(
        'GET /v1/board/stream',
        {},
        { onFrame: () => {}, onClose: (reason, code) => closes.push({ reason, code }) },
      );
    await wait(20);
    expect(transport.sockets).toHaveLength(0);
    slow.open();
    await until(() => closes.length === 1, 'the socket to be refused');
    expect(closes).toEqual([{ reason: 'plugin_paused', code: 1008 }]);
    expect(transport.sockets).toHaveLength(0);
    // Calls were never held by it; the fresh list now refuses them unsent.
    expect(client.standing('board')).toEqual({ state: 'blocked', reason: 'different' });
    client.stop();
  });

  test('a reconnect during a read already in flight: sockets wait for a read sent after the reconnect', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    const first = deferred();
    gate.plugins = first.promise;
    // A read sent BEFORE the reconnect (a refresh), answered by the daemon that was there.
    void client.refresh();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the refresh to be sent');
    transport.reconnect();
    client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => {} });
    const second = deferred();
    gate.plugins = second.promise;
    first.open();
    await until(
      () => transport.paths().filter(p => p === 'GET /v1/plugins').length === 3,
      'the read after the reconnect',
    );
    await wait(20);
    expect(transport.sockets).toHaveLength(0);
    second.open();
    await until(() => transport.sockets.length === 1, 'the socket to open on the read after the reconnect');
    client.stop();
  });

  test('stopping the client while a socket waits for the re-read closes it once, never dialled', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    gate.plugins = new Promise(() => {});
    transport.reconnect();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the re-read to be sent');
    const codes: (number | undefined)[] = [];
    client
      .forPackage('board')
      .socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: (_r, c) => codes.push(c) });
    client.stop();
    await wait(20);
    expect(codes).toEqual([1008]);
    expect(transport.sockets).toHaveLength(0);
  });

  test('a standing the re-read narrows closes the open socket and refuses the next call, unsent', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    const closed: string[] = [];
    client.forPackage('board').socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: r => closed.push(r) });
    const slow = deferred();
    gate.plugins = slow.promise;
    gate.inventory = inventoryOf(compiled, { board: { contract: 'moved' } });
    transport.reconnect();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the re-read to be sent');
    // Still the held list: the old standing holds until the live answer says otherwise.
    expect(client.standing('board')).toEqual({ state: 'allowed' });
    slow.open();
    await client.refresh();
    expect(client.standing('board')).toEqual({ state: 'blocked', reason: 'different' });
    expect(transport.sockets[0]?.closed).toBe(true);
    expect(closed).toEqual(['plugin_paused']);
    const sent = transport.requests.length;
    const failure = (await client
      .forPackage('board')
      .call('GET /v1/board')
      .catch(e => e)) as DaemonCallError;
    expect(failure.code).toBe('plugin_paused');
    expect(transport.requests.length).toBe(sent);
    client.stop();
  });

  test('a re-read that fails to answer keeps the held list and asks again (held-list-stays.test.ts)', async () => {
    const { transport, client } = gated();
    await client.start();
    transport.answer = request => {
      if (request.path === '/v1/plugins') throw new Error('the carrier dropped');
      return json({ protocol: 1, version: '5.0.0' });
    };
    transport.reconnect();
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the failed re-read');
    await wait(20);
    expect(client.inventory?.kind).toBe('read');
    expect(client.standing('board').state).toBe('allowed');
    client.stop();
  });

  test('a plugins-changed event still holds calls until the new list answers (the list is known stale)', async () => {
    const { gate, transport, client } = gated();
    await client.start();
    const slow = deferred();
    gate.plugins = slow.promise;
    transport.emit({ name: 'kernel.plugins-changed', payload: { generation: 2 } });
    await until(() => transport.paths().filter(p => p === 'GET /v1/plugins').length === 2, 'the re-read to be sent');
    const sent = transport.requests.length;
    const call = client.forPackage('board').call('GET /v1/board');
    await wait(20);
    expect(transport.requests.length).toBe(sent);
    slow.open();
    expect(await call).toEqual({ cards: [] });
    client.stop();
  });

  test('a client with no live list yet (a cold open) still holds every call for it', async () => {
    const { gate, transport, client } = gated();
    const slow = deferred();
    gate.plugins = slow.promise;
    const started = client.start();
    const call = client.forPackage('board').call('GET /v1/board');
    await wait(20);
    expect(transport.paths()).not.toContain('GET /v1/board');
    slow.open();
    await started;
    expect(await call).toEqual({ cards: [] });
    client.stop();
  });
});

describe('a refused or replaced daemon never keeps the held list', () => {
  for (const [why, failure, told] of [
    ['a device refusal (4403)', () => new RelaySessionError('refused', RELAY_CLOSE_CODES.authRejected), 'refused'],
    ['a daemon that is not the one paired', () => new DaemonReplacedError('replaced'), 'replaced'],
  ] as const) {
    test(`${why} ends admission at once: the held list admits nothing after it, across a reconnect too`, async () => {
      const { transport, client } = gated();
      await client.start();
      transport.answer = () => {
        throw failure();
      };
      const reasons: string[] = [];
      client.onRefused(w => reasons.push(w));
      const first = (await client
        .forPackage('board')
        .call('GET /v1/board')
        .catch(e => e)) as DaemonCallError;
      expect(first).toBeInstanceOf(DaemonCallError);
      expect(reasons).toEqual([told]);
      const sent = transport.requests.length;
      // The list the client held is not used: the call is refused with the refusal itself, and nothing is sent.
      const second = (await client
        .forPackage('board')
        .call('GET /v1/board')
        .catch(e => e)) as DaemonCallError;
      expect(second).toBeInstanceOf(DaemonCallError);
      expect(second.code).toBe('device_refused');
      expect(transport.requests.length).toBe(sent);
      // A reconnect after the refusal does not bring the old list back into use: the re-read clears it first.
      transport.reconnect();
      await client.refresh();
      expect(client.inventory?.kind).toBe('unreadable');
      expect(client.standing('board')).toEqual({ state: 'blocked', reason: 'unreadable' });
      client.stop();
    });
  }

  test('stopping the client (an unpair) admits nothing, whatever it held', async () => {
    const { transport, client } = gated();
    await client.start();
    client.stop();
    const sent = transport.requests.length;
    const failure = (await client
      .forPackage('board')
      .call('GET /v1/board')
      .catch(e => e)) as DaemonCallError;
    expect(failure).toBeInstanceOf(Error);
    expect(transport.requests.length).toBe(sent);
  });
});

describe('the health read is never in the way of a call', () => {
  test('the health read is sent beside the plugin list, not after it', async () => {
    const { gate, transport, client } = gated();
    const slow = deferred();
    gate.plugins = slow.promise;
    void client.start();
    await until(() => transport.paths().includes('GET /v1/health'), 'the health read to be sent');
    expect(transport.paths().slice(0, 2)).toEqual(['GET /v1/plugins', 'GET /v1/health']);
    slow.open();
    await client.refresh();
    client.stop();
  });

  test('a health read that never answers does not delay the first call', async () => {
    const { gate, transport, client } = gated();
    gate.health = new Promise(() => {});
    await client.start();
    expect(await client.forPackage('board').call('GET /v1/board')).toEqual({ cards: [] });
    expect(transport.paths()).toContain('GET /v1/board');
    expect(client.daemonVersion).toBeUndefined();
    client.stop();
  });

  test('the version arrives when health answers, and the shell is told', async () => {
    const { gate, client } = gated();
    const slow = deferred();
    gate.health = slow.promise;
    let changes = 0;
    let versions = 0;
    client.onChange(() => {
      changes += 1;
    });
    client.onVersion(() => {
      versions += 1;
    });
    await client.start();
    expect(client.daemonVersion).toBeUndefined();
    expect(versions).toBe(0);
    slow.open();
    await until(() => client.daemonVersion === '5.0.0', 'the version');
    // Told on its own: a version moving is no change of any package's standing, so nothing that follows one re-runs.
    expect(versions).toBe(1);
    expect(changes).toBe(1);
    client.stop();
  });

  test('a failing health read leaves no version and does not fail the list', async () => {
    const { gate, client } = gated();
    gate.healthAnswer = () => {
      throw new Error('no health');
    };
    await client.start();
    expect(client.inventory?.kind).toBe('read');
    await wait(10);
    expect(client.daemonVersion).toBeUndefined();
    client.stop();
  });

  test('a health answer from an earlier read never replaces a newer one', async () => {
    const { gate, transport, client } = gated();
    const old = deferred();
    gate.health = old.promise;
    gate.healthAnswer = () => json({ protocol: 1, version: '4.0.0' });
    await client.start();
    gate.health = undefined;
    gate.healthAnswer = () => json({ protocol: 1, version: '5.0.0' });
    transport.reconnect();
    await until(() => client.daemonVersion === '5.0.0', 'the newer version');
    old.open();
    await wait(10);
    expect(client.daemonVersion).toBe('5.0.0');
    client.stop();
  });
});

describe('a call that opens the way to the machine', () => {
  test('never waits for the plugin list, which may be waiting for that very way; every other call does', async () => {
    const seen: string[] = [];
    let client: DaemonClient;
    const transport = new FakeTransport(async (request: TransportRequest) => {
      seen.push(request.path);
      if (request.path !== '/v1/plugins') return json({ cards: [] });
      // The list goes over a carrier that must be introduced first.
      await client.forPackage('board').call('GET /v1/board', { introduces: true });
      return json(inventoryOf(compiled));
    });
    client = new DaemonClient({ transport, surfaces: compiled });
    const other = client.forPackage('board').call('GET /v1/board');
    await client.start();
    await other;
    expect(seen.filter(path => path !== '/v1/health')).toEqual(['/v1/plugins', '/v1/board', '/v1/board']);
    client.stop();
  });

  /** A machine whose plugin list needs the introduction first; when that fails the list goes the other way, or fails too. */
  const introduced = (
    offer: () => TransportAnswer,
    other: boolean,
    options: Partial<ConstructorParameters<typeof DaemonClient>[0]> = {},
  ) => {
    const offers: number[] = [];
    let client: DaemonClient;
    const transport = new FakeTransport(async (request: TransportRequest) => {
      if (request.path === '/v1/board') {
        offers.push(offers.length + 1);
        return offer();
      }
      if (request.path !== '/v1/plugins') return json({ protocol: 1, version: '5.0.0' });
      try {
        await client.forPackage('board', { origin: 'background' }).call('GET /v1/board', { introduces: true });
      } catch (error) {
        if (!other) throw new RelaySessionError(String(error), 1006);
      }
      return json(inventoryOf(compiled));
    });
    client = new DaemonClient({ transport, surfaces: compiled, rereadAfterMs: [], ...options });
    return { client, offers };
  };

  test('on a locked machine is refused at once, so the list takes the next way; the unlock is still offered', async () => {
    const asked: string[] = [];
    const { client } = introduced(() => json({ error: 'Locked.', code: 'unlock_required' }, 401), true, {
      passkey: {
        daemon: { daemon: 'd', machine: 'm', deviceId: 'x', address: 'http://127.0.0.1:1' } as never,
        handler: {
          need: (answer: TransportAnswer) =>
            (answer.body as { code?: string })?.code === 'unlock_required' ? { kind: 'unlock' } : undefined,
          // Nobody unlocks.
          confirm: (_daemon: unknown, _need: unknown, origin: string) => {
            asked.push(origin);
            return new Promise<boolean>(() => {});
          },
          ask: async () => true,
          focus() {},
          locked: () => [],
          subscribe: () => () => {},
        } as never,
      },
    });
    void client.start();
    await until(() => client.inventory?.kind === 'read', 'the plugin list');
    expect(asked).toEqual([]);
    expect(client.unaskedNeed()?.kind).toBe('unlock');
    client.stop();
  });

  // A first list that fails on the way is told as nothing yet while the app opens, and as unreadable after that.
  for (const [state, openingGraceMs, first] of [
    ['is still loading', 10_000, undefined],
    ['could not be read', 0, 'unreadable'],
  ] as const)
    test(`is sent again after a list that ${state}: that list says nothing about any plugin`, async () => {
      let up = false;
      const { client, offers } = introduced(
        () => {
          if (!up) throw new RelaySessionError('gone', 1006);
          return json({ cards: [] });
        },
        false,
        { rereadAfterMs: [5], openingGraceMs },
      );
      await client.start();
      expect(client.inventory?.kind).toBe(first);
      expect(offers).toEqual([1]);
      up = true;
      // The list is asked again by itself, over the same way.
      await until(() => client.inventory?.kind === 'read', 'the plugin list');
      expect(offers).toEqual([1, 2]);
      client.stop();
    });

  test('is sent again when the opening ends unreadable while the way is still shut', async () => {
    let up = false;
    const { client, offers } = introduced(
      () => {
        if (!up) throw new RelaySessionError('gone', 1006);
        return json({ cards: [] });
      },
      false,
      { rereadAfterMs: [5], openingGraceMs: 40 },
    );
    void client.start();
    await until(() => client.inventory?.kind === 'unreadable', 'the end of the opening');
    const before = offers.length;
    await until(() => offers.length > before, 'another offer');
    up = true;
    await until(() => client.inventory?.kind === 'read', 'the plugin list');
    client.stop();
  });

  test('is only for the plugin’s own route: another plugin’s waits like any call', async () => {
    const { gate, transport, client } = gated();
    const slow = deferred();
    gate.plugins = slow.promise;
    const started = client.start();
    const foreign = client.forPackage(CORE[0]?.manifest.id ?? '').call('GET /v1/board', { introduces: true });
    await wait(20);
    expect(transport.paths()).not.toContain('GET /v1/board');
    slow.open();
    await started;
    await foreign;
    expect(transport.paths()).toContain('GET /v1/board');
    client.stop();
  });
});
