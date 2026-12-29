import { describe, expect, test } from 'bun:test';
import { aloneAskKey, loopsAskCardOf } from '../../contract/index.ts';
import { aloneItemTitle, watchClosedWords } from '../../daemon/lib/items/texts.ts';
import { itemsRig, watchFacts } from '../support/items-rig.ts';
// The raiser these words belong to: ../../daemon/lib/items/owner-items.ts (the quiet line of a watch its ferret started alone, point 176)

const started = (over = {}) => {
  const r = itemsRig();
  r.world.watches.set('F12', watchFacts({ alone: true, approval: 'approved', ...over }));
  return r;
};

describe('the quiet line of a watch its ferret started for itself', () => {
  test('one notice that asks nothing, keyed by the start, how often and until when, and no command in its words; raised once', async () => {
    const r = started({ command: './check-oak.sh', everySec: 300, until: '2026-12-24T18:00:00.000Z' });
    await r.items.reconcile();
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    expect(r.raised[0]?.key).toBe(aloneAskKey('F12', 1));
    expect(loopsAskCardOf(r.raised[0]?.key)).toEqual({ kind: 'alone', task: 'F12', generation: 1 });
    expect(r.raised[0]?.input.kind).toBe('notice');
    const context = String(r.raised[0]?.input.context);
    expect(context, 'no command in the words of an item').not.toContain('check-oak');
    expect(context).toContain('every 300 seconds');
    expect(context).toContain('Dec 24, 2026, 10:00 AM Pacific');
  });

  test('a watch the owner approved is not a notice, and a waiting one is a question, not a notice', async () => {
    const r = itemsRig();
    r.world.watches.set('F1', watchFacts({ task: 'F1', alone: false, approval: 'approved' }));
    r.world.watches.set('F2', watchFacts({ task: 'F2', alone: false, approval: 'pending' }));
    await r.items.reconcile();
    expect(r.raised.map(item => item.key.split(':')[0])).toEqual(['loops.watch']);
  });

  test('the line closes when the watch stops, and a new start is a new line', async () => {
    const r = started();
    await r.items.reconcile();
    r.world.watches.set('F12', watchFacts({ alone: true, state: 'stopped', approval: 'approved' }));
    await r.items.reconcile();
    expect(r.itemsList()[0]?.state).not.toBe('open');
    r.world.watches.set('F12', watchFacts({ alone: true, approval: 'approved', generation: 2 }));
    await r.items.reconcile();
    expect(r.raised.map(item => item.key)).toEqual([aloneAskKey('F12', 1), aloneAskKey('F12', 2)]);
  });

  test('a waiting watch that starts by itself under the rules is not asked about, and nothing is raised for the question', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts({ approval: 'pending' }));
    r.world.startAlone = async task => {
      r.world.watches.set(task, watchFacts({ alone: true, approval: 'approved' }));
      return true;
    };
    await r.items.reconcile();
    expect(r.raised.map(item => item.key.split(':')[0])).toEqual(['loops.alone']);
  });
});

describe('the words of the quiet line and of the closing note', () => {
  test('the title names the task, clipped; a task without a title still says what happened', () => {
    expect(aloneItemTitle('Fix the oak check')).toBe('A watch started: Fix the oak check');
    expect(aloneItemTitle(undefined)).toBe('A ferret started a watch on its own');
    expect(aloneItemTitle('   ')).toBe('A ferret started a watch on its own');
    expect(aloneItemTitle('word '.repeat(60)).length).toBeLessThan(120);
  });

  test('the note to a lead whose watch began on its own says nobody was asked; a person’s yes still says the owner approved', () => {
    const own = watchClosedWords('F12', 'approved', true);
    expect(own).toContain('runs on its own');
    expect(own).toContain('nobody was asked');
    expect(own).not.toContain('approved by the owner');
    expect(watchClosedWords('F12', 'approved')).toContain('approved by the owner');
  });
});
