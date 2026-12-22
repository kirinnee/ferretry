import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { UNREADABLE_INVENTORY_SENTENCE } from '../../../src/client/sentences.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { describeStop, stopOf } from '../../../src/shell/machine-stop.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { holdPageTime } from '../../support/page-time.ts';
import { CORE, FakeTransport, json } from '../client/fixtures.ts';

/**
 * THE 5.0 APP MEETS A FERRETRY 4 DAEMON. v4 has no plugin list (`404 unknown_route: no route GET /v1/plugins`) and its
 * `/v1/health` is the v4 body (`ok`, `version` `4.x`, NO `protocol`). The whole-daemon line must say plainly what is
 * going on, in order: it runs Ferretry 4 · this app needs 5.0 · 5.0 starts fresh · what to do. It must not say "Trying
 * again" (it never works), and any other daemon with no plugin list keeps today's sentence.
 */

const NO_ROUTE = { error: 'no route GET /v1/plugins', code: 'unknown_route' };
const V4_HEALTH = { ok: true, bootstrapping: false, version: '4.297.4', pid: 1, sessions: 0 };

// Every timer runs on a hand-moved clock (`holdPageTime`): the backoff and the health delay are advanced, never waited for.
const time = holdPageTime();
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise<void>(resolve => setImmediate(resolve));
};
const wait = (ms: number): Promise<void> => time.wait(ms);
const after = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const openedLists: DaemonList[] = [];
afterEach(() => {
  for (const daemons of openedLists.splice(0)) daemons.remove('d1');
});

type Answer = ReturnType<typeof json> | Promise<never>;

async function opened(health: () => Answer, plugins: () => Answer = () => json(NO_ROUTE, 404)) {
  const transport = new FakeTransport(request => (request.path === '/v1/plugins' ? plugins() : health()));
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  openedLists.push(daemons);
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({ appVersion: '5.0.0', surfaces: CORE, daemons, connect: async () => transport });
  runtime.connection('d1');
  await settle();
  return runtime;
}

/** Each fragment appears, and in this order. */
function inOrder(text: string | undefined, fragments: readonly string[]): void {
  expect(text).toBeDefined();
  let at = -1;
  for (const fragment of fragments) {
    const found = (text as string).indexOf(fragment);
    expect(found).toBeGreaterThan(at);
    at = found;
  }
}

