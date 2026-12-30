import { type AgendaId, AGENDA_PUSH_TITLE_LENGTH, isMachineAgendaId } from '../snapshot/agenda.ts';
import { clipAtWord } from '../snapshot/agenda-task.ts';
import { agendaNotificationPath, ASK_LINK_PARAMETER, requestNotificationPath } from '../snapshot/notification-paths.ts';
import type { AskRow } from './find.ts';
import { isProgramsItem } from './page.ts';
import { isRightQuestionRow } from './request-rows.ts';
/** The most a buzz's body says: a lock screen shows a line, not a paragraph. */
export const AGENDA_PUSH_BODY_LENGTH = 120;

/** The text on one line: runs of whitespace become one space. */
export function oneLine(text: string): string {
  return text.replaceAll(/\s+/gu, ' ').trim();
}

/** What a new paired device's alert says. Access sends it; a ferret's words must never read as it. */
const DEVICE_PAIRED_TITLE = 'A new device was paired';

/**
 * What EVERY Request's push says, and the only thing it says (owner ruling 17 Dec 2026, reversing !A171): no ferret,
 * account, site or number reaches a lock screen. The detail is in the modal a tap opens. A ferret's words must never
 * read as it.
 */
export const REQUEST_PUSH_TITLE = 'A ferret needs your approval';
/** The one line under {@link REQUEST_PUSH_TITLE}: a push needs a body, and this one carries nothing of the ferret's. */
export const REQUEST_PUSH_BODY = 'Tap to open it in Ferretry.';
/** The filter key a Request's push carries: the worker never groups it and keeps it on screen until it is acted on. */
export const REQUEST_PUSH_KIND = 'request';
/** The filter key every other ask's push carries: the switch "Needs you" of a device hides it. A push with no key is hidden by no switch. */
export const AGENDA_PUSH_KIND = 'agenda';

/** The raise-key prefixes a Request is raised under: the Vault's input cards, every Accounts approval card and a watch that waits for a yes. */
const REQUEST_KEY_PREFIXES = ['vault.input:', 'accounts.', 'loops.watch:'] as const;

/**
 * Whether an ask is a Request, the card the owner answers in the Requests modal: an `input` ask, or one raised under the
 * Vault's or Accounts' key (an approve-on-phone card is a notice, so its key is what says it is one).
 */
export const isRequestAsk = (ask: {
  readonly type?: string;
  readonly raiseKey?: string | undefined;
  readonly raiser?: string | undefined;
  readonly request?: 'own' | undefined;
}): boolean =>
  ask.type === 'input' ||
  (ask.raiseKey !== undefined && REQUEST_KEY_PREFIXES.some(p => ask.raiseKey?.startsWith(p))) ||
  // A list row says no raise key, only the mark: of Loops nothing but a watch that waits for a yes has one.
  (ask.raiser === 'loops' && ask.request === 'own') ||
  // Every yes is a Request (28 Dec 2026): a merge, a push, a GitHub command and a tool a ferret asks for say what every Request says.
  isRightQuestionRow(ask);

/** Latin look-alikes an agent could spell the reserved alert title with, folded to the letter they mimic. */
const CONFUSABLE_LETTERS: Readonly<Record<string, string>> = {
  а: 'a',
  в: 'b',
  е: 'e',
  і: 'i',
  ј: 'j',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  ѕ: 's',
  ԁ: 'd',
  ԝ: 'w',
  α: 'a',
  ε: 'e',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
};

/** The letters a reader sees, whatever script or accent spells them: `A nеw dévice!` becomes `anewdevice`. */
function letterSkeleton(text: string): string {
  return [...text.normalize('NFKD').toLowerCase()]
    .map(letter => CONFUSABLE_LETTERS[letter] ?? letter)
    .join('')
    .replaceAll(/[^a-z]/gu, '');
}

/**
 * What the reserved alerts say, as letters: a name that reads as "new device" or "paired" anywhere is not a ferret's to
 * put on a lock screen bare. Derived from the alerts' own titles, so the two cannot drift.
 */
const RESERVED_ALERT_SKELETONS = [
  letterSkeleton(DEVICE_PAIRED_TITLE.split(' ').slice(1, 3).join(' ')),
  letterSkeleton(DEVICE_PAIRED_TITLE.split(' ').at(-1) ?? ''),
  // A ferret's own push must never read as the daemon's Request push.
  letterSkeleton(REQUEST_PUSH_TITLE),
].filter(skeleton => skeleton !== '');

