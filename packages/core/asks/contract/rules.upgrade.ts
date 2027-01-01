/**
 * Format 2 to 3 of a ferret's rules file (`state/asks/rules/<ferret>.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatTwo = z.looseObject({
  last: z.number().int().nonnegative(),
  rules: z.array(
    z.looseObject({
      at: z.string(),
      source: z.enum(['owner-message', 'ferret-note']),
      writtenBy: z.enum(['ferret', 'owner']),
    }),
  ),
});

/**
 * Format 2 to 3: a rule holds as the owner's only after their yes (`approvedAt`). In format 2 the owner's words, written by them or found whole in
 * a message of theirs, held from the moment they were written down: nothing that holds is lost, so that moment is their yes. A ferret's own
 * notes get none and wait.
 */
export const ownersWordsAreApproved = (old: unknown): unknown => {
  const body = FormatTwo.parse(old);
  return {
    ...body,
    rules: body.rules.map(rule =>
      rule.writtenBy === 'owner' || rule.source === 'owner-message' ? { ...rule, approvedAt: rule.at } : rule,
    ),
  };
};
