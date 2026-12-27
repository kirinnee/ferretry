/**
 * THE PURE HALF OF THE REPOSITORY LIST: what a search text means, which rows match, the one small word of a row, the words
 * on the button, the foot, and the text before the press. No I/O; the picker draws it. The ticks are a SET OF IDS (GitHub's
 * own number), so a rename between the list and the copy still finds the same repository, and so "Choose all" is one line later.
 */
import type { PickableRepository, RepositoryList, RepositoryProblem } from './repositories-api.ts';

/** From about this size the row names it (GitHub's number is about, not the copy's size). */
const BIG_KB = 500 * 1024;
const WORD = /^[A-Za-z0-9._-]{1,64}$/u;

/**
 * What a typed text asks. GitHub's search takes ONE word of letters, digits, dot, dash, underscore; a person types
 * "owner/name" or two words. `owner/name` asks for the part after the slash; two words filter the list that is here and
 * ask GitHub nothing; what is refused is never sent.
 */
export type SearchPlan =
  | { readonly kind: 'none' }
  /** Filter the rows here by these words (all must match); GitHub is asked nothing. */
  | { readonly kind: 'filter'; readonly words: readonly string[] }
  /** One word that GitHub may be asked, to find more than the list holds. */
  | { readonly kind: 'word'; readonly word: string };

export const searchPlan = (text: string): SearchPlan => {
  const trimmed = text.trim();
  if (trimmed === '') return { kind: 'none' };
  const slash = trimmed.indexOf('/');
  const base = slash >= 0 ? trimmed.slice(slash + 1).trim() : trimmed;
  const words = base.split(/\s+/u).filter(word => word !== '');
  if (words.length === 0) return { kind: 'none' };
  if (words.length > 1) return { kind: 'filter', words };
  const word = words[0] ?? '';
  return WORD.test(word) ? { kind: 'word', word } : { kind: 'filter', words: [word] };
};

/** The rows that carry every word, in the owner or the name, ignoring case. */
export const matching = (
  rows: readonly PickableRepository[],
  words: readonly string[],
): readonly PickableRepository[] => {
  const lowered = words.map(word => word.toLowerCase());
  return rows.filter(row => {
    const hay = `${row.owner}/${row.name}`.toLowerCase();
    return lowered.every(word => hay.includes(word));
  });
};

const UNITS: readonly (readonly [number, string])[] = [
  [365 * 24 * 3600, 'year'],
  [30 * 24 * 3600, 'month'],
  [24 * 3600, 'day'],
  [3600, 'hour'],
  [60, 'minute'],
];

/** "3 days ago"; none for a repository that was never pushed to. */
export const sincePush = (pushedAt: string | null, now: number): string => {
  if (pushedAt === null) return 'never pushed';
  const seconds = Math.max(0, Math.floor((now - Date.parse(pushedAt)) / 1000));
  for (const [size, unit] of UNITS) {
    if (seconds >= size) {
      const count = Math.floor(seconds / size);
      return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
    }
  }
  return 'just now';
};

const sizeWords = (kb: number): string => {
  const gb = kb / (1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;
};

/** What the project already holds, known before the press. */
export interface PickContext {
  /** GitHub ids of repositories this project already has (linked, never copied again). */
  readonly here: ReadonlySet<number>;
  /** Folder names already taken in the place a copy would lie. */
  readonly takenFolders: ReadonlySet<string>;
}

/**
 * The ONE small word of a row, only when something is special. The same name from two owners, or a folder of that name that is
 * there already, is decided here before the press and said ("app is there already", "will be called two-app"), never in the middle.
 */
export const smallWord = (
  row: PickableRepository,
  ticked: ReadonlySet<number>,
  all: readonly PickableRepository[],
  context: PickContext,
): string | undefined => {
  if (context.here.has(row.id)) return 'on this computer';
  const clash = context.takenFolders.has(row.name);
  if (clash) return `${row.name} is there already`;
  const twin = all.find(other => other.id !== row.id && other.name === row.name && ticked.has(other.id));
  if (twin !== undefined && ticked.has(row.id)) return `will be called ${row.owner}-${row.name}`;
  if (row.archived) return 'archived';
  if (row.sizeKb !== undefined && row.sizeKb * 1 >= BIG_KB) return sizeWords(row.sizeKb);
  return undefined;
};

/** The button counts what comes out: "Add 3 repositories" in a project, "Make 2 projects" in the setup. */
export const buttonLabel = (count: number, where: 'project' | 'setup'): string => {
  if (count === 0) return where === 'project' ? 'Add repositories' : 'Make projects';
  if (where === 'project') return count === 1 ? 'Add 1 repository' : `Add ${count} repositories`;
  return count === 1 ? 'Make 1 project' : `Make ${count} projects`;
};

/** The foot under the list. */
export const footLine = (list: RepositoryList, shown: number, hiddenTicks: number, searching: boolean): string => {
  if (searching)
    return hiddenTicks > 0 ? `${shown} found, ${hiddenTicks} more chosen` : `${shown} found, what this account can see`;
  const count = list.repositories.length;
  if (!list.complete && list.incompleteBecause === 'limit')
    return `The newest ${list.limit.toLocaleString('en-US')}, search finds more`;
  const base = `${count} ${count === 1 ? 'repository' : 'repositories'}, newest first`;
  return list.skipped > 0 ? `${base}. ${list.skipped} could not be shown.` : base;
};

/** The words in the place of the rows when the list could not be read: never an empty list for a failure. */
export const problemWords = (
  problem: RepositoryProblem,
  now: number,
): { readonly words: string; readonly action: 'sign-in' | 'retry' | 'none' } => {
  if (problem.kind === 'limit-used-up') {
    const until =
      problem.until === undefined
        ? ''
        : ` The list is back at ${new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' }).format(new Date(Math.max(Date.parse(problem.until), now)))} PST.`;
    return { words: `GitHub's limit is used up.${until}`, action: 'none' };
  }
  if (problem.kind === 'signed-out') return { words: problem.words, action: 'sign-in' };
  return { words: problem.words, action: 'retry' };
};

/** Where a copy will lie, as the DAEMON says it before the press (the page never works a path out itself). */
export type Placement =
  | { readonly kind: 'folder'; readonly folder: string }
  | { readonly kind: 'straight'; readonly path: string };

/** The one grey text under the list, before the press: where, then the key (gone when the key is there already). */
export const beforePress = (placement: Placement, login: string, keyThere: boolean): string => {
  const where =
    placement.kind === 'straight'
      ? `It goes straight into ${placement.path}. Do not work in this folder until the copy is done.`
      : `Each gets its own folder in ${placement.folder}.`;
  return keyThere ? where : `${where} This adds a key to @${login} at GitHub, used by all ferrets of this project.`;
};

/** Toggles one id; the set is the page's truth and survives search, account change and reload (the picker keeps it). */
export const toggled = (ticks: ReadonlySet<number>, id: number): ReadonlySet<number> => {
  const next = new Set(ticks);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
};
