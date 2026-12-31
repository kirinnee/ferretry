/**
 * THE ONE ROAD OF WHAT THE PROGRAM HAS TO SAY ABOUT A FERRET'S WORK (docs/board.md "The program raises nothing by itself"): the ferret decides how to go on, so
 *
 *   1. the ferret is told, once (one that another ferret started never hears the Board: its lead is told for it); one that ended by itself is started for it, one that a
 *      person or a limit stopped is not;
 *   2. it cannot hear, or it did nothing in ten minutes: the nearest ferret above it is told, once, by the same rule, then the one above that one, and so on to the top;
 *   3. nobody is left: it stands on the task, where the owner finds it. Never an item of the program's own.
 *
 * What is due for one ferret at one look goes out as ONE message, so many tasks are one start and one turn. The ten minutes begin when the ferret can have
 * read it: one in the middle of a long turn has it in its queue, and nobody else begins the same work meanwhile.
 *
 * Who was told, and when, is a line in the task's story, written BEFORE the message goes out: a restart tells and starts nobody twice, and one that falls
 * between the two loses a word to a ferret, never the owner's result: the next step comes after its time. Words that are only to be read (what the owner
 * wrote) have that line AFTER they went out: they are the same message when they go again, and are lost at no point.
 */
import type { TaskId } from '../../../contract/index.ts';

/** How long whoever was told has to act on it. */
export const ROAD_WAIT_MS = 10 * 60_000;
/** A turn that never ends keeps the next one waiting no longer than this. */
export const ROAD_UNREAD_MS = 60 * 60_000;
/** What is older than this when it is first said is no reason to start a ferret: an update would start one for each thing that was ever left. */
export const ROAD_OLD_MS = 60 * 60_000;

/** One thing to say, about one occasion on one task. */
export interface RoadWord {
  readonly task: TaskId;
  /** Names the occasion: the same key twice is one thing said. */
  readonly key: string;
  /** When the occasion began: what the story says from before it is about another one. */
  readonly since: string;
  /** Whose work it is about. */
  readonly ferret: string;
  /** What is wrong, as the task's story says it after "told Nova: ". */
  readonly what: string;
  /** What the ferret reads of its own work, as one paragraph: it stands alone, or as one line among others. */
  readonly line: string;
  /** The same for any other ferret, which reads whose work it is. */
  readonly leadLine: (name: string) => Promise<string>;
  /** It is enough that somebody has it: nothing is waited for. */
  readonly onlyToRead?: true;
  /** Where nobody could hear it and it was left on the task: it is said after all as soon as one of them can, once. Only for words that are to be read. */
  readonly saidLater?: true;
  /** Its own ferret is not to be told, whether it can hear or not: the caller knows that it may not be started. The one above it is the first. */
  readonly notItself?: true;
  /** A mere line: whoever runs hears it, and a ferret that ended is not started for it. */
  readonly startsNobody?: true;
  /** No ferret can do anything about it (the Agenda is off): it goes to the task at once. */
  readonly forNobody?: true;
  /** Whether it is done with by now: the owner has it, or it is true no more. */
  readonly settled: () => Promise<boolean>;
  /** Puts it on the task. Asked again when it fails, so twice must be as once. */
  readonly leave: () => Promise<void>;
}

/** `waiting`: somebody was told and still has time, or nobody could be asked now; ask again later. */
export type RoadEnd = 'settled' | 'waiting' | 'left';

export interface RoadPorts {
  /** Who hears a word to this ferret: itself, or for a helper its lead. */
  readonly hears: (ferret: string) => Promise<string>;
  /** The ferrets above it, nearest first. It throws while that cannot be known. */
  readonly above: (ferret: string) => Promise<readonly string[]>;
  readonly nameOf: (ferret: string) => Promise<string>;
  /** Whether no word reaches it: it does not run, and may not be started for one (`asItIs`: for this word nobody is). */
  readonly deaf: (ferret: string, asItIs: boolean) => Promise<boolean>;
  /** When the daemon first wrote exactly this line into the story of the task since then, in milliseconds: ALL of the story, not its newest lines. */
  readonly notedAt: (task: TaskId, text: string, since: string) => Promise<number | undefined>;
  /** Writes that line; the same key twice is one line. */
  readonly note: (task: TaskId, text: string, key: string) => Promise<void>;
  /** Since when the ferret can have read what went to it at `at`; `undefined`: it is still in the turn it was in then. */
  readonly readAt: (ferret: string, at: number) => Promise<number | undefined>;
  /** Tells it, and with `start` starts it when it ended by itself. The same key twice is one message and one start. `stopped`: nobody read it. */
  readonly tell: (
    ferret: string,
    text: string,
    key: string,
    about: { readonly task: TaskId; readonly start: boolean },
  ) => Promise<'stopped' | undefined>;
  readonly now: () => number;
  readonly warn: (message: string) => void;
}

