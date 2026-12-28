/**
 * THE OPEN-WORK LIST: what a ferret that writes a plan is handed so it can say how the plan fits (`fits.ts`).
 *
 * Every open task of the project in ONE line (id, goal, state, files, waits), the alike ones first, bounded, and it SAYS when it
 * was cut. Pure: the caller hands over plain facts of each task, this file ranks and writes the lines.
 *
 * "Alike" is a cheap, honest guess and nothing more: the words of the title, the summary and the owner's own ask (stop words out,
 * a rare word counts more than a common one), and the files two tasks both claim. The ferret still judges; this only decides which
 * lines come first and which are cut when there are too many. The walk with a real model is what says whether it is enough.
 *
 * Room is short -> the order is: alike ones (best first), then a task the owner asked for before a ferret's own, newest first.
 */

/** What the ranking reads of one task. The daemon builds it from the stored task; nothing here is a stored shape. */
export interface OpenWorkTask {
  /** `F12`, without the sigil. */
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** The owner's own words, verbatim; empty when a ferret made the task. */
  readonly ask: string;
  readonly byOwner: boolean;
  /** What the owner reads: `spec`, `ready`, `being built`, `built`, `proving`, ... */
  readonly state: string;
  /** The files it claims, as claimed. */
  readonly files: readonly string[];
  /** The open tasks it waits for, as ids. */
  readonly waits: readonly string[];
  /** Newest first within a group: a larger number is a newer task. */
  readonly order: number;
}

export interface OpenWorkLimits {
  readonly maxLines: number;
  readonly maxBytes: number;
}

/** What a ferret is handed by default: 40 lines or 6,000 bytes, whichever is hit first (about 1,600 tokens). */
export const OPEN_WORK_LIMITS: OpenWorkLimits = { maxLines: 40, maxBytes: 6000 };

export interface OpenWorkList {
  /** The lines, in the order a ferret reads them. */
  readonly lines: readonly string[];
  /** How many open tasks there are in all (the subject itself is not counted). */
  readonly total: number;
  /** How many were left out because the list is bounded; 0 when the whole list is here. */
  readonly cut: number;
}

const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'the and for with that this from into onto over under have has had are was were will would should could can may might not but ' +
    'you your our their its his her them they she him who whom what when where which while why how all any each every some such ' +
    'than then there here also just only more most much many very too out off per via use used using make made makes new add adds ' +
    'task tasks work works want wants need needs get gets let like one two see sees so be been being do does did done it we us as at ' +
    'by in is of on or to up an if no yes'
  ).split(' '),
);

const WORD = /[\p{L}\p{N}]+/gu;
const MIN_WORD = 3;

/** The distinct meaningful words of a text: lower case, no stop words, a plural reads as its singular. */
export const wordsOf = (text: string): ReadonlySet<string> => {
  const words = new Set<string>();
  for (const found of text.toLowerCase().matchAll(WORD)) {
    const raw = found[0];
    if (raw.length < MIN_WORD || STOP_WORDS.has(raw)) continue;
    const word = raw.length > 4 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
    if (!STOP_WORDS.has(word)) words.add(word);
  }
  return words;
};

const normalisePath = (path: string): string =>
  path
    .trim()
    .replace(/^\.?\//u, '')
    .replace(/\/+$/u, '');

/** Two claims are the same place when they are equal or one is a folder that holds the other. */
const sharesPlace = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

const FILE_BONUS = 4;
const FILE_BONUS_CAP = 8;
/** A task is "alike" at this score: two shared words of average weight, or one shared place. */
export const ALIKE_AT = 3;

/** The words of a task that stand for what it is about. */
const aboutOf = (task: Pick<OpenWorkTask, 'title' | 'summary' | 'ask'>): ReadonlySet<string> =>
  wordsOf(`${task.title} ${task.summary} ${task.ask}`);

/**
 * How alike each other task is to the subject. A shared word counts by how rare it is among the open tasks (`ln(1 + N/df)`), so
 * "button" in forty tasks counts little and "passkey" in two counts much; a shared claimed place counts {@link FILE_BONUS}.
 */
export const alikeScores = (
  subject: Pick<OpenWorkTask, 'title' | 'summary' | 'ask' | 'files'>,
  others: readonly OpenWorkTask[],
): ReadonlyMap<string, number> => {
  const about = new Map(others.map(task => [task.id, aboutOf(task)] as const));
  const frequency = new Map<string, number>();
  for (const words of about.values()) for (const word of words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const mine = aboutOf(subject);
  const myPlaces = subject.files.map(normalisePath).filter(path => path !== '');
  const scores = new Map<string, number>();
  for (const task of others) {
    let score = 0;
    for (const word of about.get(task.id) ?? []) {
      if (mine.has(word)) score += Math.log(1 + others.length / (frequency.get(word) ?? 1));
    }
    const theirs = task.files.map(normalisePath).filter(path => path !== '');
    const shared = myPlaces.filter(place => theirs.some(other => sharesPlace(place, other))).length;
    score += Math.min(FILE_BONUS_CAP, shared * FILE_BONUS);
    scores.set(task.id, score);
  }
  return scores;
};

const TITLE_SHOWN = 70;
const FILES_SHOWN = 3;
const WAITS_SHOWN = 3;

const clip = (text: string, width: number): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
};

/** One task as one line: `&F12 · being built · owner's ask · Badge colour · files: a.ts, b.ts · waits: &F7`. */
export const openWorkLine = (task: OpenWorkTask): string => {
  const files =
    task.files.length === 0
      ? ''
      : ` · files: ${task.files.slice(0, FILES_SHOWN).join(', ')}${task.files.length > FILES_SHOWN ? ` +${task.files.length - FILES_SHOWN}` : ''}`;
  const waits =
    task.waits.length === 0
      ? ''
      : ` · waits: ${task.waits
          .slice(0, WAITS_SHOWN)
          .map(id => `&${id}`)
          .join(', ')}${task.waits.length > WAITS_SHOWN ? ` +${task.waits.length - WAITS_SHOWN}` : ''}`;
  return `&${task.id} · ${task.state}${task.byOwner ? " · owner's ask" : ''} · ${clip(task.title, TITLE_SHOWN)}${files}${waits}`;
};

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/**
 * The list for `subject`: the alike ones first (best first; the owner's own before a ferret's when scores tie), then the rest, the
 * owner's before a ferret's, newest first. Cut at `limits` and says how many were left out. Total and deterministic.
 */
export const openWorkList = (
  subject: Pick<OpenWorkTask, 'title' | 'summary' | 'ask' | 'files'>,
  others: readonly OpenWorkTask[],
  limits: OpenWorkLimits = OPEN_WORK_LIMITS,
): OpenWorkList => {
  const scores = alikeScores(subject, others);
  const score = (task: OpenWorkTask): number => scores.get(task.id) ?? 0;
  const alike = (task: OpenWorkTask): boolean => score(task) >= ALIKE_AT;
  const ranked = [...others].sort(
    (a, b) =>
      Number(alike(b)) - Number(alike(a)) ||
      (alike(a) && alike(b) ? score(b) - score(a) : 0) ||
      Number(b.byOwner) - Number(a.byOwner) ||
      b.order - a.order ||
      a.id.localeCompare(b.id),
  );
  const lines: string[] = [];
  let bytes = 0;
  for (const task of ranked) {
    const line = openWorkLine(task);
    const next = bytes + byteLength(line) + 1;
    if (lines.length >= limits.maxLines || next > limits.maxBytes) break;
    lines.push(line);
    bytes = next;
  }
  return { lines, total: others.length, cut: others.length - lines.length };
};
