/**
 * "FERRETS NOW" ON A COMPUTER'S FIRST PAGE, as pure decisions over the ferret list (`ListedFerret`): four counts, then the few
 * ferrets that moved last, each with ONE line that says what it does.
 *
 * - WORKING: working or starting. IDLE: at its prompt. STOPPED: stopped within the last 24 hours. NEED YOU: in `ferrets.needs-you`
 *   or parked on a person; such a ferret is counted here and nowhere else. Agent-born ferrets count like any other.
 * - THE ROWS: at most {@link HOME_ROWS}; the ferrets that do NOT wait on the person first, newest first (Needs you already lists
 *   their questions; the waiting ones only fill the places left over). The chosen ones are read newest first.
 * - THE LINE: that it waits for your answer (the question itself stands in Needs you, once), what it does (its last step, when one was read), why it ended, else the state
 *   word and the folder it works in.
 */
import type { FerretNeedsYou, ListedFerret } from '../../../contract/index.ts';
import { STARTS_BY_ITSELF } from '../../../contract/start-line-words.ts';
import { ferretTitles } from '../../lib/ferret-title.ts';

/** How many ferrets the card lists. */
export const HOME_ROWS = 6;

/** A ferret that stopped longer ago than this is not "now". */
export const STOPPED_WINDOW_MS = 24 * 60 * 60_000;

export interface HomeCounts {
  readonly working: number;
  readonly needYou: number;
  readonly idle: number;
  readonly stopped: number;
}

interface HomeFerretRow {
  readonly ferret: ListedFerret;
  readonly title: string;
  readonly line: string;
  /** The ferret needs the person. */
  readonly needs: boolean;
}

export interface HomeFerrets {
  readonly counts: HomeCounts;
  /** Said under the rows when they are not all of them: how many are shown, and where the ones that ask stand. */
  readonly rest: { readonly shown: number; readonly all: number; readonly asking: boolean } | undefined;
  readonly rows: readonly HomeFerretRow[];
}

const instantMs = (instant: string): number => {
  const ms = Date.parse(instant);
  return Number.isFinite(ms) ? ms : 0;
};

/** The words of a wait that is for a person, not for a peer ferret or a clock. */
const PERSON = /\b(you|owner|human|person)\b/iu;

/** Parked on a person: it declared a wait that names no peer and says it is for the owner. One that stopped since waits for nobody. */
export const parkedOnPerson = (ferret: ListedFerret): boolean =>
  ferret.state !== 'stopped' &&
  ferret.waiting !== undefined &&
  ferret.waiting.peerName === undefined &&
  ferret.waiting.condition !== undefined &&
  PERSON.test(ferret.waiting.condition);

/** Whether the ferret needs the person: it is in Needs you, or parked on a person. */
const needsPerson = (ferret: ListedFerret, needing: ReadonlyMap<string, FerretNeedsYou>): boolean =>
  needing.has(ferret.id) || parkedOnPerson(ferret);

const baseName = (path: string | undefined): string =>
  (path ?? '')
    .split(/[\\/]/u)
    .filter(part => part !== '')
    .at(-1) ?? '';

const WORD = { starting: 'Starting', working: 'Working', idle: 'Idle', stopped: 'Stopped' } as const;

/** The state word and the folder, which is all that is known when nothing better is. */
const fallbackLine = (ferret: ListedFerret, title: string): string => {
  const word = ferret.state === 'stopped' && ferret.finishedAt !== undefined ? 'Finished' : WORD[ferret.state];
  const folder = baseName(ferret.folder ?? ferret.machineFolder);
  return folder === '' || folder === title ? word : `${word} · ${folder}`;
};

/** What a ferret parked on a person says it waits for, in the words the card uses ("Waits for you: you to approve"). */
export const waitsWords = (ferret: ListedFerret): string =>
  `Waits for you${ferret.waiting?.condition === undefined ? '' : `: ${ferret.waiting.condition}`}`;

