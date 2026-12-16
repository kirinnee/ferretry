/**
 * A LOCKED RULING. When a disputed finding has been decided "this does not block" (by the judge, the lead or the
 * owner), the ruling is locked: the same finding raised again does not re-open it unless it brings NEW proof. Without
 * the lock, a reviewer who disagrees can re-raise a settled point every round and the loop never ends.
 */
import { z } from 'zod';
import { EvidenceSchema, FindingSchema } from './finding.ts';

export const RulingSchema = z.strictObject({
  /** The finding as it was when it was ruled on. A re-raise is matched on its `issue` id alone. */
  finding: FindingSchema,
  /** The round it was ruled in. */
  round: z.number().int().min(1),
  /** Who ruled and why, kept so a dropped re-raise can say what it ran into. */
  ruledBy: z.string().trim().min(1),
  reason: z.string().trim().min(1),
  /** The proof this ruling weighed. A re-raise reopens the issue only with proof no ruling on that issue has weighed. */
  evidenceSeen: z.array(EvidenceSchema),
});
export type Ruling = z.infer<typeof RulingSchema>;
