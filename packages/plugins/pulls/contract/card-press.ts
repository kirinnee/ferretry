import { z } from 'zod';

/**
 * What a press on a merge card adds to a merge (`merge-card.ts`): the branch it was shown to go into, how many checks were
 * shown as failed, and the ferret whose words hold the card, which is told. With it the daemon reads the card anew and merges only the same thing, still ready.
 */
export const CardPressSchema = z.strictObject({
  baseRef: z.string().min(1).max(255),
  failedChecks: z.number().int().nonnegative(),
  ferret: z.string().min(1).max(160).optional(),
});
