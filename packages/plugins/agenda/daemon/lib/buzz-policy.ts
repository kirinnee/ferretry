import {
  AGENDA_PUSH_KIND,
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

/** The asks a stop's one buzz speaks of: those the owner is the next to move on, without what only came back for a Got it (it makes no extra buzz). */
export const worthABuzz = (asks: readonly AskRow[]): readonly AskRow[] =>
  waitingOnOwner(asks).filter(ask => ask.gotIt !== 'again');

/** The asks the owner is the next to move on: open, waiting on the owner, not a notice and not a task's ask (that made its own buzz). */
export const waitingOnOwner = (asks: readonly AskRow[]): readonly AskRow[] =>
  asks
    .filter(
      ask =>
        ask.state === 'open' &&
        ask.waiting === 'owner' &&
        ask.type !== 'notice' &&
        ask.type !== 'topic' &&
        !isCardAsk(ask),
    )
    .sort(
      (a, b) =>
        Number(b.urgency >= BLOCKING_URGENCY) - Number(a.urgency >= BLOCKING_URGENCY) || a.at.localeCompare(b.at),
    );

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
  // A Request opens on the machine's home, where the window holds its card; anything else opens where it always did.
  const url = askBuzzPath(ferret, first.id, isRequestAsk(first) ? 'input' : first.type);
  const eventKey = stopBuzzKey(ferret, stoppedAt);
  // A stop that waits on a Request says what every Request says: no ferret, account or Request words reach a lock screen
  // (owner ruling 17 Dec 2026), so the title is the plain one too, never "<ferret> is stopped".
  if (isRequestAsk(first)) return { ...requestBuzzWords({ tag, url }), eventKey };
  const shown = buzzTitle(clipAtWord(oneLine(name), STOPPED_NAME_LENGTH));
  return {
    tag,
    title: `${shown} is stopped · ${count === 1 ? '1 needs you' : `${count} need you`}`,
    body: buzzBody(first.title),
    kind: AGENDA_PUSH_KIND,
    url,
    eventKey,
  };
}
