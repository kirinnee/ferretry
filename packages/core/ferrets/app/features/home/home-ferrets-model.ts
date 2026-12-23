/**
 * "FERRETS NOW" ON A COMPUTER'S FIRST PAGE, as pure decisions over the ferret list (`ListedFerret`): four counts, then the few
 * ferrets that moved last, each with ONE line that says what it does.
 *
 * - WORKING: working or starting. IDLE: at its prompt. STOPPED: stopped within the last 24 hours. NEED YOU: in `ferrets.needs-you`
 *   or parked on a person; such a ferret is counted here and nowhere else. Agent-born ferrets count like any other.
 * - THE ROWS: at most {@link HOME_ROWS}; the ferrets that do NOT wait on the person first, newest first (Needs you already lists
 *   their questions; the waiting ones only fill the places left over). The chosen ones are read newest first.
 * - THE LINE: what a ferret waits for (its question), what it does (its last step, when one was read), why it ended, else the state
 *   word and the folder it works in.
 */
import type { FerretNeedsYou, ListedFerret } from '../../../contract/index.ts';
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

export interface HomeFerretRow {
  readonly ferret: ListedFerret;
  readonly title: string;
  readonly line: string;
  /** The ferret needs the person. */
  readonly needs: boolean;
}

export interface HomeFerrets {
  readonly counts: HomeCounts;
  readonly rows: readonly HomeFerretRow[];
}

const instantMs = (instant: string): number => {
  const ms = Date.parse(instant);
  return Number.isFinite(ms) ? ms : 0;
};

/** The words of a wait that is for a person, not for a peer ferret or a clock. */
const PERSON = /\b(you|owner|human|person)\b/iu;

/** Parked on a person: it declared a wait that names no peer and says it is for the owner. */
export const parkedOnPerson = (ferret: ListedFerret): boolean =>
  ferret.waiting !== undefined &&
  ferret.waiting.peerName === undefined &&
  ferret.waiting.condition !== undefined &&
  PERSON.test(ferret.waiting.condition);

/** Whether the ferret needs the person: it is in Needs you, or parked on a person. */
export const needsPerson = (ferret: ListedFerret, needing: ReadonlyMap<string, FerretNeedsYou>): boolean =>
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
  const asked = needing.get(ferret.id);
  if (asked !== undefined) return asked.ask.trim() === '' ? 'Asks you a question' : `Asks you: ${asked.ask.trim()}`;
  if (parkedOnPerson(ferret)) return waitsWords(ferret);
  const wait = ferret.waiting;
  if (wait !== undefined && ferret.state !== 'stopped') {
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
  return { counts: { working, needYou, idle, stopped }, rows };
}

/** How long ago, in short words: "now", "4 min", "3 h", "2 d". An unreadable instant is "". */
export function sinceWords(instant: string, now: number): string {
  const at = Date.parse(instant);
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${String(hours)} h` : `${String(Math.round(hours / 24))} d`;
}
