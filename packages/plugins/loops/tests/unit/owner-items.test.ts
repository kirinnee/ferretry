import { describe, expect, test } from 'bun:test';
import { heldAskKey, loopsAskCardOf, watchAskKey } from '../../contract/index.ts';
import { itemsRig, watchFacts } from '../support/items-rig.ts';

const DIGEST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const HOLD = { ask: 'loops.trip:F12:g2:3', words: 'The same needs stayed open. (same-needs-open)' };

const withWatch = (over = {}) => {
  const r = itemsRig();
  r.world.watches.set('F12', watchFacts(over));
  return r;
};

const withHeld = (stage = 'stalled', hold: typeof HOLD | undefined = HOLD) => {
  const r = itemsRig();
  r.world.tripped = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
  r.world.leads.set('F12', 'fy-lead');
  r.world.holds.set('F12', { stage, hold });
  return r;
};

describe('the owner items: a watch waiting for approval', () => {
  test('one item, kind reply about the task, raised by the daemon, with no command in its title; again is the same item', async () => {
    const r = withWatch();
    await r.items.reconcile();
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    const { key, input } = r.raised[0] as { key: string; input: Record<string, unknown> };
    expect(key).toBe(watchAskKey('F12', DIGEST));
    expect(input).toMatchObject({ kind: 'reply', about: { kind: 'task', ref: 'F12' }, raisedBy: 'daemon', urgency: 2 });
    expect(input).not.toHaveProperty('from');
    expect(String(input.title)).not.toContain('fy ');
    expect(String(input.why)).toContain('fy watch show F12');
    expect(String(input.why)).toContain(`fy watch approve F12 --digest ${DIGEST}`);
  });

  test('an approved watch is not asked about, and an item whose watch was approved tells the lead then closes as approved', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ approval: 'approved' }));
    await r.items.reconcile();
    expect(r.told.map(t => t.ferret).sort()).toEqual(['fy-lead', 'fy-maker']);
    expect(r.told[0]?.message).toContain('approved');
    expect(r.items).toBeDefined();
    expect(r.raised).toHaveLength(1);
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'approved' });
  });

  test('a stop closes it as withdrawn and tells the lead', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ state: 'stopped' }));
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'withdrawn' });
    expect(r.told.some(t => t.message.includes('stopped'))).toBe(true);
  });

  test('a new digest is a new item: the old one is closed as superseded, the new one raised', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ digest: OTHER }));
    await r.items.reconcile();
    expect(r.itemsList().map(i => [i.key, i.closed?.reason])).toEqual([
      [watchAskKey('F12', DIGEST), 'superseded'],
      [watchAskKey('F12', OTHER), undefined],
    ]);
  });

  test('killed between the message and the close: the next pass closes it and sends the same message id again, never a new one', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ approval: 'approved' }));
    r.state.closeFails = 1;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    const first = r.told.map(t => t.sendId);
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'approved' });
    expect(r.told.map(t => t.sendId)).toEqual(first);
  });

  test('a dismissed item stays dismissed: it is not asked again, and nothing is raised under its key', async () => {
    const r = withWatch();
    await r.items.reconcile();
    const item = r.itemsList()[0];
    if (item !== undefined) item.state = 'dismissed';
    await r.items.reconcile();
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    expect(r.itemsList()[0]?.state).toBe('dismissed');
  });

  test('a lead that exists but cannot be told now keeps the item open; a lead that is gone does not', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ approval: 'approved' }));
    r.world.tellOk = false;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.alive.clear();
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'approved' });
  });

  test('Asks being off raises nothing and throws nothing', async () => {
    const r = withWatch();
    r.world.asksOff = true;
    await r.items.reconcile();
    expect(r.raised).toHaveLength(0);
  });
});

