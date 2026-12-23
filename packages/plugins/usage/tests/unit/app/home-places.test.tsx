import { describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { interact, mount } from '@ferretry/app/testing';
import type { AnalyticsResponse, BudgetsView, SystemView } from '../../../contract/index.ts';
import { PausedPanel } from '../../../app/home/paused-panel.tsx';
import { pausedLines, pausedWhy, startsAgain } from '../../../app/home/paused-model.ts';
import { dayWords, spentWeek } from '../../../app/home/spent-model.ts';
import { readSpentWeek, SpentTodayPanel } from '../../../app/home/spent-today-panel.tsx';
import { computerFacts, ThisComputerPanel } from '../../../app/home/this-computer-panel.tsx';
import { readAnalyticsWindow } from '../../../app/features/analytics/analytics-overview-load.ts';
import { fetchAnalytics } from '../../../app/features/analytics/analytics-api.ts';
import { dayAggregate, rawResponse, rawRow } from './support/analytics-rows.ts';
import { fakeClient, refusingClient } from './support/client.ts';

const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
};
const NOW = new Date('2026-12-23T12:00:00.000Z');
const DAYS = ['17', '18', '19', '20', '21', '22', '23'].map(day => `2026-12-${day}`);

/** One `sum by (day)` answer over several days: `micros` null is "sessions, none priced", `known` is a lower bound. */
const sumByDay = (
  rows: readonly { day: string; sessions: number; micros: number | null; knownSum?: number }[],
): AnalyticsResponse => {
  const base = dayAggregate('x', 1, 1);
  if (base.kind !== 'aggregate') throw new Error('aggregate expected');
  const [one] = base.results;
  if (one === undefined) throw new Error('row expected');
  return {
    ...base,
    results: rows.map(row => ({
      ...one,
      labels: { day: row.day },
      sessions: row.sessions,
      equivalentApiCostUsdMicros: {
        value: row.micros,
        known: row.micros === null ? 0 : row.sessions,
        total: row.sessions,
        ...(row.knownSum === undefined ? {} : { knownSum: row.knownSum }),
      },
    })),
  };
};
const WEEK = sumByDay([
  { day: '2026-12-17', sessions: 3, micros: 3_100_000 },
  { day: '2026-12-18', sessions: 2, micros: 5_600_000 },
  { day: '2026-12-21', sessions: 4, micros: 6_020_000 },
  { day: '2026-12-23', sessions: 5, micros: 4_180_000 },
]);

describe('spentWeek (the words)', () => {
  it('draws a figure, the week and seven bars, today last, a quiet day as a true $0', () => {
    const week = spentWeek([WEEK], DAYS);
    expect(week.figure).toBe('$4.18');
    expect(week.weekWords).toBe('$18.90 in 7 days');
    expect(week.days.map(day => day.letter).join('')).toBe('TFSSMTW');
    expect(week.days[4]?.words).toBe('Mon Dec 21: $6.02');
    expect(week.days[2]?.words).toBe('Sat Dec 19: $0');
    expect(week.days[6]?.key).toBe('2026-12-23');
    expect(dayWords('2026-12-21')).toBe('Mon Dec 21');
  });

  it('never makes an unpriced day a $0: it says so, has no bar, and the week is "at least"', () => {
    const week = spentWeek(
      [
        sumByDay([
          { day: '2026-12-22', sessions: 2, micros: null },
          { day: '2026-12-23', sessions: 1, micros: 2_000_000 },
        ]),
      ],
      DAYS,
    );
    expect(week.days[5]).toMatchObject({ value: 0, cost: { kind: 'unpriced' } });
    expect(week.days[5]?.words).toBe('Tue Dec 22: no price for its sessions');
    expect(week.weekWords).toBe('at least $2.00 in 7 days');
  });

  it('has no figure when today has sessions and none could be priced, and says a partial day is "at least"', () => {
    const unknown = spentWeek([sumByDay([{ day: '2026-12-23', sessions: 3, micros: null }])], DAYS);
    expect(unknown.figure).toBeNull();
    expect(unknown.weekWords).toBe('$0.00 in 7 days'.replace('$0.00', 'at least $0.00'));
    const partial = spentWeek(
      [sumByDay([{ day: '2026-12-23', sessions: 3, micros: null, knownSum: 1_500_000 }])],
      DAYS,
    );
    expect(partial).toMatchObject({ figure: '$1.50', figureAtLeast: true });
    expect(partial.days[6]?.words).toBe('Wed Dec 23: at least $1.50');
  });
});

