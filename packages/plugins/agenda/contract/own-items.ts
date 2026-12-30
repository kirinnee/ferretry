import { type AskRow, isProgramsItem } from '@ferretry/core-asks/contract/v2';

/**
 * Whether an ask is the owner's question, not a ferret's own. v1 said `source === 'card'`; v2 has no source, so the stand-in is "about a task and not
 * raised by an agent" (G: a ferret's own ask about a task is NOT a card's), or an item the program raised ({@link isProgramsItem}).
 */
export const isCardAsk = (ask: Pick<AskRow, 'about' | 'raisedBy' | 'type'>): boolean =>
  (ask.raisedBy !== 'agent' && ask.about.kind === 'task') || isProgramsItem(ask);

/**
 * A ferret's own backlog. A task's ask is the owner's question about a task, not a ferret's backlog: clearing never touches one.
 * A topic is no item: it is never closed, so it is not counted either.
 */
export const isBacklog = (row: Pick<AskRow, 'about' | 'raisedBy' | 'type'>): boolean =>
  row.type !== 'topic' && !isCardAsk(row);

/** What is closed with a ferret that a person stops: its backlog, never a Request. */
export const isOwnItem = (row: Pick<AskRow, 'about' | 'raisedBy' | 'type' | 'request'>): boolean =>
  row.request === undefined && isBacklog(row);
