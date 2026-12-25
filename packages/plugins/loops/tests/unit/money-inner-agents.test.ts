import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';

/**
 * A member that starts agents INSIDE its own harness spends where its transcript cannot see. A run's money counts only the ferrets
 * Ferretry starts, so from the moment a member's agent file shows a record with usage written after its membership began, its figure is
 * a floor and what it spends now is UNKNOWN, with its own reason (never "read"): new starts wait, the five minutes begin, the run stops in
 * true words. A file from before the membership changes nothing, and neither does a harness that shows none.
 */

type World = Awaited<ReturnType<typeof moneyWorld>>;

async function peggie(): Promise<World> {
  const w = await moneyWorld();
  await w.add('builder', 0.6);
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no builder');
  w.records.set('builder', { ...record, name: 'peggie' });
  return w;
}

const looks = async (w: World, ms: number) => {
  for (let passed = 0; passed < ms; passed += 15_000) {
    w.r.fakes.advance(15_000);
    await w.money.tick();
  }
};

const WAIT =
  'peggie started agents of its own, and we cannot see what they spent. No new ferret may start until that is settled.';

test('a member whose own agent wrote usage after the membership began is unknown: starts wait, the run stops after the grace in true words', async () => {
  const w = await peggie();
  w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
  w.r.fakes.advance(2_000);
  const held = await w.money.check(w.run, true);
  expect(held).toMatchObject({ kind: 'refuse', sentence: WAIT, refusal: { kind: 'unknown', passes: true } });
  await looks(w, 4 * 60_000);
  expect(await w.store.stops()).toHaveLength(0);
  await looks(w, 90_000);
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toBe(
    'Stopped: peggie started agents of its own, and we cannot see what they spent. Take it out of this run, then press Go on.',
  );
  expect(w.stopped).toContain('builder');
});

test('an agent file from BEFORE the membership changes nothing', async () => {
  const w = await peggie();
  w.inner.set('builder', { files: 3, lastUsageAtMs: w.r.fakes.now - 10 * 60_000 });
  await looks(w, 10 * 60_000);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  expect(await w.store.stops()).toHaveLength(0);
});

test('a harness that shows no agent file, or none with usage, is a member like any other', async () => {
  const w = await peggie();
  await looks(w, 10 * 60_000);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  w.inner.set('builder', { files: 0 });
  await looks(w, 60_000);
  expect((await w.money.check(w.run, true)).kind).toBe('allow');
  expect(await w.store.stops()).toHaveLength(0);
});

test('two members that started agents are named together', async () => {
  const w = await peggie();
  await w.add('second', 0.1);
  const second = w.records.get('second');
  if (second === undefined) throw new Error('no second');
  w.records.set('second', { ...second, name: 'wren' });
  for (const id of ['builder', 'second']) w.inner.set(id, { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
  w.r.fakes.advance(2_000);
  const held = await w.money.check(w.run, true);
  expect(held.kind === 'allow' ? '' : held.sentence).toBe(
    'peggie and wren started agents of their own, and we cannot see what they spent. No new ferret may start until that is settled.',
  );
});

test('a look at the agent files that fails or takes too long is UNKNOWN, never "no agents"', async () => {
  const w = await peggie();
  w.inner.set('builder', { files: 0, unreadable: true });
  const held = await w.money.check(w.run, true);
  expect(held.kind).toBe('refuse');
  expect(held).toMatchObject({
    because: 'agents-unread',
    sentence:
      'No new ferret may start until spend is known. We could not read whether peggie started agents of its own. We check again by ourselves.',
  });
});

test('a ferret that ENDS a minute after its agents began is not stored as whole: it stays a floor and the run stops in the agents words', async () => {
  const w = await peggie();
  w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
  await looks(w, 60_000);
  const record = w.records.get('builder');
  if (record === undefined) throw new Error('no builder');
  w.records.set('builder', { ...record, state: 'stopped', stateAt: new Date(w.r.fakes.now).toISOString() as never });
  w.r.fakes.advance(15_000);
  w.spends.set('builder', {
    status: 'read',
    readAtMs: w.r.fakes.now,
    turns: 1,
    calls: 1,
    inputTokens: 1,
    cachedInputTokens: 0,
    outputTokens: 1,
    cost: { usdMicros: 600_000, unpricedCalls: 0 },
  } as never);
  await looks(w, 6 * 60_000);
  const stops = await w.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toContain('started agents of its own, and we cannot see what they spent');
});

test('what the stop says is what works: Go on waits until the ferret is taken out, then the card says to press it', async () => {
  const w = await peggie();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
  await looks(w, 6 * 60_000);
  const [stop] = await w.store.stops();
  expect(stop?.because).toBe('inner-agents');
  const card = await w.money.snapshot('F12');
  expect(card).toMatchObject({ allowAvailable: false, refusal: { because: 'inner-agents' } });
  await w.money.detach(
    'F12',
    { version: card.version, generation: card.generation, amountUsd: card.amountUsd } as never,
    'builder',
  );
  const after = await w.money.snapshot('F12');
  expect(after.allowAvailable).toBe(true);
  expect(after.sentence).toEndWith('Press Go on here.');
});

test('a price list that could not be read says nothing beside a current figure: the agents are still told', async () => {
  const w = await peggie();
  w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
  w.r.fakes.advance(2_000);
  const spend = w.spends.get('builder');
  if (spend === undefined) throw new Error('no spend');
  w.spends.set('builder', { ...spend, readAtMs: w.r.fakes.now, incompleteBecause: 'price-list' } as never);
  const held = await w.money.check(w.run, true);
  expect(held.kind === 'refuse' ? held.sentence : held.kind).toBe(WAIT);
});

test('a model without a price is said before the agents: a price is what a person can set', async () => {
  const w = await peggie();
  w.inner.set('builder', { files: 1, lastUsageAtMs: w.r.fakes.now + 1_000 });
  w.r.fakes.advance(2_000);
  const spend = w.spends.get('builder');
  if (spend === undefined) throw new Error('no spend');
  w.spends.set('builder', {
    ...spend,
    status: 'partial',
    readAtMs: w.r.fakes.now,
    cost: { usdMicros: 600_000, unpricedCalls: 1 },
  } as never);
  const held = await w.money.check(w.run, true);
  expect(held).toMatchObject({ kind: 'refuse', because: 'price' });
  expect(held.kind === 'refuse' ? held.sentence : '').not.toContain('agents of its own');
});