/** The one line under a ferret's title. `doing` is the last step read for it, when one was. */
export function lineOf(
  ferret: ListedFerret,
  title: string,
  needing: ReadonlyMap<string, FerretNeedsYou>,
  doing: string | undefined,
): string {
  if (needing.has(ferret.id)) return 'Waits for your answer';
  if (parkedOnPerson(ferret)) return waitsWords(ferret);
  const wait = ferret.waiting;
  if (wait !== undefined && ferret.state !== 'stopped') {
    // A start in the line already says it waits ("waits for memory, 2 ahead of it, starts by itself"): its words alone, so the row
    // does not say "Waiting: waits" and the part that matters (it starts by itself) is not the one a narrow row cuts.
    if (wait.condition?.endsWith(STARTS_BY_ITSELF) === true)
      return wait.condition.charAt(0).toUpperCase() + wait.condition.slice(1);
    const peer = wait.peerName === undefined ? '' : ` for ${wait.peerName}`;
    const why = wait.condition === undefined ? '' : `: ${wait.condition}`;
    return `Waiting${peer}${why}`;
  }
  if (ferret.state === 'working' || ferret.state === 'starting') {
    const step = doing?.trim() ?? '';
    if (step !== '') return step;
  }
  return fallbackLine(ferret, title);
}

/** Which ferrets the card draws a "what it does" line for: the working ones that do not wait on the person (theirs is the question). */
export const wantsDoingLine = (ferret: ListedFerret, needing: ReadonlyMap<string, FerretNeedsYou>): boolean =>
  (ferret.state === 'working' || ferret.state === 'starting') && !needsPerson(ferret, needing);

export function homeFerrets(
  ferrets: readonly ListedFerret[],
  needing: ReadonlyMap<string, FerretNeedsYou>,
  doing: ReadonlyMap<string, string>,
  now: number,
): HomeFerrets {
  let working = 0;
  let needYou = 0;
  let idle = 0;
  let stopped = 0;
  const shown: { readonly ferret: ListedFerret; readonly needs: boolean }[] = [];
  for (const ferret of ferrets) {
    const needs = needsPerson(ferret, needing);
    if (needs) needYou += 1;
    else if (ferret.state === 'working' || ferret.state === 'starting') working += 1;
    else if (ferret.state === 'idle') idle += 1;
    else if (now - instantMs(ferret.stateAt) <= STOPPED_WINDOW_MS) stopped += 1;
    else continue;
    shown.push({ ferret, needs });
  }
  const rows = shown
    .sort(
      (a, b) =>
        Number(a.needs) - Number(b.needs) ||
        instantMs(b.ferret.stateAt) - instantMs(a.ferret.stateAt) ||
        a.ferret.id.localeCompare(b.ferret.id),
    )
    .slice(0, HOME_ROWS)
    // Chosen that way, then READ newest first: a ferret that moved 2 minutes ago is never under one of 7 hours ago.
    .sort((a, b) => instantMs(b.ferret.stateAt) - instantMs(a.ferret.stateAt) || a.ferret.id.localeCompare(b.ferret.id))
    .map(({ ferret, needs }): HomeFerretRow => {
      const { title } = ferretTitles(ferret);
      return { ferret, title, needs, line: lineOf(ferret, title, needing, doing.get(ferret.id)) };
    });
  const rest =
    shown.length <= rows.length
      ? undefined
      : { shown: rows.length, all: shown.length, asking: rows.filter(row => row.needs).length < needYou };
  return { counts: { working, needYou, idle, stopped }, rows, rest };
}

/** Under a list that is cut: "6 of 36 shown. The ones that ask you are under Needs you." `floor`: more stopped ones than were read. */
export const restWords = (rest: NonNullable<HomeFerrets['rest']>, floor: boolean): string =>
  `${String(rest.shown)} of ${String(rest.all)}${floor ? '+' : ''} shown.${rest.asking ? ' The ones that ask you are under Needs you.' : ''}`;

/**
 * Since when a ferret is in its state, in short words: "now", then "4 min ago", "3 h ago", "2 d ago" for one that rests or stopped, and
 * "for 4 min", "for 3 h" for one that WORKS: its state began then, and it is still at it. An unreadable instant is "".
 */
export function sinceWords(instant: string, now: number, state: ListedFerret['state']): string {
  const long = howLong(instant, now);
  if (long === '' || long === 'now') return long;
  return state === 'working' || state === 'starting' ? `for ${long}` : `${long} ago`;
}

function howLong(instant: string, now: number): string {
  const at = Date.parse(instant);
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${String(hours)} h` : `${String(Math.round(hours / 24))} d`;
}
