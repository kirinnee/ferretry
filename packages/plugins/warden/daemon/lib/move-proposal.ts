/**
 * A MOVE TO ANOTHER LOGIN IS A PROPOSAL, NOT AN ACT, unless both logins are allowed for automatic moves
 * (`auto-move-allowed.ts`): a login carries no kind label, so with one the owner took out the Warden has no licence to move a
 * ferret off its login by itself.
 *
 * The Warden still finds the login a ferret should go to (a limit hit, a login ended, a budget passed, a verdict), but it
 * raises ONE approval ("Move this ferret to X?") and the move is made only when the owner approves it. The approval is an
 * Ask whose raise key carries everything needed to make the move later, so nothing about it lives in a second store: a
 * restart, or an answer that arrives an hour on, finds it all in the key.
 *
 * Pure: the key, its reading back, and the words.
 */

import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import type { AskedWhy } from './auto-move-allowed.ts';
import { clipAtWord, type WardenAutoMoveTrigger } from './protocol.ts';
import { pacificOf } from './time.ts';

/** Why a move is proposed: one of the Warden's own triggers, or an investigation's verdict that named a login. */
type ProposalTrigger = WardenAutoMoveTrigger | 'verdict';

/** What an approved move needs to be made, and what a stale one is checked against. */
export interface MoveProposal {
  readonly sessionId: string;
  /** The login the ferret is on (the runtime's wrapper, as its session records it). */
  readonly from: string;
  /** The login it would go to (a runtime's wrapper). */
  readonly to: string;
  readonly trigger: ProposalTrigger;
  /**
   * What tells this episode from a later one with the same ferret and logins: the sign-in counter of an ended login, the
   * reset instant of a limit, or the hour of a budget stop. Open approvals and owner rejections never lapse.
   */
  readonly episode: string;
}

const PREFIX = 'warden-move';
const SEPARATOR = '.';
const TRIGGERS: readonly ProposalTrigger[] = ['rate_limited', 'budget_exceeded', 'login_ended', 'verdict'];

/** A raise key allows letters, digits and `: _ . / -`, up to 192 characters, starting with a letter or digit. */
const FITS = /^[A-Za-z0-9][A-Za-z0-9:_/-]*$/u;

/** The raise key of a proposal, or `undefined` when a part cannot be written into one (a name with a dot or an odd character). */
export function proposalKey(proposal: MoveProposal): string | undefined {
  const parts = [proposal.sessionId, proposal.from, proposal.to, proposal.trigger, proposal.episode];
  if (!parts.every(part => FITS.test(part))) return undefined;
  const key = [PREFIX, ...parts].join(SEPARATOR);
  return key.length <= 192 ? key : undefined;
}

/** The proposal a raise key names, or `undefined` for any other ask (a notice, an escalation) and for a malformed key. */
export function proposalOfKey(key: string | undefined): MoveProposal | undefined {
  if (key === undefined) return undefined;
  const [prefix, sessionId, from, to, trigger, episode, ...extra] = key.split(SEPARATOR);
  if (prefix !== PREFIX || extra.length > 0) return undefined;
  if (sessionId === undefined || from === undefined || to === undefined || episode === undefined) return undefined;
  const named = TRIGGERS.find(candidate => candidate === trigger);
  if (named === undefined || [sessionId, from, to, episode].some(part => !FITS.test(part))) return undefined;
  return { sessionId, from, to, trigger: named, episode };
}

/** One login the owner may pick in the card, as the Warden knows it: how much is left, and why it may not be a place the Warden itself would choose. */
export interface LoginChoice {
  /** The login's runtime wrapper, as a proposal names it (the label of its option, and what an answer is read back by). */
  readonly wrapper: string;
  /** What is left of it, in words ("37% left", "no number, last read 25 h ago"). */
  readonly room: string;
  /** Set when the Warden would not pick it by itself: it is taken out of automatic moves, or its last move off here just failed. */
  readonly mark?: string;
  /** The login the Warden would take: first in the list, and never one that just failed. */
  readonly best?: true;
  /** The login with the most left of all on the card ("Most room" is said only where it is true). */
  readonly mostRoom?: true;
  /** The login the ferret came from, when a move landed and then failed: "put it back" is a pick of it, and stands where "Leave it here" would leave a dead ferret. */
  readonly back?: true;
  /** On the "put it back" line: that login is full until it resets, so the ferret cannot go back yet: it is said in the card, and is no pick. */
  readonly full?: true;
  /** On the "put it back" line: the ferret stands on a login whose program LIVES (it was only not handed its turn): nothing is struck off. */
  readonly standsAlive?: true;
}

