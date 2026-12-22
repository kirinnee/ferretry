/**
 * `/proc` text as numbers and ONE word: a process is its pid and start ticks (a pid is reused). The name field of `stat` is
 * read here and nowhere else: it is compared with the closed list {@link CALL_WORDS} and dropped, so what leaves
 * {@link parseStat} is a word of that list (or `other`); no name, command line, path or environment is kept, logged or thrown.
 */
import { CALL_WORDS, type CallWord } from '../../../contract/call-meter.ts';

/** Linux counts CPU in ticks of 1/100 s (`CLK_TCK`) and memory in pages of 4 KiB; a host that differs reads as wrong by that factor, never as a leak. */
export const TICK_MS = 10;
export const PAGE_BYTES = 4096;

const LISTED: ReadonlySet<string> = new Set(CALL_WORDS.filter(w => w !== 'other' && w !== 'short'));
/** Names seen on a real machine that are not the program's own word: a thread name, or a name a wrapper gave it. */
const ALIASES: ReadonlyMap<string, CallWord> = new Map<string, CallWord>([
  ['MainThread', 'node'],
  ['next-server (v1', 'next'],
  ['next-server', 'next'],
  // programs that call themselves by the name of their front door
  ['nix-build', 'nix'],
  ['nix-shell', 'nix'],
  ['nix-store', 'nix'],
  ['python3', 'python'],
]);

/** The word of a process name (15 letters at most, may hold spaces and brackets): the closed list, `.name-wrapped` (a Nix wrapper) read as `name`, else `other`. */
export function wordOf(name: string): CallWord {
  const alias = ALIASES.get(name);
  if (alias !== undefined) return alias;
  const bare = name.replace(/^\./, '').replace(/-wrapped$/, '');
  return LISTED.has(bare) ? (bare as CallWord) : 'other';
}

export interface Stat {
  ppid: number;
  sid: number;
  cpu: number;
  kids: number;
  start: number;
  /** The program word of the process's name, as it is NOW (a process that runs another program changes it). */
  word: CallWord;
}

/** `/proc/<pid>/stat` as numbers and a word. The name (between the first `(` and the LAST `)`) is turned into the word and dropped. */
export function parseStat(text: string): Stat | undefined {
  const close = text.lastIndexOf(')');
  if (close < 0) return undefined;
  const open = text.indexOf('(');
  const word = open >= 0 && open < close ? wordOf(text.slice(open + 1, close)) : 'other';
  const f = text.slice(close + 2).split(' ');
  const [ppid, sid, utime, stime, cutime, cstime, start] = [1, 3, 11, 12, 13, 14, 19].map(i => Number(f[i]));
  const all = [ppid, sid, utime, stime, cutime, cstime, start] as number[];
  if (all.some(n => !Number.isSafeInteger(n) || n < 0)) return undefined;
  return {
    ppid: all[0] as number,
    sid: all[1] as number,
    cpu: (all[2] as number) + (all[3] as number),
    kids: (all[4] as number) + (all[5] as number),
    start: all[6] as number,
    word,
  };
}

/** The statm text: the resident pages (its second number). Forked children share pages, so a sum over a tree is too much: the meter keeps the largest single one. */
export function parseResident(text: string): number | undefined {
  const pages = Number(text.split(' ')[1]);
  return Number.isSafeInteger(pages) && pages >= 0 ? pages : undefined;
}
