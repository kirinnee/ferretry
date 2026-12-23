import { describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { HomeLeftPanel } from '../../../app/home/home-left-panel.tsx';
import { HomePausedPanel } from '../../../app/home/home-paused-panel.tsx';
import { HomeSignedOutPanel } from '../../../app/home/home-signed-out-panel.tsx';
import { pausedLines, pausedWhy, startsAgain } from '../../../app/lib/home-logins-model.ts';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const env = {
  now: () => Date.now(),
  schedule: (run: () => void) => {
    const handle = setTimeout(run, 0);
    return () => clearTimeout(handle);
  },
};
const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
};

type Period = { startsAt: string; trigger?: number; hard?: number; spentUsd?: number; level: string; resetsAt: string };
/** A login whose budget the daemon says is held (or not): the fact the line is made from. */
const budgeted = (id: string, budget: { level: string; measured?: boolean; daily?: Period; weekly?: Period }) =>
  login({
    id,
    store: 'environment',
    label: id,
    email: undefined,
    environment: {
      preset: { id, label: id, docs: 'x' },
      variables: [],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'x' },
    },
    budget: { timeZone: 'UTC', timeZoneSet: true, unpriced: 0, measured: true, ...budget },
  });
const daily = (level: string, limit = 20, hours = 1): Period => ({
  trigger: limit,
  spentUsd: limit + 1,
  level,
  startsAt: iso(NOW - 3_600_000),
  resetsAt: iso(NOW + hours * 3_600_000),
});

describe('pausedLines: from the budget each login row carries', () => {
  it('holds a login whose budget is over its trigger, with the limit and the reset of the period that holds it', () => {
    const lines = pausedLines([
      budgeted('openrouter', { level: 'over_trigger', daily: daily('over_trigger', 20) }),
      budgeted('fine', { level: 'ok', daily: daily('ok') }),
      login({ id: 'nobudget' }),
    ]);
    expect(lines).toEqual([
      {
        id: 'openrouter',
        title: 'openrouter is paused by your limit',
        period: 'daily',
        limitUsd: 20,
        resetsAtMs: NOW + 3_600_000,
      },
    ]);
  });

  it('says the hard limit when it is the one reached, and lets the worse of two periods speak', () => {
    const [line] = pausedLines([
      budgeted('glm', {
        level: 'over_hard',
        daily: daily('over_trigger', 20),
        weekly: {
          trigger: 50,
          hard: 80,
          spentUsd: 90,
          level: 'over_hard',
          startsAt: iso(NOW - 3_600_000),
          resetsAt: iso(NOW + 3 * 86_400_000),
        },
      }),
    ]);
    expect(line).toMatchObject({ period: 'weekly', limitUsd: 80 });
  });

  it('holds nothing while the meter has not read yet', () => {
    expect(
      pausedLines([budgeted('x', { level: 'over_trigger', measured: false, daily: daily('over_trigger') })]),
    ).toEqual([]);
  });

  it('puts the hold in words in the viewer’s zone, with the day when it is not within a day', () => {
    const [line] = pausedLines([budgeted('a', { level: 'over_trigger', daily: daily('over_trigger', 20) })]);
    if (line === undefined) throw new Error('line expected');
    expect(pausedWhy(line, NOW, 'UTC')).toBe('You set $20 a day and it is spent. It starts again at 1:00 PM.');
    expect(pausedWhy({ ...line, period: 'weekly', limitUsd: 12.5, resetsAtMs: NOW + 3 * 86_400_000 }, NOW, 'UTC')).toBe(
      'You set $12.50 a week and it is spent. It starts again at Sat 12:00 PM.',
    );
    expect(startsAgain(Date.parse('2026-12-24T00:00:00.000Z'), Date.parse('2026-12-23T20:00:00.000Z'), 'UTC')).toBe(
      '12:00 AM',
    );
  });
});

function Count() {
  const total = useNeedsTotal();
  return <p data-count>{`${String(total.count)}|${total.reading ? 'reading' : 'done'}|${total.failed.join(',')}`}</p>;
}
const count = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-count]')?.textContent;

describe('Paused by your limit (home.needs)', () => {
  it('counts nothing before the first read, then one line per held login, with its button', async () => {
    let release: (() => void) | undefined;
    const client = scripted({
      'GET /v1/logins': () =>
        new Promise(resolve => {
          release = () =>
            resolve(loginList(budgeted('openrouter', { level: 'over_trigger', daily: daily('over_trigger', 20) })));
        }),
    }) as never;
    noteClientDaemon(client, 'alpha');
    const store = new HomeLogins(client, env, undefined);
    const view = await mount(
      <NeedsBoard>
        <HomePausedPanel client={client} now={() => NOW} store={store} />
        <Count />
      </NeedsBoard>,
    );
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

  it('draws nothing when no login is held, and says it could not check when the first read fails', async () => {
    const calm = scripted({ 'GET /v1/logins': loginList(login({ id: 'a' })) }) as never;
    const first = await mount(
      <NeedsBoard>
        <HomePausedPanel client={calm} store={new HomeLogins(calm, env, undefined)} />
        <Count />
      </NeedsBoard>,
    );
    await settle();
    expect(count(first.container)).toBe('0|done|');
    expect(first.container.querySelector('.fy-need')).toBeNull();
    await first.unmount();
    const down = scripted({}) as never;
    const second = await mount(
      <NeedsBoard>
        <HomePausedPanel client={down} store={new HomeLogins(down, env, undefined)} />
        <Count />
      </NeedsBoard>,
    );
    await settle();
    expect(count(second.container)).toBe('0|done|limits');
    await second.unmount();
  });

  it('shares ONE read of GET /v1/logins with the other two panels', async () => {
    let calls = 0;
    const client = {
      call: async () => {
        calls += 1;
        return loginList(budgeted('openrouter', { level: 'over_trigger', daily: daily('over_trigger') }));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const view = await mount(
      <NeedsBoard>
        <HomeLeftPanel client={client} now={() => NOW} store={store} />
        <HomeSignedOutPanel client={client} store={store} />
        <HomePausedPanel client={client} now={() => NOW} store={store} />
      </NeedsBoard>,
    );
    await settle();
    expect(calls).toBe(1);
    expect(view.container.textContent).toContain('openrouter is paused by your limit');
    await view.unmount();
  });
});
