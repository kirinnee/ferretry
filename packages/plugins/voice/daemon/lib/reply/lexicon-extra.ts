/**
 * EVERY WORD KOKORO IS GIVEN HAS SOUNDS. sherpa-onnx 2.x has no espeak-ng (its own message: "espeak-ng is no longer used.
 * Language is determined by the lexicon files you provide"), and its native addon ignores sounds handed to it at
 * generate time, so a word that is not in `lexicon-us-en.txt` is skipped: "I opened Kubernetes" is spoken "I". sherpa
 * also splits words at spaces only, so `(x)`, `"quoted"`, `it’s` and `café` are each one unknown word and skipped too.
 * A line whose every word is unknown leaves sherpa nothing to say, and the native addon then crashes the whole voice
 * host (measured: a segmentation fault on "Kubernetes" alone, and on an empty line).
 *
 * The remedy, measured on the pinned 2.0.3 library: sherpa accepts a second lexicon after a comma, and when a word with
 * hyphens is not in the lexicon it looks each part up and joins their sounds with no pause. So the second lexicon holds
 * one made-up word per Kokoro sound ({@link phonemeWords}), and before a line reaches sherpa every word the lexicon
 * lacks is rewritten as those words joined by hyphens: Kubernetes becomes the sounds `k u b ə ɹ n i t s`, which Parakeet
 * then hears as "Kubernetes". The sounds of a missing word come from, in order:
 *
 *  1. its stem's, plus the ending (-s, -ed, -ing): "opened" is "open" and /d/ ({@link soundsFromStem});
 *  2. a name made of words the lexicon has: "github" is "git" and "hub" ({@link COMPOUNDS} and two or three whole words);
 *  3. its letters, by rule (`letter-sounds.ts`): a guess, and a guess is heard where a skipped word is not.
 *
 * An acronym ("API", "PR") and a word with no vowel ("npm") are spelled letter by letter instead, as people say them.
 * Only a word with no letter or digit Kokoro can say (日本, an emoji) is left out, and it is COUNTED, so the worker can
 * log that it did and never hands sherpa a line with nothing in it.
 *
 * Pure: text in, text out. The worker reads the pinned lexicon and the model's sounds, writes the second lexicon beside
 * the first, and rewrites each line with {@link speakableText}.
 */
import { soundsFromLetters } from './letter-sounds.ts';

/** word → its sounds, as a lexicon line is (`word` then sounds separated by spaces). */
export type Lexicon = ReadonlyMap<string, string>;

export function parseLexicon(text: string): Lexicon {
  const entries = new Map<string, string>();
  for (const line of text.split('\n')) {
    const cut = line.indexOf(' ');
    if (cut > 0 && !entries.has(line.slice(0, cut))) entries.set(line.slice(0, cut), line.slice(cut + 1).trim());
  }
  return entries;
}

const SIBILANT = new Set(['s', 'z', 'ʃ', 'ʒ', 'ʧ', 'ʤ']);
const VOICELESS = new Set(['p', 't', 'k', 'f', 'θ']);
const VOWEL_LETTER = /[aeiou]/;

const lastSound = (sounds: string): string => sounds.slice(sounds.lastIndexOf(' ') + 1);

/** The sounds of a plural or third-person -s after a stem. */
function withS(sounds: string): string {
  const last = lastSound(sounds);
  return `${sounds} ${SIBILANT.has(last) ? 'ᵻ z' : VOICELESS.has(last) ? 's' : 'z'}`;
}

/** The sounds of -ed after a stem. */
function withEd(sounds: string): string {
  const last = lastSound(sounds);
  if (last === 't' || last === 'd') return `${sounds} ᵻ d`;
  return `${sounds} ${VOICELESS.has(last) || SIBILANT.has(last) ? 't' : 'd'}`;
}

/** The sounds of -ing after a stem. */
function withIng(sounds: string): string {
  return `${sounds} ɪ ŋ`;
}

/** Words said one after another as one: the first one's stress, the others' made secondary. */
function joined(first: string, ...rest: readonly string[]): string {
  return [first, ...rest.map(sounds => sounds.replaceAll('ˈ', 'ˌ'))].join(' ');
}

