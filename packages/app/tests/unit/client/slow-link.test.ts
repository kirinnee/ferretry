/**
 * D4b of the bad-network plan: the app's own reads on a slow link. A re-read after a failure waits a random part of its
 * backoff step, asks at once when the device comes back online or the feed reopens, and a bootstrap read waits as long as
 * the link class allows (10 s clean, 30 s A, 60 s B; the class itself is pinned in link-class.test.ts).
 */
import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { fullJitter, JITTER_FLOOR_MS } from '../../../src/client/link-patience.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';
import { holdPageTime } from '../../support/page-time.ts';

const { wait, until } = holdPageTime();

/** A daemon whose plugin list fails `failures` times and then answers. */
function flaky(failures: number) {
  let failed = 0;
  return new FakeTransport(request => {
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path !== '/v1/plugins') return json({}, 404);
    if (failed < failures) {
      failed += 1;
      throw new Error('the carrier dropped');
    }
    return json(inventoryOf(CORE));
  });
}
const pluginReads = (transport: FakeTransport): number =>
  transport.requests.filter(request => request.path === '/v1/plugins').length;

describe('jitter is one small pure rule', () => {
  test('a jittered wait is spread over the step, floored, and never above the step', () => {
    expect(fullJitter(30_000, () => 0)).toBe(JITTER_FLOOR_MS);
    expect(fullJitter(30_000, () => 0.5)).toBe(Math.floor(JITTER_FLOOR_MS + 0.5 * (30_000 - JITTER_FLOOR_MS)));
    for (const draw of [0, 0.25, 0.999999]) {
      const wait = fullJitter(8_000, () => draw);
      expect(wait).toBeGreaterThanOrEqual(JITTER_FLOOR_MS);
      expect(wait).toBeLessThanOrEqual(8_000);
    }
    expect(fullJitter(100, () => 0.9)).toBe(100); // a step under the floor is left as it is
  });

  test('the draws differ across a ladder (it is a spread, not a constant)', () => {
    const waits = new Set([0.1, 0.4, 0.9].map(draw => fullJitter(15_000, () => draw)));
    expect(waits.size).toBe(3);
  });
});

describe('the re-read backoff', () => {
  test('waits a random part of its step (red on base: the whole 2 s)', async () => {
    const transport = flaky(1);
    const client = new DaemonClient({
      transport,
      surfaces: CORE,
      rereadAfterMs: [2_000],
      random: () => 0,
      openingGraceMs: 0,
    });
    await client.start();
    expect(client.inventory?.kind).toBe('unreadable');
    await until(() => client.inventory?.kind === 'read', 'the jittered re-read', 1_200);
    expect(pluginReads(transport)).toBe(2);
    client.stop();
  });
});

describe('an unreadable list is asked again at once', () => {
  test('when the device comes back online (retryNow), not after the rest of the backoff', async () => {
    const transport = flaky(1);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [60_000], openingGraceMs: 0 });
    await client.start();
    expect(client.inventory?.kind).toBe('unreadable');
    client.retryNow();
    await until(() => client.inventory?.kind === 'read', 'the immediate re-read', 500);
    expect(pluginReads(transport)).toBe(2);
    client.stop();
  });

  test('when the feed reopens', async () => {
    const transport = flaky(1);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [60_000], openingGraceMs: 0 });
    await client.start();
    client.forPackage('kernel').subscribe({ name: 'kernel.plugins-changed' } as never, () => {});
    transport.openFeed();
    await until(() => client.inventory?.kind === 'read', 'the re-read on feed reopen', 500);
    client.stop();
  });

  test('a readable list, a read in flight and a stopped client are left alone', async () => {
    const transport = flaky(0);
    const client = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [60_000] });
    await client.start();
    client.retryNow();
    client.retryNow();
    await wait(30);
    expect(pluginReads(transport)).toBe(1);
    client.stop();
    const down = flaky(1);
    const stopped = new DaemonClient({ transport: down, surfaces: CORE, rereadAfterMs: [60_000] });
    await stopped.start();
    stopped.stop();
    stopped.retryNow();
    await wait(30);
    expect(pluginReads(down)).toBe(1);
  });
});

describe('one session answers in the order it was asked', () => {
  const NOTES = surface('notes', {
    routes: [
      'GET /v1/notes/badge',
      'GET /v1/notes/kinds',
      'GET /v1/notes',
      'POST /v1/notes/kept',
      'POST /v1/notes/stop',
    ],
  });
  const surfaces = [...CORE, NOTES];
  /** Every read of the page waits for the plugin list; `list` answers it. */
  function opening(entries: unknown) {
    let list: () => void = () => {};
    const transport = new FakeTransport(request =>
      request.path === '/v1/plugins'
        ? new Promise(resolve => {
            list = () => resolve(json(entries));
          })
        : json({}),
    );
    const client = new DaemonClient({ transport, surfaces, rereadAfterMs: [] });
    const started = client.start();
    const sent = (): string[] =>
      transport.requests.map(request => request.path).filter(path => path.startsWith('/v1/notes'));
    return { client, sent, answer: async () => (list(), await started) };
  }

  test('what the screen reads leaves before the background reads that waited longer', async () => {
    const { client, sent, answer } = opening(inventoryOf(surfaces));
    const behind = client.forPackage('notes', { origin: 'background' });
    const screen = client.forPackage('notes');
    const reads = [
      behind.call('GET /v1/notes/badge'),
      behind.conditional?.('GET /v1/notes/kinds', {}),
      screen.conditional?.('GET /v1/notes', {}),
    ];
    await wait(1);
    expect(sent()).toEqual([]); // nothing leaves before the list
    await answer();
    await Promise.all(reads);
    expect(sent()).toEqual(['/v1/notes', '/v1/notes/badge', '/v1/notes/kinds']);
    client.stop();
  });

  test('a message kept from before keeps its place before a later press; only the background read steps back', async () => {
    const { client, sent, answer } = opening(inventoryOf(surfaces));
    const behind = client.forPackage('notes', { origin: 'background' });
    const calls = [
      behind.call('GET /v1/notes/badge'),
      behind.call('POST /v1/notes/kept', { body: {} }),
      client.forPackage('notes').call('POST /v1/notes/stop', { body: {} }),
    ];
    await answer();
    await Promise.all(calls);
    expect(sent()).toEqual(['/v1/notes/kept', '/v1/notes/stop', '/v1/notes/badge']);
    client.stop();
  });

  test('a background read that stepped back is still refused for a plugin that is off, and never sent', async () => {
    const { client, sent, answer } = opening(inventoryOf(surfaces, { notes: { on: false } }));
    const read = client.forPackage('notes', { origin: 'background' }).call('GET /v1/notes/badge');
    const refused = read.then(
      () => 'answered',
      (error: { readonly code?: string }) => error.code,
    );
    await answer();
    expect(await refused).toBe('plugin_paused');
    expect(sent()).toEqual([]);
    client.stop();
  });
});

describe('the bootstrap deadline in the link class', () => {
  const hung = () =>
    new FakeTransport(
      request =>
        new Promise((_, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

  test('a clean link gives up at the deadline', async () => {
    const client = new DaemonClient({
      transport: hung(),
      surfaces: CORE,
      bootstrapDeadlineMs: 60,
      rereadAfterMs: [],
      linkClass: () => 'clean',
    });
    const started = client.start();
    await wait(60); // the deadline runs out on the page clock
    await started;
    expect(client.inventory?.kind).toBe('unreadable');
    client.stop();
  });
});
