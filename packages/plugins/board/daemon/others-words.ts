/**
 * WHAT ANOTHER PART OF THE PROGRAM HAS TO SAY ABOUT A FERRET'S WORK (docs/board.md "The program raises nothing by itself"): Loops sees that work
 * stands still, and the Board has the one road for it (`lib/work/one-road.ts`). It names all that is true now, each time it looks; what is not named any more is
 * over, and what stood about it on a task ends; a task it can say nothing about now is left as it is.
 */
import type { BoardApi, WorkWordKind } from '../contract/index.ts';
import type { BoardDoor } from './board-door.ts';
import type { UnreadMarks } from './job-result-wiring.ts';

/** What the task's line says, one for each kind: by it the Board finds again what it put there. */
const LINES: Readonly<Record<WorkWordKind, string>> = {
  'loop-result': 'The result of a round waits, and no ferret has read it.',
  'loop-stuck': 'Its loop has not moved for a long time.',
};

export const othersWords =
  (needs: {
    readonly door: Pick<BoardDoor, 'look'>;
    readonly unread: Pick<UnreadMarks, 'put' | 'over'>;
  }): NonNullable<BoardApi['say']> =>
  async (kind, words, unread = () => false) => {
    await needs.door.look(
      kind,
      words.map(({ key, leadLine, toRead, ...word }) => ({
        ...word,
        key: `${kind}:${key}`,
        leadLine: async () => leadLine,
        settled: async () => false,
        leave: async () => await needs.unread.put(word.task, LINES[kind], toRead, `${kind}:${key}`),
      })),
    );
    // Last: a task that cannot be written holds back no word.
    const named = new Set<string>(words.map(({ task }) => task));
    await needs.unread.over(
      line => line === LINES[kind],
      { has: task => named.has(task) || unread(task) },
      'it is over',
    );
  };
