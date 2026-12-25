import { expect, test } from 'bun:test';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import { MONEY_SETTLED_WAIT } from '../../contract/money-words.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { elapse, moneyWorld } from '../support/money-world.ts';

/**
 * D1. A ferret that went on in a NEW conversation has a settled floor: Usage reads it to its end and says so (`incompleteBecause`), and the part
 * before the new conversation never comes back. It is told apart from "not read yet" by Usage's own word, never by its sentence. It is
 * still UNKNOWN: starts are refused, and the run stops after the same five minutes. What differs: it does not pass by itself, its words
 * are true, the card does not offer "Read again", and Go on is possible by itself once the stopped member's last figure is closed.
 */

type World = Awaited<ReturnType<typeof moneyWorld>>;

const floor = (usd: number, at: number, settled: boolean): SessionSpend => ({
  status: 'partial',
  readAtMs: at,
  ...(settled ? { incompleteBecause: 'earlier-conversation' as const } : {}),
  note: settled
    ? 'Figures are a floor: an earlier conversation of this ferret is not counted (its transcript was replaced).'
    : 'Read 40% of its transcript so far; the rest is being read.',
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

async function named(settled: boolean, usd = 2): Promise<World> {
  const w = await moneyWorld();
  const first = await w.deps.facts('F12');
  if (first === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...first, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 0);
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no builder');
  w.records.set('builder', { ...record, name: 'peggie' });
  w.spends.set('builder', floor(usd, w.r.fakes.now, settled));
  return w;
}

const HELD = 'peggie went on in a new conversation, so we cannot say exactly what it spent.';
const open = (): AbortSignal => new AbortController().signal;

test('D1: a settled floor is told in true words and never passes by itself; a floor still being read keeps passing', async () => {
  const settled = await named(true);
  const answer = await settled.money.check(settled.run, true);
  expect(answer).toMatchObject({
    kind: 'refuse',
    sentence: `${HELD} No new ferret may start.`,
    refusal: { kind: 'unknown' },
  });
  expect(answer.kind === 'allow' ? undefined : answer.refusal.passes).toBeUndefined();
  const door = await settled.money.admit({
    ferret: 'helper',
    run: { task: settled.run.task, generation: settled.run.generation },
    by: 'start',
    signal: open(),
  });
  expect(door.allow === false && door.refusal?.kind).toBe('unknown');
  expect(door.allow === false && door.refusal?.passes).toBeUndefined();
  // The control: the same floor without Usage's word (a read that is only going on) is the old wait.
  const reading = await named(false);
  const waits = await reading.money.check(reading.run, true);
  expect(waits).toMatchObject({ kind: 'refuse', refusal: { kind: 'unknown', passes: true } });
  expect(waits.kind === 'allow' ? '' : waits.sentence).toContain('No new ferret may start until spend is known');
});

test('D1: no softer than unknown: the run stops after the same five minutes, in the settled words, and not a minute before', async () => {
  const w = await named(true);
  await w.money.check(w.run, true);
  await elapse(w, 4 * 60_000, async () => {
    w.spends.set('builder', floor(2, w.r.fakes.now, true));
    await w.money.tick();
  });
  expect(await w.store.stops()).toHaveLength(0);
  await elapse(w, 150_000, async () => {
    w.spends.set('builder', floor(2, w.r.fakes.now, true));
    await w.money.tick();
  });
  w.spends.set('builder', floor(2, w.r.fakes.now, true));
  await w.money.tick();
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toBe(`Stopped: ${HELD}`);
  expect(w.stopped).toContain('builder');
});

test('D1: after the stop Go on becomes possible by itself when the last figure is closed, with no Read again', async () => {
  const w = await named(true, 2);
  const step = async () => {
    w.spends.set('builder', floor(2, w.r.fakes.now, true));
    await w.money.tick();
  };
  await w.money.check(w.run, true);
  await elapse(w, 5 * 60_000 + 30_000, step);
  await step();
  expect(await w.store.stops()).toHaveLength(1);
  // The stopped member's last costs are not counted yet: nothing to press, and the card says why instead of "Read again".
  const waiting = await w.money.snapshot('F12');
  expect(waiting.allowAvailable).toBe(false);
  expect(waiting.refusal).toMatchObject({ kind: 'unknown', because: 'earlier-conversation' });
  expect(waiting.refusal?.passes).toBeUndefined();
  const stop = (await w.store.stops())[0];
  if (stop === undefined) throw new Error('no stop');
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: w.deps.facts,
      hold: async () => ({
        title: 'Sort',
        stage: 'stalled',
        hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
      }),
    },
  });
  expect((await recovery.read(stop.key)).runs[0]).toMatchObject({
    recovery: 'settled',
    sentence: `${stop.sentence} ${MONEY_SETTLED_WAIT}`,
  });
  // Five more watched minutes: the last figure closes as the lower bound it is, and Go on is offered with no press of Read again.
  await elapse(w, 5 * 60_000 + 30_000, step);
  await step();
  const closed = await w.money.snapshot('F12');
  expect(closed.allowAvailable).toBe(true);
  expect(closed.refusal).toBeUndefined();
});

