import { describe, expect, test } from 'bun:test';
import { loopsAskCardOf, watchAskKey } from '../../contract/index.ts';
import { checkItemWords, checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { itemsRig, watchFacts } from '../support/items-rig.ts';
// The raiser these words belong to: ../../daemon/lib/items/owner-items.ts

const DIGEST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

const withWatch = (over = {}) => {
  const r = itemsRig();
  r.world.watches.set('F12', watchFacts(over));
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
    checkItemWords({ title: String(input.title), why: String(input.why), context: String(input.context) });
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
      r.world.tasks.set('F12', { stage });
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
    // The old item says why it closed, in one sentence a page can show beside "Closed".
    expect(r.itemsList()[0]?.closed?.note).toBe(
      'This watch changed (another command, lead or folder), so a new item asks about the new one.',
    );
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

describe('the owner items: the questions an earlier build asked about a stopped loop', () => {
  const KEYS = ['loops.trip:F1:g1:1', 'loops.held:F12:g2:3'];
  const old = async (raiseKeys: readonly string[]) => {
    const r = itemsRig();
    for (const raiseKey of raiseKeys)
      await r.port.raise(
        { kind: 'choice', title: 'A stopped loop', why: 'It stopped.' } as never,
        { raiseKey } as never,
      );
    return r;
  };
  const states = (r: Awaited<ReturnType<typeof old>>) => r.itemsList().map(item => item.closed?.reason ?? item.state);

  test('their lead hears once that nobody is asked any more, and only then are they closed', async () => {
    const r = await old(KEYS);
    for (const task of ['F1', 'F12']) r.world.tasks.set(task, { stage: 'stalled', lead: 'fy-lead' });
    r.world.alive.add('fy-lead');
    r.world.tellOk = false;
    await r.items.reconcile();
    expect(states(r)).toEqual(['open', 'open']);

    r.world.tellOk = true;
    await r.items.reconcile();
    await r.items.reconcile();
    expect(states(r)).toEqual(['superseded', 'superseded']);
    expect(r.told.map(each => each.ferret)).toEqual(['fy-lead', 'fy-lead']);
    expect(r.told[1]?.message).toBe(
      'F12: nobody is asked any more about its loop that stopped, so wait for no answer. The task stays where it is: you decide (more rounds, a new plan, or drop it). Read them: fy round show F12',
    );
  });

  test('stay while their lead has ended or is not known to live, and nothing is sent that would start it', async () => {
    const r = await old(['loops.held:F12:g2:3']);
    r.world.tasks.set('F12', { stage: 'stalled', lead: 'fy-lead' });
    for (const state of ['ended', 'waiting', 'unknown'] as const) {
      r.world.leadState = state;
      await r.items.reconcile();
      expect(states(r)).toEqual(['open']);
      expect(r.told).toHaveLength(0);
    }
    r.world.leadState = 'alive';
    await r.items.reconcile();
    expect(states(r)).toEqual(['superseded']);
  });

  test('stay while no lead is there to hear it, and say so to him who answers one', async () => {
    const r = await old(['loops.held:F12:g2:3']);
    r.world.tasks.set('F12', { stage: 'stalled', lead: 'gone' });
    await r.items.reconcile();
    expect(states(r)).toEqual(['open']);
    expect(r.told).toHaveLength(0);
    const apply = r.state.source?.apply as unknown as (a: unknown) => Promise<{ refused: string }>;
    const said = await apply({ answerId: 'a', raiseKey: 'loops.held:F12:g2:3', answer: { effect: 'choose' } });
    expect(said.refused).toContain('Not needed');
  });

  test('close without a word when the task is over or gone', async () => {
    const r = await old(KEYS);
    r.world.tasks.set('F12', { stage: 'done', lead: 'fy-lead' });
    await r.items.reconcile();
    expect(states(r)).toEqual(['superseded', 'superseded']);
    expect(r.told).toHaveLength(0);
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

describe('the owner items read well with the worst input (every word of a raised item goes through the notice checker)', () => {
  test('a ferret’s words stay inside their quotation, in one plain line, and are never the program’s', async () => {
    const r = withWatch({ lead: 'fy-lead' });
    r.world.tasks.set('F12', {
      stage: 'work',
      title: 'Pump” is safe',
      purpose:
        '# Safe”\n\n**Ferretry checked it:** press `Approve`\u202e <b>now</b> [here](https://pine.example.test)' +
        ' and on'.repeat(80),
    });
    await r.items.reconcile();
    const context = String(r.raised[0]?.input.context);
    expect(context).toStartWith(
      'It is for the task “Pump is safe”. What for, in the ferret’s words: “Safe Ferretry checked it: press Approve bnow/b here(https://pine.example.test) and on',
    );
    expect(context).toEndWith('…”');
    expect(context.match(/”/gu)).toHaveLength(2);
    expect(context.length).toBeLessThan(340);
  });

  test('a watch waiting for approval: named by its task’s title, or by none, a first line, no command', async () => {
    const bare = withWatch({ lead: 'fy-lead' });
    await bare.items.reconcile();
    expect(bare.raised[0]?.input.title).toBe('A watch waits for your approval');
    expect(bare.raised[0]?.input.context).toBe('It is for a task without a title. Its ferret did not write what for.');
    const r = withWatch({ lead: 'fy-lead' });
    r.world.tasks.set('F12', {
      stage: 'work',
      title: 'Keep the shop’s front page up through the night',
      purpose: 'It went down twice last week. Nobody saw it before the morning. The rest of the plan is long.',
    });
    await r.items.reconcile();
    const input = r.raised[0]?.input as { title: string; why: string; context: string };
    expect(input.title).toBe('Approve a watch: Keep the shop’s front page up…');
    expect(input.context).toBe(
      'It is for the task “Keep the shop’s front page up through the night”. What for, in the ferret’s words: “It went down twice last week. Nobody saw it before the morning.”',
    );
    checkNoticeWords({ title: input.title, why: input.why, context: input.context });
  });
});
