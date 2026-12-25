import { describe, expect, test } from 'bun:test';
import { heldAskKey, leadGoneAskKey, loopsAskCardOf, parseLeadGoneKey, watchAskKey } from '../../contract/index.ts';
import { isLeadGoneReason, LEAD_GONE_REASON_LIKE, leadGoneReason } from '../../contract/round-run.ts';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { itemsRig, watchFacts } from '../support/items-rig.ts';
// The raiser these words belong to: ../../daemon/lib/items/owner-items.ts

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

describe('the owner items: the agenda approval of a watch is switched off', () => {
  test('a waiting watch raises no item, and an item an earlier build raised is closed without a word', async () => {
    const off = itemsRig({ watchApprovalOnAgenda: false });
    off.world.watches.set('F12', watchFacts());
    await off.items.reconcile();
    expect(off.raised).toHaveLength(0);
    // an item raised while it was on, then switched off: closed, nobody told, the watch itself untouched
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts());
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.watchApprovalOnAgenda = false;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'withdrawn' });
    expect(r.told).toHaveLength(0);
    expect(r.world.watches.get('F12')?.approval).toBe('pending');
  });
});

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
    expect(String(input.context)).toContain('fy watch show F12');
    expect(String(input.context)).toContain(`fy watch approve F12 --digest ${DIGEST}`);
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

  test('a stop closes it as withdrawn: the stop already told the lead, so only a creator who is not the lead is told, once', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ state: 'stopped' }));
    await r.items.reconcile();
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'withdrawn' });
    expect(r.told.map(t => t.ferret)).toEqual(['fy-maker']);
    const own = withWatch({ creator: 'fy-lead' });
    await own.items.reconcile();
    own.world.watches.set('F12', watchFacts({ state: 'stopped', creator: 'fy-lead' }));
    await own.items.reconcile();
    expect(own.told).toHaveLength(0);
  });

  for (const stage of ['dropped', 'done', 'superseded'] as const)
    test(`a watch that ended with its task (${stage}) closes its item and says why, and tells nobody`, async () => {
      const r = withWatch();
      await r.items.reconcile();
      r.world.watches.set('F12', watchFacts({ state: 'stopped' }));
      r.world.holds.set('F12', { stage, hold: undefined });
      await r.items.reconcile();
      expect(r.itemsList()[0]?.closed).toEqual({
        reason: 'withdrawn',
        note: `The task was ${stage}, so the watch ended.`,
      });
      expect(r.told).toHaveLength(0);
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
    if (item !== undefined) {
      item.state = 'dismissed';
      item.closed = { reason: 'dismissed' };
    }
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

  test('New spec: parked, a lead that owns the task is told to use fy task supersede', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'parked', hold: undefined, owner: 'fy-lead' });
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

describe('the owner items: the lead’s folder has three states', () => {
  test('an unreadable folder asks nothing, and an item that stands is left exactly as it is, with nobody told', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ folder: undefined, approval: 'pending' }));
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    expect(r.told).toHaveLength(0);
    const fresh = withWatch({ folder: undefined });
    await fresh.items.reconcile();
    expect(fresh.raised).toHaveLength(0);
  });

  test('a restart: the records are not loaded at the first pass, nothing false is said, and the item is the same one after', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ folder: undefined }));
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts());
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    expect(r.itemsList()[0]?.state).toBe('open');
    expect(r.told).toHaveLength(0);
  });

  test('a digest that comes back (folder A, then B approved, then A again) is asked again under a new key', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ digest: OTHER, approval: 'approved' }));
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts());
    await r.items.reconcile();
    expect(r.itemsList().map(i => [i.key, i.state])).toEqual([
      [watchAskKey('F12', DIGEST), 'answered'],
      [watchAskKey('F12', DIGEST, 2), 'open'],
    ]);
    expect(loopsAskCardOf(watchAskKey('F12', DIGEST, 2))).toMatchObject({ kind: 'watch', digest: DIGEST, time: 2 });
    // what the lead was told follows the state NOW: approved, it runs; never "asked again" for a watch that already stands approved
    expect(r.told.length).toBeGreaterThan(0);
    for (const each of r.told) {
      expect(each.message).toContain('approved');
      expect(each.message).not.toContain('asked');
    }
  });

  test('a digest the owner dismissed does not come back as a new item either', async () => {
    const r = withWatch();
    await r.items.reconcile();
    const item = r.itemsList()[0];
    if (item !== undefined) {
      item.state = 'dismissed';
      item.closed = { reason: 'dismissed' };
    }
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
  });
});