/**
 * A buzz's title: the ask's own, plain, trimmed to `AGENDA_PUSH_TITLE_LENGTH` at a word boundary.
 *
 * A ferret chooses these words, so one that READS as the daemon's own new-device alert or its Request push, in
 * any letters that look like it, is labelled `Ferret “…”`, which no real alert ever opens with. Every other title is
 * the words as written.
 */
export function buzzTitle(title: string): string {
  const name = oneLine(title);
  const letters = letterSkeleton(name);
  if (!RESERVED_ALERT_SKELETONS.some(reserved => letters.includes(reserved)))
    return clipAtWord(name, AGENDA_PUSH_TITLE_LENGTH);
  return `Ferret “${clipAtWord(name, AGENDA_PUSH_TITLE_LENGTH - 9)}”`;
}

/** A buzz's body: one line, clipped at a word. */
export const buzzBody = (text: string): string => clipAtWord(text, AGENDA_PUSH_BODY_LENGTH);

/** What a buzz says and where a tap opens: words only, never a secret. */
export interface BuzzWords {
  readonly tag: string;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  /** What the push is about, for the device's filter and the worker's rules: a Request, or anything else of the agenda. */
  readonly kind: typeof REQUEST_PUSH_KIND | typeof AGENDA_PUSH_KIND;
  /** Names the ONE event the buzz is about (never the `tag`, which a later event of the same ferret shares); absent: never skipped as a twin. */
  readonly eventKey?: string;
}

/** The urgency from which a notice asks for the phone (`fy notify --buzz` raises it at this line): 2 is "soon", 3 "now". Asks raises it, Access reads it. */
export const NOTICE_BUZZ_URGENCY = 2;

/**
 * Whether an ask was raised to ring the phone by its weight: a notice, or a line the program itself put up on the Agenda. An item of a ferret never rings by
 * its weight, and neither does a Request, which weighs as much and has its own ways to the phone: `request` is the mark that knows them all ({@link isRequestAsk}
 * does not). Access reads it to ring, Agenda to take the line off the other devices once it was opened: one rule, or a line stays for ever.
 */
export const ringsAsNotice = (ask: Pick<AskRow, 'raisedBy' | 'request' | 'type' | 'urgency'>): boolean =>
  (ask.type === 'notice' || (isProgramsItem(ask) && ask.request === undefined)) && ask.urgency >= NOTICE_BUZZ_URGENCY;

/**
 * The tag an ask's buzz goes out under: its own, so opening the ask can take down exactly that line on every device. What the program asks (an item, or
 * a question about a task) names NO ferret in it: it may get its ferret, or another one, after it has buzzed, and its line must still be found when it is
 * read or answered.
 */
export const askLineTag = (ask: Pick<AskRow, 'id' | 'raisedBy' | 'type' | 'about' | 'from'>, ferret: string): string =>
  `agenda-${isProgramsItem(ask) || (ask.from === undefined && ask.about.kind === 'task') ? '' : ferret}:${ask.id}`;

/**
 * Where a buzz about an ask opens, RELATIVE TO THE MACHINE'S OWN PAGES. A ferret's ask opens that ferret's chat AT the ask
 * (`/ferrets/<ferret>/chat?ask=A3`); an ask with NO ferret (a machine notice: the machine's own ledger, or no ferret named)
 * has no chat, so it opens the machine's Agenda page AT the ask (`/agenda?ask=A3`). Never `/ferrets//chat`.
 */
export const askBuzzPath = (ferret: string, ask: AgendaId, kind?: string): string => {
  // A Request (kind `input`) is answered in the Requests modal, which lives on the machine's home: its tap opens there.
  if (kind === 'input') return requestNotificationPath(ask);
  return ferret.trim() === '' || isMachineAgendaId(ferret)
    ? `/agenda?${ASK_LINK_PARAMETER}=${encodeURIComponent(ask)}`
    : agendaNotificationPath(ferret, ask);
};

/** What a Request's push says, whatever the ask's own words: the same plain line for every Request. */
export const requestBuzzWords = (words: Pick<BuzzWords, 'tag' | 'url'>): BuzzWords => ({
  ...words,
  title: REQUEST_PUSH_TITLE,
  body: REQUEST_PUSH_BODY,
  kind: REQUEST_PUSH_KIND,
});