/** The last option of a move card: the ferret stays where it is (a No). */
export const LEAVE_HERE = 'Leave it here';

/** The mark of a login the owner took out of automatic moves: said once in the card's text, never on each login. */
export const TAKEN_OUT = 'taken out of automatic moves';

/** What the owner is asked, in plain words: one line to decide on, and the facts behind it. */
export interface MoveProposalWords {
  /** The trigger's own sentence ("claude-a hit its usage limit"): the FIRST line of the approval's details, read back when it is answered. */
  readonly because?: string;
  /** The rest of the details, one point per line. */
  readonly details?: readonly string[];
  /** The logins the owner may pick in the card itself (best first), and "Leave it here" last: with them the question is a choice, not a yes or no. */
  readonly options?: readonly { readonly label: string; readonly description: string }[];
  readonly title: string;
  readonly why: string;
  readonly recommendation: string;
  readonly howToResolve: string;
}

/** Ends the episode of a question that was asked ONLY because the hour after the notice ran ({@link askedInTheHour}). */
export const HOUR_MARK = '-hour';

/** Whether the question of this raise key was asked only because the hour ran: it says itself that the Warden goes on without an answer. */
export const askedInTheHour = (raiseKey: string | undefined): boolean =>
  /-hour(-soft)?(-f\d+)?(-w\d+)?$/u.test(proposalOfKey(raiseKey)?.episode ?? '');

/** Ends the episode of a question asked for a reason that can pass by itself: a switch that was off, an old number, two addresses. */
export const SOFT_MARK = '-soft';

/** Follows {@link SOFT_MARK} on the card that comes back after a pick that failed: a key of its own, so Asks takes it as a new question. */
export const failedMark = (count: number): string => `-f${String(count)}`;

/** What a login is marked with in the list when the move to it was just tried and failed. */
export const JUST_FAILED = 'just failed';

/** Whether the question of this raise key was asked for a reason that can pass by itself: it is looked at again when it does, and goes away. */
export const askedSoftly = (raiseKey: string | undefined): boolean =>
  /-soft(-f\d+)?(-w\d+)?$/u.test(proposalOfKey(raiseKey)?.episode ?? '');

/** Why the Warden asks at all, as one line of the details. */
const askedLine = (reading: string | undefined, why: AskedWhy | undefined): string => {
  if (why?.code === 'hour')
    return why.from === undefined
      ? 'Automatic moves begin one hour after the notice about them. Without an answer the Warden decides by itself from then on.'
      : `Automatic moves begin ${pacificOf(why.from)}. Without an answer the Warden decides by itself from then on.`;
  // The owner's own switch is the real reason, whatever else is true of the pair (an old number says nothing against it).
  if (why?.code === 'off') return 'A login of this move is taken out of automatic moves, so the Warden asks you.';
  if (why?.code === 'room')
    return 'No login has the room the settings ask for, so the Warden asks you. What is left stands beside each.';
  if (reading !== undefined) return 'The new login has no fresh usage reading, so the Warden needs your approval.';
  return why?.code === 'address'
    ? 'The two logins go to different addresses, so the Warden asks you before a conversation goes from one to the other.'
    : 'The Warden moves a ferret by itself only between two logins that both have "Allow automatic moves" on, and here one has it off.';
};

/** How the reason of a question ends when the login it is about did not start (`failover` writes it). */
export const DID_NOT_START = ' did not start';