describe('a Ferretry 4 daemon (no plugin list, health says 4.x)', () => {
  test('the line says: runs Ferretry 4, needs 5.0, starts fresh, in that order; never "Trying again"', async () => {
    const runtime = await opened(() => json(V4_HEALTH));
    const line = runtime.wholeDaemonLine('d1');
    inOrder(line, ['This machine runs Ferretry 4.', 'This app needs Ferretry 5.0.', 'starts fresh']);
    expect(line).toContain('does not take over');
    expect(line).not.toContain('Trying again');
    expect(line).not.toBe(UNREADABLE_INVENTORY_SENTENCE);
  });

  test('the detail carries what to do: install 5.0 on that machine, or keep using the Ferretry 4 app or CLI', async () => {
    const runtime = await opened(() => json(V4_HEALTH));
    const detail = runtime.wholeDaemonDetail('d1');
    inOrder(detail, ['install Ferretry 5.0 on that machine', 'Ferretry 4 app or CLI']);
    expect(detail).not.toContain('Trying again');
  });

  test('the stop page is its own kind, in the same words, with a button to the install help (no invented link)', async () => {
    const runtime = await opened(() => json(V4_HEALTH));
    const facts = stopOf(runtime, 'd1');
    expect(facts?.kind).toBe('ferretry-4');
    if (facts === undefined) return;
    const stop = describeStop(facts);
    inOrder(`${stop.headline} ${stop.why}`, ['runs Ferretry 4', 'needs Ferretry 5.0', 'starts fresh']);
    // Two short paragraphs: what is going on (`why`), then what to do (`next`).
    expect(stop.next).toBeDefined();
    expect(stop.why).not.toContain('install Ferretry 5.0 on that machine');
    inOrder(stop.next ?? '', [
      'install Ferretry 5.0 on that machine',
      'the button below',
      "Ferretry isn't on that computer yet",
      'Ferretry 4 app or CLI',
    ]);
    expect(stop.next).not.toContain('Connect page');
    expect(stop.primary.label).toBe('See how to install 5.0');
    expect(`${stop.why} ${stop.next}`).not.toContain('keeps trying');
    expect(stop.primary.action).toBe('pair-new');
    expect(`${stop.why} ${stop.next}`).not.toMatch(/https?:/u);
  });

  test('the same 404 with health unreadable keeps today’s sentence', async () => {
    const runtime = await opened(() => json({ error: 'Unavailable.', code: 'unavailable' }, 503));
    expect(runtime.wholeDaemonLine('d1')).toBe(UNREADABLE_INVENTORY_SENTENCE);
    expect(stopOf(runtime, 'd1')?.kind).toBe('unreadable');
  });

  test('the same 404 with health that fails keeps today’s sentence', async () => {
    const runtime = await opened(() => Promise.reject(new Error('the carrier dropped')));
    expect(runtime.wholeDaemonLine('d1')).toBe(UNREADABLE_INVENTORY_SENTENCE);
  });

  test('the same 404 on a 5.x daemon keeps today’s sentence', async () => {
    const runtime = await opened(() => json({ protocol: 1, version: '5.1.0' }));
    expect(runtime.wholeDaemonLine('d1')).toBe(UNREADABLE_INVENTORY_SENTENCE);
    expect(runtime.wholeDaemonDetail('d1')).toBe('the daemon answered 404 unknown_route: no route GET /v1/plugins');
  });

  test('a 4.x daemon whose list failed another way (503) keeps today’s sentence', async () => {
    const runtime = await opened(
      () => json(V4_HEALTH),
      () => json({ error: 'busy starting', code: 'busy' }, 503),
    );
    expect(runtime.wholeDaemonLine('d1')).toBe(UNREADABLE_INVENTORY_SENTENCE);
  });

  test('a 4.x daemon whose 404 is another code keeps today’s sentence', async () => {
    const runtime = await opened(
      () => json(V4_HEALTH),
      () => json({ error: 'nothing here', code: 'not_found' }, 404),
    );
    expect(runtime.wholeDaemonLine('d1')).toBe(UNREADABLE_INVENTORY_SENTENCE);
  });
});

describe('the app does not keep asking a Ferretry 4 daemon for a list it does not have', () => {
  const reads = (transport: FakeTransport): number =>
    transport.requests.filter(request => request.path === '/v1/plugins').length;

  async function client(version: string, healthDelayMs = 0, rereadMs = 10) {
    const transport = new FakeTransport(async request => {
      if (request.path === '/v1/plugins') return json(NO_ROUTE, 404);
      if (healthDelayMs > 0) await after(healthDelayMs);
      return json(version.startsWith('4.') ? { ...V4_HEALTH, version } : { protocol: 1, version });
    });
    const c = new DaemonClient({ transport, surfaces: CORE, rereadAfterMs: [rereadMs], random: () => 0 });
    await c.start();
    return { c, transport };
  }

  test('a 4.x daemon is read once', async () => {
    const { c, transport } = await client('4.297.4');
    await wait(150);
    expect(reads(transport)).toBe(1);
    c.stop();
  });

  test('a 4.x daemon whose health lands AFTER the list (before the next read) cancels that read', async () => {
    const { c, transport } = await client('4.297.4', 30, 80);
    await wait(250);
    expect(reads(transport)).toBe(1);
    c.stop();
  });

  test('a 5.x daemon with the same 404 is still asked again (control)', async () => {
    const { c, transport } = await client('5.1.0');
    await wait(150);
    expect(reads(transport)).toBeGreaterThan(2);
    c.stop();
  });
});
