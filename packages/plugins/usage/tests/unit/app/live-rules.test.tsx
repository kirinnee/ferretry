/**
 * THE RULES A PAGE CANNOT FORGET, held on the pages themselves (not only in the loop): events only make a page faster, so a page
 * where a ferret runs keeps today's 5 s (10 s on the Info card) with the event feed connected; a partial answer is read on after 5 s;
 * the Insights whole read hears no event and only its "Running now" line follows them; the overview reads quietly; a hidden Info
 * card reads nothing. Each of these was broken on purpose once and the test went red (see the PR text).
 */
import { describe, expect, it } from 'bun:test';
import { interact } from '@ferretry/app/testing';
import { ContextPanel } from '../../../app/features/context/context-panel.tsx';
import { GlobalAnalyticsPage } from '../../../app/features/analytics/global-analytics-page.tsx';
import { PackView } from '../../../app/features/time/pack-view.tsx';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { useLiveSpend } from '../../../app/lib/live-cost.ts';
import type { LiveCost } from '../../../contract/index.ts';
import { contextAnalysis, IDS } from './support/context-analysis.ts';
import { mountOpened, startClosed } from './support/folds.ts';
import { heldDaemon } from './support/held-client.ts';
import { pageClock } from './support/page-clock.ts';
import { rawResponse } from './support/analytics-rows.ts';
import { fakeClient } from './support/client.ts';
import { daemonConnection } from './support/shell.ts';
import { timeAnalysis } from './support/time-analysis.ts';
import { timePack } from './support/time-pack.ts';

const page = pageClock();
startClosed();
const NONE_LEFT = { kinds: new Set(), commands: new Set() } as never;

/** The same client with the event feed connected: `fire` is the daemon saying "something moved". */
const withFeed = <C extends object>(client: C) => {
  const heard = new Set<() => void>();
  return {
    client: Object.assign(client, {
      subscribe: (_event: unknown, listener: () => void) => (heard.add(listener), () => void heard.delete(listener)),
      feed: { isLive: () => true, subscribeLive: () => () => undefined },
    }) as never,
    fire: () => {
      for (const listener of [...heard]) listener();
    },
    heard,
  };
};

const fig = (usdMicros: number) => ({ usdMicros, calls: 1, unpricedCalls: 0 });
const windows = { '1h': fig(1), '24h': fig(2), '7d': fig(3) };
const cost = (state: string): LiveCost => ({
  v: 1,
  computedAt: '2026-12-21T10:00:00.000Z',
  estimate: true,
  note: 'An API-equivalent estimate.',
  windows,
  sessions: [
    {
      id: 'f1' as never,
      name: 'wren',
      lead: 'f1' as never,
      login: 'Marin',
      state,
      status: 'read',
      windows,
      total: fig(4),
    },
  ],
  leads: [],
  logins: [],
  models: [],
  coverage: { sessions: 1, read: 1, pending: 0, unreadable: 0, omitted: 0, partial: 0, notAsked: 0 },
});

