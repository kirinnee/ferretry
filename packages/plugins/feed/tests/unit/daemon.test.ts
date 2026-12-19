import { describe, expect, test } from 'bun:test';
import type { JobSpec } from '@ferretry/kernel/contract';
import type { DaemonImplementation, Manifest } from '@ferretry/kernel/manifest';
import { device, ferret, fixedClock, testHost } from '@ferretry/kernel/testing';
import { hours } from '@ferretry/std';
import { FEED_HELD, FeedChanged, FeedPort, FeedViewSchema } from '../../contract/index.ts';
import { feedDaemon, FEED_READ_JOB } from '../../daemon/index.ts';
import { body, DAY, NOW, rawFeed, signed, testKey, type TestKey } from './support.ts';

const ORIGIN = 'https://feed.test';

/** A feed origin the test controls: what it serves next, what was asked, and an optional gate to hold a read open. */
function origin() {
  const served: { status: number; text: string; fail?: boolean } = { status: 200, text: '' };
  const asked: string[] = [];
  let gate: Promise<void> | undefined;
  return {
    asked,
    serve: (text: string, status = 200) => Object.assign(served, { status, text, fail: false }),
    unreachable: () => Object.assign(served, { fail: true }),
    holdOpen: (until: Promise<void>) => {
      gate = until;
    },
    fetch: async (url: URL): Promise<Response> => {
      asked.push(url.toString());
      await gate;
      if (served.fail) throw new Error('connection refused');
      return new Response(served.text, { status: served.status });
    },
  };
}

async function feedHost(options: { keys?: readonly string[]; key?: TestKey } = {}) {
  const key = options.key ?? (await testKey());
  const served = origin();
  const scheduled: JobSpec[] = [];
  const daemon = feedDaemon({ keys: options.keys ?? [key.spki], origin: ORIGIN });
  const recording = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) =>
      daemon.build?.({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          jobs: {
            ...ctx.kernel.jobs,
            add: (job: JobSpec) => {
              scheduled.push(job);
              ctx.kernel.jobs.add(job);
            },
          },
        },
      } as typeof ctx) as never,
  } as unknown as DaemonImplementation<Manifest>;
  const clock = fixedClock(new Date(NOW).toISOString());
  const host = await testHost({ plugins: [recording], clock, fetch: served.fetch });
  const view = async (as = device('phone')) =>
    FeedViewSchema.parse((await host.request('GET', '/v1/feed', { as })).json());
  return { host, key, served, scheduled, clock, view };
}

const changed = (host: { published: readonly { event: string }[] }) =>
  host.published.filter(entry => entry.event === FeedChanged.name).length;

describe('the hourly read', () => {
  test('is registered as one job that runs every hour, from boot', async () => {
    const { host, scheduled } = await feedHost();
    expect(scheduled.map(job => [job.id, job.schedule])).toEqual([[FEED_READ_JOB, { every: hours(1) }]]);
    expect(host.jobIds()).toEqual([FEED_READ_JOB]);
    await host.stop();
  });

  test('a run reads the origin, keeps the good feed, says the models, and tells the app once', async () => {
    const { host, key, served, view } = await feedHost();
    expect((await view()).status.state).toBe('none');
    served.serve(body(await signed(key)));

    await host.runJob(FEED_READ_JOB);
    await host.settle();

    const read = await view();
    expect(served.asked).toEqual([`${ORIGIN}/feed.json`]);
    expect(read.models).toEqual({ anthropic: ['claude-fable-5-2'], openai: ['gpt-6.2-sol', 'gpt-6.1-sol'] });
    expect(read.status).toMatchObject({ state: 'fresh', sequence: 5, modelCount: 3, last: { outcome: 'updated' } });
    expect(changed(host)).toBe(1);

    await host.runJob(FEED_READ_JOB);
    expect((await view()).status.last?.outcome).toBe('unchanged');
    expect(changed(host)).toBe(1);
    await host.stop();
  });

  test('after a restart the good feed is still held, with nothing fetched', async () => {
    const { host, key, served } = await feedHost();
    served.serve(body(await signed(key)));
    await host.runJob(FEED_READ_JOB);
    const restarted = await host.restart();
    served.unreachable();
    const port = restarted.provided(FeedPort);
    expect(await port.models('openai')).toEqual(['gpt-6.2-sol', 'gpt-6.1-sol']);
    expect(await port.models('nobody')).toEqual([]);
    expect(await port.models('__proto__')).toEqual([]);
    expect((await port.status()).state).toBe('fresh');
    await restarted.stop();
  });

  test('a feed kept on disk that no longer verifies is not trusted', async () => {
    const { host, key, served } = await feedHost();
    served.serve(body(await signed(key)));
    await host.runJob(FEED_READ_JOB);
    const folder = host.state('feed');
    const path = [...folder.files.keys()].find(name => name.endsWith('held.json')) as string;
    const stored = JSON.parse(folder.files.get(path) as string);
    stored.envelope.feed.models = { anthropic: ['claude-evil'] };
    folder.files.set(path, JSON.stringify(stored));
    const restarted = await host.restart();
    expect((await restarted.provided(FeedPort).status()).state).toBe('none');
    await restarted.stop();
  });

  test('the port names the feed, and its pin is a stub that says nothing', async () => {
    const { host } = await feedHost();
    const port = host.provided(FeedPort);
    expect(await port.pin('claude-code')).toBeUndefined();
    expect(FEED_HELD.path).toBe('feed/held.json');
    await host.stop();
  });
});