/** The stems a word could come from, with what to add to a stem's sounds. Most likely first; the first one the lexicon has wins. */
function stemsOf(word: string): readonly (readonly [stem: string, add: (sounds: string) => string])[] {
  const found: (readonly [string, (sounds: string) => string])[] = [];
  const consonantEnd = (stem: string): boolean => stem.length > 0 && !VOWEL_LETTER.test(stem.at(-1) ?? 'a');
  if (word.endsWith('ies')) found.push([`${word.slice(0, -3)}y`, withS]);
  if (word.endsWith('es')) found.push([word.slice(0, -2), withS]);
  if (word.endsWith('s') && !word.endsWith('ss')) found.push([word.slice(0, -1), withS]);
  if (word.endsWith('ied') && consonantEnd(word.slice(0, -3))) found.push([`${word.slice(0, -3)}y`, withEd]);
  if (word.endsWith('ed')) {
    found.push([word.slice(0, -2), withEd], [word.slice(0, -1), withEd]);
    if (/(.)\1ed$/.test(word)) found.push([word.slice(0, -3), withEd]);
  }
  if (word.endsWith('ing')) {
    found.push([word.slice(0, -3), withIng], [`${word.slice(0, -3)}e`, withIng]);
    if (/(.)\1ing$/.test(word)) found.push([word.slice(0, -4), withIng]);
  }
  return found;
}

/** The sounds of a word the lexicon lacks, from its stem; `undefined` when no stem is there. */
export function soundsFromStem(word: string, lexicon: Lexicon): string | undefined {
  for (const [stem, add] of stemsOf(word)) {
    const sounds = lexicon.get(stem);
    if (sounds !== undefined && stem.length >= 3) return add(sounds);
  }
  return undefined;
}

/**
 * Names that are not English words and are not said as their letters would suggest: each is said as the words given.
 * A name the lexicon has is never overridden.
 */
const COMPOUNDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['kubectl', ['cube', 'control']],
  ['nginx', ['engine', 'x']],
  ['sqlite', ['sequel', 'light']],
  ['postgres', ['post', 'gress']],
  ['plugin', ['plug', 'in']],
  ['plugins', ['plug', 'ins']],
]);

/** The shortest a whole word inside a compound may be: "git" and "hub" count, "re" and "os" do not. */
const MIN_PART = 3;
/** A compound is two or three words: a longer split is more likely a wrong one. */
const MAX_PARTS = 3;

/** The sounds of `word` as two or three whole words the lexicon has ("webhook", "worktree"), or `undefined`. */
function soundsAsParts(word: string, lexicon: Lexicon): string | undefined {
  const named = COMPOUNDS.get(word);
  if (named !== undefined) {
    const parts = named.map(part => lexicon.get(part) ?? soundsFromStem(part, lexicon));
    if (parts.every(part => part !== undefined)) return joined(...(parts as [string, ...string[]]));
  }
  const split = (rest: string, depth: number): string[] | undefined => {
    if (rest.length === 0) return [];
    if (depth === MAX_PARTS) return undefined;
    // Longest first part first: "worktree" is "work tree", not "wor k tree".
    for (let cut = rest.length; cut >= MIN_PART; cut -= 1) {
      const head = lexicon.get(rest.slice(0, cut)) ?? (cut === rest.length ? soundsFromStem(rest, lexicon) : undefined);
      if (head === undefined) continue;
      const tail = split(rest.slice(cut), depth + 1);
      if (tail !== undefined) return [head, ...tail];
    }
    return undefined;
  };
  const parts = split(word, 0);
  return parts === undefined || parts.length < 2 ? undefined : joined(...(parts as [string, ...string[]]));
}

/** The sounds of a lowercase word of a–z and apostrophes that the lexicon may lack. Always some sounds unless it has no letter. */
export function soundsOf(word: string, lexicon: Lexicon): string {
  const known = lexicon.get(word);
  if (known !== undefined) return known;
  if (word.endsWith("'s") && word.length > 2) return withS(soundsOf(word.slice(0, -2), lexicon));
  const plain = word.replaceAll("'", '');
  if (plain !== word) return soundsOf(plain, lexicon);
  return soundsFromStem(plain, lexicon) ?? soundsAsParts(plain, lexicon) ?? soundsFromLetters(plain);
}

