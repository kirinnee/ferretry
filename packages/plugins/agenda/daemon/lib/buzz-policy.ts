import {
  type AskRow,
  askBuzzPath,
  type BuzzWords,
  buzzBody,
  buzzTitle,
  clipAtWord,
  isRequestAsk,
  oneLine,
  requestBuzzWords,
} from '@ferretry/core-asks/contract/v2';
import { agendaStopBuzzTag } from '../../contract/index.ts';
import { isCardAsk } from './card-ask.ts';

/** The longest ferret name a stop's title carries whole; the count after it must survive a lock screen. */
const STOPPED_NAME_LENGTH = 15;

export type { BuzzWords };

/** The urgency from which an ask counts as blocking the ferret now (v2 has no `blocking` flag; 2 is "soon", 3 "now"). */
const BLOCKING_URGENCY = 2;

/** The ledger key of a stop's buzz, named by the instant the idle period began: one per stop. */
export const stopBuzzKey = (ferret: string, stoppedAt: string): string => `stop:${ferret}:${stoppedAt}`;

/** The asks the owner is the next to move on: open, waiting on the owner, not a notice and not a task's ask (that made its own buzz). */
export const waitingOnOwner = (asks: readonly AskRow[]): readonly AskRow[] =>
  asks
    .filter(ask => ask.state === 'open' && ask.waiting === 'owner' && ask.type !== 'notice' && !isCardAsk(ask))
    .sort(
      (a, b) =>
        Number(b.urgency >= BLOCKING_URGENCY) - Number(a.urgency >= BLOCKING_URGENCY) || a.at.localeCompare(b.at),
    );

/**
 * What an autonomous ferret needs ITSELF, as opposed to what the PROGRAM holds it for: an ask it raised itself (old ones too), an input ask or a card of the Vault's or Accounts' (a
 * value, a code, an approval at the phone), and Ferretry's own item for it (`raisedBy daemon` by Asks). A ferret that works by itself never
 * reaches the owner on its own, so these never buzz at its stop. A permission prompt, a spend limit, a Warden hold stay out of this list.
 */
const ownNeed = (ask: Pick<AskRow, 'type' | 'raisedBy' | 'raiser'>): boolean =>
  // Everything the ferret raised ITSELF counts, one raised before the rule too: a ferret that works by itself sends no notifications.
  ask.raisedBy === 'agent' ||
  ask.type === 'input' ||
  ask.raiser === 'vault' ||
  ask.raiser === 'accounts' ||
  (ask.raisedBy === 'daemon' && ask.raiser === 'asks');

/**
 * The asks a stop buzzes for. A ferret the rule refuses to reach the owner ({@link AsksApiV2.ownerReach}) is left out of what it needs itself
 * ({@link ownNeed}); the owner's own ferret, and every program hold, keep the buzz they always had.
 */
export const stopBuzzAsks = (waiting: readonly AskRow[], refused: boolean): readonly AskRow[] =>
  refused ? waiting.filter(ask => !ownNeed(ask)) : waiting;

/**
 * What the ONE buzz a stop makes says: "<ferret> is stopped · 3 need you". The count is in the title, never clipped away
 * by a long ferret name; the body is the ask the owner most likely wants first (the one blocking now, else the oldest),
 * and a tap opens it. Its event key is the stop's own moment ({@link stopBuzzKey}), so a LATER stop of the same ferret
 * (same tag, another ask) is a new event on the phone and a re-delivery of this one is not.
 */
export function stopBuzzWords(
  ferret: string,
  name: string,
  waiting: readonly [AskRow, ...AskRow[]],
  stoppedAt: string,
): BuzzWords {
  const [first] = waiting;
  const count = waiting.length;
  const tag = agendaStopBuzzTag(ferret);
  const url = askBuzzPath(ferret, first.id, first.type);
  const eventKey = stopBuzzKey(ferret, stoppedAt);
  // A stop that waits on a Request says what every Request says: no ferret, account or Request words reach a lock screen
  // (owner ruling 17 Dec 2026), so the title is the plain one too, never "<ferret> is stopped".
  if (isRequestAsk(first)) return { ...requestBuzzWords({ tag, url }), eventKey };
  const shown = buzzTitle(clipAtWord(oneLine(name), STOPPED_NAME_LENGTH));
  return {
    tag,
    title: `${shown} is stopped · ${count === 1 ? '1 needs you' : `${count} need you`}`,
    body: buzzBody(first.title),
    url,
    eventKey,
  };
}