describe('Spent today (home.today)', () => {
  const panel = async (client: ReturnType<typeof fakeClient> | ReturnType<typeof refusingClient>) =>
    mount(<SpentTodayPanel client={client} now={() => NOW} refreshMs={60_000} />);

  it('says it is reading, then draws the figure, the week and its bars from ONE request', async () => {
    const waiting = await panel(fakeClient({ 'GET /v1/usage/insights': () => new Promise(() => undefined) }));
    expect(waiting.container.textContent).toContain('Reading');
    await waiting.unmount();
    const client = fakeClient({ 'GET /v1/usage/insights': WEEK });
    const view = await panel(client);
    await settle();
    expect(view.container.querySelector('.fy-spend__figure')?.textContent).toBe('$4.18');
    expect(view.container.textContent).toContain('$18.90 in 7 days');
    expect(view.container.querySelectorAll('.fy-week__bar')).toHaveLength(7);
    expect(view.container.querySelector('[aria-label="Mon Dec 21: $6.02"]')).not.toBeNull();
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]?.query?.['q']).toBe('sum by (day) {day="2026-12-*"}');
    await view.unmount();
  });

  it('reads one request per month the week touches', async () => {
    const client = fakeClient({ 'GET /v1/usage/insights': sumByDay([]) });
    await readSpentWeek(client, new Date('2027-01-03T12:00:00.000Z'), 'UTC');
    expect(client.calls.map(call => call.query?.['q']).sort()).toEqual([
      'sum by (day) {day="2026-12-*"}',
      'sum by (day) {day="2027-01-*"}',
    ]);
  });

  it('says a dash and "not available" when the machine does not answer, never $0', async () => {
    const view = await panel(refusingClient(503, 'daemon_unreachable', 'offline'));
    await settle();
    expect(view.container.querySelector('.fy-spend__figure')?.textContent).toBe('—');
    expect(view.container.textContent).toContain('not available');
    expect(view.container.querySelectorAll('.fy-week__bar')).toHaveLength(0);
    await view.unmount();
  });

  it('reads again on its own timer while on screen', async () => {
    const client = fakeClient({ 'GET /v1/usage/insights': WEEK });
    const view = await mount(<SpentTodayPanel client={client} now={() => NOW} refreshMs={20} />);
    await interact(() => new Promise(resolve => setTimeout(resolve, 90)));
    expect(client.calls.length).toBeGreaterThanOrEqual(3);
    await view.unmount();
    const after = client.calls.length;
    await interact(() => new Promise(resolve => setTimeout(resolve, 60)));
    expect(client.calls).toHaveLength(after);
  });

  it('costs one small request where the old raw read of a full machine cost fifteen pages', async () => {
    // A full machine: every day holds more sessions than one page of 100 rows.
    const page = Array.from({ length: 100 }, (_, at) => rawRow({ id: `s${String(at)}`, day: '2026-12-23' }));
    const old = fakeClient({
      'GET /v1/usage/insights': (call: { query?: Readonly<Record<string, string>> }) =>
        call.query?.['q']?.startsWith('sum by') === true
          ? dayAggregate('2026-12-23', 250, 250)
          : rawResponse(page, '{}', true),
    });
    await readAnalyticsWindow(query => fetchAnalytics(old, query), DAYS);
    expect(old.calls.length).toBe(15);
    const now = fakeClient({ 'GET /v1/usage/insights': WEEK });
    await readSpentWeek(now, NOW, 'UTC');
    expect(now.calls.length).toBe(1);
    expect(JSON.stringify(WEEK).length).toBeLessThan(JSON.stringify(rawResponse(page, '{}', true)).length * 2);
  });
});

