/**
 * ONE COUNTING FOR EVERY ENGINE. Word errors = (wrong + missing + added) / words said, after both sides are cleaned the same way: small letters,
 * no punctuation, "session.ts" = "session dot ts", numbers as words (a number that can be read in several ways counts as the way that
 * fits best, for every engine alike), fillers (uh, um, hmm) out, a few spellings (colour = color). For a recording in which nothing is said: the words invented.
 */
import { pooled, score, type Score } from '../voice-accuracy/wer.ts';

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ORDINAL: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
const below = (n: number): string =>
  n < 20
    ? (ONES[n] as string)
    : n < 100
      ? `${TENS[Math.floor(n / 10)] as string}${n % 10 === 0 ? '' : ` ${ONES[n % 10] as string}`}`
      : `${ONES[Math.floor(n / 100)] as string} hundred${n % 100 === 0 ? '' : ` ${below(n % 100)}`}`;
const cardinal = (n: number): string => {
  const parts: string[] = [];
  let rest = n;
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const)
    if (rest >= size) {
      parts.push(`${below(Math.floor(rest / size))} ${name}`);
      rest %= size;
    }
  if (rest > 0 || parts.length === 0) parts.push(below(rest));
  return parts.join(' ');
};
const asYear = (n: number): string => {
  if (n < 1100 || n > 2099 || (n >= 2000 && n < 2010)) return cardinal(n);
  const low = n % 100;
  return `${below(Math.floor(n / 100))} ${low === 0 ? 'hundred' : low < 10 ? `oh ${ONES[low] as string}` : below(low)}`;
};
const ordinal = (n: number): string => {
  const all = cardinal(n).split(' ');
  const last = all.pop() as string;
  return [...all, ORDINAL[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`)].join(' ');
};
const READINGS: readonly ((digits: string) => string)[] = [
  digits => cardinal(Number(digits)),
  digits => asYear(Number(digits)),
  digits => [...digits].map(digit => ONES[Number(digit)]).join(' '),
];
const SAME: Record<string, string> = {
  mr: 'mister', mrs: 'missus', dr: 'doctor', st: 'saint', okay: 'ok', colour: 'color', colours: 'colors', favour: 'favor', favourite: 'favorite', honour: 'honor',
  centre: 'center', theatre: 'theater', grey: 'gray', travelling: 'traveling', neighbour: 'neighbor', neighbours: 'neighbors', programme: 'program', metre: 'meter',
  metres: 'meters', kilometre: 'kilometer', kilometres: 'kilometers', km: 'kilometers', cannot: 'can not', gonna: 'going to', wanna: 'want to', yeah: 'yes', labour: 'labor', behaviour: 'behavior',
};
/** Words an engine may write together, taken apart on both sides alike. */
const APART: Record<string, string> = {
  websocket: 'web socket', typecheck: 'type check', trycatch: 'try catch', lockfile: 'lock file', worktree: 'work tree', timeout: 'time out', readme: 'read me',
  github: 'git hub', ripgrep: 'rip grep', devshell: 'dev shell', eslint: 'es lint', pullrequest: 'pull request', markdown: 'mark down', userid: 'user id', feedback: 'feed back',
};
const FILLER = /^(uh|um|uhm|hmm|hm|mm|mhm|mmhmm|ah|eh|er|erm)$/u;
/** `text` cleaned; `reading`: how its digits are read. */
function clean(text: string, english: boolean, reading: (digits: string) => string): string {
  const base = text.toLowerCase().replace(/[’`]/gu, "'").replace(/(\d)[,\u00a0 ](?=\d{3}\b)/gu, '$1');
  if (!english) return base;
  return base
    .replace(/(\d)(am|pm)\b/gu, '$1 $2')
    .replace(/\$\s?(\d+)/gu, '$1 dollars')
    .replace(/%/gu, ' percent ')
    .replace(/&/gu, ' and ')
    .replace(/(\d+)(st|nd|rd|th)\b/gu, (_, digits: string) => ` ${ordinal(Number(digits))} `)
    .replace(/(\d)\.(\d)/gu, '$1 point $2')
    .replace(/\d{1,12}/gu, digits => ` ${reading(digits)} `)
    .split(/\s+/u)
    .map(word => {
      const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      return FILLER.test(bare) ? '' : (SAME[bare] ?? word);
    })
    .join(' ')
    .replace(/[a-z]+/gu, word => APART[word] ?? word);
}
export function errorsOf(reference: string, heard: string, english: boolean): Score {
  const ways = english ? READINGS : READINGS.slice(0, 1);
  let best: Score | undefined;
  for (const mine of ways)
    for (const theirs of ways) {
      const s = score(clean(reference, english, mine), clean(heard, english, theirs));
      if (best === undefined || s.sub + s.del + s.ins < best.sub + best.del + best.ins) best = s;
    }
  return best as Score;
}
export const wordsOf = (heard: string): number => errorsOf('', heard, true).ins;

/** The pooled word errors of `a`, and how much luck is in it: 95 of 100 times it lies between `low` and `high` (recordings drawn again 1000 times). */
export function withLuck(a: readonly Score[]): { readonly wer: number; readonly low: number; readonly high: number } {
  const draws = drawn(a.length).map(pick => pooled(pick.map(i => a[i] as Score))).sort((x, y) => x - y);
  return { wer: pooled(a), low: draws[25] ?? 0, high: draws[974] ?? 0 };
}
/** `a` minus `b` on the SAME recordings: a difference is more than luck when `low` and `high` lie on one side of 0. */
export function difference(a: readonly Score[], b: readonly Score[]): { readonly by: number; readonly low: number; readonly high: number } {
  if (a.length !== b.length) throw new Error('not the same recordings');
  const draws = drawn(a.length)
    .map(pick => pooled(pick.map(i => a[i] as Score)) - pooled(pick.map(i => b[i] as Score)))
    .sort((x, y) => x - y);
  return { by: pooled(a) - pooled(b), low: draws[25] ?? 0, high: draws[974] ?? 0 };
}
function drawn(n: number): number[][] {
  let state = 20261229;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return Array.from({ length: 1000 }, () => Array.from({ length: n }, () => Math.floor(next() * n)));
}

if (import.meta.main) {
  const same = (a: string, b: string, want = 0): void => {
    const s = errorsOf(a, b, true);
    if (s.sub + s.del + s.ins !== want) throw new Error(`"${a}" | "${b}": ${JSON.stringify(s)}, want ${String(want)}`);
  };
  same('IN EIGHTEEN NINETY ONE', 'In 1891');
  same('two hundred and five', '205', 1);
  same('THE TWENTY FIRST OF MAY', 'the 21st of May');
  same('it costs thirty dollars', 'It costs $30.');
  same('open session dot ts', 'Open session.ts.');
  same('MISTER SMITH', 'Mr. Smith');
  same('is the web socket closed, run the type check', 'Is the WebSocket closed? Run the typecheck.');
  same('open the readme dot md file', 'Open the README.md file.');
  same('check package dot json', 'Check package.json.');
  same('look in the lock file', 'Look in the lockfile.');
  same('um yes i do', 'Yeah, I do.');
  same('two thousand and six', 'two thousand and six');
  same('it is 5,000 metres', 'it is five thousand meters');
  same('a b c', 'a x c', 1);
  if (wordsOf('Thank you.') !== 2 || wordsOf('') !== 0) throw new Error('invented words');
  console.log('counting self-check: ok');
}
