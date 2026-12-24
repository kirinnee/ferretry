import { describe, expect, test } from 'bun:test';
import { heldAskKey, watchAskKey } from '../../contract/index.ts';
import { itemsRig, watchFacts } from '../support/items-rig.ts';
// The raiser these tests belong to: ../../daemon/lib/items/owner-items.ts

const DIGEST = 'a'.repeat(64);
const HOLD = { ask: 'loops.trip:F12:g2:3', words: 'The same needs stayed open. (same-needs-open)' };

const stopped = () => {
  const r = itemsRig();
  r.world.tripped = [{ task: 'F12', generation: 2, lead: 'fy-lead' }];
  r.world.leads.set('F12', 'fy-lead');
  r.world.holds.set('F12', { stage: 'stalled', hold: HOLD });
  return r;
};

type Apply = (a: unknown) => Promise<{ refused: string }>;

describe('the owner items: a pass asked for while one is running', () => {
  test('the caller asking during a pass joins it, and what changed after the pass looked is picked up by one more pass before either returns', async () => {
    const r = stopped();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const real = r.port.raise.bind(r.port);
    let blocked = false;
    (r.port as unknown as { raise: unknown }).raise = async (input: never, meta: never) => {
      if (!blocked) {
        blocked = true;
        await gate;
      }
      return await real(input, meta);
    };
    const first = r.items.reconcile();
    // the first pass has read its facts and is raising F12: a second loop stops after that
    while (!blocked) await Bun.sleep(1);
    r.world.tripped = [...r.world.tripped, { task: 'F13', generation: 1, lead: 'fy-lead' }];
    r.world.leads.set('F13', 'fy-lead');
    r.world.holds.set('F13', {
      stage: 'stalled',
      hold: { ask: 'loops.trip:F13:g1:2', words: 'The same needs stayed open.' },
    });
    const second = r.items.reconcile();
    expect(second).toBe(first);
    release();
    await Promise.all([first, second]);
    expect(r.raised.map(each => each.key).sort()).toEqual([heldAskKey('F12', 2, 3), heldAskKey('F13', 1, 2)].sort());
    expect(r.warnings).toEqual([]);
  });
});

describe('the owner items: words typed on a stopped loop’s item', () => {
  test('the owner’s words reach the lead of the task, quoted, and the item stays open', async () => {
    const r = stopped();
    await r.items.reconcile();
    const apply = r.state.source?.apply as unknown as Apply;
    const refused = await apply({
      answerId: 'an_000000000000000000000009',
      raiseKey: heldAskKey('F12', 2, 3),
      answer: { effect: 'approve', text: 'try one more round first' },
    });
    expect(refused.refused).toContain('try one more round first');
    expect(r.told).toEqual([
      expect.objectContaining({ ferret: 'fy-lead', message: expect.stringContaining('try one more round first') }),
    ]);
    expect(r.itemsList()[0]?.state).toBe('open');
  });

  test('a task whose loop has no lead any more tells nobody and the refusal says so by saying nothing was sent', async () => {
    const r = stopped();
    await r.items.reconcile();
    r.world.leads.delete('F12');
    const apply = r.state.source?.apply as unknown as Apply;
    const refused = await apply({
      answerId: 'an_00000000000000000000000a',
      raiseKey: heldAskKey('F12', 2, 3),
      answer: { effect: 'approve', text: 'hello?' },
    });
    expect(r.told).toHaveLength(0);
    expect(refused.refused).toContain('hello?');
  });
});

describe('the owner items: a stopped loop that ended while nobody holds the task', () => {
  test('its item is closed and nobody is told: there is no holder to tell', async () => {
    const r = stopped();
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).toBe('open');
    r.world.leads.delete('F12');
    r.world.tripped = [];
    r.world.holds.set('F12', { stage: 'dropped', hold: undefined });
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).not.toBe('open');
    expect(r.told).toHaveLength(0);
  });
});

describe('the owner items: more open items than one page', () => {
  test('every page is read, so an old item on the second page is closed too', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts());
    r.world.watches.set('F13', watchFacts({ task: 'F13', digest: 'c'.repeat(64) }));
    await r.items.reconcile();
    expect(r.itemsList().map(each => each.state)).toEqual(['open', 'open']);
    r.world.watchApprovalOnAgenda = false;
    const all = r.port.find.bind(r.port);
    const pages: (string | undefined)[] = [];
    (r.port as unknown as { find: unknown }).find = async (query: { cursor?: string }) => {
      pages.push(query.cursor);
      const everything = await all(query as never);
      const mine = everything.rows;
      return query.cursor === undefined
        ? { ...everything, rows: mine.slice(0, 1), next: 'page-2' }
        : { ...everything, rows: mine.slice(1), next: null };
    };
    await r.items.reconcile();
    expect(pages).toContain('page-2');
    expect(r.itemsList().map(each => each.state)).toEqual(['answered', 'answered']);
    expect(watchAskKey('F12', DIGEST)).toContain('F12');
  });
});
