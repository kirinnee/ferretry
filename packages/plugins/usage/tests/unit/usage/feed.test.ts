import { describe, expect, test } from 'bun:test';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { buildFeed } from '../../../daemon/lib/feed/index.ts';
import { NOW_MS } from './provider-quota/fixtures.ts';

const word = (id: string, status: string, usage: Partial<LoginView['usage']> = {}): LoginView =>
  ({
    ...sampleLogin('x'),
    id,
    status: { ...sampleLogin('x').status, word: status },
    usage: { fiveHour: {}, weekly: {}, ...usage },
  }) as LoginView;

function feedOf(initial: readonly LoginView[], panes: readonly object[] = []) {
  const clock = { t: NOW_MS };
  const world = { logins: initial, fail: false, lists: 0, watches: 0, readings: new Map<string, unknown>(), panes };
  const feed = buildFeed({
    kernel: { clock: { nowMs: () => clock.t } } as never,
    logins: {
      list: async () => {
        world.lists += 1;
        if (world.fail) throw new Error('down');
        return { logins: world.logins };
      },
    } as never,
    ferrets: { paneLimits: async () => world.panes } as never,
    quota: {
      overlay: (login: string) => world.readings.get(login),
      watch: async () => {
        world.watches += 1;
      },
    } as never,
  });
  return { feed, clock, world };
}
const rows = async (feed: ReturnType<typeof feedOf>['feed']) => (await feed.document()).accounts;

describe('a login as a feed row', () => {
  test('carries both windows bounded to 100 with their resets, and leaves an unmeasured window absent, never 0%', async () => {
    const usage = { fiveHour: { usedPercent: 250, resetsAt: '2026-11-01T00:00:00.000Z' }, weekly: {} };
    const [row] = await rows(feedOf([word('a', 'ready', usage as never)]).feed);
    expect(row).toMatchObject({
      agent: 'a',
      ok: true,
      authOk: true,
      availability: 'available',
      unavailable: false,
      atLimit: true,
      fiveHourPercent: 100,
      fiveHourResetAt: Date.parse('2026-11-01T00:00:00.000Z'),
    });
    expect(row).not.toHaveProperty('weeklyPercent', 0);
    expect(row?.weeklyPercent).toBeUndefined();
  });

  test('says nothing about availability while a check has not concluded, and an auth problem when signed out', async () => {
    const [checking, out] = await rows(feedOf([word('c', 'checking'), word('o', 'needs_sign_in')]).feed);
    expect(checking).toEqual({ agent: 'c', ok: false });
    expect(out).toMatchObject({
      unavailable: true,
      unavailableReason: 'auth',
      availability: 'unavailable',
      authOk: false,
    });
  });

  test('reads a login a live pane proves spent as at its limit until the reset the harness gave, but only a signed-in login is relabelled', async () => {
    const retryAt = NOW_MS + 5_000;
    const panes = [
      { ferret: 'f', login: 'a', notice: 'limit', spend: true, retryAt },
      { ferret: 'g', login: 'o', notice: 'limit', spend: true, retryAt },
    ];
    const { feed, clock } = feedOf([word('a', 'ready'), word('o', 'needs_sign_in'), word('free', 'ready')], panes);
    const [a, o, free] = await rows(feed);
    expect(a).toMatchObject({ atLimit: true, unavailableReason: 'spend_limit', retryAt });
    expect(o).toMatchObject({ atLimit: true, unavailableReason: 'auth' });
    expect(free).toMatchObject({ atLimit: false });
    clock.t += 6_000;
    expect(await feed.paneLimits()).toEqual([]);
  });

  test('lays the latest provider reading over the cached row: its windows, an at-limit it states, its money; nothing it did not state', async () => {
    const { feed, world } = feedOf([word('a', 'ready', { fiveHour: { usedPercent: 10 } } as never)]);
    expect((await rows(feed))[0]).toMatchObject({ fiveHourPercent: 10 });
    world.readings.set('a', {
      via: 'endpoint',
      exhausted: true,
      windows: [
        { label: 'week', usedPercent: 120 },
        { label: 'month', unit: 'usd', used: 7 },
      ],
      balance: { amount: 3, currency: 'USD' },
      spend: { amountUsd: 99 },
    });
    expect((await rows(feed))[0]).toMatchObject({
      fiveHourPercent: 10,
      weeklyPercent: 100,
      atLimit: true,
      balance: { amount: 3, currency: 'USD' },
      spendUsd: 7,
    });
  });
});

