import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { decideMoney, type MoneyInput, type MoneySession } from '../../daemon/lib/rounds/money.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { moneyWorld } from '../support/money-world.ts';

const run = { task: 'F12', generation: 1, project: 'invented-project', startedAt: 100 };
const before = { ...run, generation: 0 };
const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
const input = (patch: Partial<MoneyInput> = {}): MoneyInput => ({
  run,
  runs: [before, run],
  sessions: [],
  limits,
  now: 1000,
  day: { startMs: 0, endMs: 10_000 },
  start: true,
  unknownForMs: 0,
  settleTight: true,
  ...patch,
});
const member = (id: string, usd: number, patch: Partial<MoneySession> = {}): MoneySession => ({
  id,
  ...run,
  startedAt: 100,
  endedAt: 500,
  live: false,
  closed: true,
  usdMicros: Math.round(usd * 1_000_000),
  ...patch,
});
/** A member of the earlier run that left with a partial figure: its reserve stays until the day turns. */
const partial = (id: string, usd: number): MoneySession => member(id, usd, { ...before, finalPartial: true });
/** A member of the earlier run that still works. */
const working = (id: string, usd: number): MoneySession =>
  member(id, usd, { ...before, live: true, closed: false, endedAt: null });

describe('MUST 5: the last costs of ferrets that left keep their reserve all day, and nothing "passes" for them', () => {
  const closedCase = [partial('a', 0.8), partial('b', 0.8), member('c', 2)];

  test('task day $5, two members of the earlier run closed at "at least $0.80", this run used $2.00: ONE stop, for this run only, in true words', () => {
    const result = decideMoney(input({ sessions: closedCase }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'stop') throw new Error('expected a stop');
    expect(result.onlyThisRun).toBe(true);
    expect(result.refusal.passes).toBeUndefined();
    expect(result.sentence).toBe(
      'This task used $3.60 of $5.00 today. The rest is set aside, because the last costs of 2 ferrets could not be read.',
    );
  });

  test('the door’s own answer to a start says the same and never "passes"', () => {
    const result = decideMoney(input({ settleTight: false, sessions: closedCase }));
    expect(result.kind).toBe('refuse');
    if (result.kind === 'allow') throw new Error('expected a refusal');
    expect(result.refusal.passes).toBeUndefined();
    expect(result.sentence).toContain('The rest is set aside, because the last costs of 2 ferrets could not be read.');
  });

  test('the same with two LIVING members of the earlier run: refused, it passes by itself, no stop', () => {
    const result = decideMoney(input({ sessions: [working('a', 0.8), working('b', 0.8), member('c', 2)] }));
    expect(result.kind).toBe('refuse');
    if (result.kind === 'allow') throw new Error('expected a refusal');
    expect(result.refusal.passes).toBe(true);
  });

  test('whole figures of the earlier run (nothing partial): the next seat is allowed', () => {
    const whole = (id: string): MoneySession => member(id, 0.8, before);
    expect(decideMoney(input({ sessions: [whole('a'), whole('b'), member('c', 2)] })).kind).toBe('allow');
  });
});

describe('A: the words of the stop come from ONE builder, from the numbers and the count of closed ferrets', () => {
  test('moneyStopSentence with a count says the closed words, and without it the old ones', async () => {
    const { moneyStopSentence } = await import('../../contract/money-words.ts');
    expect(moneyStopSentence('task-day', 3.6, 5, undefined, undefined, 2)).toBe(
      'This task used $3.60 of $5.00 today. The rest is set aside, because the last costs of 2 ferrets could not be read.',
    );
    expect(moneyStopSentence('task-day', 3.6, 5, undefined, undefined, undefined)).toContain('already started');
    expect(moneyStopSentence('task-day', 3.6, 5, undefined, true, 2)).toContain('already started');
  });

  test('the decision the snapshot copies counts the closed ferrets of the limit (the $3.60 case = 2)', () => {
    const result = decideMoney(input({ sessions: [partial('a', 0.8), partial('b', 0.8), member('c', 2)] }));
    if (result.kind !== 'stop') throw new Error('expected a stop');
    expect(result.bound?.closedHeld).toBe(2);
    const none = decideMoney(input({ sessions: [working('a', 0.8), working('b', 0.8), member('c', 2)] }));
    if (none.kind === 'allow') throw new Error('expected a refusal');
    expect(none.bound?.closedHeld).toBe(0);
  });
});

describe('C: a run whose own ferrets all left is not waited for', () => {
  test('a closed partial member of this run alone: the stop at once, no tightWaits', () => {
    const own = member('a', 2.5, { finalPartial: true });
    const result = decideMoney(input({ sessions: [own] }));
    expect(result.kind).toBe('stop');
  });
});

describe('F1b / F3c: a day limit', () => {
  const tight = { ...limits, projectUsdPerDay: { ...limits.projectUsdPerDay, value: 10 } };
  test('F1b: just under a DAY limit only THIS run stops (the stop is for this run, the others go on to their own turn)', () => {
    const result = decideMoney(input({ limits: tight, sessions: [member('a', 9.2, { task: 'F99' })] }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'stop') throw new Error('expected a stop');
    expect(result.onlyThisRun).toBe(true);
    expect(result.refusal).toMatchObject({ kind: 'later', scope: 'project-day', laterAtMs: 10_000 });
    expect(result.sentence).toBe(
      'This project used $9.20 of $10.00 today. The $0.80 left is too little to start the next ferret.',
    );
  });

  test('F3c: a spent day limit never says "passes"', () => {
    const result = decideMoney(input({ limits: tight, sessions: [member('a', 10.5, { task: 'F99' })] }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'stop') throw new Error('expected a stop');
    expect(result.refusal.kind).toBe('later');
    expect(result.refusal.passes).toBeUndefined();
  });
});

test('F3d: a Board that cannot be read refuses the start, and it passes (the next ask after it is read is accepted)', async () => {
  const w = await moneyWorld();
  const money = new MoneyService({
    ...w.deps,
    facts: async () => {
      throw new Error('the Board is down');
    },
  } as never);
  const answer = await money.admit({
    ferret: 'helper',
    run: { task: w.run.task, generation: w.run.generation },
    by: 'start',
    signal: new AbortController().signal,
  });
  expect(answer.allow).toBe(false);
  if (answer.allow !== false) throw new Error('expected a refusal');
  expect(answer.refusal).toMatchObject({ kind: 'unknown', passes: true });
  expect(answer.sentence).toBe('This task could not be read, so no new ferret may start.');
});

test('b: ONE damaged stop row alone becomes "could not be read": the other stops stay readable', async () => {
  const { LoopsStore } = await import('../../daemon/lib/store.ts');
  const w = await moneyWorld();
  await w.add('builder', 3.1);
  await w.money.tick();
  const [good] = await w.store.stops();
  if (good === undefined) throw new Error('no stop was made');
  const writer = new LoopsStore(w.r.w.db);
  await writer.writeSelf(
    'test-damage',
    {},
    [
      {
        sql: `INSERT INTO round_money_stops (key, scope, subject, day_start, sentence, at, details)
              SELECT 'zz-damaged', scope, subject || ':damaged', day_start, sentence, at, '{not json' FROM round_money_stops WHERE key = ?`,
        params: [good.key],
      },
    ],
    { entity: 'round', id: 'money' },
  );
  const stops = await w.store.stops();
  expect(stops.map(stop => stop.key).sort()).toEqual([good.key, 'zz-damaged'].sort());
  expect(stops.find(stop => stop.key === good.key)?.sentence).toBe(good.sentence);
  expect(stops.find(stop => stop.key === 'zz-damaged')?.sentence).toBe('This stop could not be read.');
  expect((await w.store.stopSnapshot('zz-damaged'))?.sentence).toBe('This stop could not be read.');
});