describe('the owner items: one failing item never stops the rest', () => {
  test('a raise that failed is tried again by the next pass, and the other items were not skipped', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts());
    r.world.watches.set('F13', watchFacts({ task: 'F13', digest: OTHER }));
    r.state.raiseFails = 1;
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    expect(r.warnings.length).toBeGreaterThan(0);
    await r.items.reconcile();
    expect(r.raised.map(i => i.key).sort()).toEqual([watchAskKey('F12', DIGEST), watchAskKey('F13', OTHER)].sort());
  });
});

describe('the owner items: a stopped loop that ends in other ways', () => {
  test('parked by the lead with the hold still on it: the item stays', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'parked', hold: HOLD });
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    expect(r.told).toHaveLength(0);
  });

  test('dropped by a typed command (the hold is left on the task): the lead is told, and the item closes', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'dropped', hold: HOLD, lastReason: 'out of scope' });
    await r.items.reconcile();
    expect(r.told[0]?.message).toContain('dropped');
    expect(r.told[0]?.message).toContain('out of scope');
    expect(r.itemsList()[0]?.state).not.toBe('open');
  });

  test('his words are quoted to the lead for each of the three choices, and a missing one says so', async () => {
    for (const [stage, reason, expected] of [
      ['work', 'more rounds: only fix the login part', 'only fix the login part'],
      ['parked', 'new spec: split the work in two', 'split the work in two'],
      ['dropped', 'drop: not worth it', 'not worth it'],
    ] as const) {
      const r = withHeld();
      await r.items.reconcile();
      r.world.holds.set('F12', { stage, hold: undefined, lastReason: reason, lastBy: { kind: 'owner' } });
      await r.items.reconcile();
      expect(r.told[0]?.message).toContain(`His words: “${expected}”`);
    }
    const none = withHeld();
    await none.items.reconcile();
    none.world.holds.set('F12', {
      stage: 'work',
      hold: undefined,
      lastReason: 'more rounds',
      lastBy: { kind: 'owner' },
    });
    await none.items.reconcile();
    expect(none.told[0]?.message).toContain('He wrote no words.');
  });

  test('an open item is judged by its own key: a run list too short to hold its task does not close it', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.tripped = [];
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    expect(r.told).toHaveLength(0);
  });

  test('the commands the item names are the real ones, in full', async () => {
    const r = withHeld();
    await r.items.reconcile();
    const context = String(r.raised[0]?.input.context);
    expect(context).toContain('fy task drop F12 --reason "<why>"');
    expect(context).toContain('fy task stage F12 work');
    // the person is told who writes the new spec, and with what
    expect(context).toContain(
      'its owner writes the new spec: type `fy task supersede F12 --words "<what changed>"` yourself',
    );
  });
});

describe('the owner items: a roster that is not loaded yet knows nothing', () => {
  test('a lead not found while the records load is told nothing and nothing closes; once loaded, it is told once and the item closes', async () => {
    const r = withWatch();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ approval: 'approved' }));
    r.world.alive.clear();
    r.world.rosterComplete = false;
    await r.items.reconcile();
    expect(r.told).toHaveLength(0);
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.alive.add('fy-lead');
    r.world.alive.add('fy-maker');
    r.world.rosterComplete = true;
    await r.items.reconcile();
    expect(r.told.map(t => t.ferret).sort()).toEqual(['fy-lead', 'fy-maker']);
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'approved' });
  });

  test('a stopped-loop item whose lead is not known yet stays open and the lead is told after, not never', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', {
      stage: 'work',
      hold: undefined,
      lastReason: 'more rounds: only the login',
      lastBy: { kind: 'owner' },
    });
    r.world.alive.clear();
    r.world.rosterComplete = false;
    await r.items.reconcile();
    expect(r.told).toHaveLength(0);
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.alive.add('fy-lead');
    r.world.rosterComplete = true;
    await r.items.reconcile();
    expect(r.told).toHaveLength(1);
    expect(r.told[0]?.message).toContain('only the login');
    expect(r.itemsList()[0]?.state).not.toBe('open');
  });

  test('a pending watch whose lead is GONE has its item closed, silently; one not known yet is left exactly as it is', async () => {
    const r = withWatch();
    await r.items.reconcile();
    // a lead that is gone has no folder either: the lead is asked FIRST
    r.world.watches.set('F12', watchFacts({ folder: undefined }));
    r.world.alive.clear();
    r.world.rosterComplete = false;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.rosterComplete = true;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'withdrawn' });
    expect(r.told).toHaveLength(0);
  });
});

