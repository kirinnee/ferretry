import type { ChatLeads } from './chat-leads.ts';
import type { IdleAloneMemory } from './idle-alone.ts';
import { leadOf } from './lead.ts';
import type { WardenSessionView } from './types.ts';

/** What a lead was told of one ferret: that it rests, or that it hangs. It counts as THE one telling for every task of that ferret. */
export interface FerretLetter {
  readonly ferret: string;
  readonly to: string;
  readonly at: string;
}

/** Every such letter that still stands: of a rest while nobody told the ferret anything new, of one that hangs while its lead has the word. */
export const ferretLetters = (
  resting: IdleAloneMemory,
  hangs: Awaited<ReturnType<ChatLeads['hangs']>>,
  fleet: readonly WardenSessionView[],
): readonly FerretLetter[] => {
  const byId = new Map(fleet.map(each => [each.config.id, each]));
  const rests = Object.entries(resting).flatMap(([ferret, { wayUpAt, wayUpTo }]) => {
    // An older build did not write down whom it told: its lead now is the one.
    const to = wayUpTo ?? leadOf(ferret, byId);
    return wayUpAt === undefined || to === undefined ? [] : [{ ferret, to, at: wayUpAt }];
  });
  return [...rests, ...hangs];
};
