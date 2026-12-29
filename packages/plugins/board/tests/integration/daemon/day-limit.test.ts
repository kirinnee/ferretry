/**
 * A DAY LIMIT AND A COST NOBODY KNOWS, over the real Board half and its real card file: while a ferret of today has no known price the
 * board starts nothing by itself and asks once; "Go on for today" holds until the day ends, through a restart; what the owner starts
 * in person always starts. Usage, Projects and Ferrets are stand-ins; every ferret and price is made up.
 */
import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, StartRequest, StartReservation } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { type DrivenClock, fixedClock } from '@ferretry/kernel/testing';
import { type SpentToday, SpentTodaySchema } from '@ferretry/plugin-usage/contract';
import { ok } from '@ferretry/std';
import type { Task, TaskId } from '../../../contract/index.ts';
import { TOPIC } from '../../support/work.ts';
import { child, top } from '../../support/work-dispatch-world.ts';
import { as, boot } from './harness.ts';

const MINUTE = 60_000;
/** Ten minutes to midnight where this runs: the board reads the day in the machine's own zone. */
const LATE = new Date(2026, 10, 6, 23, 50).toISOString();
const NOON = new Date(2026, 10, 6, 12, 0).toISOString();

const LOST = '6f2c2f1e-0000-4000-8000-0000000000ff';
const EXACT = { micros: 1_000_000, unpriced: 0 };
const ONE = {
  micros: 1_000_000,
  unpriced: 1,
  noPrice: [{ session: 'amber', model: 'invented-1' }],
  onlyPricesMissing: true as const,
};
const TWO = {
  micros: 1_000_000,
  unpriced: 2,
  noPrice: [
    { session: 'amber', model: 'invented-1' },
    { session: 'birch', model: 'invented-2' },
  ],
};

/** Ferrets as the board's dispatcher needs it: one request id is one ferret, and it is known again by it. */
class Launcher extends FakeFerrets {
  readonly #minted = new Map<string, FerretId>();
  override async start(request: StartRequest, _origin?: unknown, call?: { readonly requestId?: string }) {
    const key = call?.requestId;
    const known = key === undefined ? undefined : this.#minted.get(key);
    if (known !== undefined) return ok(known);
    const started = await super.start(request);
    if (started.ok && key !== undefined) this.#minted.set(key, started.value);
    return started;
  }
  override async reservationOf(requestId: string): Promise<StartReservation | undefined> {
    const ferret = this.#minted.get(requestId);
    return ferret === undefined ? undefined : { requestId, ferret, state: 'launched' };
  }
}

type Booted = Awaited<ReturnType<typeof boot>>;