const systemView = (over: Record<string, unknown> = {}): SystemView =>
  ({
    v: 1,
    at: '2026-12-23T12:00:00.000Z',
    headline: { kind: 'ok', tone: 'ok', text: 'fine' },
    load: { perCpu: 0.38, cpus: 8, problem: false },
    memory: { freeBytes: 25 * 1024 ** 3, totalBytes: 64 * 1024 ** 3, problem: false },
    disk: { freeBytes: 412 * 1024 ** 3, totalBytes: 900 * 1024 ** 3, problem: false },
    daemon: { rssBytes: 100, p99Ms: 4, keepingUp: true, problem: false },
    hold: null,
    ferrets: { known: false, why: 'macos' },
    history: [],
    waiting: { restarts: [], stopped: [] },
    ...over,
  }) as unknown as SystemView;

describe('This computer (home.today)', () => {
  it('says processor, memory and disk, and warns only where the daemon says problem', () => {
    expect(computerFacts(systemView())).toEqual([
      { label: 'Processor', value: '38% busy' },
      { label: 'Memory', value: '25 GB free' },
      { label: 'Disk', value: '412 GB free' },
    ]);
    const busy = computerFacts(systemView({ load: { perCpu: 0.91, cpus: 8, problem: true } }));
    expect(busy[0]).toEqual({ label: 'Processor', value: '91% busy', tone: 'warn' });
    const unknown = computerFacts(systemView({ memory: { freeBytes: null, totalBytes: null, problem: false } }));
    expect(unknown[1]).toEqual({ label: 'Memory', value: 'not known' });
    expect(computerFacts(undefined).map(fact => fact.value)).toEqual(['not known', 'not known', 'not known']);
  });

  it('reads once, links to System, and draws nothing before the answer', async () => {
    const client = fakeClient({ 'GET /v1/usage/system': systemView() });
    noteClientDaemon(client, 'alpha');
    const waiting = await mount(
      <ThisComputerPanel client={fakeClient({ 'GET /v1/usage/system': () => new Promise(() => undefined) })} />,
    );
    expect(waiting.container.textContent).toBe('');
    await waiting.unmount();
    const view = await mount(<ThisComputerPanel client={client} />);
    await settle();
    expect(view.container.textContent).toContain('38% busy');
    expect(view.container.querySelector('a.fy-hm__link')?.getAttribute('href')).toEndWith('/insights/system');
    expect(client.calls).toHaveLength(1);
    await view.unmount();
  });

  it('hides the card when the route is refused, and says "not known" when the machine just did not answer', async () => {
    const refused = await mount(<ThisComputerPanel client={refusingClient(404, 'not_found', 'no route')} />);
    await settle();
    expect(refused.container.textContent).toBe('');
    await refused.unmount();
    const silent = await mount(<ThisComputerPanel client={refusingClient(503, 'daemon_unreachable', 'offline')} />);
    await settle();
    expect(silent.container.textContent).toContain('not known');
    await silent.unmount();
  });
});

const budgets = (
  pauses: readonly { login: string; period?: 'daily' | 'weekly'; limitUsd?: number; resetsAtMs?: number }[],
): BudgetsView =>
  ({
    budgets: pauses.map(pause => ({
      login: pause.login,
      budget: { timeZone: 'UTC', timeZoneSet: true, level: 'over_trigger', unpriced: 0, measured: true },
      pause: {
        login: pause.login,
        phrase: 'x',
        pause: {
          period: pause.period ?? 'daily',
          level: 'over_trigger',
          limitUsd: pause.limitUsd ?? 20,
          resetsAtMs: pause.resetsAtMs ?? NOW.getTime() + 3_600_000,
          timeZone: 'UTC',
        },
      },
    })),
    limits: {},
    etag: 'e',
  }) as unknown as BudgetsView;

