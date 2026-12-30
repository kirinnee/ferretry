import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * THE SECOND DOOR OF UL: a plugin that knows the parts of a project (a bounded context, a team, a service) tells UL their NAMES, and
 * nothing else. UL reads the words of each name where it reads a project's words, in the `parts:` of the repository's `UL.yaml`.
 * UL does not know who contributes: with nobody, a read is what it was.
 *
 * `names` is asked of the text a page shows (an item, a topic, a task) and answers the names of the parts that text belongs to, nearest
 * first. It is asked only after UL has decided the caller may read that text, at most {@link SPACE_NAMES_TIMEOUT_MS} ms is waited for it,
 * and an answer that is late, throws or has the wrong shape is no names (the log says whose).
 */
export const SPACE_THING_KINDS = ['item', 'topic', 'task'] as const;
export interface SpaceThing {
  readonly kind: (typeof SPACE_THING_KINDS)[number];
  readonly id: string;
}

export interface SpaceNames {
  names(thing: SpaceThing): Promise<readonly string[]>;
}

/** How many names one text takes from all contributors together. */
export const MAX_SPACE_NAMES = 5;
/** How long UL waits for one contributor. */
export const SPACE_NAMES_TIMEOUT_MS = 200;
/** A name is at most this many letters (a longer one is no name), and a file names at most so many parts (the rest are left out). */
export const MAX_PART_NAME = 40;
export const MAX_PARTS_PER_FILE = 40;

const isSpaceNames = (value: unknown): value is SpaceNames =>
  typeof value === 'object' && value !== null && typeof (value as { names?: unknown }).names === 'function';

/** `ul.spaces`: contributed by a plugin that names the parts of a project; UL is the only taker. */
export const UlSpaces = defineHook('ul.spaces', {
  mode: 'contribute',
  item: z.custom<SpaceNames>(isSpaceNames, 'a source of part names has a names(thing) function'),
});

/**
 * A part's name as UL compares it: runs of blanks are one space, the ends are trimmed, upper and lower case are the same. One name for
 * both sides of the door: the one a contributor gives and the one `UL.yaml` writes. `undefined`: not a name (empty, too long, a control
 * character in it).
 */
export function partKey(name: string): string | undefined {
  const key = name.replace(/\s+/gu, ' ').trim().toLowerCase();
  return key === '' || [...key].length > MAX_PART_NAME || /\p{Cc}/u.test(key) ? undefined : key;
}