/** What a trigger says of the login the ferret is on, as the first words of the line the owner reads. */
const LEAD: Readonly<Record<ProposalTrigger, string>> = {
  rate_limited: 'Its login hit its usage limit.',
  budget_exceeded: 'Its login passed its spend budget.',
  login_ended: 'Its login ended and needs signing in again.',
  verdict: 'It looks stuck on its login.',
};

/**
 * The words of one proposal. `because` is the trigger's own sentence ("claude-a hit its usage limit"); `ferret` is the name
 * the owner knows the ferret by (an id says nobody: "A ferret"); `reading` is set when the login to go to has no fresh usage reading, and then the
 * approval says so instead of saying the login has room.
 */
export function proposalWords(
  proposal: MoveProposal,
  ferret: string,
  because: string,
  reading?: string,
  standing?: number,
  /** Set when a Yes of the owner ran out before the move was made: it is the first line they read. */
  ranOut?: string,
  /** Set when both logins have the switch on and the Warden asks all the same. */
  why?: AskedWhy,
  /** The logins the owner may pick in the card (best first). Given: the card is a choice, with no command line and no queue of other ferrets. */
  logins?: readonly LoginChoice[],
  /** The login the LIMIT (or the end) is on, when the card is drawn from where a ferret stands after a move that failed: the words speak of it, and of the ferrets still on it. */
  limitLogin?: string,
): MoveProposalWords {
  const limit = limitLogin ?? proposal.from;
  const card = optionsOf(
    logins,
    limit,
    proposal.trigger === 'login_ended' ? 0 : (standing ?? 0),
    limitLogin !== undefined && limitLogin !== proposal.from ? proposal.from : undefined,
  );
  const options = card?.options;
  // The login the ferret stands on: after a move that failed it is not the login of the limit, and "keep it on" names where it stays.
  const standsOn = limitLogin !== undefined && limitLogin !== proposal.from ? proposal.from : limit;
  const leftOut =
    card === undefined || card.leftOut < 1
      ? []
      : [`${String(card.leftOut)} more login${card.leftOut === 1 ? ' is' : 's are'} on the Move page.`];
  const who = clipAtWord(ferretInTitle(ferret), 22);
  const to = clipAtWord(proposal.to, 18);
  // A login that ended is ONE question for every ferret that stands on it: a Yes moves them all, each once, a No leaves them all.
  if (proposal.trigger === 'login_ended') {
    const from = clipAtWord(limit, 22);
    const count =
      standing === undefined || standing < 1
        ? 'Ferrets stand on it.'
        : `${String(standing)} ferret${standing === 1 ? '' : 's'} stand${standing === 1 ? 's' : ''} on it.`;
    return {
      because,
      title: `Move ${from} ferrets to ${to}?`,
      why: `${clipAtWord(limit, 40)} ended and needs signing in again. ${count} They move to ${clipAtWord(proposal.to, 40)} once you approve.`,
      ...(options === undefined ? {} : { options }),
      details:
        options === undefined
          ? [
              readyWords(proposal.to, reading),
              askedLine(reading, why),
              'This is one question for all of them. You can also move one yourself: `fy ferret move <ferret> -a <runtime>`',
            ]
          : [askedLine(reading, why), 'One answer moves all of them, each once.'],
      recommendation:
        options === undefined
          ? `Approve, so the ferrets on ${clipAtWord(limit, 60)} carry on from where they stopped on ${clipAtWord(proposal.to, 60)}.`
          : `Move them to ${clipAtWord(proposal.to, 60)}, the login with the most room.`,
      howToResolve:
        options === undefined
          ? `Approve to move all of them, each once. Reject to leave them all on ${clipAtWord(limit, 60)} until it is signed in again.`
          : logins?.some(login => login.back === true) === true
            ? 'Pick a login to move all of them, each once, or put this one back on the login it came from.'
            : `Pick a login to move all of them, each once, or "${LEAVE_HERE}" to keep them all on ${clipAtWord(limit, 60)} until it is signed in again.`,
    };
  }
  // One question per login: the others on it wait behind THIS answer, and the owner is told how many they are.
  const others =
    standing === undefined || standing < 1
      ? []
      : [
          `${String(standing)} other ferret${standing === 1 ? '' : 's'} stand${standing === 1 ? 's' : ''} on ${clipAtWord(limit, 40)} too and wait behind this question.`,
        ];
  // A card drawn after a move failed says what is true first ("on-second did not start"), never the limit of a login that did start.
  const failedFirst =
    options !== undefined && ranOut !== undefined && !ranOut.startsWith('Your earlier Yes') ? ranOut : undefined;
  const firstLine =
    failedFirst !== undefined
      ? clipAtWord(failedFirst, 160)
      : proposal.trigger === 'verdict' && because.endsWith(DID_NOT_START)
        ? `${clipAtWord(because, 60)}.`
        : LEAD[proposal.trigger];
  const takenOut = (logins ?? []).filter(login => login.mark === TAKEN_OUT).map(login => clipAtWord(login.wrapper, 40));
  const takenOutLine =
    takenOut.length === 0
      ? []
      : [
          `${takenOut.join(', ')} ${takenOut.length === 1 ? 'is' : 'are'} taken out of automatic moves: the Warden would not move a ferret there by itself.`,
        ];
  return {
    because,
    // A list of logins asks where the ferret goes; only a plain yes or no asks about the one login. What to do stands once, in the way to resolve it.
    title: options === undefined ? `Move ${who} to ${to}?` : `Where should ${who} go?`,
    // A login that did not start is said in the first line, by its name: that line is what stands on the phone.
    why:
      options === undefined ? `${firstLine} It moves to ${clipAtWord(proposal.to, 40)} once you approve.` : firstLine,
    ...(options === undefined ? {} : { options }),
    details:
      options === undefined
        ? [
            ...(ranOut === undefined ? [] : [ranOut]),
            readyWords(proposal.to, reading),
            ...others,
            proposal.trigger === 'verdict'
              ? 'This proposed move needs your approval, even between logins marked allowed.'
              : askedLine(reading, why),
            `You can also move it yourself: \`fy ferret move ${proposal.sessionId} -a <runtime>\``,
          ]
        : [
            ...(ranOut === undefined || failedFirst !== undefined ? [] : [ranOut]),
            // The card after a failure says what is true in its first line; why the question BEFORE it was asked (a number that was too old, a switch) is not its reason.
            ...(failedFirst !== undefined
              ? []
              : [
                  proposal.trigger === 'verdict'
                    ? 'This proposed move needs your approval, even between logins marked allowed.'
                    : askedLine(reading, why),
                ]),
            ...takenOutLine,
            ...(logins ?? [])
              .filter(login => login.back === true && login.full === true)
              .map(login => `${login.wrapper} is ${login.room}, so the ferret cannot go back there yet.`),
            ...leftOut,
          ],
    recommendation:
      options === undefined
        ? `Approve, so ${who} carries on from where it stopped on ${clipAtWord(proposal.to, 60)}.`
        : logins?.some(login => login.best === true) === true
          ? `Move it to ${clipAtWord(proposal.to, 60)}.`
          : logins?.some(login => login.back === true && login.full !== true) === true
            ? 'Pick a login, put it back, or leave it.'
            : `Pick a login, or leave it here.`,
    howToResolve:
      options === undefined
        ? `Approve to move it now. Reject to leave it on ${clipAtWord(limit, 60)}.`
        : logins?.some(login => login.back === true && login.full !== true) === true
          ? 'Pick a login to move it now, put it back on the login it came from, or leave it where it stands.'
          : `Pick a login to move it now, or "${LEAVE_HERE}" to keep it on ${clipAtWord(standsOn, 60)}.`,
  };
}

