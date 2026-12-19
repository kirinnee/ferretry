import { describe, it } from 'bun:test';
import should from 'should';
import {
  BUILT_IN_BLOCK_KINDS,
  defaultFreedBy,
  openBlocks,
  parseScheduleInput,
  topologicalOrder,
  transitiveDependents,
  waitedOnBy,
  wouldCycle,
} from '../../../daemon/lib/work/index.ts';
import { blockTargets, wouldCycleOver } from '../../../daemon/lib/work/graph.ts';
import { card, input, waitsOn } from './support.ts';

describe('block kinds', () => {
  it('names the event that frees each built-in kind', () => {
    should(defaultFreedBy('spec-after')).equal('approved');
    should(defaultFreedBy('conflict')).equal('merged');
    should(defaultFreedBy('release-after')).equal('released');
    should(defaultFreedBy('done-after')).equal('done');
    should(Object.keys(BUILT_IN_BLOCK_KINDS)).have.length(12);
  });

  it('is an open set: an unknown kind is accepted and has no default event', () => {
    should(defaultFreedBy('legal-review')).equal(null);
    should(defaultFreedBy('toString')).equal(null);
    const parsed = parseScheduleInput(
      input([card('a', { blocks: [{ kind: 'legal-review', on: null, freedBy: 'lawyer-said-ok', open: true }] })]),
    );
    should(parsed.ok).equal(true);
  });

  it('openBlocks keeps only the blocks still in the way', () => {
    const c = card('a', { blocks: [waitsOn('b'), waitsOn('c', 'build-after', false)] });
    should(openBlocks(c).map(b => b.on)).eql(['b']);
  });
});

describe('input parsing', () => {
  it('refuses duplicate ids and running cards that do not exist', () => {
    const dup = parseScheduleInput(input([card('a'), card('a')]));
    should(dup.ok).equal(false);
    const ghost = parseScheduleInput(input([card('a')], { running: [{ card: 'zz', as: 'helper' }] }));
    should(ghost.ok).equal(false);
  });

  it('refuses the same card listed twice as running', () => {
    const twice = parseScheduleInput(
      input([card('a', { state: 'running' })], {
        running: [
          { card: 'a', as: 'helper' },
          { card: 'a', as: 'helper' },
        ],
      }),
    );
    should(twice.ok).equal(false);
  });

  it('refuses a malformed card with a sentence', () => {
    const bad = parseScheduleInput({ cards: [{ id: '' }], projects: {}, machine: { maxRunning: -1 }, running: [] });
    should(bad.ok).equal(false);
  });
});

describe('topologicalOrder', () => {
  it('puts a chain blocker-first', () => {
    const cards = [card('c', { blocks: [waitsOn('b')] }), card('b', { blocks: [waitsOn('a')] }), card('a')];
    should(topologicalOrder(cards)).eql({ ok: true, order: ['a', 'b', 'c'] });
  });

  it('orders a diamond with ties broken by id', () => {
    const cards = [
      card('d', { blocks: [waitsOn('b'), waitsOn('c')] }),
      card('c', { blocks: [waitsOn('a')] }),
      card('b', { blocks: [waitsOn('a')] }),
      card('a'),
    ];
    should(topologicalOrder(cards)).eql({ ok: true, order: ['a', 'b', 'c', 'd'] });
  });

  it('ignores freed blocks, blocks on the world, and blocks on unknown cards', () => {
    const cards = [
      card('a', { blocks: [waitsOn('b', 'build-after', false)] }),
      card('b', { blocks: [waitsOn('a')] }),
      card('c', { blocks: [waitsOn('nope')] }),
    ];
    should(topologicalOrder(cards)).eql({ ok: true, order: ['a', 'b', 'c'] });
  });

  it('reports the cards on or behind a cycle', () => {
    const cards = [
      card('a', { blocks: [waitsOn('b')] }),
      card('b', { blocks: [waitsOn('a')] }),
      card('c', { blocks: [waitsOn('b')] }),
      card('free'),
    ];
    should(topologicalOrder(cards)).eql({ ok: false, cycle: ['a', 'b', 'c'] });
  });

  it('handles no cards', () => {
    should(topologicalOrder([])).eql({ ok: true, order: [] });
  });
});

describe('wouldCycle', () => {
  const chain = [card('a'), card('b', { blocks: [waitsOn('a')] }), card('c', { blocks: [waitsOn('b')] })];

  it('allows an edge that keeps the graph acyclic', () => {
    should(wouldCycle(chain, { card: 'a', on: 'zzz' })).equal(null);
    should(wouldCycle([...chain, card('d')], { card: 'd', on: 'c' })).equal(null);
  });

  it('refuses a self edge', () => {
    should(wouldCycle(chain, { card: 'a', on: 'a' })).eql(['a', 'a']);
  });

  it('refuses a direct back edge and shows the loop', () => {
    should(wouldCycle(chain, { card: 'a', on: 'b' })).eql(['a', 'b', 'a']);
  });

  it('refuses a long back edge and shows the whole loop', () => {
    should(wouldCycle(chain, { card: 'a', on: 'c' })).eql(['a', 'c', 'b', 'a']);
  });

  it('does not count a freed block as a path', () => {
    const freed = [card('a'), card('b', { blocks: [waitsOn('a', 'build-after', false)] })];
    should(wouldCycle(freed, { card: 'a', on: 'b' })).equal(null);
  });
});

describe('transitiveDependents', () => {
  it('counts what hangs behind a card, once, even through a diamond', () => {
    const cards = [
      card('a'),
      card('b', { blocks: [waitsOn('a')] }),
      card('c', { blocks: [waitsOn('a')] }),
      card('d', { blocks: [waitsOn('b'), waitsOn('c')] }),
    ];
    should(transitiveDependents(waitedOnBy(cards), 'a')).eql(['b', 'c', 'd']);
    should(transitiveDependents(waitedOnBy(cards), 'd')).eql([]);
  });

  it('terminates on a cycle and never lists the card itself', () => {
    const cards = [card('a', { blocks: [waitsOn('b')] }), card('b', { blocks: [waitsOn('a')] })];
    should(transitiveDependents(waitedOnBy(cards), 'a')).eql(['b']);
  });
});

describe('wouldCycleOver (a lazy graph)', () => {
  it('reads only the cards the walk reaches, each as often as it is asked', () => {
    // Arrange: a -> b -> c; every other card is one the walk never reaches.
    const asked: string[] = [];
    const waits: Record<string, readonly string[]> = { a: ['b'], b: ['c'], c: [] };
    const waitsOf = (id: string): readonly string[] => {
      asked.push(id);
      return waits[id] ?? [];
    };

    // Act
    const loop = wouldCycleOver(waitsOf, { card: 'c', on: 'a' });
    const none = wouldCycleOver(waitsOf, { card: 'a', on: 'c' });

    // Assert
    should(loop).eql(['c', 'a', 'b', 'c']);
    should(none).equal(null);
    should(asked).eql(['a', 'b', 'c']);
  });

  it('reads the targets of one set of blocks: open card edges to cards that exist, once each, in id order', () => {
    const blocks = [waitsOn('z'), waitsOn('b'), waitsOn('b'), waitsOn('gone'), waitsOn('f', 'build-after', false)];
    should(blockTargets(blocks, id => id !== 'gone')).eql(['b', 'z']);
  });
});