describe('the owner items: who moved the task decides whose words they are', () => {
  test('a ferret that dropped it is named and its reason is its own, never the owner’s; a typed reason of his is quoted as his', async () => {
    const byFerret = withHeld();
    await byFerret.items.reconcile();
    byFerret.world.holds.set('F12', {
      stage: 'dropped',
      hold: undefined,
      lastReason: 'duplicate',
      lastBy: { kind: 'ferret', name: 'lanie' },
    });
    await byFerret.items.reconcile();
    const said = byFerret.told[0]?.message ?? '';
    expect(said).toContain('lanie dropped the task');
    expect(said).toContain("lanie's reason: “duplicate”");
    expect(said).not.toContain('the owner');
    expect(said).not.toContain('His words');

    const typed = withHeld();
    await typed.items.reconcile();
    typed.world.holds.set('F12', {
      stage: 'work',
      hold: undefined,
      lastReason: 'only the login part',
      lastBy: { kind: 'owner' },
    });
    await typed.items.reconcile();
    expect(typed.told[0]?.message).toContain('His words: “only the login part”');
    expect(typed.told[0]?.message).toContain(
      'fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>',
    );
  });
});

describe('the owner items: after New spec, the ferret that MAY write the spec is told how', () => {
  test('a holder that is not the task’s owner ferret is told who writes it; the owner ferret gets the command', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', {
      stage: 'parked',
      hold: undefined,
      lastBy: { kind: 'owner' },
      lastReason: 'new spec: split it',
      owner: 'fy-maker',
    });
    await r.items.reconcile();
    const toOwner = r.told.find(t => t.ferret === 'fy-maker');
    const toHolder = r.told.find(t => t.ferret === 'fy-lead');
    expect(toOwner?.message).toContain('fy task supersede F12 --words "<what changed>"');
    expect(toHolder?.message).toContain('fy-maker writes the new spec');
    expect(toHolder?.message).not.toContain('fy task supersede');
    expect(r.itemsList()[0]?.state).not.toBe('open');
  });

  test('a task owned by the person (no owner ferret): the holder is told to ask the owner, and is given no command it may not use', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'parked', hold: undefined, lastBy: { kind: 'owner' } });
    await r.items.reconcile();
    expect(r.told).toHaveLength(1);
    expect(r.told[0]?.message).toContain('Ask the owner for the new spec');
    expect(r.told[0]?.message).not.toContain('fy task supersede');
  });

  test('a holder that owns the task is told the command itself', async () => {
    const r = withHeld();
    await r.items.reconcile();
    r.world.holds.set('F12', { stage: 'parked', hold: undefined, lastBy: { kind: 'owner' }, owner: 'fy-lead' });
    await r.items.reconcile();
    expect(r.told).toHaveLength(1);
    expect(r.told[0]?.message).toContain('fy task supersede F12 --words "<what changed>"');
  });
});