describe('the owner items: a stopped loop held for the owner', () => {
  test('a tripped run whose task still holds its trip is raised under the held key, once', async () => {
    const r = withHeld();
    await r.items.reconcile();
    await r.items.reconcile();
    expect(r.raised.map(i => i.key)).toEqual([heldAskKey('F12', 2, 3)]);
    expect(r.raised[0]?.input).toMatchObject({
      kind: 'reply',
      about: { kind: 'task', ref: 'F12' },
      raisedBy: 'daemon',
    });
    expect(loopsAskCardOf(r.raised[0]?.key)).toMatchObject({ kind: 'held', hold: 'loops.trip:F12:g2:3' });
  });

  test('More rounds: the hold is gone and the task is at work: the lead is told to run fy round start, then the item closes', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'work', hold: undefined });
    await r.items.reconcile();
    expect(r.told[0]?.message).toContain('fy round start');
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'withdrawn' });
  });

  test('New spec: parked, the lead is told to use fy task supersede', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'parked', hold: undefined });
    await r.items.reconcile();
    expect(r.told[0]?.message).toContain('fy task supersede');
  });

  test('Drop it: the lead is told, and the item closes', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'dropped', hold: undefined });
    await r.items.reconcile();
    expect(r.told[0]?.message).toContain('dropped');
    expect(r.itemsList()[0]?.state).not.toBe('open');
  });

  test('a newer trip replaces the old item: the old one closes superseded with nothing told, the new one is raised', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'stalled', hold: { ask: 'loops.trip:F12:g2:5', words: 'again' } });
    await r.items.reconcile();
    expect(r.told).toHaveLength(0);
    expect(r.itemsList().map(i => [i.key, i.closed?.reason])).toEqual([
      [heldAskKey('F12', 2, 3), 'superseded'],
      [heldAskKey('F12', 2, 5), undefined],
    ]);
  });

  test('a deadline-failed task (no hold) and a task of an older run generation raise nothing', async () => {
    const failed = withHeld('failed', undefined);
    await failed.items.reconcile();
    expect(failed.raised).toHaveLength(0);
    const older = withHeld();
    older.world.tripped = [{ task: 'F12', generation: 1, lead: 'fy-lead' }];
    await older.items.reconcile();
    expect(older.raised).toHaveLength(0);
  });

  test('old items under the plain loops.trip key are all closed as superseded, and the hold that still stands gets the new key', async () => {
    const r = withHeld();
    for (const n of [1, 2, 3])
      await r.port.raise({ kind: 'choice' } as never, { raiseKey: `loops.trip:F${String(n)}:g1:1` } as never);
    await r.port.raise({ kind: 'choice' } as never, { raiseKey: HOLD.ask } as never);
    await r.items.reconcile();
    const old = r.itemsList().filter(i => i.key.startsWith('loops.trip:'));
    expect(old.map(i => i.closed?.reason)).toEqual(['superseded', 'superseded', 'superseded', 'superseded']);
    expect(r.itemsList().some(i => i.key === heldAskKey('F12', 2, 3) && i.state === 'open')).toBe(true);
  });
});

describe('the owner items: a generic answer is refused and loses nothing', () => {
  test('the source refuses every answer, with what the owner typed quoted back, and tells the lead his words', async () => {
    const r = withWatch();
    await r.items.reconcile();
    const apply = r.state.source?.apply as unknown as (a: unknown) => Promise<{ refused: string }>;
    expect(apply).toBeDefined();
    const refused = await apply({
      answerId: 'an_000000000000000000000001',
      raiseKey: watchAskKey('F12', DIGEST),
      answer: { effect: 'approve', text: 'only after lunch' },
    });
    expect(refused.refused).toContain('only after lunch');
    expect(refused.refused).toContain('fy-lead');
    expect(r.told.some(t => t.ferret === 'fy-lead' && t.message.includes('only after lunch'))).toBe(true);
    expect(r.itemsList()[0]?.state).toBe('open');
  });

  test('an answer with no words is refused too, and nothing is sent', async () => {
    const r = withWatch();
    await r.items.reconcile();
    const apply = r.state.source?.apply as unknown as (a: unknown) => Promise<{ refused: string }>;
    const refused = await apply({
      answerId: 'an_000000000000000000000002',
      raiseKey: watchAskKey('F12', DIGEST),
      answer: { effect: 'approve' },
    });
    expect(refused.refused).toContain('own buttons');
    expect(r.told).toHaveLength(0);
  });
});