/** The road as its callers have it. */
export interface Road {
  /** One look for everything a caller has to say; what goes to one ferret is one message. */
  readonly look: (words: readonly RoadWord[]) => Promise<ReadonlyMap<string, RoadEnd>>;
  /** Whether this was said before, to a ferret or on the task. */
  readonly begun: (word: Pick<RoadWord, 'task' | 'what' | 'since'>) => Promise<boolean>;
}

/** What goes to one ferret at one look. */
interface Due {
  readonly word: RoadWord;
  readonly line: string;
  readonly story: string;
}
/** `never`: it was not told; `silent`: it was, and did nothing in its time. */
type Told = 'never' | 'waiting' | 'silent';

/** How the line of a told ferret begins and ends, whoever it was: with one, the road of this word was begun. */
export const toldLineOf = (what: string): { readonly begins: string; readonly ends: string } => ({
  begins: 'told ',
  ends: `: ${what}`,
});
const storyOf = (name: string, { what }: Pick<RoadWord, 'what'>): string => {
  const { begins, ends } = toldLineOf(what);
  return `${begins}${name}${ends}`;
};
/** The line of a word that came to the end of the road: after a restart it is not put on the task again, whatever the owner did with it. */
export const leftOf = (word: Pick<RoadWord, 'what'>): string => `no ferret did it, so it stands here: ${word.what}`;
const MOST_FAILED = 200;
const MANY = 'There is more than one thing to look at:';
const textOf = (due: readonly Due[]): string =>
  due.length === 1 ? (due[0] as Due).line : [MANY, ...due.map(each => `- ${each.line}`)].join('\n');
/** The same things to the same ferret are the same message, in whatever order they were found. */
const messageKey = (due: readonly Due[]): string =>
  `road.${due
    .map(each => each.word.key)
    .toSorted()
    .join('+')}`;