describe('usage#0 pages keep today’s pace while a ferret runs, the event feed connected', () => {
  it('Pack: a lane runs a long command (no new line, so no event): read about every 5 s', async () => {
    const base = timePack();
    const daemon = heldDaemon(() =>
      timePack({ lanes: base.lanes.map(lane => (lane.ferret === base.ferret ? { ...lane, live: true } : lane)) }),
    );
    const feed = withFeed(daemon);
    const view = await mountOpened(
      <PackView
        client={feed.client}
        open={() => undefined}
        shown
        subject="f-milo"
        unit="time"
        left={NONE_LEFT}
        onLeft={() => undefined}
      />,
    );
    await page.wait(50);
    const before = daemon.asked.length;
    await page.wait(55_000);
    await view.unmount();
    expect(daemon.asked.length - before).toBeGreaterThanOrEqual(9);
  });

  it('Time: the same', async () => {
    const daemon = heldDaemon(() => timeAnalysis({ live: true } as never));
    const feed = withFeed(daemon);
    const view = await mountOpened(<TimePanel client={feed.client} subject="f-mara" />);
    await page.wait(50);
    const before = daemon.called.length;
    await page.wait(55_000);
    await view.unmount();
    expect(daemon.called.length - before).toBeGreaterThanOrEqual(9);
  });

  it('Context keeps today’s 5 s with the feed connected, partial answer or whole', async () => {
    const reads = async (partial: boolean): Promise<number> => {
      const answer = {
        ...contextAnalysis('pack'),
        partial: partial ? { why: 'Only some ferrets were read.', readFerrets: 1, ofFerrets: 3 } : null,
      };
      const daemon = heldDaemon(() => answer);
      const feed = withFeed(daemon);
      const view = await mountOpened(<ContextPanel client={feed.client} subject={IDS.mara} initialScope="pack" />);
      await page.wait(10_000);
      const before = daemon.asked.length + daemon.called.length;
      await page.wait(12_000);
      await view.unmount();
      return daemon.asked.length + daemon.called.length - before;
    };
    // Past the first reads: two more in 12 s. Context has no way to tell that a ferret runs, so its timer is always 5 s, and the
    // partial flag is still told to the loop (a minute there would be the break).
    expect(await reads(true)).toBeGreaterThanOrEqual(2);
    expect(await reads(false)).toBeGreaterThanOrEqual(2);
  });

  it('the Info card: a running ferret keeps its 10 s, and a card where nothing runs waits the minute once the daemon has spoken', async () => {
    const reads = async (state: string, daemonSpoke: boolean): Promise<number> => {
      let calls = 0;
      const feed = withFeed({
        call: async () => {
          calls += 1;
          return cost(state);
        },
      });
      const Card = () => <p>{useLiveSpend(feed.client, 'f1').kind}</p>;
      const view = await mountOpened(<Card />);
      // The daemon says "something moved" once: from then on it is known to speak, and an idle card may rest a minute.
      if (daemonSpoke) feed.fire();
      await page.wait(10_500);
      await view.unmount();
      return calls;
    };
    expect(await reads('working', true)).toBeGreaterThanOrEqual(2);
    // The first read, the one the event asked for (2.5 s later) and, because that one found nothing new, the confirm read 3 s after it
    // (the daemon may not have re-read the file yet); then the minute.
    expect(await reads('stopped', true)).toBe(3);
  });

  it('the Info card: answers that differ ONLY by the moment they were computed are not a change, so the confirm read follows an event read (red before: computedAt made every read "changed")', async () => {
    let calls = 0;
    const feed = withFeed({
      call: async () => {
        calls += 1;
        // A new computedAt on every read, as the daemon sends it; the figures stay the same.
        return { ...cost('stopped'), computedAt: new Date(Date.UTC(2026, 11, 21, 10, 0, calls)).toISOString() };
      },
    });
    const Card = () => <p>{useLiveSpend(feed.client, 'f1').kind}</p>;
    const view = await mountOpened(<Card />);
    feed.fire();
    await page.wait(8_000);
    await view.unmount();
    // The first read, the one the event asked for, and the confirm read after it: three, the same as when the moment never changed.
    expect(calls).toBe(3);
  });

  it('the Info card on an OLDER daemon (the feed is live, no event ever comes): never slower than today, so an idle card still reads every 10 s', async () => {
    let calls = 0;
    const feed = withFeed({
      call: async () => {
        calls += 1;
        return cost('stopped');
      },
    });
    const Card = () => <p>{useLiveSpend(feed.client, 'f1').kind}</p>;
    const view = await mountOpened(<Card />);
    await page.wait(10_500);
    await view.unmount();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('the Info card in a hidden tab reads nothing, however often the daemon speaks', async () => {
    let calls = 0;
    const feed = withFeed({
      call: async () => {
        calls += 1;
        return cost('working');
      },
    });
    const Card = () => <p>{useLiveSpend(feed.client, 'f1').kind}</p>;
    const view = await mountOpened(<Card />);
    await page.wait(50);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await interact(() => document.dispatchEvent(new Event('visibilitychange')));
    const before = calls;
    for (let n = 0; n < 20; n += 1) {
      feed.fire();
      await page.wait(3_000);
    }
    await view.unmount();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    expect(calls - before).toBe(0);
  });
});

describe('usage#0 the Insights overview', () => {
  const overview = async () => {
    const client = fakeClient({
      'GET /v1/usage/insights': () => rawResponse([]),
      'GET /v1/usage/cost': () => cost('working'),
    });
    const feed = withFeed(client);
    const view = await mountOpened(
      <GlobalAnalyticsPage
        connection={daemonConnection({ daemonId: 'daemon-a' })}
        client={feed.client}
        onNavigate={() => undefined}
        now={() => new Date('2026-12-21T10:00:00.000Z')}
        initialQuery={null}
      />,
    );
    await page.wait(200);
    return { client, feed, view };
  };
  const count = (client: ReturnType<typeof fakeClient>, route: string): number =>
    client.calls.filter(call => call.route === route).length;

  it('hears the daemon for its "Running now" line only: the whole read stays on its minute', async () => {
    const { client, feed, view } = await overview();
    const whole = count(client, 'GET /v1/usage/insights');
    const running = count(client, 'GET /v1/usage/cost');
    expect(whole).toBeGreaterThan(0);
    for (let n = 0; n < 8; n += 1) {
      feed.fire();
      await page.wait(5_000);
    }
    await view.unmount();
    // 40 s of events: not one more whole read, and the running line was read again (at most one read in 5 s, the loop's own gap).
    expect(count(client, 'GET /v1/usage/insights')).toBe(whole);
    expect(count(client, 'GET /v1/usage/cost')).toBeGreaterThan(running);
  });

  it('HIDDEN: the daemon speaks every 2.5 s for a minute (the most it ever does) and the "Running now" line is not read once in a hidden tab (the count while shown is the HARD CEILING case below)', async () => {
    const { client, feed, view } = await overview();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    await page.wait(6_000);
    const hiddenFrom = count(client, 'GET /v1/usage/cost');
    for (let n = 0; n < 24; n += 1) {
      feed.fire();
      await page.wait(2_500);
    }
    await view.unmount();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    expect(count(client, 'GET /v1/usage/cost') - hiddenFrom).toBe(0);
  });

  describe('the "Running now" line as the answer moves', () => {
    /** The daemon's answer with a spend that the test moves; the time it was computed moves on every read, as the daemon's does. */
    const moving = () => {
      const state = { micros: 1_000_000, reads: 0 };
      const answer = (): LiveCost => {
        state.reads += 1;
        const figure = { usdMicros: state.micros, calls: 1, unpricedCalls: 0 };
        const base = cost('working');
        return {
          ...base,
          computedAt: new Date(Date.UTC(2026, 11, 21, 10, 0, state.reads)).toISOString(),
          windows: { '1h': figure, '24h': figure, '7d': figure },
          sessions: base.sessions.map(session => ({
            ...session,
            windows: { '1h': figure, '24h': figure, '7d': figure },
            total: figure,
          })),
        };
      };
      const client = fakeClient({ 'GET /v1/usage/insights': () => rawResponse([]), 'GET /v1/usage/cost': answer });
      return { client, state };
    };
    const mountOverview = async (client: ReturnType<typeof fakeClient>) => {
      const feed = withFeed(client);
      const view = await mountOpened(
        <GlobalAnalyticsPage
          connection={daemonConnection({ daemonId: 'daemon-a' })}
          client={feed.client}
          onNavigate={() => undefined}
          now={() => new Date('2026-12-21T10:00:00.000Z')}
          initialQuery={null}
        />,
      );
      await page.wait(200);
      return { feed, view };
    };
    const costCalls = (client: ReturnType<typeof fakeClient>): number =>
      client.calls.filter(call => call.route === 'GET /v1/usage/cost').length;

    it('the compare keeps the last answer OUTSIDE the state: a number that moved once, then an event with the same number, is read twice (the read and its confirm), not once', async () => {
      const { client, state } = moving();
      const { feed, view } = await mountOverview(client);
      await page.wait(6_000);
      state.micros = 2_000_000;
      let from = costCalls(client);
      feed.fire();
      await page.wait(6_000);
      // The number moved: one read, and it found news, so no confirm follows.
      expect(costCalls(client) - from).toBe(1);
      from = costCalls(client);
      feed.fire();
      await page.wait(12_000);
      await view.unmount();
      // Nothing moved but the moment the answer was computed: the read AND the confirm read after it.
      expect(costCalls(client) - from).toBe(2);
    });

    it('HARD CEILING while the number moves on every read: events every 2.5 s for 57.5 s, at most 12 reads of the line (one in 5 s); the whole read a minute after the first adds its own', async () => {
      const { client, state } = moving();
      const { feed, view } = await mountOverview(client);
      const from = costCalls(client);
      for (let n = 0; n < 23; n += 1) {
        state.micros += 1_000_000;
        feed.fire();
        await page.wait(2_500);
      }
      const shown = costCalls(client) - from;
      await view.unmount();
      expect(shown).toBeLessThanOrEqual(12);
      expect(shown).toBeGreaterThanOrEqual(8);
    });

    it('NO JUMPING: the numbers change in place: the same line, the same open row, the same focus after the answer moved three times', async () => {
      const { client, state } = moving();
      const { feed, view } = await mountOverview(client);
      await page.wait(6_000);
      const line = document.querySelector('[data-analytics-running]');
      expect(line).not.toBeNull();
      const toggle = document.querySelector<HTMLElement>('[data-fold-toggle]');
      expect(toggle).not.toBeNull();
      toggle?.click();
      await page.wait(300);
      const open = document.querySelectorAll('[aria-expanded="true"]').length;
      toggle?.focus();
      const said = line?.textContent ?? '';
      for (let n = 1; n <= 3; n += 1) {
        state.micros += 1_000_000;
        feed.fire();
        await page.wait(6_000);
        expect(document.querySelector('[data-analytics-running]')).toBe(line);
        expect(document.querySelectorAll('[aria-expanded="true"]').length).toBe(open);
        expect(document.activeElement).toBe(toggle);
      }
      await view.unmount();
      // And the line really did say the new number, in the same place.
      expect(line?.textContent ?? '').not.toBe(said);
    });
  });

  it('reads on its own rhythm quietly: no read of it can raise an unlock prompt', async () => {
    const { client, view } = await overview();
    await view.unmount();
    const own = client.calls.filter(call => call.route.startsWith('GET /v1/usage/'));
    expect(own.length).toBeGreaterThan(0);
    for (const call of own)
      expect({ route: call.route, quiet: (call as { quiet?: boolean }).quiet }).toEqual({
        route: call.route,
        quiet: true,
      });
  });
});