describe('the cached feed', () => {
  test('reads once for five minutes, again after, and at once after a login comes or goes', async () => {
    const { feed, clock, world } = feedOf([word('a', 'ready')]);
    await feed.document();
    clock.t += 299_000;
    await feed.document();
    expect(world.lists).toBe(1);
    clock.t += 1_000;
    await feed.document();
    expect(world.lists).toBe(2);
    feed.invalidate();
    world.logins = [word('a', 'ready'), word('b', 'ready')];
    expect((await rows(feed)).map(row => row.agent)).toEqual(['a', 'b']);
  });

  test('keeps the last good snapshot when a read fails, and waits a whole period before trying again', async () => {
    const { feed, clock, world } = feedOf([word('a', 'ready')]);
    await feed.document();
    world.fail = true;
    clock.t += 300_000;
    expect((await rows(feed)).map(row => row.agent)).toEqual(['a']);
    clock.t += 299_000;
    await feed.document();
    expect(world.lists).toBe(2);
    clock.t += 1_000;
    await feed.document();
    expect(world.lists).toBe(3);
  });

  test('a login that moves while a read is in flight is not in it, so the next read probes again', async () => {
    const { feed, world } = feedOf([word('a', 'ready')]);
    const reading = feed.document();
    feed.invalidate();
    await reading;
    await feed.document();
    expect(world.lists).toBe(2);
  });

  test('shares one read between concurrent readers; only a watched read asks the quota reader to watch', async () => {
    const { feed, world } = feedOf([word('a', 'ready')]);
    await Promise.all([feed.document(), feed.view({ watched: false }), feed.view({ watched: true })]);
    expect([world.lists, world.watches]).toEqual([1, 1]);
  });

  test('is stale with no accounts before the first success, then carries its instant', async () => {
    const { feed, world } = feedOf([]);
    world.fail = true;
    expect(await feed.view({ watched: false })).toEqual({ stale: true, accounts: [] });
    expect(await feed.document()).toEqual({ at: 0, ready: false, accounts: [] });
    world.fail = false;
    feed.invalidate();
    expect(await feed.view({ watched: false })).toEqual({
      at: new Date(NOW_MS).toISOString(),
      stale: false,
      accounts: [],
    });
  });
});

describe('the pane limits', () => {
  test('keep one per login: no reset time outranks a timed one, then the latest reset wins; a runtime stands in for a missing login', async () => {
    const timed = (ferret: string, login: string | undefined, retryAt?: number) => ({
      ferret,
      ...(login ? { login } : { runtime: 'rt' }),
      notice: ferret,
      spend: false,
      ...(retryAt ? { retryAt } : {}),
    });
    const { feed, world } = feedOf([]);
    world.panes = [
      timed('a', 'x', NOW_MS + 9),
      timed('b', 'x', NOW_MS + 20),
      timed('c', 'y', NOW_MS + 9),
      timed('d', 'y'),
      timed('e', undefined),
    ];
    expect((await feed.paneLimits()).map(limit => [limit.login ?? limit.runtime, limit.notice])).toEqual([
      ['x', 'b'],
      ['y', 'd'],
      ['rt', 'e'],
    ]);
  });
});

describe('the metrics text', () => {
  test('publishes families with an age of -1 before any collection, and drops a second row with the same labels', async () => {
    const empty = feedOf([]);
    empty.world.fail = true;
    expect(await empty.feed.metrics()).toContain('ferretry_usage_snapshot_age_seconds -1\n');
    const { feed } = feedOf([
      word('a"\n', 'ready', { fiveHour: { usedPercent: 30, resetsAt: '2026-11-01T00:00:00.000Z' } } as never),
      word('a"\n', 'ready'),
    ]);
    const text = await feed.metrics();
    expect(text).toContain('ferretry_accounts_total 1\n');
    expect(text).toContain('ferretry_account_usage_5h_percent{agent="a\\"\\n",provider=""} 30\n');
    expect(text).toContain('ferretry_account_usage_5h_reset_seconds{agent="a\\"\\n",provider=""} 1793491200\n');
  });
});
