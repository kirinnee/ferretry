/**
 * `ferret.toolbar:budget-stop`: beside a ferret a budget stopped, why (login, limit, spent, when it ends, in the zone of the
 * device), and nothing at all for any ferret a budget did not stop, a refused read, or Usage being off. Mounted through the
 * built half over a scripted daemon client, with the poll driven by hand.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { installManualClock, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import app from '../../../app/index.ts';
import { BudgetStopPanel } from '../../../app/shell/budget-stop.tsx';
import { budgetStopReason } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { DaemonCallError } from '../../../app/shell.ts';
import { fakeClient } from './support/client.ts';

const FERRET = 'mvuc7tsf-0c3d50df';
const CAUSES = 'GET /v1/ferrets/:ferretId/causes';
const BUDGETS = 'GET /v1/usage/budgets';

const cause = (act: string, actor: Record<string, unknown>, reason: string) => ({
  at: '2026-12-23T01:00:00.000Z',
  act,
  actor,
  reason,
  bootId: 'b',
});
const stoppedByBudget = {
  causes: [
    cause('start', { kind: 'owner' }, 'first launch'),
    cause('stop', { kind: 'plugin', id: 'usage' }, budgetStopReason('bud', 0.1, 'daily')),
  ],
};
const period = (over: Record<string, unknown> = {}) => ({
  trigger: 0.05,
  hard: 0.1,
  spentUsd: 0.12,
  level: 'over_hard',
  startsAt: '2026-12-23T08:00:00.000Z',
  resetsAt: '2026-12-24T08:00:00.000Z',
  ...over,
});
/** The daemon's pause: the period that holds the login, the limit it reached and when it ends. */
const pause = (over: Record<string, unknown> = {}) => ({
  period: 'daily',
  level: 'over_hard',
  limitUsd: 0.1,
  resetsAtMs: Date.parse('2026-12-24T08:00:00.000Z'),
  timeZone: 'UTC',
  ...over,
});
/** The owner's budget view: the row carries a `pause` while anything holds the login (by default when the daily period is over). */
const standing = (budget: Record<string, unknown>, held?: Record<string, unknown> | null) => {
  const over = (budget.daily as { level?: string } | undefined)?.level;
  const pausedBy =
    held === undefined ? (over !== undefined && over !== 'ok' ? pause() : undefined) : (held ?? undefined);
  return {
    limits: { bud: { daily: { hard: 0.1 } } },
    etag: 'e',
    budgets: [
      {
        login: 'bud',
        budget: { timeZone: 'UTC', level: 'over_hard', unpriced: 0, measured: true, ...budget },
        ...(pausedBy === undefined ? {} : { pause: { login: 'bud', phrase: 'held', pause: pausedBy } }),
      },
    ],
  };
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** A poll the test fires by hand, so "later" is one call. */
const hand = () => {
  const runs: (() => void)[] = [];
  return {
    every: (run: () => void) => {
      runs.push(run);
      return () => {
        runs.splice(runs.indexOf(run), 1);
      };
    },
    fire: async () => {
      for (const run of [...runs]) run();
      await settle();
    },
  };
};
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const draw = async (
  client: ReturnType<typeof fakeClient>,
  options: { zone?: string; every?: (run: () => void, ms: number) => () => void } = {},
): Promise<HTMLElement> => {
  view = await mount(
    createElement(BudgetStopPanel, {
      client,
      subject: FERRET,
      zone: options.zone ?? 'America/Los_Angeles',
      ...(options.every === undefined ? {} : { every: options.every }),
      isHidden: () => false,
    }),
  );
  await settle();
  return view.container;
};

describe('the budget-stop panel', () => {
  it('is declared on ferret.toolbar right after the Warden\'s "who stopped it", and built by the half', () => {
    expect(manifest.ui?.panels?.find(entry => entry.id === 'budget-stop')).toMatchObject({
      slot: 'ferret.toolbar',
      order: 22,
    });
    const client = fakeClient({});
    const panel = app.build?.({ manifest, client: client as never })?.panels['budget-stop'];
    expect(panel).toBeDefined();
    expect(createElement(panel as never, { subject: FERRET } satisfies PanelProps)).toBeTruthy();
  });

  it('says login, limit, spent and the end in the zone of the device while the login is held', async () => {
    const client = fakeClient({ [CAUSES]: stoppedByBudget, [BUDGETS]: standing({ daily: period() }) });
    const root = await draw(client);
    expect(root.textContent).toBe(
      'bud hit its daily spend limit of $0.10. Spent $0.12 today. Held until Thu 12:00 AM PST.',
    );
    expect(root.querySelector('[data-budget-stop]')?.getAttribute('data-budget-stop')).toBe('held');
    expect(client.calls.find(call => call.route === CAUSES)?.params).toEqual({ ferretId: FERRET });
  });

  it('names the end in the zone the device has: Singapore, and UTC', async () => {
    const client = fakeClient({ [CAUSES]: stoppedByBudget, [BUDGETS]: standing({ daily: period() }) });
    expect((await draw(client, { zone: 'Asia/Singapore' })).textContent).toContain('Held until Thu 4:00 PM GMT+8.');
    await view?.unmount();
    expect((await draw(client, { zone: 'UTC' })).textContent).toContain('Held until Thu 8:00 AM UTC.');
  });

  it('says "at least" when the amount is a floor, and the week for a weekly limit', async () => {
    const weekly = {
      causes: [cause('stop', { kind: 'plugin', id: 'usage' }, budgetStopReason('bud', 200, 'weekly'))],
    };
    const client = fakeClient({
      [CAUSES]: weekly,
      [BUDGETS]: standing(
        {
          partial: true,
          weekly: period({ hard: 200, spentUsd: 210, resetsAt: '2026-12-28T08:00:00.000Z' }),
        },
        pause({ period: 'weekly', limitUsd: 200, resetsAtMs: Date.parse('2026-12-28T08:00:00.000Z') }),
      ),
    });
    const root = await draw(client);
    expect(root.textContent).toBe(
      'bud hit its weekly spend limit of $200.00. Spent at least $210.00 this week. Held until Mon, Dec 28, 12:00 AM PST.',
    );
  });

  it('drops the "until" part and the amount once the login is no longer held, and picks that up on the next read', async () => {
    let level = 'over_hard';
    const client = fakeClient({ [CAUSES]: stoppedByBudget, [BUDGETS]: () => standing({ daily: period({ level }) }) });
    const poll = hand();
    const root = await draw(client, { every: poll.every });
    expect(root.textContent).toContain('Held until');
    level = 'ok';
    await poll.fire();
    expect(root.textContent).toBe('bud hit its daily spend limit of $0.10. It no longer holds the login.');
    expect(root.querySelector('[data-budget-stop]')?.getAttribute('data-budget-stop')).toBe('free');
  });

  it('(a) names both limits when the day reset but the weekly limit still holds the login', async () => {
    const client = fakeClient({
      [CAUSES]: stoppedByBudget,
      [BUDGETS]: standing(
        { daily: period({ level: 'ok', spentUsd: 0 }), weekly: period({ hard: 5, spentUsd: 5.2 }) },
        pause({ period: 'weekly', limitUsd: 5, resetsAtMs: Date.parse('2026-12-28T08:00:00.000Z') }),
      ),
    });
    const root = await draw(client);
    expect(root.textContent).toBe(
      'bud hit its daily spend limit of $0.10. Now its weekly limit of $5.00 holds it until Mon, Dec 28, 12:00 AM PST.',
    );
    expect(root.querySelector('[data-budget-stop]')?.getAttribute('data-budget-stop')).toBe('held');
  });

  it('(c) makes no claim either way while the meter has no row for a login that still has limits', async () => {
    const client = fakeClient({
      [CAUSES]: stoppedByBudget,
      [BUDGETS]: { limits: { bud: { daily: { hard: 0.1 } } }, etag: 'e', budgets: [] },
    });
    const root = await draw(client);
    expect(root.textContent).toBe('bud hit its daily spend limit of $0.10.');
    expect(root.querySelector('[data-budget-stop]')?.getAttribute('data-budget-stop')).toBe('unknown');
  });

  it('says it holds nothing any more when the budget was cleared', async () => {
    const root = await draw(
      fakeClient({ [CAUSES]: stoppedByBudget, [BUDGETS]: { limits: {}, etag: 'e', budgets: [] } }),
    );
    expect(root.textContent).toBe('bud hit its daily spend limit of $0.10. It no longer holds the login.');
  });

  it('draws nothing for a ferret nobody stopped by a budget, and does not even read the budgets', async () => {
    const owner = fakeClient({
      [CAUSES]: { causes: [cause('stop', { kind: 'owner' }, 'for lunch')] },
      [BUDGETS]: standing({ daily: period() }),
    });
    expect((await draw(owner)).textContent).toBe('');
    expect(owner.calls.some(call => call.route === BUDGETS)).toBe(false);
    await view?.unmount();
    const revived = fakeClient({
      [CAUSES]: { causes: [...stoppedByBudget.causes, cause('revive', { kind: 'owner' }, 'resume')] },
      [BUDGETS]: standing({ daily: period() }),
    });
    expect((await draw(revived)).textContent).toBe('');
  });

  it('draws nothing, and no error, when the budgets read is refused or Usage is off', async () => {
    const refused = fakeClient({
      [CAUSES]: stoppedByBudget,
      [BUDGETS]: () => {
        throw new DaemonCallError(403, 'forbidden', 'not allowed');
      },
    });
    expect((await draw(refused)).textContent).toBe('');
    await view?.unmount();
    const off = fakeClient({ [CAUSES]: stoppedByBudget });
    expect((await draw(off)).textContent).toBe('');
    await view?.unmount();
    const unreadable = fakeClient({ [CAUSES]: stoppedByBudget, [BUDGETS]: 'nonsense' });
    expect((await draw(unreadable)).textContent).toBe('');
    await view?.unmount();
    const noCauses = fakeClient({ [BUDGETS]: standing({ daily: period() }) });
    expect((await draw(noCauses)).textContent).toBe('');
  });
});

/** The daemon's event feed, driven by hand. */
const eventFeed = () => {
  let live = true;
  const heard = new Set<(live: boolean) => void>();
  return {
    feed: {
      isLive: () => live,
      tellsAll: () => true,
      subscribeLive: (listener: (live: boolean) => void) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    },
    turn: (on: boolean) => {
      live = on;
      for (const listener of heard) listener(on);
    },
  };
};

describe('the budget-stop panel beside a live feed', () => {
  const flush = async () =>
    await interact(async () => {
      for (let turnOf = 0; turnOf < 20; turnOf += 1) await Promise.resolve();
    });
  const causesRead = (client: ReturnType<typeof fakeClient>): number =>
    client.calls.filter(call => call.route === CAUSES).length;

  it('asks once a minute for a ferret no budget stopped, at once when it changes, and on its old beat for a sentence on show', async () => {
    const clock = installManualClock();
    try {
      for (const [causes, inTwoMinutes] of [
        [{ causes: [] }, 2],
        [stoppedByBudget, 8],
      ] as const) {
        const { feed, turn } = eventFeed();
        let heard: (change: { ferret: string }) => void = () => undefined;
        const client = {
          ...fakeClient({ [CAUSES]: causes, [BUDGETS]: standing({ daily: period() }) }),
          subscribe: (_event: unknown, listener: typeof heard) => {
            heard = listener;
            return () => undefined;
          },
          feed,
        } as unknown as ReturnType<typeof fakeClient>;
        const shown = await mount(
          createElement(BudgetStopPanel, { client, subject: FERRET, zone: 'UTC', isHidden: () => false }),
        );
        await flush();
        const over = async (seconds: number): Promise<number> => {
          const before = causesRead(client);
          for (let gone = 0; gone < seconds; gone += 15) {
            await interact(() => clock.advance(15_000));
            await flush();
          }
          return causesRead(client) - before;
        };
        await over(30);
        expect(await over(120)).toBe(inTwoMinutes);
        let before = causesRead(client);
        await interact(() => heard({ ferret: 'another' }));
        await interact(() => heard({ ferret: FERRET }));
        await flush();
        expect(causesRead(client) - before).toBe(1);
        before = causesRead(client);
        await interact(() => turn(true));
        await flush();
        expect(causesRead(client) - before).toBe(1);
        await shown.unmount();
      }
    } finally {
      clock.restore();
    }
  });
});
