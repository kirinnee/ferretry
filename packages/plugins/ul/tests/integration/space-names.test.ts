import { describe, expect, test } from 'bun:test';
import type { Contribution } from '@ferretry/kernel/contract';
import type { SpaceNames } from '../../contract/index.ts';
import { partKeysFrom } from '../../daemon/adapters/space-names.ts';

const THING = { kind: 'item', id: 'A1' } as const;
const source = (id: string, names: SpaceNames['names']): Contribution<SpaceNames> => ({ id, item: { names } });
const said: string[] = [];
const warn = (what: string, detail: Readonly<Record<string, unknown>>): void =>
  void said.push(`${what} ${String(detail.source)}`);
/** A clock held in the hand: a wait is given up when the test says the time is up. */
const handClock = () => {
  const waiting = new Set<() => void>();
  return {
    after: (_delay: unknown, run: () => void) => {
      waiting.add(run);
      return () => void waiting.delete(run);
    },
    up: () => void [...waiting].forEach(run => void run()),
    waiting: () => waiting.size,
  };
};
const keys = (sources: readonly Contribution<SpaceNames>[], clock = handClock()) =>
  partKeysFrom(() => sources, warn as never, clock as never);

describe('the names of the parts a text belongs to, from whoever contributes', () => {
  test('nobody contributing: no names, and nothing is asked', async () => {
    expect(await keys([])(THING)).toEqual([]);
  });

  test("the names are made into keys, the contributors' order and each one's nearest first are kept, repeats and non-names are dropped", async () => {
    const asked: unknown[] = [];
    const first = source('a', async thing => {
      asked.push(thing);
      return ['Order  Intake', '', 'x'.repeat(41)];
    });
    const second = source('b', async () => ['order intake', 'Stock']);
    expect(await keys([first, second])(THING)).toEqual(['order intake', 'stock']);
    expect(asked).toEqual([THING]);
  });

  test('at most five names are kept, nearest first', async () => {
    const many = source('a', async () => ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(await keys([many])(THING)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  test('a contributor that is late, throws (at once or later) or answers the wrong shape gives none, is named, and the others still answer', async () => {
    said.length = 0;
    const late = source('late', () => new Promise(() => undefined));
    const throws = source('throws', async () => {
      throw new Error('boom');
    });
    const syncThrows = source('sync', () => {
      throw new Error('at once');
    });
    const wrong = source('wrong', (async () => 'Orders') as never);
    const mixed = source('mixed', (async () => ['Orders', 7]) as never);
    const fine = source('fine', async () => ['Stock']);
    const clock = handClock();
    const answer = keys([late, throws, syncThrows, wrong, mixed, fine], clock)(THING);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    // Only the one that never answers is still waiting: the time is up for it, and no wait is left on the clock.
    expect(clock.waiting()).toBe(1);
    clock.up();
    expect(await answer).toEqual(['stock']);
    expect(clock.waiting()).toBe(0);
    expect(said.map(line => line.split(' ').at(-1)).sort()).toEqual(['late', 'mixed', 'sync', 'throws', 'wrong']);
  });
});