describe('a feed that is refused keeps the last good one, and says so', () => {
  async function withGood() {
    const world = await feedHost();
    world.served.serve(body(await signed(world.key, rawFeed({ sequence: 7 }))));
    await world.host.runJob(FEED_READ_JOB);
    await world.clock.advance(3 * 60 * 60 * 1000);
    return world;
  }
  const lastOf = async (world: Awaited<ReturnType<typeof withGood>>) => (await world.view()).status.last;

  async function expectKept(world: Awaited<ReturnType<typeof withGood>>, text: string, because: string) {
    world.served.serve(text);
    await world.host.runJob(FEED_READ_JOB);
    const last = await lastOf(world);
    expect(last?.outcome).toBe('refused');
    expect(last?.sentence).toContain(because);
    expect(last?.sentence).toContain('kept the list from 3 h ago');
    const read = await world.view();
    expect(read.status).toMatchObject({ state: 'fresh', sequence: 7 });
    expect(read.models.anthropic).toEqual(['claude-fable-5-2']);
    await world.host.stop();
  }

  test('a tampered feed', async () => {
    const world = await withGood();
    const good = await signed(world.key, rawFeed({ sequence: 8 }));
    await expectKept(
      world,
      body({ ...good, feed: { ...good.feed, models: { anthropic: ['claude-evil'] } } }),
      'signature does not verify',
    );
  });

  test('a rolled-back feed', async () => {
    const world = await withGood();
    await expectKept(
      world,
      body(await signed(world.key, rawFeed({ sequence: 6 }))),
      'older than the one held (sequence 6, held 7)',
    );
  });

  test('an expired feed', async () => {
    const world = await withGood();
    const expired = rawFeed({ sequence: 9, expires: new Date(NOW).toISOString() });
    await expectKept(world, body(await signed(world.key, expired)), 'expired');
  });

  test('a feed signed by a key this build does not hold', async () => {
    const world = await withGood();
    await expectKept(
      world,
      body(await signed(await testKey(), rawFeed({ sequence: 9 }))),
      'key this build does not trust',
    );
  });

  test('a body that is not a feed at all', async () => {
    const world = await withGood();
    await expectKept(world, '<html>captive portal</html>', 'not a signed feed');
  });

  test('an origin that answers an error, or does not answer', async () => {
    const world = await withGood();
    world.served.serve('nope', 503);
    await world.host.runJob(FEED_READ_JOB);
    expect((await lastOf(world))?.sentence).toContain('the origin answered 503');
    world.served.unreachable();
    await world.host.runJob(FEED_READ_JOB);
    expect(await lastOf(world)).toMatchObject({ outcome: 'unreachable' });
    expect((await lastOf(world))?.sentence).toContain('kept the list from 3 h ago');
    expect((await world.view()).status.state).toBe('fresh');
    await world.host.stop();
  });

  test('a good feed that outlives its expiry is still held, and shown as old', async () => {
    const world = await withGood();
    await world.clock.advance(8 * DAY);
    const status = (await world.view()).status;
    expect(status.state).toBe('stale');
    expect(status.sentence).toContain('past its expiry');
    await world.host.stop();
  });
});