test('D1: /clear at $5, then $4: the floor stays $5, so the day counts at least $5 and the next ferret’s spend lands on top', async () => {
  const w = await moneyWorld();
  w.deps.limits = () =>
    effectiveLimits(
      { budget: {}, stop: {} },
      {
        ...DEFAULT_PROJECT_LOOP_SETTINGS,
        run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 5.5 },
        perLoop: { ...DEFAULT_PROJECT_LOOP_SETTINGS.perLoop, usdPerDay: 40 },
      },
      DEFAULT_MACHINE_LOOP_CEILING,
    );
  await w.add('builder', 5);
  await w.money.tick();
  // The ferret went on in a fresh conversation: Usage now reads $4.00 of it, a settled floor.
  w.spends.set('builder', floor(4, w.r.fakes.now, true));
  await w.money.tick();
  expect(await w.store.stops()).toHaveLength(0);
  // Another $0.60 of the same run: $5.00 + $0.60 is over $5.50, whereas the lower figure ($4.00 + $0.60) would not be.
  await w.add('helper', 0.6);
  await w.money.tick();
  expect((await w.store.stops())[0]?.sentence).toContain('Used $5.60');
});

test('S1: a settled floor is final only for its own run: the start of ANOTHER task passes by itself and is not promised a time', async () => {
  const w = await named(false);
  const mine = w.records.get('builder');
  if (mine === undefined) throw new Error('no builder');
  // peggie belongs to the task F30, which is not the run that asks.
  w.records.set('elsewhere', {
    ...mine,
    id: 'elsewhere' as never,
    name: 'peggie',
    loopRun: { task: 'F30', generation: 1 },
  });
  await w.store.admit({
    id: 'elsewhere',
    task: 'F30',
    generation: 1,
    project: w.run.project,
    startedAt: w.r.fakes.now,
    endedAt: null,
    live: true,
  });
  w.spends.set('elsewhere', floor(2, w.r.fakes.now, true));
  w.spends.set('builder', { ...floor(1, w.r.fakes.now, false), status: 'read' } as SessionSpend);
  const answer = await w.money.check(w.run, true);
  expect(answer.kind).toBe('refuse');
  if (answer.kind === 'allow') return;
  expect(answer.refusal).toMatchObject({ kind: 'unknown', passes: true });
  expect(answer.refusal).not.toHaveProperty('because');
  expect(answer.sentence).not.toContain('new conversation');
  expect(answer.sentence).toContain('We do not know yet what peggie has spent');
});

test('S2: what a person can settle is said before a settled floor: a model without a price is named, not the new conversation', async () => {
  const w = await named(true);
  const mine = w.records.get('builder');
  if (mine === undefined) throw new Error('no builder');
  w.records.set('second', { ...mine, id: 'second' as never, name: 'nova' });
  await w.store.admit({
    id: 'second',
    task: w.run.task,
    generation: w.run.generation,
    project: w.run.project,
    startedAt: w.r.fakes.now,
    endedAt: null,
    live: true,
  });
  w.spends.set('second', {
    status: 'read',
    readAtMs: w.r.fakes.now,
    turns: 1,
    calls: 1,
    inputTokens: 1,
    cachedInputTokens: 0,
    outputTokens: 1,
    cost: { usdMicros: 500_000, unpricedCalls: 1, why: 'The model invented-x has no price.' },
  } as SessionSpend);
  const answer = await w.money.check(w.run, true);
  expect(answer.kind).toBe('refuse');
  if (answer.kind === 'allow') return;
  expect(answer.sentence).toContain('nova');
  expect(answer.sentence).toContain('has no price');
  expect(answer.sentence).not.toContain('new conversation');
});
