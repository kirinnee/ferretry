/**
 * A MOVE TO ANOTHER LOGIN IS A PROPOSAL, NOT AN ACT, unless the owner marked both logins "allowed for automatic moves"
 * (`auto-move-allowed.ts`): a login carries no kind label, so without that mark the Warden has no licence to move a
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
import { clipAtWord, type WardenAutoMoveTrigger } from './protocol.ts';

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

/** What the owner is asked, in plain words: one line to decide on, and the facts behind it. */
export interface MoveProposalWords {
  /** The trigger's own sentence ("claude-a hit its usage limit"): the FIRST line of the approval's details, read back when it is answered. */
  readonly because?: string;
  /** The rest of the details, one point per line. */
  readonly details?: readonly string[];
  readonly title: string;
  readonly why: string;
  readonly recommendation: string;
  readonly howToResolve: string;
}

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
): MoveProposalWords {
  const who = clipAtWord(ferretInTitle(ferret), 22);
  const to = clipAtWord(proposal.to, 18);
  // A login that ended is ONE question for every ferret that stands on it: a Yes moves them all, each once, a No leaves them all.
  if (proposal.trigger === 'login_ended') {
    const from = clipAtWord(proposal.from, 22);
    const count =
      standing === undefined || standing < 1
        ? 'Ferrets stand on it.'
        : `${String(standing)} ferret${standing === 1 ? '' : 's'} stand${standing === 1 ? 's' : ''} on it.`;
    return {
      because,
      title: `Move ${from} ferrets to ${to}?`,
      why: `${clipAtWord(proposal.from, 40)} ended and needs signing in again. ${count} They move to ${clipAtWord(proposal.to, 40)} once you approve.`,
      details: [
        readyWords(proposal.to, reading),
        reading !== undefined
          ? 'The new login has no fresh usage reading, so the Warden needs your approval.'
          : 'The Warden moves a ferret to another login by itself only between two logins you marked "Allow automatic moves", and these are not both marked.',
        'This is one question for all of them. You can also move one yourself: `fy ferret move <ferret> -a <runtime>`',
      ],
      recommendation: `Approve, so the ferrets on ${clipAtWord(proposal.from, 60)} carry on from where they stopped on ${clipAtWord(proposal.to, 60)}.`,
      howToResolve: `Approve to move all of them, each once. Reject to leave them all on ${clipAtWord(proposal.from, 60)} until it is signed in again.`,
    };
  }
  // One question per login: the others on it wait behind THIS answer, and the owner is told how many they are.
  const others =
    standing === undefined || standing < 1
      ? []
      : [
          `${String(standing)} other ferret${standing === 1 ? '' : 's'} stand${standing === 1 ? 's' : ''} on ${clipAtWord(proposal.from, 40)} too and wait behind this question.`,
        ];
  return {
    because,
    title: `Move ${who} to ${to}?`,
    why: `${LEAD[proposal.trigger]} It moves to ${clipAtWord(proposal.to, 40)} once you approve.`,
    details: [
      ...(ranOut === undefined ? [] : [ranOut]),
      readyWords(proposal.to, reading),
      ...others,
      proposal.trigger === 'verdict'
        ? 'This proposed move needs your approval, even between logins marked allowed.'
        : reading !== undefined
          ? 'The new login has no fresh usage reading, so the Warden needs your approval.'
          : 'The Warden moves a ferret to another login by itself only between two logins you marked "Allow automatic moves", and these are not both marked.',
      `You can also move it yourself: \`fy ferret move ${proposal.sessionId} -a <runtime>\``,
    ],
    recommendation: `Approve, so ${who} carries on from where it stopped on ${clipAtWord(proposal.to, 60)}.`,
    howToResolve: `Approve to move it now. Reject to leave it on ${clipAtWord(proposal.from, 60)}.`,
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