/** The made-up words of the second lexicon, one per Kokoro sound, and which word stands for which sound. */
export interface PhonemeWords {
  /** The second lexicon's text: `word sound` lines. */
  readonly lines: string;
  /** sound → the made-up word that says it. */
  readonly wordFor: ReadonlyMap<string, string>;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/**
 * One made-up word per sound in the model's `tokens` file (`sound id` lines), named so the base lexicon has none of
 * them (`zqx` and two letters, or the next free prefix). Letters only: sherpa reads a word up to a space or a hyphen.
 */
export function phonemeWords(tokensText: string, base: Lexicon): PhonemeWords {
  const sounds = tokensText
    .split('\n')
    .map(line => line.slice(0, line.lastIndexOf(' ')))
    .filter(sound => sound.length > 0 && !/\s/u.test(sound));
  const nameOf = (prefix: string, index: number): string =>
    `${prefix}${LETTERS[Math.floor(index / LETTERS.length) % LETTERS.length]}${LETTERS[index % LETTERS.length]}`;
  for (const third of 'xyzwvq') {
    const prefix = `zq${third}`;
    const names = sounds.map((_, index) => nameOf(prefix, index));
    if (names.some(name => base.has(name))) continue;
    const wordFor = new Map(sounds.map((sound, index) => [sound, names[index] as string]));
    return { lines: sounds.map((sound, index) => `${names[index]} ${sound}\n`).join(''), wordFor };
  }
  return { lines: '', wordFor: new Map() };
}

/** What a line became: the text sherpa is given, how many words it holds, and how many could not be said at all. */
export interface Speakable {
  readonly text: string;
  readonly words: number;
  /** Words with no letter or digit Kokoro can say (a script it has no sounds for, an emoji): left out, and counted. */
  readonly unspoken: number;
}

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** Marks sherpa reads as a pause; anything else that is not part of a word is a space. */
const PAUSE = /^[,.!?;:…—]+$/u;
const STOP = /[.!?…]/u;
const TOKEN = /[\p{L}\p{N}']+(?:-[\p{L}\p{N}']+)*|[,.!?;:…—]+/gu;

/** "API", "PR", "AWS": said as letters. Also any word with no vowel ("npm", "src"). */
function spelled(original: string, lower: string): boolean {
  if (!/[aeiouy]/.test(lower)) return true;
  return lower.length >= 2 && lower.length <= 3 && original === original.toUpperCase() && /^[a-z]+$/.test(lower);
}

/**
 * `text` as sherpa can say every word of it: words the lexicon has are kept, digits are said one by one, acronyms
 * letter by letter, and every other word as its sounds in the made-up words of `channel`. With no `channel` (the second
 * lexicon could not be written), a missing word is spelled letter by letter instead: still said, never skipped.
 * Punctuation that ends nothing said is dropped, so sherpa is never handed a sentence with no word in it.
 */
export function speakableText(text: string, lexicon: Lexicon, channel?: PhonemeWords): Speakable {
  const out: string[] = [];
  let words = 0;
  let unspoken = 0;
  let saidSinceStop = false;

  const fromSounds = (sounds: string): string | undefined => {
    if (channel === undefined) return undefined;
    const names = sounds
      .split(' ')
      .map(sound => channel.wordFor.get(sound))
      .filter(name => name !== undefined);
    return names.length === 0 ? undefined : names.join('-');
  };
  const letters = (lower: string): string => [...lower.replaceAll("'", '')].join(' ');

  /** One part of a word (between hyphens): what to give sherpa for it, or `undefined` when nothing of it can be said. */
  const part = (original: string): string | undefined => {
    const lower = original.toLowerCase().replaceAll(/^'+|'+$/g, '');
    if (lower === '') return undefined;
    if (lexicon.has(lower)) return lower;
    if (/[^a-z']/.test(lower)) {
      // Letters and digits mixed ("v2", "s3"), or letters Kokoro has no sounds for: each run said on its own.
      const runs = (original.match(/[\p{L}']+|\p{N}+/gu) ?? []).map(run =>
        /^\p{N}+$/u.test(run)
          ? [...run].map(digit => DIGITS[Number(digit)] ?? '').join(' ')
          : /^[a-z']+$/i.test(run)
            ? part(run)
            : undefined,
      );
      const said = runs.filter(run => run !== undefined && run !== '');
      return said.length === 0 ? undefined : said.join(' ');
    }
    if (spelled(original, lower)) return letters(lower);
    return fromSounds(soundsOf(lower, lexicon)) ?? letters(lower);
  };

  for (const [token] of text.normalize('NFKD').replaceAll(/\p{M}/gu, '').replaceAll(/[‘’]/gu, "'").matchAll(TOKEN)) {
    if (PAUSE.test(token)) {
      if (saidSinceStop) out.push(token);
      if (STOP.test(token)) saidSinceStop = false;
      continue;
    }
    if (lexicon.has(token.toLowerCase())) {
      out.push(` ${token}`);
      words += 1;
      saidSinceStop = true;
      continue;
    }
    const parts = token.split('-').map(part);
    if (parts.every(one => one === undefined)) {
      unspoken += 1;
      continue;
    }
    // Parts that are made-up words stay joined by hyphens (said with no pause); a part of several words is spaced.
    out.push(` ${parts.filter(one => one !== undefined).join('-')}`);
    words += 1;
    saidSinceStop = true;
  }
  return { text: out.join('').trim(), words, unspoken };
}
