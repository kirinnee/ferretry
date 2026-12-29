import { type AskRow, isProgramsItem } from '@ferretry/core-asks/contract/v2';

/**
 * Whether an ask is the owner's question, not a ferret's own. v1 said `source === 'card'`; v2 has no source, so the stand-in is "about a task and not
 * raised by an agent" (G: a ferret's own ask about a task is NOT a card's), or an item the program raised ({@link isProgramsItem}).
 */
export const isCardAsk = (ask: Pick<AskRow, 'about' | 'raisedBy' | 'type'>): boolean =>
  (ask.raisedBy !== 'agent' && ask.about.kind === 'task') || isProgramsItem(ask);
