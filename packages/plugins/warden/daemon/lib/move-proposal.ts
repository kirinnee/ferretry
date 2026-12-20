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

import type { WardenAutoMoveTrigger } from './protocol.ts';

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
  readonly because?: string;
  readonly title: string;
  readonly why: string;
  readonly recommendation: string;
  readonly howToResolve: string;
}

/**
 * The words of one proposal. `because` is the trigger's own sentence ("claude-a hit its usage limit"); `ferret` is the name
 * the owner knows the ferret by; `reading` is set when the login to go to has no fresh usage reading, and then the
 * approval says so instead of saying the login has room.
 */
export function proposalWords(
  proposal: MoveProposal,
  ferret: string,
  because: string,
  reading?: string,
): MoveProposalWords {
  return {
    because,
    title: `Move ${ferret} to ${proposal.to}?`,
    why: `${because}. ${readyWords(proposal.to, reading)} ${proposal.trigger === 'verdict' ? 'This proposed move needs your approval, even between logins marked allowed.' : reading !== undefined ? 'The target has no fresh usage reading, so the Warden needs your approval.' : 'The Warden moves a ferret to another login by itself only between two logins you marked "Allow automatic moves", and these are not both marked.'}`,
    recommendation: `Approve, so ${ferret} carries on from where it stopped on ${proposal.to}.`,
    howToResolve: `Approve to move it now. Reject to leave it on ${proposal.from}. You can also move it yourself: fy ferret move ${proposal.sessionId} -a <runtime>.`,
  };
}

/** What Recent actions says of a verdict's move that was only proposed (nothing was moved). */
export const proposedFailover = (to: string): string => `Proposed moving it to ${to}. It waits for your approval.`;

/** The same sentence, as a line in Recent actions. */
export const proposedLine = (proposal: MoveProposal, because: string, reading?: string): string =>
  `Proposed moving it from ${proposal.from} to ${proposal.to} because ${because}${reading === undefined ? '' : ` (${reading})`}. It waits for your approval.`;

/** What is said of the login to go to: ready and with room, or ready with no fresh number to say how much. */
const readyWords = (login: string, reading: string | undefined): string =>
  reading === undefined
    ? `${login} is ready and has room.`
    : `${login} is ready, but it has ${reading}, so it is not known how much room it has.`;
