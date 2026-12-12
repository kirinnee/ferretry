/**
 * THE WORDS KOKORO'S LEXICON DOES NOT HAVE, spoken from the words it does. sherpa-onnx 2.x has no espeak-ng (its own
 * message: "espeak-ng is no longer used. Language is determined by the lexicon files you provide"), so a word that is not
 * in `lexicon-us-en.txt` is skipped: "I opened a pull request" is spoken "I a pull request". The lexicon lacks many plain
 * inflections ("opened", "requests", "refactored", "repos"), and a `dataDir` would change nothing. The remedy is a second
 * lexicon file, which sherpa reads when it is listed after the first with a comma.
 *
 * It is built from the inflected words an agent really uses (`extra-words.ts`) and never from the whole dictionary: the full
 * set of every missing inflection is 486 thousand lines, which measured +1.5 s of load and +400 MB of memory, where this
 * set costs a few megabytes. A word is spoken as its stem's sounds plus the ending's (/z/, /s/ or /ᵻz/ for -s, /d/, /t/ or
 * /ᵻd/ for -ed, /ɪŋ/ for -ing): against the lexicon's own entries for words that have both, the rule gives the same
 * sounds for most of them (`tests/unit/daemon/reply-lexicon-extra.test.ts` pins the rate it measured).
 *
 * Pure: text in, text out. The worker reads the pinned lexicon, calls this, and writes the result beside it.
 */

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

/** Compounds of two words the lexicon has: the sounds of both, the first one's stress. */
function joined(first: string, second: string): string {
  return `${first} ${second.replaceAll('ˈ', 'ˌ')}`;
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
 * Names that are not English words, spoken as two words that are (`github` is "git" and "hub"). A name whose parts the
 * lexicon lacks is left out; one the lexicon has is never overridden.
 */
const COMPOUNDS: readonly (readonly [word: string, first: string, second: string])[] = [
  ['github', 'git', 'hub'],
  ['gitlab', 'git', 'lab'],
  ['dockerfile', 'docker', 'file'],
  ['codebase', 'code', 'base'],
  ['kubectl', 'cube', 'control'],
  ['workflow', 'work', 'flow'],
  ['workflows', 'work', 'flows'],
  ['worktree', 'work', 'tree'],
  ['worktrees', 'work', 'trees'],
  ['allowlist', 'allow', 'list'],
  ['filesystem', 'file', 'system'],
  ['timezone', 'time', 'zone'],
  ['hostname', 'host', 'name'],
  ['webhook', 'web', 'hook'],
  ['webhooks', 'web', 'hooks'],
  ['backend', 'back', 'end'],
  ['frontend', 'front', 'end'],
  ['lifecycle', 'life', 'cycle'],
  ['loopback', 'loop', 'back'],
  ['dropdown', 'drop', 'down'],
  ['plugin', 'plug', 'in'],
  ['plugins', 'plug', 'ins'],
];

/**
 * The lines to add to `base`: one for each of `wanted` the lexicon does not have and can be spoken from its stem or from
 * a compound above. Words it cannot speak are left out, as they are today.
 */
export function extraLexicon(baseText: string, wanted: readonly string[]): string {
  const base = parseLexicon(baseText);
  const lines: string[] = [];
  const seen = new Set<string>();
  const add = (word: string, sounds: string | undefined): void => {
    if (sounds === undefined || base.has(word) || seen.has(word)) return;
    seen.add(word);
    lines.push(`${word} ${sounds}`);
  };
  for (const [word, first, second] of COMPOUNDS) {
    const one = base.get(first);
    const two = base.get(second) ?? soundsFromStem(second, base);
    add(word, one === undefined || two === undefined ? undefined : joined(one, two));
  }
  for (const word of wanted) add(word, soundsFromStem(word, base));
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