function Count() {
  const total = useNeedsTotal();
  return <p data-count>{`${String(total.count)}|${total.reading ? 'reading' : 'done'}|${total.failed.join(',')}`}</p>;
}
const withBoard = (client: ReturnType<typeof fakeClient> | ReturnType<typeof refusingClient>) => (
  <NeedsBoard>
    <PausedPanel client={client} now={() => NOW.getTime()} />
    <Count />
  </NeedsBoard>
);
const count = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-count]')?.textContent;

describe('Paused by your limit (home.needs)', () => {
  it('puts a hold in words, in the viewer’s zone, with the day when it is not today', () => {
    const [line] = pausedLines(budgets([{ login: 'openrouter', limitUsd: 20 }]));
    expect(line).toBeDefined();
    if (line === undefined) return;
    expect(pausedWhy(line, NOW.getTime(), 'UTC')).toBe(
      'You set $20 a day and it is spent. It starts again at 1:00 PM.',
    );
    expect(
      pausedWhy(
        { ...line, period: 'weekly', limitUsd: 12.5, resetsAtMs: NOW.getTime() + 3 * 86_400_000 },
        NOW.getTime(),
        'UTC',
      ),
    ).toBe('You set $12.50 a week and it is spent. It starts again at Sat 12:00 PM.');
    expect(startsAgain(Date.parse('2026-12-24T00:00:00.000Z'), Date.parse('2026-12-23T20:00:00.000Z'), 'UTC')).toBe(
      '12:00 AM',
    );
  });

  it('counts nothing before the first read, then one line per held login, named as Logins names it', async () => {
    let release: (() => void) | undefined;
    const client = fakeClient({
      'GET /v1/usage/budgets': () =>
        new Promise(resolve => {
          release = () => resolve(budgets([{ login: 'openrouter' }]));
        }),
      'GET /v1/logins': { format: 1, machine: 'box', logins: [] },
    });
    noteClientDaemon(client, 'alpha');
    const view = await mount(withBoard(client));
    await settle();
    expect(count(view.container)).toBe('0|reading|');
    release?.();
    await settle();
    expect(count(view.container)).toBe('1|done|');
    expect(view.container.textContent).toContain('openrouter is paused by your limit');
    expect(view.container.textContent).toContain('You set $20 a day and it is spent.');
    expect(view.container.textContent).toContain('Change');
    await view.unmount();
  });

  it('draws nothing and reads no names when no login is held', async () => {
    const client = fakeClient({ 'GET /v1/usage/budgets': budgets([]) });
    const view = await mount(withBoard(client));
    await settle();
    expect(count(view.container)).toBe('0|done|');
    expect(view.container.querySelector('.fy-need')).toBeNull();
    expect(client.calls.map(call => call.route)).toEqual(['GET /v1/usage/budgets']);
    await view.unmount();
  });

  it('says it could not check when the first read fails', async () => {
    const view = await mount(withBoard(refusingClient(503, 'daemon_unreachable', 'offline')));
    await settle();
    expect(count(view.container)).toBe('0|done|limits');
    await view.unmount();
  });

  it('reads again when Usage says a login was resumed, and stops listening when it leaves', async () => {
    let held = true;
    const heard = new Map<string, () => void>();
    const base = fakeClient({
      'GET /v1/usage/budgets': () => budgets(held ? [{ login: 'openrouter' }] : []),
      'GET /v1/logins': { format: 1, machine: 'box', logins: [] },
    });
    const client = {
      ...base,
      subscribe: (event: { name: string }, listener: () => void) => {
        heard.set(event.name, listener);
        return () => heard.delete(event.name);
      },
    } as never;
    const view = await mount(withBoard(client));
    await settle();
    expect(count(view.container)).toBe('1|done|');
    held = false;
    heard.get('usage.login-resumed')?.();
    await settle();
    expect(count(view.container)).toBe('0|done|');
    await view.unmount();
    expect(heard.size).toBe(0);
  });
});