describe('the owner items read well with the worst input (every word of a raised item goes through the notice checker)', () => {
  test('a stopped loop with a long task title and every reason: a short title, a short first line, the rest in the details', async () => {
    const r = itemsRig();
    r.world.tripped = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
    r.world.leads.set('F12', 'fy-lead');
    r.world.holds.set('F12', {
      stage: 'stalled',
      title: 'Make the long running rounds of the very long named task stop in a clear way',
      hold: {
        ask: HOLD.ask,
        words:
          'The deadline has passed. The same needs stayed open. The round limit is used up. Nothing new was found in three rounds in a row, so it stopped.',
      },
    });
    await r.items.reconcile();
    const input = r.raised[0]?.input as { title: string; why: string; context: string };
    expect(input.title.length).toBeLessThanOrEqual(50);
    expect(input.title.endsWith('… stopped after round 3')).toBe(true);
    expect(input.title).not.toContain('F12');
    expect(input.context).toContain('Task: F12');
    checkNoticeWords({ title: input.title, why: input.why, context: input.context });
  });

  test('a watch waiting for approval: a short title with the ref, a first line, the commands in the details', async () => {
    const r = withWatch({ lead: 'fy-lead' });
    await r.items.reconcile();
    const input = r.raised[0]?.input as { title: string; why: string; context: string };
    expect(input.title).toBe('F12: a watch waits for your approval');
    checkNoticeWords({ title: input.title, why: input.why, context: input.context });
  });
});

describe('e: the rounds of a task ended because the ferret that led it is gone', () => {
  test('the owner gets ONE notice that names the task and what helps, and it asks nothing', async () => {
    const r = itemsRig();
    r.world.leadGone = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
    r.world.holds.set('F12', { stage: 'work', title: 'Sort the pine ledger', hold: undefined });
    for (let pass = 0; pass < 3; pass += 1) await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    expect(r.raised[0]?.key).toBe(leadGoneAskKey('F12', 2));
    // Plain expects, not toMatchObject with matchers: Bun writes the matchers back into the received object.
    const input = r.raised[0]?.input as { kind: string; title: string; why: string; context: string };
    expect(input.kind).toBe('notice');
    expect(input.title).toMatch(/^Sort the pine.*: rounds ended, its lead is gone$/u);
    expect(input.why).toContain('the ferret that led this task is gone');
    expect(input.context).toContain('Give the task to another ferret');
    checkNoticeWords({ title: input.title, why: input.why, context: input.context });
  });

  test('z2: a task that is finished, dropped, replaced, failed or gone from the board gets no notice; an open one closes when its task ends', async () => {
    for (const stage of ['done', 'dropped', 'superseded', 'built', 'proven', 'failed', undefined]) {
      const r = itemsRig();
      r.world.leadGone = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
      if (stage !== undefined) r.world.holds.set('F12', { stage, hold: undefined });
      await r.items.reconcile();
      expect(r.raised, `stage ${String(stage)}`).toHaveLength(0);
    }
    const r = itemsRig();
    r.world.leadGone = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
    r.world.holds.set('F12', { stage: 'work', hold: undefined });
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.holds.set('F12', { stage: 'done', hold: undefined });
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).not.toBe('open');
  });

  test('z3: an open item closes only when THAT run no longer stands ended that way, never because the bounded list no longer shows it', async () => {
    const r = itemsRig();
    r.world.leadGone = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
    r.world.holds.set('F12', { stage: 'work', hold: undefined });
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    // 200 newer runs push it off the list; the run itself still stands ended that way.
    r.world.leadGone = [];
    r.world.leadGoneStanding = () => true;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.leadGoneStanding = () => false;
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).not.toBe('open');
  });

  test('z4: the words of the reason are ONE spelling: the runner writes it, the store pattern and the reader match it', () => {
    expect(isLeadGoneReason(leadGoneReason('my2-abc'))).toBe(true);
    expect(leadGoneReason('my2-abc')).toMatch(/^the lead .+ no longer exists$/u);
    expect(isLeadGoneReason('the lead was asked')).toBe(false);
    expect(isLeadGoneReason(null)).toBe(false);
    expect(LEAD_GONE_REASON_LIKE).toBe('the lead % no longer exists');
    expect(parseLeadGoneKey(leadGoneAskKey('F12', 2))).toEqual({ task: 'F12', generation: 2 });
    expect(parseLeadGoneKey('loops.trip:F12:g2:3')).toBeUndefined();
  });

  test('it closes when the run is no longer ended that way, and a closed one is never raised again', async () => {
    const r = itemsRig();
    r.world.leadGone = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
    r.world.holds.set('F12', { stage: 'work', hold: undefined });
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.leadGone = [];
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).not.toBe('open');
    r.world.leadGone = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
  });
});
