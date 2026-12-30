import { describe, expect, it } from 'bun:test';
import { type YesStartsNeeds, yesStarts } from '../../../daemon/yes-starts.ts';

/** The owner's yes to a task nobody leads, over what is kept on disk (the notes) and what a restart forgets (the keys of the starts). */
const TASK = { id: 'F3', owner: 'f77' };
const world = (over: Partial<YesStartsNeeds> = {}) => {
  const written = new Map<string, string>();
  const said: string[] = [];
  const left: string[][] = [];
  const seen = { starts: 0, holder: undefined as string | undefined };
  const needs: YesStartsNeeds = {
    lead: async () => ({ ended: 'gone', causes: { kind: 'absent' } }) as never,
    start: async () => {
      seen.starts += 1;
      seen.holder = `new-${String(seen.starts)}`;
      return { ferret: seen.holder };
    },
    tell: async (ferret, line) => void said.push(`${ferret}: ${line}`),
    noteOnce: async (_task, text, requestId) => {
      if (written.has(requestId)) return false;
      written.set(requestId, text);
      return true;
    },
    holder: async () => seen.holder,
    note: async (_task, text, requestId) => void written.set(requestId, text),
    leave: async (...words) => void left.push(words),
    ...over,
  };
  return {
    needs,
    said,
    seen,
    written,
    left,
    says: async (sendId = 'spec-answer-1', task = TASK) => await yesStarts(needs)(task as never, 'go on', sendId),
  };
};

describe('the owner’s yes to a task nobody leads', () => {
  it('starts one ferret and tells it; the same answer again, with every memory of the start lost, starts nobody', async () => {
    const w = world();
    expect(await w.says()).toBe(true);
    expect(await w.says()).toBe(true);
    expect([w.seen.starts, w.said, w.left]).toEqual([1, ['new-1: go on', 'new-1: go on'], []]);

    // That ferret has ended: still nobody new, and nobody is told.
    w.seen.holder = undefined;
    expect(await w.says()).toBe(true);
    expect([w.seen.starts, w.said.length]).toEqual([1, 2]);

    // Another decision (a new version) is another yes.
    expect(await w.says('spec-answer-2')).toBe(true);
    expect(w.seen.starts).toBe(2);
  });

  it('says to a ferret it starts only what its brief does not say; one that has the task already hears it all', async () => {
    const w = world();
    const says = async () => await yesStarts(w.needs)(TASK as never, 'go on, and the words', 'a', 'go on');
    await says();
    await says();
    expect(w.said).toEqual(['new-1: go on', 'new-1: go on, and the words']);
  });

  it('starts nobody when the daemon stopped between the mark and the start: the mark is written first', async () => {
    const order: string[] = [];
    const marks = new Set<string>();
    const noteOnce = async (_task: unknown, _text: string, requestId: string): Promise<boolean> => {
      order.push('mark');
      return !marks.has(requestId) && marks.add(requestId).size > 0;
    };
    // The daemon stops there: the start never answers, and nothing after it is done.
    const stopped = world({
      noteOnce,
      start: () => {
        order.push('start');
        return new Promise(() => undefined);
      },
    });
    void stopped.says();
    await Bun.sleep(0);
    expect(order).toEqual(['mark', 'start']);

    const again = world({ noteOnce });
    expect(await again.says()).toBe(true);
    expect([again.seen.starts, again.said]).toEqual([0, []]);
  });

  it('says on the task why a start was refused', async () => {
    const w = world({
      start: async () => {
        throw new Error('No ferret was started on &F3: no quota');
      },
    });
    expect(await w.says()).toBe(true);
    expect([...w.written.values()].join('\n')).toContain('nobody goes on: No ferret was started on &F3: no quota');
    expect(w.said).toEqual([]);
    // It is there for the owner to read, not a line of the story alone.
    expect(w.left).toEqual([
      [
        'F3',
        'You approved its plan, and no ferret goes on with it.',
        expect.stringContaining('no quota'),
        'yes-start:spec-answer-1',
      ],
    ]);
  });

  it('never says that nobody goes on when only the line to the new ferret failed', async () => {
    const w = world({ tell: async () => await Promise.reject(new Error('the outbox is full')) });
    expect(await w.says()).toBe(true);
    const notes = [...w.written.values()].join('\n');
    expect(notes).toContain('could not tell it (the outbox is full); write it a line: go on');
    expect(notes).not.toContain('nobody goes on');
    expect(w.left.map(([, line]) => line)).toEqual(['Its ferret could not be told what you answered.']);
    expect(w.seen.starts).toBe(1);
  });

  it('leaves it to the lead’s own line while there is a lead, also one that stopped or cannot be read now', async () => {
    const leads: readonly YesStartsNeeds['lead'][] = [
      async () => 'running',
      async () => ({ ended: 'completed', causes: { kind: 'absent' } }) as never,
      async () => await Promise.reject(new Error('not all ferrets could be read yet')),
    ];
    for (const lead of leads) {
      const w = world({ lead });
      expect(await w.says()).toBe(false);
      expect([w.seen.starts, w.written.size]).toEqual([0, 0]);
    }
  });

  it('starts one on a task no ferret ever led, without asking about a lead', async () => {
    const w = world({ lead: async () => await Promise.reject(new Error('never asked')) });
    expect(await w.says('spec-answer-1', { id: 'F3', owner: '' })).toBe(true);
    expect(w.seen.starts).toBe(1);
  });
});