describe('with no key compiled in', () => {
  test('a read says so in a sentence and asks nobody: nothing served could be accepted', async () => {
    const { host, key, served, view } = await feedHost({ keys: ['', ''] });
    served.serve(body(await signed(key)));
    await host.runJob(FEED_READ_JOB);
    expect((await view()).status).toMatchObject({
      state: 'none',
      last: {
        outcome: 'not-set-up',
        sentence: 'model feed not set up on this build: no key compiled in; the curated model lists stay in effect',
      },
    });
    expect(served.asked).toEqual([]);
    await host.stop();
  });

  test('the product build asks its own origin only once a key is compiled in', async () => {
    const { FEED_KEYS, FEED_ORIGIN } = await import('../../contract/index.ts');
    const compiled = FEED_KEYS.current !== '' || FEED_KEYS.next !== '';
    const asked: string[] = [];
    const host = await testHost({
      plugins: [feedDaemon()],
      fetch: async url => {
        asked.push(url.toString());
        return new Response('', { status: 404 });
      },
    });
    await host.runJob(FEED_READ_JOB);
    // Before the key pull request merges nothing could be accepted, so nothing is asked; after it, the read goes out.
    if (compiled) expect(asked.length).toBeGreaterThan(0);
    else expect(asked).toEqual([]);
    for (const url of asked) expect(url.startsWith(FEED_ORIGIN)).toBe(true);
    expect(host.jobIds()).toEqual([FEED_READ_JOB]);
    await host.stop();
  });
});

describe('Refresh', () => {
  test('reads now and answers what it found; a person and a ferret may both ask', async () => {
    const { host, key, served } = await feedHost();
    served.serve(body(await signed(key)));
    const refreshed = await host.request('POST', '/v1/feed/refresh', { as: device('phone') });
    expect(refreshed.status).toBe(200);
    expect(FeedViewSchema.parse(refreshed.json()).status.last?.outcome).toBe('updated');
    const again = await host.request('POST', '/v1/feed/refresh', { as: ferret('F1') });
    expect(FeedViewSchema.parse(again.json()).status.last?.outcome).toBe('unchanged');
    expect((await host.request('GET', '/v1/feed', { as: ferret('F1') })).status).toBe(200);
    await host.stop();
  });

  test('a refresh that finds a bad feed is still a 200 whose status carries the sentence', async () => {
    const { host, served } = await feedHost();
    served.serve('garbage');
    const refreshed = FeedViewSchema.parse(
      (await host.request('POST', '/v1/feed/refresh', { as: device('phone') })).json(),
    );
    expect(refreshed.status.last?.sentence).toContain('not a signed feed');
    await host.stop();
  });

  test('pressing it during the hourly read joins that read: the origin is asked once', async () => {
    const { host, key, served } = await feedHost();
    served.serve(body(await signed(key)));
    let release = () => {};
    served.holdOpen(new Promise<void>(resolve => (release = resolve)));
    const hourly = host.runJob(FEED_READ_JOB);
    const pressed = host.request('POST', '/v1/feed/refresh', { as: device('phone') });
    await Bun.sleep(10);
    release();
    await hourly;
    expect((await pressed).status).toBe(200);
    expect(served.asked).toHaveLength(1);
    await host.stop();
  });
});

describe('the routes', () => {
  test('a device without fleet use may not read or refresh', async () => {
    const { host } = await feedHost();
    const without = device('limited', []);
    expect((await host.request('GET', '/v1/feed', { as: without })).status).toBe(403);
    expect((await host.request('POST', '/v1/feed/refresh', { as: without })).status).toBe(403);
    await host.stop();
  });
});