/** One step along the road for everything the caller has to say; it asks again on its clock while a word is `waiting`. */
export const oneRoad = (ports: RoadPorts): Road['look'] => {
  /** Whose message came back unread: it counts as one that cannot hear, at once and not after its ten minutes. */
  const unread = new Set<string>();
  /** The first look that found it read, so that a new turn of the ferret does not begin its time again. */
  const readAt = new Map<string, number>();
  /** What was said of words that could not go on: a board that takes no writes refuses at every look. */
  const failed = new Set<string>();
  const mark = (word: RoadWord, ferret: string): string => `${word.key} ${ferret}`;

  const toldTo = async (word: RoadWord, ferret: string, story: string): Promise<Told> => {
    if (unread.has(mark(word, ferret))) return 'silent';
    const at = await ports.notedAt(word.task, story, word.since);
    if (at === undefined) return 'never';
    const read = readAt.get(mark(word, ferret)) ?? (await ports.readAt(ferret, at));
    if (read === undefined) return ports.now() - at < ROAD_UNREAD_MS ? 'waiting' : 'silent';
    readAt.set(mark(word, ferret), read);
    return ports.now() - Math.max(read, at) < ROAD_WAIT_MS ? 'waiting' : 'silent';
  };

  /** Whether words that are only to be read reached this ferret. */
  const has = (word: RoadWord, ferret: string, told: Told): boolean =>
    word.onlyToRead === true && told !== 'never' && !unread.has(mark(word, ferret));

  /** How the story names those above `name`: a line is found by the name, so one with the very name of the ferret, or of one nearer than itself, is another one by its id. */
  const namedAbove = async (
    name: string,
    above: readonly string[],
  ): Promise<readonly { readonly lead: string; readonly name: string }[]> => {
    const names = [name, ...(await Promise.all(above.map(async lead => await ports.nameOf(lead))))];
    return above.map((lead, at) => {
      const own = names[at + 1] as string;
      return { lead, name: names.indexOf(own) <= at ? `${own} (${lead})` : own };
    });
  };

  /**
   * A word that was left on the task at `at`, for nobody could hear it: the first of them that can hear is told now. Only a line that says who was told ends
   * it: while nobody can hear, or a message comes back unread, nothing is written and it is asked again at every look.
   */
  const later = async (word: RoadWord, at: number): Promise<'settled' | 'waiting' | { to: string; due: Due }> => {
    const now: RoadWord = {
      ...word,
      key: `${word.key}:later`,
      since: new Date(at).toISOString(),
      what: `${word.what}; nobody could hear it before`,
      startsNobody: true,
    };
    const ferret = await ports.hears(word.ferret);
    const name = await ports.nameOf(ferret);
    let told: { to: string; due: Due } | undefined;
    for (const { lead: each, name: own } of [
      { lead: ferret, name },
      ...(await namedAbove(name, await ports.above(ferret))),
    ]) {
      const story = storyOf(own, now);
      if ((await ports.notedAt(now.task, story, now.since)) !== undefined) return 'settled';
      if (told !== undefined || (await ports.deaf(each, true))) continue;
      const line = each === word.ferret ? word.line : await word.leadLine(await ports.nameOf(word.ferret));
      told = { to: each, due: { word: now, line, story } };
    }
    return told ?? 'waiting';
  };

  /** Where one word stands: who is to be told now, or what became of it. */
  const next = async (word: RoadWord): Promise<Exclude<RoadEnd, 'left'> | 'nobody' | { to: string; due: Due }> => {
    if (await word.settled()) return 'settled';
    const left = await ports.notedAt(word.task, leftOf(word), word.since);
    if (left !== undefined) return word.saidLater === true ? await later(word, left) : 'settled';
    if (word.forNobody === true) return 'nobody';
    const ferret = await ports.hears(word.ferret);
    const name = await ports.nameOf(ferret);
    const told = await toldTo(word, ferret, storyOf(name, word));
    if (has(word, ferret, told)) return 'settled';
    if (told === 'waiting') return 'waiting';
    const deafTo = async (to: string): Promise<boolean> => await ports.deaf(to, word.startsNobody === true);
    const lineFor = async (to: string): Promise<string> =>
      to === word.ferret ? word.line : await word.leadLine(await ports.nameOf(word.ferret));
    // A helper's word is heard by its lead, which is another one than the helper that is not to be told.
    const passed = word.notItself === true && ferret === word.ferret;
    if (told === 'never' && !passed && !(await deafTo(ferret)))
      return { to: ferret, due: { word, line: await lineFor(ferret), story: storyOf(name, word) } };
    const above = await ports.above(ferret);
    const leads = await namedAbove(name, above);
    // One after the other, and never back down: whoever is nearer than the last one told had its turn, also when it runs again since.
    let from = 0;
    for (const [at, each] of leads.entries()) {
      const { lead } = each;
      const lately = await toldTo(word, lead, storyOf(each.name, word));
      if (has(word, lead, lately)) return 'settled';
      if (lately === 'waiting') return 'waiting';
      if (lately === 'silent') from = at + 1;
    }
    for (const each of leads.slice(from))
      if (!(await deafTo(each.lead)))
        return { to: each.lead, due: { word, line: await lineFor(each.lead), story: storyOf(each.name, word) } };
    return 'nobody';
  };

  const noted = async (ferret: string, { word, story }: Due): Promise<boolean> =>
    await guarded(word, async () => await ports.note(word.task, story, `road.${word.key}.${ferret}`));

  const send = async (ferret: string, due: readonly Due[]): Promise<void> => {
    const ready: Due[] = [];
    // One whose line could not be written waits for the next look, and holds back no other.
    for (const each of due) if (each.word.onlyToRead === true || (await noted(ferret, each))) ready.push(each);
    const [first] = ready;
    if (first === undefined) return;
    const about = { task: first.word.task, start: ready.some(each => each.word.startsNobody !== true) };
    const unheard = (await ports.tell(ferret, textOf(ready), messageKey(ready), about)) === 'stopped';
    for (const each of ready)
      if (unheard) unread.add(mark(each.word, ferret));
      else if (each.word.onlyToRead === true) await noted(ferret, each);
  };

  /** Whether it went through; a failure is said once and asked again at every look. */
  const guarded = async (word: Pick<RoadWord, 'task'>, act: () => Promise<void>): Promise<boolean> => {
    try {
      await act();
      return true;
    } catch (error) {
      const message = `what is to be said about ${word.task} waits for a later look: ${String(error)}`;
      if (!failed.has(message)) ports.warn(message);
      if (failed.size >= MOST_FAILED) failed.clear();
      failed.add(message);
      return false;
    }
  };

  const forget = (word: RoadWord): void => {
    for (const held of [unread, readAt])
      for (const key of held.keys()) if (key.startsWith(`${word.key} `)) held.delete(key);
  };

  return async words => {
    const ends = new Map<string, RoadEnd>();
    const out = new Map<string, Due[]>();
    for (const word of words) {
      ends.set(word.key, 'waiting');
      await guarded(word, async () => {
        const step = await next(word);
        if (typeof step === 'object') {
          out.set(step.to, [...(out.get(step.to) ?? []), step.due]);
          return;
        }
        if (step === 'waiting') return;
        if (step === 'nobody') {
          await word.leave();
          await ports.note(word.task, leftOf(word), `road.${word.key}.left`);
        }
        ends.set(word.key, step === 'nobody' ? 'left' : step);
        forget(word);
      });
    }
    for (const [ferret, due] of out) await guarded((due[0] as Due).word, async () => await send(ferret, due));
    return ends;
  };
};
