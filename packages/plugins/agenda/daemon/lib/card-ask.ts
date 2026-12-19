import type { AskRow } from '@ferretry/core-asks/contract/v2';

/**
 * Whether an ask is a card's own (the owner's question about a task), not a ferret's. v1 said `source === 'card'`; v2 has no
 * source, so the stand-in is "about a task and not raised by an agent" (G: a ferret's own ask about a task is NOT a card's).
 */
export const isCardAsk = (ask: Pick<AskRow, 'about' | 'raisedBy'>): boolean =>
  ask.raisedBy !== 'agent' && ask.about.kind === 'task';
