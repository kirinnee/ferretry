/**
 * The feed on a REAL kernel host (real config, state folder, job runner and fetch port) in its own temporary home, with a
 * loopback origin on a port the system picks standing where the hosted feed would. The product compiles no key in, so
 * the test's own public key is injected through the plugin's constructor, and the origin is allowed through the same
 * injected seam: nothing of the test reaches a build.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionPort } from '@ferretry/core-gate/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testArrival, owner } from '@ferretry/kernel/testing';
import { FEED_MAX_BYTES, FeedViewSchema } from '../../contract/index.ts';
import { feedDaemon } from '../../daemon/index.ts';
import { body, DAY, rawFeed, signed, testKey } from '../unit/support.ts';

/** The daemon reads the real clock, so a feed it must accept is issued now, not at the unit tests' fixed NOW. */
const liveFeed = (overrides: Record<string, unknown>): Record<string, unknown> =>
  rawFeed({
    issuedAt: new Date(Date.now() - 60_000).toISOString(),
    expires: new Date(Date.now() + 7 * DAY - 60_000).toISOString(),
    ...overrides,
  });

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});

const homes: string[] = [];
const hosts: RunningHost[] = [];
const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  for (const server of servers.splice(0)) server.stop(true);
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** A loopback origin on port 0 serving whatever `state` says, and counting what it was asked. */
function loopbackOrigin(initial: string) {
  const state = { text: initial, asked: 0, status: 200, chunked: false };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      state.asked += 1;
      // A chunked body carries no length up front, so only counting what arrived can notice that it is too big.
      const content = state.chunked
        ? new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(state.text));
              controller.close();
            },
          })
        : state.text;
      return new Response(content, { status: state.status });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${String(server.port)}`, state, server };
}

async function boot(home: string, keys: readonly string[], origin: string): Promise<RunningHost> {
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({ provides: { admission: new StandInAdmission(() => ownerStanding()) } }),
      }),
      feedDaemon({ keys, origin }),
    ],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return outcome.host;
}

const call = (method: string, path: string): ApiRequest => ({
  method,
  path,
  query: queryFrom([]),
  headers: headersFrom({}),
  arrival: testArrival(owner()),
  text: async () => '',
});

const view = async (host: RunningHost, method = 'GET', path = '/v1/feed') => {
  const response = await host.dispatch(call(method, path));
  expect(response.status, response.body).toBe(200);
  return FeedViewSchema.parse(JSON.parse(response.body));
};

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await Bun.sleep(50);
  }
  throw new Error('the daemon never got there');
}

describe('a sandbox daemon reading a local signed feed', () => {
  test('boot reads it, GET returns the models, Refresh re-reads, a bad feed after a good one keeps the good one, and a restart keeps it too', async () => {
    const key = await testKey();
    const home = join(await mkdtemp(join(tmpdir(), 'fy-feed-')), 'home');
    homes.push(join(home, '..'));
    const origin = loopbackOrigin(body(await signed(key, liveFeed({ sequence: 3 }))));

    // The hourly job fires as the daemon starts, so the first feed is read with nobody asking.
    const host = await boot(home, [key.spki], origin.url);
    const first = await eventually(
      () => view(host),
      value => value.status.state === 'fresh',
    );
    expect(first.models.openai).toEqual(['gpt-6.2-sol', 'gpt-6.1-sol']);
    expect(first.status).toMatchObject({ sequence: 3, last: { outcome: 'updated' } });
    expect(origin.state.asked).toBe(1);

    // A newer feed is taken by Refresh, which is a read now.
    origin.state.text = body(await signed(key, liveFeed({ sequence: 4, models: { openai: ['gpt-6.3'] } })));
    const refreshed = await view(host, 'POST', '/v1/feed/refresh');
    expect(refreshed.models).toEqual({ openai: ['gpt-6.3'] });
    expect(refreshed.status).toMatchObject({ sequence: 4, last: { outcome: 'updated' } });
    expect(origin.state.asked).toBe(2);

    // A bad feed after a good one: refused, the good one stays, and the sentence says so.
    const good = await signed(key, liveFeed({ sequence: 5 }));
    origin.state.text = body({ ...good, feed: { ...good.feed, models: { openai: ['gpt-evil'] } } });
    const bad = await view(host, 'POST', '/v1/feed/refresh');
    expect(bad.models).toEqual({ openai: ['gpt-6.3'] });
    expect(bad.status.last?.outcome).toBe('refused');
    expect(bad.status.last?.sentence).toMatch(/signature does not verify; kept the list from just now$/u);
    expect((await view(host)).status).toMatchObject({ state: 'fresh', sequence: 4 });

    // The last good feed is on disk, signed as it arrived.
    const stored = JSON.parse(await readFile(join(home, 'state/feed/feed/held.json'), 'utf8')) as {
      envelope: { feed: unknown };
    };
    expect(stored.envelope.feed).toMatchObject({ sequence: 4 });

    // A restart with the origin gone still has it.
    await host.stop();
    origin.server.stop(true);
    const again = await boot(home, [key.spki], origin.url);
    const kept = await view(again);
    expect(kept.models).toEqual({ openai: ['gpt-6.3'] });
    const down = await view(again, 'POST', '/v1/feed/refresh');
    expect(down.status.last?.outcome).toBe('unreachable');
    expect(down.status.last?.sentence).toContain('kept the list from');
  }, 60_000);

  test('an origin that answers an error, a body that is not a feed, and a body past the size limit each leave a sentence and no feed', async () => {
    const key = await testKey();
    const home = join(await mkdtemp(join(tmpdir(), 'fy-feed-')), 'home');
    homes.push(join(home, '..'));
    const origin = loopbackOrigin('<html>a captive portal</html>');
    const host = await boot(home, [key.spki], origin.url);
    const read = async () => (await view(host, 'POST', '/v1/feed/refresh')).status;
    expect(host.plugins.get('feed')?.status).toBe('serving');

    expect((await read()).last).toMatchObject({ outcome: 'refused' });
    expect((await read()).last?.sentence).toContain('not a signed feed; no list held yet');

    origin.state.status = 503;
    expect((await read()).last?.sentence).toContain('the origin answered 503');
    origin.state.status = 200;

    origin.state.text = 'x'.repeat(FEED_MAX_BYTES + 1);
    expect((await read()).last?.sentence).toContain('larger than a feed may be');
    origin.state.chunked = true;
    expect((await read()).last?.sentence).toContain('larger than a feed may be');
    expect((await read()).state).toBe('none');
  }, 60_000);

  test('a kept feed that is damaged on disk reads as nothing held, and the next read replaces it', async () => {
    const key = await testKey();
    const home = join(await mkdtemp(join(tmpdir(), 'fy-feed-')), 'home');
    homes.push(join(home, '..'));
    await mkdir(join(home, 'state/feed/feed'), { recursive: true });
    await writeFile(
      join(home, 'home.json'),
      JSON.stringify({ format: 1, createdBy: '5.0.0', createdAt: '2026-12-11T00:00:00Z' }),
      { mode: 0o600 },
    );
    await writeFile(join(home, 'state/feed/feed/held.json'), '{ not json', { mode: 0o600 });
    const origin = loopbackOrigin(body(await signed(key, liveFeed({ sequence: 9 }))));
    const host = await boot(home, [key.spki], origin.url);
    const read = await eventually(
      () => view(host),
      value => value.status.last !== undefined,
    );
    expect(read.status).toMatchObject({ state: 'fresh', sequence: 9, last: { outcome: 'updated' } });
  }, 60_000);
});
