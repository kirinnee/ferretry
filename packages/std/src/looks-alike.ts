/**
 * DO TWO SHORT TEXTS LOOK LIKE ONE THING? One pure judge for whoever makes a new item, topic or task and has to be told of an open one
 * that is about the same: the words both are ABOUT, never a score of how alike two sentences read. Nothing here reads a store, a clock or
 * a network. The numbers rest on the table of pairs in `tests/unit/looks-alike.test.ts`; none is written here from memory.
 */

/** What is compared of one thing: its title, and the start of what it says (the premise, the ask). */
export interface AlikeText {
  readonly title: string;
  readonly ask: string;
}

/** How much of the ask is read: its first characters say what it is about, the rest is detail. */
export const ALIKE_ASK_CHARS = 300;
/** Two things look alike when, on average, this share of the words of each title is in the other one (its title or its ask). */
export const ALIKE_SCORE = 0.6;
/** One word in common says a subject ("garden"), not a thing. */
const ALIKE_SHARED = 2;

const STOP = new Set(
  'a about an and are as at be by do does for from has have how i in is it its of on or our should that the their then there these this those to us we what when where which who will with you your can could would shall may might must not no yes so if than too very'.split(
    ' ',
  ),
);

/** The meaningful words of a text: lowercase, ids (`^A12`, `&F12`, `#3`), backticked text, numbers and stop words removed. */
export function wordsOf(text: string): readonly string[] {
  const plain = text
    .toLowerCase()
    .replace(/`[^`]*`/gu, ' ')
    .replace(/[\^&#!%@][a-z]?\d+(?::\w+)?/gu, ' ')
    .replace(/[^a-z0-9]+/gu, ' ');
  const seen = new Set<string>();
  for (const word of plain.split(' ')) {
    if (word === '' || STOP.has(word) || /^\d+$/u.test(word)) continue;
    seen.add(word);
  }
  return [...seen];
}

/** What a title NAMES and {@link wordsOf} leaves out: numbers, versions, ids, backticked text, words not in plain letters. */
export function namesOf(title: string): readonly string[] {
  const text = title.toLowerCase();
  const quoted = text.match(/`[^`]*`/gu) ?? [];
  const tokens = text.match(/[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*/gu) ?? [];
  return [...new Set([...quoted, ...tokens.filter(token => /[^a-z._-]/u.test(token))])];
}

const VOWEL = /[aeiouy]/u;

/** A word without `-ing` or `-ed`, its doubled end single again ("cutting" is "cut", "filling" stays "fill"); a word too short for one stays. */
const withoutEnding = (word: string, ending: string): string => {
  const rest = word.slice(0, -ending.length);
  if (rest.length < 3 || !VOWEL.test(rest)) return word;
  return /([^aeioulsz])\1$/u.test(rest) ? rest.slice(0, -1) : rest;
};

/**
 * One word as every form of it is compared: no plural, no `-ing`, no `-ed`, no last `e` ("fences", "fencing" and "fence" are "fenc"). It is
 * never shown, so a cut in the middle of a word is fine; two words that meet by it cost one more command and nothing else.
 */
export function stemOf(word: string): string {
  let stem = word;
  if (/(?:ies|ied)$/u.test(stem) && stem.length > 4) stem = `${stem.slice(0, -3)}y`;
  else if (/(?:ss|x|ch|sh|z)es$/u.test(stem)) stem = stem.slice(0, -2);
  else if (/[^aius]s$/u.test(stem) && stem.length > 3) stem = stem.slice(0, -1);
  if (stem.endsWith('ing')) stem = withoutEnding(stem, 'ing');
  else if (stem.endsWith('ed') && !stem.endsWith('eed')) stem = withoutEnding(stem, 'ed');
  return stem.length > 3 && stem.endsWith('e') ? stem.slice(0, -1) : stem;
}

/** Words that say what somebody does with a thing, or how it stands, and never what the thing is. */
const LIGHT = new Set(
  'add again all any approve ask big check choose confirm create decide first fix get give go help just keep last let look make more need new next note now ok old one open other out over pick please plan put question ready repair replace review say see set small some start still stop take tell test thing try up update use want way'
    .split(' ')
    .map(stemOf),
);

const stemsOf = (text: string): readonly string[] => [...new Set(wordsOf(text).map(stemOf))];
const within = (few: readonly string[], many: readonly string[]): boolean => few.every(word => many.includes(word));

const heavyOf = (stems: readonly string[]): readonly string[] =>
  stems.filter(stem => stem.length > 1 && !LIGHT.has(stem));

/** What a text is about: the stems of its meaningful words, the light ones left out. */
export const aboutOf = (text: string): readonly string[] => heavyOf(stemsOf(text));

/** The words of a title, read once: reading is nearly all that a comparison costs, and one title is often compared with several asks. */
export interface AlikeTitle {
  readonly about: readonly string[];
  readonly whole: readonly string[];
  readonly names: readonly string[];
}
export const titleRead = (title: string): AlikeTitle => {
  const whole = stemsOf(title);
  return { about: heavyOf(whole), whole, names: namesOf(title) };
};

/** A title with the start of one ask, ready to be compared. */
export interface AlikeRead {
  readonly title: AlikeTitle;
  readonly said: ReadonlySet<string>;
}
export const readBeside = (title: AlikeTitle, ask: string): AlikeRead => ({
  title,
  said: new Set([...title.about, ...aboutOf(ask.slice(0, ALIKE_ASK_CHARS))]),
});

/**
 * How much other things are about the same as this one, 0 to 1: of the words each title is about, the share the other one has too, in its
 * title or in the start of its ask, the two shares averaged. The words of the two asks are never compared with each other: they share a
 * way of speaking, not a thing. 0 with fewer than two words in common (unless one title is the other with light words beside it: "The hedge"
 * and "Check the hedges", never "Big hedge" and "Small hedge") and when both
 * titles name something (a number, a version, an id) and nothing the same: "Merge 51" and "Merge 52" are two things.
 */
export function likeness(one: AlikeRead, other: AlikeRead): number {
  const { about: mine, whole, names } = one.title;
  const { about: theirs, whole: theirWhole, names: theirNames } = other.title;
  if (mine.length === 0 || theirs.length === 0) return 0;
  if (names.length > 0 && theirNames.length > 0 && !names.some(name => theirNames.includes(name))) return 0;
  const found = mine.filter(word => other.said.has(word));
  const foundBack = theirs.filter(word => one.said.has(word));
  if (new Set([...found, ...foundBack]).size < ALIKE_SHARED) {
    const same = mine.length === theirs.length && within(mine, theirs);
    if (!same || !(within(whole, theirWhole) || within(theirWhole, whole))) return 0;
  }
  return (found.length / mine.length + foundBack.length / theirs.length) / 2;
}

/** {@link likeness} of two texts. The words of this one are read once, however many it is compared with. */
export function alikeTo(one: AlikeText): (other: AlikeText) => number {
  const mine = readBeside(titleRead(one.title), one.ask);
  return other => likeness(mine, readBeside(titleRead(other.title), other.ask));
}
