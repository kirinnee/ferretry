/**
 * Format 1 to 2 of a ferret's rules file (`state/asks/rules/<ferret>.json`). Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({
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
 * Format 1 to 2: a rule holds as the owner's only after their yes (`approvedAt`). In format 1 the owner's words, written by them or found whole in
 * a message of theirs, held from the moment they were written down: nothing that holds is lost, so that moment is their yes. A ferret's own
 * notes get none and wait.
 */
export const ownersWordsAreApproved = (old: unknown): unknown => {
  const { agendaItem: _unknownLink, ...body } = FormatOne.parse(old);
  return {
    ...body,
    rules: body.rules.map(rule =>
      rule.writtenBy === 'owner' || rule.source === 'owner-message' ? { ...rule, approvedAt: rule.at } : rule,
    ),
  };
};
