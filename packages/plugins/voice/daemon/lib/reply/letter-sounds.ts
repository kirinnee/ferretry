/**
 * THE SOUNDS OF A WORD NO LEXICON HAS, from its letters: a small rule-based English letter-to-sound table, in the pinned
 * Kokoro lexicon's own spelling of sounds (`A` is the vowel of "cake", `I` of "bite", `O` of "note", `W` of "cow", `Y` of
 * "boy"). It is the last resort for a word like "Kubernetes": the lexicon has none of it, no stem and no parts, and a
 * word Kokoro is not given sounds for is skipped. A guess that sounds roughly right is heard; a skipped word is not.
 *
 * It is a guess and says so. Measured against the lexicon's own entries (9,616 plain words, stress ignored): the same
 * sounds for 22% of them, 21% of sounds wrong, most of those a vowel. Measured by ear (Kokoro, then Parakeet listening, on
 * 35 tool names the lexicon lacks): heard as the exact word 15 times, as something close 31 times, never as nothing.
 * Pure and total: any string of a–z gives a sequence of sounds; anything else in it is ignored.
 */

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const isVowel = (letter: string | undefined): boolean => letter !== undefined && VOWELS.has(letter);
const isConsonant = (letter: string | undefined): boolean =>
  letter !== undefined && /[a-z]/.test(letter) && !isVowel(letter);

/** A sound the rules produce, and whether it is a vowel (a syllable's centre, which stress and reduction act on). */
interface Sound {
  readonly sound: string;
  readonly vowel: boolean;
  /** An r-coloured vowel, said `ɜ ɹ` when stressed and `ə ɹ` when not. */
  readonly r?: boolean;
}

const c = (sound: string): Sound[] => (sound === '' ? [] : sound.split(' ').map(one => ({ sound: one, vowel: false })));
const v = (sound: string, consonants = ''): Sound[] => [{ sound, vowel: true }, ...c(consonants)];
const R: Sound[] = [
  { sound: 'ɜ', vowel: true, r: true },
  { sound: 'ɹ', vowel: false },
];

/**
 * One rule: the letters it matches at the current place, what must come after (`after`, tested on the rest of the word)
 * and before (`before`, tested on what came before), and the sounds. The first rule whose letters and contexts match wins.
 */
interface Rule {
  readonly letters: string;
  readonly sounds: Sound[];
  readonly after?: RegExp;
  readonly before?: RegExp;
}

const rule = (letters: string, sounds: Sound[], after?: RegExp, before?: RegExp): Rule => ({
  letters,
  sounds,
  ...(after === undefined ? {} : { after }),
  ...(before === undefined ? {} : { before }),
});

const START = /^$/;
const END = /^$/;
/** One consonant then a silent final e (or -es, -ed after it): the vowel before says its name, as in "cake" and "cubes". */
const MAGIC_E = /^[bcdfgklmnpstvz]e[sd]?$/;
/** One consonant then another vowel: an open syllable, as in "data" and "music". */
const OPEN = /^[bcdfgklmnpstvz][aeiou]/;

