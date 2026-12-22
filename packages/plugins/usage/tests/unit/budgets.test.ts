import { afterEach, describe, expect, test } from 'bun:test';
import type { FerretState } from '@ferretry/core-ferrets/contract';
import { type FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { Instant } from '@ferretry/std';
import {
  type Budget,
  BudgetReached,
  type BudgetsView,
  LoginPaused,
  LoginResumed,
  PAUSE_TOLD_STATE,
  PAUSES_STATE,
  UsagePort,
} from '../../contract/index.ts';
import { rate, setRates, turn, usageAt } from '../support/usage-host.ts';

let stop: (() => Promise<void>) | undefined;
afterEach(async () => await stop?.());

/** Wednesday noon; $1 is 100,000 tokens in at the test rate of $10 per million. */
const AT = '2026-12-16T11:00:00.000Z';
const dollars = (amount: number, at = AT, more: { turn?: number; model?: string } = {}) =>
  turn(at, { inputTokens: amount * 100_000, outputTokens: 0, ...more });

async function machine(budgets: Readonly<Record<string, Budget>>, more: { timeZone?: string } = {}) {
  const made = await usageAt({ config: { 'usage.yaml': { timeZone: 'UTC', budgets, ...more } } });
  let { host } = made;
  stop = async () => await host.stop();
  await setRates(host, rate({ rates: { ...rate().rates, input: 10_000_000 } }));
  return {
    ...made,
    host: () => host,
    restart: async () => {
      host = await host.restart();
      await host.runJob('usage-restore');
    },
    tick: async () => {
      await host.runJob('usage-budget');
      await host.settle();
    },
    standing: async (login: string) => {
      const view = (await host.request('GET', '/v1/usage/budgets')).json<BudgetsView>();
      return view.budgets.find(entry => entry.login === login);
    },
    said: () => host.published.filter(({ event }) => event.startsWith('usage.') && event !== 'usage.insights-changed'),
    pauses: () => host.provided(UsagePort).pauses(),
  };
}

const running = (ferrets: FakeFerrets, name: string, login = 'work', state: FerretState = 'working'): void => {
  ferrets.add({ id: ferretId(name), login: login as never, state, stateAt: AT as Instant });
};

describe('what counts against a budget', () => {
  test('this day and this week in the budget’s zone, on that login only', async () => {
    const { ferrets, tick, standing } = await machine(
      { work: { daily: { hard: 50 }, weekly: { trigger: 40, hard: 90 } } },
      { timeZone: 'Asia/Kathmandu' },
    );
    running(ferrets, 'a');
    running(ferrets, 'elsewhere', 'home');
    ferrets.setTurnUsage(ferretId('a'), [
      dollars(1),
      // 18:15 UTC is midnight in Kathmandu.
      dollars(2, '2026-12-15T18:15:00.000Z', { turn: 2 }),
      dollars(4, '2026-12-15T18:14:59.000Z', { turn: 3 }),
      dollars(8, '2026-12-13T18:15:00.000Z', { turn: 4 }),
      dollars(16, '2026-12-13T18:14:59.000Z', { turn: 5 }),
      dollars(32, AT, { turn: 6, model: 'no-price' }),
    ]);
    ferrets.setTurnUsage(ferretId('elsewhere'), [dollars(30)]);

    await tick();

    expect((await standing('work'))?.budget).toMatchObject({
      timeZone: 'Asia/Kathmandu',
      timeZoneSet: true,
      daily: {
        hard: 50,
        spentUsd: 3,
        level: 'ok',
        startsAt: '2026-12-15T18:15:00.000Z',
        resetsAt: '2026-12-16T18:15:00.000Z',
      },
      weekly: { spentUsd: 15, startsAt: '2026-12-13T18:15:00.000Z', resetsAt: '2026-12-20T18:15:00.000Z' },
      unpriced: 1,
      measured: true,
    });
  });

  test('a turn once, however often it is reported; and a ferret that moves leaves all but its last turn behind', async () => {
    const { ferrets, tick, standing } = await machine({ work: { daily: { hard: 50 } }, home: { daily: { hard: 50 } } });
    running(ferrets, 'a');
    const first = dollars(2, '2026-12-16T10:00:00.000Z');
    ferrets.setTurnUsage(ferretId('a'), [first, dollars(1, AT, { turn: 2 })]);
    await tick();
    ferrets.setTurnUsage(ferretId('a'), [first, dollars(3, AT, { turn: 2 })]);
    await tick();
    expect((await standing('work'))?.budget.daily?.spentUsd).toBe(5);
    running(ferrets, 'a', 'home');
    ferrets.setTurnUsage(ferretId('a'), [
      first,
      dollars(3, AT, { turn: 2 }),
      dollars(5, '2026-12-16T11:30:00.000Z', { turn: 3 }),
    ]);
    await tick();
    expect((await standing('work'))?.budget.daily?.spentUsd).toBe(2);
    expect((await standing('home'))?.budget.daily?.spentUsd).toBe(8);
  });

  test('a ferret that cannot be read makes the sum a floor, and a floor past a limit still pauses', async () => {
    const { ferrets, tick, standing, pauses } = await machine({ work: { daily: { trigger: 5 } } });
    running(ferrets, 'a');
    running(ferrets, 'unread');
    ferrets.forgetTurnUsage(ferretId('unread'));
    ferrets.setTurnUsage(ferretId('a'), [dollars(5)]);
    await tick();
    expect((await standing('work'))?.budget).toMatchObject({ partial: true, level: 'over_trigger' });
    expect(pauses()).toHaveLength(1);
  });
});

describe('past the trigger', () => {
  test('the login is paused, says until when, and resumes at the reset', async () => {
    const { host, ferrets, tick, standing, said } = await machine({ work: { daily: { trigger: 5, hard: 50 } } });
    running(ferrets, 'a');
    ferrets.setTurnUsage(ferretId('a'), [dollars(5)]);
    await tick();
    await tick();
    expect((await standing('work'))?.pause?.phrase).toBe(
      'over its daily budget on this machine (its $5.00 trigger) until Thu 00:00 (UTC)',
    );
    expect(ferrets.stops).toEqual([]);
    await host().clock.advance(12 * 3_600_000);
    await tick();
    expect((await standing('work'))?.pause).toBeUndefined();
    expect(said()).toEqual([
      { event: LoginPaused.name, payload: { login: 'work', level: 'over_trigger', period: 'daily' } },
      { event: LoginResumed.name, payload: { login: 'work' } },
    ]);
  });
});

test('of two limits passed at once the worse speaks for the login, and of two equal ones the longer', async () => {
  for (const [budget, period, level] of [
    [{ daily: { hard: 5 }, weekly: { trigger: 5 } }, 'daily', 'over_hard'],
    [{ daily: { trigger: 5 }, weekly: { hard: 5 } }, 'weekly', 'over_hard'],
    [{ daily: { trigger: 5 }, weekly: { trigger: 5 } }, 'weekly', 'over_trigger'],
  ] as const) {
    const { ferrets, tick, pauses } = await machine({ work: budget });
    running(ferrets, 'a');
    ferrets.setTurnUsage(ferretId('a'), [dollars(5)]);
    await tick();
    expect(pauses()).toMatchObject([{ login: 'work', pause: { period, level } }]);
    await stop?.();
  }
});

describe('past the hard limit', () => {
  test('its running ferrets are stopped politely, and the owner is told once, across a restart too', async () => {
    const { host, ferrets, logins, tick, said, restart } = await machine({
      work: { daily: { hard: 5 } },
      busy: { daily: { trigger: 1 } },
    });
    logins.setLogins(['work', 'busy', 'spare'].map(id => sampleLogin(id)));
    running(ferrets, 'a');
    running(ferrets, 'b', 'work', 'idle');
    running(ferrets, 'other', 'busy');
    ferrets.setTurnUsage(ferretId('a'), [dollars(7)]);
    ferrets.setTurnUsage(ferretId('other'), [dollars(2)]);
    await tick();
    expect(ferrets.stops.map(({ ferret, how }) => [ferret, how])).toEqual([
      [ferretId('a'), 'polite'],
      [ferretId('b'), 'polite'],
    ]);
    const told = () => said().filter(({ event }) => event === BudgetReached.name);
    expect(told()).toHaveLength(1);
    expect(told()[0]?.payload).toMatchObject({
      ref: 'budget:work:daily:2026-12-17T00:00:00.000Z',
      ferret: 'a',
      title: 'work hit its hard limit',
      summary: expect.stringContaining('work spent $7.00 today on '),
      // `busy` is paused, so it is no way forward.
      body: expect.stringMatching(/Stopped, with their turns saved: :a, :b\.[\s\S]*another login, such as spare\./u),
    });
    await restart();
    await tick();
    expect(JSON.parse(host().state('usage').raw(PAUSE_TOLD_STATE) ?? '')).toMatchObject({
      told: ['work|daily|2026-12-16T00:00:00.000Z'],
    });
    // A restarted host has published nothing yet, and the second daemon tells nobody again.
    expect(told()).toEqual([]);
    await host().clock.advance(12 * 3_600_000);
    running(ferrets, 'a');
    ferrets.setTurnUsage(ferretId('a'), [dollars(6, '2026-12-17T00:00:00.000Z')]);
    await tick();
    expect(told()).toHaveLength(1);
  });

  test('a ferret that would not stop is named and tried again, also over a damaged record of pauses', async () => {
    const { ferrets, host, tick, said } = await machine({ work: { weekly: { hard: 5 } } });
    host().state('usage').plant(PAUSES_STATE, '{ damaged');
    running(ferrets, 'a');
    ferrets.setTurnUsage(ferretId('a'), [dollars(7)]);
    let refusals = 0;
    ferrets.stop = async () => {
      refusals += 1;
      throw new Error('tmux is busy');
    };
    await tick();
    await tick();
    expect(refusals).toBe(2);
    const [notice] = said().filter(({ event }) => event === BudgetReached.name);
    expect(notice?.payload).toMatchObject({
      body: expect.stringContaining('Could not stop yet (tried again every minute): :a.'),
    });
  });
});

test('with nobody left on the login the notice is anchored on its last ferret; with none ever, nobody is told', async () => {
  const { ferrets, tick, said } = await machine({ work: { daily: { hard: 5 } } });
  running(ferrets, 'older', 'work', 'stopped');
  ferrets.add({
    id: ferretId('newer'),
    login: 'work' as never,
    state: 'stopped',
    stateAt: '2026-12-16T11:30:00.000Z' as Instant,
  });
  ferrets.setTurnUsage(ferretId('older'), [dollars(7)]);
  await tick();
  expect(said().at(-1)?.payload).toMatchObject({
    ferret: 'newer',
    body: expect.stringMatching(/No ferret was running on it\.[\s\S]*Start new work on another login/u),
  });
});

describe('after a restart', () => {
  const paused = async () => {
    const made = await machine({ work: { daily: { trigger: 5 } } });
    running(made.ferrets, 'a');
    made.ferrets.setTurnUsage(ferretId('a'), [dollars(5)]);
    await made.tick();
    return made;
  };

  test('a pause holds before the first measure, and past it while the sum is only a floor', async () => {
    const { ferrets, tick, pauses, restart } = await paused();
    const read = ferrets.turnUsage.bind(ferrets);
    ferrets.turnUsage = async () => undefined;
    await restart();
    expect(pauses()).toHaveLength(1);
    await tick();
    expect(pauses()).toHaveLength(1);
    ferrets.turnUsage = read;
    ferrets.setTurnUsage(ferretId('a'), [dollars(1)]);
    await tick();
    expect(pauses()).toEqual([]);
  });

  test('a pause that has reset, or whose budget is gone, does not come back', async () => {
    const { host, restart, tick, pauses } = await paused();
    host().setConfig('usage.yaml', { budgets: {} });
    await restart();
    await tick();
    expect(pauses()).toEqual([]);
    const later = await paused();
    await later.host().clock.advance(12 * 3_600_000);
    await later.restart();
    expect(later.pauses()).toEqual([]);
  });
});

test('the room left on a login is what its tighter window leaves, and unknown when no window was read', async () => {
  const { host, logins } = await machine({});
  logins.setLogins([
    sampleLogin('work', { usage: { fiveHour: { usedPercent: 30 }, weekly: { usedPercent: 81 } } }),
    sampleLogin('over', { usage: { fiveHour: { usedPercent: 120 }, weekly: {} } }),
    sampleLogin('unread'),
  ]);
  const { headroomPercent } = host().provided(UsagePort);
  expect(await headroomPercent('work')).toBe(19);
  expect(await headroomPercent('over')).toBe(0);
  expect(await headroomPercent('unread')).toBeUndefined();
});
