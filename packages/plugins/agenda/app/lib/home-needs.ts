/**
 * WHAT AGENDA SAYS ON A COMPUTER'S FIRST PAGE (`home.needs`), as pure decisions over the rows the Needs you panel and the nav
 * badge already keep (`ME_QUERY`): one line per FERRET that waits (its oldest ask is the why), then the machine's own waiting
 * notices. Each group is cut at {@link HOME_NEEDS_CAP} lines and one line says how many more and opens the Agenda.
 *
 * Warden's own notices are not drawn here: Warden draws those, and a thing is said once on the page. Nor is a login that ended
 * (that is Logins' line), unless Logins cannot draw its own: then the notice stays. Logins' reminders are drawn: nobody else says them.
 */

import type { AskRow } from '../../contract/index.ts';
import { groupOf } from './group-asks.ts';
import { needsYouFerrets } from './needs-you-rows.ts';

/** The most lines of one group (ferrets, or the machine's notices) before one line opens the rest. */
export const HOME_NEEDS_CAP = 4;

/** The raiser whose notices Warden itself draws. */
export const WARDEN_RAISER = 'warden';

/** The raiser of a login's notices. Logins draws ONE of them itself, a login that ended ({@link isEndedLogin}). */
export const LOGINS_RAISER = 'logins';
/** A login that ended is raised at this urgency; the reminders (a token or a subscription about to end) stay below it, and nobody else says them here. */
const ENDED_LOGIN_URGENCY = 2;
const isEndedLogin = (row: AskRow): boolean => row.raiser === LOGINS_RAISER && row.urgency >= ENDED_LOGIN_URGENCY;

/** What a ferret's line is called until the list has said its name: never the raw id. */
export const UNNAMED_FERRET = 'A ferret asks you';

/** What the page already says elsewhere, so this half leaves it out. */
export interface HomeNeedOptions {
  /** Logins draws its own line for a login that needs signing in on this page, so its notice here would be a second copy. */
  readonly loginsDraws: boolean;
}

export interface HomeNeedLine {
  readonly key: string;
  readonly tone: 'accent' | 'quiet';
  readonly title: string;
  readonly why: string;
  /** The one button's words. */
  readonly act: 'Answer' | 'Look' | 'Open Agenda';
  /** Where the button goes, under the machine's own address. */
  readonly to: { readonly kind: 'ask'; readonly ferret: string; readonly ask: string } | { readonly kind: 'agenda' };
}

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** The oldest ask, with the number first when there are several ("2 questions. <oldest>"): a phone cuts the END of a line. */
const whyOf = (ask: string, count: number): string => {
  const first = ask.trim() === '' ? 'It has a question for you.' : ask.trim();
  return count > 1 ? `${String(count)} questions. ${first}` : first;
};

/** The ferrets that ask, one line each (`nameOf` says who, or `undefined` while the list has not named it). */
const ferretLines = (
  rows: readonly AskRow[],
  nameOf: (ferret: string) => string | undefined,
): readonly HomeNeedLine[] => {
  const ferrets = needsYouFerrets(rows);
  const shown: HomeNeedLine[] = ferrets.slice(0, HOME_NEEDS_CAP).map(ferret => ({
    key: `ferret:${ferret.ferret}`,
    tone: 'accent',
    title: nameOf(ferret.ferret) ?? UNNAMED_FERRET,
    why: whyOf(ferret.ask, ferret.count),
    act: 'Answer',
    to: { kind: 'ask', ferret: ferret.ferret, ask: ferret.first },
  }));
  const rest = ferrets.length - shown.length;
  return rest <= 0
    ? shown
    : [
        ...shown,
        {
          key: 'ferrets-more',
          tone: 'accent',
          title: `${plural(rest, 'more ferret', 'more ferrets')} ask you`,
          why: 'They are waiting on an answer.',
          act: 'Open Agenda',
          to: { kind: 'agenda' },
        },
      ];
};

/** The machine's own waiting notices (no ferret raised them; not Warden's), newest first. */
const machineLines = (rows: readonly AskRow[], options: HomeNeedOptions): readonly HomeNeedLine[] => {
  const own = rows
    .filter(
      row =>
        row.from === undefined &&
        row.state === 'open' &&
        row.raiser !== WARDEN_RAISER &&
        !(options.loginsDraws && isEndedLogin(row)) &&
        (row.type === 'notice' || groupOf(row) === 'needs-you'),
    )
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const shown: HomeNeedLine[] = own.slice(0, HOME_NEEDS_CAP).map(row => ({
    key: `machine:${row.id}`,
    tone: row.type === 'notice' ? 'quiet' : 'accent',
    title: row.title,
    why: row.summary ?? 'This computer is waiting for you.',
    act: 'Look',
    to: { kind: 'agenda' },
  }));
  const rest = own.length - shown.length;
  return rest <= 0
    ? shown
    : [
        ...shown,
        {
          key: 'machine-more',
          tone: 'quiet',
          title: `${plural(rest, 'more notice', 'more notices')} wait for you`,
          why: 'This computer has more to tell you.',
          act: 'Open Agenda',
          to: { kind: 'agenda' },
        },
      ];
};

/** Every line Agenda draws on the page, in order: the ferrets, then the machine. */
export const homeNeedLines = (
  rows: readonly AskRow[],
  nameOf: (ferret: string) => string | undefined,
  options: HomeNeedOptions = { loginsDraws: false },
): readonly HomeNeedLine[] => [...ferretLines(rows, nameOf), ...machineLines(rows, options)];

/**
 * What the panel tells the page it drew: `undefined` while nothing was read, `failed` when no live read ever came. A first page that
 * drew nothing with more pages behind it is not an all-clear: it is reading while the bounded walk (`walk`) goes on, and failed
 * when the walk ended with pages still unread (an older question may be there), never 0.
 */
export const homeNeedsAnswer = (
  list: { readonly held: boolean; readonly failed: boolean; readonly next: string | null | undefined },
  drawn: number,
  walk: 'idle' | 'done' = 'idle',
): undefined | number | { readonly failed: string } => {
  if (list.held) return list.failed ? { failed: 'questions' } : undefined;
  if (list.next === undefined) return list.failed ? { failed: 'questions' } : undefined;
  if (drawn > 0 || list.next === null) return drawn;
  return walk === 'done' ? { failed: 'questions' } : undefined;
};
