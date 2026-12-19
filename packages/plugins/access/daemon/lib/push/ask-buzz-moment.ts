import {
  type AskFull,
  agendaAskBuzzTag,
  askBuzzPath,
  type BuzzWords,
  buzzBody,
  buzzTitle,
  isRequestAsk,
  NOTICE_BUZZ_URGENCY,
  requestBuzzWords,
} from '@ferretry/core-asks/contract/v2';

/** An ask as the buzz reads it: the full ask Asks keeps (v2 has no `blocking` flag; see {@link NOTICE_BUZZ_URGENCY}). */
export type BuzzableAsk = Pick<
  AskFull,
  'id' | 'type' | 'state' | 'waiting' | 'title' | 'urgency' | 'about' | 'raisedBy' | 'from' | 'raiseKey'
>;

/** The ledger key of an ask's own buzz: at most one per ask (a notice's `--buzz`, a card's ask). Ids are machine-wide. */
export const askBuzzKey = (ask: string): string => `ask:${ask}`;

/** The moments an ask buzzes the phone by itself: a card's ask, and a notice that asked for it. Everything else waits for the stop. */
type AskBuzzKind = 'card-ask' | 'notice';

/** Whether an ask is a card's own (the owner's question about a task), not a ferret's: the same stand-in Agenda uses for v1's `source === 'card'`. */
const isCardAsk = (ask: Pick<BuzzableAsk, 'about' | 'raisedBy'>): boolean =>
  ask.raisedBy !== 'agent' && ask.about.kind === 'task';

/** Which moment an ask's own buzz is, or `undefined` when the ask makes none (closed, snoozed or resting on its ferret never buzz). */
export function askBuzzKind(ask: BuzzableAsk): AskBuzzKind | undefined {
  if (ask.state !== 'open' || ask.waiting !== 'owner') return undefined;
  if (isCardAsk(ask)) return 'card-ask';
  if (ask.type === 'notice' && ask.urgency >= NOTICE_BUZZ_URGENCY) return 'notice';
  return undefined;
}

/** The ferret an ask opens in: the one it is about, else the one that raised it, else none (the machine's Agenda page). */
const ferretOf = (ask: BuzzableAsk): string => (ask.about.kind === 'ferret' ? ask.about.ref : (ask.from ?? ''));

/**
 * What the one buzz for an ask says: its title as title and body, a tap opens the ask. A REQUEST says only "A ferret needs
 * your approval" (owner ruling 17 Dec 2026): none of its words reach a lock screen, the modal a tap opens has them.
 */
export function askBuzzWords(ask: BuzzableAsk): BuzzWords {
  const ferret = ferretOf(ask);
  if (isRequestAsk(ask))
    return requestBuzzWords({ tag: agendaAskBuzzTag(ferret, ask.id), url: askBuzzPath(ferret, ask.id, 'input') });
  return {
    tag: agendaAskBuzzTag(ferret, ask.id),
    title: buzzTitle(ask.title),
    body: buzzBody(ask.title),
    url: askBuzzPath(ferret, ask.id, ask.type),
  };
}
