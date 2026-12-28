/**
 * WHAT AGENDA SAYS ON A COMPUTER'S FIRST PAGE (`home.needs`), as pure decisions over the rows the Needs you panel and the nav
 * badge already keep (items and Requests, `waiting-lists.ts`): one line per FERRET that waits (its oldest ask is the why), then the machine's own waiting
 * notices. Each group is cut at {@link HOME_NEEDS_CAP} lines and one line says how many more and opens the Agenda.
 *
 * Warden draws its OWN lines (every notice and task it raises, about the machine or about a ferret, held actions, flags), so those are
 * not drawn here, unless Warden cannot draw: a thing is said once on the page. What Warden asks about a FERRET ("Move Zoe to Claude 2?", type `permission`) is
 * nobody's line but this one: it is an approval with its own button. Nor is a login that ended
 * (that is Logins' line), unless Logins cannot draw its own: then the notice stays. Logins' reminders are drawn: nobody else says them.
 */

import { boardOf, ferretOf } from './ask-answer.ts';
import { summaryOf } from './ask-view.ts';
import type { AskRow } from '../../contract/index.ts';
import { groupOf } from './group-asks.ts';
import { needsYouFerrets } from './needs-you-rows.ts';
import { countLabel } from './places.ts';

/** The most lines of one group (ferrets, or the machine's notices) before one line opens the rest. */
export const HOME_NEEDS_CAP = 4;

/** The raiser whose machine-own notices and tasks Warden itself draws. */
const WARDEN_RAISER = 'warden';

/** Warden's approval about a ferret (it proposes to move it to another login): no panel but this draws it. */
const isWardenApproval = (row: AskRow): boolean =>
  row.raiser === WARDEN_RAISER && row.type === 'permission' && row.about.kind !== 'machine';

/** The raiser of a login's notices. Logins draws ONE of them itself, a login that ended ({@link isEndedLogin}). */
const LOGINS_RAISER = 'logins';
/** A login that ended is raised at this urgency; the reminders (a token or a subscription about to end) stay below it, and nobody else says them here. */
const ENDED_LOGIN_URGENCY = 2;
const isEndedLogin = (row: AskRow): boolean => row.raiser === LOGINS_RAISER && row.urgency >= ENDED_LOGIN_URGENCY;

/** What a ferret's line is called until the list has said its name: never the raw id. */
const UNNAMED_FERRET = 'A ferret asks you';

/** What the page already says elsewhere, so this half leaves it out. */
export interface HomeNeedOptions {
  /** Logins draws its own line for a login that needs signing in on this page, so its notice here would be a second copy. */
  readonly loginsDraws: boolean;
  /** Warden's panel is on this page and can run: it draws every notice of its own, about the machine and about a ferret. */
  readonly wardenDraws: boolean;
  /** More pages wait behind these rows: a number of the rest is a floor (`2+`), and a page with no such line gets one. */
  readonly cut?: boolean;
}

export interface HomeNeedLine {
  readonly key: string;
  readonly tone: 'accent' | 'quiet';
  readonly title: string;
  /** Absent for a notice whose words only repeat the title: a notice asks nothing, so there is no filler line. */
  readonly why?: string | undefined;
  /** The one button's words. */
  readonly act: 'Answer' | 'Look' | 'Open Inbox';
  /** Where the button goes, under the machine's own address. */
  readonly to: { readonly kind: 'ask'; readonly ferret: string; readonly ask: string } | { readonly kind: 'agenda' };
}

const plural = (count: number, one: string, many: string, cut = false): string =>
  cut ? `${countLabel(count, true)} ${many}` : `${String(count)} ${count === 1 ? one : many}`;

/** The oldest ask, with the number first when there are several ("2 waiting. <oldest>": questions, commands or notices): a phone cuts the END of a line. */
const whyOf = (ask: string, count: number): string => {
  const first = ask.trim() === '' ? 'It has a question for you.' : ask.trim();
  return count > 1 ? `${String(count)} waiting. ${first}` : first;
};