const RULES: readonly Rule[] = [
  // Endings and clusters first: they are longer, and the letters in them would otherwise be read one by one.
  rule('tion', [...c('ʃ'), ...v('ə', 'n')]),
  rule('sion', [...c('ʒ'), ...v('ə', 'n')], undefined, /[aeiou]$/),
  rule('sion', [...c('ʃ'), ...v('ə', 'n')]),
  rule('cious', [...c('ʃ'), ...v('ə', 's')]),
  rule('tious', [...c('ʃ'), ...v('ə', 's')]),
  rule('ture', [...c('ʧ'), ...v('ə', 'ɹ')]),
  rule('ough', v('O')),
  rule('augh', v('ɔ')),
  rule('eigh', v('A')),
  rule('igh', v('I')),
  rule('tch', c('ʧ')),
  rule('dge', c('ʤ')),
  rule('sch', c('s k')),
  rule('chr', c('k ɹ')),
  rule('ch', c('ʧ')),
  rule('sh', c('ʃ')),
  rule('th', c('θ')),
  rule('ph', c('f')),
  rule('wh', c('w')),
  rule('ck', c('k')),
  rule('ng', c('ŋ'), undefined, /.$/),
  rule('nk', c('ŋ k')),
  rule('qu', c('k w')),
  rule('gh', c('ɡ'), undefined, START),
  rule('gh', []),
  rule('kn', c('n'), undefined, START),
  rule('gn', c('n'), undefined, START),
  rule('wr', c('ɹ'), undefined, START),
  rule('ps', c('s'), undefined, START),
  rule('pn', c('n'), undefined, START),
  rule('x', c('z'), undefined, START),
  rule('x', c('k s')),
  rule('cc', c('k s'), /^[eiy]/),
  // Vowel pairs and r-coloured vowels.
  rule('air', v('ɛ', 'ɹ')),
  rule('are', v('ɛ', 'ɹ'), END),
  rule('ear', v('ɪ', 'ɹ')),
  rule('eer', v('ɪ', 'ɹ')),
  rule('ire', v('I', 'ə ɹ'), END),
  rule('ure', [...c('j'), ...v('ʊ', 'ɹ')], END),
  rule('ar', v('ɑ', 'ɹ'), /^(?![aeiour])/),
  rule('or', v('ɔ', 'ɹ'), /^(?![aeiour])/),
  rule('er', R, /^(?![aeiour])/),
  rule('ir', R, /^(?![aeiour])/),
  rule('ur', R, /^(?![aeiour])/),
  rule('ee', v('i')),
  rule('ea', v('i')),
  rule('ie', v('I'), END, /^[^aeiouy]*$/),
  rule('ie', v('i')),
  rule('ei', v('A')),
  rule('ey', v('i'), END),
  rule('ey', v('A')),
  rule('oo', v('u')),
  rule('oa', v('O')),
  rule('oe', v('O'), END),
  rule('oi', v('Y')),
  rule('oy', v('Y')),
  rule('ou', v('W')),
  rule('ow', v('O'), END),
  rule('ow', v('W')),
  rule('ai', v('A')),
  rule('ay', v('A')),
  rule('au', v('ɔ')),
  rule('aw', v('ɔ')),
  rule('eu', v('u')),
  rule('ew', v('u')),
  rule('ue', v('u')),
  rule('ui', v('u')),
  // A final e is silent after a vowel came before it ("cake"); a word whose only vowel it is says it ("be").
  rule('e', [], END, /[aeiouy][^aeiouy]*$/),
  rule('es', c('s'), END, /[aeiouy][ptkf]$/),
  rule('es', c('z'), END, /[aeiouy][^aeiouysxz]$/),
  rule('le', v('ᵊ', 'l'), END, /[^aeiouy]$/),
  rule('a', v('A'), MAGIC_E),
  rule('e', v('i'), MAGIC_E),
  rule('i', v('I'), MAGIC_E),
  rule('o', v('O'), MAGIC_E),
  rule('u', v('u'), MAGIC_E),
  rule('a', v('ə'), END, /[a-z]$/),
  rule('o', v('O'), END),
  rule('i', v('i'), END),
  rule('u', v('u'), END),
  rule('y', v('I'), END, /^[^aeiouy]+$/),
  rule('y', v('i'), END),
  rule('y', c('j'), /^[aeiou]/),
  rule('y', v('ɪ')),
  rule('a', v('A'), OPEN),
  rule('o', v('O'), OPEN),
  rule('u', v('u'), OPEN),
  rule('a', v('æ')),
  rule('e', v('ɛ')),
  rule('i', v('ɪ')),
  rule('o', v('ɑ')),
  rule('u', v('ʌ')),
  // Single consonants.
  rule('c', c('s'), /^[eiy]/),
  rule('c', c('k')),
  rule('g', c('ʤ'), /^[ey]/),
  rule('g', c('ɡ')),
  rule('j', c('ʤ')),
  rule('q', c('k')),
  rule('r', c('ɹ')),
  rule('s', c('z'), /^[aeiouy]/, /[aeiouy]$/),
  rule('s', c('z'), END, /[aeiouy]|[bdglmnrvw]$/),
  rule('s', c('s')),
  ...['b', 'd', 'f', 'h', 'k', 'l', 'm', 'n', 'p', 't', 'v', 'w', 'z'].map(letter => rule(letter, c(letter))),
];

/** Short vowels that an unstressed syllable says as a schwa ("lemon", "happen"). */
const REDUCES = new Set(['æ', 'ɛ', 'ʌ', 'ɑ']);

/**
 * The sounds of `word` (lowercase a–z; anything else is skipped), separated by spaces as a lexicon line spells them,
 * with the first syllable stressed. Empty only for a word with no letter a–z in it.
 */
export function soundsFromLetters(word: string): string {
  const letters = word.toLowerCase().replaceAll(/[^a-z]/g, '');
  const sounds: Sound[] = [];
  let at = 0;
  while (at < letters.length) {
    const rest = letters.slice(at);
    const before = letters.slice(0, at);
    // A doubled consonant is one sound ("butter", "commit").
    if (isConsonant(rest[0]) && rest[0] === before.at(-1) && rest[0] !== 'c') {
      at += 1;
      continue;
    }
    const found = RULES.find(
      one =>
        rest.startsWith(one.letters) &&
        (one.after === undefined || one.after.test(rest.slice(one.letters.length))) &&
        (one.before === undefined || one.before.test(before)),
    );
    // Every letter a–z has a rule with no context (the last rule of its letter), so `found` is always there; if a
    // rule table edit ever broke that, the letter is skipped rather than looped on.
    sounds.push(...(found?.sounds ?? []));
    at += found?.letters.length ?? 1;
  }
  return stressed(sounds).join(' ');
}

/** The first vowel stressed (`ˈ` before it, as the lexicon writes it); every later short vowel reduced to a schwa. */
function stressed(sounds: readonly Sound[]): string[] {
  const out: string[] = [];
  let seenVowel = false;
  for (const one of sounds) {
    if (!one.vowel) {
      out.push(one.sound);
      continue;
    }
    if (!seenVowel) {
      out.push('ˈ', one.sound);
      seenVowel = true;
      continue;
    }
    out.push(one.r === true ? 'ə' : REDUCES.has(one.sound) ? 'ə' : one.sound);
  }
  return out;
}
