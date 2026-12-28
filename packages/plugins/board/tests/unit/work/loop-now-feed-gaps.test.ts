import { describe, expect, test } from 'bun:test';
import type { LoopNow, LoopNowSource } from '../../../contract/index.ts';
import { LoopNowBoard } from '../../../daemon/lib/work/loop-now.ts';
import { LoopNowFeed } from '../../../daemon/lib/work/loop-now-feed.ts';

/** The two paths of the feed the other rows do not reach: a push that cannot be taken, and a ferret nobody has a name for. */
const working = (task: string, ferrets: string[]): LoopNow => ({
  task,
  generation: 1,
  loop: 'today',
  at: '2026-12-24T22:00:00.000Z',
  now: { kind: 'working', round: 2, of: 6, role: 'reviewer', ferrets },
});

const feedOf = (source: LoopNowSource, nameOf: (ferret: string) => Promise<string>) => {
  const board = new LoopNowBoard();
  const warned: string[] = [];
  const feed = new LoopNowFeed({
    sources: () => [source],
    board,
    nameOf,
    announce: async () => undefined,
    nowMs: () => Date.parse('2026-12-24T22:30:00.000Z'),
    warn: text => void warned.push(text),
  });
  return { board, warned, feed };
};

describe('the feed of the loops’ lines: the paths that go wrong', () => {
  test('a push that cannot be taken is named, and the next push still lands', async () => {
    let listener: ((now: LoopNow) => void) | undefined;
    const source: LoopNowSource = {
      all: async () => [],
      subscribe: next => {
        listener = next;
        return () => undefined;
      },
    };
    // A name port that misbehaves once (it answers nothing at all): that push is lost, said out loud, and never stops the feed.
    let calls = 0;
    const world = feedOf(source, async () => {
      calls += 1;
      return (calls === 1 ? undefined : 'Nova') as never;
    });
    await world.feed.refresh();
    listener?.(working('F1', ['a']));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(world.warned.some(line => line.includes('a loop state of F1 could not be taken'))).toBe(true);
    expect(world.board.line('F1')).toBeUndefined();
    listener?.(working('F1', ['a']));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(world.board.line('F1')).toBe('Round 2 of 6. Nova reviews');
  });

  test('a ferret nobody has a name for is left out of the words, never shown by its id, when the whole answer is taken', async () => {
    const source: LoopNowSource = { all: async () => [working('F1', ['mx000000-00000000'])] };
    const world = feedOf(source, async ferret => ferret);
    await world.feed.refresh();
    expect(world.board.line('F1')).toBe('Round 2 of 6. A reviewer reviews');
  });
});
