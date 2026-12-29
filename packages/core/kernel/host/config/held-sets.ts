/**
 * THE HELD EDITS OF ONE JOB, AS ONE ITEM (docs/config-files.md "One approval for several changes"). A ferret that adds a model
 * writes a login, a profile and a runtime one file at a time, and each file that loosens is held on its own. The owner is
 * asked ONCE for what one ferret made, not once per file, and approves the list with one passkey touch
 * (`POST /v1/config/confirm-set`, `confirm-set.ts`).
 *
 * WHAT JOINS A SET: the held edits whose maker is ONE ferret, known from the session credential that claimed each write, and
 * nothing else. Everything below stays alone, as it was: `accounts.yaml` (a lasting choice in the owner's name), an edit with
 * the owner's own save in it, one with a later change nobody claimed, one whose maker is not known (never guessed), and
 * everything past the {@link SET_MAX}th file of one ferret.
 *
 * THE KEY of a set is its maker alone (`config-held-set:<ferret id>`), so a later file joins the same item and a restart finds
 * it again; a later GENERATION (`.<n>`) is raised only when the owner dismissed the earlier item and a file arrives that it
 * did not cover. The item draws nothing of its own: the page lists the machine's held edits of that maker as they are now.
 *
 * ONE CALL TO THE OWNER: a file written less than {@link SET_QUIET_MS} after the last one of its maker waits for the next;
 * the item is raised once the maker has been quiet that long, or {@link SET_MAX_WAIT_MS} after its first file, whichever is first.
 */
import type { HeldConfig as HeldConfigEdit } from '../../contract/ports.ts';
import { ALONE_FILES } from './confirm-set.ts';

/** Every held-set Request's key starts with this (a held single edit's starts with `config-held:`). */
export const SET_KEY_PREFIX = 'config-held-set:';

/** The most files of one maker in one item; the rest stay single. */
export const SET_MAX = 12;
/** A maker's last file this long ago: the job is done, raise. */
export const SET_QUIET_MS = 20_000;
/** At most this long after a maker's first file of a job, raise whatever has come. */
export const SET_MAX_WAIT_MS = 120_000;

/** What {@link makerOf} reads of an edit's author (the held-request raiser's own `HeldAuthor` is one). */
export interface MakerFacts {
  readonly ferret?: string;
  readonly withOwnSave?: true;
  readonly laterUnclaimed?: true;
  readonly earlierUnknown?: true;
  readonly earlier?: readonly string[];
}

/** The ferret that made this edit and nobody else, or `undefined`: this edit goes into no set. */
export function makerOf(edit: HeldConfigEdit, author: MakerFacts): string | undefined {
  if (ALONE_FILES.has(edit.path)) return undefined;
  if (edit.sentences.length === 0) return undefined;
  if (author.ferret === undefined) return undefined;
  if (author.withOwnSave === true || author.laterUnclaimed === true || author.earlierUnknown === true) return undefined;
  if (author.earlier !== undefined && author.earlier.length > 0) return undefined;
  return author.ferret;
}

/** The raise key of a maker's set, generation `n` (0 is the first). */
export const setKeyOf = (ferret: string, n = 0): string =>
  `${SET_KEY_PREFIX}${ferret}${n === 0 ? '' : `.${String(n)}`}`;

/** The maker a set's raise key names, and its generation. */
export function parseSetKey(raiseKey: string): { readonly ferret: string; readonly n: number } | undefined {
  if (!raiseKey.startsWith(SET_KEY_PREFIX)) return undefined;
  const rest = raiseKey.slice(SET_KEY_PREFIX.length);
  const dot = rest.lastIndexOf('.');
  if (dot < 0) return { ferret: rest, n: 0 };
  const n = Number(rest.slice(dot + 1));
  return Number.isInteger(n) && n > 0 ? { ferret: rest.slice(0, dot), n } : { ferret: rest, n: 0 };
}

/** What the files of a set are called in its title: "your models" when they are all models, else "your settings". */
export function areaWords(edits: readonly HeldConfigEdit[]): string {
  const all = (prefixes: readonly string[]): boolean =>
    edits.every(edit => prefixes.some(prefix => edit.path.startsWith(prefix)));
  if (all(['models/', 'model-sets/'])) return 'your models';
  if (all(['logins/'])) return 'your logins';
  if (all(['runtimes/', 'profiles/', 'logins/', 'models/', 'model-sets/'])) return 'your runtimes';
  return 'your settings';
}
