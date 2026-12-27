import { expect } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './real-daemon.ts';

/** What the agenda-real-daemon*.test.ts files share: the seeded ferrets, one item to raise, and the board read back. */

export const bootAgendaDaemon = async (): Promise<RealDaemon> =>
  await bootRealDaemon(
    [
      ...['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f8', 'f9', 'p1'].map(id => ({ id, mode: 'auto' as const })),
      // The one whose items `clear --agents` takes: it may still raise, and is not known to be started by a person.
      { id: 'f7', mode: 'auto', unknownBirth: true },
      { id: 'i1', mode: 'interactive' },
      // Boards named like sub-verbs: a target said before the sub-verb must never be read as one.
      { id: 'done', mode: 'auto' },
      { id: 'dismiss', mode: 'auto' },
    ],
    {},
    { workOn: true },
  );

export interface Item {
  readonly id: string;
  readonly subject?: string;
}
export interface Board {
  readonly items: readonly Item[];
  readonly resolved?: readonly Item[];
}

/** The words a ferret needs to raise one independent item. */
export const raise = (title: string): string[] => [
  'agenda',
  'add',
  `Choose ${title}?`,
  '--title',
  title,
  '--premise',
  'A relay ships Friday',
  '--context',
  'Two regions are near',
  '--json',
];

/** The board the daemon serves for `ferret`, as the owner reads it. */
export const boardReader = (daemon: () => RealDaemon) => {
  const boardOf = async (ferret: string): Promise<Board> => {
    const read = await daemon().fy('owner', ['agenda', 'ls', '--session', ferret, '--json']);
    expect(read.code, read.err).toBe(0);
    return read.json as Board;
  };
  const openIds = async (ferret: string): Promise<string[]> => (await boardOf(ferret)).items.map(item => item.id);
  return { boardOf, openIds };
};
