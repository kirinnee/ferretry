/**
 * THE ONE ROAD OF WHAT THE PROGRAM HAS TO SAY ABOUT A FERRET'S WORK (docs/board.md "The program raises nothing by itself"): the ferret decides how to go on, so
 *
 *   1. the ferret is told, once; one that ended by itself is started for it, one that a person or a limit stopped is not;
 *   2. it cannot hear, or it did nothing in ten minutes: the nearest ferret above it that can hear is told, once, by the same rule;
 *   3. nobody is left, or that one did nothing either: it stands on the task, where the owner finds it. Never an item of the program's own.
 *
 * Nothing is kept here that a restart would lose: when somebody was told is read back from the messages, by the key of the occasion.
 */

/** How long whoever was told has to act on it. */
export const ROAD_WAIT_MS = 10 * 60_000;

/** One thing to say, about one occasion. */
export interface RoadWord {
  /** Names the occasion: the same key twice is one thing said. */
  readonly key: string;
  /** Whose work it is about. */
  readonly ferret: string;
  readonly words: string;
  /** The same for the ferret above it, which reads whose work it is. */
  readonly leadWords: (name: string) => string;
  /** Whether it is done with by now: the owner has it, or it is true no more. */
  readonly settled: () => Promise<boolean>;
  /** Puts it on the task. Asked again when it fails, so twice must be as once. */
  readonly leave: () => Promise<void>;
}

/** `waiting`: somebody was told and still has time, so ask again later. */
export type RoadEnd = 'settled' | 'waiting' | 'left';

export interface RoadPorts {
  /** Who hears a word to this ferret: itself, or for a helper its lead. */
  readonly hears: (ferret: string) => Promise<string>;
  /** The ferrets above it, nearest first. */
  readonly above: (ferret: string) => Promise<readonly string[]>;
  readonly nameOf: (ferret: string) => Promise<string>;
  /** Whether no word reaches it: it does not run, and may not be started for one. */
  readonly deaf: (ferret: string) => Promise<boolean>;
  /** When these words went to this ferret, in milliseconds; `undefined`: they never did. */
  readonly sentAt: (ferret: string, key: string) => Promise<number | undefined>;
  /** Tells it, and starts it when it ended by itself. The same key twice is one message and one start. `stopped`: nobody read it. */
  readonly tell: (ferret: string, words: string, key: string) => Promise<'stopped' | undefined>;
  readonly now: () => number;
}

/** `silent`: it was told and did nothing in its time. */
type Asked = 'waiting' | 'silent' | 'deaf';

const leadKey = (key: string): string => `${key}.lead`;

/** One step along the road; the caller asks again on its clock while it answers `waiting`. */
export const oneRoad = (ports: RoadPorts): ((word: RoadWord) => Promise<RoadEnd>) => {
  /** Words that were taken and stand in no list of messages (they were refused on the way): they count from here, or they would go out at each look. */
  const taken = new Map<string, number>();
  const sentAt = async (ferret: string, key: string): Promise<number | undefined> =>
    (await ports.sentAt(ferret, key)) ?? taken.get(`${ferret} ${key}`);

  const ask = async (ferret: string, words: string, key: string): Promise<Asked> => {
    const at = await sentAt(ferret, key);
    if (at !== undefined) return ports.now() - at < ROAD_WAIT_MS ? 'waiting' : 'silent';
    if (await ports.deaf(ferret)) return 'deaf';
    if ((await ports.tell(ferret, words, key)) === 'stopped') return 'deaf';
    taken.set(`${ferret} ${key}`, ports.now());
    return 'waiting';
  };

  const askAbove = async (ferret: string, word: RoadWord): Promise<Asked> => {
    const above = await ports.above(ferret);
    const key = leadKey(word.key);
    // ONE of them is told: whoever was told before a restart is the one, also when a nearer one runs again since.
    for (const lead of above) if ((await sentAt(lead, key)) !== undefined) return await ask(lead, '', key);
    const words = word.leadWords(await ports.nameOf(ferret));
    for (const lead of above) {
      const asked = await ask(lead, words, key);
      if (asked !== 'deaf') return asked;
    }
    return 'deaf';
  };

  return async word => {
    const ferret = await ports.hears(word.ferret);
    const over = (end: RoadEnd): RoadEnd => {
      for (const each of taken.keys())
        if (each.endsWith(` ${word.key}`) || each.endsWith(` ${leadKey(word.key)}`)) taken.delete(each);
      return end;
    };
    if (await word.settled()) return over('settled');
    if ((await ask(ferret, word.words, word.key)) === 'waiting') return 'waiting';
    if ((await askAbove(ferret, word)) === 'waiting') return 'waiting';
    await word.leave();
    return over('left');
  };
};