/** What Recent actions says of a verdict's move that was only proposed (nothing was moved). */
export const proposedFailover = (to: string): string => `Proposed moving it to ${to}. It waits for your approval.`;

/** The same sentence, as a line in Recent actions. */
export const proposedLine = (proposal: MoveProposal, because: string, reading?: string): string =>
  proposal.trigger === 'login_ended'
    ? `Asked you ONE question for every ferret on ${proposal.from}, to move them to ${proposal.to}, because ${because}${reading === undefined ? '' : ` (${reading})`}. They wait for your answer.`
    : `Proposed moving it from ${proposal.from} to ${proposal.to} because ${because}${reading === undefined ? '' : ` (${reading})`}. It waits for your approval.`;

/** What is said of the login to go to: ready and with room, or ready with no fresh number to say how much. */
const readyWords = (login: string, reading: string | undefined): string =>
  reading === undefined
    ? `\`${login}\` is ready and has room.`
    : `\`${login}\` is ready, but it has ${reading}, so it is not known how much room it has.`;

/** Asks takes twelve lines on a card at most (its MAX_OPTIONS): a row over the real Asks holds the two numbers together. */
const CARD_LINES = 12;

const OTHERS_TOO = ' and the other ';

/** The label of the press that moves this ferret AND the others standing on its login (one switch on the card). */
const withOthers = (login: string, others: number): string =>
  `${login.slice(0, 90)}${OTHERS_TOO}${others === 1 ? 'ferret' : `${String(others)} ferrets`}`;

