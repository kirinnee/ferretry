import { describe, expect, test } from 'bun:test';
import type { TaskView } from '@ferretry/plugin-board/contract';
import { WeeksSchema } from '../../contract/index.ts';
import { medianText, shortLength, weekFacts, weeksShown, weekTitle } from '../../app/lib/week-words.ts';
import { type Ended, medianOf, weeksOf, WeeksReader } from '../../daemon/lib/weeks.ts';
import { askRow, at, builtTask, F1, HOUR, moved, ms, story, T0 } from '../support/world.ts';

const WEEK = 7 * 24 * HOUR;
const ended = (over: Partial<Ended>): Ended => ({
  id: 'F1',
  title: 'F1',
  at: T0,
  ms: HOUR,
  approved: true,
  cameBack: false,
  repair: false,
  ...over,
});

const world = (
  tasks: readonly TaskView[],
  options: { readonly unread?: number; readonly cut?: boolean; readonly broken?: boolean; readonly off?: boolean } = {},
) => {
  const finds: string[] = [];
  const row = askRow('A1', 6);
  const reader = new WeeksReader({
    nowMs: () => ms(10),
    board: () => ({
      card: async id => tasks.find(task => task.id === id),
      ...(options.off === true
        ? {}
        : {
            doneSince: async () => ({
              tasks,
              cut: options.cut === true,
              ...(options.unread === undefined ? {} : { unread: options.unread }),
            }),
          }),
    }),
    asks: {
      find: async ({ in: scope }: { readonly in: string }) => {
        finds.push(scope);
        if (options.broken === true) throw new Error('busy');
        return { rows: scope === 'task:F1' ? [row] : [], next: null, counts: {} };
      },
      show: async () => ({ closedAt: at(7), answeredBy: 'host' }),
      readAgenda: async () => undefined,
    } as never,
  });
  return { reader, finds };
};

describe('the last weeks', () => {
  test('half of them took no longer than the middle one', () => {
    expect([medianOf([]), medianOf([5]), medianOf([9, 1, 5]), medianOf([1, 2])]).toEqual([null, 5, 5, 2]);
  });

  test('each wish is in the one week it ended in, repairs are said apart, and the longest are named', () => {
    const weeks = weeksOf(
      [
        ended({ id: 'F1', ms: 1 }),
        ended({ id: 'F2', ms: 9, cameBack: true }),
        ended({ id: 'B3', ms: 5, repair: true, approved: false }),
        ended({ id: 'F4', ms: 3 }),
        ended({ id: 'F5', at: T0 - WEEK }),
        ended({ id: 'F6', at: T0 - 9 * WEEK }),
      ],
      T0,
    );
    expect(weeks).toHaveLength(8);
    expect(weeks[0]).toMatchObject({
      finished: 4,
      approved: 3,
      cameBack: 1,
      repairs: 1,
      repairMedianMs: 5,
      medianMs: 4,
    });
    expect(weeks[0]?.slowest.map(({ id }) => id)).toEqual(['F2', 'B3', 'F4']);
    expect(weeks[1]).toMatchObject({ finished: 1, repairs: 0, repairMedianMs: null });
    expect(weeks.slice(2).every(({ finished, medianMs }) => finished === 0 && medianMs === null)).toBe(true);
  });

  test('a wish ends where its own page says; a part of another is not one; what has a yes is asked for once', async () => {
    const part = builtTask('F2', { parent: { machineId: 'box', id: 'F1' } });
    const { reader, finds } = world([builtTask('F1'), part, builtTask('F3')]);
    const weeks = WeeksSchema.parse(await reader.read(F1));
    expect(weeks.weeks[0]).toMatchObject({ finished: 2, approved: 1 });
    expect(weeks.weeks[0]?.slowest).toEqual([
      { id: 'F3', title: 'F3', ms: 8 * HOUR },
      { id: 'F1', title: 'F1', ms: 7 * HOUR },
    ]);
    expect(weeks.notes).toEqual([]);
    await reader.read(F1);
    expect(finds.filter(scope => scope === 'task:F1')).toHaveLength(1);
    expect(finds.filter(scope => scope === 'task:F3')).toHaveLength(2);
  });

  test('a dropped wish was not finished', async () => {
    const dropped = builtTask('F1', {
      history: story([
        { h: 0, type: 'created', laneId: 'new' },
        { h: 3, type: 'dropped', reason: 'not needed' },
      ]),
      work: { kind: 'make', stage: 'dropped' },
    });
    expect((await world([dropped]).reader.read(F1)).weeks[0]?.finished).toBe(0);
  });

  test('a finished one whose history was deleted has no length, and that is said', async () => {
    const notes = async (unread: number) => (await world([builtTask('F1')], { unread }).reader.read(F1)).notes;
    expect(await notes(1)).toEqual([
      '1 more was finished, but the history is deleted, so nobody knows how long it took.',
    ]);
    expect((await notes(2))[0]).toContain('2 more were finished');
  });

  test('what was left out is said, and an older Board is named', async () => {
    const back = builtTask('F1', {
      history: story([
        { h: 0, type: 'created', laneId: 'new' },
        moved(1, 'work', 'built', 'built'),
        moved(2, 'built', 'work', 'doing'),
        moved(8, 'work', 'done', 'done'),
      ]),
    });
    const weeks = await world([back], { cut: true, broken: true }).reader.read(F1);
    expect(weeks.notes).toHaveLength(2);
    expect(weeks.weeks[0]).toMatchObject({ finished: 1, approved: 0, cameBack: 1 });
    await expect(world([], { off: true }).reader.read(F1)).rejects.toMatchObject({ status: 503 });
    await expect(world([]).reader.read(F1)).rejects.toMatchObject({ status: 404 });
  });

  test('a length over a bar has five letters at most', () => {
    const M = HOUR / 60;
    expect([1, 45 * M, 5.4 * HOUR, 23.6 * HOUR, 28 * HOUR, 48 * HOUR, 12 * 24 * HOUR].map(shortLength)).toEqual([
      '1m',
      '45m',
      '5h',
      '1d',
      '1.2d',
      '2d',
      '12d',
    ]);
  });

  test('the words of a week', () => {
    const week = { finished: 4, approved: 4, cameBack: 0, repairs: 0, repairMedianMs: null };
    expect(weekFacts({ ...week, finished: 0 })).toEqual([]);
    expect(weekFacts(week)).toEqual(['Your yes is recorded for all of them.', 'None came back after it was built.']);
    expect(weekFacts({ ...week, approved: 3, cameBack: 1, repairs: 1, repairMedianMs: HOUR })).toEqual([
      'Your yes is recorded for 3.',
      '1 came back after it was built.',
      '1 repair, in 1 h.',
    ]);
    expect(weekFacts({ ...week, repairs: 2, repairMedianMs: HOUR })[2]).toBe('2 repairs, half of them within 1 h.');
    expect(weekFacts({ ...week, finished: 1, approved: 1 })).toEqual([
      'Your yes is recorded.',
      'It never came back after it was built.',
    ]);
    expect(medianText(1, HOUR)).toBe('in 1 h');
    expect(weeksShown([{ finished: 0 }, { finished: 2 }, { finished: 0 }])).toHaveLength(2);
    expect(weeksShown([{ finished: 0 }, { finished: 0 }])).toHaveLength(1);
    expect(weekTitle({ from: at(0), to: at(24) }, 0)).toBe('Last 7 days');
    expect(weekTitle({ from: at(8), to: at(24 * 7 + 8) }, 1)).toBe('Nov 2 to Nov 9');
  });
});