const world = async (options: { limit?: number; dispatch?: 'on' | 'off'; at?: string; lost?: true } = {}) => {
  const clock: DrivenClock = fixedClock(options.at ?? NOON);
  const usage = { answer: ONE as SpentToday, down: false, asked: 0 };
  const ferrets = new Launcher();
  ferrets.add({ id: ferretId(TOPIC.ferret), folder: '/work/p' });
  ferrets.add({ id: ferretId('amber'), name: 'Amber', state: 'stopped' });
  const store = new StubAsksV2Store();
  const start = async (cards?: Booted['cards']): Promise<Booted> =>
    await boot({
      store,
      clock,
      through: withAgendas,
      ...(cards === undefined ? {} : { cards }),
      realFerrets: { plugins: [], fakes: { ferrets } },
      uses: {
        usage: {
          spentToday: async () => {
            usage.asked += 1;
            if (usage.down) throw new Error('Usage is down');
            return SpentTodaySchema.parse(usage.answer);
          },
        },
        projects: {
          list: async () => [],
          // A project that was taken out of the list: its folder can never be looked up again.
          find: async (id: string) => (id === LOST ? undefined : { path: '/work/p' }),
          settings: async () => undefined,
        },
      },
      config: {
        'board.yaml': {
          work: {
            dispatch: options.dispatch ?? 'on',
            minCostUsd: 0.5,
            capacity: {
              machine: options.limit === undefined ? {} : { usdPerDay: options.limit },
              ...(options.lost === true ? { projects: { [LOST]: { usdPerDay: 5 } } } : {}),
            },
          },
        },
      },
    });
  let base = await start();
  const add = async (task: Task): Promise<void> =>
    void (await base.store.write(task.id as TaskId, async () => ({ task, result: null })));
  await add(top());
  await add(child('F2'));
  if (options.lost === true) await add({ ...top(), id: 'F8', projectId: LOST } as Task);
  await base.host.settle();
  const beat = async (after = 0): Promise<void> => {
    if (after > 0) await clock.advance(after);
    await base.host.runJob('board-work-plan');
    await base.host.settle();
  };
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.day-limit:'));
  const press = async (choice: string | undefined, text?: string): Promise<void> => {
    const open = items().find(ask => ask.state === 'open');
    if (open === undefined) throw new Error('there is no open item');
    await base.ownerAnswer(open.id, choice, text);
    const answer = base.asks.answers.filter(each => each.ask === open.id).at(-1);
    base.host.emit(AskAnsweredV2, { ask: open.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await base.host.settle();
  };
  return {
    usage,
    ferrets,
    clock,
    add,
    beat,
    items,
    press,
    /** The Board's own starts of helpers (what the owner starts is counted by its own row). */
    started: () => ferrets.starts.length,
    task: async (id: string) => await base.store.get(id as TaskId),
    request: async (path: string, body: unknown) =>
      await base.host.request('POST', path, { body: body as never, headers: as('owner') }),
    plan: async () =>
      (await base.host.request('GET', '/v1/board/work/plan', { headers: as('owner') })).json<{
        noPrice?: { count: number };
        spendUnread?: true;
        plan: { stalled: { card: string; code: string; why: string }[] };
      }>(),
    restart: async (): Promise<void> => {
      const { cards } = base;
      await base.host.stop();
      base = await start(cards);
      await base.host.settle();
    },
  };
};

/** Asked: a task waits only for the price, and it is missing for longer than a ferret that just ended needs to be counted. */
const asked = async (w: Awaited<ReturnType<typeof world>>): Promise<void> => {
  await w.beat();
  await w.beat(6 * MINUTE);
};

describe('a day limit and a ferret with no known price', () => {
  test('the board starts nothing by itself, says why on the task, and asks once, naming the ferret', async () => {
    const w = await world({ limit: 20 });
    await w.beat();
    expect(w.started()).toBe(0);
    expect((await w.plan()).noPrice?.count).toBe(1);
    const waiting = await w.task('F2');
    expect(waiting?.work?.stage).toBe('stalled');
    expect(JSON.stringify(waiting?.history.at(-1))).toContain(
      '1 ferret has no known price, so the spend limit cannot be checked today',
    );
    // A ferret that has just ended may still be counted: the owner is not asked at once.
    expect(w.items()).toHaveLength(0);
    await w.beat(6 * MINUTE);
    await w.beat(MINUTE);
    await w.beat(MINUTE);
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('1 ferret has no known price: go on today?');
    expect(item?.why).toContain('1 ferret has no known price, so the limit cannot be checked.');
    expect(item?.context?.split('\n')).toEqual([
      '- Amber, on the model invented-1',
      '- To stop this question, set a price for that model under Settings › Model pricing.',
    ]);
    expect(w.started()).toBe(0);
  });

  test('"Go on for today" starts the work, also when another ferret has no price later that day', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    await w.press('go-on');
    await w.beat();
    expect(w.started()).toBe(1);
    expect((await w.task('F2'))?.work?.stage).toBe('work');
    w.usage.answer = TWO;
    await w.add(child('F3'));
    await w.beat(6 * MINUTE);
    expect(w.started()).toBe(2);
    expect(w.items()).toHaveLength(1);
  });

  test('the known part still stops the work after "Go on for today"', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    await w.press('go-on');
    w.usage.answer = { ...ONE, micros: 20_000_000 };
    await w.beat();
    expect(w.started()).toBe(0);
    expect((await w.plan()).plan.stalled).toEqual([
      expect.objectContaining({ card: 'F2', code: 'spend', why: expect.stringContaining('of $20.00 today') }),
    ]);
  });

  test('"Wait until tomorrow" starts nothing and is not asked again that day', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    await w.press('wait');
    w.usage.answer = TWO;
    await w.beat(6 * MINUTE);
    await w.beat(6 * MINUTE);
    expect(w.started()).toBe(0);
    expect(w.items()).toHaveLength(1);
  });

  test('words instead of a press are refused with what to do, and nothing starts', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    await expect(w.press(undefined, 'yes please')).rejects.toThrow('press one of the two answers');
    await w.beat();
    expect(w.items()[0]?.state).toBe('open');
    expect(w.started()).toBe(0);
  });

  test('a restart asks no second time, and the owner’s word still holds after one', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    await w.restart();
    await asked(w);
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.state).toBe('open');
    expect(w.started()).toBe(0);
    await w.press('go-on');
    await w.restart();
    await w.beat();
    expect(w.started()).toBe(1);
    expect(w.items()).toHaveLength(1);
  });

  test('the owner’s word ends with the day: the next day stops again and asks anew', async () => {
    const w = await world({ limit: 20, at: LATE });
    await asked(w);
    await w.press('go-on');
    await w.beat();
    expect(w.started()).toBe(1);
    // Past midnight, and a ferret of the new day has no price either.
    await w.beat(5 * MINUTE);
    await w.add(child('F3'));
    await w.beat();
    expect(w.started()).toBe(1);
    await w.beat(6 * MINUTE);
    expect(w.items().map(item => item.state)).toEqual(['answered', 'open']);
    await w.press('go-on');
    await w.beat();
    expect(w.started()).toBe(2);
  });

  test('a task that comes shortly before midnight still starts on the owner’s word of that day', async () => {
    const w = await world({ limit: 20, at: LATE });
    await asked(w);
    await w.press('go-on');
    await w.beat();
    await w.add(child('F3'));
    await w.beat(MINUTE);
    expect(w.started()).toBe(2);
    expect(w.items().map(item => item.state)).toEqual(['answered']);
  });

  test('a question left open is taken back when its day is over, and when every price is known again', async () => {
    const w = await world({ limit: 20, at: LATE });
    await asked(w);
    w.usage.answer = EXACT;
    await w.beat(5 * MINUTE);
    expect(w.items().map(item => [item.state, item.closeReason])).toEqual([['dismissed', 'withdrawn']]);
    expect(w.started()).toBe(1);
  });

  test('a price that goes missing again the same day is asked about again, because the first question was taken back', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    w.usage.answer = EXACT;
    await w.beat();
    w.usage.answer = ONE;
    await w.add(child('F3'));
    await asked(w);
    expect(w.items().map(item => item.state)).toEqual(['dismissed', 'open']);
  });

  test('a task the owner starts in person always starts', async () => {
    const w = await world({ limit: 20 });
    await w.beat();
    expect(w.started()).toBe(0);
    const answer = await w.request('/v1/board/tasks/F2/start', {});
    expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
    expect(w.started()).toBe(1);
    await w.beat();
    expect((await w.task('F2'))?.work?.stage).toBe('work');
  });

  test('no limit: Usage is not asked, the work starts and nobody is asked anything', async () => {
    const w = await world();
    await w.beat();
    await w.beat(6 * MINUTE);
    expect([w.usage.asked, w.started(), w.items().length]).toEqual([0, 1, 0]);
  });

  test('while the board starts nothing by itself (dispatch off) nobody is asked, and no task waits for it', async () => {
    const w = await world({ limit: 20, dispatch: 'off' });
    await asked(w);
    expect([w.started(), w.items().length]).toEqual([0, 0]);
    expect((await w.task('F2'))?.work?.stage).toBe('work');
  });

  test('nothing waits to start: a missing price alone asks nobody', async () => {
    const w = await world({ limit: 20 });
    await w.request('/v1/board/tasks/F2/start', {});
    await asked(w);
    expect(w.items()).toHaveLength(0);
  });

  test('a Usage that does not answer takes no question back', async () => {
    const w = await world({ limit: 20 });
    await asked(w);
    w.usage.down = true;
    await w.beat();
    expect(w.items()[0]?.state).toBe('open');
    expect(w.started()).toBe(0);
  });

  test('a project that can never be read again does not keep the owner from being asked about the machine', async () => {
    const w = await world({ limit: 20, lost: true });
    await asked(w);
    expect((await w.plan()).spendUnread).toBe(true);
    expect(w.items().map(item => item.state)).toEqual(['open']);
    await w.press('go-on');
    await w.beat();
    expect(w.started()).toBe(1);
  });

  test('a cost known only as "at least" counts as the most it can be, asks nobody, and the task says so', async () => {
    const w = await world({ limit: 20 });
    w.usage.answer = { micros: 12_000_000, unpriced: 0, highestMicros: 19_900_000, uncertain: 1 };
    await asked(w);
    expect([w.started(), w.items().length]).toEqual([0, 0]);
    const [waiting] = (await w.plan()).plan.stalled;
    expect(waiting?.code).toBe('spend');
    expect(waiting?.why).toContain('known only as "at least", so it counts as the most it can be');
    w.usage.answer = { micros: 12_000_000, unpriced: 0, highestMicros: 15_000_000, uncertain: 1 };
    await w.beat();
    expect(w.started()).toBe(1);
  });
});