/** The ferrets that ask, one line each (`nameOf` says who, or `undefined` while the list has not named it). */
const ferretLines = (
  rows: readonly AskRow[],
  nameOf: (ferret: string) => string | undefined,
  cut: boolean,
): readonly HomeNeedLine[] => {
  const ferrets = needsYouFerrets(rows);
  const shown: HomeNeedLine[] = ferrets.slice(0, HOME_NEEDS_CAP).map(ferret => ({
    key: `ferret:${ferret.ferret}`,
    tone: 'accent',
    title: nameOf(ferret.ferret) ?? UNNAMED_FERRET,
    why: whyOf(ferret.ask, ferret.count),
    act: ferret.onlyTells ? 'Look' : 'Answer',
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
          title: `${plural(rest, 'more ferret', 'more ferrets', cut)} ${rest === 1 && !cut ? 'asks' : 'ask'} you`,
          why: 'They are waiting on an answer.',
          act: 'Open Inbox',
          to: { kind: 'agenda' },
        },
      ];
};

/** The raiser of a ferret's sign-in that waits for the person: its two notices (approve on your phone, a sign-in code) run out in minutes. */
const ACCOUNTS_RAISER = 'accounts';

const isSignIn = (row: AskRow): boolean => row.raiser === ACCOUNTS_RAISER && row.type === 'notice';

/** Every sign-in that waits, newest first. They are notices a FERRET's work raised, so neither the ferrets' lines nor the machine's hold them. */
const signInLines = (rows: readonly AskRow[]): readonly HomeNeedLine[] =>
  rows
    .filter(row => isSignIn(row) && row.state === 'open')
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
    .map(row => {
      const ferret = ferretOf(row);
      return {
        key: `sign-in:${row.id}`,
        tone: 'accent',
        title: row.title,
        why: 'It runs out soon.',
        act: 'Look',
        to: { kind: 'ask', ferret: ferret ?? boardOf(row), ask: row.id },
      };
    });

/** Warden's approvals about ferrets that wait on the owner, newest first: one line each, with its own Answer. */
const approvalLines = (rows: readonly AskRow[]): readonly HomeNeedLine[] => {
  const own = rows
    .filter(row => row.state === 'open' && row.waiting === 'owner' && isWardenApproval(row))
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const shown: HomeNeedLine[] = own.slice(0, HOME_NEEDS_CAP).map(row => ({
    key: `approval:${row.id}`,
    tone: 'accent',
    title: row.title,
    why: summaryOf(row) ?? 'Warden asks for your approval.',
    act: 'Answer',
    to: row.about.kind === 'ferret' ? { kind: 'ask', ferret: row.about.ref, ask: row.id } : { kind: 'agenda' },
  }));
  const rest = own.length - shown.length;
  return rest <= 0
    ? shown
    : [
        ...shown,
        {
          key: 'approvals-more',
          tone: 'accent',
          title: `${plural(rest, 'more approval', 'more approvals')} ${rest === 1 ? 'waits' : 'wait'} for you`,
          why: 'Warden is asking before it moves a ferret.',
          act: 'Open Inbox',
          to: { kind: 'agenda' },
        },
      ];
};

/**
 * The small agendas that only repeat a request drawn as a row of its own. A code to type or a sign-in to approve is raised with a small
 * agenda beside it, by the same raiser under the same title; the request is the line. An agenda whose request is no longer open (the
 * owner put the notice away while the code still waits) repeats nothing: it is the only word of it left, so it is drawn.
 * So is one whose request is no line here (a plain notice of a ferret, or one the owner snoozed). Two requests with one title hide two
 * agendas, never three.
 */
const repeatedAgendas = (rows: readonly AskRow[]): ReadonlySet<string> => {
  const keyOf = (row: AskRow): string => JSON.stringify([row.raiser, row.title]);
  const isLine = (row: AskRow): boolean =>
    row.type === 'notice' ? row.from === undefined || isSignIn(row) : groupOf(row) === 'needs-you';
  const requests = new Map<string, number>();
  const open = rows.filter(row => row.state === 'open' && row.raiser !== undefined);
  for (const row of open)
    if (row.type !== 'agenda' && isLine(row)) requests.set(keyOf(row), (requests.get(keyOf(row)) ?? 0) + 1);
  const repeated = new Set<string>();
  for (const row of open) {
    const left = requests.get(keyOf(row)) ?? 0;
    if (row.type !== 'agenda' || row.from !== undefined || left === 0) continue;
    requests.set(keyOf(row), left - 1);
    repeated.add(row.id);
  }
  return repeated;
};

/** The machine's own waiting notices (no ferret raised them; not Warden's), newest first. */
const machineLines = (rows: readonly AskRow[], options: HomeNeedOptions): readonly HomeNeedLine[] => {
  const repeated = repeatedAgendas(rows);
  const own = rows
    .filter(
      row =>
        row.from === undefined &&
        row.state === 'open' &&
        !(options.wardenDraws && row.raiser === WARDEN_RAISER) &&
        !isWardenApproval(row) &&
        !isSignIn(row) &&
        !repeated.has(row.id) &&
        !(options.loginsDraws && isEndedLogin(row)) &&
        // A notice that only tells, or was there before notices counted, is under Updates; a computer that does not say so keeps today's line.
        (groupOf(row) === 'needs-you' || (row.type === 'notice' && row.noticeAs === undefined)),
    )
    // Questions first, notices after (a notice wants only a Got it); newest first inside each.
    .sort(
      (a, b) =>
        Number(a.type === 'notice') - Number(b.type === 'notice') ||
        b.at.localeCompare(a.at) ||
        a.id.localeCompare(b.id),
    );
  const shown: HomeNeedLine[] = own.slice(0, HOME_NEEDS_CAP).map(row => ({
    key: `machine:${row.id}`,
    tone: groupOf(row) === 'needs-you' ? 'accent' : 'quiet',
    title: row.title,
    // A notice asks nothing: when its words only repeat the title it has no small line at all; a question keeps its filler.
    why: row.type === 'notice' ? summaryOf(row) : (summaryOf(row) ?? 'This computer is waiting for you.'),
    act: 'Look',
    // The very item, on the machine's own board: a press that only opened the Inbox list was one more press to find it.
    to: { kind: 'ask', ferret: boardOf(row), ask: row.id },
  }));
  const rest = own.length - shown.length;
  return rest <= 0
    ? shown
    : [
        ...shown,
        {
          key: 'machine-more',
          tone: 'quiet',
          title: `${plural(rest, 'more notice', 'more notices', options.cut)} ${rest === 1 && options.cut !== true ? 'waits' : 'wait'} for you`,
          why: 'This computer has more to tell you.',
          act: 'Open Inbox',
          to: { kind: 'agenda' },
        },
      ];
};

/** Every line Agenda draws on the page, in order: the ferrets, then the machine. */
export const homeNeedLines = (
  rows: readonly AskRow[],
  nameOf: (ferret: string) => string | undefined,
  options: HomeNeedOptions = { loginsDraws: false, wardenDraws: true },
): readonly HomeNeedLine[] => {
  const lines = [
    ...ferretLines(rows, nameOf, options.cut === true),
    ...signInLines(rows),
    ...approvalLines(rows),
    ...machineLines(rows, options),
  ];
  // With no line drawn the panel looks further by itself (`agenda-home-needs-panel.tsx`), so this says nothing then.
  return options.cut !== true || lines.length === 0 || lines.some(line => line.act === 'Open Inbox')
    ? lines
    : [
        ...lines,
        {
          key: 'more',
          tone: 'quiet',
          title: 'More waits in the Inbox',
          why: 'Only the newest items are listed here.',
          act: 'Open Inbox',
          to: { kind: 'agenda' },
        },
      ];
};

/** What the panel tells the page: see {@link homeNeedsAnswer}. */
export type HomeNeedsAnswer =
  | undefined
  | number
  | { readonly failed?: string; readonly reading?: true; readonly drawn?: number };

/**
 * What the panel tells the page it drew. A plain number means "this is all, and it is known NOW"; anything less sure says so and
 * still counts the lines that stand (lines may stay on an old answer, the all-clear may not):
 * - a read that FAILED (also after a good one: a change was heard and its read failed) is `{ failed, drawn }`, until a good read comes;
 * - a first page that drew nothing with more pages behind it is reading while the bounded walk goes on, and failed when it ended with
 *   pages still unread (an older question may be there), never 0;
 * - lines kept from before while the list is read again from page one are `{ reading, drawn }`;
 * - a list the store kept from an EARLIER visit (`fresh` false: its last good read is older than "now") is an old answer too: the
 *   lines stand, and `{ reading, drawn }` is said until the read of this visit is in.
 */
export const homeNeedsAnswer = (
  list: { readonly held: boolean; readonly failed: boolean; readonly next: string | null | undefined },
  drawn: number,
  walk: 'idle' | 'running' | 'done' = 'idle',
  fresh = true,
): HomeNeedsAnswer => {
  if (list.failed) return { failed: 'questions', drawn };
  // One of the two lists may have answered already: its lines stand, and nothing is final before the other is in.
  if (list.held || list.next === undefined) return drawn > 0 ? { reading: true, drawn } : undefined;
  if (walk === 'running') return drawn > 0 ? { reading: true, drawn } : undefined;
  if (drawn > 0 || list.next === null) return fresh ? drawn : { reading: true, drawn };
  return walk === 'done' ? { failed: 'questions', drawn } : undefined;
};
