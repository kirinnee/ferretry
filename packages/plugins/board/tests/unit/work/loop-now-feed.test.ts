import { describe, expect, test } from 'bun:test';
import type { LoopNow, LoopNowSource } from '../../../contract/index.ts';
import { LoopNowBoard } from '../../../daemon/lib/work/loop-now.ts';
import { LoopNowFeed } from '../../../daemon/lib/work/loop-now-feed.ts';

const AT = '2026-12-24T22:00:00.000Z';
const told = (task: string, now: LoopNow['now'], over: Partial<LoopNow> = {}): LoopNow => ({
  task,
  generation: 1,
  loop: 'today',
  at: AT,
  now,
  ...over,
});

/** A source Loops would contribute: its whole answer, and the listener of its pushes. */
const source = (state: { all: readonly LoopNow[]; fails?: boolean }) => {
  const listeners = new Set<(now: LoopNow) => void>();
  const made: LoopNowSource = {
    all: async () => {
      if (state.fails === true) throw new Error('loops cannot say');
      return state.all;
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return { made, listeners, push: (now: LoopNow) => [...listeners].forEach(listener => listener(now)) };
};

function world(initial: readonly LoopNowSource[], mismatched: readonly string[] = []) {
  const live = { sources: [...initial] };
  const board = new LoopNowBoard();
  const lanes: string[] = [];
  const warned: string[] = [];
  const asked: ReadonlySet<string>[] = [];
  const feed = new LoopNowFeed({
    sources: () => live.sources,
    board,
    nameOf: async ferret => (ferret === 'my0abc-1' ? 'Nova' : ferret),
    relane: async task => void lanes.push(task),
    mismatched: async running => {
      asked.push(running);
      return mismatched;
    },
    nowMs: () => Date.parse('2026-12-24T22:30:00.000Z'),
    warn: text => void warned.push(text),
  });
  /** Lets the writes queued behind a push finish. */
  const settled = async (): Promise<void> => {
    await feed.refresh();
  };
  return { live, board, feed, lanes, warned, asked, settled };
}

describe('the Board hears where the loops are', () => {
  test('at boot the whole answer is taken: the lane of each running task is written and the line says where it is, by name', async () => {
    const loops = source({
      all: [
        told('F1', { kind: 'working', round: 2, of: 6, role: 'reviewer', ferrets: ['my0abc-1'] }),
        told('F2', { kind: 'began' }),
      ],
    });
    const w = world([loops.made]);
    await w.feed.refresh();
    expect(w.board.line('F1')).toBe('Round 2 of 6. Nova reviews');
    expect(w.board.running('F2')).toBe(true);
    expect([...w.lanes].sort()).toEqual(['F1', 'F2']);
    expect(w.asked).toHaveLength(1);
    expect([...(w.asked[0] ?? [])].sort()).toEqual(['F1', 'F2']);
  });

  test('a push changes ONE task at once; the same state again writes nothing', async () => {
    const loops = source({ all: [] });
    const w = world([loops.made]);
    await w.feed.refresh();
    w.lanes.length = 0;
    loops.push(told('F1', { kind: 'began' }));
    await new Promise<void>(resolve => queueMicrotask(resolve));
    await w.settled();
    expect(w.board.running('F1')).toBe(true);
    expect(w.lanes).toEqual(['F1']);
    w.lanes.length = 0;
    loops.push(told('F1', { kind: 'began' }));
    await w.settled();
    expect(w.lanes).toEqual([]);
  });

  test('a task the loops no longer name stops being Doing: its lane is written again', async () => {
    const answer = { all: [told('F1', { kind: 'began' })] as readonly LoopNow[] };
    const loops = source(answer);
    const w = world([loops.made]);
    await w.feed.refresh();
    expect(w.board.running('F1')).toBe(true);
    w.lanes.length = 0;
    answer.all = [];
    // the loop was told BEFORE the next ask
    await w.feed.refresh();
    expect(w.board.running('F1')).toBe(false);
    expect(w.lanes).toEqual(['F1']);
  });

  test('Loops off (no source at all): nothing stands in Doing for it, and a stored Doing lane is written back', async () => {
    const loops = source({ all: [told('F1', { kind: 'began' })] });
    const w = world([loops.made], ['F9']);
    await w.feed.refresh();
    w.lanes.length = 0;
    w.live.sources = [];
    await w.feed.refresh();
    expect(w.board.running('F1')).toBe(false);
    expect([...w.lanes].sort()).toEqual(['F1', 'F9']);
  });

  test('a source that cannot say leaves what was held alone and is named in the log; the others still count', async () => {
    const broken = source({ all: [], fails: true });
    const working = source({ all: [told('F2', { kind: 'began' })] });
    const w = world([working.made]);
    await w.feed.refresh();
    w.live.sources = [broken.made, working.made];
    await w.feed.refresh();
    expect(w.board.running('F2')).toBe(true);
    expect(w.warned.some(line => line.includes('could not say where its loops are'))).toBe(true);
  });

  test('stored lanes that disagree with their loop are written again, and a write that fails is named and the rest go on', async () => {
    const loops = source({ all: [] });
    const w = world([loops.made], ['F7', 'F8']);
    const written: string[] = [];
    const feed = new LoopNowFeed({
      sources: () => [loops.made],
      board: w.board,
      nameOf: async ferret => ferret,
      relane: async task => {
        if (task === 'F7') throw new Error('the card is gone');
        written.push(task);
      },
      mismatched: async () => ['F7', 'F8'],
      nowMs: () => Date.parse('2026-12-24T22:30:00.000Z'),
      warn: text => void w.warned.push(text),
    });
    await feed.refresh();
    expect(written).toEqual(['F8']);
    expect(w.warned.some(line => line.includes('F7') && line.includes('could not follow its loop'))).toBe(true);
  });

  test('stopping ends every listening', async () => {
    const loops = source({ all: [] });
    const w = world([loops.made]);
    await w.feed.refresh();
    expect(loops.listeners.size).toBe(1);
    w.feed.stop();
    expect(loops.listeners.size).toBe(0);
  });
});