/** What a pick on the card names: the login it goes to, and whether the other ferrets of its login go too. */
export const pickOf = (choice: string): { readonly login: string; readonly all: boolean } => {
  const at = choice.indexOf(OTHERS_TOO);
  return at < 0 ? { login: choice, all: false } : { login: choice.slice(0, at), all: true };
};

/** The card's options: every login the owner may pick (best first), then "Leave it here". None without logins (the old yes or no card). */
const optionsOf = (
  logins: readonly LoginChoice[] | undefined,
  from: string,
  others: number,
  /** The login the ferret stands on when it is not the one the limit is on (after a move that failed). */
  stands?: string,
): { readonly options: NonNullable<MoveProposalWords['options']>; readonly leftOut: number } | undefined => {
  if (logins === undefined || logins.length === 0) return undefined;
  const best = logins.find(login => login.best === true);
  const allBacks = logins.filter(login => login.back === true);
  const backs = allBacks.filter(login => login.full !== true);
  const main = logins.filter(login => login.back !== true);
  // Asks takes twelve lines at most: the fixed ones (the switch for the others, "Leave it here" or "put it back") come first, the logins fill the rest, the best first.
  const fixed = (best === undefined || others < 1 ? 0 : 1) + backs.length + 1;
  const shown = main.slice(0, Math.max(1, CARD_LINES - fixed));
  const options = [
    ...[...shown, ...backs].map(login => ({
      label: login.wrapper.slice(0, 120),
      description: [
        login.mostRoom === true ? 'Most room' : undefined,
        login.room,
        login.mark === TAKEN_OUT ? undefined : login.mark,
      ]
        .filter((part): part is string => part !== undefined)
        .join(' · ')
        .slice(0, 240),
    })),
    // The switch "the other ferrets on this login too": one more press for the login with the most room, the others follow by themselves.
    ...(best === undefined || others < 1
      ? []
      : [
          {
            label: withOthers(best.wrapper, others),
            description: `${String(others)} other ferret${others === 1 ? '' : 's'} on ${from.slice(0, 80)} follow${others === 1 ? 's' : ''} it there.`,
          },
        ]),
    // Where the ferret stands is a login its move just failed on (a "put it back" stands above), "Leave it here" says so: that login is the one that did not start.
    {
      label: LEAVE_HERE,
      description:
        allBacks.length > 0 && stands !== undefined
          ? allBacks.some(login => login.standsAlive === true)
            ? `It stays on ${stands.slice(0, 100)}; a word to it lets it go on.`
            : `It stays on ${stands.slice(0, 100)}, which did not start (just failed).`
          : `It stays on ${from.slice(0, 120)}.`,
    },
  ];
  return { options, leftOut: main.length - shown.length };
};

/** The episode of a question without the mark of why it was asked ({@link SOFT_MARK}): what a Yes, a No and a wait are kept under, so they hold for the end or the limit and not for the way it was asked. */
export const bareEpisode = (episode: string): string =>
  episode.replace(/-soft(?=(?:-f\d+)?(?:-w\d+)?$)/u, '').replace(/-f\d+(?=(?:-w\d+)?$)/u, '');
