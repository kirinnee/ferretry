/**
 * A START THE COMPUTER HAS NO ROOM FOR. Ferrets refuses it with a sentence (`machine-start-hold.ts`), and whoever starts ferrets by itself (Loops,
 * the Board) reads the cause back here: such a refusal is a WAIT. It is no failed start, uses up no try, and the start is made again until there is room.
 */

/** Why there is no room: the four sentences of the machine's own hold. */
export type BusyCause = 'disk' | 'memory' | 'daemon-memory' | 'load';

/** The computer's own refusal, read back by its four known openings: anything else (a login that ended, a runtime that is gone) is not a busy computer. */
export const busyCauseOf = (refusal: string): BusyCause | undefined =>
  // This one goes on with what is free and what it waits for.
  /^The disk is nearly full[;:]/u.test(refusal)
    ? 'disk'
    : refusal.startsWith('Memory is low;')
      ? 'memory'
      : refusal.startsWith('Ferretry itself is using a lot of memory;')
        ? 'daemon-memory'
        : refusal.startsWith('The machine is overloaded;')
          ? 'load'
          : undefined;

const WHY: Record<BusyCause, string> = {
  load: 'this computer is too busy',
  memory: 'the computer is short of memory',
  'daemon-memory': 'Ferretry is using a lot of memory',
  disk: 'the disk is nearly full: free some space',
};

/** The cause in a person's words, for a line that says what waits. */
export const noRoomWords = (cause: BusyCause): string => WHY[cause];

/** What a lead is told ONCE of a start that waits for room, after "… waits: "; it is told once more when it starts. */
export const waitsForRoomWords = (cause: BusyCause): string =>
  `${WHY[cause]}. It starts by itself, and you are told.`;
